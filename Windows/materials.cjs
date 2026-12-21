'use strict'
const path = require('node:path')
const fs = require('node:fs')
const io = fs.promises
const {randomUUID} = require('node:crypto')
const {execFile} = require('node:child_process')
const {projectKey,validate} = require('./vault.cjs')
const kinds={md:'Markdown 文档',markdown:'Markdown 文档',pdf:'PDF 文档',ppt:'PPT 演示文稿',pptx:'PPT 演示文稿',
  doc:'Word 文档',docx:'Word 文档',xls:'Excel 表格',xlsx:'Excel 表格',png:'PNG 图片',jpeg:'JPEG 图片',jpg:'JPEG 图片'}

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
function fileIdentity(stat) { return `${stat.dev}:${stat.ino}` }
function sameFile(stat,identity) { return !stat.isSymbolicLink() && fileIdentity(stat)===identity }
async function copyItem(source,target) {
  const stat=await io.lstat(source)
  if (stat.isSymbolicLink()) throw Error('不支持复制符号链接')
  if (stat.isFile()) return io.copyFile(source,target,fs.constants.COPYFILE_EXCL)
  await io.cp(source,target,{recursive:true,force:false,errorOnExist:true,preserveTimestamps:true,filter:async file=>{
    if ((await io.lstat(file)).isSymbolicLink()) throw Error('不支持复制符号链接')
    return true
  }})
}
async function sourceSnapshot(root) {
  const result=[]
  async function walk(file,relative) {
    const stat=await io.lstat(file,{bigint:true})
    if (stat.isSymbolicLink()) throw Error('不支持移动含符号链接的跨盘资料')
    result.push([relative,fileIdentity(stat),stat.size.toString(),stat.mtimeNs.toString(),stat.isDirectory()])
    if (stat.isDirectory()) for (const name of (await io.readdir(file)).sort()) await walk(path.join(file,name),path.join(relative,name))
  }
  await walk(root,'')
  return JSON.stringify(result)
}
function chooseFiles(picker,win) {
  return new Promise((resolve,reject)=>{
    execFile(picker,[win.getNativeWindowHandle().readBigUInt64LE().toString()],
      {windowsHide:true,maxBuffer:8*1024*1024},(err,out)=>{
        try {
          if (err) throw err
          const files=JSON.parse(out)
          if (files!==null && !Array.isArray(files)) throw Error()
          resolve(files)
        } catch { reject(Error('无法打开文件资源管理器，请重试')) }
      })
  })
}
function revealFiles(picker,files) {
  return new Promise((resolve,reject)=>{
    const child=execFile(picker,['--reveal'],{windowsHide:true},error=>error?reject(Error('无法在文件资源管理器中显示资料')):resolve(true))
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify(files))
  })
}
function shellHelper(picker,action,value) {
  return new Promise((resolve,reject)=>{
    const child=execFile(picker,[action],{windowsHide:true,maxBuffer:1024*1024},(error,out)=>{
      if (error) return reject(Error('无法调用 Windows 文件关联'))
      try { resolve(out.trim()?JSON.parse(out):true) } catch { reject(Error('无法读取 Windows 文件关联')) }
    })
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify(value))
  })
}
// File-drop lists need CF_HDROP. Paths travel via JSON on stdin, never as commands.
function fileClipboard(picker,files) {
  const action=files?'--write-file-clipboard':'--read-file-clipboard'
  return new Promise((resolve,reject)=>{
    const child=execFile(picker,[action],{windowsHide:true,timeout:12000,maxBuffer:8*1024*1024},(err,out)=>{
      try {
        if (err) throw err
        if (files) return resolve(true)
        const paths=JSON.parse(out)
        if (!Array.isArray(paths) || paths.some(file=>typeof file!=='string' || !path.isAbsolute(file))) throw Error()
        resolve(paths)
      } catch { reject(Error('无法访问文件剪贴板')) }
    })
    child.stdin.on('error',()=>{})
    child.stdin.end(files ? JSON.stringify(files) : '')
  })
}
class Materials {
  constructor(vault, desktop, win, send,picker) {
    Object.assign(this,{vault,desktop,win,send,picker,target:{},pending:new Map(),drops:[],dropMove:true,writing:false})
    this.clipboardReady=Promise.resolve()
  }
  get state() { return this.vault.state }
  fileClipboard(files) {
    const result=this.clipboardReady.then(()=>fileClipboard(this.picker,files))
    this.clipboardReady=result.catch(()=>{})
    return result
  }
  folder(owner, db=this.state.db, create=false,changes) {
    const item=owners(db).get(owner)
    if (!item) throw Error('资料所属条目已不存在')
    const todo=owner.startsWith('todo:')
    const base=checkedDir(path.join(this.vault.root,todo?'TodoMaterials':'Projects'))
    const root=path.join(base,todo ? item.id : projectKey(item))
    if (!create && !fs.existsSync(root)) return root
    const createdRoot=!fs.existsSync(root)
    checkedDir(root)
    if (createdRoot && changes) changes.push({after:root})
    if (todo) return root
    // The UUID directory survives URL and title changes, including duplicate titles.
    const names=fs.readdirSync(root)
    if (names.length>1) throw Error('项目目录存在额外文件，请检查 '+root)
    const dir=path.join(root,safeName(item.name))
    if (names.length) {
      const old=checkedDir(path.join(root,names[0]))
      if (old!==dir && create) {
        fs.renameSync(old,dir)
        if (changes) changes.push({before:old,after:dir})
      }
      else return old
    }
    if (!fs.existsSync(dir) && changes) changes.push({after:dir})
    return checkedDir(dir)
  }
  async save(data) {
    const db=JSON.parse(data.value)
    validate(db)
    const old=this.state.db
    const removed=[...(data.removeProjects||[]),...(data.removeTodos||[]).map(id=>'todo:'+id)]
    const previous=new Map(old.items.filter(row=>row.type==='project').map(row=>[projectKey(row),row.name]))
    const renamed=db.items.filter(row=>row.type==='project' && previous.get(projectKey(row))!==row.name)
    if (this.writing && (removed.length || renamed.length)) throw Error('正在添加资料，请稍后再试')
    const retained=new Set([...owners(db).values()].map(projectKey))
    const trash=removed.map(id=>{
      const item=owners(old).get(id)
      if (!item || retained.has(projectKey(item))) throw Error('请重新确认移除的条目')
      return this.folder(id,old)
    })
    const changes=[]
    try {
      for (const row of db.items) if (row.type==='project' && (!this.writing || renamed.includes(row))) this.folder(row.id,db,true,changes)
      this.vault.save(db)
    } catch (error) {
      for (const {before,after} of changes.reverse()) {
        try { if (before) fs.renameSync(after,before); else fs.rmdirSync(after) } catch {}
      }
      throw error
    }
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
      this.dropMove=true
    }
    this.target=data
  }
  async entries(owner,icons=false) {
    const dir=this.folder(owner)
    if (!fs.existsSync(dir)) return []
    const entries=(await io.readdir(dir,{withFileTypes:true})).filter(entry=>
      !entry.isSymbolicLink() && !/^(desktop\.ini|thumbs\.db)$/i.test(entry.name))
    const order=this.state.order[owner.startsWith('todo:')?dir:path.dirname(dir)] || []
    const ranks=new Map()
    for (const [index,id] of order.entries()) if (!ranks.has(id)) ranks.set(id,index)
    const rows=[]
    for (let start=0;start<entries.length;start+=8) {
      const batch=await Promise.all(entries.slice(start,start+8).map(async({name})=>{
        const file=path.join(dir,name), stat=await io.lstat(file)
        const extension=path.extname(name).slice(1).toLowerCase()
        const row={id:name,name,path:file,modified:stat.mtimeMs/1000,
          kind:stat.isDirectory()?'文件夹':kinds[extension]||extension.toUpperCase()||'文件'}
        if (icons) {
          const icon=await this.desktop.app.getFileIcon(file,{size:'small'}).catch(()=>null)
          if (icon) row.icon=icon.toPNG().toString('base64')
        }
        return row
      }))
      rows.push(...batch)
    }
    const rank=id=>ranks.get(id)??order.length
    return rows.sort((a,b)=>rank(a.id)-rank(b.id)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}))
  }
  selected(owner,ids) {
    const dir=this.folder(owner)
    if (!ids?.length) throw Error('请选择资料')
    const names=new Set(fs.readdirSync(dir))
    return ids.map(id=>{
      if (typeof id!=='string'|| !id || /[\\/:]/.test(id) || id==='.' || id==='..') throw Error('资料路径无效')
      const file=path.join(dir,id)
      if (!names.has(id) || fs.lstatSync(file).isSymbolicLink()) throw Error('资料已移动或不存在')
      return file
    })
  }
  dragSelection(root,owner,ids) {
    if (root!==owner && (!this.target.tree || !branch(this.state.db,root).has(owner))) throw Error('目标不在项目中')
    return this.selected(owner,ids)
  }
  orderKey(owner,dir) { return owner.startsWith('todo:')?dir:path.dirname(dir) }
  async write(owner,items,place={}) {
    if (!items.length) throw Error('请选择文件或文件夹')
    if (this.writing) throw Error('正在添加资料，请稍后再试')
    this.writing=true
    let staging
    try {
      const dir=this.folder(owner,this.state.db,true)
      const order=(await this.entries(owner)).map(row=>row.id)
      if (place.anchor!==undefined && !order.includes(place.anchor)) throw Error('插入位置已变化，请重新选择')
      const prepared=[],moving=[]
      const reserved=new Set((await io.readdir(dir)).map(name=>name.toLowerCase()))
      const roots=[path.join(this.vault.root,'Projects'),path.join(this.vault.root,'TodoMaterials')]
      staging=await io.mkdtemp(path.join(this.vault.root,'.material-import-'))
      for (const item of items) {
        const file=path.resolve(item.path), st=await io.lstat(file,{bigint:true})
        const resolved=await io.realpath(file)
        const name=path.basename(file)
        if (!name || st.isSymbolicLink() || contains(resolved,dir) || contains(resolved,this.vault.root)) throw Error('无法将文件夹导入自身或其子目录')
        if (item.move && item.identity && !sameFile(st,item.identity)) throw Error('原件已变化，请重新添加资料')
        if (item.move && path.dirname(file)===dir) {
          if (!place.sourceOwner || place.anchor===name) throw Error('资料已在此目录')
          order.splice(order.indexOf(name),1)
          prepared.push({file,target:file,reorder:true,item})
          continue
        }
        if (item.move) {
          const managedRoot=roots.some(root=>contains(root,resolved) && path.relative(root,resolved).split(path.sep).length<=(root===roots[0]?2:1))
          if (managedRoot) throw Error('无法移动项目或待办资料目录本身')
          if (moving.some(other=>contains(other,resolved)||contains(resolved,other))) throw Error('请勿同时移动文件夹及其中的资料')
          moving.push(resolved)
        }
        const ext=st.isDirectory()?'':path.extname(name)
        let target=path.join(dir,name)
        for (let i=2;reserved.has(path.basename(target).toLowerCase());i++) target=path.join(dir,path.basename(name,ext)+' ('+i+')'+ext)
        reserved.add(path.basename(target).toLowerCase())
        const temp=path.join(staging,String(prepared.length))
        if (!item.move) await copyItem(file,temp)
        prepared.push({file,target,temp,item,identity:fileIdentity(st)})
      }
      const published=[]
      try {
        for (const entry of prepared) {
          if (entry.reorder) continue
          const {file,target,temp,item,identity}=entry
          if (fs.existsSync(target)) throw Error('目标资料已存在，请重试')
          if (item.move) {
            if (!sameFile(await io.lstat(file,{bigint:true}),identity)) throw Error('原件已变化，请重新添加资料')
            try { await io.rename(file,target);entry.moved=true }
            catch (err) {
              // Publish a complete cross-volume copy first. The original remains
              // at its source until every item in this batch has been published.
              if (err.code!=='EXDEV') throw err
              entry.snapshot=await sourceSnapshot(file)
              await copyItem(file,temp)
              const current=await io.lstat(file,{bigint:true})
              if (!sameFile(current,identity) || await sourceSnapshot(file)!==entry.snapshot)
                throw Error('复制期间原件已变化，请重新添加资料')
              if (fs.existsSync(target)) throw Error('目标资料已存在，请重试')
              await io.rename(temp,target)
              entry.crossVolume=true
            }
          } else await io.rename(temp,target)
          published.push(entry)
        }
      } catch (error) {
        let incomplete=false
        for (const entry of published.reverse()) {
          try {
            if (entry.moved) { if (fs.existsSync(entry.file)) throw Error();await io.rename(entry.target,entry.file) }
            else await io.rm(entry.target,{recursive:true,force:true}) // only a newly published copy
          } catch { incomplete=true }
        }
        if (incomplete) throw Error('移动未全部完成，请检查原位置和资料列表，已移入的文件仍保留')
        throw error
      }
      let kept=0
      for (const entry of published.filter(entry=>entry.crossVolume)) {
        try {
          const current=await io.lstat(entry.file,{bigint:true})
          if (!sameFile(current,entry.identity) || await sourceSnapshot(entry.file)!==entry.snapshot) throw Error()
          // Rename the verified original in its own directory before removing it;
          // the destination is already complete even if cleanup cannot finish.
          const holding=path.join(path.dirname(entry.file),'.worknook-moved-'+randomUUID())
          await io.rename(entry.file,holding)
          try { await io.rm(holding,{recursive:current.isDirectory()}) }
          catch { this.send('materialError',{message:'已移入资料，原位置的临时副本保留在 '+holding}) }
        } catch { kept++ }
      }
      const added=prepared.map(entry=>path.basename(entry.target))
      const at=order.indexOf(place.anchor)
      order.splice(at<0?order.length:at+Number(!!place.after),0,...added)
      this.state.order[this.orderKey(owner,dir)]=order
      if (place.sourceOwner && place.sourceOwner!==owner && !kept) {
        const from=this.orderKey(place.sourceOwner,this.folder(place.sourceOwner))
        if (this.state.order[from]) this.state.order[from]=this.state.order[from].filter(id=>id!==place.sourceFile)
      }
      this.vault.changed()
      if (kept) this.send('materialError',{message:`已复制 ${kept} 项资料，原件仍在原位置`})
      return {moved:items.filter(item=>item.move).length-kept,copied:items.filter(item=>!item.move).length+kept}
    } finally {
      if (staging) await io.rm(staging,{recursive:true,force:true}).catch(()=>{})
      this.writing=false
    }
  }
  async action(data) {
    const {op,value:owner,ids,batch=''}=data
    const {shell,Menu}=this.desktop
    if (op==='list') return this.entries(owner,true)
    if (op==='tree') {
      const result={}
      for (const id of branch(this.state.db,owner)) result[id]=await this.entries(id)
      return result
    }
    if (op==='open' || op==='menu' || op==='copy' || op==='delete') {
      const files=this.selected(owner,ids)
      let choice=op
      if (op==='menu') {
        const apps=await shellHelper(this.picker,'--associations',files).catch(()=>[])
        choice=await new Promise(resolve=>{
          const item=(label,key)=>({label,click:()=>resolve(key)})
          const submenu=(Array.isArray(apps)?apps:[]).map(app=>item(app.name+(app.preferred?'（默认）':''),{app:app.id}))
          if (submenu.length) submenu.push({type:'separator'})
          if (files.length===1 && fs.statSync(files[0]).isFile() && path.extname(files[0])) submenu.push(item('Microsoft Store…','store'))
          submenu.push(item('其他…','with'))
          const menu=Menu.buildFromTemplate([item('打开','open'),{label:'打开方式',submenu},item('在文件资源管理器中显示','show'),
            item('复制','copy'),{type:'separator'},item('移到回收站','delete')])
          menu.popup({window:this.win,callback:()=>setImmediate(()=>resolve(null))})
        })
      }
      if (!choice) return null
      if (choice==='copy') return this.fileClipboard(files)
      if (choice==='delete' && op==='menu') return 'delete'
      if (choice==='show') return revealFiles(this.picker,files)
      if (choice==='store') return shell.openExternal('ms-windows-store://search/?query='+encodeURIComponent(path.extname(files[0]).slice(1)))
      if (choice.app) return shellHelper(this.picker,'--open-association',{id:choice.app,files})
      if (choice==='with') {
        if (files.length===1) execFile(path.join(process.env.SystemRoot,'System32/rundll32.exe'),['shell32.dll,OpenAs_RunDLL',files[0]],{windowsHide:true})
        else {
          const result=await this.desktop.dialog.showOpenDialog(this.win,{title:'选择打开所选资料的应用程序',properties:['openFile'],filters:[{name:'应用程序',extensions:['exe']}]})
          if (result.canceled) return null
          execFile(result.filePaths[0],files,{windowsHide:true},()=>{})
        }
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
      if (!this.target.tree) throw Error('请在资料树中操作')
      const tree=branch(this.state.db,owner)
      if (!tree.has(data.to) || (data.sourceOwner && !tree.has(data.sourceOwner))) throw Error('目标不在项目中')
      const files=data.sourceOwner ? this.selected(data.sourceOwner,[data.sourceFile]) :
        op==='pasteInTree' ? await this.fileClipboard() : this.drops.splice(0)
      const move=op==='dropTree' && (!!data.sourceOwner || this.dropMove)
      return this.write(data.to,files.map(path=>({path,move})),data)
    }
    if (op==='confirm') {
      if (!batch || !ids.length || ids.some(id=>!this.pending.has(id))) throw Error('请重新添加资料')
      if (new Set(ids).size!==ids.length) throw Error('请选择不同的资料')
      const result=await this.write(owner,ids.map(id=>this.pending.get(id)))
      this.pending.clear()
      return result
    }
    let files
    if (op==='choose' && batch) {
      files=await chooseFiles(this.picker,this.win)
      if (files===null || this.target.value!==owner || this.target.batch!==batch) return null
    } else if (op==='paste') files=await this.fileClipboard()
    else if (op==='drop') files=this.drops.splice(0)
    if (!files?.length) throw Error('请先选择或复制文件')
    const items=files.map(file=>{
      const move=op==='drop' && this.dropMove
      return {id:randomUUID(),path:file,name:path.basename(file),move,...(move?{identity:fileIdentity(fs.lstatSync(file,{bigint:true}))}:{})}
    })
    if (!batch) return this.write(owner,items)
    if (this.target.batch!==batch) return null
    for (const item of items) this.pending.set(item.id,item)
    return items
  }
}
module.exports={Materials,branch,safeName,contains,fileClipboard}
