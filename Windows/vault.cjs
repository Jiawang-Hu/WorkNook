'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const projectKey = row => row.materialFolder || row.id
const header = Buffer.from('WNWIN01\n')

function validate(db) {
  const ids = new Set(), folders = new Set()
  if (!Array.isArray(db.items) || !Array.isArray(db.todos ?? [])) throw Error('资料库格式无效')
  for (const row of [...db.items, ...(db.todos || [])]) {
    if (!uuid.test(row.id) || ids.has(row.id.toLowerCase())) throw Error('条目标识无效')
    ids.add(row.id.toLowerCase())
    if (row.type === 'project') {
      const key = projectKey(row)
      if (!uuid.test(key) || folders.has(key.toLowerCase())) throw Error('项目目录重复或无效')
      folders.add(key.toLowerCase())
    }
  }
}

// One atomic file includes the DPAPI-wrapped random key, nonce, tag and ciphertext.
// Never initialize an empty library after a read or authentication failure.
class Vault {
  constructor(root, storage) {
    this.file = path.join(root, 'Library.nook')
    this.storage = storage
    this.root = root
  }
  async open() {
    if (this.state) return this.state
    if (!this.opening) this.opening=this.read().finally(()=>{this.opening=null})
    return this.opening
  }
  async read() {
    if (!await this.storage.isAsyncEncryptionAvailable()) throw Error('Windows 无法保护加密密钥，请检查当前用户会话。')
    fs.mkdirSync(this.root, {recursive:true})
    let raw
    try { raw = fs.readFileSync(this.file) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      this.key = crypto.randomBytes(32)
      this.wrapped = await this.storage.encryptStringAsync(this.key.toString('base64'))
      this.state = {db:{items:[]}, recent:{mail:[], open:{}}, locations:{}, order:{}, timing:{}}
      return this.state
    }
    try {
      if (!raw.subarray(0,8).equals(header)) throw Error()
      const end = 12 + raw.readUInt32LE(8)
      if (end > raw.length - 28) throw Error()
      this.wrapped = raw.subarray(12,end)
      const {result}=await this.storage.decryptStringAsync(this.wrapped)
      this.key = Buffer.from(result,'base64')
      const cipher = crypto.createDecipheriv('aes-256-gcm',this.key,raw.subarray(end,end+12))
      cipher.setAAD(raw.subarray(0,end))
      cipher.setAuthTag(raw.subarray(end+12,end+28))
      const state = JSON.parse(Buffer.concat([cipher.update(raw.subarray(end+28)),cipher.final()]))
      validate(state.db)
      state.recent={mail:[],open:{},...(state.recent||{})}
      state.locations??={}
      state.order??={}
      state.timing??={}
      this.state = state
      return state
    } catch {
      throw Error('无法解密本机资料库。请使用原 Windows 用户或恢复备份，原文件已保留。')
    }
  }
  save(db = this.state.db) {
    validate(db)
    const nonce = crypto.randomBytes(12), length = Buffer.alloc(4)
    length.writeUInt32LE(this.wrapped.length)
    const aad = Buffer.concat([header,length,this.wrapped])
    const cipher = crypto.createCipheriv('aes-256-gcm',this.key,nonce)
    cipher.setAAD(aad)
    const encrypted = Buffer.concat([cipher.update(JSON.stringify({...this.state,db}),'utf8'),cipher.final()])
    const tmp = this.file + '.' + crypto.randomUUID() + '.tmp'
    try {
      fs.writeFileSync(tmp,Buffer.concat([aad,nonce,cipher.getAuthTag(),encrypted]),{flag:'wx',flush:true})
      fs.renameSync(tmp,this.file)
      this.state.db = db
      clearTimeout(this.timer)
    } finally { fs.rmSync(tmp,{force:true}) }
  }
  changed() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      try { this.save() } catch { this.onError?.('无法保存浏览记录，请检查磁盘空间。') }
    },450)
  }
  flush() {
    clearTimeout(this.timer)
    if (this.state && (fs.existsSync(this.file) || this.state.db.items.length)) this.save()
  }
}
module.exports = {Vault,validate,uuid,projectKey}
