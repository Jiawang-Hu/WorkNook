'use strict'
// Run with Electron against the built resources, not the source node_modules.
// The profile, documents, vault key and embeddings are all disposable fixtures.
const desktop=require('electron')
const {app}=desktop
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const assert=require('node:assert/strict')
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'WorkNook-memo-package-'))
app.setPath('userData',temp)
app.setPath('sessionData',temp)
app.on("window-all-closed",()=>{}) // PDF rendering closes its hidden window before the index checks.
const target=process.argv.find(arg=>arg.startsWith('--packaged='))?.slice('--packaged='.length)
const resources=path.resolve(target||path.join(__dirname,'../../.build/WorkNook-win-x64'),'resources')
const archive=path.join(resources,'app.asar')
async function test(){
  await app.whenReady()
  for(const name of ['vec0.dll','memo-sqlite-vec-LICENSE'])assert.ok(fs.statSync(path.join(resources,name)).size>0)
  for(const file of ['memo-cloud.js','memo-vectors.js','memo-documents.js']){
    assert.ok(fs.statSync(path.join(archive,'assets',file)).size>0)
  }
  const {Vault}=require(path.join(archive,'vault.cjs'))
  const {Memos}=require(path.join(archive,'memo.cjs'))
  const {word,pdf}=require(path.join(archive,'memo-document.cjs'))
  const vault=new Vault(path.join(temp,'Library'),{
    isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async s=>Buffer.from(s)
  })
  await vault.open()
  const store=new Memos(vault,desktop)
  try {
    store.load()
    const notes=[{title:'WorkNook',date:'2026-01-01',time:'10:00',category:'工作',tags:[],
      body:[{runs:[{text:'WorkNookSample',flags:[]}]}]}]
    const files=[]
    for(const [name,render] of [['测试.docx',word],['测试.pdf',pdf]]){
      const bytes=await render(notes,store)
      const file=store.importAttachment(bytes.toString('base64'),name)
      files.push({file,name,kind:'file',indexBody:true})
    }
    const png=desktop.nativeImage.createFromBitmap(Buffer.alloc(16,255),{width:2,height:2}).toPNG()
    const image=store.importImage(png.toString('base64'))
    const body=[...files,{file:image,recognition:{glm:{description:'风景'}}}]
    store.save(JSON.stringify({version:1,seq:1,books:['未分类'],notes:[{body}],drafts:[],bin:[]}))
    for(const {file} of files){
      const result=await store.handle({action:'memoCloud',value:'filePrepare',file})
      assert.equal(result.state,'ready')
    }
    const {hits}=await store.handle({action:'memoCloud',value:'fileQuery',terms:['WorkNookSample']})
    assert.deepEqual(hits.map(h=>h.file).sort(),files.map(x=>x.file).sort())
    const embed=async input=>input.map(()=>Buffer.from(new Float32Array(1024).fill(0.125).buffer))
    const model='BAAI/bge-m3'
    await store.vectors.perform({value:'photoBatch',model},embed)
    const result=await store.vectors.perform({value:'photoQuery',model,query:'山水'},embed)
    assert.equal(result.hits[0].file,image)
    console.log('PASS packaged memo resources, Office, PDFium, FTS5 and vec0')
  } finally {
    store.documents.close()
    store.vectors.close()
    fs.rmSync(vault.root,{recursive:true,force:true})
  }
}
const timer=setTimeout(()=>app.exit(2),30000)
test().then(()=>{clearTimeout(timer);app.exit(0)},error=>{console.error(error);app.exit(1)})
