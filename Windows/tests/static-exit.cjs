'use strict'
const {app,safeStorage}=require('electron')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {setTimeout:wait}=require('node:timers/promises')
const {Vault}=require('../vault.cjs')

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'worknook-exit-test-'))
app.setPath('userData',temp)
app.setPath('sessionData',temp)
const packaged=process.argv[2] || path.join(__dirname,'../../.build/WorkNook-win-x64')
const {start}=packaged==='--development'?require('../main.cjs'):require(path.resolve(packaged,'resources/app.asar/main.cjs'))
async function until(check) {
  for (let i=0;i<150;i++) {
    if (await check()) return
    await wait(50)
  }
  throw Error('静态出口界面等待超时')
}
async function test() {
  const {ui,vault,staticExit}=await start({testing:true})
  const run=code=>ui.executeJavaScript(code)
  const capture=async name=>{
    await ui.capturePage()
    await wait(400)
    fs.writeFileSync(path.join(__dirname,'../../.build',name+'.png'),(await ui.capturePage()).toPNG())
  }
  await until(()=>run("!!$('#dashboard-content')"))
  await run("run('staticExit')")
  await until(()=>run("!!$('.staticExit') && exitStatus.coreReady===true"))
  assert.equal(await run('exitDraft.system'),true)
  assert.equal(await run("$('.exitIPLabel').textContent"),'当前公网出口')
  assert.deepEqual(await run("Array.from($('.exitPageTitle .exitHeaderActions').children,control=>control.dataset.act)"),['exit:refreshStatus'])
  assert.equal(await run("!!$('[name=networkScope]')"),false)
  await capture('windows-static-exit-overview')
  await assert.rejects(run("exitNative('chooseCore')"),/无效的静态出口操作/)
  const initialService=await run("exitNative('status')")
  assert.ok([true,false,null].includes(initialService.serviceInstalled))
  await run("run('settings')")
  await until(()=>run("$('.settingsServiceStatus')?.textContent!=='正在检查安装状态…'"))
  assert.deepEqual(await run("$$('.settingsDialog .settingsRow h3').map(title=>title.textContent)"),['软件更新','网络服务'])
  assert.equal(await run("$('.settingsStaticExit [data-act=\"exit:installNetworkService\"]').disabled"),initialService.serviceInstalled!==false)
  await capture('windows-static-exit-settings')
  // Exercise first installation and an old service without changing the test machine's SCM.
  const installs=[]
  let installed=false,needsUpdate=false
  staticExit.backend=async()=>({async request(req){
    if(req.action==='installNetworkService'){
      installs.push(req.action)
      installed=true;needsUpdate=false
    }
    return {state:'disconnected',serviceInstalled:installed,serviceNeedsUpdate:needsUpdate}
  }})
  for(const updating of [false,true]){
    installed=false;needsUpdate=updating
    await run('refreshExitStatus(true)')
    await until(()=>run("!$('.settingsStaticExit [data-act=\"exit:installNetworkService\"]').disabled"))
    assert.equal(await run("$('.settingsStaticExit [data-act=\"exit:installNetworkService\"]').textContent"),updating?'更新网络服务':'安装网络服务')
    await run(`$('[data-act="exit:installNetworkService"]').click()`)
    await until(()=>run("$('.settingsServiceStatus')?.textContent==='已安装'"))
    assert.equal(await run("$('.settingsStaticExit [data-act=\"exit:installNetworkService\"]').disabled"),true)
  }
  assert.deepEqual(installs,['installNetworkService','installNetworkService'])
  delete staticExit.backend
  await run('dismiss()')

  await run(`(()=>{
    const input=$('#exitCSV'),files=new DataTransfer()
    files.items.add(new File(['ip:port,username,password\\n203.0.113.5:1080,fixture,mock-vault-password'], 'exit.csv'))
    input.files=files.files
    input.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  await until(()=>vault.state.db.staticExit?.exits.length===1)
  const reopened=new Vault(vault.root,safeStorage)
  assert.equal((await reopened.open()).db.staticExit.exits[0].password,'mock-vault-password')
  assert.equal(fs.readFileSync(vault.file).includes(Buffer.from('mock-vault-password')),false)
  await run("commit(()=>{db.staticExit.connection={system:false,scopeChosen:true,useStatic:true,exit:db.staticExit.exits[0].id}})")
  const loaded=new Promise(resolve=>ui.once('did-finish-load',resolve))
  ui.reload()
  await loaded
  await until(()=>run("!!$('#dashboard-content')"))
  await run("run('staticExit')")
  await until(()=>run("exitStatus.coreReady===true && exitStatus.state==='disconnected'"))
  assert.equal(await run('exitDraft.system'),true)
  assert.equal(await run('exitRoute(exitDefaultDraft(),exitLibrary()).system'),true)
  assert.equal(vault.state.db.staticExit.connection.system,false)

  // Exercise the real IPC dispatch with simulated tunnel replies and no UAC prompt.
  const requests=[]
  let valid=true,retired=false,pendingSelection=false
  let finishRefresh
  staticExit.backend=async()=>({
    async request(req) {
      requests.push(req)
      if (req.action==='prewarm') return true
      if (req.action==='startSelectionLatency') return pendingSelection?true:{
        rows:req.subscriptionID==='candidate'?[{name:'first',ok:true,delay:80},{name:'second',ok:true,delay:25}]:
          [{name:'fixture',ok:true,delay:25}]
      }
      if (req.action==='latencyResult') return {pending:true}
      if (req.action==='cancelLatency') return true
      if (req.action==='status') return {state:'disconnected',serviceInstalled:true}
      if (req.action==='subscriptionUsage') return new Promise(resolve=>{
        finishRefresh=()=>resolve({usage:{used:10,total:20}})
      })
      if (req.action==='subscription') return new Promise((_,reject)=>{
        finishRefresh=()=>reject(Error('模拟订阅刷新失败'))
      })
      return {state:'connected',system:valid,dns:valid,serviceInstalled:true,proxy:{password:'local-fixture'}}
    },
    async retire() { retired=true }
  })
  try {
    const selection=await run("exitNative('startSelectionLatency',{text:'fixture-yaml',subscriptionID:'fixture-id',relay:'ignored'})")
    assert.equal(selection.rows[0].delay,25)
    assert.deepEqual(requests.at(-1),{action:'startSelectionLatency',text:'fixture-yaml',subscriptionID:'fixture-id'})
    assert.equal(await run("exitNative('prewarm',{system:false})"),true)
    const connected=await run("exitNative('connect',{system:false})")
    assert.equal(connected.system,true)
    assert.equal(connected.dns,true)
    assert.equal(Object.hasOwn(connected,'proxy'),false)
    pendingSelection=true
    await run(`commit(()=>{
      db.staticExit.subscriptions=[{id:'candidate',name:'模拟订阅',text:'fixture-yaml',nodes:[{name:'first'},{name:'second'}]}]
    })`)
    await run('drawStaticExit()')
    await run(`$('button[data-act="exit:selectSubscription"][data-id="candidate"]').click()`)
    await until(()=>run("!!$('[data-act=\"exit:cancelSubscriptionSwitch\"]')"))
    await until(()=>requests.some(req=>req.action==='startSelectionLatency'&&req.subscriptionID==='candidate'))
    assert.equal(await run("$('[data-act=\"exit:cancelSubscriptionSwitch\"]').closest('[inert]')===null"),true)
    await run(`$('[data-act="exit:cancelSubscriptionSwitch"]').click()`)
    await until(()=>run("!exitWorking"))
    assert.ok(requests.some(req=>req.action==='cancelLatency'))
    assert.notEqual(vault.state.db.staticExit.connection.subscription,'candidate')

    pendingSelection=false
    await run(`commit(()=>{
      Object.assign(db.staticExit.subscriptions[0],{url:'https://example.invalid/fixture',formatVersion:2})
      db.staticExit.connection={subscription:'candidate',relay:''}
      exitDraft=exitDefaultDraft()
    })`)
    await run('drawStaticExit()')
    assert.equal(await run("$('.exitNodeName').textContent"),'自动选择')
    assert.equal(await run("$('[data-act=\"exit:connect\"]').disabled"),false)
    await run("$('.exitNodeTrigger').click()")
    assert.equal(await run("$('#exitNode-0 .exitOptionName').textContent"),'自动选择')
    await run("$('#exitNode-0').click()")
    await until(()=>run("!exitWorking && $('.exitNodeName').textContent==='second'"))
    assert.equal(vault.state.db.staticExit.connection.relay,'')

    for (const action of ['refreshUsage','refresh']) {
      const selector=JSON.stringify(`[data-act="exit:${action}"]`)
      await run(`$(${selector}).click()`)
      await until(()=>!!finishRefresh)
      assert.equal(await run(`$('main.staticExit').hasAttribute('data-working')
        && $(${selector}).getAttribute('aria-busy')==='true'
        && $(${selector}).inert
        && $('.exitNodeTrigger').disabled
        && $('.exitSearch input').inert
        && Number(getComputedStyle($('.exitSource')).opacity)<1`),true)
      assert.equal(await run(`getComputedStyle($(${selector}).querySelector('.icon')).animationName
        ===(matchMedia('(prefers-reduced-motion: reduce)').matches?'none':'updateCheckSpin')`),true)
      finishRefresh()
      finishRefresh=undefined
      await until(()=>run("!exitWorking"))
      assert.equal(await run(`!$('main.staticExit').hasAttribute('data-working')
        && !$(${selector}).hasAttribute('aria-busy') && !$(${selector}).inert && !$('.exitSearch input').inert`),true)
    }
    valid=false
    await assert.rejects(run("exitNative('connect',{system:false})"),/系统出口和 DNS/)
    assert.equal(retired,true)
    assert.ok(requests.filter(req=>['prewarm','connect'].includes(req.action)).every(req=>req.system===true))
  } finally {
    delete staticExit.backend
    await staticExit.close()
  }
  console.log('Windows 静态出口：界面、CSV 加密入库、旧配置兼容及系统 TUN 验证通过')
}

const watchdog=setTimeout(()=>app.exit(2),60000)
test().then(()=>app.quit(),error=>{
  console.error(error)
  app.exit(1)
}).finally(()=>{
  clearTimeout(watchdog)
})
