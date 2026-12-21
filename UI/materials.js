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

function materialTreePanel(owner){
 return `<section class="sheet materialTree" data-owner="${esc(owner)}" aria-label="项目资料总览" tabindex="-1">
  <div class="materialBar">
   ${icon('folder',28)}<h2>项目资料</h2>
   <span class="materialCount" role="status">正在读取…</span><div class="spacer"></div>
   <button class="treeExpand link" hidden>全部收起</button>
   <button class="outline addMaterials" title="添加到父项目">${icon('plus',18)}添加资料</button>
  </div>
  <ul class="treeList"></ul>
 </section>`
}

function materialTreeContents(parent,files,branchStates){
 const projects=projectRecords(),tasks=tasksByProject()
 const tasksFor=r=>tasks.get(projectKey(r))||[]
 let count=0,taskCount=0,projectCount=0,failed=false
 function attachments(owner){
  const rows=files[owner]
  if(!rows){
   failed=true
   return '<li><span class="treeError">无法读取资料</span></li>'
  }
  count+=rows.length
  return rows.map((file,index)=>{
   const kind=file.missing?'资料不可用':file.kind
   const before=esc(`粘贴到「${file.name}」之前`)
   const after=esc(`粘贴到「${file.name}」之后`)
   return `<li class="treeAttachment"><button class="treeFile" data-owner="${esc(owner)}" data-file="${esc(file.id)}"
     data-draggable="${!file.missing&&!file.linked}"
     type="button" aria-pressed="false" title="${esc(file.path||file.name)}" ${file.missing?'disabled':''}>
     ${icon(kind==='文件夹'?'folder':'note',18)}<bdi>${esc(file.name)}</bdi>
     <span>${esc(kind)}</span>${icon('open',14)}
    </button><button type="button" class="treePasteGap" data-paste-owner="${esc(owner)}" data-anchor="${esc(file.id)}"
     aria-label="${before}" title="${before}"></button>
    ${index===rows.length-1?`<button type="button" class="treePasteGap" data-paste-owner="${esc(owner)}" data-after
     aria-label="${after}" title="${after}"></button>`:''}</li>`
  }).join('')
 }
 const dropZone=owner=>files[owner]?` data-drop-owner="${esc(owner)}"`:''
 function branch(key,mark,name,content,info='',badge='',defaultOpen=true,drop=''){
  const open=branchStates.get(key)??defaultOpen
  const toggleLabel=esc('展开或收起 '+name)
  const arrow=icon('down',16,'treeChevron')
  const gap='<span class="treeGap"></span>'
  const stats=info?`<span class="treeStats">${info}</span>`:''
  const label=`${mark}<bdi>${esc(name)}</bdi>${badge}${stats}`
  const heading=content?`<button type="button" class="treeHeading treeToggle" title="${toggleLabel}" aria-expanded="${open}"${drop}>
   <span class="treeChevronSlot">${arrow}</span><span class="treeName">${label}</span></button>`:
   drop?`<button type="button" class="treeHeading treeTarget"${drop}>${gap}<span class="treeName">${label}</span></button>`:
   `<div class="treeHeading">${gap}<span class="treeName" title="${esc(name)}">${label}</span></div>`
  return `<li data-branch="${esc(key)}">${heading}
   ${content?`<ul ${open?'':'hidden'}>${content}</ul>`:''}</li>`
 }
 function taskBranch(task){
  taskCount++
  const key='todo:'+task.id,rows=files[key]
  const info=!rows?'读取失败':rows.length?rows.length+' 项资料':'暂无资料'
  return branch(key,icon('todo',18),task.name,attachments(key),info,todoBadge(task.status),false,dropZone(key))
 }
 function projectBranch(project,root=false){
  projectCount++
  const before=count,rows=tasksFor(project)
  const content=attachments(project.id)+rows.map(taskBranch).join('')
  const total=count-before
  const info=root?'':(rows.length?rows.length+' 条待办 · ':'')+(total?total+' 项资料':content?'0 项资料':'暂无资料')
  const descendants=projectChildren(project,projects).map(child=>projectBranch(child)).join('')
  return branch(project.id,logo(project,root?28:24),project.name,content+descendants,info,'',true,dropZone(project.id))
 }
 const html=projectBranch(parent,true)
 const summary=`${projectCount-1} 个子项目 · ${taskCount} 条待办 · ${count} 项资料`+(failed?'（部分读取失败）':'')
 return {html,summary}
}

function mountMaterialTree(panel,parent){
 const list=panel.querySelector('.treeList'),expand=panel.querySelector('.treeExpand')
 const branchStates=new Map()
 const closedToggle='.treeToggle[aria-expanded="false"]'
 const add=panel.querySelector('.addMaterials')
 const bar=panel.querySelector('.materialBar')
 const preview=document.createElement('div')
 preview.className='treeDragPreview'
 preview.hidden=true
 preview.setAttribute('aria-hidden','true')
 panel.append(preview)
 let generation=0,dropTarget,dragPoint,scrollFrame,suppressClick,previewSource,refreshAfterDrag=false,pasteTarget,pasteMarker
 let selectedFile
 function findFile(owner,id){
  return list.querySelector(`.treeFile[data-owner="${CSS.escape(owner)}"][data-file="${CSS.escape(id)}"]`)
 }
 function selectFile(file){
  if(selectedFile===file)return
  selectedFile?.setAttribute('aria-pressed','false')
  selectedFile=file
  selectedFile?.setAttribute('aria-pressed','true')
 }
 function openFile(file){
  if(!file||file.disabled||busy||panel.writing||$('#dialog'))return false
  const {owner,file:id}=file.dataset
  native('materials',owner,{op:'open',ids:[id]}).catch(report)
  return true
 }
 function markPasteTarget(){
  pasteMarker?.classList.remove('treePasteTarget')
  pasteMarker?.removeAttribute('aria-current')
  pasteMarker=null
  if(!pasteTarget)return
  const {to,anchor,atEnd}=pasteTarget,owner=CSS.escape(to)
  if(atEnd||anchor!==undefined){
   const slot=atEnd?'[data-after]':`[data-anchor="${CSS.escape(anchor)}"]`
   pasteMarker=list.querySelector(`.treePasteGap[data-paste-owner="${owner}"]${slot}`)
  }else pasteMarker=list.querySelector(`[data-drop-owner="${owner}"]`)
  pasteMarker?.classList.add('treePasteTarget')
  pasteMarker?.setAttribute('aria-current','location')
 }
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
  if(selectedFile?.closest('[hidden]'))selectFile(null)
  updateExpand()
  syncMaterialTarget()
 }
 list.onpointerdown=()=>{suppressClick=false}
 list.onclick=e=>{
  if(suppressClick&&e.detail)return
  const file=e.target.closest('.treeFile')
  selectFile(file?.disabled?null:file)
  if(file){
   if(!file.disabled)file.focus({preventScroll:true})
   return
  }
  const gap=e.target.closest('.treePasteGap')
  if(gap){
   const {pasteOwner:to,anchor}=gap.dataset
   pasteTarget=gap.hasAttribute('data-after')?{to,atEnd:true}:{to,anchor}
   markPasteTarget()
   gap.focus({preventScroll:true})
   return
  }
  const destination=e.target.closest('[data-drop-owner]')
  if(destination){
   pasteTarget={to:destination.dataset.dropOwner}
   markPasteTarget()
   destination.focus({preventScroll:true})
  }
  const button=e.target.closest('.treeToggle')
  if(button){
   toggle(button,button.getAttribute('aria-expanded')!=='true')
   updateExpand()
   syncMaterialTarget()
  }
 }
 list.ondblclick=e=>{
  if(!suppressClick)openFile(e.target.closest('.treeFile'))
 }
 function revealDestination(owner){
  for(let branch=list.querySelector(`[data-branch="${CSS.escape(owner)}"]`);branch;branch=branch.parentElement.closest('[data-branch]')){
   branchStates.set(branch.dataset.branch,true)
  }
 }
 function highlight(target){
  if(dropTarget?.row===target?.row&&dropTarget?.indicator===target?.indicator)return
  if(dropTarget)dropTarget.row.classList.remove(dropTarget.indicator)
  dropTarget=target
  if(dropTarget)dropTarget.row.classList.add(dropTarget.indicator)
 }
 panel.dragAt=(x,y)=>{
  if(busy||panel.writing||$('#dialog'))return null
  const file=document.elementFromPoint(x,y)?.closest('.treeFile[data-draggable="true"]')
  if(!file||!list.contains(file))return null
  suppressClick=true
  return {owner:file.dataset.owner,file:file.dataset.file}
 }
 panel.dropZones=()=>{
  const viewport=list.getBoundingClientRect(),zones=[]
  for(const row of list.querySelectorAll('.treeAttachment,[data-drop-owner]')){
   const rect=row.getBoundingClientRect()
   const top=Math.max(rect.top,viewport.top),bottom=Math.min(rect.bottom,viewport.bottom)
   const left=Math.max(rect.left,viewport.left),right=Math.min(rect.right,viewport.right)
   if(top>=bottom||left>=right)continue
   const file=row.classList.contains('treeAttachment')?row.firstElementChild:null
   const fileRect=file?.getBoundingClientRect()
   zones.push({rect:[left,top,right-left,bottom-top],to:file?.dataset.owner??row.dataset.dropOwner,
    ...(file?{anchor:file.dataset.file,middle:fileRect.top+fileRect.height/2}:{})})
  }
  if(list.querySelector(':scope > li > [data-drop-owner]')){
   const rect=bar.getBoundingClientRect()
   zones.push({rect:[rect.x,rect.y,rect.width,rect.height],to:parent.id})
  }
  return zones
 }
 function highlightAt({x,y,to,anchor,after,sourceOwner,sourceFile}){
  const row=document.elementFromPoint(x,y)?.closest('.treeAttachment,[data-drop-owner],.materialBar')
  if(!row||!panel.contains(row))return highlight(null)
  if(sourceFile!==undefined){
   if(row.classList.contains('treeAttachment')){
    const {owner,file}=row.firstElementChild.dataset
    if(owner===sourceOwner&&file===sourceFile)return highlight(null)
    const bounds=row.firstElementChild.getBoundingClientRect()
    return highlight({row,indicator:y>=bounds.top+bounds.height/2?'treeInsertAfter':'treeInsertBefore'})
   }
   const owner=row===bar?parent.id:row.dataset.dropOwner
   return highlight(owner===sourceOwner?null:{row,indicator:'treeDropTarget'})
  }
  if(!to)return highlight(null)
  if(anchor!==undefined){
   const file=row.firstElementChild
   if(!row.classList.contains('treeAttachment')||file.dataset.owner!==to||file.dataset.file!==anchor)return highlight(null)
  }else if((row===bar?parent.id:row.dataset.dropOwner)!==to)return highlight(null)
  highlight({row,indicator:anchor===undefined?'treeDropTarget':after?'treeInsertAfter':'treeInsertBefore'})
 }
 function movePreview({x,y,sequence,sourceOwner,sourceFile}){
  if(sourceFile===undefined){preview.hidden=true;return}
  if(previewSource!==sequence){
   const file=findFile(sourceOwner,sourceFile)
   if(!file)return
   preview.replaceChildren(file.firstElementChild.cloneNode(true),file.querySelector('bdi').cloneNode(true))
   previewSource=sequence
  }
  preview.hidden=false
  preview.style.left=Math.max(0,Math.min(x+12,innerWidth-preview.offsetWidth-8))+'px'
  preview.style.top=Math.max(0,Math.min(y+12,innerHeight-preview.offsetHeight-8))+'px'
 }
 function scrollOnDrag(){
  scrollFrame=null
  if(!dragPoint||!panel.isConnected)return
  const {x,y}=dragPoint,rect=list.getBoundingClientRect(),edge=28
  if(x<rect.left||x>=rect.right||y<rect.top||y>=rect.bottom)return
  const delta=Math.max(0,y-(rect.bottom-edge))-Math.max(0,rect.top+edge-y)
  if(!delta)return
  const previous=list.scrollTop
  list.scrollTop+=delta*.35
  if(list.scrollTop!==previous){
   if(dragPoint.sourceFile!==undefined)highlightAt(dragPoint)
   scrollFrame=requestAnimationFrame(scrollOnDrag)
  }
 }
 function clearDrag(){
  dragPoint=null
  if(scrollFrame!=null)cancelAnimationFrame(scrollFrame)
  scrollFrame=null
  preview.hidden=true
  highlight(null)
 }
 panel.treeDrag=data=>{
  if(!data.active){
   if(dragPoint&&dragPoint.sequence!==data.sequence)return
   clearDrag()
   if(refreshAfterDrag&&!panel.writing)panel.refresh()
   return
  }
  if(panel.writing)return
  dragPoint=data
  movePreview(data)
  highlightAt(data)
  if(scrollFrame==null)scrollFrame=requestAnimationFrame(scrollOnDrag)
 }
 list.onscroll=syncMaterialTarget
 function updateBar(){
  add.disabled=!!panel.writing
  return syncMaterialTarget()
 }
 panel.treeDropStart=()=>{
  panel.writing=true
  clearDrag()
  updateBar()
 }
 panel.treeDropFinish=async({to,message,error})=>{
  clearDrag()
  try{
   if(error)notify(error,true)
   else{revealDestination(to);notify(message)}
   await panel.refresh()
  }finally{
   panel.writing=false
   if(panel.isConnected)await updateBar()
  }
 }
 panel.refresh=async()=>{
  if(dragPoint){refreshAfterDrag=true;return}
  refreshAfterDrag=false
  const token=++generation
  try{
   const files=await native('materials',parent.id,{op:'tree'})
   if(!panel.isConnected||token!==generation)return
   if(dragPoint){refreshAfterDrag=true;return}
   const {html,summary}=materialTreeContents(parent,files,branchStates)
   const scroll=list.scrollTop
   const selection=selectedFile?.dataset,restoreFocus=selectedFile===document.activeElement
   list.innerHTML=html
   const file=selection&&findFile(selection.owner,selection.file)
   selectFile(file&&!file.disabled&&!file.closest('[hidden]')?file:null)
   if(restoreFocus)selectedFile?.focus({preventScroll:true})
   list.scrollTop=scroll
   panel.querySelector('.materialCount').textContent=summary
   updateExpand()
   markPasteTarget()
   await syncMaterialTarget()
  }catch(error){
   if(!panel.isConnected||token!==generation)return
   panel.querySelector('.materialCount').textContent='无法读取资料'
   report(error)
  }
 }
 async function pasteIntoTree(){
  const {to,anchor}=pasteTarget??{to:parent.id}
  const name=list.querySelector(`[data-drop-owner="${CSS.escape(to)}"] bdi`)?.textContent
  await native('materials',parent.id,{op:'pasteInTree',to,...(anchor!==undefined?{anchor}:{})})
  if(panel.isConnected){
   revealDestination(to)
   notify(name?`已粘贴到「${name}」`:'已粘贴资料')
  }
 }
 mountMaterialImports(panel,{updateBar,reveal:()=>revealDestination(parent.id),paste:pasteIntoTree})
 panel.handleKey=(key,cmd)=>{
  if(cmd&&key==='v'){
   panel.importFiles('paste').catch(report)
   return true
  }
  if(busy||panel.writing||$('#dialog'))return false
  if(cmd&&key==='c'&&selectedFile){
   const {owner,file}=selectedFile.dataset
   native('materials',owner,{op:'copy',ids:[file]}).catch(report)
   return true
  }
  if(!cmd&&key==='Enter'&&list.contains(document.activeElement))return openFile(document.activeElement.closest('.treeFile'))
  return false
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
function activeMaterialPanel(){
 return $('.materials,.materialTree')
}
function materialTarget(panel=activeMaterialPanel()){
 return $('#dialog')?$('#dialog.materialDialog'):panel
}
function materialKeysEnabled(){
 return !document.activeElement?.closest('input,textarea,select,[contenteditable]')&&window.getSelection().isCollapsed
}
function syncMaterialTarget(){
 const panel=activeMaterialPanel(),target=materialTarget(panel),rect=target?.getBoundingClientRect()
 return native('materialTarget',panel?.dataset.owner,{batch:target?.dataset.batch||'',keys:!!rect&&materialKeysEnabled(),
  tree:panel?.classList.contains('materialTree')??false,treeWriting:!!panel?.writing,zones:(target===panel?panel?.dropZones?.():null)??[],
  rect:rect?[rect.x,rect.y,rect.width,rect.height]:null}).catch(report)
}
for(const type of ['focusin','focusout','selectionchange']){
 document.addEventListener(type,()=>{if(activeMaterialPanel())syncMaterialTarget()})
}
function materialDrag(state){
 const panel=activeMaterialPanel(),target=materialTarget(panel)
 if(!panel||!target)return
 const highlight=target.querySelector('.materialDrop')||target
 highlight.classList.toggle('dragging',state==='enter')
 if(state==='drop')panel.importFiles('drop').catch(report)
}

window.addEventListener?.('resize',()=>{if(activeMaterialPanel())syncMaterialTarget()})

function mountMaterialImports(panel,{updateBar,reveal=()=>{},paste}){
 const owner=panel.dataset.owner,label=owner.startsWith('todo:')?'待办':'项目'
 const request=(op,data={})=>native('materials',owner,{op,...data})
 const active=()=>panel.isConnected
 const add=panel.querySelector('.addMaterials')
 const observer=new ResizeObserver(syncMaterialTarget)
 const overlay=new MutationObserver(()=>{
  if(!panel.isConnected){observer.disconnect();overlay.disconnect()}
  syncMaterialTarget()
 })
 overlay.observe($('#root'),{childList:true})
 overlay.observe($('main'),{childList:true})
 syncMaterialTarget()
 observer.observe(panel.querySelector('.materialBar'))
 observer.observe(panel)
 overlay.observe($('#overlay'),{childList:true})
 panel.importFiles=async source=>{
  if(!active()||busy||panel.writing)return
  const modal=$('.materialDialog')
  if(modal)return modal.collect(source)
  panel.writing=true
  updateBar()
  try{
   if(source==='paste'&&paste)return await paste()
   const result=await request(source)
   if(active()){
    reveal()
    const moved=source==='drop'&&result?.moved!==0
    if(result?.moved&&result?.copied)notify(`已移动 ${result.moved} 项、复制 ${result.copied} 项资料`)
    else notify((moved?'已移动到':'已复制到')+label)
   }
  }finally{
   panel.writing=false
   if(active()){
    updateBar()
    await panel.refresh()
   }
  }
 }
 panel.openAddDialog=add.onclick=()=>{
  if(panel.writing)return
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
    reveal()
    setWorking(false)
    dismiss()
    panel.focus({preventScroll:true})
    notify('已添加 '+entries.length+' 项资料')
   }catch(error){report(error)}
   finally{
    setWorking(false)
    submit.textContent='确认'
    if(active())panel.refresh().catch(report)
   }
  }
  renderPending()
  pick.focus({preventScroll:true})
 }
}

function mountMaterials(){
 const panel=$('.materials'),list=panel.querySelector('.materialList')
 const owner=panel.dataset.owner
 const label=owner.startsWith('todo:')?'待办':'项目'
 const request=(op,data={})=>native('materials',owner,{op,...data})
 const active=()=>panel.isConnected
 let rows=[],selected=new Set(),anchor,column=0,ascending=true,generation=0
 let batchMode=false,menuOpen=false
 const batchButton=panel.querySelector('.batchMaterials'),cancelBatch=panel.querySelector('.cancelBatch')
 const deleteSelected=panel.querySelector('.deleteSelected'),selectAll=panel.querySelector('.selectAllMaterials')
 const add=panel.querySelector('.addMaterials')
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
  panel.querySelector('.materialCount').textContent=panel.writing?'正在添加…':
   batchMode?'已选 '+selected.size+' 项':rows.length+' 项资料'
  batchButton.hidden=batchMode||!rows.length
  batchButton.disabled=!!panel.writing
  add.hidden=batchMode
  cancelBatch.hidden=deleteSelected.hidden=selectAll.hidden=!batchMode
  deleteSelected.disabled=!selected.size||panel.writing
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
  if(!active()||busy||panel.writing||menuOpen||$('#dialog'))return []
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
 mountMaterialImports(panel,{updateBar})
 draw()
 refresh().catch(report)
}

function materialKey(event,key,cmd){
 const panel=activeMaterialPanel()
 if(!panel||!materialTarget(panel)||event.target.closest('input,textarea,select,[contenteditable]')||
    (key==='c'&&!window.getSelection().isCollapsed))return false
 if(panel.handleKey(key,cmd)){event.preventDefault();return true}
 return false
}
for(const [type,key] of [['copy','c'],['paste','v']]){
 document.addEventListener(type,e=>{if(!busy&&e.isTrusted)materialKey(e,key,true)})
}
window.addEventListener?.('focus',()=>activeMaterialPanel()?.refresh().catch(report))
