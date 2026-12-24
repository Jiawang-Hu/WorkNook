'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {Vault}=require('../vault.cjs')
const {Memos}=require('../memo.cjs')
const {word}=require('../memo-document.cjs')
const JSZip=require('jszip')

const storage={
  isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async s=>Buffer.from(s),
  decryptStringAsync:async b=>({result:b.toString()})
}
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const state={version:1,seq:1,books:['未分类'],notes:[],drafts:[],bin:[]}
async function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'WorkNook-memos-'))
  const instances=[]
  t.after(()=>{for(const item of instances){item.vectors.close();item.documents.close()}fs.rmSync(root,{recursive:true,force:true})})
  const desktop={nativeImage:{createFromBuffer:()=>({isEmpty:()=>false})},
    dialog:{showOpenDialog:async()=>({filePaths:[root]})}}
  const open=async()=>{
    const vault=new Vault(root,storage)
    await vault.open()
    const item=new Memos(vault,desktop)
    instances.push(item)
    return item
  }
  return {open,root,store:await open()}
}
test('memo-only library persists key, reads plain records, rejects wrong versions and corrupt records',async t=>{
  const {open,store}=await fixture(t)
  assert.equal(store.load(),'')
  const records=JSON.stringify({...state,notes:[{body:['测试记录']} ]})
  store.save(records)
  assert.equal((await open()).load(),records)
  assert.throws(()=>store.save(JSON.stringify({...state,version:2})))
  assert.equal((await open()).load(),records)
  const file=path.join(store.content,'records'),data=fs.readFileSync(file)
  assert.ok(data.includes('测试记录'))
  data[0]=0
  fs.writeFileSync(file,data)
  const broken=await open()
  assert.throws(()=>broken.load(),SyntaxError)
  await assert.rejects(broken.handle({action:'memoSave',value:records}))
  assert.deepEqual(fs.readFileSync(file),data)
})
test('old vault stays intact, attachments are isolated and drafts and trash keep them live',async t=>{
  const {open,store}=await fixture(t)
  store.vault.save({items:[],legacy:'原值'})
  const before=fs.readFileSync(store.vault.file)
  store.load()
  const id=store.importImage(png),other=store.importImage(png)
  const get=value=>store.imageResponse({url:'nook-memo://image/'+value,method:'GET'})
  assert.equal(get(id).status,200)
  assert.equal(get('../records').status,404)
  assert.equal(get(id+'?x').status,404)
  assert.throws(()=>store.importImage(Buffer.from('<svg/>').toString('base64')))
  assert.equal(fs.readFileSync(path.join(store.content,id)).toString('base64'),png)
  fs.unlinkSync(path.join(store.content,other))
  assert.equal(get(other).status,404)
  const row={body:['',{file:id},'']}
  for (const key of ['drafts','notes','bin']) {
    store.save(JSON.stringify({...state,[key]:[row]}))
    assert.equal(get(id).status,200)
  }
  const reopened=await open()
  reopened.load()
  reopened.save(JSON.stringify(state))
  assert.equal(get(id).status,404)
  assert.deepEqual(fs.readFileSync(store.vault.file),before)
})
test('ordinary files reopen, save a copy and stay out of the image protocol',async t=>{
  const {open,store,root}=await fixture(t)
  store.load()
  const content=Buffer.from('附件内容')
  assert.throws(()=>store.importAttachment('a!=='))
  const id=store.importAttachment(content.toString('base64'),'待创建.txt')
  const copy=path.join(root,'pending.txt')
  store.desktop.dialog.showSaveDialog=async (_,options)=>{
    assert.equal(options.defaultPath,'待创建.txt')
    return {filePath:copy}
  }
  assert.equal(await store.saveAttachment(id),true)
  assert.deepEqual(fs.readFileSync(copy),content)
  assert.equal(store.live.size,0)
  const discarded=store.importAttachment(content.toString('base64'),'已放弃.txt')
  store.save(JSON.stringify(state),['file-'+discarded])
  await assert.rejects(store.saveAttachment(discarded),/移除/)
  const row={body:['',{file:id,kind:'file',name:'访谈提纲.txt'},'']}
  store.save(JSON.stringify({...state,drafts:[row]}))
  const file=path.join(store.content,'file-'+id)
  assert.deepEqual(fs.readFileSync(file),content)
  assert.equal(store.imageResponse({url:'nook-memo://image/'+id,method:'GET'}).status,404)
  const reopened=await open()
  reopened.load()
  const target=path.join(root,'copy.txt')
  reopened.desktop.dialog.showSaveDialog=async (_,options)=>{
    assert.equal(options.defaultPath,'访谈提纲.txt')
    return {filePath:target}
  }
  assert.equal(await reopened.saveAttachment(id),true)
  assert.deepEqual(fs.readFileSync(target),content)
  reopened.save(JSON.stringify({...state,bin:[row]}))
  assert.ok(fs.existsSync(file))
  reopened.save(JSON.stringify(state))
  assert.ok(!fs.existsSync(file))
})
test('open attachment copies with the original extension before save and after reopening',async t=>{
  const {open,store}=await fixture(t)
  store.load()
  const content=Buffer.from('演示文件')
  const name='封面'.repeat(60)+'.pptx'
  const id=store.importAttachment(content.toString('base64'),name)
  const opened=[]
  store.desktop.shell={openPath:async file=>{
    assert.equal(path.extname(file),'.pptx')
    assert.deepEqual(fs.readFileSync(file),content)
    opened.push(file)
    return ''
  }}
  t.after(()=>store.cleanOpenedAttachments())
  assert.equal(await store.handle({action:'memoOpenAttachment',value:id}),true)
  assert.equal(opened.length,1)
  const drag=store.stageAttachment(id)
  assert.equal(path.extname(drag),'.pptx')
  assert.deepEqual(fs.readFileSync(drag),content)
  assert.notEqual(drag,opened[0])
  store.discardAttachmentCopy(drag)
  assert.ok(!fs.existsSync(drag))
  const row={body:['',{file:id,kind:'file',name},'']}
  store.save(JSON.stringify({...state,notes:[row]}))
  const reopened=await open()
  t.after(()=>reopened.cleanOpenedAttachments())
  reopened.load()
  assert.equal(await reopened.handle({action:'memoOpenAttachment',value:id}),true)
  assert.notEqual(opened[0],opened[1])
  reopened.desktop.dialog.showSaveDialog=async (_,options)=>{
    assert.equal(options.defaultPath,path.basename(opened[1]))
    return {canceled:true}
  }
  assert.equal(await reopened.saveAttachment(id),false)
  reopened.save(JSON.stringify(state))
  await assert.rejects(reopened.handle({action:'memoOpenAttachment',value:id}),/附件已移除/)
  reopened.cleanOpenedAttachments()
  assert.ok(!fs.existsSync(opened[1]))
})
test('discard only retires unreferenced imports after a successful save',async t=>{
  const {open,store}=await fixture(t)
  store.load()
  const pending=store.importAttachment('YQ==','待放弃.txt')
  const retained=store.importAttachment('Yg==','保留.txt')
  const photo=store.importImage(png)
  const discarded=['file-'+pending,'file-'+retained,photo]
  const row={body:['',{file:retained,kind:'file',name:'保留.txt'},'',{file:photo},'']}
  const next=JSON.stringify({...state,drafts:[row]})
  const write=store.write
  store.write=()=>{throw Error('模拟保存失败')}
  assert.throws(()=>store.save(next,discarded),/模拟保存失败/)
  for (const id of discarded) assert.ok(store.read(id))
  store.write=write
  store.save(next,discarded)
  assert.equal(store.read('file-'+pending),null)
  assert.throws(()=>store.stageAttachment(pending),/移除/)
  const reopened=await open()
  assert.equal(reopened.load(),next)
  assert.equal(reopened.read('file-'+retained).toString(),'b')
  assert.equal(reopened.image(photo).toString('base64'),png)
})
test('Word uses paragraph spacing without soft breaks or empty spacer paragraphs',async()=>{
  const long='新版先把搜索做顺手。输入关键词后，直接显示匹配的那一行。'.repeat(5)
  const cell='会议记录。'.repeat(16)
  const note={title:'记录',date:'2026-01-01',time:'12:34',category:'工作',color:'#4976eb',tags:['示例'],
    body:[{runs:[{text:long,flags:['i','s'],highlight:'ffc6dc'}]},{cells:[cell,'']}]}
  const next={...note,title:'',body:[{runs:[{text:'表格后的正文',flags:[]}]}]}
  const zip=await JSZip.loadAsync(await word([note,next]))
  const xml=await zip.file('word/document.xml').async('string')
  assert.doesNotMatch(xml,/<w:(br|cr)\b/)
  assert.doesNotMatch(xml,/<w:pBdr>|MARKER_ID|MARKER_COLOR/)
  assert.equal(xml.match(/<wp:extent cx="57150" cy="190500"/g).length,2)
  assert.equal(xml.match(/<a:prstGeom prst="roundRect"/g).length,2)
  assert.equal(xml.match(/w:before="880"/g).length,1)
  // Two metadata paragraphs, one title, two body paragraphs and two cells.
  assert.equal(xml.match(/<w:p\b/g).length,7)
  assert.equal(xml.match(/<w:tc\b/g).length,2)
  for (const value of [long,cell,'表格后的正文','w:fill="FFC6DC"','w:before="880"','<w:i/>','<w:strike/>'])
    assert.ok(xml.includes(value),value)
  assert.match(await zip.file('word/header1.xml').async('string'),/WorkNook/)
  assert.match(await zip.file('word/footer1.xml').async('string'),/PAGE/)
})
test('export uses selected folder and unique names, handles reserved names and expired folders',async t=>{
  const {open,store,root}=await fixture(t)
  store.load()
  const call=(value,params={})=>store.handle({action:'memoExport',value,...params})
  const note={title:'测试',date:'2026-01-01',time:'12:34',category:'工作',tags:['示例'],
    body:[{runs:[{text:'<文字>&',flags:['b','mark']}]},{cells:['甲','乙']},{image:store.importImage(png),caption:'图片'}]}
  const data={name:'CON',format:'docx',notes:[note]}
  assert.ok((await call('save',{...data,path:root})).expired)
  const {token}=await call('choose')
  const result=await call('save',{...data,token})
  assert.deepEqual(result.files,['_CON.docx'])
  const bytes=fs.readFileSync(path.join(root,result.files[0]))
  assert.equal(bytes.subarray(0,2).toString(),'PK')
  assert.deepEqual((await call('save',{...data,token})).files,['_CON (2).docx'])
  assert.deepEqual(fs.readFileSync(path.join(root,result.files[0])),bytes)
  await assert.rejects(call('reveal',{token,receipt:result.receipt}))
  const second=await open()
  second.load()
  const saved=await second.handle({action:'memoExport',value:'restore'})
  assert.notEqual(saved.token,token)
  assert.equal(saved.path,fs.realpathSync.native(root))
  await assert.rejects(call('save',{...data,token,split:true,notes:[note,{...note,body:[{image:'../x'}]}]}))
  assert.ok(!fs.existsSync(path.join(root,note.date+' 测试.docx')))
  fs.mkdirSync(path.join(root,'out'))
  store.desktop.dialog.showOpenDialog=async()=>({filePaths:[path.join(root,'out')]})
  const next=await call('choose')
  fs.renameSync(next.path,next.path+'2')
  fs.mkdirSync(next.path)
  assert.ok((await call('save',{...data,token:next.token})).expired)
})
test('cloud keys stay encrypted, only committed images can upload and result downloads omit tokens',async t=>{
  const {store,root,open}=await fixture(t)
  store.load()
  const id=store.importImage(png)
  const row={body:[{file:id,recognition:{}}]}
  store.save(JSON.stringify({...state,drafts:[row]}))
  const request=(value,data)=>store.handle({action:'memoCloud',value,...data})
  const params={file:id,service:'paddle'}
  assert.deepEqual(await request('read',params),{error:'missing'})
  store.write('recognition-keys',Buffer.from(JSON.stringify({
    paddle:'mock-secret',siliconflow:'mock-free',glm:'mock-legacy',siliconflow35:'mock-old',imageModel:'siliconflow35'
  })))
  const bytes=fs.readFileSync(path.join(root,'Library.nook.memos','recognition-keys'))
  assert.equal(bytes.includes('mock-'),false)
  const reopened=await open()
  reopened.load()
  assert.deepEqual(await reopened.handle({action:'memoCloud',value:'status'}),
    {paddle:true,siliconflow:true,glm:false,storedGlm:true})
  assert.deepEqual(await request('read',params),{error:'file'})
  await assert.rejects(request('save',{edits:{siliconflow35:'mock-paid'}}),/无效/)
  assert.deepEqual(await request('read',{...params,service:'siliconflow'}),{error:'file'})
  store.save(JSON.stringify({...state,notes:[row]}))
  store.desktop.nativeImage.createFromBuffer=()=>({getSize:()=>({width:1,height:1}),toJPEG:()=>Buffer.from(png,'base64')})
  let downloads=0,valid=true,paddleLimited=false,siliconflowLimited=false
  let pages=[{markdown:{text:'扫描件'}}]
  const models=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.redirect,'error')
    if(new URL(url).hostname==='result.bcebos.com'){
      assert.equal(options.headers.Authorization,undefined)
      downloads++
      return Response.json({result:{layoutParsingResults:pages}})
    }
    if(url==='https://open.bigmodel.cn/api/paas/v4/chat/completions'){
      const payload=JSON.parse(options.body)
      assert.equal(payload.model,'glm-4.6v-flash')
      assert.deepEqual(payload.thinking,{type:'disabled'})
      assert.equal(options.headers.Authorization,'Bearer mock-legacy')
      return Response.json({error:{code:'1305',message:'sensitive'}},{status:429})
    }
    if(url==='https://api.siliconflow.cn/v1/chat/completions'){
      const payload=JSON.parse(options.body)
      const paid=payload.model==='Qwen/Qwen3.5-35B-A3B'
      assert.ok(paid||payload.model==='Qwen/Qwen3.5-4B')
      assert.equal(options.headers.Authorization,'Bearer mock-free')
      assert.equal(payload.enable_thinking,false)
      assert.match(payload.messages[0].content[0].image_url.url,/^data:image\/(jpeg|png);base64,/)
      models.push(payload.model)
      if(siliconflowLimited)return new Response(null,{status:429})
      return Response.json({choices:[{message:{content:'{"description":"车头受损"}'}}]})
    }
    assert.equal(options.headers.Authorization,'Bearer mock-secret')
    if(options.method==='POST'){
      assert.equal(options.body.get('model'),'PaddleOCR-VL-1.8')
      assert.equal(options.body.get('file').name,'input.jpg')
      if(paddleLimited)return Response.json({code:12001},{status:403})
      return Response.json({data:{jobId:'test'}})
    }
    return Response.json({data:{state:'done',resultUrl:{jsonUrl:valid?'https://result.bcebos.com/test':'https://bcebos.com.invalid/a'}}})
  })
  assert.deepEqual(await request('read',params),{job:'test'})
  assert.deepEqual(await request('read',{...params,job:'test'}),{text:'扫描件'})
  pages=[{markdown:{text:''}}]
  assert.deepEqual(await request('read',{...params,job:'test'}),{text:''})
  pages=[]
  assert.deepEqual(await request('read',{...params,job:'test'}),{error:'format'})
  pages=[{markdown:{}}]
  assert.deepEqual(await request('read',{...params,job:'test'}),{error:'format'})
  valid=false
  assert.deepEqual(await request('read',{...params,job:'test'}),{error:'format'})
  assert.equal(downloads,4)
  const free={...params,service:'siliconflow'},paid={...params,service:'siliconflow35'}
  const glm={...params,service:'glm'}
  assert.deepEqual(await request('read',glm),{error:'permission'})
  assert.deepEqual(await request('test',{...glm,sample:png}),{error:'busy',code:1305,status:429})
  await request('save',{edits:{},useStoredGlm:true})
  assert.deepEqual(await request('read',glm),{error:'busy',code:1305,status:429})
  assert.deepEqual(await request('test',{...paid,fallback:true,sample:png}),{error:'permission'})
  assert.deepEqual(await request('read',paid),{error:'permission'})
  assert.deepEqual(await request('read',free),{content:'{"description":"车头受损"}'})
  siliconflowLimited=true
  assert.deepEqual(await request('read',free),{error:'restricted',status:429})
  assert.deepEqual(models,['Qwen/Qwen3.5-4B','Qwen/Qwen3.5-4B'])
  siliconflowLimited=false
  assert.deepEqual(await request('read',{...paid,fallback:true}),{content:'{"description":"车头受损"}'})
  assert.equal(models.at(-1),'Qwen/Qwen3.5-35B-A3B')
  paddleLimited=true
  assert.deepEqual(await request('read',params),{error:'quota',code:12001,status:403})
  await request('save',{edits:{siliconflow:'',glm:''}})
  assert.deepEqual(await request('status'),{paddle:true,siliconflow:false,glm:false,storedGlm:false})
  assert.deepEqual(await request('read',{...paid,fallback:true}),{error:'missing'})
  store.write('recognition-keys',Buffer.from(JSON.stringify({siliconflow35:'mock-free'})))
  assert.equal((await request('status')).siliconflow,true)
  assert.deepEqual(await request('read',free),{content:'{"description":"车头受损"}'})
})

test('legacy encrypted memos and vec0 conversion preserve user data, discard OCR caches and never upload attachments',async t=>{
  const {store,open}=await fixture(t)
  store.vault.save({items:[]})
  fs.mkdirSync(store.root,{recursive:true})
  const file=require('node:crypto').randomUUID().toUpperCase(),photo=require('node:crypto').randomUUID().toUpperCase()
  const attachment={file,kind:'file',name:'旧合同.pdf',searchTags:['标签'],recognition:{job:{id:'old'},paddle:{text:'旧识别正文'}}}
  const image={file:photo,searchTags:['图片标记'],caption:'原有说明',recognition:{glm:{description:'海滩',tags:['沙滩']}}}
  const old={...state,notes:[{body:['记录',attachment,image]}],drafts:[{body:[attachment]}],bin:[{body:[attachment]}]}
  const source=name=>path.join(store.root,name)
  const write=(name,data)=>fs.writeFileSync(source(name),store.seal(name,Buffer.from(data)))
  write('records',JSON.stringify(old))
  write(photo,Buffer.from(png,'base64'))
  write('recognition-keys',JSON.stringify({siliconflow:'mock-key',paddle:'mock-token'}))
  const key='file-'+file,cache='text-v1-'+key
  write(cache,'文档缓存')
  fs.writeFileSync(source(key),'corrupt')
  assert.throws(()=>store.load(),/解密/)
  assert.ok(fs.existsSync(source('records'))&&!fs.existsSync(store.content))
  write(key,'%PDF-source')
  const model='BAAI/bge-m3',vector=Buffer.from(new Float32Array(1024).fill(.25).buffer)
  const db=new(require('node:sqlite').DatabaseSync)(store.vectors.path)
  db.exec('CREATE TABLE photos(file TEXT,model TEXT,sealed BLOB)')
  db.prepare('INSERT INTO photos VALUES (?,?,?)').run(photo,model,store.seal('photo-embedding-v1/'+photo+'/'+model+'/海滩 沙滩',vector))
  db.close()
  let requests=0
  t.mock.method(globalThis,'fetch',async()=>{requests++;throw Error('unexpected upload')})
  const json=store.load()
  assert.ok(!json.includes('标签')&&!json.includes('图片标记')&&json.includes('海滩')&&json.includes('沙滩')&&json.includes('原有说明')&&!json.includes('旧识别正文')&&!json.includes('mock-key'))
  assert.equal(fs.readFileSync(path.join(store.content,'records'),'utf8'),json)
  assert.ok(!fs.existsSync(source(cache))&&!fs.existsSync(source('records')))
  store.write('records',Buffer.from(JSON.stringify(old)))
  assert.equal(store.load(),json)
  assert.equal(fs.readFileSync(path.join(store.content,'records'),'utf8'),json)
  assert.ok(!fs.readFileSync(source('recognition-keys')).includes('mock-key'))
  assert.equal(store.read(key).toString(),'%PDF-source')
  assert.equal(store.image(photo).toString('base64'),png)
  const op=(value,params={})=>store.handle({action:'memoCloud',value,file,...params})
  assert.equal((await op('status')).paddle,true)
  assert.deepEqual(await op('photoBatch',{model}),{count:1,more:false})
  assert.equal(store.vectors.db.prepare('SELECT file FROM photo_m3 WHERE embedding MATCH ? AND k=1').get(vector).file,photo)
  assert.equal(store.vectors.db.prepare("SELECT 1 FROM sqlite_master WHERE name='photos'").get(),undefined)
  for(const pdf of [true,false])assert.deepEqual(await op('read',{service:'paddle',pdf}),{error:'file'})
  await assert.rejects(op('document'))
  assert.equal(requests,0)
  store.vectors.close()
  assert.equal((await open()).load(),json)
})

test('SQLite photo search keeps models and vault data isolated, handles out of order batches, reopen and deletion',async t=>{
  const {store,open}=await fixture(t)
  store.load()
  const models=['BAAI/bge-m3','BAAI/bge-large-zh-v1.5']
  const image=description=>({file:store.importImage(png),name:'private-name',caption:'private-caption',
    ocr:[{text:'private-ocr'}],recognition:{glm:{description},paddle:{text:'private-paddle'}}})
  const car=image('轿车'),plant=image('绿植'),draft=image('private-draft'),trash=image('private-bin')
  const doc={...image('private-doc'),kind:'file',name:'private.pdf'}
  const input={...state,notes:[{body:['private-note',car,plant,doc]}],drafts:[{body:[draft]}],bin:[{body:[trash]}]}
  const exec=(app,value,model=models[0],args={})=>app.handle({action:'memoCloud',value,model,...args})
  store.save(JSON.stringify(input))
  assert.deepEqual(await exec(store,'photoBatch'),{error:'missing'})
  await exec(store,'save',models[0],{edits:{siliconflow:'mock-vector'}})
  const calls=[]
  let corrupt=false
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://api.siliconflow.cn/v1/embeddings')
    assert.equal(options.headers.Authorization,'Bearer mock-vector')
    assert.equal(options.redirect,'error')
    const {input,model}=JSON.parse(options.body)
    assert.ok(models.includes(model))
    assert.ok(!options.body.includes('private'))
    calls.push({model,input})
    const data=input.map((word,index)=>{
      const vector=new Array(1024).fill(0)
      vector[(word==='绿植'?1:0)+(model===models[1]?2:0)]=1
      return {index,embedding:corrupt?[1]:vector}
    })
    return Response.json({data:data.reverse()})
  })
  const query={query:'汽车'}
  assert.equal((await exec(store,'photoBatch','not-allowed')).error,'model')
  assert.equal(calls.length,0)
  corrupt=true
  assert.equal((await exec(store,'photoBatch')).error,'format')
  corrupt=false
  assert.deepEqual(await exec(store,'photoBatch',models[0],{input:['private-injection']}),{count:2,more:false})
  assert.deepEqual(calls.at(-1).input,['轿车','绿植'])
  const find=async(app,model=models[0])=>(await exec(app,'photoQuery',model,query)).hits
  assert.equal((await find(store))[0].file,car.file)
  assert.equal((await find(store))[1].score,0)
  assert.equal((await find(store,models[1])).length,0)
  assert.equal((await exec(store,'photoBatch',models[1])).count,2)
  assert.equal((await find(store,models[1]))[0].file,car.file)
  const sqlite=fs.readFileSync(store.vectors.path)
  assert.ok(sqlite.includes('SQLite format 3')&&!sqlite.includes('轿车'))
  assert.ok(sqlite.includes('USING vec0'))
  const saved=store.vectors.db.prepare('SELECT embedding FROM photo_m3 WHERE file=?').get(car.file)
  assert.deepEqual(Buffer.from(saved.embedding),Buffer.from(new Float32Array([1,...new Array(1023).fill(0)]).buffer))
  const scoped=await exec(store,'photoQuery',models[0],{...query,scope:[plant.file]})
  assert.deepEqual(scoped.hits.map(h=>h.file),[plant.file])
  store.vectors.close()
  const reopened=await open()
  reopened.load()
  const n=calls.length
  assert.equal((await exec(reopened,'photoBatch')).count,2)
  assert.equal(calls.length,n)
  assert.equal((await find(reopened))[0].file,car.file)
  car.recognition.glm.description='跑车'
  reopened.save(JSON.stringify(input))
  assert.deepEqual((await find(reopened)).map(r=>r.file),[plant.file])
  await exec(reopened,'photoBatch')
  assert.deepEqual(calls.at(-1).input,['跑车'])
  reopened.save(JSON.stringify({...state,bin:input.notes}))
  assert.deepEqual(await find(reopened),[])
  assert.equal(reopened.vectors.db.prepare('SELECT (SELECT count(*) FROM photo_m3)+(SELECT count(*) FROM photo_zh) AS n').get().n,0)
})

test('a stale embedding never replaces an updated photo or crosses credential or model changes',async t=>{
  const {store}=await fixture(t)
  store.load()
  const model='BAAI/bge-m3'
  const image={file:store.importImage(png),recognition:{glm:{description:'第一版'}}}
  const save=()=>store.save(JSON.stringify({...state,notes:[{body:[image]}]}))
  const batch=()=>store.handle({action:'memoCloud',value:'photoBatch',model})
  const key=siliconflow=>store.handle({action:'memoCloud',value:'save',edits:{siliconflow}})
  save()
  await key('mock-key-1')
  let finish
  t.mock.method(globalThis,'fetch',()=>new Promise(resolve=>{
    finish=(responseModel=model)=>resolve(Response.json({model:responseModel,
      data:[{index:0,embedding:new Array(1024).fill(0.25)}]}))
  }))
  let pending=batch()
  image.recognition.glm.description='第二版'
  save()
  finish()
  assert.deepEqual(await pending,{count:0,more:true})
  pending=batch()
  await key('mock-key-2')
  finish()
  assert.equal((await pending).error,'missing')
  pending=batch()
  finish('BAAI/bge-large-zh-v1.5')
  assert.equal((await pending).error,'format')
  pending=batch()
  store.save(JSON.stringify(state))
  finish()
  assert.deepEqual(await pending,{count:0,more:false})
  assert.equal(store.vectors.db.prepare('SELECT (SELECT count(*) FROM photo_m3)+(SELECT count(*) FROM photo_zh) AS n').get().n,0)
})

test('vec0 applies the gallery scope before limiting to 24 nearest images',async t=>{
  const {store}=await fixture(t)
  store.load()
  const model='BAAI/bge-m3'
  const photos=Array.from({length:35},(_,i)=>({file:store.importImage(png),recognition:{glm:{description:'图片'+i}}}))
  store.save(JSON.stringify({...state,notes:[{body:photos}]}))
  const run=(value,params={})=>store.handle({action:'memoCloud',value,model,...params})
  await run('save',{edits:{siliconflow:'fake'}})
  let uploads=0
  t.mock.method(globalThis,'fetch',async(_url,request)=>{
    const {input}=JSON.parse(request.body)
    uploads++
    return Response.json({data:input.map((text,index)=>{
      const embedding=new Array(1024).fill(0)
      embedding[0]=1
      embedding[1]=text==='查询'?0:Number(text.slice(2))*.1
      return {index,embedding}
    })})
  })
  while((await run('photoBatch')).more){}
  const all=await run('photoQuery',{query:'查询'})
  assert.deepEqual(all.hits.map(row=>row.file),photos.slice(0,24).map(p=>p.file))
  const scope=photos.slice(31).map(p=>p.file)
  const filtered=await run('photoQuery',{query:'查询',scope})
  assert.deepEqual(filtered.hits.map(row=>row.file),scope)
  assert.equal(uploads,4)
})

test('long grouped snippets retain original compatibility characters, spacing and position',async t=>{
  const {store}=await fixture(t)
  store.load()
  const text='常规行\r\n'.repeat(46)+'前'.repeat(5800)+'项目①号，项目 ⑩ 号'
  const file=store.importAttachment(Buffer.from(text).toString('base64'),'记录.txt')
  const item={kind:'file',file,name:'记录.txt'}
  store.save(JSON.stringify({...state,notes:[{body:[item]}]}))
  const op=(value,data)=>store.handle({action:'memoCloud',value,...data})
  assert.equal((await op('filePrepare',{file})).state,'ready')
  for(const term of ['项目1号','项目10号']){
    const {hits}=await op('fileQuery',{terms:[term]})
    assert.equal(hits.length,1)
    const snippet=await op('fileSnippet',hits[0])
    assert.equal(snippet.position,'第 47 行')
    assert.ok(snippet.text.endsWith('项目①号，项目 ⑩ 号')&&snippet.text.length<256)
  }
})
test('contentless file search includes older committed files and respects position, ownership and deletion',async t=>{
  const {store,open}=await fixture(t)
  store.load()
  async function office(name,xml){
    const zip=new JSZip()
    zip.file(name,xml)
    return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'})
  }
  function add(name,bytes){
    const file=store.importAttachment(bytes.toString('base64'),name)
    return {kind:'file',file,name}
  }
  const items=[
    add('旧文件.txt',Buffer.from('保障风险\n保，险\n'+'正文'.repeat(5000)+'保险条款XYZ')),
    add('采购.docx',await office('word/document.xml','<w:document><w:p><w:t>保</w:t><w:t>险理赔</w:t></w:p></w:document>')),
    add('报价.xlsx',await office('xl/worksheets/sheet1.xml','<sheet><c r="A1"><v>保</v></c><c r="B1"><v>险</v></c><c r="C1"><v>保险金额</v></c></sheet>')),
    add('介绍.pptx',await office('ppt/slides/slide2.xml','<sld><a:p><a:t>保险范围</a:t></a:p></sld>'))
  ]
  const op=(value,data={},s=store)=>s.handle({action:'memoCloud',value,...data})
  const row={body:items}
  items[1].indexBody=false // Retired flags must not strand older attachments.
  store.save(JSON.stringify({...state,bin:[row]}))
  assert.deepEqual(await op('filePrepare',items[0]),{error:'file'})
  store.save(JSON.stringify({...state,drafts:[row]}))
  assert.deepEqual(await op('filePrepare',items[0]),{error:'file'})
  store.save(JSON.stringify({...state,notes:[row]}))
  for(const item of items)assert.equal((await op('filePrepare',item)).state,'ready')
  const terms=['保险']
  const {hits}=await op('fileQuery',{terms})
  assert.equal(hits.length,4)
  for(const [index,item] of items.entries()){
    const hit=hits.find(h=>h.file===item.file)
    assert.equal(hit.position,['第 3 行','第 1 段','工作表 1 · C1','第 2 张幻灯片'][index])
    const {text}=await op('fileSnippet',hit)
    assert.match(text,/保险/)
    assert.ok(text.length<256)
  }
  assert.deepEqual(await op('fileSnippet',{...hits[0],file:hits[1].file}),{error:'file'})
  assert.equal((await op('fileQuery',{terms:['xyz']})).hits.length,1)
  assert.equal(store.documents.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='terms_content'").get().n,0)
  assert.equal(store.documents.db.prepare('SELECT count(ocr) n FROM parts').get().n,0)
  store.documents.close()
  const next=await open()
  next.load()
  next.save(JSON.stringify({...state,bin:[row]}))
  assert.equal((await op('fileQuery',{terms},next)).hits.length,0)
  next.save(JSON.stringify({...state,notes:[row]}))
  assert.equal((await op('fileQuery',{terms},next)).hits.length,4)
  next.save(JSON.stringify(state))
  assert.equal(next.documents.db.prepare('SELECT count(*) n FROM terms').get().n,0)
  assert.equal(next.documents.db.prepare('SELECT count(*) n FROM parts').get().n,0)
})

function samplePDF(blank=false){
  const stream=s=>'<< /Length '+s.length+' >>\nstream\n'+s+'\nendstream'
  const objects=['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 200 200] >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /Resources << >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 12 Tf 10 100 Td (LocalPolicyNumber) Tj ET'),stream(blank?' ':'10 20 100 120 re f')]
  let pdf='%PDF-1.4\n',index='xref\n0 8\n0000000000 65535 f \n'
  objects.forEach((object,i)=>{
    index+=String(pdf.length).padStart(10,'0')+' 00000 n \n'
    pdf+=(i+1)+' 0 obj\n'+object+'\nendobj\n'
  })
  return Buffer.from(pdf+index+'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n')
}
test('mixed PDF submits only a rendered scan and resumes the job without resubmitting on reopen',async t=>{
  const {store,open}=await fixture(t)
  store.load()
  const parser=require('../memo-file-parser.cjs')
  assert.equal(await parser.scan(samplePDF(true),2,store.desktop),null)
  const name='混合.pdf',file=store.importAttachment(samplePDF().toString('base64'),name)
  store.save(JSON.stringify({...state,notes:[{body:[{kind:'file',file,name,indexBody:true}]}]}))
  const op=(value,data={},s=store)=>s.handle({action:'memoCloud',value,file,...data})
  assert.equal((await op('filePrepare')).state,'ocr')
  assert.equal((await op('fileQuery',{terms:['localpolicy']})).hits[0].position,'第 1 页')
  store.desktop.nativeImage.createFromBitmap=()=>({isEmpty:()=>false,toJPEG:()=>Buffer.from('only-scan')})
  assert.equal((await op('fileOCR')).error,'missing')
  store.write('recognition-keys',Buffer.from(JSON.stringify({paddle:'mock-secret'})))
  let uploads=0
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(new URL(url).hostname==='result.bcebos.com')
      return Response.json({result:{layoutParsingResults:[{markdown:{text:'扫描保险凭据'}}]}})
    if(options.method==='POST'){
      uploads++
      assert.equal(await options.body.get('file').text(),'only-scan')
      return Response.json({data:{jobId:'task-1'}})
    }
    return Response.json({data:{state:'done',resultUrl:{jsonUrl:'https://result.bcebos.com/sample'}}})
  })
  assert.equal((await op('fileOCR')).poll,true)
  store.documents.close()
  const next=await open()
  next.load()
  assert.equal((await op('fileOCR',{},next)).state,'ready')
  assert.equal(uploads,1)
  const hit=(await op('fileQuery',{terms:['保险']},next)).hits[0]
  assert.equal(hit.position,'第 2 页')
  assert.equal((await op('fileSnippet',hit,next)).text,'扫描保险凭据')
  assert.equal(next.documents.db.prepare('SELECT count(ocr) n FROM parts').get().n,1)
})

test('file index v2 compacts v1 positions, groups text, and keeps empty, pending and completed OCR across reopens',async t=>{
  const {store,open}=await fixture(t)
  store.load()
  let calls=0
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('unexpected request')})
  const lines=Array.from({length:99},(_,i)=>'记录 '+(i+1))
  lines[0]='🌳🌲';lines[7]='';lines[14]='山川保';lines[15]='险情';lines[31]='天气';lines[32]='晴朗'
  lines[45]='前保险杠';lines[63]='短 语搜索';lines[95]='ＷＮ８０６２'
  const make=(name,buf)=>({kind:'file',file:store.importAttachment(buf.toString('base64'),name),name,indexBody:true})
  const log=make('条目.md',Buffer.from('\ufeff'+lines.join('\r\n'),'utf16le'))
  const scan=make('档案.pdf',samplePDF())
  store.save(JSON.stringify({...state,notes:[{body:[log,scan]}]}))
  const {DatabaseSync}=require('node:sqlite')
  const legacy=new DatabaseSync(store.documents.path)
  legacy.exec(`CREATE TABLE documents(file TEXT PRIMARY KEY,name TEXT NOT NULL,state TEXT NOT NULL);
    CREATE TABLE parts(id INTEGER PRIMARY KEY AUTOINCREMENT,file TEXT NOT NULL,position TEXT NOT NULL,page INTEGER NOT NULL,ocr TEXT,job TEXT,started INTEGER);
    CREATE INDEX by_file ON parts(file,page);
    CREATE VIRTUAL TABLE terms USING fts5(tokens,tokenize='ascii',content='',contentless_delete=1)`)
  legacy.prepare("INSERT INTO documents VALUES(?,?,'ready'),(?,?,'ocr')").run(log.file,log.name,scan.file,scan.name)
  const add=legacy.prepare('INSERT INTO parts(file,position,page,ocr,job,started) VALUES(?,?,?,?,?,?)')
  const fts=legacy.prepare('INSERT INTO terms(rowid,tokens) VALUES(?,?)')
  add.run(scan.file,'第 1 页',1,'扫描回执',null,null)
  fts.run(1,'扫 描 回 执')
  add.run(scan.file,'第 2 页',2,'',null,null)
  const started=Date.now()
  add.run(scan.file,'第 3 页',3,null,'pending',started)
  for(const [i,text] of lines.entries()){
    if(!text)continue
    const id=add.run(log.file,'第 '+(i+1)+' 行',0,null,null,null).lastInsertRowid
    fts.run(id,Array.from(text).join(' '))
  }
  legacy.close()
  for(const current of [store,await open()]){
    current.load()
    const op=(value,d={})=>current.handle({action:'memoCloud',value,...d})
    const list=await op('fileList')
    assert.equal(list[scan.file],'ocr')
    assert.equal(list[log.file],'ready')
    const db=current.documents.db
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,2)
    assert.equal(db.prepare("SELECT count(*) n FROM parts WHERE typeof(file)='integer' AND typeof(position)='integer'").get().n,7)
    assert.deepEqual(db.prepare('SELECT ocr,job,started FROM parts WHERE page>0 ORDER BY page').all().map(r=>[r.ocr,r.job,r.started]),
      [['扫描回执',null,null],['',null,null],[null,'pending',started]])
    for(const [query,num] of [['保险',46],['晴朗',33],['短语',64],['wn8062',96],['险情',16]]){
      const {hits}=await op('fileQuery',{terms:[query]})
      assert.equal(hits.length,1)
      const excerpt=await op('fileSnippet',hits[0])
      assert.equal(excerpt.position,'第 '+num+' 行')
      assert.equal(excerpt.text,lines[num-1])
    }
    const missing=await op('fileQuery',{terms:['山川保险','天气晴朗']})
    assert.equal(missing.hits.length,0)
    const hit=(await op('fileQuery',{terms:['扫描回执']})).hits[0]
    assert.equal((await op('fileSnippet',hit)).text,'扫描回执')
    assert.equal(calls,0)
    if(current!==store){
      current.save(JSON.stringify({...state,notes:[{body:[scan]}]}))
      assert.equal(db.prepare('SELECT count(*) n FROM terms').get().n,1)
    }
    current.documents.close()
  }
})

test('a failed migration rolls back without dropping legacy OCR, states or indexes',async t=>{
  const {store}=await fixture(t)
  store.load()
  const {DatabaseSync}=require('node:sqlite')
  const db=new DatabaseSync(store.documents.path)
  try{
    db.exec(`CREATE TABLE documents(file TEXT PRIMARY KEY,name TEXT,state TEXT);
      CREATE TABLE parts(id INTEGER PRIMARY KEY,file TEXT,position TEXT,page INTEGER,ocr TEXT,job TEXT,started INTEGER);
      CREATE INDEX by_file ON parts(file,page);
      CREATE VIRTUAL TABLE terms USING fts5(tokens,content='',contentless_delete=1);
      INSERT INTO parts VALUES(1,'orphan','第 1 页',1,'保留原文',NULL,NULL)`)
    assert.throws(()=>store.documents.open())
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,0)
    assert.equal(db.prepare('SELECT ocr FROM parts').get().ocr,'保留原文')
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='by_file'").get().n,1)
  }finally{db.close()}
})
