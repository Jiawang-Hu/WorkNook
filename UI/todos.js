'use strict'

const todoStates={pending:'待办',doing:'进行中',done:'已完成'}
const todoStateIcons={pending:'clock',doing:'activity',done:'todo'}
const todoGroupingModes={project:'按项目',status:'按状态'}
let todoStatus='',todoGrouping='project'

const todoProjects=projectRecords
const todoProject=key=>todoProjects().find(p=>projectKey(p)===key)
const todoNameKey=name=>name.trim().normalize().toLowerCase()
function projectTodos(key){
 const rows=db.todos||[]
 if(key)return rows.filter(t=>t.projectKey===key)
 const keys=new Set(todoProjects().map(projectKey))
 return rows.filter(t=>!keys.has(t.projectKey))
}
function todoRemovalNotice(project){
 const count=projectTodos(projectKey(project)).length
 return count?`关联的 ${count} 条待办将保留在「未关联项目」中。`:''
}
function detachTodos(project){
 for(const t of db.todos||[])if(t.projectKey===projectKey(project))t.projectKey=''
}
function todoProjectLabels(projects){
 const groups=new Map()
 for(const p of projects){
  const key=todoNameKey(projectPath(p,projects))
  if(!groups.has(key))groups.set(key,[])
  groups.get(key).push(p)
 }
 const labels=new Map()
 for(const group of groups.values())group.forEach((p,i)=>{
  const suffix=group.length>1?' · '+[projectOwner(p),projectHost(p),i+1].filter(Boolean).join(' · '):''
  labels.set(projectKey(p),projectPath(p,projects)+suffix)
 })
 return labels
}
function todoProjectOptions(){
 return [...todoProjectLabels(todoProjects())].map(([key,label])=>
  `<option value="${esc(key)}">${esc(label)}</option>`).join('')
}
function todoToolbar(){
 return `<div class="todoTabs" role="group" aria-label="筛选待办状态">
  ${Object.entries({'':'全部',...todoStates}).map(([id,label])=>
   `<button data-act="todoStatus" data-id="${id}">${label}<span></span></button>`).join('')}
 </div>
 <div class="todoGroupBy">
  <span>分组方式</span>
  <div class="todoGroupingControl">
   <button id="todoGrouping" type="button" aria-label="分组方式" aria-haspopup="menu" aria-expanded="false" aria-controls="todoGroupingMenu">
    <span></span>${icon('down',16)}
   </button>
   <div id="todoGroupingMenu" role="menu" aria-label="分组方式" hidden>
    ${Object.entries(todoGroupingModes).map(([id,label])=>`<button type="button" role="menuitemradio" tabindex="-1" data-mode="${id}">
     ${icon(id==='project'?'project':'activity',17)}${label}${icon('check',16,'choiceCheck')}</button>`).join('')}
   </div>
  </div>
 </div>`
}
function closeTodoGrouping(){
 const trigger=$('#todoGrouping')
 if(!trigger)return
 trigger.setAttribute('aria-expanded','false')
 $('#todoGroupingMenu').hidden=true
}
function mountTodoGrouping(){
 const control=$('.todoGroupingControl'),trigger=$('#todoGrouping'),menu=$('#todoGroupingMenu')
 const options=Array.from(menu.querySelectorAll('button'))
 function open(){
  menu.hidden=false
  trigger.setAttribute('aria-expanded','true')
  options.find(option=>option.dataset.mode===todoGrouping).focus()
 }
 function close(){
  trigger.focus()
  closeTodoGrouping()
 }
 control.onmousedown=e=>{if(e.target.closest('button'))e.preventDefault()}
 trigger.onclick=()=>menu.hidden?open():close()
 menu.onclick=e=>{
  const option=e.target.closest('button')
  if(!option)return
  todoGrouping=option.dataset.mode
  close()
  list()
 }
 control.onfocusout=e=>{if(!control.contains(e.relatedTarget))closeTodoGrouping()}
 control.onkeydown=e=>{
  if(e.key==='Escape'&&!menu.hidden)close()
  else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   if(menu.hidden)open()
   else{
    const index=options.indexOf(document.activeElement)
    options[(index+options.length+(e.key==='ArrowDown'?1:-1))%options.length].focus()
   }
  }else if(e.key==='Tab'&&!menu.hidden){close();return}
  else if(e.key==='Home'||e.key==='End'){
   if(menu.hidden)return
   options[e.key==='Home'?0:options.length-1].focus()
  }else return
  e.preventDefault()
  e.stopPropagation()
 }
}
function syncTodoGrouping(){
 $('.todoGroupBy').hidden=!!todoStatus
 $('#todoGrouping span').textContent=todoGroupingModes[todoGrouping]
 $('#todoGrouping').setAttribute('aria-label','分组方式 · '+todoGroupingModes[todoGrouping])
 for(const option of $$('#todoGroupingMenu button')){
  option.setAttribute('aria-checked',String(option.dataset.mode===todoGrouping))
 }
}
function todoGroups(rows,labels,query,filter,status,grouping){
 const byStatus=!status&&grouping==='status'
 const counts={'':0,pending:0,doing:0,done:0}
 const groups=new Map()
 const titles=byStatus?Object.entries(todoStates):[...labels,['','未关联项目']]
 for(const [id,title] of titles)groups.set(id,{id,title,entries:[],total:0})
 for(const r of rows){
  const key=labels.has(r.projectKey)?r.projectKey:''
  if(!byStatus)groups.get(key).total++
  if(filter&&key!==filter)continue
  const project=labels.get(key)||'未关联项目'
  if(query&&!r.name.toLowerCase().includes(query))continue
  counts['']++
  counts[r.status]++
  if(!status||status===r.status)groups.get(byStatus?r.status:key).entries.push({r,project})
 }
 const order=new Map((byStatus?[...labels.keys(),'']:Object.keys(todoStates)).map((id,i)=>[id,i]))
 const rank=({r})=>byStatus?(order.get(r.projectKey)??order.get('')):order.get(r.status)
 for(const group of groups.values())group.entries.sort((a,b)=>rank(a)-rank(b))
 const showEmptyProjects=!byStatus&&!query
 const visibleGroups=[...groups.values()].filter(g=>
  g.entries.length||(showEmptyProjects&&g.id&&(!filter||g.id===filter)))
 if(!byStatus)visibleGroups.sort((a,b)=>b.entries.length-a.entries.length)
 return {byStatus,counts,groups:visibleGroups}
}
function todoBadge(status){
 return `<span class="todoBadge ${esc(status)}">${todoStates[status]}</span>`
}
function todoProjectMark(project,size=24){
 return project?logo(project,size):`<span class="logo todoUnlinked" style="--logo-size:${size}px">${icon('folder',16)}</span>`
}
function todoListGroup({id,title,entries,total},byStatus,searching){
 const mark=byStatus?icon(todoStateIcons[id],20,'todoStateIcon '+id):todoProjectMark(todoProject(id),24)
 const heading=`${mark}<strong title="${esc(title)}">${esc(title)}</strong>
  <span class="projectCount">${entries.length}</span>`
 const add=button(!byStatus&&id?'newProjectTodo':'new','plus','新建待办 · '+title,'',18,`data-id="${esc(id)}"`)+
  (!byStatus&&(id||total)?rowMore(id,title,true):'')
 const rows=entries.map(({r,project})=>{
  const selected=r.id===selection.todo
  const row=`<button class="item ${byStatus?'withProject':''} ${selected?'selected':''}" data-act="select" data-id="${esc(r.id)}" aria-pressed="${selected}" title="${esc(r.name)}">
   ${byStatus?todoProjectMark(todoProject(r.projectKey),28):''}
   <span class="truncate"><b>${esc(r.name)}</b>${byStatus?`<small>${esc(project)}</small>`:''}</span>
   ${byStatus?'':todoBadge(r.status)}
  </button>`
  return byStatus?`<div class="actionRow">${row}${rowMore(r.id,r.name)}</div>`:row
 }).join('')
 return collapsibleGroup('todo',id,heading,add,rows,searching)
}
function listTodos(query,filter,keepDetail=false){
 closeTodoGrouping()
 syncTodoGrouping()
 const selected=selection.todo
 const {groups,counts,byStatus}=todoGroups(items(),todoProjectLabels(todoProjects()),query,filter,todoStatus,todoGrouping)
 for(const tab of $$('.todoTabs button')){
  tab.setAttribute('aria-pressed',String(tab.dataset.id===todoStatus))
  tab.querySelector('span').textContent=counts[tab.dataset.id]
  tab.title=(todoStates[tab.dataset.id]||'全部')+' · '+counts[tab.dataset.id]
 }
 const active=groups.find(g=>g.entries.some(({r})=>r.id===selected))
 const selectedGroup=active||groups.find(g=>g.entries.length)
 if(!active)selection.todo=selectedGroup?.entries[0].r.id
 if(selectedGroup)collapsedGroups.todo.delete(selectedGroup.id)
 $('.entries').innerHTML=groups.map(g=>todoListGroup(g,byStatus,!!(query||filter))).join('')||
  (query||filter?noMatches(!query&&!!filter):`<p class="none">${todoStatus?'该状态下暂无事项':'暂无待办事项'}</p>`)
 if(keepDetail&&selected===selection.todo){
  $('.entries .selected')?.scrollIntoView({block:'nearest'})
  return
 }
 return show()
}
function todoChoices(status,name='status'){
 const choices=Object.entries(todoStates).map(([id,label])=>`<label>
  <input type="radio" name="${name}" value="${id}" ${id===status?'checked':''}>
  <span>${icon(todoStateIcons[id],17)}${label}</span></label>`).join('')
 return `<div class="todoChoices" role="radiogroup" aria-label="状态">${choices}</div>`
}
function todoDetail(r){
 const project=todoProject(r.projectKey)
 const link=project?`<button class="todoLink" data-act="todoProject" title="前往项目详情">${todoProjectMark(project,24)}<span>${esc(projectPath(project))}</span>${icon('open',17)}</button>`:'<span class="dim">未关联项目</span>'
 const projectField=detailField('project','关联项目',link)
 const note=detailField('note','任务描述',r.note?`<div class="note">${esc(r.note)}</div>`:'')
 const title=`${icon('todo',30)}<h1 title="${esc(r.name)}">${esc(r.name)}</h1>`
 if(section==='project')return `<div class="projectDetail">
  <section class="sheet projectOverview todoSheet">
   <div class="heading">${title}${todoBadge(r.status)}</div>
   <div class="projectFields">${projectField}${r.note?note:''}</div>
  </section>
  ${materialPanel('todo:'+r.id)}
 </div>`
 const materials=project?`<div class="todoFileActions">
   <button data-act="openTodoMaterials" title="在项目管理中查看待办资料">${icon('eye',18)}查看资料</button>
   <button data-act="addTodoMaterials" title="在项目管理中添加待办资料">${icon('plus',18)}添加资料</button>
  </div>`:'<button class="link" data-act="edit">关联项目</button>后可查看或添加资料'
 return `<section class="sheet detail todoSheet">
  <div class="heading">${title}<div class="tools">${button('delete','trash','删除待办')}</div></div>
  ${projectField}
  ${detailField('activity','状态',todoChoices(r.status,'todoDetailStatus'))}
  ${detailField('folder','待办资料',materials)}
  ${note}
  <div class="actions"><button class="primary" data-act="edit">${icon('edit',18)}编辑待办</button></div>
 </section>`
}
function showTodo(r){
 const hiding=hideBrowser()
 $('main').innerHTML=r?todoDetail(r):`<div class="sheet welcome"><div class="emptyIcon">${icon('todo',34)}</div>
  <h1>${items().length?'暂无匹配的待办':'还没有待办事项'}</h1>
  <p>${items().length?'试试调整搜索或筛选条件。':'创建待办并关联项目，随时跟进任务进度。'}</p>
  <button class="primary" data-act="new">${icon('plus')}新建待办</button></div>`
 if(r&&section==='project')mountMaterials()
 else if(r){
  const choices=$('.todoSheet .todoChoices')
  choices.onchange=e=>changeTodoStatus(r.id,e.target.value,choices)
 }
 return hiding
}
function todoAssignment(project,label='关联项目',required=false){
 return `<div class="field todoAssignment"><label for="todoProject" class="label">${icon('project')}${label}</label>
  <div class="value"><div class="todoPicker">
   <input id="todoProject" maxlength="240" placeholder="选择或输入项目名称" value="${esc(project?.name)}" ${required?'required':''}
    role="combobox" aria-expanded="false" aria-controls="todoProjectMenu" aria-describedby="todoHint" autocomplete="off">
   <button type="button" class="pickerButton" id="todoPickerButton" aria-haspopup="listbox" aria-expanded="false" aria-controls="todoProjectMenu">选择已有项目${icon('down',18)}</button>
   <div class="pickerMenu" id="todoProjectMenu" role="listbox" aria-label="已有项目" hidden></div>
  </div>
  <div class="todoOwner" hidden><span id="todoOwnerLabel">项目归属</span>
   <div class="ownerChoices" role="radiogroup" aria-labelledby="todoOwnerLabel">${projectOwnerChoices(projectOwners[0])}</div>
  </div><small id="todoHint"></small></div></div>`
}
function todoPickerMatches(rows,labels,query){
 if(!query)return rows
 return rows.filter(p=>p&&[p.name,labels.get(projectKey(p)),projectHost(p)].some(value=>value&&todoNameKey(value).includes(query)))
}
function mountTodoPicker(form,project,sourceKey=null){
 const picker=form.querySelector('.todoPicker'),input=$('#todoProject')
 const hint=$('#todoHint'),owner=form.querySelector('.todoOwner')
 const projects=todoProjects(),labels=todoProjectLabels(projects)
 const rows=sourceKey!==null?projects.filter(p=>projectKey(p)!==sourceKey):[null,...projects]
 let selected=project||null
 const keyOf=p=>p?projectKey(p):''
 function sync(){
  input.dataset.key=keyOf(selected)
  const name=todoNameKey(input.value)
  const matches=name?projects.filter(p=>todoNameKey(p.name)===name):[]
  owner.hidden=!name||!!matches.length
  const label=labels.get(input.dataset.key)
  hint.textContent=selected?(keyOf(selected)===sourceKey?'请选择其他项目。':
   label!==input.value?label:projectOwner(selected)+'项目'):
   matches.length>1?'有多个同名项目，请点「选择已有项目」指定一个。':'直接输入新项目名称，保存时自动创建。'
 }
 mountSearchPicker(picker,{
  selected:()=>selected,
  search:query=>todoPickerMatches(rows,labels,todoNameKey(query)),
  option:p=>{
   const title=p?labels.get(projectKey(p)):'未关联项目'
   return {key:keyOf(p),title,content:todoProjectMark(p,22)+`<span>${esc(title)}</span>`}
  },
  empty:rows.some(Boolean)?'':'暂无可选项目，输入名称即可新建',
  onInput(){
   const name=todoNameKey(input.value)
   const matches=projects.filter(p=>todoNameKey(p.name)===name)
   selected=!name?null:matches.length===1?matches[0]:undefined
   sync()
  },
  onChoose(p){
   selected=p
   input.value=p?.name||''
   sync()
  }
 })
 sync()
}
function editTodo(r,group,{project:fixedProject}={}){
 const byStatus=!todoStatus&&todoGrouping==='status'
 const groupKey=byStatus?undefined:group
 const project=fixedProject||todoProject(r?r.projectKey:groupKey??$('#filter').value)
 const status=r?.status||(section==='todo'&&(todoStatus||(byStatus&&group)))||'pending'
 const assignment=fixedProject?detailField('project','所属项目',
  `<bdi>${esc(todoProjectLabels(todoProjects()).get(projectKey(fixedProject)))}</bdi>`):todoAssignment(project)
 const fields=`<div class="field"><label for="todoName" class="label">${icon('edit')}任务名称</label>
   <input id="todoName" placeholder="输入任务名称" maxlength="240" required value="${esc(r?.name)}"></div>
  ${assignment}
  <div class="field"><span class="label">${icon('activity')}状态</span>
   ${todoChoices(status)}</div>
  <div class="field"><label for="todoNote" class="label">${icon('note')}任务描述</label>
   <textarea id="todoNote" maxlength="20000" placeholder="补充任务说明（选填）">${esc(r?.note)}</textarea></div>`
 const remove=r?`<button type="button" class="red" data-act="delete">${icon('trash',16)}删除待办</button>`:''
 dialog(r?'编辑待办':'新建待办',fields,'todoSave',r?'保存修改':'创建待办',remove,'todoEditor')
 const form=$('#dialog')
 form.autocomplete='off'
 form.querySelector('h2').insertAdjacentHTML('afterbegin',icon('todo',26))
 form.dataset.id=r?.id||''
 formItem=r
 if(fixedProject)form.dataset.projectKey=projectKey(fixedProject)
 else mountTodoPicker(form,project)
}
function resolveTodoProject(name,key,owner=projectOwners[0]){
 if(!name)return null
 const projects=todoProjects()
 const matches=projects.filter(p=>todoNameKey(p.name)===todoNameKey(name))
 const selected=matches.find(p=>projectKey(p)===key)
 if(selected)return selected
 if(matches.length>1)throw Error('有多个同名项目，请从下拉菜单选择')
 return matches[0]||{id:uuid(),type:'project',name,user:projectOwners.includes(owner)?owner:projectOwners[0],url:'',note:'',
  dedicated:true,color:projects.length%palette.length,updated:Date.now()}
}
function readTodoProject(form){
 const input=$('#todoProject')
 return resolveTodoProject(input.value.trim(),input.dataset.key,form.elements.owner?.value)
}
function refreshTodoProjectFilter(key){
 const filter=$('#filter')
 filter.innerHTML='<option value="">全部项目</option>'+todoProjectOptions()
 filter.value=key
}
function revealTodoProject(project){
 const key=projectKey(project)
 refreshTodoProjectFilter($('#filter').value?key:'')
 $('#q').value=''
 list()
 const add=$$('.todoGroup [data-act=newProjectTodo]').find(button=>button.dataset.id===key)
 add?.focus()
}
async function saveTodo(){
 const form=$('#dialog.todoEditor')
 const name=$('#todoName').value.trim()
 if(!name)return notify('请填写任务名称',true)
 const fixedKey=form.dataset.projectKey
 const project=fixedKey?todoProject(fixedKey):readTodoProject(form)
 if(fixedKey&&!project)return notify('所属项目已不存在',true)
 const value={id:form.dataset.id||uuid(),name,projectKey:project?projectKey(project):'',
  status:form.elements.status.value,note:$('#todoNote').value.trim(),updated:Date.now()}
 if(await commit(()=>{
  if(project&&!db.items.includes(project))insertProject(project)
  db.todos??=[]
  if(form.dataset.id)db.todos[db.todos.findIndex(t=>t.id===form.dataset.id)]=value
  else db.todos.unshift(value)
 })){
  selection.todo=value.id
  if(section==='project'&&fixedKey){
   selection.project=project.id
   const query=searchQuery()
   if(query){
    const visible=projectGroups(projectRecords(),query,$('#filter').value).flatMap(group=>group.entries)
    if(!visible.some(({r,context})=>r===project&&!context))$('#q').value=''
   }
   expandedProjectTodos.add(fixedKey)
   list({refresh:true,details:true})
   return
  }
  if(todoStatus&&todoStatus!==value.status)todoStatus=''
  refreshTodoProjectFilter($('#filter').value===value.projectKey?value.projectKey:'')
  const query=searchQuery()
  if(query&&!value.name.toLowerCase().includes(query))$('#q').value=''
  list({refresh:true})
 }
}
function todoGroupAction(key,action){
 const project=todoProject(key)
 if(key&&!project)return
 if(action==='addChild'){
  if(project)editProject(null,{parent:project})
  return
 }
 const count=projectTodos(key).length
 if(!count)return
 const name=esc(key?todoProjectLabels(todoProjects()).get(key):'未关联项目')
 if(action==='transfer'){
  dialog('转移全部待办',`<p class="hint todoGroupHint">将「${name}」的全部 ${count} 条待办转移到其他项目（包含所有状态）。</p>
   ${todoAssignment(null,'目标项目',true)}`,'todoTransfer','转移待办','','todoEditor todoTransfer')
  const form=$('#dialog')
  form.querySelector('h2').insertAdjacentHTML('afterbegin',icon('transfer',26))
  form.dataset.sourceKey=key
  mountTodoPicker(form,null,key)
 }else if(action==='delete'){
  dialog('删除全部待办',`<p class="hint">确认删除「${name}」${key?'关联的':'中的'}全部 ${count} 条待办（包含所有状态）？这些待办的资料文件夹将移到废纸篓，包括拖入的原件。${key?'项目和项目资料会保留。':''}</p>`,
   'deleteProjectTodos','删除全部待办')
  $('#dialog').dataset.sourceKey=key
 }
}
async function transferProjectTodos(){
 const form=$('#dialog.todoTransfer'),sourceKey=form.dataset.sourceKey
 if(sourceKey&&!todoProject(sourceKey))return notify('原项目已不存在',true)
 const target=readTodoProject(form)
 if(!target||projectKey(target)===sourceKey)return notify('请选择或输入其他项目',true)
 const tasks=projectTodos(sourceKey)
 if(!tasks.length)return notify('该项目暂无待办',true)
 const targetKey=projectKey(target),updated=Date.now()
 if(await commit(()=>{
  if(!db.items.includes(target))insertProject(target)
  for(const task of tasks){task.projectKey=targetKey;task.updated=updated}
 })){
  const previous=$('#filter').value
  refreshTodoProjectFilter(sourceKey&&previous===sourceKey?targetKey:previous)
  list({refresh:true})
  notify('已转移 '+tasks.length+' 条待办')
 }
}
async function removeProjectTodos(){
 const key=$('#dialog').dataset.sourceKey
 if(key&&!todoProject(key))return notify('原项目已不存在',true)
 const ids=new Set(projectTodos(key).map(t=>t.id))
 if(await commit(()=>{db.todos=db.todos.filter(t=>!ids.has(t.id))},{removeTodos:[...ids]})){
  if(!db.todos.length)todoStatus=''
  list({refresh:true})
  notify('已删除 '+ids.size+' 条待办')
 }
}
async function saveTaskStatus(id,status){
 const r=db.todos?.find(task=>task.id===id)
 if(busy||!r||r.status===status||!Object.hasOwn(todoStates,status))return false
 return commit(()=>{
  r.status=status
  r.updated=Date.now()
 },{keepDialog:true})
}
async function changeTodoStatus(id,status,choices){
 const r=items().find(t=>t.id===id)
 if(!r||!Object.hasOwn(todoStates,status))return
 const reset=()=>{choices.querySelector(`input[value="${r.status}"]`).checked=true}
 if(busy||r.status===status){reset();return}
 const previous=r.status
 choices.setAttribute('aria-busy','true')
 const saved=await saveTaskStatus(id,status)
 choices.removeAttribute('aria-busy')
 if(!saved){
  choices.querySelector(`input[value="${previous}"]`).checked=true
  return
 }
 if(!choices.isConnected)return
 if(todoStatus&&todoStatus!==status)todoStatus=''
 listTodos(searchQuery(),$('#filter').value,true)
}
function confirmTodoRemoval(r){
 const editor=$('#dialog.todoEditor')
 dialog('删除待办',`<p class="hint">确认删除「${esc(r.name)}」？该待办的资料文件夹将移到废纸篓，包括拖入的原件。关联的项目和项目资料会保留。</p>`,'deleteTodo','删除')
 formItem=r
 if(editor)$('#dialog').onDismiss=()=>{
  $('#dialog').replaceWith(editor)
  $('#todoName').focus()
 }
}
async function removeTodo(r){
 if(await commit(()=>{db.todos=db.todos.filter(t=>t.id!==r.id)},{removeTodos:[r.id]})){
  if(!db.todos.length)todoStatus=''
  list({refresh:true})
 }
}
