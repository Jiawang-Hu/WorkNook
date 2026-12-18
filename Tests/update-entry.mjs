import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'

function fixture(){
 const requests=[]
 const label={textContent:'检查更新'}
 const attributes={}
 const button={dataset:{},querySelector:()=>label,setAttribute:(key,value)=>attributes[key]=value}
 const fields={'[data-act="checkForUpdates"]':button,'#accountAutofill':{focus(){}}}
 const settings={}
 let finish
 const postMessage=msg=>{
  if(msg.action==='load')return new Promise(()=>{})
  requests.push(msg)
  return new Promise((resolve,reject)=>{finish={resolve,reject}})
 }
 const ctx=vm.createContext({URL,window:{webkit:{messageHandlers:{desktop:{postMessage}}}},
  openDialog:(title,content,action)=>Object.assign(settings,{title,content,action}),
  document:{querySelector:selector=>fields[selector],addEventListener(){}}})
 for(const file of ['icons','app'])vm.runInContext(readFileSync(new URL(`../UI/${file}.js`,import.meta.url),'utf8'),ctx)
 vm.runInContext('db={items:[]};appVersion="8.6.4";dialog=openDialog',ctx)
 const render=()=>vm.runInContext('sidebar()',ctx)
 const openSettings=()=>vm.runInContext('run("settings")',ctx)
 const click=()=>vm.runInContext('run("checkForUpdates")',ctx)
 return {ctx,requests,label,attributes,button,settings,render,openSettings,click,finish:()=>finish}
}

test('settings is always visible and contains a separate update button',async()=>{
 const {ctx,render,settings,openSettings}=fixture()
 for(const section of ['mail','account','project']){
  vm.runInContext(`section='${section}'`,ctx)
  assert.match(render(),/data-act="settings" aria-label="设置"/)
  assert.doesNotMatch(render(),/data-act="checkForUpdates"/)
  await openSettings()
  assert.equal(settings.title,'设置')
  assert.equal(settings.action,'saveSettings')
  assert.match(settings.content,/role="switch"[^>]*id="accountAutofill"[^>]*checked/)
  assert.match(settings.content,/当前版本 <span class="settingsVersion">v8\.6\.4<\/span>/)
  assert.match(settings.content,/data-act="close"[^>]*aria-label="关闭设置"/)
  assert.match(settings.content,/软件更新[\s\S]*<button type="button"[^>]*data-act="checkForUpdates"/)
 }
 vm.runInContext('db.accountAutofill=false',ctx)
 await openSettings()
 assert.doesNotMatch(settings.content,/id="accountAutofill"[^>]*checked/)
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
