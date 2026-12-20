'use strict'
const desktop=require('electron')
const {app,ipcMain,BrowserWindow,Menu,Tray,clipboard,safeStorage,dialog,shell,net}=desktop
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {Vault}=require('./vault.cjs')
const {Materials}=require('./materials.cjs')
const {Browser,secure}=require('./browser.cjs')
const version=require('./package.json').version
const assets=app.isPackaged || __dirname.endsWith('.asar') ? path.join(__dirname,'assets') : path.join(__dirname,'../.build/windows-assets')
const index=path.join(assets,'index.html')
const icon=path.join(assets,'icon.ico')
const keys={k:'search','[':'previous',']':'next',n:'new',e:'edit',0:'dashboard',1:'mail',
  2:'account',3:'project',4:'todo',',':'settings',l:'editAddress',t:'newTab',w:'closeActiveTab'}

async function start({testing=false}={}) {
  await app.whenReady()
  Menu.setApplicationMenu(null)
  const win=new BrowserWindow({
    width:1380,height:880,minWidth:980,minHeight:640,show:false,frame:false,
    title:'WorkNook',icon,backgroundColor:'#eaf0ff',autoHideMenuBar:true,
    webPreferences:{...secure,preload:path.join(__dirname,'preload.cjs'),spellcheck:false,backgroundThrottling:!testing}
  })
  const ui=win.webContents
  const send=(cmd,data={})=>{if(!ui.isDestroyed()) ui.send('command',cmd,data)}
  const error=message=>send('materialError',{message})
  const vault=new Vault(path.join(app.getPath('userData'),'Library'),safeStorage)
  vault.onError=error
  const files=new Materials(vault,desktop,win,send)
  const browser=new Browser(win,vault,assets,send,shortcuts)
  let closing=false, tray, secret, timeout, updates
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
    if (secret && clipboard.readText()===secret) clipboard.clear()
    secret=null
  }
  function show() {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  async function check(manual) {
    const result=await net.fetch('https://api.github.com/repos/Jiawang-Hu/WorkNook/releases/latest',
      {signal:AbortSignal.timeout(15000),credentials:'omit'})
    if (!result.ok) throw Error('暂时无法检查更新，请稍后重试。')
    const release=await result.json()
    const next=release.tag_name?.replace(/^v/,'')
    const available=/^\d+\.\d+\.\d+$/.test(next) && next.localeCompare(version,'en',{numeric:true})>0 &&
      release.assets?.some(a=>/win(dows)?[-_.]?(x64|amd64)?.*\.(zip|exe|msi)$/i.test(a.name))
    if (!manual && (!available || vault.state?.ignored===next)) return
    const response=await dialog.showMessageBox(win,{title:'软件更新',
      message:available?'可下载 Windows 版 v'+next:'暂无可用的 Windows 更新',
      detail:'当前版本 v'+version,buttons:available?['打开发行页面','稍后']:['完成'],cancelId:available?1:0})
    if (available && response.response===0) await shell.openExternal('https://github.com/Jiawang-Hu/WorkNook/releases/latest')
    else if (available) { vault.state.ignored=next;vault.changed() }
  }
  ipcMain.on('drop-files',(e,paths)=>{
    if (trusted(e) && !browser.current && Array.isArray(paths)) files.drops=paths.filter(f=>path.isAbsolute(f))
  })
  ipcMain.on('drag-files',(e,owner,ids)=>{
    if (!trusted(e) || browser.current || owner!==files.target.value) return
    try { ui.startDrag({files:files.selected(owner,ids),icon:path.join(assets,'icon.png')}) }
    catch (err) { error(err.message) }
  })
  async function dispatch(d) {
    const {action,value}=d
    if (action==='window') {
      if (value==='close') win.close()
      if (value==='minimize') win.minimize()
      if (value==='maximize') win.isMaximized()?win.unmaximize():win.maximize()
      return true
    }
    if (action==='load') return JSON.stringify((await vault.open()).db)
    if (!vault.state) throw Error('资料库尚未打开')
    switch (action) {
      case 'appVersion': return version
      case 'recentPages': return vault.state.recent
      case 'save': return files.save(d)
      case 'materialTarget': files.setTarget(d);break
      case 'materials':
        if (browser.current) throw Error('请先返回项目详情')
        return files.action(d)
      case 'copy':
        clearCopy()
        clipboard.writeText(value)
        if (d.secret) {
          secret=value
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
  win.on('focus',()=>browser.recover())
  win.on('close',e=>{
    clearCopy()
    send('conceal')
    if (!closing && tray) {e.preventDefault();win.hide()}
  })
  app.on('second-instance',show)
  app.on('before-quit',()=>{
    if (closing) return
    closing=true
    clearInterval(updates)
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
    const auto=()=>check(false).catch(()=>{})
    updates=setInterval(auto,86400000)
    setTimeout(auto,10000).unref()
  }
  await win.loadFile(index)
  return {win,ui,vault,files,browser}
}
if (require.main===module) {
  app.setName('WorkNook')
  app.setAppUserModelId('WorkNook.Workspace')
  const dataRoot=path.join(process.env.LOCALAPPDATA,'WorkNook')
  require('node:fs').mkdirSync(dataRoot,{recursive:true})
  app.setPath('userData',dataRoot)
  app.setPath('sessionData',dataRoot)
  if (!app.requestSingleInstanceLock()) app.quit()
  else start().catch(err=>{dialog.showErrorBox('无法启动 WorkNook',err.message);app.quit()})
}
module.exports={start}
