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

function materialTarget(){
 return $('#dialog')?$('#dialog.materialDialog'):$('.materials')
}
function materialKeysEnabled(){
 return !document.activeElement?.closest('input,textarea,select,[contenteditable]')&&window.getSelection().isCollapsed
}
function syncMaterialTarget(){
 const target=materialTarget(),rect=target?.getBoundingClientRect()
 native('materialTarget',selection.project,{batch:target?.dataset.batch||'',keys:!!rect&&materialKeysEnabled(),rect:rect?[rect.x,rect.y,rect.width,rect.height]:null}).catch(report)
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

function mountMaterials(project){
 const panel=$('.materials'),list=panel.querySelector('.materialList')
 const request=(op,data={})=>native('materials',project,{op,...data})
 const active=()=>panel.isConnected&&current()?.id===project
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
    <span>拖入会移动到项目，⌘V 粘贴或从磁盘导入会创建副本</span></div>`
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
   if(active())notify(source==='drop'?'已移动到项目':'已复制到项目')
  }finally{
   importing=false
   if(active())await refresh()
  }
 }
 add.onclick=()=>{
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
  const label=files.length===1?'「'+files[0].name+'」':files.length+' 项资料'
  const detail=(links.length?`将解除 ${links.length} 项关联，磁盘原件会保留。`:'')+
   (managed.length?`项目文件夹中的 ${managed.length} 项资料将移到废纸篓。`:'')
  dialog('删除资料',`<p class="hint">确认删除${esc(label)}？${detail}</p>`,'deleteMaterials','删除')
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
window.addEventListener?.('focus',()=>$('.materials')?.refresh().catch(report))
