import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import {webcrypto as crypto} from 'node:crypto'

const ctx=vm.createContext({URL,crypto,window:{webkit:{messageHandlers:{desktop:{
 postMessage:()=>new Promise(()=>{})
}}}},document:{addEventListener(){}}})
for(const file of ['icons','accounts','login','tabs','app']){
 vm.runInContext(readFileSync(new URL('../UI/'+file+'.js',import.meta.url),'utf8'),ctx)
}
const {accountGroups,accountLabel,accountDetail,accountList}=ctx
const rows=[
 {id:'1',name:'Claude Pro（个人）',user:'a@example.com',url:'https://claude.ai/',pass:'test-only'},
 {id:'2',name:'Work',user:'b@example.com',url:'https://github.com/login',usage:'工作'},
 {id:'3',name:'Claude Team',user:'c@example.com',url:'https://www.claude.ai/login',usage:'团队'},
 {id:'4',name:'Claude',user:'d@example.com',url:'https://example.org/claude.ai'}
]

test('group by platform in display order without changing the records',()=>{
 const copy=structuredClone(rows)
 const groups=accountGroups(rows,'')
 assert.deepEqual(Array.from(groups,g=>g.service),['Claude','GitHub','example.org'])
 assert.deepEqual(Array.from(groups[0].entries,e=>e.r.id),['1','3'])
 assert.deepEqual(rows,copy)
 const html=accountList(groups,rows.length,'','1')
 assert.equal(html.match(/<details /g).length,3)
 assert.equal(html.match(/<details class="accountGroup" open/g).length,1)
 assert.match(html,/全部<span class="accountCount">4/)
 assert.deepEqual([...html.matchAll(/data-act="rowMore"[^>]*data-id="([^"]+)"/g)].map(m=>m[1]),['1','3','2','4'])
 assert.match(html,/<span class="truncate">a@example\.com<\/span>/)
 assert.doesNotMatch(html,/test-only|Claude Pro|Claude Team/)
})

test('legacy entries without a login stay identifiable in the list',()=>{
 const legacy={id:'older',name:'旧账号名称'}
 const groups=accountGroups([legacy],'')
 assert.equal(groups[0].service,'未设置网站')
 assert.equal(groups[0].entries[0].title,legacy.name)
 assert.doesNotMatch(accountDetail(legacy),/旧账号名称|data-key="user"/)
})

test('search login accounts, website names and domains without matching hidden fields or URL paths',()=>{
 const sample=[...rows,{id:'5',name:'测试账号',user:'test@example.com',platformName:'我的测试平台',
  url:'https://tools.example.test/private?token=hidden',note:'待处理的事项',pass:'secret-only'}]
 const ids=query=>Array.from(accountGroups(sample,query).flatMap(g=>g.entries),e=>e.r.id)
 for(const [query,expected] of [['github',['2']],['团队',[]],['a@example',['1']],['claude.ai',['1','3']],
  ['www.claude.ai',['3']],['我的测试平台',['5']],['测试账号',[]],['事项',[]],['private',[]],['hidden',[]],['test-only',[]],['secret-only',[]]]){
  assert.deepEqual(ids(query),expected)
 }
 const html=query=>accountList(accountGroups(sample,query),1,query,'5')
 assert.match(html('test@example'),/<span class="truncate">test@example\.com<\/span>/)
 assert.match(html('tools.example'),/<small>tools.example.test<\/small>/)
})

test('head the detail with the website and show the login account once',()=>{
 const html=accountDetail({...rows[0],name:'旧账号名',note:'旧版备注',usage:'旧版用途',
  totp:{secret:'JBSWY3DPEHPK3PXP',digits:6,period:30,algorithm:'SHA1'}})
 assert.doesNotMatch(html,/test-only|旧账号名|旧版备注|旧版用途|验证码|setupOTP|JBSWY3DPEHPK3PXP/)
 assert.equal(html.match(/class="field"/g).length,3)
 assert.match(html,/<h1 title="Claude">Claude<\/h1>/)
 assert.equal(html.match(/a@example\.com/g).length,1)
 assert.match(accountDetail(rows[3]),/<h1 title="example\.org">example\.org<\/h1>/)
 assert.match(accountDetail({...rows[0],platformName:'<b>测试网站</b>'}),/>&lt;b&gt;测试网站&lt;\/b&gt;<\/h1>/)
 assert.match(html,/data-act="reveal"/)
 assert.match(html,/class="link" data-act="open"/)
 assert.match(html,/class="primary" data-act="loginAccount"/)
 const empty=accountDetail({name:'Example',user:'test'})
 assert.doesNotMatch(empty,/data-act="reveal"|data-key="pass"/)
 assert.match(empty,/data-act="loginAccount" disabled/)
})

test('a matching mailbox links automatically, including older and duplicate addresses',()=>{
 const mail={id:'a',type:'mail',name:'工作',url:'https://mail.google.com/',user:'One@example.test',pass:'mail-only'}
 const account={id:'site',type:'account',user:' one@EXAMPLE.test ',url:'https://github.com/',pass:'site-only'}
 ctx.data={items:[account,mail,
  {...mail,id:'b',user:'',name:'second@example.test'},
  {...mail,id:'c',user:'',name:'Gmail 2',detectedAccount:'third@example.test'},
  {...mail,id:'d',user:'',name:'Outlook',detectedAccount:'Some Name'},
  {...mail,id:'retired',sample:true},
  {...mail,id:'project',type:'project'}]}
 vm.runInContext('db=data',ctx)
 const before=structuredClone(ctx.data)
 const {resolve}=ctx.accountMailboxes()
 for(const [user,id] of [[account.user,'a'],['second@example.test','b'],['third@example.test','c'],['one'],['工作'],['Some Name'],['']]){
  assert.equal(resolve({user})?.id,id)
 }
 for(const mailId of ['project','','b','missing'])assert.equal(resolve({...account,mailId})?.id,mail.id)
 assert.equal(resolve({user:'member',mailId:mail.id}),undefined)
 const html=accountDetail(account)
 assert.equal(html.match(/class="field"/g).length,3)
 assert.match(html,/<div class="accountLogin"><span> one@EXAMPLE\.test <\/span>\s*<button[^>]+data-act="openAccountMail"[^>]+data-id="a"[^>]+title="已关联邮箱 · Gmail"/)
 assert.ok(html.includes(ctx.logo({type:'mail',url:mail.url},16)+'<span>打开邮箱</span>'))
 assert.doesNotMatch(html,/mail-only|site-only/)
 assert.match(ctx.mailDetail(mail),/data-act="mailAccount" data-id="site"/)
 assert.doesNotMatch(ctx.mailDetail(mail),/site-only|mail-only/)
 assert.deepEqual(ctx.data,before)
 ctx.data.items.push({...mail,id:'duplicate',name:'另一个'})
 assert.match(accountDetail(account),/data-act="openAccountMail"[^>]+data-id="a"/)
 account.mailId='duplicate'
 assert.match(accountDetail(account),/data-act="openAccountMail"[^>]+data-id="duplicate"/)
 assert.doesNotMatch(ctx.mailDetail(mail),/data-act="mailAccount"/)
})

test('only matching logins are searchable by mailbox alias and address without exposing hidden fields',()=>{
 const mail={id:'a',type:'mail',name:'<工作>',url:'https://mail.example.test/private',user:'work@example.test',pass:'mail-only'}
 const account={id:'site',type:'account',mailId:'',user:'Work@example.test',platformName:'<平台>',pass:'site-only'}
 ctx.data={items:[mail,account,{...account,id:'other',user:'team-member',mailId:'a'}]}
 vm.runInContext('db=data',ctx)
 const search=query=>accountGroups(ctx.data.items.slice(1),query)
 for(const query of ['工作','work@example.test']){
  const groups=search(query)
  assert.deepEqual(Array.from(groups[0].entries,e=>e.r.id),['site'])
  const html=accountList(groups,1,query,'site')
  assert.match(html,/Work@example.test/)
  if(query==='工作')assert.match(html,/<small>&lt;工作&gt;<\/small>/)
 }
 for(const query of ['mail-only','site-only','private'])assert.equal(search(query).length,0)
 const controls=ctx.mailPickerRows(ctx.accountMailboxes()).map(row=>ctx.mailPickerOption(row).content).join('')+ctx.mailDetail(mail)+accountDetail(account)
 assert.doesNotMatch(controls,/<工作>|<平台>|mail-only|site-only/)
 assert.match(controls,/&lt;平台&gt;/)
})

test('both login links open the saved URL in the default browser without credentials',async()=>{
 const events=[]
 ctx.data={items:rows.map(r=>({...r,type:'account'}))}
 ctx.data.items[0].url='http://example.test:2076/login'
 ctx.document.querySelector=()=>null
 ctx.clearTimeout=()=>{}
 ctx.window.webkit.messageHandlers.desktop.postMessage=async msg=>{events.push({...msg});return 3}
 vm.runInContext("db=data;section='account';selection.account='1'",ctx)
 for(const action of ['open','loginAccount','newTab'])await ctx.run(action)
 assert.deepEqual(events,Array(2).fill({action:'external',value:ctx.data.items[0].url}))
 assert.equal(vm.runInContext("webID===null&&tabsFor('1').length===0",ctx),true)
 assert.equal(ctx.loginSummary(),null)
})

test('website entries accept both protocols, ports and private host formats',()=>{
 const query='x'.repeat(2050)
 for(const [raw,expected] of [
  [' example.org/login?next=/home#sign-in ','https://example.org/login?next=/home#sign-in'],
  ['//example.org/a','https://example.org/a'],
  ['HTTP://192.0.2.1:2076/','http://192.0.2.1:2076/'],
  ['localhost:8080/path','https://localhost:8080/path'],
  ['http://[2001:db8::1]:8080/path?q=a#b','http://[2001:db8::1]:8080/path?q=a#b'],
  ['http://intranet:8080/','http://intranet:8080/'],
  ['例子.测试/登录','https://xn--fsqu00a.xn--0zwm56d/%E7%99%BB%E5%BD%95'],
  ['http://intranet/?q='+query,'http://intranet/?q='+query],
  ['  ','']
 ]){
  assert.equal(ctx.checkedURL(raw),expected)
 }
 for(const raw of ['http://','http://host:65536/','https://user:secret@example.org/',
  'javascript:alert(1)','file:/local','data:text/html,test','ftp://example.org/','custom+app://example.org/']){
  assert.throws(()=>ctx.checkedURL(raw),raw)
 }
})

test('checking a draft login URL opens it externally and keeps the form',async()=>{
 const events=[]
 const url={value:'http://intranet:2076/login?next=/home'}
 const pass={type:'text',value:'unsaved password'}
 const fields={'#url':url,'#pass':pass,'[data-act=formEye]':{}}
 ctx.document.querySelector=s=>fields[s]
 ctx.window.webkit.messageHandlers.desktop.postMessage=async msg=>events.push({...msg})
 await ctx.run('openDraftURL')
 assert.deepEqual(events,[{action:'external',value:'http://intranet:2076/login?next=/home'}])
 assert.equal(url.value,'http://intranet:2076/login?next=/home')
 assert.equal(pass.value,'unsaved password')
 assert.equal(pass.type,'password')
 fields['#toast']={}
 ctx.setTimeout=()=>1
 for(const invalid of ['','file:///local','https://username:pw@example.org/']){
  url.value=invalid
  await ctx.run('openDraftURL')
  assert.match(fields['#toast'].innerHTML,/有效的网址/)
 }
 assert.equal(events.length,1)
})

test('website cards start with three editable presets and respect an empty saved list',()=>{
 const result=vm.runInContext(`(()=>{
  db={items:[]}
  const defaults=platforms().map(site=>site.name)
  const manage=platformRows()
  db.accountPlatforms=[]
  return {defaults,manage,empty:platformCards('')}
 })()`,ctx)
 assert.deepEqual(Array.from(result.defaults),['Claude','ChatGPT','GitHub'])
 assert.equal(result.manage.match(/class="logo"/g).length,3)
 for(const host of ['claude.ai','chatgpt.com','github.com'])assert.ok(result.manage.includes(host))
 for(const action of ['editPlatform','removePlatform']){
  assert.equal(result.manage.split('data-act="'+action+'"').length-1,3)
 }
 assert.doesNotMatch(result.empty,/pickPlatform/)
 assert.match(result.empty,/自定义网站/)
})

test('saved account keeps its label and URL when a website changes or is removed',()=>{
 const site={id:'tool',name:'团队工具',url:'https://tools.example.org/login'}
 const record={platformId:site.id,platformName:site.name,url:site.url,name:'工作账号'}
 const select=sites=>{
  ctx.data={items:[],accountPlatforms:sites}
  vm.runInContext('db=data',ctx)
  return ctx.platformFor(record)
 }
 assert.equal(select([site]),site)
 assert.equal(select([{...site,url:'https://other.example.org/'}]),undefined)
 assert.equal(select([]),undefined)
 assert.equal(accountLabel(record).service,site.name)
 assert.equal(record.url,site.url)
})


test('project tabs keep the last page per owner and escape remote titles',()=>{
 ctx.data={items:rows.map(r=>({...r,type:'project'}))}
 const result=vm.runInContext(`(()=>{
  db=data
  section='project'
  selection.project='1'
  tabGroups.clear()
  const first=addTab(items()[0])
  const other=addTab(items()[1])
  other.title="private title"
  const next=addTab(items()[0])
  next.title='<b>untrusted</b>'
  const html=browserToolbar(current())
  const latest=lastTab('1')===next&&lastTab('2')===other
  selectTab(first)
  return {latest,initial:lastTab('1')===first,html}
 })()`,ctx)
 assert.ok(result.latest&&result.initial)
 assert.equal(result.html.match(/data-act="switchTab"/g).length,2)
 assert.match(result.html,/&lt;b&gt;untrusted&lt;\/b&gt;/)
 assert.doesNotMatch(result.html,/data-act="(copy|browserOTP)"|test-only|private title|<b>untrusted/)
})

test('the plus button starts blank and only Enter sends a navigation for this tab',async()=>{
 const messages=[],host={},main={}
 const input={hidden:true,dataset:{},focus(){},select(){},blur(){this.onblur()}}
 ctx.document.querySelector=s=>({
  main,'.host':host,'.tabURL':input,'#overlay':{},'.webPage':{getBoundingClientRect:()=>({top:88,left:400,right:990})}
 })[s]
 ctx.window.webkit.messageHandlers.desktop.postMessage=async msg=>messages.push({...msg})
 Object.assign(ctx,{clearTimeout(){},innerWidth:1000,getComputedStyle:()=>({borderRadius:'15px'})})
 ctx.data={items:rows.map(r=>({...r,type:'project'}))}
 vm.runInContext("db=data;section='project';selection.project='1';tabGroups.clear()",ctx)
 await ctx.run('open')
 await ctx.run('newTab')
 const [home,blank]=messages
 assert.ok(!home.blank&&blank.blank&&home.tab!==blank.tab)
 assert.equal(blank.value,home.value)
 assert.equal(input.value,'')
 assert.equal(input.hidden,false)
 assert.equal(messages.length,2)
 assert.match(main.innerHTML,/新标签页/)
 input.value='http://[::1]:8080/login'
 input.onkeydown({key:'Enter',stopPropagation(){}})
 assert.deepEqual(messages[2],{action:'navigate',value:'1',url:'http://[::1]:8080/login',tab:blank.tab})
 assert.equal(input.hidden,true)
 assert.equal(host.hidden,false)
})

test('adding an account asks before saving the same login in the same platform',async()=>{
 const events=[],prompts=[]
 let continueAdding=false
 const form={dataset:{platform:'github'}}
 const fields={
  '#dialog':form,'#overlay':{innerHTML:'editor'},'#root':{},
  '#user':{value:' Team@Example.com ',focus(){},readMailId(){}},
  '#pass':{value:'new password'},'#url':{value:'https://github.com/session'}
 }
 ctx.document.querySelector=s=>fields[s]
 Object.assign(ctx,{clearTimeout(){},setTimeout(){},render(){}})
 ctx.confirmDuplicate=async (...args)=>{prompts.push(args);return continueAdding}
 ctx.window.webkit.messageHandlers.desktop.postMessage=async msg=>events.push({...msg})
 ctx.data={items:[
  {type:'account',id:'github',name:'旧别名',user:'team@example.com',url:'https://www.github.com/login',pass:'saved password'},
  {type:'account',id:'legacy',name:'team@example.com',platformName:'团队工具',url:'https://tools.example.com/'},
  {type:'mail',id:'mail',user:'team@example.com',url:'https://mail.example.com/'}
 ],accountPlatforms:[{id:'github',name:'GitHub',url:'https://github.com/login'},
  {id:'tools',name:'团队工具',url:'https://tools.example.com/'},
  {id:'chatgpt',name:'ChatGPT',url:'https://chatgpt.com/'}]}
 vm.runInContext("db=data;section='account';formItem=null;selection.account='github'",ctx)
 const before=structuredClone(ctx.data)
 await ctx.run('submit')
 form.dataset.platform='tools'
 fields['#url'].value='https://tools.example.com/session'
 await ctx.run('submit')
 assert.deepEqual(prompts,[['account','GitHub','Team@Example.com'],['account','团队工具','Team@Example.com']])
 assert.deepEqual(events,[])
 assert.deepEqual(ctx.data,before)
 assert.equal(fields['#overlay'].innerHTML,'editor')
 assert.equal(fields['#user'].value,' Team@Example.com ')
 assert.equal(fields['#pass'].value,'new password')

 continueAdding=true
 await ctx.run('submit')
 assert.equal(prompts.length,3)
 const [duplicate,...originals]=JSON.parse(events[0].value).items
 assert.equal(duplicate.platformId,'tools')
 assert.equal(duplicate.user,'Team@Example.com')
 assert.equal(duplicate.pass,'new password')
 assert.notEqual(duplicate.id,'legacy')
 assert.deepEqual(originals,before.items)

 form.dataset.platform='chatgpt'
 fields['#url'].value='https://chatgpt.com/'
 await ctx.run('submit')
 assert.equal(prompts.length,3)
 assert.deepEqual(events.map(e=>e.action),['save','save'])
 const [created]=JSON.parse(events[1].value).items
 assert.equal(created.platformId,'chatgpt')
 assert.equal(created.user,'Team@Example.com')
})
