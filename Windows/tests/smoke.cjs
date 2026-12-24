'use strict'
const {app}=require('electron')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const http=require('node:http')
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'worknook-test-'))
app.setPath('userData',temp)
app.setPath('sessionData',temp)
const packaged=process.argv.find(arg=>arg.startsWith('--packaged='))?.slice('--packaged='.length) ||
  (process.argv.includes('--packaged')?path.join(__dirname,'../../.build/WorkNook-win-x64'):null)
const {start}=packaged?require(path.resolve(packaged,'resources/app.asar/main.cjs')):require('../main.cjs')
const {Vault}=require('../vault.cjs')
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(fn,message) {
  for(let i=0;i<100;i++) { if(await fn()) return; await sleep(60) }
  throw Error(message)
}
let temporaryFailure=true
const server=http.createServer((req,res)=>{
  if (req.url==='/reconnect' && temporaryFailure) return req.socket.destroy()
  res.setHeader('Content-Type','text/html; charset=utf-8')
  res.end('<title>WorkNook 本地测试</title><h1>项目入口</h1><input placeholder="草稿">')
})
async function test() {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const url='http://127.0.0.1:'+server.address().port+'/'
  const {win,ui,vault,browser,files}=await start({testing:true})
  const run=script=>ui.executeJavaScript(script)
  const screenshot=async name=>{
    await sleep(250)
    await ui.capturePage().catch(()=>{})
    await sleep(400)
    const image=await ui.capturePage()
    fs.writeFileSync(path.join(__dirname,'../../.build/'+name+'.png'),image.toPNG())
  }
  ui.on('console-message',e=>{if(e.level==='error') console.error(e.message)})
  await until(()=>run("!!document.querySelector('#dashboard-content')"),'启动失败 '+await run('document.body.innerText'))
  assert.ok(win.isMinimizable() && win.isMaximizable() && win.isClosable())
  assert.ok(win.getContentBounds().height<win.getBounds().height,'Windows 标题栏应在工作区外')
  assert.equal(await run("document.querySelector('.windowButtons')===null"),true)
  await screenshot('windows-empty')
  await run("run('note')")
  await until(()=>run("!!document.querySelector('#memoHost').shadowRoot?.querySelector('#thought')"),'备忘录启动失败')
  await run(`(async()=>{
    const root=document.querySelector('#memoHost').shadowRoot, el=root.querySelector('#thought')
    el.focus()
    el.innerHTML='第一行<br>第二行'
    el.dispatchEvent(new Event('input',{bubbles:true}))
    if (getComputedStyle(el,'::before').content.includes('此刻')) throw Error('占位文字重叠')
    el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}))
    await memoWorkspace.finish()
    if (JSON.parse(await native('memoLoad')).notes.length!==1) throw Error('速记未保存')
    await run('dashboard')
  })()`)
  await run("run('new')")
  await run("$('#todoName').value='设计稿验收';$('#todoProject').value='WorkNook';run('todoSave')")
  assert.equal(vault.state.db.todos[0].name,'设计稿验收')
  const project=vault.state.db.items[0]
  assert.equal(project.name,'WorkNook')
  assert.ok(fs.statSync(files.folder(project.id)).isDirectory())
  const mail=randomUUID(),other=randomUUID()
  const seed=[{type:'mail',id:mail,name:'演示邮箱',user:'demo@example.org',pass:'mock-pass-123',url},
    {type:'project',id:other,name:'网站开发',url,user:'公司'}]
  await run('commit(()=>db.items.push(...'+JSON.stringify(seed)+'))')
  await run("run('account')")
  await run("run('new')")
  await run("$('#user').value='demo@example.org';$('#pass').value='account-mock';$('#url').value='example.org';run('submit')")
  assert.equal(vault.state.db.items.filter(r=>r.type==='mail').length,1)
  assert.equal(vault.state.db.items.find(r=>r.type==='account')?.pass,'account-mock')
  await screenshot('windows-account')
  await run("run('dashboard')")
  await screenshot('windows-dashboard')
  await run("$('.wg-tile[data-section=todo]').click()")
  const center=selector=>run("(()=>{const r=$("+JSON.stringify(selector)+").getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()")
  const card=await center('.wg-stack .wg-note'),lane=await center('.wg-lane[data-flow=doing]')
  ui.sendInputEvent({type:'mouseDown',...card,button:'left',clickCount:1})
  ui.sendInputEvent({type:'mouseMove',...lane,button:'left',modifiers:['leftButtonDown']})
  await until(()=>run("!!$('.wg-lane.is-target')"),'看板拖动未高亮')
  ui.sendInputEvent({type:'mouseUp',...lane,button:'left',clickCount:1})
  await until(()=>vault.state.db.todos[0].status==='doing','看板拖动状态未保存')
  await screenshot('windows-board')
  await run("run('project')")
  await run('select('+JSON.stringify(other)+')')
  await until(()=>run("!!$('.materials')"),'资料面板未显示')
  await screenshot('windows-project')
  await run("run('open')")
  const web=browser.current
  assert.ok(web,'未能打开项目网页 '+await run("$('#toast').textContent"))
  await until(()=>web.wc.getTitle().includes('本地测试'),'内置网页未加载')
  assert.equal(web.view.getBounds().y,await run("Math.round($('.webPage').getBoundingClientRect().top)"))
  assert.equal(await web.wc.executeJavaScript('typeof require+":"+typeof window.webkit'),'undefined:undefined')
  await web.wc.executeJavaScript('localStorage.setItem("profile","project");document.querySelector("input").value="draft"')
  await run("run('newTab')")
  assert.notEqual(browser.current,web)
  assert.equal(browser.current.wc.session,web.wc.session)
  await run("run('closeActiveTab')")
  assert.equal(browser.current,web)
  await run("run('mail')")
  if (!browser.current) await run("run('open')")
  const box=browser.current
  assert.equal(box.id,mail)
  await until(()=>box.wc.getTitle().includes('本地测试'),'邮箱网页未加载')
  assert.equal(await box.wc.executeJavaScript('localStorage.getItem("profile")'),null)
  await run("run('details')")
  assert.equal(browser.current,null)
  await screenshot('windows-mail')
  await run("run('project')")
  await run("run('open')")
  assert.equal(browser.current,web)
  assert.equal(await web.wc.executeJavaScript('document.querySelector("input").value'),'draft')
  await web.wc.executeJavaScript('document.querySelector("input").dispatchEvent(new Event("input",{bubbles:true}))')
  await until(()=>web.edited,'未记录网页中的输入')
  box.hiddenSince=-Infinity
  await browser.releaseIdle()
  assert.ok(browser.sleeping.has(mail),'闲置且无输入的后台页应可回收')
  assert.equal(browser.current,web)
  await run("run('mail')")
  if (!browser.current) await run("run('open')")
  await until(()=>browser.current?.wc.getTitle().includes('本地测试'),'回收后的邮箱标签未恢复')
  await run("run('details')")
  await run("run('project')")
  await run("run('open')")
  assert.equal(await web.wc.executeJavaScript('document.querySelector("input").value'),'draft')
  await run("run('newTab')")
  const extra=browser.current
  await browser.handle({action:'navigate',value:other,tab:extra.tab,url:'http://127.0.0.1:1/'})
  await until(()=>extra.error,'未显示加载错误')
  await until(()=>run("!!$('.connectionError')"),'未显示重试按钮')
  await browser.handle({action:'navigate',value:other,tab:extra.tab,url})
  await until(()=>extra.wc.getTitle().includes('本地测试'),'失败后改址未恢复')
  const isVisible=win.isVisible
  win.isVisible=()=>true // Exercise foreground recovery while the smoke-test window stays hidden.
  browser.load(extra,url+'reconnect',true)
  await until(()=>extra.error && extra.reconnecting,'临时网络错误没有等待重连')
  await until(()=>run("!!$('.connectionWaiting') && !$('.connectionError')"),'重连期间过早显示失败页')
  temporaryFailure=false
  await until(()=>!extra.error && !extra.reconnecting && extra.wc.getURL()===url+'reconnect','自动重连未恢复网页')
  await until(()=>run("!$('.connectionWaiting') && !$('.connectionError')"),'重连成功后等待提示未消失')
  temporaryFailure=true
  browser.load(extra,url+'reconnect',true)
  await until(()=>extra.error && extra.reconnecting,'重连状态未开始')
  await browser.handle({action:'navigate',value:other,tab:extra.tab,url})
  await until(()=>!extra.error && !extra.reconnecting && extra.wc.getURL()===url,'改址未取消重连状态')
  browser.load(extra,url+'reconnect',true)
  extra.attempt=3 // Exercise the exhausted retry budget without waiting through all backoff delays.
  await until(()=>extra.error && !extra.reconnecting,'重连次数用完后未结束等待')
  await until(()=>run("!!$('.connectionError') && !$('.connectionWaiting')"),'重连失败后未显示错误页')
  win.isVisible=isVisible
  await run("run('closeActiveTab')")
  await run("run('dashboard')")
  browser.close(mail,mail,false)
  browser.close(other,other,false)
  await run('tabGroups.clear();init()')
  await until(()=>browser.pages.size===2,'重载工作空间后未恢复标签')
  assert.equal(browser.current,null)
  await run("run('mail')")
  assert.equal(browser.current,null)
  await run("run('open')")
  await until(()=>browser.current?.wc.getTitle().includes('本地测试'),'恢复主标签失败')
  await run("run('details')")
  vault.flush()
  const restored=await new Vault(vault.root,require('electron').safeStorage).open()
  assert.equal(restored.db.items.find(r=>r.id===mail).pass,'mock-pass-123')
  assert.equal(restored.recent.open[mail],false)
  assert.equal(restored.recent.open[other],true)
  assert.ok(!fs.readFileSync(vault.file).includes('mock-pass-123'))
  await run("run('dashboard')")
  win.setContentSize(1000,650)
  await screenshot('windows-compact')
  assert.ok(await run("$('.brand span').getBoundingClientRect().right <= $('.lights button').getBoundingClientRect().left"),'品牌和折叠按钮重叠')
  await run("$('.lights button').click()")
  assert.ok(await run("$('#root').classList.contains('compact')"))
  await run("$('.lights button').click()")
  // Validate the shared native QR bridge with a fictitious provisioning URI.
  const uri='otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP'
  const qr=await run('native("renderAuthenticatorQR",'+JSON.stringify(uri)+')')
  assert.equal(await run('native("authenticatorQR",'+JSON.stringify(qr)+',{source:"drop"})'),uri)
  // A tree drag should move the selected attachment into another owner using
  // the same gesture and insertion-zone code used by the real UI.
  const child=randomUUID(),childKey=randomUUID(),leaf=randomUUID(),sibling=randomUUID()
  const hierarchy=[
    {type:'project',id:child,name:'资料子项目',user:'个人',parentKey:project.id,materialFolder:childKey},
    {type:'project',id:leaf,name:'末级项目',user:'个人',parentKey:childKey},
    {type:'project',id:sibling,name:'同级项目',user:'个人',parentKey:project.id}
  ]
  await run('commit(()=>db.items.push(...'+JSON.stringify(hierarchy)+'))')
  fs.writeFileSync(path.join(files.folder(project.id),'树测试.txt'),'tree fixture')
  fs.writeFileSync(path.join(files.folder(child),'child.txt'),'child fixture')
  fs.writeFileSync(path.join(files.folder(leaf),'leaf.txt'),'leaf fixture')
  await run("run('project')")
  for (const [selected,attachment] of [[child,'child.txt'],[leaf,'leaf.txt']]) {
    await run(`$('.entries [data-act="select"][data-id="${selected}"]').click()`)
    assert.equal(await run("$('.materialTree')===null"),true,'子项目应直接显示自己的资料列表')
    assert.equal(await run("$('.materials').dataset.owner"),selected)
    await until(()=>run("!!$('.materialList [data-file]')"),'子项目资料列表未载入')
    assert.deepEqual(await run("$$('.materialList [data-file]').map(row=>row.dataset.file)"),[attachment])
  }
  const listRow='.materialList [data-file="leaf.txt"]'
  const leafFolder=files.folder(leaf),siblingFolder=files.folder(sibling)
  const fileClipboard=files.fileClipboard
  let clipboardPaths=[]
  files.fileClipboard=async paths=>{
    if (!paths) return clipboardPaths
    clipboardPaths=paths
    return true
  }
  try {
    await run(`$('${listRow}').click()`)
    ui.sendInputEvent({type:'keyDown',keyCode:'C',modifiers:['control']})
    ui.sendInputEvent({type:'keyUp',keyCode:'C',modifiers:['control']})
    await until(()=>clipboardPaths[0]===path.join(leafFolder,'leaf.txt'),'资料列表 Ctrl+C 未复制所选资料')
    ui.sendInputEvent({type:'keyDown',keyCode:'V',modifiers:['control']})
    ui.sendInputEvent({type:'keyUp',keyCode:'V',modifiers:['control']})
    await until(()=>run(`!!$('.materialList [data-file="leaf (2).txt"]') && !$('.materials').writing`),'资料列表 Ctrl+V 未创建副本')
    assert.ok(fs.existsSync(path.join(leafFolder,'leaf.txt')),'粘贴应保留原件')
  } finally { files.fileClipboard=fileClipboard }
  ui.sendInputEvent({type:'keyDown',keyCode:'A',modifiers:['control']})
  ui.sendInputEvent({type:'keyUp',keyCode:'A',modifiers:['control']})
  await until(()=>run(`$$('.materialList [aria-selected="true"]').length===2`),'资料列表未选中两份资料')
  const listFrom=await center(listRow),listTo=await center(`.entries [data-act="select"][data-id="${sibling}"]`)
  ui.sendInputEvent({type:'mouseDown',...listFrom,button:'left',clickCount:1})
  ui.sendInputEvent({type:'mouseMove',x:listFrom.x,y:listFrom.y+8,modifiers:['leftButtonDown']})
  await until(()=>run("$('.listDragPreview')?.textContent.includes('2 项')"),'资料列表未显示跟随鼠标的拖动预览')
  const previewLeft=await run("$('.listDragPreview').style.left")
  ui.sendInputEvent({type:'mouseMove',...listTo,modifiers:['leftButtonDown']})
  await until(()=>run(`$('.listDragPreview')?.style.left!==${JSON.stringify(previewLeft)}`),'资料列表的拖动预览未跟随鼠标')
  ui.sendInputEvent({type:'mouseUp',...listTo,button:'left',clickCount:1})
  await until(()=>run("!$('.listDragPreview')"),'结束拖动后未移除预览')
  assert.equal(await run("$('.materials').dataset.owner"),leaf)
  assert.deepEqual(fs.readdirSync(leafFolder).sort(),['leaf (2).txt','leaf.txt'])
  assert.deepEqual(fs.readdirSync(siblingFolder),[])
  await run(`$('.entries [data-act="select"][data-id="${project.id}"]').click()`)
  const treeAttachment=owner=>`.materialTree .treeFile[data-owner="${owner}"][data-file="树测试.txt"]`
  const rootAttachment=treeAttachment(project.id)
  await until(()=>run(`!!$('${rootAttachment}')`),'顶层父项目的资料树未显示附件')
  assert.equal(await run("$('.treeList > li').dataset.branch"),project.id)
  assert.equal(await run(`!!$('.treeList [data-branch="${leaf}"]') && !!$('.treeList [data-branch="${sibling}"]') && !$('.treeList [data-branch="${other}"]')`),true)
  assert.equal(await run("!!$('.treeList [data-branch^=\"todo:\"]')"),true)
  const from=await center(rootAttachment),to=await center('[data-drop-owner="'+child+'"]')
  ui.sendInputEvent({type:'mouseDown',...from,button:'left',clickCount:1})
  ui.sendInputEvent({type:'mouseMove',x:from.x,y:from.y+8,modifiers:['leftButtonDown']})
  ui.sendInputEvent({type:'mouseMove',...to,modifiers:['leftButtonDown']})
  await until(()=>run("!!$('.treeDropTarget')"),'资料树拖动目标未高亮')
  ui.sendInputEvent({type:'mouseUp',...to,button:'left',clickCount:1})
  await until(()=>fs.existsSync(path.join(files.folder(child),'树测试.txt')),'资料树拖动未移动文件')
  assert.equal(fs.existsSync(path.join(files.folder(project.id),'树测试.txt')),false)
  await until(()=>run("!!$('.materialTree .treeFile') && !$('.materialTree').writing"),'资料树拖动后未刷新')
  let dragItem
  const startDrag=ui.startDrag
  ui.startDrag=item=>{dragItem=item}
  try {
    async function checkDragOut(selector,expected,started) {
      dragItem=undefined
      const point=await center(selector)
      await run("document.addEventListener('pointerdown',e=>window.testPointer=e.pointerId,{once:true,capture:true})")
      ui.sendInputEvent({type:'mouseDown',...point,button:'left',clickCount:1})
      ui.sendInputEvent({type:'mouseMove',x:point.x+8,y:point.y,modifiers:['leftButtonDown']})
      await until(()=>run(started),'资料未进入拖出状态')
      await run("document.dispatchEvent(new PointerEvent('pointermove',{pointerId:window.testPointer,button:0,buttons:1,clientX:-10,clientY:100,bubbles:true}))")
      await until(()=>dragItem,'资料拖出未交给 Windows 原生拖放')
      assert.deepEqual(dragItem.files,[expected])
      assert.ok(!dragItem.icon.isEmpty())
      ui.sendInputEvent({type:'mouseUp',...point,button:'left',clickCount:1})
    }
    await checkDragOut(treeAttachment(child),path.join(files.folder(child),'树测试.txt'),"!$('.treeDragPreview').hidden")
    await run(`$('.entries [data-act="select"][data-id="${leaf}"]').click()`)
    await until(()=>run(`!!$('${listRow}')`),'子项目的资料列表未显示原文件')
    await checkDragOut(listRow,path.join(leafFolder,'leaf.txt'),"!!$('.listDragPreview')")
  } finally { ui.startDrag=startDrag }
  await run("run('mail')")
  const gmailTestURL=url+'gmail-fixture'
  const gmailURL=await run('providers.Gmail')
  await run('providers.Gmail='+JSON.stringify(gmailTestURL))
  const mailboxField=(selector,value)=>run(`{
    const field=$(${JSON.stringify(selector)})
    field.value=${JSON.stringify(value)}
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }`)
  const mailboxSubmit='#dialog button[type=submit]'
  await run("run('new')")
  await mailboxField('#user','New@GMAIL.com')
  assert.equal(await run("$('.provider[aria-pressed=true]').dataset.id"),'Gmail')
  assert.equal(await run(`$(${JSON.stringify(mailboxSubmit)}).textContent`),'保存并打开登录页')
  await mailboxField('#user','new@unknown.example')
  assert.equal(await run("$('.provider[aria-pressed=true]')===null"),true)
  assert.equal(await run(`$(${JSON.stringify(mailboxSubmit)}).textContent`),'保存')
  await mailboxField('#user','New@GMAIL.com')
  await run(`$(${JSON.stringify(mailboxSubmit)}).click()`)
  await until(()=>browser.current?.url===gmailTestURL||browser.current?.wc.getURL()===gmailTestURL,'自动匹配 Gmail 后未打开邮箱')
  assert.equal(vault.state.db.items.find(row=>row.id===browser.current.id).user,'New@GMAIL.com')
  await run('providers.Gmail='+JSON.stringify(gmailURL))
  await run("run('new')")
  await run("run('provider',$('.provider.custom'))")
  await mailboxField('#user','custom@gmail.com')
  assert.equal(await run("$('.provider[aria-pressed=true]').dataset.id"),'custom')
  await mailboxField('#url',url)
  assert.equal(await run(`$(${JSON.stringify(mailboxSubmit)}).textContent`),'保存并打开登录页')
  await mailboxField('#url','')
  assert.equal(await run(`$(${JSON.stringify(mailboxSubmit)}).textContent`),'保存')
  await run(`$(${JSON.stringify(mailboxSubmit)}).click()`)
  await until(()=>run("!!$('.mailDetail')&&current().user==='custom@gmail.com'"),'未填写网址的邮箱未保存')
  assert.equal(browser.current,null)
  assert.equal(vault.state.db.items.find(row=>row.user==='custom@gmail.com').url,'')
  await run("$('.mailDetail [data-act=open]').click()")
  assert.equal(await run("$('#toast').textContent"),'请先添加邮箱登录网址')
  assert.equal(browser.current,null)
  await run("$('.mailDetail [data-act=setMailURL]').click()")
  assert.equal(await run("$('#dialog h2').textContent"),'编辑邮箱')
  await run("run('close')")
  await run("run('dashboard')")
  if (process.argv.includes('--login')) {
    // Serve all login documents in-memory inside their own test partitions.
    const qqFrame='https://graph.qq.com/connect/?appid=102013353&redirect_uri=https%3A%2F%2Fwx.mail.qq.com%2Flist%2Freadtemplate'
    const qqInbox='https://wx.mail.qq.com/home/index'
    const landing='https://www.microsoft.com/zh-cn/microsoft-365/outlook/email-and-calendar-software-microsoft-outlook'
    const picker='https://outlook.live.com/mail/?prompt=select_account'
    const rows=[
      {url:'https://login.example.test/',login:'https://login.example.test/',user:'unit@example.test'},
      {url:'https://outlook.live.com/mail/',login:'https://login.live.com/login.srf',user:'unit@outlook.com'},
      {url:'https://outlook.office.com/mail/',login:'https://login.microsoftonline.com/',user:'work@contoso.test'},
      {url:'https://mail.google.com/',login:'https://accounts.google.com/v3/signin/identifier?service=mail',user:'unit@gmail.com'},
      {url:'https://www.icloud.com/mail/',login:'https://www.icloud.com/mail/',user:'unit@icloud.com'},
      {url:'https://mail.qq.com/',login:qqFrame,user:'123456789@qq.com'}
    ].map(row=>({...row,type:'mail',id:randomUUID(),pass:'demo-secret'}))
    await run('commit(()=>db.items.push(...'+JSON.stringify(rows)+'))')
    // A fully transparent native window can stop receiving compositor frames
    // on Windows, losing mouse events on a newly navigated page.
    win.setOpacity(0.03)
    win.show()
    win.focus()
    const reply=html=>new Response(html,{headers:{'content-type':'text/html; charset=utf-8'}})
    const pair='<form method="post" action="/login"><input name="username" autocomplete="username"><input name="password" type="password" autocomplete="current-password"><button>Sign in</button></form>'
    const firstStep='<form method="post" action="/signin"><input name="identifier" type="email" autocomplete="username"><button>Next</button></form>'
    async function typeAccount(wc,frame,value) {
      wc.focus()
      await frame.executeJavaScript("(()=>{const field=document.querySelector('input:not([type=hidden])');field.value='';field.focus()})()")
      await wc.insertText(value)
      await until(()=>frame.executeJavaScript("document.activeElement.value").then(text=>text===value),'模拟手动输入未完成')
      await until(()=>!browser.offer,'手动输入后登录建议仍然打开')
      await frame.executeJavaScript('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))')
    }
    async function enterAccount(wc,frame,value) {
      await typeAccount(wc,frame,value)
      wc.sendInputEvent({type:'keyDown',keyCode:'Return'})
      wc.sendInputEvent({type:'char',keyCode:'Return'})
      wc.sendInputEvent({type:'keyUp',keyCode:'Return'})
    }
    async function clickLogin(wc,frame,value) {
      await typeAccount(wc,frame,value)
      const button=await frame.executeJavaScript("document.querySelector('button').getBoundingClientRect().toJSON()")
      const x=Math.round(button.x+button.width/2),y=Math.round(button.y+button.height/2)
      wc.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1})
      wc.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1})
    }
    for (const row of rows) {
      const qq=row.login===qqFrame
      const microsoft=row.url==='https://outlook.live.com/mail/',office=row.url==='https://outlook.office.com/mail/',google=row.url==='https://mail.google.com/',icloud=row.url==='https://www.icloud.com/mail/'
      const twoSteps=!qq && !office && row.login!==row.url
      const visited=[]
      let signedIn=false,aliasInbox=false
      const redirect=location=>new Response(null,{status:302,headers:{location}})
      const profile=browser.profile(row)
      profile.protocol.handle('https',({url})=>{
        visited.push(url)
        if (row.url==='https://login.example.test/' && url===row.url+'inbox') return reply('<title>Mailbox - webpage account</title><header><a href="/logout">Sign out</a></header><main>Inbox</main>')
        if (icloud && url==='https://setup.icloud.com/setup/ws/1/accountLogin') {signedIn=true;return reply('{}')}
        if (icloud && url==='https://setup.icloud.com/setup/ws/1/validate') return reply(JSON.stringify({dsInfo:{},webservices:{mail:{status:'active'}}}))
        if (icloud && url===row.url) return signedIn?reply('<title>iCloud Mail</title><header><a href="/logout">Sign out</a></header><main>Inbox</main>'):
          reply('<title>Sign in</title>'+pair)
        if (qq && url===row.url) return reply('<title>QQ邮箱</title><iframe style="margin:75px 0 0 67px;border:5px solid;transform:scale(.9);transform-origin:top left" src="'+qqFrame+'" width="350" height="300"></iframe>')
        if (qq && url===qqInbox) return reply('<title>QQ邮箱</title><header><span>987654321@qq.com</span></header><main>sender@qq.com</main>')
        if (qq) return reply('<title>QQ登录</title><div class="password-login-panel"><p>账密登录</p><input style="width:240px" name="qq" type="text" autocomplete="off" placeholder="请输入QQ号"><p><input style="width:240px" name="password" type="password" autocomplete="current-password"></p><input type="checkbox"><button>登录</button></div>')
        if (microsoft && url===row.url) return signedIn?reply(aliasInbox?
          '<title>Inbox - outlook_0123456789ABCDEF@outlook.com - Outlook</title><main id="MainModule">Inbox</main>':
          '<title>Inbox - unit@outlook.com - Outlook</title>'):redirect(landing)
        if (office && url===row.url) return signedIn?reply('<title>Inbox - Work - Outlook</title><main>Inbox</main>'):redirect(row.login)
        if (microsoft && url===picker) return redirect(row.login)
        if (microsoft && url===landing) return reply('<title>Microsoft Outlook</title>产品介绍')
        if (google && url===row.url+'mail/') return redirect(row.url+'mail/u/0/')
        if (google && url===row.login) return reply(`<title>Gmail</title><h1>登录</h1>
          <form method="post" action="/v3/signin/identifier">
            <input name="identifier" id="identifierId" type="text" autocomplete="username">
            <input type="password" name="hiddenPassword" aria-hidden="true" style="display:none">
            <button id="identifierNext" name="action"><span>下一步</span></button>
          </form>`)
        if (google && url.split('#')[0]===row.url+'mail/?authuser=1') return reply('<title>Sign in</title><input id="identifierId"><a href="https://accounts.google.com/SignOutOptions">Link outside header</a>')
        if (google && url===row.url+'mail/u/0/') {
          if (signedIn) return reply('<title>Inbox - Gmail</title><div id="gb"><a href="https://accounts.google.com/SignOutOptions" aria-label="Google Account (new@gmail.com)">Account</a></div><main>sender@gmail.com</main>')
          const page=browser.current
          assert.ok(page.retry && page.request===url,'Gmail 同源邮箱入口重定向后应保持可重试')
          return redirect(row.login)
        }
        return reply('<title>Sign in</title>'+ (twoSteps?firstStep:pair))
      })
      await run("run('mail')")
      await run('select('+JSON.stringify(row.id)+')')
      if (!browser.current) await run("run('open')")
      const wc=browser.current.wc
      // The test window must still deliver focus and visibility events.
      wc.setBackgroundThrottling(false)
      wc.on('preload-error',(_,file,err)=>console.error(file,err))
      await until(()=>wc.mainFrame.framesInSubtree.some(f=>f.url===row.login),'模拟邮箱未加载 '+row.login)
      if (microsoft) assert.equal(visited.filter(url=>url===picker).length,1,'Outlook 介绍页应自动转到登录入口一次')
      if (google) assert.ok(visited.includes(row.url+'mail/')&&!visited.includes(row.url),'Gmail 应直接打开邮箱入口')
      const frame=wc.mainFrame.framesInSubtree.find(f=>f.url===row.login)
      await until(()=>frame.executeJavaScript('!!document.querySelector("input")'),'模拟登录框未加载')
      assert.equal(await frame.executeJavaScript('typeof require+":"+typeof process+":"+typeof window.webkit'),'undefined:undefined:undefined')
      await frame.executeJavaScript('window.submits=0;document.addEventListener("submit",e=>{e.preventDefault();++submits})')
      wc.focus()
      await frame.executeJavaScript('document.querySelector("input").focus()')
      const checkSuggestion=async()=>{
        await until(()=>browser.offer?.visible && browser.offer.frame===frame,'登录建议没有出现 '+row.login)
        const popup=browser.suggestion
        assert.equal(popup.isFocusable(),false,'填充建议不应抢占登录框焦点')
        await until(()=>popup.webContents.executeJavaScript('document.querySelector("strong").textContent')
          .then(label=>label===row.user),'登录建议账号不正确')
        const field=await frame.executeJavaScript('document.activeElement.getBoundingClientRect().toJSON()')
        if (qq) {
          const owner=await wc.executeJavaScript('document.querySelector("iframe").getBoundingClientRect().toJSON()')
          field.x=owner.x+(5+field.x)*.9
          field.y=owner.y+(5+field.y)*.9
          field.width*=.9
          field.height*=.9
        }
        const bounds=browser.current.view.getBounds(),content=win.getContentBounds(),popupBounds=popup.getContentBounds()
        const width=Math.min(Math.max(200,Math.round(field.width)),420,bounds.width)
        const expectedX=content.x+bounds.x+Math.max(0,Math.min(Math.round(field.x),bounds.width-width))
        const expectedY=content.y+bounds.y+Math.round(field.y+field.height)+4
        assert.ok(Math.abs(popupBounds.x-expectedX)<=3 && Math.abs(popupBounds.y-expectedY)<=3,
          '建议应紧贴输入框下方 '+row.login+' '+JSON.stringify({popupBounds,expectedX,expectedY}))
        return popup
      }
      const clickSuggestion=async()=>{
        const popup=await checkSuggestion()
        popup.webContents.sendInputEvent({type:'mouseDown',x:20,y:20,button:'left',clickCount:1})
        popup.webContents.sendInputEvent({type:'mouseUp',x:20,y:20,button:'left',clickCount:1})
      }
      if (row.login===row.url) {
        await checkSuggestion()
        wc.sendInputEvent({type:'keyDown',keyCode:'Return'})
        wc.sendInputEvent({type:'keyUp',keyCode:'Return'})
      } else {
        if (qq) {
          await checkSuggestion()
          const previous=browser.offer.id
          await frame.executeJavaScript('document.querySelector("[type=password]").focus()')
          await until(()=>browser.offer?.visible && browser.offer.id!==previous,'QQ 密码框建议没有更新')
        }
        await clickSuggestion()
      }
      const expected=qq?row.user.split('@')[0]:row.user
      await until(()=>frame.executeJavaScript('document.querySelector("input").value')
        .then(value=>value===expected),'选择建议后账号没有填入 '+row.login)
      if (twoSteps) {
        await frame.executeJavaScript('document.body.innerHTML='+JSON.stringify('<h1>Sign in</h1><form><input type="hidden" name="username" value="'+row.user+'"><input type="password" autocomplete="current-password"><button>Sign in</button></form>')+';document.querySelector("[type=password]").focus()')
        await clickSuggestion()
      }
      await until(()=>frame.executeJavaScript('document.querySelector("[type=password]").value==="demo-secret"'),'选择建议后密码没有填入 '+row.login)
      assert.equal(await frame.executeJavaScript('submits'),0)
      if (row.url==='https://login.example.test/') {
        await frame.executeJavaScript(`document.querySelector('form').addEventListener('submit',event=>{
          event.preventDefault()
          location.href=${JSON.stringify(row.url+'inbox')}
        })`)
        await clickLogin(wc,frame,'New.Custom.Account')
        await until(()=>vault.state.db.items.find(item=>item.id===row.id).user==='New.Custom.Account','自定义邮箱未同步手填账号')
        await until(()=>run("$('.tabName').textContent.trim()==='New.Custom.Account'"),'自定义邮箱标签未保留手填账号')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).pass,'')
      }
      if (google) {
        // Sign in with a different account without using a credential suggestion.
        await browser.handle({action:'home',value:row.id})
        await until(()=>browser.current.committed && browser.current.titleReady && wc.getURL()===row.login,'未重新打开 Google 登录页')
        await until(()=>wc.executeJavaScript('!!document.querySelector("input")'),'Google 手动登录框未加载')
        signedIn=true
        // A real submit immediately replaces the login document. There must
        // be no delay or test-only confirmation between the click and redirect.
        await wc.executeJavaScript(`document.querySelector('form').addEventListener('submit',event=>{
          event.preventDefault()
          location.href="https://mail.google.com/mail/u/0/"
        })`)
        await typeAccount(wc,wc.mainFrame,'NewLogin@gmail.com')
        const next=await wc.executeJavaScript("document.querySelector('button').getBoundingClientRect().toJSON()")
        const x=Math.round(next.x+next.width/2),y=Math.round(next.y+next.height/2)
        wc.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1})
        wc.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1})
        await until(()=>vault.state.db.items.find(item=>item.id===row.id).user==='NewLogin@gmail.com','手动登录后邮箱地址未同步')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).pass,'','换号后不得保留旧密码')
        // The sign-in UI can handle Next before the click reaches document,
        // replacing the entire identifier form with a password challenge.
        await browser.handle({action:'navigate',value:row.id,tab:browser.current.tab,url:row.login})
        await until(()=>wc.getURL()===row.login && browser.current.titleReady,'未返回 Gmail 账号输入页')
        await wc.executeJavaScript(`window.addEventListener('click',event=>{
          if (!event.target.closest('#identifierNext')) return
          event.preventDefault()
          event.stopPropagation()
          history.pushState({},'', '/v3/signin/challenge/pwd')
          document.body.innerHTML='<form><input type="password" autocomplete="current-password"><button>下一步</button></form>'
        },true)`)
        await clickLogin(wc,wc.mainFrame,'Other.Login@gmail.com')
        await until(()=>wc.getURL().endsWith('/challenge/pwd'),'未进入 Google 密码页')
        await until(()=>browser.current.mailLogin?.value==='Other.Login@gmail.com','Google 分步登录丢失手填账号')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).user,'NewLogin@gmail.com','密码页不能确认换号')
        await wc.executeJavaScript('location.href="https://mail.google.com/mail/?authuser=1#inbox";void 0')
        await until(()=>wc.getURL().endsWith('#inbox') && wc.getTitle()==='Sign in' && !wc.isLoading(),'未进入 Gmail 中间页面')
        await until(()=>browser.current.mailLogin?.checkedNavigation && !browser.current.readingMailboxSession,'未检查 Gmail 登录状态')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).user,'NewLogin@gmail.com','未登录的 Gmail 入口不能确认换号')
        await wc.executeJavaScript(`document.body.innerHTML='<div id="gb"><a href="https://accounts.google.com/SignOutOptions?authuser=1">Account</a></div><main>different@example.test</main>'
          document.title='Inbox - Gmail'`)
        await until(()=>vault.state.db.items.find(item=>item.id===row.id).user==='Other.Login@gmail.com','Gmail 收件箱没有确认换号')
        await until(()=>run("$('.tabName').textContent.trim()==='Other.Login@gmail.com' && $('.entries').textContent.includes('Other.Login@gmail.com')"),'Gmail 列表或主标签仍显示旧账号')
      }
      if (microsoft) {
        signedIn=true
        await browser.handle({action:'home',value:row.id})
        await until(()=>wc.getTitle().startsWith('Inbox'),'已登录 Outlook 应直接保留收件箱')
        assert.equal(visited.filter(url=>url===picker).length,1,'已有登录不应再次打开账号选择器')
        await browser.handle({action:'navigate',value:row.id,tab:browser.current.tab,url:landing})
        await until(()=>wc.getTitle()==='Microsoft Outlook','手动访问介绍页应保留原导航')
        assert.equal(visited.filter(url=>url===picker).length,1)
        aliasInbox=true
        await wc.executeJavaScript('document.title="Inbox - webpage@outlook.com - Outlook"')
        await wc.executeJavaScript('location.href='+JSON.stringify(row.url)+';void 0')
        await until(()=>wc.getURL()===row.url && browser.current.titleReady,'Outlook 模拟收件箱未打开')
        assert.equal(await run("$('.tabName').textContent.trim()"),row.user)
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).user,row.user)
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).pass,'demo-secret')
        await browser.handle({action:'navigate',value:row.id,tab:browser.current.tab,url:row.login})
        await until(()=>wc.getURL()===row.login && browser.current.titleReady,'未进入 Outlook 换号登录页')
        await wc.executeJavaScript(`document.querySelector('form').addEventListener('submit',event=>{
          event.preventDefault()
          document.title='Wrong credentials'
        })`)
        await clickLogin(wc,wc.mainFrame,'Rejected@Example.test')
        await until(()=>browser.current.mailLogin?.value==='Rejected@Example.test','Outlook 未记录手动提交的账号')
        await until(()=>wc.getTitle()==='Wrong credentials','Outlook 模拟提交未显示错误')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).user,row.user,'登录失败不应更新账号')
        // Outlook's personal-account flow can replace the first step directly
        // on a localized submit control, before showing the password page.
        await wc.executeJavaScript(`document.body.innerHTML=
          '<form id="i0281" method="post" action="/ppsecure/post.srf"><input id="i0116" name="loginfmt" type="text" autocomplete="username" placeholder="电子邮件、电话或 Skype"><input type="submit" value="下一步"></form>';
          document.querySelector('form').addEventListener('submit',event=>{
            event.preventDefault()
            document.body.innerHTML='<form><input name="passwd" type="password" autocomplete="current-password"><button>登录</button></form>'
          })`)
        await typeAccount(wc,wc.mainFrame,'ActualLogin@Example.test')
        const submit=await wc.executeJavaScript("document.querySelector('[type=submit]').getBoundingClientRect().toJSON()")
        const x=Math.round(submit.x+submit.width/2),y=Math.round(submit.y+submit.height/2)
        wc.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1})
        wc.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1})
        await until(()=>browser.current.mailLogin?.value==='ActualLogin@Example.test','Outlook 未采用重试时提交的账号')
        await until(()=>wc.executeJavaScript("!!document.querySelector('[name=passwd]')"),'未进入 Microsoft 密码步骤')
        // Switching temporarily to another mailbox while signing in must not
        // erase this tab's submitted identity.
        const outlookPage=browser.current
        await run('select('+JSON.stringify(rows[0].id)+')')
        assert.notEqual(browser.current,outlookPage)
        await wc.executeJavaScript('location.href='+JSON.stringify(row.url)+';void 0')
        await until(()=>vault.state.db.items.find(item=>item.id===row.id).user==='ActualLogin@Example.test','Outlook 内部标识覆盖了登录时手填的账号')
        await run('select('+JSON.stringify(row.id)+')')
        await wc.executeJavaScript('document.title="Inbox - another@outlook.com - Outlook"')
        await until(()=>run("$('.tabName').textContent.trim()==='ActualLogin@Example.test'"),'Outlook 标签没有同步手填账号')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).pass,'')
      }
      if (office) {
        signedIn=true
        await wc.executeJavaScript(`document.querySelector('form').addEventListener('submit',event=>{
          event.preventDefault()
          location.href=${JSON.stringify(row.url)}
        })`)
        await clickLogin(wc,frame,'New.Work.Login@contoso.com')
        await until(()=>vault.state.db.items.find(item=>item.id===row.id).user==='New.Work.Login@contoso.com','Microsoft 365 未同步手填账号')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).pass,'')
        await until(()=>run("$('.tabName').textContent.trim()==='New.Work.Login@contoso.com'"),'Microsoft 365 标签未保留手填账号')
      }
      if (icloud) {
        await wc.executeJavaScript(`document.querySelector('form').addEventListener('submit',event=>{
          event.preventDefault()
          fetch('https://setup.icloud.com/setup/ws/1/accountLogin',{method:'POST'}).then(()=>{
            location.reload()
          })
        })`)
        await clickLogin(wc,frame,'Actual.Apple.Login@icloud.com')
        await until(()=>vault.state.db.items.find(item=>item.id===row.id).user==='Actual.Apple.Login@icloud.com','iCloud 登录后未同步手填账号')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).pass,'')
        await until(()=>run("$('.tabName').textContent.trim()==='Actual.Apple.Login@icloud.com'"),'iCloud 标签未保留手填账号')
      }
      if (qq) {
        assert.equal(await frame.executeJavaScript('document.querySelector("[type=checkbox]").checked'),false)
        const untrusted=qqFrame.replace('102013353','999')
        await wc.executeJavaScript('document.querySelector("iframe").src='+JSON.stringify(untrusted))
        await until(()=>wc.mainFrame.frames.some(f=>f.url===untrusted),'模拟非邮箱 QQ 登录框未加载')
        const bad=wc.mainFrame.frames.find(f=>f.url===untrusted)
        await until(()=>bad.executeJavaScript('!!document.querySelector("input")'),'模拟非邮箱 QQ 登录框未加载')
        await bad.executeJavaScript('document.querySelector("input").focus()')
        await sleep(300)
        assert.equal(browser.offer,null,'不应为其他 QQ Connect 应用提供邮箱密码')
        assert.equal(await bad.executeJavaScript('document.querySelector("input").value'),'')
        await enterAccount(wc,bad,'876543210')
        assert.equal(browser.current.mailLogin,null)
        await wc.executeJavaScript('document.querySelector("iframe").src='+JSON.stringify(qqFrame))
        await until(()=>wc.mainFrame.frames.some(f=>f.url===qqFrame),'QQ 邮箱登录框未重新加载')
        const qqLogin=wc.mainFrame.frames.find(f=>f.url===qqFrame)
        await until(()=>qqLogin.executeJavaScript('!!document.querySelector("input")'),'模拟 QQ 邮箱登录框未加载')
        await enterAccount(wc,qqLogin,'234567890')
        await until(()=>browser.current.mailLogin?.value==='234567890','QQ 未记录手动提交的号码')
        await wc.executeJavaScript('location.href='+JSON.stringify(qqInbox)+';void 0')
        await until(()=>vault.state.db.items.find(item=>item.id===row.id).user==='234567890@qq.com','QQ 邮箱未同步手填号码')
        await until(()=>run("$('.tabName').textContent.trim()==='234567890'"),'QQ 标签未保留手填号码')
        assert.equal(vault.state.db.items.find(item=>item.id===row.id).pass,'')
      }
    }
    const legacy={type:'mail',id:randomUUID(),name:'旧邮箱',user:'',pass:'',url:'https://legacy-login.example.test/'}
    await run('commit(()=>db.items.push('+JSON.stringify(legacy)+'))')
    browser.profile(legacy).protocol.handle('https',()=>reply('<title>Sign in</title>'+pair))
    await run("run('mail')")
    await run('select('+JSON.stringify(legacy.id)+')')
    if (!browser.current) await run("run('open')")
    const oldPage=browser.current.wc
    await until(()=>oldPage.executeJavaScript('!!document.querySelector("input")'),'旧邮箱登录页未打开')
    oldPage.focus()
    await oldPage.executeJavaScript('document.querySelector("input").focus()')
    await until(()=>browser.offer?.visible && browser.offer.actions[0]==='prepareLogin','旧邮箱没有添加账号密码入口')
    browser.suggestion.webContents.sendInputEvent({type:'mouseDown',x:20,y:20,button:'left',clickCount:1})
    browser.suggestion.webContents.sendInputEvent({type:'mouseUp',x:20,y:20,button:'left',clickCount:1})
    await until(()=>run("!!$('#dialog')?.dataset.fillOrigin"),'添加账号密码编辑框未打开')
    await run("$('#user').value='legacy@example.test';$('#pass').value='mock-legacy';run('submit')")
    await until(()=>oldPage.executeJavaScript('document.querySelector("input").value==="legacy@example.test" && document.querySelector("[type=password]").value==="mock-legacy"'),'保存旧邮箱账号密码后未填充')
    assert.equal(vault.state.db.items.find(item=>item.id===legacy.id).pass,'mock-legacy')
    win.hide()
    console.log('Isolated HTTPS login: custom mail, Outlook, Microsoft 365, Gmail, iCloud, QQ iframe and destination checks passed')
  }
  console.log('Windows workspace, DPAPI, tasks, files, tabs and session isolation passed')
}
const watchdog=setTimeout(()=>app.exit(2),75000)
let failed=false
test().catch(err=>{console.error(err);failed=true}).finally(()=>{
  clearTimeout(watchdog)
  server.closeAllConnections()
  server.close()
  if (failed) app.exit(1)
  else app.quit()
})
