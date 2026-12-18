// Unit tests only. No native app, network, clipboard or user data.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'

function fixture({failSave=false,provider}={}){
 const events=[]
 const fields={
  '#dialog':{dataset:{fillOrigin:'https://accounts.google.com'}},
  '#user':{value:'unit@example.com',focus(){}},'#pass':{value:'test secret'},
  '#name':{value:'Work'},
  '#url':provider==='custom'?{value:'https://mail.example.com'}:undefined,
  '#mailboxSuffix':{textContent:''},
  '.provider[aria-pressed=true]':provider&&{dataset:{id:provider}}
 }
 async function postMessage(msg){
  if(msg.action==='load')return new Promise(()=>{}) // skip desktop startup
  events.push(msg)
  if(msg.action==='restoreInput')return true
  if(msg.action==='save'&&failSave)throw Error('save failed')
  if(msg.action==='fillLogin')return 0 // no matching field
 }
 const ctx=vm.createContext({URL,crypto:{randomUUID},window:{webkit:{messageHandlers:{desktop:{postMessage}}}},
  document:{querySelector:s=>fields[s],addEventListener(){},createElement(tag){
   assert.equal(tag,'input')
   return {get validity(){
    assert.equal(this.type,'email')
    return {valid:!this.value||/^[^@\s]+@[^@\s]+$/.test(this.value)}
   }}
  }},setTimeout:()=>0})
 for(const file of ['icons','login','tabs','app']){
  vm.runInContext(readFileSync(new URL('../UI/'+file+'.js',import.meta.url),'utf8'),ctx)
 }
 const model=vm.runInContext(`(()=>{
   db={items:[{type:'mail',id:'a',url:providers.Gmail,name:'Work',detectedAccount:'old@example.com'},
              {type:'mail',id:'b',url:providers.Gmail,user:'other@example.com',pass:'other'}]}
   selection.mail='a'
   render=()=>{webID=selection.mail}
   dismiss=()=>{}
   notify=()=>{}
   dialog=()=>{}
   return {current,loginSummary,updateMailIdentity,saveMailbox,showMailboxSuffix,focusLocalField,submit:()=>submit(current()),
           edit:()=>editor(current()),copy:key=>run('copy',{dataset:{key}})}
 })()`,ctx)
 return {model,events,fields,document:ctx.document,ctx}
}

test('mail search matches aliases, saved and detected addresses without matching notes or provider URLs',()=>{
 const {ctx,fields}=fixture()
 vm.runInContext(`db.items=[
  {type:'mail',id:'a',url:providers.Gmail,name:'我的邮箱',user:'first@gmail.com'},
  {type:'mail',id:'b',url:providers.Gmail,name:'Gmail 1',detectedAccount:'weekend@gmail.com',note:'待处理的邮件'},
  {type:'mail',id:'c',url:'https://mail.example.test/hidden',name:'工作',user:'team@work.test'},
  {type:'mail',id:'d',url:providers.Outlook,name:'Outlook 2',detectedAccount:'Alex Chen'},
  {type:'account',id:'e',name:'我的账号',user:'first@gmail.com'}]`,ctx)
 const ids=query=>{
  fields['#q']={value:query}
  return Array.from(ctx.matchingMail(),r=>r.id)
 }
 for(const [query,expected] of [['的',['a']],[' WEEKEND@GMAIL.COM ',['b']],['first@gmail.com',['a']],
  ['alex chen',['d']],['mail.example.test',[]],['hidden',[]],['outlook',[]]]){
  assert.deepEqual(ids(query),expected)
 }
 assert.deepEqual(ids('gmail.com'),['a','b'])
 const html=ctx.mailList(ctx.mailGroups(ctx.matchingMail()),'b',true,'gmail.com')
 assert.match(html,/<small >weekend@gmail.com<\/small>/)
 fields['#filter']={value:'Outlook'}
 assert.deepEqual(ids('gmail.com'),[])
 assert.deepEqual(ids(''),['d'])
})

test('startup dispatches every eligible page without timers or waiting for the first reply',async()=>{
 const {ctx,events}=fixture()
 ctx.recent={mail:['active','removed','legacy','closed','latest','older'],
  account:'work',project:'site',open:{active:true,latest:true,older:false,first:true,
   legacy:true,work:true,personal:false,site:true}}
 let release
 ctx.window.webkit.messageHandlers.desktop.postMessage=msg=>{
  if(msg.action==='preconnect'){
   assert.deepEqual(Array.from(msg.ids),['closed','unvisited'])
   events.push(msg.action)
   return Promise.resolve(true)
  }
  assert.equal(msg.action,'warmPage')
  assert.ok(!('pass' in msg)&&!('user' in msg))
  events.push(msg.value)
  if(!release)return new Promise(resolve=>{release=resolve})
  return Promise.resolve(true)
 }
 const started=vm.runInContext(`
  webID='active'
  db.items=['active','first','older','latest','legacy','closed','unvisited'].map(id=>({
   id,type:'mail',url:providers.Gmail,restore:id!=='legacy'
  }))
  addTab(db.items[0])
  db.items.push({id:'personal',type:'account',url:'https://personal.test'},
                {id:'work',type:'account',url:'https://work.test',pass:'secret'},
                {id:'empty',type:'project'},{id:'site',type:'project',url:'https://site.test'})
  warmPages(recent)
 `,ctx)
 assert.deepEqual(events,['legacy','work','site','latest','personal','older','first'])
 release(true)
 await started
 assert.equal(events.at(-1),'preconnect')
 assert.equal(vm.runInContext("lastTab('work').id",ctx),'work')
 assert.equal(vm.runInContext("tabsFor('personal')[0].selected",ctx),false)
 assert.equal(vm.runInContext("tabsFor('older')[0].selected",ctx),false)
 assert.equal(vm.runInContext("lastTab('legacy').selected",ctx),true)
 for(const id of ['closed','unvisited']){
  assert.equal(vm.runInContext(`tabsFor('${id}').length`,ctx),0)
 }
})

test('startup sends only candidate IDs without opening unvisited, recent-only or parameterized pages',async()=>{
 const {ctx,events}=fixture()
 ctx.window.webkit.messageHandlers.desktop.postMessage=async msg=>{events.push(msg)}
 await vm.runInContext(`
  db.items=[{id:'unused',type:'account',url:'https://unused.test:8443/private',user:'name',pass:'secret'},
            {id:'link',type:'project',url:'https://test.example/a?private#fragment'},
            {id:'extra',type:'project',url:'https://test.example/b'},
            {id:'same',type:'account',url:'https://test.example/c'},
            {id:'remove',type:'project',url:'https://removed.test'},
            {id:'last',type:'account',url:'https://last.test'},
            {id:'inbox',type:'mail',url:providers.Gmail,pass:'secret'},
            {id:'legacy',type:'mail',url:providers.Gmail,restore:false}]
  warmPages({mail:[],account:'last',project:'remove',open:{link:true}})
 `,ctx)
 assert.equal(events.length,1)
 assert.equal(events[0].action,'preconnect')
 assert.deepEqual(Array.from(events[0].ids),['link','unused','extra','same','remove','last','inbox','legacy'])
 assert.deepEqual(Object.keys(events[0]).sort(),['action','ids','value'])
 assert.equal(vm.runInContext("tabsFor('unused').length",ctx),0)
 assert.equal(vm.runInContext("tabsFor('last').length + tabsFor('remove').length",ctx),0)
 assert.equal(vm.runInContext("lastTab('link').id",ctx),'link')
})

test('intent hints are debounced and send only the eligible saved ID',()=>{
 const {ctx,events}=fixture()
 const timers=[]
 ctx.setTimeout=fn=>timers.push(fn)
 const flush=()=>timers.splice(0).forEach(fn=>fn())
 vm.runInContext(`
  const hovered={isConnected:true,matches:()=>true}
  db.items[0].restore=false
  anticipate('b',hovered)
  anticipate('a',hovered)
 `,ctx)
 flush()
 assert.deepEqual(events.splice(0).map(e=>({...e})),[{action:'anticipate',value:'a'}])
 vm.runInContext("anticipate('b',hovered);hovered.isConnected=false",ctx)
 flush()
 assert.equal(events.length,0)
 vm.runInContext("selection.mail='b';anticipate('b')",ctx)
 flush()
 assert.deepEqual({...events[0]},{action:'anticipate',value:'b'})
 vm.runInContext("anticipate('b');addTab(db.items[1])",ctx)
 flush()
 assert.equal(events.length,1)
})

test('startup dispatches restored pages while hidden and stops under memory pressure',async()=>{
 const {ctx,events}=fixture()
 ctx.document.hidden=true
 ctx.window.webkit.messageHandlers.desktop.postMessage=async msg=>{
  assert.equal(msg.action,'warmPage')
  events.push(msg.value)
  return 'stop'
 }
 await vm.runInContext(`
  db.items.push({id:'work',type:'account',url:'https://work.test'})
  warmPages({mail:[],open:{b:true,work:true}})
 `,ctx)
 assert.deepEqual(events,['b','work'])
})

test('mailbox details reveal only the current password and mask it again',async()=>{
 const {ctx,events,fields}=fixture()
 const secret=fields['#secret']={dataset:{},textContent:''}
 const eye=fields['[data-act="reveal"]']={dataset:{},setAttribute(){}}
 delete fields['#pass']
 let mask
 ctx.clearTimeout=()=>{mask=undefined}
 ctx.setTimeout=callback=>{mask=callback;return 1}
 await vm.runInContext(`
  current().pass='<local test password>'
  conceal()
 `,ctx)
 assert.doesNotMatch(vm.runInContext('mailDetail(current())',ctx),/local test password/)
 assert.match(vm.runInContext('mailDetail(current())',ctx),/data-act="reveal"/)
 assert.doesNotMatch(vm.runInContext("mailDetail({...current(),pass:''})",ctx),/data-act="reveal"/)
 assert.equal(eye.title,'显示密码')
 await ctx.run('reveal',eye)
 assert.equal(secret.textContent,'<local test password>')
 assert.equal(eye.title,'隐藏密码')
 await ctx.run('reveal',eye)
 assert.equal(secret.textContent,'••••••••••••')
 await ctx.run('reveal',eye)
 mask()
 assert.equal(secret.textContent,'••••••••••••')
 assert.equal(eye.title,'显示密码')
 assert.deepEqual(events,[])
})

test('local field requests focus repair only when the document has lost keyboard focus',async()=>{
 const {model,events,document}=fixture()
 let count=0
 const field={isConnected:true,focus(){count++; document.activeElement=this}}
 document.hasFocus=()=>true
 await model.focusLocalField(field)
 await model.focusLocalField(field)
 assert.equal(count,1)
 assert.equal(events.length,0)
 document.hasFocus=()=>false
 document.body={}
 const recovery=model.focusLocalField(field)
 document.activeElement=document.body
 await recovery
 assert.deepEqual(events.map(event=>event.action),['restoreInput'])
 assert.equal(count,2)
 assert.equal(document.activeElement,field)
})

test('delayed focus acknowledgement respects field changes and dialog dismissal',async()=>{
 const {model,document,fields}=fixture()
 document.hasFocus=()=>false
 document.body={}
 const field={isConnected:true,focus(){assert.fail('stale callback stole focus')}}
 document.activeElement=field
 const first=model.focusLocalField(field)
 document.activeElement=fields['#pass']
 await first
 assert.equal(document.activeElement,fields['#pass'])
 document.activeElement=field
 const second=model.focusLocalField(field)
 field.isConnected=false
 document.activeElement=document.body
 await second
 assert.equal(document.activeElement,document.body)
})

test('when WebKit drops both fields during rapid clicks only the last one is restored',async()=>{
 const {model,document}=fixture()
 document.hasFocus=()=>false
 document.body={}
 const account={isConnected:true,focus(){assert.fail('account regained focus after password click')}}
 const password={isConnected:true,focus(){document.activeElement=this}}
 document.activeElement=account
 const first=model.focusLocalField(account)
 const second=model.focusLocalField(password)
 document.activeElement=document.body
 await Promise.all([first,second])
 assert.equal(document.activeElement,password)
})

test('save precedes fill and remains available when no field matches',async()=>{
 const {model,events,fields}=fixture()
 await model.submit()
 assert.deepEqual(events.map(e=>e.action),['save','fillLogin'])
 const [saved,other]=JSON.parse(events[0].value).items
 assert.equal(saved.id,'a')
 assert.equal(saved.user,'unit@example.com')
 assert.equal(saved.pass,'test secret')
 assert.equal(saved.name,'Work')
 assert.ok(!('restore' in saved))
 assert.ok(!('detectedAccount' in saved))
 assert.equal(other.pass,'other')
 assert.equal(events[1].password,saved.pass)
 model.updateMailIdentity({id:'a',account:'different@example.com'})
 assert.equal(model.loginSummary().user,saved.user)
 assert.ok(!('pass' in model.loginSummary()))
 fields['#pass'].value=''
 model.edit()
 assert.equal(fields['#pass'].value,saved.pass)
 await model.copy('user')
 await model.copy('pass')
 assert.deepEqual(events.slice(2).map(e=>e.value),[saved.user,saved.pass])
})

test('editing and clearing a password update the same mailbox without filling',async()=>{
 const {model,events,fields}=fixture()
 await model.submit()
 fields['#dialog'].dataset={}
 fields['#pass'].value='updated'
 await model.submit()
 await model.copy('pass')
 assert.equal(events.at(-1).value,'updated')
 fields['#pass'].value=''
 await model.submit()
 assert.equal(model.loginSummary().saved,false)
 assert.equal(JSON.parse(events.at(-1).value).items[0].pass,'')
 assert.equal(events.filter(e=>e.action==='fillLogin').length,1)
})

function signInFixture(options){
 const f=fixture(options)
 Object.assign(f.fields,{'#filter':{value:''},'.applied':{},'.applied span':{},'.entries':{},'.mailDetail':{}})
 vm.runInContext(`
   Object.assign(current(),{user:'before@gmail.com',name:'before',pass:'old secret'})
   webID=current().id
   addTab(current())
 `,f.ctx)
 f.finish=(data={})=>f.model.updateMailIdentity({id:'a',tab:'a',signedIn:true,account:'after@gmail.com',...data})
 return f
}

test('a confirmed login silently switches the address, ignores any password and refreshes both views',async()=>{
 const {model,fields,events,finish,ctx}=signInFixture()
 ctx.notify=()=>assert.fail('login should be silent')
 await finish({password:'new secret'})
 assert.deepEqual(events.map(e=>e.action),['save'])
 const [saved,other]=JSON.parse(events[0].value).items
 assert.equal(saved.id,'a')
 assert.equal(saved.user,'after@gmail.com')
 assert.equal(saved.pass,'')
 assert.equal(saved.name,'')
 assert.ok(!('detectedAccount' in saved))
 assert.equal(other.pass,'other')
 assert.equal(other.user,'other@example.com')
 assert.match(fields['.entries'].innerHTML,/<b>after<\/b>/)
 assert.match(fields['.mailDetail'].outerHTML,/after@gmail\.com/)
 assert.doesNotMatch(fields['.mailDetail'].outerHTML,/data-act="reveal"|data-key="pass"|before@gmail/)
 assert.deepEqual({...model.loginSummary()},{id:'a',user:saved.user,saved:false})
 assert.equal(vm.runInContext("lastTab('a').id",ctx),'a')
 await model.copy('user')
 assert.deepEqual(events.slice(1).map(e=>e.value),[saved.user])
})

test('a switch without a matching password never reuses the previous one, including legacy entries',async()=>{
 for(const name of ['Work','before@gmail.com','Gmail 1']){
  const {model,fields,finish}=signInFixture()
  Object.assign(model.current(),{name,user:name==='before@gmail.com'?'':'before@gmail.com'})
  await finish()
  assert.equal(model.current().user,'after@gmail.com')
  assert.equal(model.current().pass,'')
  assert.equal(model.current().name,name==='Work'?'Work':'')
  if(name==='Work')assert.match(fields['.entries'].innerHTML,/<b>Work<\/b><small >after@gmail\.com/)
  assert.equal(model.loginSummary().saved,false)
 }
 const {model,finish}=signInFixture()
 delete model.current().pass
 await finish()
 assert.equal(model.current().pass,'')
})

test('same identity keeps its password, and stale tabs, display names and custom sites cannot replace it',async()=>{
 const {model,finish,events,ctx}=signInFixture()
 await finish({account:'BEFORE@gmail.com',password:'ignored'})
 await finish({account:'Alex Chen',password:'wrong'})
 await finish({tab:'closed'})
 await finish({id:'b'})
 await model.updateMailIdentity({id:'a',account:'different@gmail.com'})
 vm.runInContext('addTab(current(),true)',ctx)
 await finish()
 vm.runInContext("selectTab(tabsFor('a')[0])",ctx)
 model.current().url='https://mail.google.com.example.test/'
 await finish()
 assert.equal(model.current().pass,'old secret')
 assert.equal(model.current().user,'before@gmail.com')
 assert.equal(events.length,0)
})

test('a rejected sign-in save restores the previous address and password',async()=>{
 const {model,finish,events,fields}=signInFixture({failSave:true})
 await finish({password:'new secret'})
 assert.equal(events.length,1)
 assert.equal(model.current().user,'before@gmail.com')
 assert.equal(model.current().pass,'old secret')
 assert.equal(fields['.entries'].innerHTML,undefined)
})

test('opening details during an automatic save shows the persisted address even after rollback',async()=>{
 for(const fail of [false,true]){
  const {ctx,finish}=signInFixture()
  let complete
  ctx.window.webkit.messageHandlers.desktop.postMessage=msg=>{
   assert.equal(msg.action,'save')
   return new Promise((resolve,reject)=>{complete=()=>fail?reject(Error('save failed')):resolve()})
  }
  vm.runInContext("show=()=>{window.shown=current().user;webID=null}",ctx)
  const saving=finish()
  const opening=ctx.run('details')
  assert.equal(ctx.window.shown,undefined)
  complete()
  await Promise.all([saving,opening])
  assert.equal(ctx.window.shown,fail?'before@gmail.com':'after@gmail.com')
 }
})

test('a queued sign-in respects an explicit credential edit and survives unrelated saves',async()=>{
 const {model,finish,fields,events,ctx}=signInFixture()
 vm.runInContext('formItem=current()',ctx)
 fields['#dialog'].dataset={}
 fields['#user'].value='edited@gmail.com'
 fields['#pass'].value='saved explicitly'
 await finish()
 assert.equal(events.length,0)
 await model.submit()
 assert.equal(model.current().user,'edited@gmail.com')
 assert.equal(model.current().pass,'saved explicitly')
 assert.equal(vm.runInContext('pendingLabels.size',ctx),0)
 vm.runInContext('formItem=null;busy=true',ctx)
 await finish()
 await model.updateMailIdentity({id:'a',account:'passive@gmail.com'})
 vm.runInContext('busy=false;flushLabels()',ctx)
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(model.current().user,'after@gmail.com')
 assert.equal(model.current().pass,'')
 assert.equal(events.length,2)
})

test('changing the mailbox address preserves the password and record',async()=>{
 const {model,events,fields}=fixture()
 await model.submit()
 fields['#dialog'].dataset={}
 fields['#user'].value='renamed@example.com'
 await model.submit()
 assert.deepEqual(events.map(e=>e.action),['save','fillLogin','save'])
 const [saved,other]=JSON.parse(events.at(-1).value).items
 assert.equal(saved.id,'a')
 assert.equal(saved.user,'renamed@example.com')
 assert.equal(saved.pass,'test secret')
 assert.equal(other.pass,'other')
})

test('failed storage rolls back the record and prevents fill',async()=>{
 const {model,events}=fixture({failSave:true})
 await model.submit()
 assert.deepEqual(events.map(e=>e.action),['save'])
 assert.equal(model.current().pass,undefined)
 assert.equal(model.current().detectedAccount,'old@example.com')
})

test('adds the selected provider suffix before saving a short mailbox address',async()=>{
 for(const [provider,account,domain] of [
  ['Gmail','test.user','gmail.com'],['Outlook','test.user','outlook.com'],
  ['iCloud','test.user','icloud.com'],['QQ 邮箱','123456789','qq.com']
 ]){
  const {model,events,fields}=fixture({provider})
  fields['#user'].value=' '+account+' '
  model.showMailboxSuffix()
  assert.equal(fields['#mailboxSuffix'].textContent,'@'+domain)
  await model.saveMailbox()
  assert.equal(JSON.parse(events[0].value).items[0].user,account+'@'+domain)
  assert.equal(model.loginSummary().user,account+'@'+domain)
 }
})

test('suffix follows the provider and hides while typing an explicit address',()=>{
 const {model,fields}=fixture({provider:'Gmail'})
 for(const [provider,user,suffix] of [
  ['Gmail','','@gmail.com'],['Gmail','demo@',''],['Gmail','demo@example.com',''],
  ['Gmail','demo','@gmail.com'],['Outlook','demo','@outlook.com'],
  ['QQ 邮箱','1','@qq.com'],['QQ 邮箱','12345','@qq.com'],
  ['Microsoft 365','demo',''],['custom','demo','']
 ]){
  fields['.provider[aria-pressed=true]'].dataset.id=provider
  fields['#user'].value=user
  model.showMailboxSuffix()
  assert.equal(fields['#mailboxSuffix'].textContent,suffix)
  assert.equal(fields['#user'].value,user)
 }
})

test('accepts explicit domains and requires a full address where a suffix cannot be inferred',async()=>{
 for(const [provider,account,expected] of [
  ['Gmail','test.user@example.com','test.user@example.com'],
  ['Outlook','test.user@hotmail.com','test.user@hotmail.com'],
  ['Microsoft 365','test.user@example.com','test.user@example.com'],
  ['custom','test.user@example.com','test.user@example.com'],
  ['Microsoft 365','test.user',null],['custom','test.user',null],
  ['QQ 邮箱','test.user',null],['QQ 邮箱','1234',null],['Gmail','test.user@',null],['Gmail','',null]
 ]){
  const {model,events,fields}=fixture({provider})
  fields['#user'].value=account
  if(account.includes('@')){
   model.showMailboxSuffix()
   assert.equal(fields['#mailboxSuffix'].textContent,'')
  }
  await model.saveMailbox()
  if(expected)assert.equal(JSON.parse(events[0].value).items[0].user,expected)
  else assert.equal(events.length,0,provider+' '+account)
 }
})

test('QQ number form requires a numeric QQ mailbox and keeps aliases out of the frame',async()=>{
 const {ctx,events}=fixture()
 await vm.runInContext(`
  webID=current().id
  Object.assign(current(),{url:providers['QQ 邮箱'],user:'alias@qq.com',pass:'fixture'})
  fillLogin(current(),'https://graph.qq.com')
 `,ctx)
 assert.equal(events.length,0)
 await vm.runInContext(`
  current().user='123456789@qq.com'
  fillLogin(current(),'https://graph.qq.com')
 `,ctx)
 assert.equal(events.length,1)
 assert.equal(events[0].action,'fillLogin')
 assert.equal(events[0].user,'123456789@qq.com')
})
