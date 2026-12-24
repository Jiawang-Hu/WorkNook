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
 return {db,requests,ctx,saves:()=>saves,apply:()=>vm.runInContext("applyExitSelection(subscriptionSelection(candidate,{...exitDraft,relays:{replacement:'替换节点'}}))",ctx)}
}

test('a failed subscription switch leaves the saved route alone', async()=>{
 const {db,requests,saves,apply}=fixture({rejectCandidate:true})
 await assert.rejects(apply(),/模拟出口验证失败/)
 assert.deepEqual(requests,[['connect','replacement-yaml'],['status',undefined]])
 assert.equal(saves(),2)
 assert.equal(db.staticExit.pending,undefined)
 assert.equal(db.staticExit.connection.subscription,'original')
})

function selectionFixture(running=true){
 const {ctx,db}=fixture()
 ctx.candidate.nodes.push({name:'较快节点'})
 Object.assign(ctx,{window:{worknookDesktop:true},$:()=>null,confirmationDialog:async()=> 'confirm',
  setTimeout:callback=>queueMicrotask(callback),clearTimeout(){},paintExitStatus(){},drawStaticExit(){},refreshExitStatus(){}})
 if(!running)vm.runInContext("exitStatus={state:'disconnected',coreReady:true}",ctx)
 return {ctx,db,switchSubscription:()=>ctx.staticExitAction('selectSubscription',{dataset:{id:'replacement'}})}
}

test('a previously saved automatic chain setting falls back to the saved relay',async()=>{
 const {ctx,db}=selectionFixture(false)
 db.staticExit.connection.autoChain={subscription:'original',exit:'static'}
 const draft=vm.runInContext('exitDefaultDraft()',ctx)
 const route=vm.runInContext('exitRoute(exitDefaultDraft(),exitLibrary())',ctx)
 assert.equal(draft.relay,'当前节点')
 assert.equal(route.relay,'当前节点')
 assert.equal('autoChain' in draft,false)
 assert.equal('autoChain' in route,false)
})

test('subscription switches reuse a remembered node or choose the fastest tested node',async()=>{
 for(const remembered of [false,true]){
  const {ctx,db,switchSubscription}=selectionFixture()
  if(remembered)db.staticExit.connection.relays={replacement:'替换节点'}
  const actions=[]
  ctx.native=async(_,action,payload)=>{
   actions.push(action)
   if(action==='startSelectionLatency')return {rows:[{name:'替换节点',ok:true,delay:80},{name:'较快节点',ok:true,delay:25}]}
   assert.equal(payload.relay,remembered?'替换节点':'较快节点')
   return {state:'connected',system:true,dns:true}
  }
  await switchSubscription()
  assert.deepEqual(actions,remembered?['connect']:['startSelectionLatency','connect'])
  assert.equal(db.staticExit.connection.relay,remembered?'替换节点':'较快节点')
 }
})

test('a failed candidate batch preserves the online route and allows offline manual selection',async()=>{
 for(const running of [true,false]){
  const {ctx,db,switchSubscription}=selectionFixture(running)
  ctx.native=async(_,action)=>{
   assert.equal(action,'startSelectionLatency')
   return {rows:[{name:'替换节点',ok:false},{name:'较快节点',ok:false}]}
  }
  if(running){
   await assert.rejects(switchSubscription(),/已保留当前线路/)
   assert.equal(db.staticExit.connection.subscription,'original')
  }else{
   await switchSubscription()
   assert.equal(db.staticExit.connection.subscription,'replacement')
   assert.equal(db.staticExit.connection.relay,'')
  }
 }
})

test('canceling the candidate batch leaves the connection and saved choice intact',async()=>{
 const {ctx,db,switchSubscription}=selectionFixture()
 const actions=[]
 ctx.native=async(_,action)=>{
  actions.push(action)
  if(action==='startSelectionLatency'){
   await ctx.staticExitAction('cancelSubscriptionSwitch')
   return true
  }
 }
 await switchSubscription()
 assert.deepEqual(actions,['startSelectionLatency','cancelLatency'])
 assert.equal(db.staticExit.connection.subscription,'original')
 assert.equal(db.staticExit.pending,undefined)
})

test('the current choice takes precedence over valid subscription history and missing nodes fall back to automatic',()=>{
 const {ctx}=selectionFixture(false)
 const read=code=>vm.runInContext(code,ctx)
 assert.equal(read('subscriptionSelection(candidate,exitDraft).relay'),'')
 assert.equal(read("exitDraft.relays={original:'当前节点',replacement:'较快节点'};subscriptionSelection(candidate,exitDraft).relay"),'较快节点')
 assert.equal(read("exitDraft={...exitDraft,subscription:'replacement',relay:'替换节点'};cleanExitDraft(exitLibrary());exitDraft.relay"),'替换节点')
 assert.equal(read("candidate.nodes.shift();cleanExitDraft(exitLibrary());exitDraft.relay"),'较快节点')
 assert.equal(read("candidate.nodes=[{name:'新节点'}];cleanExitDraft(exitLibrary());exitDraft.relay"),'')
})

test('starting with no remembered node resolves automatic selection and saves the connected relay',async()=>{
 const {ctx,db}=selectionFixture(false)
 const calls=[]
 ctx.native=async(_,action,payload)=>{
  calls.push([action,payload.relay])
  if(action==='startSelectionLatency')return {rows:[
   {name:'替换节点',ok:true,delay:80},{name:'较快节点',ok:true,delay:25},{name:'其他订阅',ok:true,delay:1}
  ]}
  return {state:'connected',system:true,dns:true}
 }
 vm.runInContext("db.staticExit.connection=subscriptionSelection(candidate,exitDraft);exitDraft=exitDefaultDraft()",ctx)
 await ctx.staticExitAction('connect')
 assert.deepEqual(calls,[['startSelectionLatency',undefined],['connect','较快节点']])
 assert.equal(db.staticExit.connection.relays.replacement,'较快节点')
 assert.equal(vm.runInContext('exitDefaultDraft().relay',ctx),'较快节点')
})

test('explicit automatic selection retries a saved choice and preserves it on failure',async()=>{
 const {ctx,db}=selectionFixture()
 const calls=[]
 db.staticExit.subscriptions[0].nodes.push({name:'更快节点'})
 let works=false
 ctx.native=async(_,action,payload)=>{
  calls.push(action)
  if(action==='startSelectionLatency')return {rows:[
   {name:'当前节点',ok:works,delay:80},{name:'更快节点',ok:works,delay:25}
  ]}
  assert.equal(payload.relay,'更快节点')
  return {state:'connected',system:true,dns:true}
 }
 await assert.rejects(ctx.staticExitAction('selectRelay',{value:''}),/没有节点测速成功/)
 assert.equal(db.staticExit.connection.relay,'当前节点')
 assert.equal(vm.runInContext('exitDraft.relay',ctx),'当前节点')
 works=true
 await ctx.staticExitAction('selectRelay',{value:''})
 assert.deepEqual(calls,['startSelectionLatency','startSelectionLatency','connect'])
 assert.equal(db.staticExit.connection.relay,'更快节点')
})

test('cancelling a pending Windows connect also releases a reply already in flight',async()=>{
 for(const crossed of [false,true]){
  const {ctx,db}=selectionFixture(false)
  const actions=[]
  let finish,started
  const ready=new Promise(resolve=>{started=resolve})
  ctx.native=async(_,action)=>{
   actions.push(action)
   if(action==='connect')return new Promise((resolve,reject)=>{
    finish=()=>crossed?resolve({state:'connected',system:true,dns:true}):reject(Error('cancelled'))
    started()
   })
   if(action==='cancelConnect'){finish();return true}
   return {state:'disconnected'}
  }
  vm.runInContext("exitWorking='connect'",ctx)
  const pending=vm.runInContext("applyExitSelection(exitDraft,exitLibrary().subscriptions,true)",ctx)
  await ready
  await ctx.staticExitAction('cancelConnect')
  await assert.rejects(pending,/取消/)
  assert.deepEqual(actions,['connect','cancelConnect',...crossed?['disconnect']:[],'status'])
  assert.equal(db.staticExit.pending,undefined)
  assert.equal(vm.runInContext('exitStatus.state',ctx),'disconnected')
 }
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

test('a batch displays usable relays while slow nodes are pending and only announces the final result',async()=>{
 const {ctx,db}=fixture()
 db.staticExit.subscriptions[0].nodes.push({name:'慢节点'})
 const fast={name:'当前节点',ok:true,delay:39}
 const messages=[],calls=[]
 let pending=true
 ctx.notify=message=>messages.push(message)
 ctx.native=async(_,action)=>{
  calls.push(action)
  if(action==='startLatency')return {cached:[{name:'慢节点',ok:false,timeout:true}]}
  if(action==='latencyResult')return pending?{pending:true,updates:[fast]}:{rows:[fast,{name:'慢节点',ok:false,timeout:true}]}
  return {state:'connected',coreReady:true}
 }
 await vm.runInContext("exitStatus.coreReady=true;startExitLatency('')",ctx)
 await vm.runInContext("readExitStatus()",ctx)
 assert.equal(vm.runInContext("exitLatencyJob.ready.has('当前节点')",ctx),true)
 assert.match(vm.runInContext("exitNodeLabel('original','当前节点')",ctx),/39 ms/)
 assert.match(vm.runInContext("exitNodeLabel('original','慢节点')",ctx),/测速中/)
 assert.deepEqual(messages,[])
 pending=false
 await vm.runInContext("readExitStatus()",ctx)
 assert.equal(vm.runInContext("exitLatencyJob",ctx),null)
 assert.deepEqual(calls,['startLatency','status','latencyResult','latencyResult'])
 assert.deepEqual(messages,['1 / 2 个节点测速成功，1 个超时'])
 assert.match(vm.runInContext("exitNodeLabel('original','慢节点')",ctx),/超时/)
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
 assert.equal(db.staticExit.connection.system,true)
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

test('both hosts use the system tunnel, including stored browser selections and recovery',()=>{
 const {ctx,db}=fixture()
 db.staticExit.connection.system=false
 db.staticExit.connection.scopeChosen=true
 for(const window of [{},{worknookDesktop:{}}]){
  ctx.window=window
  assert.equal(vm.runInContext('exitDefaultDraft().system',ctx),true)
  assert.equal(vm.runInContext('exitRoute(db.staticExit.connection,db.staticExit).system',ctx),true)
  assert.equal(vm.runInContext('exitDraftFrom({scopeChosen:true,system:false}).system',ctx),true)
  assert.equal(vm.runInContext('"scopeChosen" in exitDefaultDraft()',ctx),false)
 }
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

test('legacy browser selections cannot skip the network service requirement',async()=>{
 const {ctx,requests}=fixture()
 ctx.window={worknookDesktop:{}}
 await assert.rejects(vm.runInContext("exitStatus={state:'disconnected',serviceInstalled:false};applyExitSelection({...exitDraft,system:false,scopeChosen:true},undefined,true)",ctx),/请先安装网络服务/)
 assert.deepEqual(requests,[])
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

test('Windows stop bypasses a stalled poll and live measurement, coalesces clicks and rejects late events',async()=>{
 const {ctx}=selectionFixture()
 const actions=[]
 let stop
 ctx.native=(_,action)=>{
  actions.push(action)
  return new Promise(resolve=>{stop=resolve})
 }
 vm.runInContext("exitStatusPending=new Promise(()=>{});exitLatencyJob={stream:4,id:'original',text:'original-yaml',ready:new Set()}",ctx)
 const first=ctx.staticExitAction('disconnect'),again=ctx.staticExitAction('disconnect')
 assert.deepEqual(actions,['disconnect'])
 assert.equal(vm.runInContext("exitWorking",ctx),'disconnect')
 ctx.exitDelayEvent({stream:4,result:{rows:[{name:'当前节点',ok:true,delay:10}]}})
 stop({state:'disconnected'})
 await Promise.all([first,again])
 assert.equal(vm.runInContext("exitStatus.state==='disconnected'&&!exitLatencyJob&&!exitLatencies.size&&!exitWorking",ctx),true)
})

test('Windows ignores a verification that returns after stop',async()=>{
 const {ctx}=selectionFixture()
 let reply
 const actions=[]
 ctx.native=(_,action)=>{
  actions.push(action)
  if(action==='verify')return new Promise(resolve=>{reply=resolve})
  return {state:'disconnected'}
 }
 const verify=ctx.staticExitAction('verify')
 await new Promise(resolve=>setImmediate(resolve))
 await ctx.staticExitAction('disconnect')
 reply({state:'connected',dns:true,system:true})
 await verify
 assert.deepEqual(actions,['verify','disconnect'])
 assert.equal(vm.runInContext("exitStatus.state==='disconnected'&&!exitWorking&&!exitInterrupted",ctx),true)
})

test('Windows connects from early results by default and explicit automatic selection waits for the full batch',async()=>{
 assert.doesNotMatch(view,/name="quickRelay"|快速选点/)
 for(const mode of ['default','previously-off','previously-on','explicit']){
  const explicit=mode==='explicit'
  const {ctx,db}=selectionFixture(explicit)
  ctx.candidate.nodes.push({name:'第三节点'},{name:'最后节点'})
  const calls=[]
  ctx.native=async(_,action,payload)=>{
   calls.push(action)
   if(action==='startSelectionLatency')return {joined:true}
   if(action==='latencyResult')return {rows:[{name:'最后节点',ok:true,delay:8},{name:'替换节点',ok:true,delay:40}]}
   return {state:'connected',system:true,dns:true,relay:payload.relay}
  }
  vm.runInContext('db.staticExit.connection=subscriptionSelection(candidate,exitDraft)',ctx)
  if(mode.startsWith('previously-'))db.staticExit.connection.quickRelay=mode==='previously-on'
  vm.runInContext(`exitDraft=exitDefaultDraft()
    exitLatencyJob={id:candidate.id,text:candidate.text,stream:10,ready:new Set()}`,ctx)
  const updates=['替换节点','较快节点','第三节点'].map((name,i)=>({name,ok:true,delay:40-i*10}))
  ctx.exitDelayEvent({stream:9,result:{rows:updates}})
  assert.equal(vm.runInContext('exitLatencyJob.ready.size',ctx),0)
  ctx.exitDelayEvent({stream:10,result:{pending:true,updates}})
  if(explicit)await ctx.staticExitAction('selectRelay',{value:''})
  else await ctx.staticExitAction('connect')
  assert.deepEqual(calls,['startSelectionLatency',explicit?'latencyResult':'cancelLatency','connect'])
  assert.equal(db.staticExit.connection.relay,explicit?'最后节点':'第三节点')
  assert.equal('quickRelay' in db.staticExit.connection,false)
 }
})

test('Windows automatic selection compares the same site and distinguishes provisional results',async()=>{
 const {ctx}=selectionFixture(false)
 ctx.native=async()=>({rows:[
  {name:'替换节点',ok:true,delay:20,rank:110,site:2},
  {name:'较快节点',ok:true,delay:70,rank:70,site:1}
 ]})
 vm.runInContext("exitLatencyJob={stream:1,id:'original',text:'original-yaml',ready:new Set()}",ctx)
 ctx.exitDelayEvent({stream:1,result:{pending:true,updates:[{name:'当前节点',unconfirmed:true}]}})
 assert.equal(vm.runInContext("exitLatencyJob.ready.size===0&&exitLatencyJob.review.size===1",ctx),true)
 assert.match(vm.runInContext("exitNodeLabel('original','当前节点')",ctx),/未确认/)
 assert.equal(await ctx.chooseFastestExitRelay(ctx.candidate),'较快节点')
})

test('a vault save completing after Windows stop cannot activate the old route',async()=>{
 const {ctx,db}=selectionFixture(false)
 const calls=[]
 let finish
 ctx.commit=async change=>{
  if(!finish)await new Promise(resolve=>{finish=resolve})
  change()
  return true
 }
 ctx.native=async(_,action)=>{calls.push(action);return {state:'disconnected'}}
 const connect=ctx.staticExitAction('connect')
 await new Promise(resolve=>setImmediate(resolve))
 await ctx.staticExitAction('disconnect')
 finish()
 await connect
 assert.deepEqual(calls,['disconnect'])
 assert.equal(db.staticExit.pending,undefined)
})

test('Windows buffers progress that arrives before the IPC start response',async()=>{
 const {ctx}=selectionFixture(false)
 const times=[]
 ctx.performance={now:()=>0,getEntriesByName:()=>[],measure:name=>times.push(name)}
 ctx.native=async(_,action)=>{
  assert.equal(action,'startLatency')
  ctx.exitDelayEvent({stream:3,result:{rows:[{name:'当前节点',ok:true,delay:1}]}})
  ctx.exitDelayEvent({stream:4,result:{rows:[{name:'当前节点',ok:true,delay:69}]}})
  return {stream:4}
 }
 await ctx.startExitLatency('',false,true,0)
 assert.equal(vm.runInContext('exitLatencyJob',ctx),null)
 assert.match(vm.runInContext("exitNodeLabel('original','当前节点')",ctx),/69 ms/)
 assert.deepEqual(times,['worknook.exit.batch.first','worknook.exit.batch.90','worknook.exit.batch.complete'])
})

test('fast selection starts its 150 ms window after the first success',async()=>{
 const {ctx}=selectionFixture(false)
 let now=1000,first
 ctx.Date={now:()=>now}
 ctx.setTimeout=(run,ms)=>{now+=ms;queueMicrotask(run)}
 ctx.native=async(_,action)=>{
  if(action==='startSelectionLatency')return {}
  if(action==='latencyResult'){
   if(now<1400)return {pending:true}
   first??=now
   return {pending:true,updates:[{name:'较快节点',ok:true,delay:10}]}
  }
  assert.equal(action,'cancelLatency')
  return true
 }
 assert.equal(await ctx.chooseFastestExitRelay(ctx.candidate,true),'较快节点')
 assert.equal(now-first,150)
})

test('WebKit retains the existing polling and ordered disconnect path',async()=>{
 const {ctx}=selectionFixture()
 ctx.window={}
 const calls=[]
 ctx.native=async(_,action,payload)=>{
  calls.push(action)
  if(action==='startLatency'){
   assert.equal('stream' in payload,false)
   return {}
  }
  return {state:'disconnected'}
 }
 await ctx.startExitLatency('',false,true)
 let release
 ctx.blocked=new Promise(resolve=>{release=resolve})
 vm.runInContext("exitStatusPending=blocked",ctx)
 const stop=ctx.staticExitAction('disconnect')
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(calls,['startLatency'])
 release()
 await stop
 assert.deepEqual(calls,['startLatency','cancelLatency','disconnect'])
})
