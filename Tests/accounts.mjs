import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import {webcrypto as crypto} from 'node:crypto'

const ctx=vm.createContext({URL,crypto,window:{webkit:{messageHandlers:{desktop:{
 postMessage:()=>new Promise(()=>{})
}}}},document:{addEventListener(){}}})
for(const file of ['icons','totp','authenticator','accounts','login','tabs','app']){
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
 assert.doesNotMatch(html,/test-only/)
})

test('display old and new labels once, including accounts without a URL',()=>{
 assert.equal(accountLabel(rows[0]).usage,'个人')
 assert.equal(accountLabel(rows[0]).base,'Claude Pro')
 assert.equal(accountLabel(rows[0]).title,'Claude Pro（个人）')
 assert.equal(accountLabel(rows[2]).title,'Claude Team（团队）')
 assert.equal(accountLabel({name:'ChatGPT Plus (Work)'}).service,'ChatGPT')
 assert.equal(accountLabel({name:'我的博客（个人）'}).service,'我的博客')
})

test('search account names, usernames and domains without matching notes, group names or URL paths',()=>{
 const sample=[...rows,{id:'5',name:'测试账号',user:'test@example.com',platformName:'我的测试平台',
  url:'https://tools.example.test/private?token=hidden',note:'待处理的事项',pass:'secret-only'}]
 const ids=query=>Array.from(accountGroups(sample,query).flatMap(g=>g.entries),e=>e.r.id)
 for(const [query,expected] of [['github',['2']],['团队',['3']],['a@example',['1']],['claude.ai',['1','3']],
  ['www.claude.ai',['3']],['测试账号',['5']],['的',[]],['private',[]],['hidden',[]],['test-only',[]],['secret-only',[]]]){
  assert.deepEqual(ids(query),expected)
 }
 const html=query=>accountList(accountGroups(sample,query),1,query,'5')
 assert.match(html('test@example'),/<small>test@example.com<\/small>/)
 assert.match(html('tools.example'),/<small>tools.example.test<\/small>/)
})

test('mask passwords, escape text and disable opening missing URLs',()=>{
 const html=accountDetail({...rows[0],note:'<b>笔记</b>'})
 assert.doesNotMatch(html,/test-only/)
 assert.match(html,/&lt;b&gt;笔记&lt;\/b&gt;/)
 assert.match(html,/data-act="reveal"/)
 assert.match(html,/class="link" data-act="open"/)
 assert.match(html,/class="primary" data-act="loginAccount"/)
 const empty=accountDetail({name:'Example',user:'test'})
 assert.doesNotMatch(empty,/data-act="reveal"|data-key="pass"/)
 assert.match(empty,/data-act="loginAccount" disabled/)
})

test('opening a login page never passes credentials, and only a selection fills it',async()=>{
 const events=[]
 ctx.data={items:rows.map(r=>({...r,type:'account'}))}
 ctx.document.querySelector=s=>({
  main:{},'#overlay':{},'.webPage':{getBoundingClientRect:()=>({top:75,left:400,right:990})}
 })[s]
 Object.assign(ctx,{clearTimeout(){},innerWidth:1000,getComputedStyle:()=>({borderRadius:'18px'})})
 ctx.window.webkit.messageHandlers.desktop.postMessage=async msg=>{events.push({...msg});return 3}
 vm.runInContext("db=data;section='account';selection.account='1'",ctx)
 for(const action of ['open','loginAccount']){
  await ctx.run(action)
  const msg=events.at(-1)
  assert.equal(msg.action,'browse')
  assert.equal(msg.kind,'account')
  assert.equal(msg.tab,events[0].tab)
  assert.ok(msg.tab)
  assert.equal(msg.url,rows[0].url)
  assert.doesNotMatch(JSON.stringify(msg),/test-only|a@example/)
 }
 assert.equal(ctx.loginSummary().saved,true)
 await ctx.fillLogin(ctx.data.items[0],'https://claude.ai')
 assert.equal(events.at(-1).action,'fillLogin')
 assert.deepEqual(events.at(-1),{action:'fillLogin',value:'1',origin:'https://claude.ai',tab:events[0].tab})
 ctx.data.accountAutofill=false
 assert.equal(ctx.loginSummary().saved,true)
 await ctx.fillLogin(ctx.data.items[0],'https://claude.ai')
 assert.equal(events.length,4)
 assert.deepEqual(events.at(-1),{action:'fillLogin',value:'1',origin:'https://claude.ai',tab:events[0].tab})
 vm.runInContext("selection.account='2'",ctx)
 assert.equal(ctx.loginSummary(),null)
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


test('account tabs keep the last page per owner and escape remote titles',()=>{
 ctx.data={items:rows.map(r=>({...r,type:'account'}))}
 const result=vm.runInContext(`(()=>{
  db=data
  section='account'
  selection.account='1'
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
 ctx.data={items:rows.map(r=>({...r,type:'account'}))}
 vm.runInContext("db=data;section='account';selection.account='1';tabGroups.clear()",ctx)
 await ctx.run('loginAccount')
 await ctx.run('newTab')
 const [home,blank]=messages
 assert.ok(!home.blank&&blank.blank&&home.tab!==blank.tab)
 assert.equal(blank.value,home.value)
 assert.equal(input.value,'')
 assert.equal(input.hidden,false)
 assert.equal(messages.length,2)
 assert.match(main.innerHTML,/新标签页/)
 input.value='example.org/login'
 input.onkeydown({key:'Enter',stopPropagation(){}})
 assert.deepEqual(messages[2],{action:'navigate',value:'1',url:'https://example.org/login',tab:blank.tab})
 assert.equal(input.hidden,true)
 assert.equal(host.hidden,false)
})
