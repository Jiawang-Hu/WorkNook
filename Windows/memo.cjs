'use strict'
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const crypto=require('node:crypto')
const {uuid}=require('./vault.cjs')
const {safeName}=require('./materials.cjs')
const {imageSize}=require('image-size')
const {MemoExport}=require('./memo-export.cjs')
const {recognize}=require('./memo-ocr.cjs')
const {memoCloud}=require('./memo-cloud.cjs')
const {isText}=require('./memo-file-parser.cjs')
const {FileIndex}=require('./memo-file-db.cjs')
const {PhotoVectors,photoText}=require('./memo-vectors.cjs')

function imageID(id) {
  if (typeof id!=='string'||!uuid.test(id)) throw Error('图片编号无效')
  return id.toUpperCase()
}
function attachmentName(original) {
  // Truncate the stem separately so a long name still opens with its file type.
  const ext=path.win32.extname(original)
  return /^\.[a-z\d]{1,19}$/i.test(ext)?safeName(original.slice(0,-ext.length))+ext:safeName(original)
}
function references(json) {
  const data=JSON.parse(json)
  if (data?.version!==1 || !Array.isArray(data.books) || !data.books.length || !Number.isSafeInteger(data.seq))
    throw Error('无法读取此版本的备忘录，原文件已保留。')
  const files=new Map(),enabled=new Map(),searchable=new Set(),photos=new Map()
  let cleaned=false
  for (const rows of [data.notes,data.bin,data.drafts]) {
    if (!Array.isArray(rows)) throw Error('备忘录格式有误')
    for (const row of rows) {
      if (!Array.isArray(row.body)) throw Error('备忘录正文有误')
      for (const item of row.body) {
        if (typeof item==='string') continue
        const id=imageID(item?.file)
        if (Object.hasOwn(item,'searchTags')) {delete item.searchTags;cleaned=true}
        if (item.kind==='file') {
          if (typeof item.name!=='string') throw Error('附件名称无效')
          if (rows===data.notes&&(isText(item.name)||/^\.(pdf|docx|pptx|xlsx)$/i.test(path.extname(item.name))))
            enabled.set(id,item.name)
          if (!files.has('file-'+id)) files.set('file-'+id,item.name)
          for(const field of ['recognition','ocr','pending','localUnavailable','indexBody']){
            if(Object.hasOwn(item,field)){delete item[field];cleaned=true}
          }
        } else {
          files.set(id,'')
          if (rows===data.notes) {
            searchable.add(id)
            const text=photoText(item)
            if (text) photos.set(id,text)
          }
        }
      }
    }
  }
  return {files,enabled,searchable,photos,json:cleaned?JSON.stringify(data):json}
}

// The Windows vault key protects recognition credentials and authenticates
// legacy files during migration. The content-v2 files and indexes are plaintext.
class Memos {
  constructor(vault,desktop,win) {
    this.vault=vault
    this.root=path.join(vault.root,'Library.nook.memos')
    this.content=path.join(this.root,'content-v2')
    this.desktop=desktop
    this.win=win
    this.documents=new FileIndex(this)
    this.exporter=new MemoExport(this,desktop,win)
    this.ocr=Promise.resolve()
    this.importedAttachments=new Map()
    this.openedAttachments=new Set()
    this.vectors=new PhotoVectors(this)
  }
  migrate(){
    fs.mkdirSync(this.root,{recursive:true,mode:0o700})
    const legacy=name=>name==='records'||name==='destination'||uuid.test(name.replace(/^file-/,''))
    const marker=path.join(this.content,'.retire-v1')
    if(!fs.existsSync(this.content)){
      // Publish a complete directory atomically. Never interpret a failed
      // v1 decryption as a plaintext attachment or as an empty library.
      const staging=fs.mkdtempSync(path.join(this.root,'.convert-'))
      try{
        for(const name of fs.readdirSync(this.root).filter(legacy)){
          const source=path.join(this.root,name)
          if(!fs.lstatSync(source).isFile())throw Error('备忘录文件异常，原件已保留。')
          const plain=this.unseal(name,fs.readFileSync(source))
          const value=name==='records'?references(plain.toString('utf8')).json:plain
          fs.writeFileSync(path.join(staging,name),value,{flush:true,mode:0o600})
        }
        fs.writeFileSync(path.join(staging,'.retire-v1'),'')
        fs.renameSync(staging,this.content)
      }finally{fs.rmSync(staging,{recursive:true,force:true})}
    }
    if(!fs.lstatSync(this.content).isDirectory())throw Error('备忘录目录无效。')
    if(fs.existsSync(marker)){
      for(const name of fs.readdirSync(this.root)){
        const copied=legacy(name)&&fs.existsSync(path.join(this.content,name))
        const cache=name.startsWith('text-v1-file-')&&uuid.test(name.slice(13))
        const source=path.join(this.root,name)
        if((copied||cache)&&fs.lstatSync(source).isFile())fs.unlinkSync(source)
      }
      fs.unlinkSync(marker)
    }
  }
  read(name) {
    const secret=name==='recognition-keys'
    const file=path.join(secret?this.root:this.content,name)
    try{
      if(!fs.lstatSync(file).isFile())throw Error('备忘录文件无效。')
      const bytes=fs.readFileSync(file)
      return secret?this.unseal(name,bytes):bytes
    }catch(err){if(err.code==='ENOENT')return null;throw err}
  }
  unseal(name,bytes) {
    try {
      const cipher=crypto.createDecipheriv('aes-256-gcm',this.vault.key,bytes.subarray(0,12))
      cipher.setAAD(Buffer.from('WorkNook-memos-v1/'+name))
      cipher.setAuthTag(bytes.subarray(-16))
      return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()])
    } catch { throw Error('无法解密备忘录，原文件已保留。') }
  }
  seal(name,bytes) {
    const nonce=crypto.randomBytes(12)
    const cipher=crypto.createCipheriv('aes-256-gcm',this.vault.key,nonce)
    cipher.setAAD(Buffer.from('WorkNook-memos-v1/'+name))
    return Buffer.concat([nonce,cipher.update(bytes),cipher.final(),cipher.getAuthTag()])
  }
  write(name,bytes) {
    const secret=name==='recognition-keys'
    const directory=secret?this.root:this.content
    fs.mkdirSync(directory,{recursive:true,mode:0o700})
    const tmp=path.join(directory,crypto.randomUUID()+'.tmp')
    try {
      fs.writeFileSync(tmp,secret?this.seal(name,bytes):bytes,{flag:'wx',flush:true,mode:0o600})
      fs.renameSync(tmp,path.join(directory,name))
    } finally { fs.rmSync(tmp,{force:true}) }
  }
  load() {
    this.live=null
    // Vault.open() defers writing a new key until the first account change.
    // A memo-only user must also be able to reopen the library.
    if (!fs.existsSync(this.vault.file)) {
      if (fs.existsSync(this.root)) throw Error('备忘录密钥文件缺失，请恢复原资料库。')
      this.vault.save()
    }
    this.migrate()
    const records=this.read('records')
    const {files:live,enabled,searchable,photos,json}=records?references(records.toString('utf8')):
      {files:new Map(),enabled:new Map(),searchable:new Set(),photos:new Map(),json:''}
    if(records&&json!==records.toString('utf8'))this.write('records',Buffer.from(json))
    this.live=live
    this.documents.update(enabled)
    this.searchable=searchable
    this.vectors.update(photos)
    return json
  }
  save(json,discarded=[]) {
    const {files:next,enabled,searchable,photos,json:clean}=references(json)
    this.write('records',Buffer.from(clean))
    this.vectors.update(photos)
    const removed=new Set(this.live.keys())
    if (Array.isArray(discarded)) for (const name of discarded) {
      const match=typeof name==='string'&&name.match(/^(file-)?([0-9a-f-]{36})$/i)
      if (match&&uuid.test(match[2])) removed.add((match[1]?'file-':'')+imageID(match[2]))
    }
    for (const id of removed) if (!next.has(id)) {
      try { fs.unlinkSync(path.join(this.content,id)) } catch {}
    }
    for (const id of this.importedAttachments.keys()) {
      if (next.has(id)||removed.has(id)) this.importedAttachments.delete(id)
    }
    this.live=next
    this.documents.update(enabled)
    this.searchable=searchable
    return true
  }
  image(id) {
    const bytes=this.read(imageID(id))
    if (!bytes) throw Error('图片文件缺失。')
    return bytes
  }
  imageResponse(request) {
    const prefix='nook-memo://image/'
    try {
      if (!this.live || request.method!=='GET' || !request.url.startsWith(prefix)) throw Error()
      const bytes=this.image(request.url.slice(prefix.length))
      return new Response(bytes,{headers:{'Content-Type':bytes[0]===137?'image/png':'image/jpeg','Cache-Control':'no-store'}})
    } catch { return new Response(null,{status:404}) }
  }
  importImage(value) {
    const limit=40*1024*1024
    let bytes
    try {
      if (typeof value!=='string'||value.length>4*Math.ceil(limit/3)) throw Error()
      bytes=Buffer.from(value,'base64')
      const {type,width,height}=imageSize(bytes)
      if (bytes.length>limit || !['jpg','png'].includes(type) || !width || !height || width*height>100000000 ||
          this.desktop.nativeImage.createFromBuffer(bytes).isEmpty()) throw Error()
    } catch { throw Error('无法读取该图片，请换用较小的 PNG 或 JPEG 图片。') }
    const id=crypto.randomUUID().toUpperCase()
    this.write(id,bytes)
    return id
  }
  importAttachment(value,name) {
    const limit=40*1024*1024
    if (typeof value!=='string'||value.length>4*Math.ceil(limit/3)||
        (value.length%4!==0)) throw Error('无法读取附件，单个文件不能超过 40 MB。')
    const bytes=Buffer.from(value,'base64')
    if (bytes.length>limit||bytes.toString('base64')!==value) throw Error('无法读取附件，单个文件不能超过 40 MB。')
    const id=crypto.randomUUID().toUpperCase()
    this.write('file-'+id,bytes)
    this.importedAttachments.set('file-'+id,typeof name==='string'?name:'附件')
    return id
  }
  stageAttachment(id) {
    const key='file-'+imageID(id)
    const original=this.live.get(key)??this.importedAttachments.get(key)
    if (original===undefined) throw Error('附件已移除。')
    const bytes=this.read(key)
    if (!bytes) throw Error('附件文件缺失。')
    const name=attachmentName(original)
    const folder=fs.mkdtempSync(path.join(os.tmpdir(),'WorkNook-attachment-'))
    const file=path.join(folder,name)
    try {
      fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600})
      this.openedAttachments.add(folder)
      return file
    } catch (error) {
      try { fs.rmSync(folder,{recursive:true,force:true}) } catch {}
      throw error
    }
  }
  async openAttachment(id) {
    const file=this.stageAttachment(id)
    try {
      if (await this.desktop.shell.openPath(file)) throw Error('无法打开附件，请检查系统是否已安装支持该文件类型的应用。')
      return true
    } catch (error) {
      this.discardAttachmentCopy(file)
      throw error
    }
  }
  discardAttachmentCopy(file) {
    const folder=path.dirname(file)
    if (!this.openedAttachments.has(folder)) return
    try {
      fs.rmSync(folder,{recursive:true,force:true})
      this.openedAttachments.delete(folder)
    } catch {}
  }
  cleanOpenedAttachments() {
    for (const folder of this.openedAttachments) {
      try { fs.rmSync(folder,{recursive:true,force:true}) } catch {}
    }
    this.openedAttachments.clear()
  }
  async saveAttachment(id) {
    const key='file-'+imageID(id)
    const original=this.live.get(key)??this.importedAttachments.get(key)
    if (original===undefined) throw Error('附件已移除。')
    const result=await this.desktop.dialog.showSaveDialog(this.win,{
      title:'另存备忘录附件',defaultPath:attachmentName(original),properties:['showOverwriteConfirmation']
    })
    if (result.canceled||!result.filePath) return false
    if (!this.live.has(key)&&!this.importedAttachments.has(key)) throw Error('附件已移除。')
    const bytes=this.read(key)
    if (!bytes) throw Error('附件文件缺失。')
    const tmp=path.join(path.dirname(result.filePath),crypto.randomUUID()+'.tmp')
    try {
      await fs.promises.writeFile(tmp,bytes,{flag:'wx',flush:true})
      await fs.promises.rename(tmp,result.filePath)
    } finally { await fs.promises.rm(tmp,{force:true}) }
    return true
  }
  async handle(d) {
    if (d.action==='memoCloud'&&d.value==='resume') return {resume:[this.content,this.root].some(dir=>fs.existsSync(path.join(dir,'records')))}
    if (d.action==='memoLoad') return this.load()
    if (!this.live) throw Error('请先打开备忘录')
    switch (d.action) {
      case 'memoCloud':
        if(['fileList','filePrepare','fileQuery','fileSnippet','fileOCR'].includes(d.value))return this.documents.handle(d)
        return memoCloud(this,d)
      case 'memoSave': return this.save(d.value,d.discarded)
      case 'memoImage': return this.importImage(d.value)
      case 'memoFile': return this.importAttachment(d.value,d.name)
      case 'memoSaveAttachment': return this.saveAttachment(d.value)
      case 'memoOpenAttachment': return this.openAttachment(d.value)
      case 'memoCopy': {
        const image=this.desktop.nativeImage.createFromBuffer(this.image(d.value))
        if (image.isEmpty()) throw Error('图片复制失败，请重试。')
        this.desktop.clipboard.writeImage(image)
        return true
      }
      case 'memoRecognize': {
        const task=this.ocr.then(()=>recognize(this.image(d.value),this.desktop.nativeImage))
        this.ocr=task.catch(()=>{})
        return task
      }
      case 'memoExport': return this.exporter.perform(d)
      default: throw Error('无效的备忘录请求')
    }
  }
}
module.exports={Memos}
