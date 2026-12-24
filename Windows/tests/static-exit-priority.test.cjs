'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {PassThrough}=require('node:stream')
const {StaticExit,StaticExitProcess}=require('../static-exit.cjs')

test('disconnect bypasses the ordinary queue and invalidates both pending and unsent operations',async()=>{
 const bridge=new StaticExit({userData:'fixture'})
 const calls=[]
 let verify,stop
 bridge.coreReady=true
 bridge.process={request:({action})=>{
  calls.push(action)
  return new Promise(resolve=>{if(action==='verify')verify=resolve;else stop=resolve})
 }}
 const first=bridge.handle({value:'verify'})
 const queued=bridge.handle({value:'connect'})
 await new Promise(resolve=>setImmediate(resolve))
 const disconnected=bridge.handle({value:'disconnect'})
 assert.equal(bridge.handle({value:'disconnect'}),disconnected)
 assert.deepEqual(calls,['verify','disconnect'])
 stop({state:'disconnected',proxy:{password:'fixture'}})
 assert.equal('proxy' in await disconnected,false)
 verify({state:'connected'})
 await Promise.all([first,queued].map(p=>assert.rejects(p,/取消/)))
 assert.deepEqual(calls,['verify','disconnect'])
})

test('fragmented responses, progress and stop acknowledgement keep separate request IDs',async()=>{
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
 const worker=new StaticExitProcess('fixture',[],()=>child)
 const events=[]
 worker.event=(name,data)=>events.push([name,data.stream])
 const started=worker.request({action:'startLatency'})
 child.stdout.write('{"seq":1,"result":{"stream":1}}\n')
 await started
 const update=Buffer.from(JSON.stringify({stream:1,result:{pending:true,updates:[{name:'节点'}]}})+'\n')
 const split=update.indexOf('节点')+1
 child.stdout.write(update.subarray(0,split))
 child.stdout.write(update.subarray(split))
 const previous=worker.request({action:'verify'})
 const stopped=worker.request({action:'disconnect'})
 const body=Buffer.from([
  {stream:1,result:{pending:true,updates:[{name:'节点'}]}},
  {stream:5,result:{pending:true}},
  {seq:2,error:'取消'},
  {seq:3,result:{forwardingStopped:true}},
  {seq:3,result:{state:'disconnected'}}
 ].map(value=>JSON.stringify(value)).join('\n')+'\n')
 child.stdout.write(body)
 await assert.rejects(previous,/取消/)
 assert.deepEqual(await stopped,{state:'disconnected'})
 assert.deepEqual(events,[['exitDelay',1],['exitStopped',undefined]])
 assert.equal(worker.pending.size,0)
 child.emit('exit')
})
