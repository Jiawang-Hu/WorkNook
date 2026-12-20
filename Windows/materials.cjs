'use strict'
const path = require('node:path')
const fs = require('node:fs')
const io = fs.promises
const {randomUUID} = require('node:crypto')
const {execFile} = require('node:child_process')
const {projectKey,validate} = require('./vault.cjs')

function owners(db) {
  const result = new Map()
  for (const item of db.items) if (item.type==='project') result.set(item.id, item)
  for (const task of db.todos || []) result.set('todo:'+task.id, task)
  return result
}
function branch(db,id) {
  const all = owners(db), root = all.get(id)
  if (!root || root.type!=='project') throw Error('项目已不存在')
  const keys = new Set([projectKey(root)])
  const ids = new Set([id])
  for (const key of keys) {
    for (const [owner,item] of all) {
      if (item.type==='project' && item.parentKey===key) {
        ids.add(owner)
        keys.add(projectKey(item))
      } else if (item.projectKey===key) ids.add(owner)
    }
  }
  return ids
}
function safeName(name) {
  const base = name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim().slice(0,64).replace(/[. ]+$/,'') || '项目'
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base) ? '_'+base : base
}
function contains(parent, child) {
  const rel=path.relative(parent,child)
  return !rel || (!path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep))
}
function checkedDir(folder) {
  if (!fs.existsSync(folder)) fs.mkdirSync(folder)
  const st=fs.lstatSync(folder)
  if (st.isSymbolicLink() || !st.isDirectory()) throw Error('资料目录不可用')
  return folder
}
// File-drop lists need CF_HDROP. Paths travel via JSON on stdin, never as commands.
function fileClipboard(files) {
  const program = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$ErrorActionPreference="Stop"',
    '[Console]::InputEncoding=[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)',
    files ? '$list=New-Object Collections.Specialized.StringCollection; $list.AddRange([string[]]([Console]::In.ReadToEnd() | ConvertFrom-Json)); [Windows.Forms.Clipboard]::SetFileDropList($list)'
          : 'ConvertTo-Json -Compress -InputObject @([Windows.Forms.Clipboard]::GetFileDropList())'
  ].join('; ')
  return new Promise((resolve,reject)=>{
    const child=execFile(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-STA','-Command',program],{windowsHide:true,timeout:12000},(err,out)=>{
        try {
          if (err) throw err
          resolve(files ? true : JSON.parse(out))
        } catch { reject(Error('无法访问文件剪贴板')) }
      })
    child.stdin.on('error',()=>{})
    child.stdin.end(files ? JSON.stringify(files) : '')
  })
}
class Materials {
  constructor(vault, desktop, win, send) {
    Object.assign(this,{vault,desktop,win,send,target:{},pending:new Map(),drops:[],writing:false})
  }
  get state() { return this.vault.state }
  folder(owner, db=this.state.db, create=false) {
    const item=owners(db).get(owner)
    if (!item) throw Error('资料所属条目已不存在')
    const todo=owner.startsWith('todo:')
    const base=checkedDir(path.join(this.vault.root,todo?'TodoMaterials':'Projects'))
    const root=path.join(base,todo ? item.id : projectKey(item))
    if (!create && !fs.existsSync(root)) return root
    checkedDir(root)
    if (todo) return root
    // The UUID directory survives URL and title changes, including duplicate titles.
    const names=fs.readdirSync(root)
    if (names.length>1) throw Error('项目目录存在额外文件，请检查 '+root)
    const dir=path.join(root,safeName(item.name))
    if (names.length) {
      const old=checkedDir(path.join(root,names[0]))
      if (old!==dir && create) fs.renameSync(old,dir)
      else return old
    }
    return checkedDir(dir)
  }
  async save(data) {
    const db=JSON.parse(data.value)
    validate(db)
    const old=this.state.db
    const removed=[...(data.removeProjects||[]),...(data.removeTodos||[]).map(id=>'todo:'+id)]
    if (removed.length && this.writing) throw Error('正在添加资料，请稍后再试')
    const retained=new Set([...owners(db).values()].map(projectKey))
    const trash=removed.map(id=>{
      const item=owners(old).get(id)
      if (!item || retained.has(projectKey(item))) throw Error('请重新确认移除的条目')
      return this.folder(id,old)
    })
    for (const row of db.items) if (row.type==='project') this.folder(row.id,db,true)
    this.vault.save(db)
    for (const dir of trash) {
      if (!fs.existsSync(dir)) continue
      try { await this.desktop.shell.trashItem(dir) }
      catch { this.send('materialError',{message:'无法移到回收站，资料保留在 '+dir}) }
    }
    return true
  }
  setTarget(data) {
    if (data.batch!==this.target.batch || data.value!==this.target.value) {
      this.pending.clear()
      this.drops=[]
    }
    this.target=data
  }
  async entries(owner,icons=false) {
    const dir=this.folder(owner)
    if (!fs.existsSync(dir)) return []
    const entries=await io.readdir(dir,{withFileTypes:true})
    const order=this.state.order[owner.startsWith('todo:')?dir:path.dirname(dir)] || []
    const rows=[]
    for (const entry of entries) {
      if (entry.isSymbolicLink() || /^(desktop\.ini|thumbs\.db)$/i.test(entry.name)) continue
      const name=entry.name, file=path.join(dir,name)
      const stat=await io.lstat(file)
      const row={id:name,name,path:file,modified:stat.mtimeMs/1000,
        kind:stat.isDirectory()?'文件夹':path.extname(name).slice(1).toUpperCase()||'文件'}
      if (icons) {
        const icon=await this.desktop.app.getFileIcon(file,{size:'small'}).catch(()=>null)
        if (icon) row.icon=icon.toPNG().toString('base64')
      }
      rows.push(row)
    }
    const rank=id=>order.includes(id)?order.indexOf(id):order.length
    return rows.sort((a,b)=>rank(a.id)-rank(b.id)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}))
  }
  selected(owner,ids) {
    const dir=this.folder(owner)
    if (!ids?.length) throw Error('请选择资料')
    return ids.map(id=>{
      if (typeof id!=='string'|| !id || /[\\/:]/.test(id) || id==='.' || id==='..') throw Error('资料路径无效')
      const file=path.join(dir,id)
      if (!fs.readdirSync(dir).includes(id) || fs.lstatSync(file).isSymbolicLink()) throw Error('资料已移动或不存在')
      return file
    })
  }
  async write(owner,items,place={}) {
    if (!items.length) throw Error('请选择文件或文件夹')
    if (this.writing) throw Error('正在添加资料，请稍后再试')
    this.writing=true
    try {
      const dir=this.folder(owner,this.state.db,true)
      const order=(await this.entries(owner)).map(row=>row.id)
      const added=[]
      for (const item of items) {
        const file=path.resolve(item.path), st=await io.lstat(file)
        const name=path.basename(file)
        if (!name || st.isSymbolicLink() || contains(file,this.vault.root)) throw Error('无法导入此文件或文件夹')
        if (item.move && path.dirname(file)===dir) {
          if (!place.sourceOwner || place.anchor===name) throw Error('资料已在此目录')
          order.splice(order.indexOf(name),1)
          added.push(name)
          continue
        }
        if (item.move && contains(this.vault.root,file) && !place.sourceOwner) throw Error('请在资料树中移动或按 Ctrl+V 复制资料')
        const ext=st.isDirectory()?'':path.extname(name)
        let target=path.join(dir,name)
        for (let i=2;fs.existsSync(target);i++) target=path.join(dir,path.basename(name,ext)+' ('+i+')'+ext)
        if (item.move) {
          try { await io.rename(file,target) }
          catch (err) {
            if (err.code==='EXDEV') throw Error('跨磁盘请使用从磁盘导入，原件已保留')
            throw err
          }
        } else {
          await io.cp(file,target,{recursive:true,force:false,errorOnExist:true,filter:async src=>{
            if ((await io.lstat(src)).isSymbolicLink()) throw Error('不支持复制符号链接')
            return true
          }})
        }
        added.push(path.basename(target))
      }
      const at=order.indexOf(place.anchor)
      order.splice(at<0?order.length:at+Number(!!place.after),0,...added)
      this.state.order[owner.startsWith('todo:')?dir:path.dirname(dir)]=order
      this.vault.changed()
      return true
    } finally { this.writing=false }
  }
  async action(data) {
    const {op,value:owner,ids,batch=''}=data
    const {shell,dialog,Menu}=this.desktop
    if (op==='list') return this.entries(owner,true)
    if (op==='tree') {
      const result={}
      for (const id of branch(this.state.db,owner)) result[id]=await this.entries(id)
      return result
    }
    if (op==='open' || op==='menu' || op==='copy' || op==='delete') {
      const files=this.selected(owner,ids)
      let choice=op
      if (op==='menu') choice=await new Promise(resolve=>{
        const actions={open:'打开',with:'打开方式…',show:'在文件资源管理器中显示',copy:'复制',delete:'移到回收站'}
        const menu=Menu.buildFromTemplate(Object.entries(actions).map(([key,label])=>({
          label,click:()=>resolve(key), enabled:key!=='with'||(files.length===1&&fs.statSync(files[0]).isFile())
        })))
        menu.popup({window:this.win,callback:()=>setImmediate(()=>resolve(null))})
      })
      if (!choice) return null
      if (choice==='copy') return fileClipboard(files)
      if (choice==='delete' && op==='menu') return 'delete'
      if (choice==='show') { shell.showItemInFolder(files[0]); return true }
      if (choice==='with') {
        execFile(path.join(process.env.SystemRoot,'System32/rundll32.exe'),['shell32.dll,OpenAs_RunDLL',files[0]],{windowsHide:true})
        return true
      }
      for (const file of files) {
        if (choice==='delete') {
          if (this.writing) throw Error('正在添加资料')
          await shell.trashItem(file)
        } else if (await shell.openPath(file)) throw Error('无法打开 '+path.basename(file))
      }
      return true
    }
    if (this.target.value!==owner || batch!==this.target.batch) throw Error('请重新选择资料')
    if (op==='pasteInTree' || op==='dropTree') {
      const tree=branch(this.state.db,owner)
      if (!tree.has(data.to) || (data.sourceOwner && !tree.has(data.sourceOwner))) throw Error('目标不在项目中')
      const files=data.sourceOwner ? this.selected(data.sourceOwner,[data.sourceFile]) :
        op==='pasteInTree' ? await fileClipboard() : this.drops.splice(0)
      return this.write(data.to,files.map(path=>({path,move:op==='dropTree'})),data)
    }
    if (op==='confirm') {
      if (!batch || !ids.length || ids.some(id=>!this.pending.has(id))) throw Error('请重新添加资料')
      await this.write(owner,ids.map(id=>this.pending.get(id)))
      this.pending.clear()
      return true
    }
    let files
    if (op==='choose' && batch) {
      const {response}=await dialog.showMessageBox(this.win,{message:'从磁盘添加资料',buttons:['选择文件','选择文件夹','取消'],cancelId:2})
      if (response===2) return null
      const result=await dialog.showOpenDialog(this.win,{properties:[response?'openDirectory':'openFile','multiSelections']})
      if (result.canceled) return null
      files=result.filePaths
    } else if (op==='paste') files=await fileClipboard()
    else if (op==='drop') files=this.drops.splice(0)
    if (!files?.length) throw Error('请先选择或复制文件')
    const items=files.map(file=>({id:randomUUID(),path:file,name:path.basename(file),move:op==='drop'}))
    if (!batch) return this.write(owner,items)
    if (this.target.batch!==batch) return null
    for (const item of items) this.pending.set(item.id,item)
    return items
  }
}
module.exports={Materials,branch,safeName,contains,fileClipboard}
