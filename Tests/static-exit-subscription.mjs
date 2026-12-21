import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const view = readFileSync(new URL('../UI/static-exit.js', import.meta.url), 'utf8')

function fixture({rejectCandidate = false, rejectSave = false} = {}) {
 const previous = {id:'original',nodes:[{name:'当前节点'}],text:'original-yaml'}
 const candidate = {id:'replacement',nodes:[{name:'替换节点'}],text:'replacement-yaml'}
 const db = {staticExit:{subscriptions:[previous,candidate],exits:[],connection:{subscription:previous.id,relay:'当前节点',system:true}}}
 const requests = []
 let saves = 0
 const ctx = vm.createContext({db,candidate,notify(){},document:{addEventListener(){}},
  native:async(action,operation,payload)=>{
   assert.equal(action,'staticExit')
   requests.push([operation,payload.text])
   if(rejectCandidate&&payload.text===candidate.text)throw Error('模拟出口验证失败')
   return {state:'connected',system:true,dns:true,relay:payload.relay}
  },
  commit:async change=>{
   saves++
   if(rejectSave&&saves===2)return false
   change()
   return true
  }})
 vm.runInContext(view,ctx)
 vm.runInContext(`exitStatus={state:'connected',system:true,dns:true};exitDraft=exitDefaultDraft()`,ctx)
 return {db,requests,ctx,saves:()=>saves,apply:()=>vm.runInContext('applyExitSelection(subscriptionSelection(candidate,exitDraft))',ctx)}
}

test('a failed subscription switch leaves the saved route alone', async()=>{
 const {db,requests,saves,apply}=fixture({rejectCandidate:true})
 await assert.rejects(apply(),/模拟出口验证失败/)
 assert.deepEqual(requests,[['connect','replacement-yaml'],['status',undefined]])
 assert.equal(saves(),2)
 assert.equal(db.staticExit.pending,undefined)
 assert.equal(db.staticExit.connection.subscription,'original')
})

test('one whitelist editor keeps full app paths and extracts website hosts',()=>{
 const {ctx,db}=fixture()
 ctx.URL=URL
 db.staticExit.connection.bypass='example.cn'
 db.staticExit.connection.apps=['/Applications/Google Chrome.app']
 assert.equal(vm.runInContext('exitBypassLines(exitDefaultDraft())',ctx),'example.cn\n/Applications/Google Chrome.app')
 ctx.input='https://A.Example.com/path?q=1， *.foo.cn example.org/path example.net#section\n/Applications/C++ (beta).app/\n203.0.113.9/24\nhttp://[2001:db8::1]:8080/\n例子.中国\napi?.example.com'
 const result=JSON.parse(JSON.stringify(vm.runInContext('normalizeExitBypass(input)',ctx)))
 assert.deepEqual(result,{
  bypass:'a.example.com\nfoo.cn\nexample.org\nexample.net\n203.0.113.9/24\n2001:db8::1\nxn--fsqu00a.xn--fiqs8s\napi?.example.com',
  apps:['/Applications/C++ (beta).app']
 })
 ctx.input='/Applications/A,B.app\nC:\\Program Files\\Fixture\\fixture.exe'
 assert.deepEqual(Array.from(vm.runInContext('exitBypassEntries(input)',ctx)),['/Applications/A,B.app','C:\\Program Files\\Fixture\\fixture.exe'])
})

test('picking applications appends to the whitelist, deduplicates and preserves cancelled edits',async()=>{
 const {ctx}=fixture()
 const text={value:'example.org\n/Applications/First.app/'},count={},notice={},submit={},add={}
 const fields={'#exitBypassText':text,'.exitBypassCount':count,'.exitFormError':notice,'[type=submit]':submit,'[data-act="exit:addBypassApp"]':add}
 const form={isConnected:true,dataset:{},querySelector:selector=>fields[selector],setAttribute(){},removeAttribute(){}}
 let choice={paths:['/Applications/First.app','/Applications/Second App.app','/Applications/Second App.app']}
 Object.assign(ctx,{
  $:selector=>selector==='#dialog'?form:undefined,
  clearTimeout(){},paintExitStatus(){},refreshExitStatus(){},
  native:async(_,action)=>{assert.equal(action,'chooseBypassApplication');return choice}
 })
 await ctx.staticExitAction('addBypassApp')
 assert.equal(text.value,'example.org\n/Applications/First.app/\n/Applications/Second App.app')
 assert.equal(count.textContent,'3 条')
 assert.equal(text.readOnly,false)
 assert.equal(add.disabled,false)
 choice={}
 await ctx.staticExitAction('addBypassApp')
 assert.equal(text.value,'example.org\n/Applications/First.app/\n/Applications/Second App.app')
})

test('testing one relay takes over a background batch and reports only that relay',async()=>{
 const {ctx}=fixture()
 const calls=[]
 ctx.native=async(_,action,payload)=>{
  calls.push([action,payload.relay])
  if(action==='latencyResult')return {rows:[{name:'当前节点',ok:false,timeout:true}]}
  return {coreReady:true}
 }
 const messages=[]
 ctx.notify=message=>messages.push(message)
 await vm.runInContext(`
  exitHost={isConnected:true,querySelector:()=>null}
  exitStatus.coreReady=true
  startExitLatency('',true)
 `,ctx)
 await vm.runInContext("startExitLatency('当前节点')",ctx)
 await vm.runInContext("readExitStatus()",ctx)
 assert.deepEqual(calls,[['startLatency',''],['startLatency','当前节点'],['status',undefined],['latencyResult',undefined]])
 assert.deepEqual(messages,['当前节点测速超时'])
 assert.match(vm.runInContext("exitNodeLabel('original','当前节点')",ctx),/超时/)
})

test('a subscription switch restores the active route if saving fails', async()=>{
 const {db,requests,saves,apply}=fixture({rejectSave:true})
 assert.equal(await apply(),false)
 assert.equal(saves(),3)
 assert.equal(db.staticExit.pending,undefined)
 assert.deepEqual(requests,[['connect','replacement-yaml'],['connect','original-yaml']])
 assert.equal(db.staticExit.connection.subscription,'original')
})

test('restore verifies the previous route and keeps unsaved edits out of the vault',async()=>{
 const {db,requests,ctx,apply}=fixture()
 assert.equal(await apply(),true)
 assert.equal(db.staticExit.previous.connection.subscription,'original')
 await vm.runInContext('restoreExitConfiguration(exitLibrary())',ctx)
 assert.deepEqual(requests,[['connect','replacement-yaml'],['connect','original-yaml']])
 vm.runInContext("exitDraft.relay='临时选择'",ctx)
 assert.equal(db.staticExit.connection.relay,'当前节点')
 assert.equal(db.staticExit.previous.connection.subscription,'replacement')
})

test('failed restore retains the working route and the retry snapshot',async()=>{
 const {db,ctx,saves}=fixture({rejectCandidate:true})
 db.staticExit.previous={connection:{subscription:'replacement',relay:'替换节点',system:true},running:true}
 await assert.rejects(vm.runInContext('restoreExitConfiguration(exitLibrary())',ctx),/模拟出口验证失败/)
 assert.equal(saves(),2)
 assert.equal(db.staticExit.pending,undefined)
 assert.equal(db.staticExit.connection.subscription,'original')
 assert.equal(db.staticExit.previous.connection.subscription,'replacement')
})

test('restoring the pre-connect state stops the tunnel and preserves the current library',async()=>{
 const {db,ctx,requests}=fixture()
 db.staticExit.previous={connection:{system:false,chinaDirect:true},running:false}
 await vm.runInContext('restoreExitConfiguration(exitLibrary())',ctx)
 assert.deepEqual(requests,[['disconnect',undefined]])
 assert.equal(db.staticExit.connection.system,false)
 assert.equal(db.staticExit.subscriptions.length,2)
})

test('CSV updates preserve IDs, other accounts, and unrelated manually duplicated records',()=>{
 const profile={server:'example.com',port:80,username:'sample',password:'old'}
 const existing=[{...profile,id:'selected'},{...profile,id:'second'},{...profile,id:'other',username:'other'}]
 const rows=[{...profile,password:'first'},{...profile,password:'last'},{...profile,port:443}]
 const ctx=vm.createContext({document:{addEventListener(){}},existing,rows,uuid:()=> 'added'})
 vm.runInContext(view,ctx)
 const merged=vm.runInContext('mergeExitCSV(existing,rows)',ctx)
 assert.deepEqual(Array.from(merged,row=>row.id),['selected','second','other','added'])
 assert.equal(merged[0].password,'last')
 assert.equal(merged[1].password,'old')
 assert.equal(merged[2].username,'other')
 assert.equal(existing[0].password,'old')
})

test('whitelist extracts URL hosts and removes duplicates before saving',()=>{
 const ctx=vm.createContext({URL,document:{addEventListener(){}}})
 vm.runInContext(view,ctx)
 const normalized=vm.runInContext("normalizeExitBypass('https://A.example.com/path?q=1 A.example.com，例子.中国 1.2.3.4:443 [2001:db8::1]:8080 *.foo.cn 10.2.0.0/16')",ctx)
 assert.equal(normalized.bypass,'a.example.com\nxn--fsqu00a.xn--fiqs8s\n1.2.3.4\n2001:db8::1\nfoo.cn\n10.2.0.0/16')
 assert.equal(normalized.apps.length,0)
})

test('expired purge excludes both the saved route and offline selection',()=>{
 const {ctx,db}=fixture()
 db.staticExit.exits=['saved','selected','expired'].map(id=>({id,expires:'2000-01-01'}))
 db.staticExit.connection.exit='saved'
 const ids=vm.runInContext("exitDraft={useStatic:true,exit:'selected'};expiredExitIDs()",ctx)
 assert.deepEqual([...ids],['expired'])
})

test('recovery after an interrupted switch chooses the committed route over older history',async()=>{
 const {ctx,db,requests}=fixture()
 db.staticExit.previous={connection:{subscription:'replacement',relay:'替换节点'},running:true}
 db.staticExit.pending={connection:db.staticExit.connection,running:true}
 vm.runInContext("exitStatus={state:'disconnected'}",ctx)
 await vm.runInContext("restoreExitConfiguration(exitLibrary())",ctx)
 assert.deepEqual(requests,[['connect','original-yaml']])
 assert.equal(db.staticExit.pending,undefined)
 assert.equal(db.staticExit.connection.subscription,'original')
})

test('old linked subscriptions recover provider options once without changing other subscriptions',async()=>{
 const {ctx,db}=fixture()
 db.staticExit.subscriptions[0].url='https://fixture.invalid/sub'
 let fetched=0
 ctx.native=async(_,action,payload)=>{
  assert.equal(action,'subscription')
  assert.equal(payload.url,'https://fixture.invalid/sub')
  fetched++
  return {text:'updated-yaml',nodes:[{name:'当前节点'}]}
 }
 await vm.runInContext('upgradeExitSource(exitSource())',ctx)
 await vm.runInContext('upgradeExitSource(exitSource())',ctx)
 assert.equal(fetched,1)
 assert.equal(db.staticExit.subscriptions[0].text,'updated-yaml')
 assert.equal(db.staticExit.subscriptions[1].text,'replacement-yaml')
})

test('editing a subscription displays its own saved URL and only reloads nodes when necessary',async()=>{
 const {ctx,db,requests}=fixture()
 const [original,local]=db.staticExit.subscriptions
 const url='https://fixture.invalid/sub?token=example%26value&format=yaml'
 Object.assign(original,{name:'原订阅',url,updated:'2025-01-01'})
 local.name='本地订阅'
 const name={},link={},file={files:[]},submit={}
 const form={dataset:{},querySelector:()=>submit,setAttribute(){},removeAttribute(){}}
 const fields={'#dialog':form,'#exitSourceName':name,'#exitSourceURL':link,'#exitSourceFile':file}
 let linkAttributes
 Object.assign(ctx,{
  $:selector=>fields[selector],dialog(){},clearTimeout(){},dismiss(){},paintExitStatus(){},drawStaticExit(){},refreshExitStatus(){},
  input:(id,label,value,placeholder,attributes)=>{
   fields['#'+id].value=value
   if(id==='exitSourceURL')linkAttributes=attributes
   return ''
  }
 })
 const edit=id=>ctx.staticExitAction('subscription',{dataset:{id}})
 await edit(original.id)
 assert.equal(link.value,url)
 assert.match(linkAttributes,/type="text"/)
 name.value='重命名'
 await ctx.staticExitAction('saveSubscription')
 assert.deepEqual(requests,[])
 const saved=()=>db.staticExit.subscriptions[0]
 assert.equal(saved().name,'重命名')
 assert.equal(saved().url,url)
 assert.equal(saved().updated,original.updated)
 await edit(local.id)
 assert.equal(link.value,'')
 await edit(original.id)
 assert.equal(link.value,url)
 link.value=''
 await ctx.staticExitAction('saveSubscription')
 assert.equal(saved().url,url)
 assert.deepEqual(requests,[])

 vm.runInContext("exitStatus={state:'disconnected'}",ctx)
 const fetched=[]
 ctx.native=async(_,action,payload)=>{
  assert.equal(action,'subscription')
  fetched.push(payload.url)
  return {text:'new-yaml',nodes:original.nodes}
 }
 await edit(original.id)
 link.value='https://fixture.invalid/updated'
 await ctx.staticExitAction('saveSubscription')
 assert.equal(saved().url,link.value)
 assert.equal(saved().text,'new-yaml')
 await ctx.staticExitAction('refresh',{dataset:{id:original.id}})
 assert.deepEqual(fetched,[link.value,link.value])
 assert.equal(db.staticExit.subscriptions[1],local)
})

test('the first hidden status refresh prewarms and measures without a second poll',async()=>{
 const {ctx}=fixture()
 const actions=[]
 ctx.native=async(_,action)=>{
  actions.push(action)
  return {state:'disconnected',coreReady:true}
 }
 await vm.runInContext('exitStatus=emptyExitStatus;readExitStatus()',ctx)
 assert.deepEqual(actions,['status','prewarm','startLatency'])
 assert.equal(vm.runInContext('exitLatencyJob.background',ctx),true)
})

test('location label translates common fallback names and retains unknown cities',()=>{
 const {ctx}=fixture()
 ctx.esc=value=>value
 assert.equal(vm.runInContext("exitPlaceLabel({country:'US',region:'California',city:'Los Angeles'})",ctx),'美国 · 加利福尼亚州 · 洛杉矶')
 assert.equal(vm.runInContext("exitPlaceLabel({country:'美国',city:'Example'})",ctx),'美国 · Example')
})

test('macOS always uses system mode, including stored browser selections and recovery',()=>{
 const {ctx,db}=fixture()
 ctx.window={}
 db.staticExit.connection.system=false
 assert.equal(vm.runInContext('exitDefaultDraft().system',ctx),true)
 db.staticExit.connection.scopeChosen=true
 assert.equal(vm.runInContext('exitDefaultDraft().system',ctx),true)
 assert.equal(vm.runInContext('exitRoute(db.staticExit.connection,db.staticExit).system',ctx),true)
 assert.equal(vm.runInContext('exitDraftFrom({scopeChosen:true,system:false}).system',ctx),true)
 assert.equal(vm.runInContext('"scopeChosen" in exitDefaultDraft()',ctx),false)
})

test('only explicit setup installs the service and connections reuse it',async()=>{
 const {ctx}=fixture()
 const calls=[]
 ctx.native=async(_,action)=>{
  calls.push(action)
  if(action==='installNetworkService')return {serviceInstalled:true}
  return {state:'connected',system:true,dns:true,serviceInstalled:true}
 }
 await assert.rejects(vm.runInContext("exitStatus={state:'disconnected',serviceInstalled:false};applyExitSelection(exitDraft,undefined,true)",ctx),/请先安装网络服务/)
 assert.deepEqual(calls,[])
 await vm.runInContext("installExitService()",ctx)
 await vm.runInContext("applyExitSelection(exitDraft,undefined,true)",ctx)
 await vm.runInContext("exitStatus.state='disconnected';applyExitSelection(exitDraft,undefined,true)",ctx)
 assert.deepEqual(calls,['installNetworkService','connect','connect'])
})

test('browser-only use without timezone needs no installation or system authorization',async()=>{
 const {ctx,requests}=fixture()
 await vm.runInContext("exitStatus={state:'disconnected',serviceInstalled:false};applyExitSelection({...exitDraft,system:false,scopeChosen:true},undefined,true)",ctx)
 assert.deepEqual(requests,[['connect','original-yaml']])
})

test('a cancelled installation does not modify the vault or attempt a fallback',async()=>{
 const {ctx,saves}=fixture()
 const actions=[]
 ctx.native=async(_,action)=>{actions.push(action);throw Error('取消安装')}
 await assert.rejects(vm.runInContext("exitStatus={state:'disconnected',serviceInstalled:false};installExitService()",ctx),/取消安装/)
 assert.deepEqual(actions,['installNetworkService'])
 assert.equal(saves(),0)
})

test('a browser-only reply cannot satisfy a system connection',async()=>{
 const {ctx,db}=fixture()
 const actions=[]
 ctx.native=async(_,action)=>{
  actions.push(action)
  return {state:action==='connect'?'connected':'disconnected',system:false}
 }
 await assert.rejects(vm.runInContext("exitStatus={state:'disconnected',serviceInstalled:true};applyExitSelection(exitDraft,undefined,true)",ctx),/系统 TUN/)
 assert.deepEqual(actions,['connect','disconnect','status'])
 assert.equal(db.staticExit.pending,undefined)
})
