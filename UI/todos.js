'use strict'

const todoStates={pending:'待办',doing:'进行中',done:'已完成'}
const todoStateIcons={pending:'clock',doing:'activity',done:'todo'}
const todoGroupingModes={project:'按项目',status:'按状态'}
let todoStatus='',todoGrouping='project'

// The browser ID changes on URL edits. The material directory key survives them.
const projectKey=p=>p.materialFolder||p.id
const todoProjects=()=>db.items.filter(p=>p.type==='project')
const todoProject=key=>todoProjects().find(p=>projectKey(p)===key)
const todoNameKey=name=>name.trim().normalize().toLowerCase()
function todoRemovalNotice(project){
 const count=db.todos?.filter(t=>t.projectKey===projectKey(project)).length
 return count?`关联的 ${count} 条待办将保留在「未关联项目」中。`:''
}
function detachTodos(project){
 for(const t of db.todos||[])if(t.projectKey===projectKey(project))t.projectKey=''
}
function todoProjectLabels(projects){
 const groups=new Map()
 for(const p of projects){
  const key=todoNameKey(p.name)
  if(!groups.has(key))groups.set(key,[])
  groups.get(key).push(p)
 }
 const labels=new Map()
 for(const group of groups.values())group.forEach((p,i)=>{
  const suffix=group.length>1?' · '+[projectOwner(p),projectHost(p),i+1].filter(Boolean).join(' · '):''
  labels.set(projectKey(p),p.name+suffix)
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
 for(const [id,title] of titles)groups.set(id,{id,title,entries:[]})
 for(const r of rows){
  const key=labels.has(r.projectKey)?r.projectKey:''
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
 return {byStatus,counts,groups:[...groups.values()].filter(g=>g.entries.length)}
}
function todoBadge(status){
 return `<span class="todoBadge ${esc(status)}">${todoStates[status]}</span>`
}
function todoProjectMark(project,size=24){
 return project?logo(project,size):`<span class="logo todoUnlinked" style="--logo-size:${size}px">${icon('folder',16)}</span>`
}
function todoListGroup({id,title,entries},byStatus,searching){
 const mark=byStatus?icon(todoStateIcons[id],20,'todoStateIcon '+id):todoProjectMark(todoProject(id),24)
 const heading=`${mark}<strong title="${esc(title)}">${esc(title)}</strong>
  <span class="projectCount">${entries.length}</span>`
 const add=button('new','plus','新建待办 · '+title,'',18,`data-id="${esc(id)}"`)
 const rows=entries.map(({r,project})=>{
  const selected=r.id===selection.todo
  return `<button class="item ${byStatus?'withProject':''} ${selected?'selected':''}" data-act="select" data-id="${esc(r.id)}" aria-pressed="${selected}" title="${esc(r.name)}">
   ${byStatus?todoProjectMark(todoProject(r.projectKey),28):''}
   <span class="truncate"><b>${esc(r.name)}</b>${byStatus?`<small>${esc(project)}</small>`:''}</span>
   ${byStatus?'':todoBadge(r.status)}
  </button>`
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
 const active=groups.find(g=>g.entries.some(({r})=>r.id===selection.todo))
 if(!active)selection.todo=groups[0]?.entries[0].r.id
 if(groups.length)collapsedGroups.todo.delete((active||groups[0]).id)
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
function showTodo(r){
 const hiding=hideBrowser()
 const project=todoProject(r?.projectKey)
 const link=project?`<button class="todoLink" data-act="todoProject" title="前往项目详情">${todoProjectMark(project,24)}<span>${esc(project.name)}</span>${icon('open',17)}</button>`:'<span class="dim">未关联项目</span>'
 $('main').innerHTML=r?`<section class="sheet detail todoSheet">
  <div class="heading">${icon('todo',30)}<h1>${esc(r.name)}</h1><div class="tools">${button('delete','trash','删除待办')}</div></div>
  ${detailField('project','关联项目',link)}
  ${detailField('activity','状态',todoChoices(r.status,'todoDetailStatus'))}
  ${detailField('note','任务描述',r.note?`<div class="note">${esc(r.note)}</div>`:'')}
  <div class="actions"><button class="primary" data-act="edit">${icon('edit',18)}编辑待办</button></div>
 </section>`:`<div class="sheet welcome"><div class="emptyIcon">${icon('todo',34)}</div>
  <h1>${items().length?'暂无匹配的待办':'还没有待办事项'}</h1>
  <p>${items().length?'试试调整搜索或筛选条件。':'创建待办并关联项目，随时跟进任务进度。'}</p>
  <button class="primary" data-act="new">${icon('plus')}新建待办</button></div>`
 if(r){
  const choices=$('.todoSheet .todoChoices')
  choices.onchange=e=>changeTodoStatus(r.id,e.target.value,choices)
 }
 return hiding
}
function mountTodoPicker(form,project){
 const picker=form.querySelector('.todoPicker'),input=$('#todoProject'),trigger=$('#todoPickerButton')
 const menu=$('#todoProjectMenu'),hint=$('#todoHint')
 const projects=todoProjects(),labels=todoProjectLabels(projects)
 const rows=[null,...projects]
 let selected=project||null,active=-1
 const keyOf=p=>p?projectKey(p):''
 menu.innerHTML=rows.map((p,i)=>{
  const label=p?labels.get(projectKey(p)):'未关联项目'
  return `<div role="option" id="todoOption${i}" data-key="${esc(keyOf(p))}" title="${esc(label)}">
   ${todoProjectMark(p,22)}<span>${esc(label)}</span>${icon('check',18,'choiceCheck')}</div>`
 }).join('')+(projects.length?'':'<p>暂无项目，输入名称即可新建</p>')
 const options=Array.from(menu.querySelectorAll('[role=option]'))
 function sync(){
  input.dataset.key=keyOf(selected)
  options.forEach((option,i)=>option.setAttribute('aria-selected',String(rows[i]===selected)))
  const label=labels.get(input.dataset.key)
  hint.textContent=label&&label!==input.value?label:'直接输入新项目名称，保存时自动创建。'
 }
 function highlight(index){
  options[active]?.classList.remove('active')
  active=index
  const option=options[index]
  if(!option){input.removeAttribute('aria-activedescendant');return}
  option.classList.add('active')
  input.setAttribute('aria-activedescendant',option.id)
  option.scrollIntoView({block:'nearest'})
 }
 function expand(open){
  menu.hidden=!open
  for(const el of [input,trigger])el.setAttribute('aria-expanded',String(open))
  highlight(-1)
  if(open){
   menu.scrollTop=0
   options[rows.indexOf(selected)]?.scrollIntoView({block:'nearest'})
  }
 }
 function choose(index){
  selected=rows[index]
  input.value=selected?.name||''
  sync()
  expand(false)
  input.focus()
 }
 trigger.onmousedown=e=>e.preventDefault()
 trigger.onclick=()=>{input.focus();expand(menu.hidden)}
 input.onclick=()=>expand(true)
 input.oninput=()=>{
  const name=todoNameKey(input.value)
  const matches=projects.filter(p=>todoNameKey(p.name)===name)
  selected=!name?null:matches.length===1?matches[0]:undefined
  sync()
  expand(false)
  if(matches.length>1)hint.textContent='有多个同名项目，请点「选择已有项目」指定一个。'
 }
 menu.onmousedown=e=>{if(e.target.closest('[role=option]'))e.preventDefault()}
 menu.onclick=e=>{
  const option=e.target.closest('[role=option]')
  if(option)choose(options.indexOf(option))
 }
 menu.onpointermove=()=>{if(active!==-1)highlight(-1)}
 picker.onfocusout=e=>{if(!picker.contains(e.relatedTarget))expand(false)}
 form.onpointerdown=e=>{if(!picker.contains(e.target))expand(false)}
 picker.onkeydown=e=>{
  if(e.isComposing)return
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   const down=e.key==='ArrowDown'
   input.focus()
   if(menu.hidden)expand(true)
   const start=active<0?rows.indexOf(selected):active
   highlight(start<0?(down?0:rows.length-1):(start+(down?1:-1)+rows.length)%rows.length)
  }else if(e.key==='Escape'&&!menu.hidden)expand(false)
  else if(e.key==='Enter'&&!menu.hidden&&active>=0)choose(active)
  else if(e.key==='Tab'){expand(false);return}
  else return
  e.preventDefault()
  e.stopPropagation()
 }
 sync()
}
function editTodo(r,group){
 const byStatus=!todoStatus&&todoGrouping==='status'
 const key=byStatus?$('#filter').value:group??$('#filter').value
 const project=todoProject(r?r.projectKey:key)
 const status=r?.status||todoStatus||(byStatus&&group)||'pending'
 const fields=`<div class="field"><label for="todoName" class="label">${icon('edit')}任务名称</label>
   <input id="todoName" placeholder="输入任务名称" maxlength="240" required value="${esc(r?.name)}"></div>
  <div class="field todoAssignment"><label for="todoProject" class="label">${icon('project')}关联项目</label>
   <div class="value"><div class="todoPicker">
    <input id="todoProject" maxlength="240" placeholder="选择或输入项目名称" value="${esc(project?.name)}"
     role="combobox" aria-expanded="false" aria-controls="todoProjectMenu" aria-describedby="todoHint" autocomplete="off">
    <button type="button" id="todoPickerButton" aria-haspopup="listbox" aria-expanded="false" aria-controls="todoProjectMenu">选择已有项目${icon('down',18)}</button>
    <div id="todoProjectMenu" role="listbox" aria-label="已有项目" hidden></div>
   </div><small id="todoHint"></small></div></div>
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
 mountTodoPicker(form,project)
}
function resolveTodoProject(name,key){
 if(!name)return null
 const projects=todoProjects()
 const matches=projects.filter(p=>todoNameKey(p.name)===todoNameKey(name))
 const selected=matches.find(p=>projectKey(p)===key)
 if(selected)return selected
 if(matches.length>1)throw Error('有多个同名项目，请从下拉菜单选择')
 return matches[0]||{id:uuid(),type:'project',name,user:projectOwners[0],url:'',note:'',
  dedicated:true,color:projects.length%palette.length,updated:Date.now()}
}
async function saveTodo(){
 const form=$('#dialog.todoEditor')
 const name=$('#todoName').value.trim()
 if(!name)return notify('请填写任务名称',true)
 const project=resolveTodoProject($('#todoProject').value.trim(),$('#todoProject').dataset.key)
 const value={id:form.dataset.id||uuid(),name,projectKey:project?projectKey(project):'',
  status:form.elements.status.value,note:$('#todoNote').value.trim(),updated:Date.now()}
 if(await commit(()=>{
  if(project&&!db.items.includes(project))db.items.unshift(project)
  db.todos??=[]
  if(form.dataset.id)db.todos[db.todos.findIndex(t=>t.id===form.dataset.id)]=value
  else db.todos.unshift(value)
 })){
  selection.todo=value.id
  if(todoStatus&&todoStatus!==value.status)todoStatus=''
  const filter=$('#filter')
  const previous=filter.value
  filter.innerHTML='<option value="">全部项目</option>'+todoProjectOptions()
  if(previous===value.projectKey)filter.value=previous
  const query=searchQuery()
  if(query&&!value.name.toLowerCase().includes(query))$('#q').value=''
  list({refresh:true})
 }
}
async function changeTodoStatus(id,status,choices){
 const r=items().find(t=>t.id===id)
 if(!r||!Object.hasOwn(todoStates,status))return
 const reset=()=>{choices.querySelector(`input[value="${r.status}"]`).checked=true}
 if(busy||r.status===status){reset();return}
 const previous=r.status
 choices.setAttribute('aria-busy','true')
 const saved=await commit(()=>{
  r.status=status
  r.updated=Date.now()
 },{keepDialog:true})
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
 dialog('删除待办',`<p class="hint">确认删除「${esc(r.name)}」？关联的项目和资料会保留。</p>`,'deleteTodo','删除')
 if(editor)$('#dialog').onDismiss=()=>{
  $('#dialog').replaceWith(editor)
  $('#todoName').focus()
 }
}
async function removeTodo(r){
 if(await commit(()=>{db.todos=db.todos.filter(t=>t.id!==r.id)})){
  if(!db.todos.length)todoStatus=''
  list({refresh:true})
 }
}
