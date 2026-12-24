'use strict'
const desktop=require('electron')
const {app,ipcMain,BrowserWindow,Menu,Tray,clipboard,safeStorage,dialog,net,nativeImage,session}=desktop
const path=require('node:path')
const fs=require('node:fs')
const {pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')
const {Memos}=require('./memo.cjs')
const {Vault}=require('./vault.cjs')
const {Materials}=require('./materials.cjs')
const {Browser,secure}=require('./browser.cjs')
const {StaticExit}=require('./static-exit.cjs')
const {renderQR,readQR}=require('./authenticator.cjs')
const {checkWindowsRelease,prepareUpdate,updateDownloadSession,saveUpdateArchive,handoff,cleanupUpdate}=require('./update.cjs')
const version=require('./package.json').version
const assets=app.isPackaged || __dirname.endsWith('.asar') ? path.join(__dirname,'assets') : path.join(__dirname,'../.build/windows-assets')
const index=path.join(assets,'index.html')
const icon=path.join(assets,'icon.ico')
const keys={k:'search','[':'previous',']':'next',n:'new',e:'edit',0:'dashboard',1:'mail',
  2:'account',3:'project',4:'todo',5:'staticExit',6:'note',',':'settings',l:'editAddress',t:'newTab',w:'closeActiveTab'}

async function start({testing=false,title='WorkNook'}={}) {
  await app.whenReady()
  const updateDownloads=updateDownloadSession(session)
  Menu.setApplicationMenu(null)
  const win=new BrowserWindow({
    width:1204,height:726,minWidth:980,minHeight:640,show:false,useContentSize:true,
    title,icon,backgroundColor:'#eaf0ff',autoHideMenuBar:true,
    webPreferences:{...secure,partition:'worknook-workspace',preload:path.join(__dirname,'preload.cjs'),spellcheck:false,backgroundThrottling:!testing}
  })
  const ui=win.webContents
  const materialDragIcon=nativeImage.createFromBuffer(fs.readFileSync(path.join(assets,'icon.png')))
  const send=(cmd,data={})=>{if(!ui.isDestroyed()) ui.send('command',cmd,data)}
  const error=message=>send('materialError',{message})
  const vault=new Vault(path.join(app.getPath('userData'),'Library'),safeStorage)
  vault.onError=error
  const memos=new Memos(vault,desktop,win)
  app.once('will-quit',()=>memos.cleanOpenedAttachments())
  ui.session.protocol.handle('nook-memo',request=>memos.imageResponse(request))
  let finishingMemos=false
  async function finishMemos() {
    if (!memos.live || ui.isDestroyed()) return true
    if (finishingMemos) return false
    finishingMemos=true
    try {
      // A false reply also covers "continue editing". Keep the current editor
      // and its selection, and let the workspace report any actual save error.
      if (await ui.executeJavaScript('memoWorkspace?.finish() ?? true')) return true
      show()
    } catch {
      show()
      dialog.showErrorBox('WorkNook','无法确认备忘录保存状态，请重试。')
    } finally { finishingMemos=false }
    return false
  }
  const picker=path.join(__dirname.endsWith('.asar')?path.dirname(__dirname):assets,'MaterialPicker.exe')
  const files=new Materials(vault,desktop,win,send,picker)
  const browser=new Browser(win,vault,assets,send,shortcuts,testing)
  const staticExit=new StaticExit({dialog,win,userData:app.getPath('userData'),
    resources:__dirname.endsWith('.asar')?path.join(path.dirname(__dirname),'static-exit'):path.join(__dirname,'../.build/windows/amd64')})
  let closing=false, tray, secret, secretSequence, timeout, updates, checking, pendingUpdate, remindedVersion, updateShowing=false
  let quitReady=false
  function shortcuts(wc) {
    wc.on('before-input-event',(event,input)=>{
      if (input.type!=='keyDown' || input.isComposing || input.alt || input.shift) return
      if (input.key==='F5' && browser.current) {
        event.preventDefault()
        browser.handle({action:'refresh'}).catch(e=>error(e.message))
      }
      if (!input.control) return
      const key=input.key.toLowerCase()
      if (key==='q') { event.preventDefault();app.quit();return }
      const cmd=keys[key]
      if (!cmd) return
      event.preventDefault()
      if (key==='w' && !browser.current) return win.close()
      if (['search','editAddress','newTab','edit','new','settings'].includes(cmd)) ui.focus()
      send(cmd)
    })
  }
  shortcuts(ui)
  ui.setWindowOpenHandler(()=>({action:'deny'}))
  ui.on('will-navigate',e=>e.preventDefault())
  ui.on('will-attach-webview',e=>e.preventDefault())
  ui.session.setPermissionRequestHandler((wc,p,cb)=>cb(false))
  function trusted(e) {
    return !closing && e.sender===ui && e.senderFrame===ui.mainFrame && e.senderFrame.url===pathToFileURL(index).href
  }
  function clearCopy() {
    clearTimeout(timeout)
    if (secret && clipboard.readText()===secret && clipboardSequence()===secretSequence) clipboard.clear()
    secret=null;secretSequence=null
  }
  function clipboardSequence() {
    try {
      const value=execFileSync(picker,['--clipboard-sequence'],{windowsHide:true,timeout:2000,encoding:'utf8'}).trim()
      return /^\d+$/.test(value)?value:null
    } catch { return null }
  }
  function show() {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  async function updateNotice() {
    return checkWindowsRelease(net,version)
  }
  async function installUpdate(notice,status,signal) {
    let prepared,stoppedExit=false
    try {
      prepared=await prepareUpdate({net:updateDownloads,release:notice.releaseAsset,installation:path.dirname(app.getPath('exe')),
        progress:fraction=>status(downloadLabel(fraction),fraction),verifying:()=>status('正在校验和解压更新包…'),signal})
      while (files.writing) {
        status('正在等待项目资料导入完成…')
        signal.throwIfAborted()
        await new Promise(resolve=>setTimeout(resolve,200))
      }
      signal.throwIfAborted()
      vault.flush()
      status('正在安装并重新启动…',null,true)
      stoppedExit=true
      await staticExit.close()
      await handoff(prepared,picker)
    } catch (err) {
      if (stoppedExit && !closing) await staticExit.reopen().catch(()=>{})
      if (prepared) await require('original-fs').promises.rm(prepared.stage,{recursive:true,force:true,maxRetries:3}).catch(()=>{})
      throw err
    }
  }
  const downloadLabel=fraction=>Number.isFinite(fraction)?'正在下载… '+Math.floor(fraction*100)+'%':'正在下载更新包…'

  async function updateWindow(notice) {
    const {available,version:next,releaseAsset}=notice||{}
    const canInstall=!!(releaseAsset&&app.isPackaged)
    const initial={
      title:available?'WorkNook '+next+' 可更新':notice?'WorkNook 已是最新版本':'尚未找到 Windows 更新包',
      detail:canInstall?'更新完成后会自动重新启动 WorkNook。':releaseAsset?'开发模式可下载更新包。':
        available?'该版本暂无可校验的 Windows ZIP。':'',
      primary:canInstall?'立即更新':releaseAsset?'下载 ZIP':'好',
      secondary:releaseAsset?'稍后':''
    }
    const modal=new BrowserWindow({parent:win,modal:true,show:false,width:448,height:190,useContentSize:true,
      resizable:false,minimizable:false,maximizable:false,title:'软件更新',icon,autoHideMenuBar:true,backgroundColor:'#f8f9ff',
      webPreferences:{...secure,preload:path.join(assets,'update-progress.cjs')}})
    const contents=modal.webContents
    const file=path.join(assets,'update-progress.html')
    const trustedUpdate=e=>e.senderFrame===contents.mainFrame && e.senderFrame.url===pathToFileURL(file).href
    const closed=new Promise(resolve=>modal.once('closed',resolve))
    let attempt=null,finalizing=false,finished=false,lastMessage=''
    const render=state=>{
      if (modal.isDestroyed()) return
      const height=state.busy?232:190
      if (modal.getContentSize()[1]!==height) modal.setContentSize(448,height)
      contents.send('update-status',{current:version,...state})
    }
    const status=(message,progress=null,committing=false)=>{
      if (message===lastMessage && committing===finalizing) return
      lastMessage=message
      finalizing=committing
      render({...initial,busy:true,message,progress,finalizing,primary:'',secondary:'取消'})
      if (!win.isDestroyed() && win.isVisible()) win.setProgressBar(Number.isFinite(progress)?progress:2)
    }
    contents.on('will-navigate',event=>event.preventDefault())
    contents.setWindowOpenHandler(()=>({action:'deny'}))
    modal.on('close',event=>{
      if (!attempt) return
      event.preventDefault()
      if (!finalizing) attempt.abort()
    })
    contents.ipc.on('update-dismiss',event=>{if (trustedUpdate(event)) modal.close()})
    contents.ipc.on('update-primary',async event=>{
      if (!trustedUpdate(event) || attempt) return
      if (finished || !releaseAsset) {modal.close();return}
      const controller=new AbortController()
      attempt=controller
      lastMessage=''
      const {signal}=controller
      try {
        if (canInstall) {
          // The parent must be interactive while it asks about unsaved edits.
          if (memos.live) {
            modal.hide()
            if (!await finishMemos()) { modal.destroy();return }
            signal.throwIfAborted()
            modal.show()
          }
          status('正在准备更新…')
          await installUpdate(notice,status,signal)
          modal.destroy()
          app.quit()
        } else {
          const destination=await dialog.showSaveDialog(modal,{title:'保存 Windows 更新包',defaultPath:releaseAsset.name,
            filters:[{name:'ZIP 更新包',extensions:['zip']}]})
          if (destination.canceled) return
          signal.throwIfAborted()
          status('正在准备下载…')
          await saveUpdateArchive(updateDownloads,releaseAsset,destination.filePath,fraction=>status(downloadLabel(fraction),fraction),signal)
          finished=true
          render({title:'下载完成',detail:'更新包已保存。完整解压后可以运行新版 WorkNook。',primary:'好'})
        }
      } catch (err) {
        if (!signal.aborted) render({title:canInstall?'更新未完成':'下载未完成',detail:err.message||'请稍后重试。',
          primary:'重试',secondary:'关闭'})
      } finally {
        attempt=null
        finalizing=false
        if (signal.aborted && !modal.isDestroyed()) modal.destroy()
        if (!win.isDestroyed()) win.setProgressBar(-1)
      }
    })
    try {
      await modal.loadFile(file)
      render(initial)
      modal.show()
      if (available) remindedVersion=next
      await closed
    } finally { if (!modal.isDestroyed()) modal.destroy() }
  }

  async function showUpdate(notice,manual=false) {
    if (updateShowing || closing) return
    if (!manual && (!win.isFocused() || !win.isVisible() || files.writing)) {pendingUpdate=notice;return}
    pendingUpdate=null
    updateShowing=true
    try { await updateWindow(notice) }
    finally { updateShowing=false }
  }
  async function check(manual) {
    if (!checking) checking=updateNotice().finally(()=>{checking=null})
    const notice=await checking
    if (closing) return
    if (manual || (notice?.available && remindedVersion!==notice.version)) await showUpdate(notice,manual)
    else pendingUpdate=null
  }
  function showPendingUpdate() {
    if (pendingUpdate) showUpdate(pendingUpdate).catch(e=>error(e.message))
  }
  ipcMain.on('drop-files',(e,data)=>{
    if (trusted(e) && !browser.current && Array.isArray(data?.paths)) {
      files.drops=data.paths.filter(f=>typeof f==='string'&&path.isAbsolute(f))
      files.dropMove=data.move===true
    }
  })
  ipcMain.on('drag-files',(e,root,owner,ids)=>{
    if (!trusted(e) || browser.current || root!==files.target.value || files.target.batch || files.writing) return
    try {
      const paths=files.dragSelection(root,owner,ids)
      ui.startDrag({file:paths[0],files:paths,icon:materialDragIcon})
    }
    catch (err) { error(err.message) }
  })
  async function dispatch(d) {
    const {action,value}=d
    if (action==='load') return JSON.stringify((await vault.open()).db)
    if (!vault.state) throw Error('资料库尚未打开')
    switch (action) {
      case 'memoLoad': case 'memoSave': case 'memoImage':
      case 'memoFile': case 'memoSaveAttachment': case 'memoOpenAttachment':
      case 'memoRecognize': case 'memoCloud':
      case 'memoCopy': case 'memoExport': return memos.handle(d)
      case 'memoDragAttachment': {
        if (browser.current || !memos.live) throw Error('当前无法拖出附件。')
        const file=memos.stageAttachment(value)
        try { ui.startDrag({file,icon:materialDragIcon}) }
        catch (error) { memos.discardAttachmentCopy(file);throw error }
        return true
      }
      case 'appVersion': return version
      case 'recentPages': return vault.state.recent
      case 'staticExit': return staticExit.handle(d)
      case 'save': {
        const before=vault.state.db.items.filter(row=>row.url && ['mail','project'].includes(row.type))
        const result=await files.save(d)
        for (const row of before) if (!browser.record(row.id)) {
          try { await browser.remove(row.id) } catch { error('无法清除已移除条目的浏览数据') }
        }
        browser.prefetch(vault.state.db.items.filter(row=>row.type==='project' && !before.some(old=>old.id===row.id)).map(row=>row.id))
        return result
      }
      case 'materialTarget': files.setTarget(d);break
      case 'materials':
        if (browser.current) throw Error('请先返回项目详情')
        try {return await files.action(d)}
        finally {showPendingUpdate()}
      case 'renderAuthenticatorQR': return renderQR(value)
      case 'authenticatorQR': return readQR(d,desktop,win)
      case 'copy':
        clearCopy()
        clipboard.writeText(value)
        if (d.secret) {
          secret=value
          secretSequence=clipboardSequence()
          timeout=setTimeout(clearCopy,Math.max(0,Math.min(30000,(d.expires||Infinity)-Date.now())))
        }
        break
      case 'restoreInput': ui.focus();break
      case 'selectMail': vault.state.recent.lastMail=value;vault.changed();break
      case 'showAccountDetails':
        browser.hide()
        vault.state.recent.lastAccount=value
        vault.changed()
        break
      case 'checkForUpdates': await check(true);break
      default: return browser.handle(d)
    }
    return true
  }
  ipcMain.handle('workspace',async (e,d)=>{
    if (!trusted(e)) return {error:'无效的工作空间请求'}
    try { return {result:await dispatch(d)} }
    catch (err) { return {error:err.message||'操作未完成'} }
  })
  win.on('blur',()=>{send('conceal');browser.dismiss()})
  win.on('focus',()=>{
    browser.recover()
    showPendingUpdate()
  })
  win.on('show',showPendingUpdate)
  win.on('restore',showPendingUpdate)
  win.on('close',async e=>{
    clearCopy()
    send('conceal')
    if (!closing && tray) {
      e.preventDefault()
      if (await finishMemos() && !closing && !win.isDestroyed()) win.hide()
    }
  })
  app.on('second-instance',show)
  let finishing=false
  app.on('before-quit',async event=>{
    if (quitReady) return
    event.preventDefault()
    if (closing || finishing) return
    finishing=true
    if (!await finishMemos()) { finishing=false;return }
    closing=true
    clearTimeout(updates)
    clearCopy()
    browser.shutdown()
    try {vault.flush()} catch { if (!testing) dialog.showErrorBox('WorkNook','无法保存最后的浏览记录。') }
    tray?.destroy()
    void staticExit.close().finally(()=>{
      quitReady=true
      app.quit()
    })
  })
  if (!testing) {
    tray=new Tray(icon)
    tray.setToolTip('WorkNook')
    tray.setContextMenu(Menu.buildFromTemplate([{label:'打开 WorkNook',click:show},
      {label:'检查更新…',click:()=>{show();check(true).catch(e=>error(e.message))}},
      {type:'separator'},{label:'退出',click:()=>app.quit()}]))
    tray.on('click',show)
    win.once('ready-to-show',show)
    if (process.argv.includes('--worknook-update-failed')) win.once('ready-to-show',()=>dialog.showErrorBox('无法安装更新','更新未能完成，已保留原版。'))
    const completed=process.argv.find(arg=>arg.startsWith('--worknook-update-complete='))?.slice(27)
    if (completed && app.isPackaged) setTimeout(()=>cleanupUpdate(completed,path.dirname(app.getPath('exe'))).catch(()=>{}),5000)
    const auto=async()=>{
      let delay=86400000
      try { await check(false) } catch { delay=3600000 }
      if (!closing) updates=setTimeout(auto,delay)
    }
    void auto()
  }
  void staticExit.recover()
  await win.loadFile(index)
  return {win,ui,vault,files,browser,staticExit}
}
if (require.main===module) {
  const verification=process.argv.includes('--verify-materials')||require('./package.json').verification===true
  app.setName(verification?'WorkNook 资料验收':'WorkNook')
  app.setAppUserModelId(verification?'WorkNook.MaterialVerification':'WorkNook.Workspace')
  const dataRoot=verification?require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(),'WorkNook-material-check-')):
    path.join(process.env.LOCALAPPDATA,'WorkNook')
  require('node:fs').mkdirSync(dataRoot,{recursive:true})
  app.setPath('userData',dataRoot)
  app.setPath('sessionData',dataRoot)
  if (!app.requestSingleInstanceLock()) app.quit()
  else {
    const launch=verification?require('./tests/interactive.cjs').openVerification(start,dataRoot):start()
    launch.catch(err=>{dialog.showErrorBox('无法启动 WorkNook',err.message);app.quit()})
  }
}
module.exports={start}
