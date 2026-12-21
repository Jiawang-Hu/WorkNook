'use strict'
const {app,net,BrowserWindow,safeStorage}=require('electron')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const assert=require('node:assert/strict')
const {Vault}=require('../vault.cjs')

const profile=fs.mkdtempSync(path.join(os.tmpdir(),'worknook-reminder-test-'))
app.setPath('userData',profile)
app.setPath('sessionData',profile)
const packaged=process.argv.find(arg=>arg.startsWith('--packaged='))?.slice('--packaged='.length)
const entry=packaged?path.resolve(packaged,'resources/app.asar'):path.join(__dirname,'..')
const {start}=require(path.join(entry,'main.cjs'))
const version=require(path.join(entry,'package.json')).version
const latest=version.split('.').map(Number)
latest[2]++
const next=latest.join('.')
const expected='WorkNook '+next+' 可更新'
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const dialog=()=>BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/update-progress.html'))

async function until(read,message) {
  for (let index=0;index<100;index++) {
    const result=await read()
    if (result) return result
    await sleep(60)
  }
  throw Error(message)
}

async function readyDialog() {
  return until(async()=>{
    const modal=dialog()
    if (!modal) return false
    const heading=await modal.webContents.executeJavaScript('document.querySelector("h1").textContent')
    return heading===expected?modal:false
  },'启动后未自动提示新版')
}

async function test() {
  await app.whenReady()
  const seed=new Vault(path.join(profile,'Library'),safeStorage)
  await seed.open()
  seed.state.ignored=next // Saved by earlier versions when displaying this notice.
  seed.save()

  let release
  const response=new Promise(resolve=>{release=resolve})
  let checks=0
  net.fetch=async url=>{
    if (url.startsWith('https://api.github.com/')) {
      checks++
      await response
      return new Response(JSON.stringify([{
        tag_name:'v'+next,draft:false,prerelease:false,
        assets:[{name:'WorkNook-win-x64.zip',state:'uploaded',size:1024,digest:'sha256:'+'a'.repeat(64)}]
      }]))
    }
    assert.equal(url,'https://github.com/Jiawang-Hu/WorkNook/releases')
    return new Response('',{status:503})
  }
  const {win,ui,vault}=await start()
  await until(()=>win.isVisible() && vault.state,'应用未完成启动')
  assert.equal(checks,1,'应用未主动开始检查更新')
  win.hide()
  release()
  await sleep(200)
  assert.equal(dialog(),undefined,'隐藏窗口期间不应弹出更新')
  win.show()
  win.focus()
  const automatic=await readyDialog()
  automatic.close()
  await until(()=>!dialog(),'更新提示未关闭')
  assert.equal(vault.state.ignored,next,'旧偏好应可正常读取')
  const manual=ui.executeJavaScript('run("checkForUpdates")')
  const manuallyOpened=await readyDialog()
  manuallyOpened.close()
  await manual
  assert.equal(checks,2,'稍后关闭之后仍应允许手动检查')
  console.log('Windows automatic update reminder, legacy ignored version, hidden window and manual retry passed')
}

const watchdog=setTimeout(()=>app.exit(2),20000)
test().then(()=>{
  clearTimeout(watchdog)
  app.quit()
},error=>{
  console.error(error)
  app.exit(1)
})
