import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {readFileSync} from 'node:fs'

const source=['memo-documents','memo-vectors','memo-cloud'].map(name=>readFileSync(new URL('../UI/'+name+'.js',import.meta.url),'utf8')).join('\n')
const picture=(file,ocr=[])=>({file,ocr,recognition:{}})
const plate={text:'A123',rect:[10,50,20,5]}
const answer={content:JSON.stringify({description:'前保险杠受损',objects:['汽车','汽车'],relatedKeywords:['理赔']})}
const flush=()=>new Promise(resolve=>setImmediate(resolve))
function fixture(items,enabled,respond){
 let now=1000,id=0
 const timers=new Map(),calls=[]
 const status=()=>({...enabled})
 const ctx=vm.createContext({esc:s=>s.replaceAll('<','&lt;'),TextDecoder,atob,Date:{now:()=>now},
  setTimeout:(fn,ms)=>{timers.set(++id,{fn,due:now+ms});return id},clearTimeout:k=>timers.delete(k)})
 vm.runInContext(source,ctx)
 let saved
 const queue=ctx.memoRecognitionQueue({
  items:()=>items,
  request:async(op,data)=>{
   if(op==='status')return status()
   if(op==='save'){
    for(const [s,k] of Object.entries(data.edits))enabled[s]=!!k
    if(data.useStoredGlm)enabled.glm=true
    return status()
   }
   calls.push(data)
   return respond(data,op)
  },
  stats(){},refresh(){},persist(){saved=JSON.stringify(items)}
 })
 return {ctx,calls,queue,items,restore:()=>JSON.parse(saved),async advance(ms){
  now+=ms
  for(const [k,t] of timers)if(t.due<=now){timers.delete(k);t.fn()}
  await flush()
 }}
}

test('classification keeps a plate in both services and routes a dense document to OCR',()=>{
 const {ctx}=fixture([],{},()=>{})
 const route=item=>Array.from(ctx.memoPictureRoute(item))
 assert.deepEqual(route(picture('empty')),['glm'])
 assert.deepEqual(route(picture('car',[plate])),['glm','paddle'])
 const lines=Array.from({length:10},(_,i)=>({text:'这是一个用于测试的密集段落',rect:[8,6*i,82,5]}))
 assert.deepEqual(route(picture('paper',lines)),['paddle'])
 assert.deepEqual(route({...picture('draft'),pending:true}),[])
 assert.deepEqual(route({...picture('error'),localUnavailable:true}),['glm','paddle'])
 assert.deepEqual(route({kind:'file',name:'报告.pdf'}),[])
 assert.throws(()=>ctx.memoPictureInfo('bad'))
 assert.deepEqual(Array.from(ctx.memoPictureInfo(answer.content).tags),['汽车'])
})

test('missing keys wait, successful half remains searchable, Paddle job resumes after restart',async()=>{
 const state=fixture([picture('car',[plate])],{},d=>d.service==='siliconflow'?answer:{job:'abc'})
 const {queue,calls}=state
 queue.start();await flush()
 assert.equal(calls.length,0)
 assert.equal(queue.counts().waiting,1)
 await queue.save({siliconflow:'fake'});await flush()
 assert.equal(calls.length,1)
 assert.equal(queue.counts().waiting,1)
 assert.equal(state.restore()[0].recognition.glm.related[0],'理赔')
 await queue.save({paddle:'fake'});await flush()
 assert.equal(calls.length,2)
 const reopened=fixture(state.restore(),{siliconflow:true,paddle:true},d=>({text:'模拟结果'}))
 reopened.queue.start();await flush()
 assert.equal(reopened.calls.length,0)
 await reopened.advance(5001)
 assert.deepEqual(reopened.calls.map(c=>[c.file,c.job]),[['car','abc']])
 assert.equal(reopened.queue.counts().photos,1)
 assert.equal(reopened.restore()[0].recognition.paddle.text,'模拟结果')
 await reopened.advance(60000)
 assert.equal(reopened.calls.length,1)
})

test('visual names and parts are searchable without hard-coded categories',()=>{
 const {ctx}=fixture([],{},()=>{})
 const fields=glm=>Array.from(ctx.memoCloudFields({recognition:{glm}}),entry=>entry[1])
 const rich=ctx.memoPictureInfo(JSON.stringify({description:'银色轿车',objects:['轿车'],categories:['汽车','车辆'],
  aliases:['私家车','轿车'],parts:['前保险杠'],keywords:['脱落'],relatedKeywords:['定损','私家车']}))
 assert.ok(ctx.memoSearchQuery('汽车 保险杠 脱落 私家车 定损').all(fields(rich)))
 assert.deepEqual(Array.from(rich.names),['汽车','车辆','私家车'])
 assert.deepEqual(Array.from(rich.related),['定损'])
 for(const old of [{description:'一辆白色轿车'},{tags:['乘用车']},{tags:['SUV']}]){
  assert.ok(!ctx.memoSearchQuery('汽车').all(fields(old)))
  assert.ok(!ctx.memoSearchQuery('事故').all(fields(old)))
  assert.ok(!old.names)
 }
 for(const old of [{tags:['自行车']},{tags:['摩托车']},{description:'花盆',related:['轿车']}])
  assert.ok(!ctx.memoSearchQuery('汽车').all(fields(old)))
 assert.ok(!ctx.memoSearchQuery('轿车').all(fields({tags:['汽车']})))
})

test('valid text-free OCR completes manual photo recognition without losing prior text or retrying',async()=>{
 for(const text of ['','原文字']){
  const car=picture('car')
  car.recognition={both:true,glm:{description:'银色轿车'},repeat:{paddle:true},job:{id:'ok',start:0}}
  if(text)car.recognition.paddle={text}
  const state=fixture([car],{paddle:true},()=>({text:'  '}))
  state.queue.start();await flush()
  assert.equal(state.queue.counts().photos,1)
  assert.equal(car.recognition.paddle.text,text)
  assert.equal(car.recognition.job,undefined)
  const reopen=fixture(state.restore(),{paddle:true},()=>({}))
  reopen.queue.start();await reopen.advance(7200000)
  assert.equal(reopen.calls.length,0)
  assert.equal(reopen.queue.counts().photos,1)
 }
 const bad=picture('bad',[plate])
 bad.recognition.glm={description:'内容'}
 const state=fixture([bad],{paddle:true},()=>({}))
 state.queue.start();await flush()
 assert.equal(state.queue.counts().waiting,1)
 assert.equal(bad.recognition.retry.paddle.kind,'format')
})

test('quota, network and bad credentials retry silently without a busy loop',async()=>{
 const errors=['quota','network','auth']
 const state=fixture([picture('car'),picture('tree')],{glm:true},()=>errors.length?{error:errors.shift()}:answer)
 const {queue,calls,advance}=state
 queue.start();await flush()
 assert.equal(queue.counts().waiting,2)
 await advance(59000);assert.equal(calls.length,1)
 await advance(1000);assert.equal(calls.length,2)
 queue.online();await flush()
 assert.equal(calls.length,3)
 await advance(60000);assert.equal(calls.length,3)
 await queue.save({glm:'replaced'});await flush()
 assert.equal(queue.counts().photos,2)
 assert.equal(calls.length,5)
})

test('4B then optional GLM then shared 35B, stopping at first success',async()=>{
 for(const [enabled,success,expected] of [
  [{siliconflow:true,glm:true},'siliconflow',['siliconflow']],
  [{siliconflow:true,glm:true},'glm',['siliconflow','glm']],
  [{siliconflow:true,glm:true},'siliconflow35',['siliconflow','glm','siliconflow35']],
  [{siliconflow:true},'siliconflow35',['siliconflow','siliconflow35']],
  [{glm:true},'glm',['glm']]
 ]){
  const state=fixture([picture('one')],enabled,d=>d.service===success?answer:{error:'busy'})
  state.queue.start();await flush()
  assert.deepEqual(state.calls.map(d=>d.service),expected)
  for(const d of state.calls)assert.equal(!!d.fallback,d.service==='siliconflow35')
  assert.equal(state.restore()[0].recognition.glm.provider,success)
  assert.deepEqual(state.restore()[0].recognition.retry??{},{})
  await state.advance(60000)
  assert.equal(state.calls.length,expected.length)
 }
})

test('busy providers do not send an untried backlog to the paid service',async()=>{
 const state=fixture([picture('one'),picture('two')],{siliconflow:true,glm:true},
  d=>d.file==='two'||d.service==='siliconflow35'?answer:{error:'busy'})
 state.queue.start();await flush()
 assert.deepEqual(state.calls.map(d=>d.service),['siliconflow','glm','siliconflow35'])
 assert.equal(state.queue.counts().waiting,1)
 await state.advance(15000)
 assert.equal(state.calls.at(-1).service,'siliconflow')
 assert.equal(state.queue.counts().photos,2)
})

test('all providers down, offline recovery resumes from free model; tests never cascade',async()=>{
 let online=false
 const state=fixture([picture('one')],{siliconflow:true,glm:true},d=>online?answer:
  d.service==='glm'?{error:'busy',code:1305}:{error:'network'})
 state.queue.start();await flush()
 assert.deepEqual(state.calls.map(d=>d.service),['siliconflow','glm','siliconflow35'])
 assert.equal(state.queue.counts().waiting,1)
 await state.advance(14999)
 await assert.rejects(state.queue.test('glm','','png'),/1305/)
 await assert.rejects(state.queue.test('siliconflow','','png'),/暂时无法连接/)
 assert.equal(state.calls.length,5)
 online=true
 state.queue.online();await flush()
 assert.equal(state.calls.length,6)
 assert.equal(state.restore()[0].recognition.glm.provider,'siliconflow')
})

test('invalid shared key skips paid model, adding stored GLM wakes waiting images',async()=>{
 const state=fixture([picture('one')],{siliconflow:true,storedGlm:true},d=>d.service==='glm'?answer:{error:'auth'})
 state.queue.start();await flush()
 assert.deepEqual(state.calls.map(d=>d.service),['siliconflow'])
 await state.queue.save({},true);await flush()
 assert.deepEqual(state.calls.map(d=>d.service),['siliconflow','glm'])
 assert.equal(state.queue.counts().photos,1)
})

test('removing Qwen while GLM is running prevents stale paid fallback',async()=>{
 let finish
 const state=fixture([picture('photo')],{siliconflow:true,glm:true},d=>
  d.service==='glm'?new Promise(resolve=>{finish=resolve}):{error:'busy'})
 state.queue.start();await flush()
 await state.queue.save({siliconflow:''})
 finish({error:'busy'});await flush()
 assert.deepEqual(state.calls.map(d=>d.service),['siliconflow','glm','glm'])
 finish(answer);await flush()
 assert.equal(state.restore()[0].recognition.glm.provider,'glm')
})

test('deletion or key removal while a request is active discards stale responses',async()=>{
 let finish
 const state=fixture([picture('first'),picture('second')],{siliconflow:true},()=>new Promise(r=>{finish=r}))
 state.queue.start();await flush()
 const first=state.items.shift()
 finish(answer);await flush()
 assert.ok(!first.recognition.glm)
 await state.queue.save({siliconflow:''})
 finish(answer);await flush()
 assert.equal(state.queue.counts().waiting,1)
 assert.ok(!state.items[0].recognition.glm)
})

test('failed refresh keeps old search terms and never blocks the other provider',async()=>{
 const item=picture('car',[plate])
 item.recognition={glm:{description:'保险杠'},repeat:{glm:true}}
 let attempts=0
 const state=fixture([item],{glm:true,paddle:true},d=>d.service==='glm'
  ?++attempts===1?{content:'invalid JSON'}:answer
  :{text:'扫描文字'})
 state.queue.start()
 await flush()
 const fields=()=>Array.from(state.ctx.memoCloudFields(item),entry=>entry[1])
 assert.deepEqual(fields(),['保险杠','扫描文字'])
 assert.equal(state.queue.counts().waiting,1)
 await state.advance(15000)
 assert.ok(fields().includes('前保险杠受损'))
 assert.equal(state.queue.counts().photos,1)
 assert.equal(state.calls.filter(c=>c.service==='paddle').length,1)
})

test('files never enter the photo queue, including legacy PDF jobs and newly saved API keys',async()=>{
 const files=['a.pdf','b.txt','c.docx','d.csv','e.pptx'].map(name=>({name,file:name,kind:'file',
  searchTags:['旧文件检索词'],recognition:{job:{id:'legacy'},document:{text:'旧正文'},paddle:{text:'识别缓存'}}}))
 const state=fixture(files,{paddle:true,siliconflow:true},()=>{throw Error('unexpected upload')})
 state.queue.start();await flush()
 await state.queue.save({paddle:'mock'});await state.advance(1e6)
 assert.equal(state.calls.length,0)
 assert.deepEqual({...state.queue.counts()},{photos:0,running:0,waiting:0})
 for(const file of files){
  assert.equal(state.ctx.memoCloudFields(file).length,0)
  assert.equal(state.ctx.memoNeeded(file).length,0)
 }
})

test('file and picture matching supports literal punctuation, OCR breaks, width variants and separate terms',()=>{
 const {ctx}=fixture([],{},()=>{})
 const q=ctx.memoSearchQuery('保险 ab.123')
 assert.equal(q.all(['保\n险杠','ＡＢ．１２３']),true)
 assert.equal(q.all(['保 险杠','ＡＢX１２３']),false)
 assert.equal(q.highlight('保 险 <ＡＢ．１２３>'),'<mark>保 险</mark> &lt;<mark>ＡＢ．１２３</mark>>')
 assert.ok(ctx.memoSearchQuery('保险').excerpt('x'.repeat(5000)+'保\n险公司').includes('<mark>保\n险</mark>'))
})

test('compatibility matches highlight only the corresponding original characters',()=>{
 const {ctx}=fixture([],{},()=>{})
 const q=ctx.memoSearchQuery
 for(const [term,before,source] of [
  ['项目1号','备注，','项目①号'],['项目①号','🙂','项目1号'],
  ['项目10号','编号⑪，','项目 ⑩ 号'],['1','第','⑪'],['ffi','ﬁ','ﬃ'],
  ['kg','重','㎏'],['é','分解','e\u0301'],['ab12','⑩','ＡＢ\n⑫'],
  ['项目10号','甲'.repeat(4095),'项目⑩号']
 ]){
  const text=before+source+'。'
  assert.ok(q(term).matches(text),term)
  assert.equal(q(term).highlight(text),before+'<mark>'+source+'</mark>。')
  assert.ok(q(term).excerpt(text).includes('<mark>'+source+'</mark>'))
 }
 assert.equal(q('1 2').highlight('⑫与①②'),'<mark>⑫</mark>与<mark>①</mark><mark>②</mark>')
 assert.equal(q('项目1号').highlight('项目⑩号'),'项目⑩号')
})

test('related queries prefer coverage over repetition and avoid guessing identifiers and tags',()=>{
 const {ctx}=fixture([],{},()=>{})
 const rows=[['白色轿车','正在修理'],['汽车 汽车 汽车'],['保险单'],['盆栽']]
 const related=q=>ctx.memoSearchQuery(q).related(rows,row=>row)
 const match=related('白色 修理 说明')
 assert.deepEqual(Array.from(match.results),[rows[0]])
 assert.equal(match.matcher.all(rows[1]),false)
 assert.equal(match.matcher.highlight('正在修理'), '正在<mark>修理</mark>')
 assert.equal(related('保单'),undefined)
 assert.equal(related('车子'),undefined)
 for(const q of ['保险杠','汽车 AB123','汽车.pdf','#车子','冰川望远镜'])assert.equal(related(q),undefined)
})

const models=['BAAI/bge-m3','BAAI/bge-large-zh-v1.5']
function photoQueue(api){
 const {ctx,advance}=fixture([],{},()=>{})
 const calls=[],state=ctx.memoPhotoSearch(async(op,params)=>{
  calls.push([op,params.model,params.query])
  return api(op,params)
 },()=>{})
 const image={file:'car',recognition:{glm:{description:'轿车'}}}
 state.saved(ctx.memoPhotoSources([image]))
 return {state,calls,image,advance,ctx}
}

test('a failed primary query retries, builds the fallback index and never mixes query and image models',async()=>{
 const {state,advance,calls}=photoQueue((op,p)=>op==='photoBatch'?{count:1}:
   p.model===models[0]?{error:'service'}:{hits:[{file:'car',score:.87}]})
 await advance(50000)
 assert.equal(calls.length,0)
 state.keys(true);await flush()
 state.find('汽');await advance(240)
 state.find('汽车');await advance(449)
 assert.equal(calls.length,1)
 await advance(1)
 await advance(1200)
 assert.deepEqual(calls,[
  ['photoBatch',models[0],undefined],
  ['photoQuery',models[0],'汽车'],['photoQuery',models[0],'汽车'],
  ['photoBatch',models[1],undefined],['photoQuery',models[1],'汽车']
 ])
 assert.equal(state.find('汽车').hits[0].file,'car')
 await advance(600001)
 state.find('白色轿车');await flush()
 assert.deepEqual(calls.at(-1),['photoBatch',models[0],undefined])
})

test('both models down pause in background, reconnect, and do not index again on unrelated saves',async()=>{
 let online=false
 const {state,image,advance,calls,ctx}=photoQueue(()=>online?{count:1}:{error:'restricted'})
 state.keys(true);await flush()
 await advance(1200);await advance(1200)
 assert.deepEqual(calls.map(c=>c[1]),[models[0],models[0],models[1],models[1]])
 await advance(14000);assert.equal(calls.length,4)
 online=true
 state.online();await flush()
 state.saved(ctx.memoPhotoSources([image]));await advance(100000)
 assert.equal(calls.length,5)
 state.saved(ctx.memoPhotoSources([]));state.find('search');await advance(1000)
 assert.equal(calls.length,5)
})

test('stale photo responses cannot overwrite a later query or survive a removed key',async()=>{
 let finish
 const {state,advance,calls}=photoQueue(op=>op==='photoBatch'?{count:1}:new Promise(r=>{finish=r}))
 state.keys(true);await flush()
 state.find('旧词');await advance(500)
 state.find('新词')
 finish({hits:[{file:'car',score:1}]});await flush()
 assert.equal(state.find('新词').hits.length,0)
 await advance(500)
 assert.equal(calls.at(-1)[2],'新词')
 state.keys(false)
 finish({hits:[{file:'car',score:1}]});await flush()
 assert.equal(state.find('新词').hits.length,0)
})

test('semantic photos respect scope, suppress weak and duplicate hits and use similarity order',()=>{
 const {ctx}=fixture([],{},()=>{})
 const pics=['car','flower','lake','other'].map(file=>({file,recognition:{glm:{description:file}}}))
 const hits=[['deleted',.98],['flower',.31],['car',.97],['lake',.78],['other',.82]].map(([file,score])=>({file,score}))
 const result=ctx.memoSemanticPhotos({model:0,hits},[{pics}],[{p:pics[0]}],n=>n.pics)
 assert.deepEqual(Array.from(result,r=>r.p.file),['other','lake'])
})

test('photo index tracks the saved revision, including when recognition finishes during another save',async()=>{
 const {ctx,state,image,advance,calls}=photoQueue(()=>({count:1}))
 const previous=ctx.memoPhotoSources([image])
 image.recognition.glm={description:'修改后的画面'}
 const doc={file:'doc',kind:'file',recognition:image.recognition}
 const plain={file:'plain',ocr:[{text:'仅 OCR'}]}
 const next=ctx.memoPhotoSources([image,plain,doc])
 assert.deepEqual([...next.keys()],['car'])
 assert.equal(previous.get('car').description,'轿车')
 state.keys(true);await advance(1)
 state.saved(previous);await advance(1)
 assert.equal(calls.length,1)
 state.saved(next);await advance(1)
 assert.equal(calls.length,2)
})

test('authentication errors wait for the shared key instead of uploading to another model',async()=>{
 let valid=false
 const {state,calls,advance}=photoQueue(()=>valid?{count:1}:{error:'auth'})
 state.keys(true);await flush()
 await advance(60000)
 assert.equal(calls.length,1)
 assert.equal(state.find('汽车').unavailable,true)
 valid=true;state.keys(true)
 await flush()
 assert.deepEqual(calls.map(c=>c[1]),[models[0],models[0]])
})

test('file queue indexes local work while scans wait and retries only after backoff or a credential change',async()=>{
 const {ctx,advance}=fixture([],{},()=>{})
 const calls=[]
 let attempts=0
 const queue=ctx.memoDocuments(async(op,data)=>{
  if(op==='fileList')return {A:'ocr'}
  calls.push([op,data.file])
  if(op==='filePrepare')return {state:'ready'}
  if(op==='fileOCR')return ++attempts===1?{error:'quota',state:'ocr'}:{state:'ready',updated:true}
 },()=>{},()=>{})
 await queue.saved(['a','b'].map(file=>({file,name:file+'.pdf'})))
 await advance(1000)
 assert.deepEqual(calls,[['filePrepare','B']])
 assert.equal(queue.counts().waiting,1)
 queue.keys(true)
 await advance(10000)
 await advance(10000)
 assert.equal(attempts,1)
 queue.keys(true)
 await advance(1)
 assert.equal(attempts,2)
 assert.equal(queue.counts().ready,2)
})

test('new document searches discard stale asynchronous results, including after removal',async()=>{
 const {ctx,advance}=fixture([],{},()=>{})
 const pending=[]
 const item={file:'a',name:'A.txt'}
 const queue=ctx.memoDocuments(async(op,data)=>{
  if(op==='fileList')return {A:'ready'}
  return new Promise(resolve=>pending.push(()=>resolve({hits:[{file:'A',part:'1',term:data.terms[0]}]})))
 },()=>{},()=>{})
 await queue.saved([item])
 queue.find('保险')
 await advance(100)
 queue.find('汽车')
 await advance(100)
 pending[1]()
 await flush()
 pending[0]()
 await flush()
 assert.deepEqual([...queue.fields(item)],['汽车'])
 queue.find('条款')
 await advance(100)
 await queue.saved([])
 pending[2]()
 await flush()
 assert.equal(queue.fields(item).length,0)
})

test('a broken scan cannot prevent a later file from being recognized',async()=>{
 const {ctx,advance}=fixture([],{},()=>{})
 const attempts=[]
 const queue=ctx.memoDocuments(async(op,data)=>{
  if(op==='fileList')return {A:'ocr',B:'ocr'}
  attempts.push(data.file)
  return data.file==='A'?{state:'ocr',error:'expired'}:{state:'ready',updated:true}
 },()=>{},()=>{})
 queue.keys(true)
 await queue.saved(['a','b'].map(file=>({file,name:file+'.pdf'})))
 await advance(1)
 await advance(5000)
 assert.deepEqual(attempts,['A','B'])
 assert.equal(queue.counts().ready,1)
})
