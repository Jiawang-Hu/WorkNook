'use strict'
const desktop=require('electron')
const {app,ipcMain,BrowserWindow,Menu,Tray,clipboard,safeStorage,dialog,shell,net,nativeImage}=desktop
const path=require('node:path')
const fs=require('node:fs')
const {pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')
const {Vault}=require('./vault.cjs')
const {Materials}=require('./materials.cjs')
const {Browser,secure}=require('./browser.cjs')
const {renderQR,readQR}=require('./authenticator.cjs')
const {checkWindowsRelease,signedInstallation,prepareUpdate,handoff,cleanupUpdate}=require('./update.cjs')
const version=require('./package.json').version
const assets=app.isPackaged || __dirname.endsWith('.asar') ? path.join(__dirname,'assets') : path.join(__dirname,'../.build/windows-assets')
const index=path.join(assets,'index.html')
const icon=path.join(assets,'icon.ico')
const keys={k:'search','[':'previous',']':'next',n:'new',e:'edit',0:'dashboard',1:'mail',
  2:'account',3:'project',4:'todo',',':'settings',l:'editAddress',t:'newTab',w:'closeActiveTab'}

async function start({testing=false,title='WorkNook'}={}) {
  await app.whenReady()
  Menu.setApplicationMenu(null)
  const win=new BrowserWindow({
    width:1204,height:726,minWidth:980,minHeight:640,show:false,useContentSize:true,
    title,icon,backgroundColor:'#eaf0ff',autoHideMenuBar:true,
    webPreferences:{...secure,preload:path.join(__dirname,'preload.cjs'),spellcheck:false,backgroundThrottling:!testing}
  })
  const ui=win.webContents
  const materialDragIcon=nativeImage.createFromBuffer(fs.readFileSync(path.join(assets,'icon.png')))
  const send=(cmd,data={})=>{if(!ui.isDestroyed()) ui.send('command',cmd,data)}
  const error=message=>send('materialError',{message})
  const vault=new Vault(path.join(app.getPath('userData'),'Library'),safeStorage)
  vault.onError=error
  const picker=path.join(__dirname.endsWith('.asar')?path.dirname(__dirname):assets,'MaterialPicker.exe')
  const files=new Materials(vault,desktop,win,send,picker)
  const browser=new Browser(win,vault,assets,send,shortcuts,testing)
  let closing=false, tray, secret, secretSequence, timeout, updates, checking, pendingUpdate, updateShowing=false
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
    const release=await checkWindowsRelease(net,version)
    if (!release) return null
    const signer=release.releaseAsset&&app.isPackaged?await signedInstallation(path.dirname(app.getPath('exe'))):null
    return {...release,signer}
  }
  async function installUpdate(notice) {
    const controller=new AbortController()
    const modal=new BrowserWindow({parent:win,modal:true,show:false,width:410,height:235,resizable:false,minimizable:false,maximizable:false,
      title:'WorkNook 更新',autoHideMenuBar:true,webPreferences:{...secure,preload:path.join(assets,'update-progress.cjs')}})
    modal.webContents.on('will-navigate',event=>event.preventDefault())
    modal.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    let finalizing=false,finished=false,prepared
    modal.webContents.ipc.on('update-cancel',()=>{if(!finalizing)controller.abort()})
    modal.on('close',event=>{if(!finished){event.preventDefault();if(!finalizing)controller.abort()}})
    await modal.loadFile(path.join(assets,'update-progress.html'))
    modal.show()
    const status=(message,progress)=>{
      if (!modal.isDestroyed()) modal.webContents.send('update-status',{message,progress,finalizing})
      win.setProgressBar(Number.isFinite(progress)?progress:2)
    }
    try {
      prepared=await prepareUpdate({net,release:notice.releaseAsset,installation:path.dirname(app.getPath('exe')),signer:notice.signer,
        progress:fraction=>status('正在下载… '+Math.floor(fraction*100)+'%',fraction),verifying:()=>status('正在校验和解压更新包…'),signal:controller.signal})
      while (files.writing) {
        status('正在等待项目资料导入完成…')
        controller.signal.throwIfAborted()
        await new Promise(resolve=>setTimeout(resolve,200))
      }
      controller.signal.throwIfAborted()
      vault.flush()
      finalizing=true
      status('正在安装并重新启动…')
      await handoff(prepared,picker)
      finished=true
      modal.destroy()
      app.quit()
    } catch (err) {
      if (prepared) await fs.promises.rm(prepared.stage,{recursive:true,force:true}).catch(()=>{})
      finished=true
      if (!modal.isDestroyed()) modal.destroy()
      if (!controller.signal.aborted) await dialog.showMessageBox(win,{type:'error',title:'更新失败',message:err.message||'更新未完成',detail:'当前版本仍可使用。'})
    } finally { if (!win.isDestroyed()) win.setProgressBar(-1) }
  }
  async function showUpdate(notice,manual=false) {
    if (updateShowing || closing) return
    if (!manual && (!win.isFocused() || !win.isVisible() || files.writing)) {pendingUpdate=notice;return}
    pendingUpdate=null
    updateShowing=true
    const {version:next,available,signer,releaseAsset,pageURL}=notice||{}
    const canInstall=!!(available&&signer&&releaseAsset)
    try {
      const response=await dialog.showMessageBox(win,{title:'软件更新',
        message:available?'可下载 Windows 版 v'+next:notice?'当前 Windows 版已是最新版本':'尚未找到 Windows 正式版更新包',
        detail:'当前版本 v'+version,buttons:available?[canInstall?'立即更新':'打开发行页面','稍后']:['完成'],cancelId:available?1:0})
      if (available && vault.state) {vault.state.ignored=next;vault.changed()}
      if (available && response.response===0) {
        if (canInstall) await installUpdate(notice)
        else await shell.openExternal(pageURL)
      }
    } finally { updateShowing=false }
  }
  async function check(manual) {
    if (!checking) checking=updateNotice().finally(()=>{checking=null})
    const notice=await checking
    if (manual || (notice?.available && vault.state?.ignored!==notice.version)) await showUpdate(notice,manual)
    else pendingUpdate=null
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
      case 'appVersion': return version
      case 'recentPages': return vault.state.recent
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
        return files.action(d)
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
    if (pendingUpdate) showUpdate(pendingUpdate).catch(e=>error(e.message))
  })
  win.on('close',e=>{
    clearCopy()
    send('conceal')
    if (!closing && tray) {e.preventDefault();win.hide()}
  })
  app.on('second-instance',show)
  app.on('before-quit',()=>{
    if (closing) return
    closing=true
    clearTimeout(updates)
    clearCopy()
    browser.shutdown()
    try {vault.flush()} catch { if (!testing) dialog.showErrorBox('WorkNook','无法保存最后的浏览记录。') }
    tray?.destroy()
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
    updates=setTimeout(auto,10000)
  }
  await win.loadFile(index)
  return {win,ui,vault,files,browser}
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
