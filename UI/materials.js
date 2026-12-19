'use strict'

function materialDate(seconds){
 if(seconds==null)return '—'
 const d=new Date(seconds*1000)
 return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}

function materialRow(file,selected,batch=false){
 const kind=file.missing?'资料不可用':file.kind
 const image=file.icon?`<img draggable="false" alt="" src="data:image/png;base64,${esc(file.icon)}">`:icon('note',25)
 return `<div class="materialGrid materialRow${file.missing?' missing':''}" role="option" aria-selected="${selected}"
  data-file="${esc(file.id)}" title="${esc(file.path||file.name)}">
  ${batch?`<input type="checkbox" tabindex="-1" aria-label="选择 ${esc(file.name)}" ${selected?'checked':''}>`:''}
  <div class="materialName">${image}<bdi>${esc(file.name)}</bdi></div>
  <span class="kind">${esc(kind)}</span><time>${materialDate(file.modified)}</time>
 </div>`
}

function sortMaterials(files,column,ascending){
 const compare=(a,b)=>a.localeCompare(b,'zh-CN',{numeric:true,sensitivity:'base'})
 const byColumn=(a,b)=>column===2?(a.modified||0)-(b.modified||0):
  column===1?compare(a.kind||'',b.kind||''):0
 return [...files].sort((a,b)=>(byColumn(a,b)||compare(a.name,b.name))*(ascending?1:-1))
}

function materialTreePanel(){
 return `<section class="sheet materialTree" aria-label="项目资料总览">
  <div class="materialBar">
   ${icon('folder',28)}<h2>项目资料</h2>
   <span class="materialCount" role="status">正在读取…</span><div class="spacer"></div>
   <button class="treeExpand link" hidden>全部收起</button>
  </div>
  <ul class="treeList"></ul>
 </section>`
}

function materialTreeContents(parent,files,branchStates){
 const children=projectChildren(parent),tasks=tasksByProject()
 const tasksFor=r=>tasks.get(projectKey(r))||[]
 let count=0,taskCount=0,failed=false
 function attachments(owner){
  const rows=files[owner]
  if(!rows){
   failed=true
   return '<li><span class="treeError">无法读取资料</span></li>'
  }
  count+=rows.length
  return sortMaterials(rows,0,true).map(file=>{
   const kind=file.missing?'资料不可用':file.kind
   return `<li><button class="treeFile" data-owner="${esc(owner)}" data-file="${esc(file.id)}"
     title="${esc(file.path||file.name)}" ${file.missing?'disabled':''}>
     ${icon(kind==='文件夹'?'folder':'note',18)}<bdi>${esc(file.name)}</bdi>
     <span>${esc(kind)}</span>${icon('open',14)}
    </button></li>`
  }).join('')
 }
 function branch(key,mark,name,content,info='',badge='',defaultOpen=true){
  const open=branchStates.get(key)??defaultOpen
  const toggleLabel=esc('展开或收起 '+name)
  const arrow=icon('down',16,'treeChevron')
  const gap='<span class="treeGap"></span>'
  const stats=info?`<span class="treeStats">${info}</span>`:''
  const label=`${mark}<bdi>${esc(name)}</bdi>${badge}${stats}`
  const heading=content?`<button type="button" class="treeHeading treeToggle" title="${toggleLabel}" aria-expanded="${open}">
   <span class="treeChevronSlot">${arrow}</span><span class="treeName">${label}</span></button>`:
   `<div class="treeHeading">${gap}<span class="treeName" title="${esc(name)}">${label}</span></div>`
  return `<li data-branch="${esc(key)}">${heading}
   ${content?`<ul ${open?'':'hidden'}>${content}</ul>`:''}</li>`
 }
 function taskBranch(task){
  taskCount++
  const key='todo:'+task.id,rows=files[key]
  const info=!rows?'读取失败':rows.length?rows.length+' 项资料':'暂无资料'
  return branch(key,icon('todo',18),task.name,attachments(key),info,todoBadge(task.status),false)
 }
 function group(project,label,mark,content){
  const key='group:'+projectKey(project)+':'+mark
  const open=branchStates.get(key)??true
  return `<li class="treeGroup treeGroup-${mark}" data-branch="${esc(key)}">
   <button type="button" class="treeGroupHeading treeToggle" aria-expanded="${open}">
    ${icon('down',16,'treeChevron')}${icon(mark,16)}${label}</button>
   <ul aria-label="${label}"${open?'':' hidden'}>${content}</ul>
  </li>`
 }
 let html=children.map(child=>{
  const before=count,rows=tasksFor(child)
  const materials=attachments(child.id),todos=rows.map(taskBranch).join('')
  const content=materials&&todos?
   group(child,'项目资料','folder',materials)+group(child,'待办事项','todo',todos):materials||todos
  const total=count-before
  const info=(rows.length?rows.length+' 条待办 · ':'')+(total?total+' 项资料':content?'0 项资料':'暂无资料')
  return branch(child.id,logo(child,24),child.name,content,info)
 }).join('')
 const direct=tasksFor(parent)
 if(direct.length){
  const before=count,content=direct.map(taskBranch).join('')
  html+=branch('direct',icon('todo',21),'直属待办',content,`${direct.length} 条待办 · ${count-before} 项资料`)
 }
 // A project might already have files when its first child is created.
 // Keep them accessible without offering the parent as an import target.
 const legacy=attachments(parent.id)
 if(legacy)html+=branch('legacy',icon('folder',21),'原有资料',legacy,files[parent.id]?files[parent.id].length+' 项资料':'')
 const summary=`${children.length} 个子项目 · ${taskCount} 条待办 · ${count} 项资料`+(failed?'（部分读取失败）':'')
 return {html:branch(parent.id,logo(parent,28),parent.name,html),summary}
}

function mountMaterialTree(panel,parent){
 const list=panel.querySelector('.treeList'),expand=panel.querySelector('.treeExpand')
 const branchStates=new Map()
 const closedToggle='.treeToggle[aria-expanded="false"]'
 let generation=0
 function updateExpand(){
  expand.hidden=!list.querySelector('.treeToggle')
  expand.textContent=list.querySelector(closedToggle)?'全部展开':'全部收起'
 }
 function toggle(button,open){
  const branch=button.closest('[data-branch]')
  button.setAttribute('aria-expanded',open)
  branch.querySelector(':scope > ul').hidden=!open
  branchStates.set(branch.dataset.branch,open)
 }
 expand.onclick=()=>{
  const open=!!list.querySelector(closedToggle)
  for(const button of list.querySelectorAll('.treeToggle'))toggle(button,open)
  updateExpand()
 }
 list.onclick=e=>{
  const button=e.target.closest('.treeToggle')
  if(button){
   toggle(button,button.getAttribute('aria-expanded')!=='true')
   updateExpand()
  }
  const file=e.target.closest('.treeFile')
  if(file&&!busy&&e.detail<2)native('materials',file.dataset.owner,{op:'open',ids:[file.dataset.file]}).catch(report)
 }
 panel.refresh=async()=>{
  const token=++generation
  try{
   const files=await native('materials',parent.id,{op:'tree'})
   if(!panel.isConnected||token!==generation)return
   const {html,summary}=materialTreeContents(parent,files,branchStates)
   const scroll=list.scrollTop
   list.innerHTML=html
   list.scrollTop=scroll
   panel.querySelector('.materialCount').textContent=summary
   updateExpand()
  }catch(error){
   if(!panel.isConnected||token!==generation)return
   panel.querySelector('.materialCount').textContent='无法读取资料'
   report(error)
  }
 }
 panel.refresh()
}

function materialPanel(owner,count=0){
 const label=owner.startsWith('todo:')?'待办资料':'项目资料'
 return `<section class="sheet materials" data-owner="${esc(owner)}" aria-label="${label}" tabindex="0">
   <div class="materialBar">
    ${icon('folder',28)}<h2>${label}</h2><span class="materialCount">${count} 项资料</span>
    <div class="spacer"></div>
    <button class="batchMaterials" hidden>${icon('trash',16)}批量删除</button>
    <button class="cancelBatch" hidden>取消</button>
    <button class="danger deleteSelected" hidden disabled>删除</button>
    <button class="outline addMaterials">${icon('plus',18)}添加资料</button>
   </div>
   <div class="materialGrid materialHeader">
    <input type="checkbox" class="selectAllMaterials" aria-label="全选资料" title="全选资料" hidden>
    ${['名称','种类','修改日期'].map((label,i)=>
    `<button type="button" data-sort="${i}">${label}${icon('down',14)}</button>`).join('')}</div>
   <div class="materialList" role="listbox" aria-label="文件和文件夹" aria-multiselectable="true"></div>
  </section>`
}
function materialTarget(){
 return $('#dialog')?$('#dialog.materialDialog'):$('.materials')
}
function materialKeysEnabled(){
 return !document.activeElement?.closest('input,textarea,select,[contenteditable]')&&window.getSelection().isCollapsed
}
function syncMaterialTarget(){
 const target=materialTarget(),rect=target?.getBoundingClientRect()
 native('materialTarget',$('.materials')?.dataset.owner,{batch:target?.dataset.batch||'',keys:!!rect&&materialKeysEnabled(),rect:rect?[rect.x,rect.y,rect.width,rect.height]:null}).catch(report)
}
for(const type of ['focusin','focusout','selectionchange']){
 document.addEventListener(type,()=>{if($('.materials'))syncMaterialTarget()})
}
function materialDrag(state){
 const panel=$('.materials'),target=materialTarget()
 if(!panel||!target)return
 const highlight=target.querySelector('.materialDrop')||target
 highlight.classList.toggle('dragging',state==='enter')
 if(state==='drop')panel.importFiles('drop').catch(report)
}

window.addEventListener?.('resize',()=>{if($('.materials'))syncMaterialTarget()})

function mountMaterials(){
 const panel=$('.materials'),list=panel.querySelector('.materialList')
 const owner=panel.dataset.owner
 const label=owner.startsWith('todo:')?'待办':'项目'
 const request=(op,data={})=>native('materials',owner,{op,...data})
 const active=()=>panel.isConnected
 let rows=[],selected=new Set(),anchor,column=0,ascending=true,generation=0,importing=false
 let batchMode=false,menuOpen=false
 const batchButton=panel.querySelector('.batchMaterials'),cancelBatch=panel.querySelector('.cancelBatch')
 const deleteSelected=panel.querySelector('.deleteSelected'),selectAll=panel.querySelector('.selectAllMaterials')
 const add=panel.querySelector('.addMaterials')
 const observer=new ResizeObserver(syncMaterialTarget)
 const overlay=new MutationObserver(()=>{
  if(!panel.isConnected){observer.disconnect();overlay.disconnect()}
  syncMaterialTarget()
 })
 overlay.observe($('#root'),{childList:true})
 overlay.observe($('main'),{childList:true})
 syncMaterialTarget()
 observer.observe(panel)
 overlay.observe($('#overlay'),{childList:true})
 let pointer,hovered
 panel.hoverAt=(x,y)=>{
  pointer=x<0?null:{x,y}
  const row=pointer?document.elementFromPoint(x,y)?.closest('[data-file]'):null
  if(hovered===row)return
  hovered?.classList.remove('hovered')
  hovered=row
  hovered?.classList.add('hovered')
 }
 list.onpointermove=e=>panel.hoverAt(e.clientX,e.clientY)
 list.onpointerleave=()=>panel.hoverAt(-1,-1)
 function updateBar(){
  panel.querySelector('.materialCount').textContent=importing?'正在添加…':
   batchMode?'已选 '+selected.size+' 项':rows.length+' 项资料'
  batchButton.hidden=batchMode||!rows.length
  batchButton.disabled=importing
  add.hidden=batchMode
  cancelBatch.hidden=deleteSelected.hidden=selectAll.hidden=!batchMode
  deleteSelected.disabled=!selected.size||importing
  selectAll.checked=!!rows.length&&selected.size===rows.length
  selectAll.indeterminate=selected.size>0&&!selectAll.checked
 }
 function updateSelection(){
  for(const row of list.children)if(row.dataset.file){
   const checked=selected.has(row.dataset.file)
   row.setAttribute('aria-selected',checked)
   if(batchMode)row.querySelector('input').checked=checked
  }
  updateBar()
 }
 function setBatch(value){
  batchMode=value
  if(!value){selected.clear();anchor=undefined}
  draw()
  panel.focus({preventScroll:true})
 }
 batchButton.onclick=()=>setBatch(true)
 cancelBatch.onclick=()=>setBatch(false)
 deleteSelected.onclick=()=>confirmDelete([...selected])
 selectAll.onchange=()=>{
  selected=new Set(selectAll.checked?rows.map(f=>f.id):[])
  anchor=undefined
  updateSelection()
  panel.focus({preventScroll:true})
 }
 function draw(){
  rows=sortMaterials(rows,column,ascending)
  if(!rows.length)batchMode=false
  panel.classList.toggle('batchMode',batchMode)
  updateBar()
  panel.querySelectorAll('[data-sort]').forEach((el,i)=>{
   el.setAttribute('aria-pressed',column===i)
   el.classList.toggle('ascending',ascending)
  })
  const scroll=list.scrollTop
  list.innerHTML=rows.length?rows.map(file=>materialRow(file,selected.has(file.id),batchMode)).join(''):
   `<div class="materialEmpty">${icon('folder',42)}<strong>将文件或文件夹拖到这里</strong>
    <span>拖入会移动到${label}，⌘V 粘贴或从磁盘导入会创建副本</span></div>`
  list.scrollTop=scroll
  if(pointer)panel.hoverAt(pointer.x,pointer.y)
 }
 async function refresh(){
  const token=++generation
  const result=await request('list')
  if(!active()||token!==generation)return
  // Returning from another app must not replace the row under the pointer.
  updateBar()
  if(rows.length===result.length&&rows.length){
   const previous=new Map(rows.map(row=>[row.id,row]))
   if(result.every(file=>{
    const old=previous.get(file.id)
    return old&&['name','linked','path','kind','modified','missing'].every(key=>old[key]===file[key])
   }))return
  }
  rows=result
  selected=new Set(rows.filter(row=>selected.has(row.id)).map(row=>row.id))
  draw()
 }
 panel.refresh=refresh
 panel.importFiles=async source=>{
  if(!active()||busy||importing)return
  const modal=$('.materialDialog')
  if(modal)return modal.collect(source)
  importing=true
  updateBar()
  try{
   await request(source)
   if(active())notify((source==='drop'?'已移动到':'已复制到')+label)
  }finally{
   importing=false
   if(active())await refresh()
  }
 }
 panel.openAddDialog=add.onclick=()=>{
  if(importing)return
  dialog('添加资料',`<div class="materialDrop">
    <button type="button" class="outline pickFiles">${icon('plus',18)}从磁盘选择导入</button>
    <strong>也可拖入文件或文件夹，或按 ⌘V 粘贴</strong>
    <span>拖入会移动原件，粘贴或从磁盘导入会创建副本</span></div>
    <div class="pendingMaterials" hidden></div>`,'chooseMaterials','确认')
  const modal=$('#dialog'),pick=modal.querySelector('.pickFiles'),pending=modal.querySelector('.pendingMaterials')
  const submit=modal.querySelector('.primary'),cancel=modal.querySelector('.cancel')
  const batch=uuid()
  modal.dataset.batch=batch
  modal.classList.add('materialDialog')
  let entries=[],working=false
  function renderPending(){
   pending.hidden=!entries.length
   pending.innerHTML=`<strong>待添加 · ${entries.length} 项</strong><div class="pendingList">${entries.map((file,i)=>
    `<div class="pendingRow" title="${esc(file.path)}">${icon(file.move?'folder':'copy',16)}
     <bdi>${esc(file.name)}</bdi><span>${file.move?'移动':'复制'}</span>
     <button class="ib" type="button" data-index="${i}" aria-label="移除 ${esc(file.name)}">${icon('close',15)}</button></div>`
   ).join('')}</div>`
   submit.disabled=working||!entries.length
   syncMaterialTarget()
  }
  function setWorking(value){
   working=value
   modal.setAttribute('aria-busy',value)
   pick.disabled=cancel.disabled=value
   submit.disabled=value||!entries.length
  }
  pending.onclick=e=>{
   const button=e.target.closest('[data-index]')
   if(!button||working)return
   entries.splice(Number(button.dataset.index),1)
   renderPending()
  }
  modal.collect=async source=>{
   if(working)return
   setWorking(true)
   try{
    const result=await request(source,{batch})
    if(!modal.isConnected||!result)return
    const before=entries.length
    for(const file of result){
     if(!entries.some(item=>item.path===file.path))entries.push(file)
    }
    if(entries.length===before)return notify('所选资料已在待添加列表中')
    renderPending()
    const scroller=pending.querySelector('.pendingList')
    scroller.scrollTop=scroller.scrollHeight
   }finally{setWorking(false)}
  }
  pick.onclick=()=>modal.collect('choose').catch(report)
  modal.onsubmit=async e=>{
   e.preventDefault()
   if(working||!entries.length||busy||!active())return
   setWorking(true)
   submit.textContent='添加中…'
   try{
    await request('confirm',{batch,ids:entries.map(f=>f.id)})
    if(!active()||!modal.isConnected)return
    setWorking(false)
    dismiss()
    panel.focus({preventScroll:true})
    notify('已添加 '+entries.length+' 项资料')
   }catch(error){report(error)}
   finally{
    setWorking(false)
    submit.textContent='确认'
    if(active())refresh().catch(report)
   }
  }
  renderPending()
  pick.focus({preventScroll:true})
 }
 function selectFile(id,event){
  if(event.shiftKey&&rows.some(file=>file.id===anchor)){
   const a=rows.findIndex(f=>f.id===anchor),b=rows.findIndex(f=>f.id===id)
   selected=new Set(rows.slice(Math.min(a,b),Math.max(a,b)+1).map(f=>f.id))
  }else{
   if(!event.metaKey&&!batchMode)selected.clear()
   if(selected.has(id))selected.delete(id)
   else selected.add(id)
   anchor=id
  }
  updateSelection()
  panel.focus({preventScroll:true})
 }
 function confirmDelete(ids){
  const targets=new Set(ids)
  const files=rows.filter(f=>targets.has(f.id))
  if(!files.length)return
  const links=files.filter(f=>f.linked)
  const managed=files.filter(f=>!f.linked)
  const targetName=files.length===1?'「'+files[0].name+'」':files.length+' 项资料'
  const detail=managed.length?`${label}资料文件夹中的 ${managed.length} 项资料将移到废纸篓。`:''
  dialog('删除资料',`<p class="hint">确认删除${esc(targetName)}？${detail}</p>`,'deleteMaterials','删除')
  $('#dialog').onsubmit=async event=>{
   event.preventDefault()
   if(!active()||busy)return
   const modal=event.currentTarget
   const submit=modal.querySelector('.danger'),cancel=modal.querySelector('.cancel')
   if(submit.disabled)return
   submit.disabled=cancel.disabled=true
   modal.setAttribute('aria-busy','true')
   try{
    if(managed.length){
     await request('delete',{ids:managed.map(f=>f.id)})
     // If saving the bookmarks fails, retry only the remaining links.
     managed.length=0
    }
    if(!active()||!modal.isConnected)return
    if(links.length&&!await commit(()=>{
     const r=current()
     r.materials=r.materials.filter(file=>!targets.has(file.id))
    },{keepDialog:true}))return
    modal.removeAttribute('aria-busy')
    if(modal.isConnected)dismiss()
    selected.clear()
    anchor=undefined
    batchMode=false
    panel.focus({preventScroll:true})
   }catch(error){report(error)}
   finally{
    modal.removeAttribute('aria-busy')
    submit.disabled=cancel.disabled=false
    if(active())await refresh().catch(report)
   }
  }
 }
 function clearSelection(){
  selected.clear()
  anchor=undefined
  updateSelection()
 }
 function openFiles(ids){
  panel.hoverAt(-1,-1)
  clearSelection()
  request('open',{ids}).catch(report)
 }
 async function showMenu(row,x,y){
  if(menuOpen||busy||$('#dialog'))return
  closeRowMenu()
  const id=row.dataset.file
  if(!selected.has(id)){
   selected.clear()
   selectFile(id,{})
  }
  const ids=[id,...[...selected].filter(other=>other!==id)]
  menuOpen=true
  panel.hoverAt(-1,-1)
  try{
   const choice=await request('menu',{ids,x,y})
   if(!active()||!choice)return
   if(choice==='delete')confirmDelete(ids)
   else if(!batchMode)clearSelection()
  }catch(error){report(error)}
  finally{menuOpen=false}
 }
 panel.menuAt=(x,y)=>{
  const row=document.elementFromPoint(x,y)?.closest('[data-file]')
  if(row&&list.contains(row))showMenu(row,x,y)
 }
 // Preserve the selection when dragging any of its rows. A mouse-up after
 // a cancelled native drag must not turn into a click on the release row.
 let draggingOut=false
 list.onpointerdown=()=>{draggingOut=false}
 panel.dragAt=(x,y)=>{
  if(!active()||busy||importing||menuOpen||$('#dialog'))return []
  const hit=document.elementFromPoint(x,y),row=hit?.closest('[data-file]')
  if(!row||!list.contains(row)||hit.closest('input,button'))return []
  const id=row.dataset.file
  if(!selected.has(id)){
   selected.clear()
   selectFile(id,{})
  }
  draggingOut=true
  panel.hoverAt(-1,-1)
  return [id,...rows.filter(f=>f.id!==id&&selected.has(f.id)).map(f=>f.id)]
 }
 list.oncontextmenu=e=>{
  e.preventDefault()
  panel.menuAt(e.clientX,e.clientY)
 }
 list.onscroll=()=>{
  if(pointer)panel.hoverAt(pointer.x,pointer.y)
 }
 list.onclick=e=>{
  if(draggingOut&&e.detail)return
  const row=e.target.closest('[data-file]')
  if(!row){if(!batchMode)clearSelection();return}
  selectFile(row.dataset.file,e)
 }
 list.ondblclick=e=>{
  if(draggingOut&&e.detail)return
  const row=e.target.closest('[data-file]')
  if(row&&!batchMode)openFiles([row.dataset.file])
 }
 panel.querySelector('.materialHeader').onclick=e=>{
  const el=e.target.closest('[data-sort]')
  if(!el)return
  const next=Number(el.dataset.sort)
  ascending=next===column?!ascending:next!==2
  column=next
  draw()
 }
 panel.handleKey=(key,cmd)=>{
  const ids=[...selected]
  if(cmd&&key==='v')panel.importFiles('paste').catch(report)
  else if($('#dialog'))return false
  else if(batchMode&&key==='Escape')setBatch(false)
  else if(batchMode&&key==='Enter'&&ids.length&&document.activeElement===panel)confirmDelete(ids)
  else if(cmd&&key==='c'&&ids.length)request('copy',{ids}).catch(report)
  else if(cmd&&key==='a'){selected=new Set(rows.map(f=>f.id));updateSelection();panel.focus({preventScroll:true})}
  else if(cmd&&key==='Backspace'&&ids.length)confirmDelete(ids)
  else if(!cmd&&key==='Enter'&&ids.length&&document.activeElement===panel)openFiles(ids)
  else if(!cmd&&['ArrowDown','ArrowUp'].includes(key)&&rows.length&&panel.contains(document.activeElement)){
   const i=rows.findIndex(f=>f.id===anchor)
   const next=Math.max(0,Math.min(rows.length-1,i+(key==='ArrowDown'?1:-1)))
   selectFile(rows[next].id,{})
   list.children[next].scrollIntoView({block:'nearest'})
  }else return false
  return true
 }
 draw()
 refresh().catch(report)
}

function materialKey(event,key,cmd){
 const panel=$('.materials')
 if(!panel||!materialTarget()||event.target.closest('input,textarea,select,[contenteditable]')||
    (key==='c'&&!window.getSelection().isCollapsed))return false
 if(panel.handleKey(key,cmd)){event.preventDefault();return true}
 return false
}
for(const [type,key] of [['copy','c'],['paste','v']]){
 document.addEventListener(type,e=>{if(!busy&&e.isTrusted)materialKey(e,key,true)})
}
window.addEventListener?.('focus',()=>$('.materials,.materialTree')?.refresh().catch(report))
