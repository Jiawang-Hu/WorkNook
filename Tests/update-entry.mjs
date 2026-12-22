import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'

function fixture(){
 const requests=[]
 const label={textContent:'检查更新'}
 const attributes={}
 const button={dataset:{},querySelector:()=>label,setAttribute:(key,value)=>attributes[key]=value}
 const install={},serviceLabel={}
 const panel={querySelector:selector=>selector==='.settingsServiceStatus'?serviceLabel:install}
 const fields={'[data-act="checkForUpdates"]':button,'#dialog [type=submit]':{focus(){}},'.settingsDialog':{},'.settingsStaticExit':panel}
 const settings={}
 let serviceState={state:'disconnected',coreReady:true,serviceInstalled:true}
 let finish
 const postMessage=msg=>{
  if(msg.action==='load')return new Promise(()=>{})
  if(msg.action==='staticExit'&&msg.value==='status')return Promise.resolve(serviceState)
  requests.push(msg)
  if(msg.action==='external')return Promise.resolve(true)
  if(msg.action==='staticExit'&&msg.value==='installNetworkService'){
   serviceState={...serviceState,serviceInstalled:true,serviceNeedsUpdate:false}
   return Promise.resolve(serviceState)
  }
  return new Promise((resolve,reject)=>{finish={resolve,reject}})
 }
 const ctx=vm.createContext({URL,clearTimeout(){},setTimeout(){},window:{webkit:{messageHandlers:{desktop:{postMessage}}}},
  openDialog:(title,content,action)=>Object.assign(settings,{title,content,action}),
  document:{querySelector:selector=>fields[selector],querySelectorAll:selector=>fields[selector]?[fields[selector]]:[],addEventListener(){}}})
 for(const file of ['icons','static-exit','app'])vm.runInContext(readFileSync(new URL(`../UI/${file}.js`,import.meta.url),'utf8'),ctx)
 vm.runInContext('db={items:[]};appVersion="8.6.4";dialog=openDialog;notify=()=>{}',ctx)
 const render=()=>vm.runInContext('sidebar()',ctx)
 const openSettings=()=>vm.runInContext('run("settings")',ctx)
 const click=()=>vm.runInContext('run("checkForUpdates")',ctx)
 return {ctx,requests,label,attributes,button,settings,render,openSettings,click,finish:()=>finish,
  install,serviceLabel,setService:state=>serviceState={state:'disconnected',coreReady:true,...state}}
}

test('settings is always visible and contains a separate update button',async()=>{
 const {ctx,render,settings,openSettings}=fixture()
 for(const section of ['dashboard','mail','account','project','todo','staticExit']){
  vm.runInContext(`section='${section}'`,ctx)
  assert.match(render(),/data-act="settings" aria-label="设置"/)
  assert.doesNotMatch(render(),/data-act="checkForUpdates"/)
  await openSettings()
  assert.equal(settings.title,'设置')
  assert.equal(settings.action,'close')
  assert.doesNotMatch(settings.content,/accountAutofill|登录填充建议|role="switch"/)
  assert.match(settings.content,/当前版本 <span class="settingsVersion">v8\.6\.4<\/span>/)
  assert.match(settings.content,/data-act="close"[^>]*aria-label="关闭设置"/)
  assert.match(settings.content,/软件更新[\s\S]*<button type="button"[^>]*data-act="checkForUpdates"/)
  assert.match(settings.content,/通用设置[\s\S]*data-act="releaseNotes"/)
  assert.match(settings.content,/静态出口设置[\s\S]*data-act="exit:installNetworkService" disabled/)
 }
 vm.runInContext('db.accountAutofill=false',ctx)
 await openSettings()
 assert.doesNotMatch(settings.content,/accountAutofill|登录填充建议|role="switch"/)
})

test('service setup from other modules only enables installation when the current service is missing',async()=>{
 const {ctx,requests,openSettings,install,serviceLabel,setService}=fixture()
 vm.runInContext("section='project'",ctx)
 await openSettings()
 assert.equal(install.disabled,true)
 assert.equal(serviceLabel.textContent,'已安装')
 await vm.runInContext('run("exit:installNetworkService")',ctx)
 assert.deepEqual(requests,[])
 setService({serviceInstalled:false,state:'connected'})
 await openSettings()
 assert.equal(install.disabled,true)
 setService({serviceInstalled:false})
 await openSettings()
 assert.equal(install.disabled,false)
 await vm.runInContext('run("exit:installNetworkService")',ctx)
 assert.equal(requests.length,1)
 assert.equal(requests[0].value,'installNetworkService')
 assert.equal(install.disabled,true)
 assert.equal(serviceLabel.textContent,'已安装')
 await vm.runInContext('run("releaseNotes")',ctx)
 assert.equal(requests[1].action,'external')
 assert.match(requests[1].value,/WorkNook\/releases$/)
})

test('an integrated network service update refreshes the open settings panel without installing again',async()=>{
 const {ctx,requests,openSettings,install,serviceLabel,setService}=fixture()
 setService({serviceInstalled:false,serviceNeedsUpdate:true})
 await openSettings()
 assert.equal(install.disabled,false)
 assert.equal(serviceLabel.textContent,'已安装旧版，需要更新')
 setService({serviceInstalled:true,serviceNeedsUpdate:false})
 await vm.runInContext('receive("exitNetworkServiceUpdated",{})',ctx)
 assert.equal(install.disabled,true)
 assert.equal(serviceLabel.textContent,'已安装')
 assert.deepEqual(requests,[])
})

test('settings shows update progress across reopening and allows retries after a failure',async()=>{
 const {requests,label,attributes,button,settings,openSettings,click,finish}=fixture()
 await openSettings()
 const running=click()
 await click()
 assert.equal(requests.length,1)
 assert.equal(requests[0].action,'checkForUpdates')
 assert.equal(button.disabled,true)
 assert.equal(label.textContent,'正在检查…')
 assert.equal(attributes['aria-busy'],'true')
 await openSettings()
 assert.match(settings.content,/data-act="checkForUpdates"[^>]*aria-busy="true" disabled/)

 finish().reject(Error('mock failure'))
 await assert.rejects(running,/mock failure/)
 assert.equal(button.disabled,false)
 assert.equal(label.textContent,'检查更新')
 assert.equal(attributes['aria-busy'],'false')
 const retry=click()
 finish().resolve(true)
 await retry
 assert.equal(requests.length,2)
 assert.equal(button.disabled,false)
})

test('a compatible service can be updated for standby only while disconnected',async()=>{
 const {ctx,requests,openSettings,install,serviceLabel,setService}=fixture()
 setService({serviceInstalled:true,serviceNeedsUpdate:true,state:'connected'})
 await openSettings()
 assert.equal(install.disabled,true)
 setService({serviceInstalled:true,serviceNeedsUpdate:true})
 await openSettings()
 assert.equal(install.textContent,'更新网络服务')
 assert.match(serviceLabel.textContent,/加快连接/)
 setService({serviceInstalled:true,serviceNeedsUpdate:true,coreStandbySupported:true,coreStartReport:false})
 await openSettings()
 assert.match(serviceLabel.textContent,/判断是否使用了预热内核/)
 assert.equal(install.disabled,false)
 assert.deepEqual(requests,[])
 await vm.runInContext('run("exit:installNetworkService")',ctx)
 assert.equal(requests.length,1)
 assert.equal(requests[0].value,'installNetworkService')
 assert.equal(install.disabled,true)
})
