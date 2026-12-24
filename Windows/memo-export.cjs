'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const {pdf,word}=require('./memo-document.cjs')

function folder(dir) {
  try {
    const real=fs.realpathSync.native(dir)
    const stat=fs.statSync(real,{bigint:true})
    fs.accessSync(real,fs.constants.W_OK)
    if (stat.isDirectory()) return {path:real,device:String(stat.dev),node:String(stat.ino)}
  } catch {}
}
function valid(saved) {
  if (!saved) return false
  const now=folder(saved.path)
  return now && now.path===saved.path && now.device===saved.device && now.node===saved.node
}
function stem(raw) {
  let name=Array.from(String(raw).replace(/[\\/:*?"<>|\x00-\x1f]/g,'-')).slice(0,90).join('').replace(/^[.\s]+|[.\s]+$/g,'')
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(name)) name='_'+name
  return name||'备忘录'
}
class MemoExport {
  constructor(store,desktop,win) {
    this.store=store
    this.desktop=desktop
    this.win=win
  }
  select(location) {
    this.selected=location
    this.token=randomUUID()
    this.outputs=[]
    return {path:location.path,token:this.token}
  }
  async perform(d) {
    if (this.busy) throw Error('正在导出，请稍候。')
    this.busy=true
    try {
      if (d.value==='restore') {
        const bytes=this.store.read('destination')
        if (!bytes) return {}
        const old=JSON.parse(bytes)
        return valid(old)?this.select(old):{unavailable:true}
      }
      if (d.value==='choose') {
        const result=await this.desktop.dialog.showOpenDialog(this.win,{title:'选择备忘录导出位置',
          defaultPath:this.selected?.path,properties:['openDirectory']})
        if (result.canceled) return {cancelled:true}
        const choice=folder(result.filePaths[0])
        if (!choice) throw Error('此文件夹不可写，请更换保存位置。')
        return this.select(choice)
      }
      if (!this.token||this.token!==d.token||!valid(this.selected)) return {expired:true}
      if (d.value==='reveal') {
        if (!this.outputs.length||this.receipt!==d.receipt||!this.outputs.every(file=>fs.lstatSync(file).isFile()))
          throw Error('文件位置已变化，请在文件资源管理器中检查。')
        if (this.outputs.length===1) this.desktop.shell.showItemInFolder(this.outputs[0])
        else if (await this.desktop.shell.openPath(this.selected.path)) throw Error('无法打开文件夹。')
        return {ok:true}
      }
      if (d.value!=='save'||!['docx','pdf'].includes(d.format)||!Array.isArray(d.notes)||!d.notes.length)
        throw Error('无效的导出请求')
      return await this.save(d)
    } finally { this.busy=false }
  }
  async save({format,split,name,notes}) {
    const batches=split?notes.map(note=>[note]):[notes]
    const render=format==='pdf'?pdf:word
    const outputs=[],prepared=[]
    for (const rows of batches) {
      const first=rows[0]
      const base=stem(split?first.date+' '+(first.title||first.time):name)
      prepared.push({base,bytes:await render(rows,this.store)})
    }
    try {
      for (const {base,bytes} of prepared) {
        for (let i=1;;i++) {
          if (!valid(this.selected)) throw Error('文件夹已变化，请重新选择。')
          const file=path.join(this.selected.path,base+(i===1?'':' ('+i+')')+'.'+format)
          let handle
          try { handle=await fs.promises.open(file,'wx') }
          catch (err) { if (err.code==='EEXIST') continue; throw err }
          try {
            try { await handle.writeFile(bytes);await handle.sync() }
            finally { await handle.close() }
          } catch (err) { await fs.promises.unlink(file);throw err }
          outputs.push(file)
          break
        }
      }
    } catch (err) {
      if (outputs.length) throw Error('已导出 '+outputs.length+' 个文件，其余未完成。请检查保存位置。')
      throw err
    }
    this.outputs=outputs
    this.receipt=randomUUID()
    const result={receipt:this.receipt,files:outputs.map(file=>path.basename(file))}
    try { this.store.write('destination',Buffer.from(JSON.stringify(this.selected))) }
    catch { result.warning='文档已导出，但未能记住保存位置。' }
    return result
  }
}
module.exports={MemoExport}
