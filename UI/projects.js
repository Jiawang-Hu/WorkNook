'use strict'

const projectOwners=['个人','公司']
const ownerIcon=owner=>owner==='公司'?'office':'user'
const projectOwner=r=>projectOwners.includes(r.user)?r.user:projectOwners[0]
// Browser IDs may change on URL edits. Use the stable material directory key for relationships.
const projectKey=r=>r.materialFolder||r.id
const projectRecords=()=>db?.items?.filter(r=>r.type==='project')||[]
function insertProject(project){
 assignProjectIcons([...projectRecords(),project])
 db.items.unshift(project)
}
const projectParent=(r,rows=projectRecords())=>r.parentKey?
 rows.find(p=>p!==r&&projectKey(p)===r.parentKey):undefined
const projectChildren=(r,rows=projectRecords())=>rows.filter(p=>p!==r&&p.parentKey===projectKey(r))
function projectAncestors(r,rows=projectRecords()){
 const ancestors=[],seen=new Set([r])
 for(let parent=projectParent(r,rows);parent&&!seen.has(parent);parent=projectParent(parent,rows)){
  seen.add(parent)
  ancestors.push(parent)
 }
 return ancestors
}
function projectDescendants(r,rows=projectRecords()){
 const branch=[r],seen=new Set(branch)
 for(const project of branch){
  for(const child of projectChildren(project,rows)){
   if(seen.has(child))continue
   branch.push(child)
   seen.add(child)
  }
 }
 return branch.slice(1)
}
const projectPath=(r,rows=projectRecords())=>[...projectAncestors(r,rows).reverse(),r].map(p=>p.name).filter(Boolean).join(' / ')
const collapsedProjects=new Set()
const expandedProjectTodos=new Set()

// Searching previews a match. Clearing it returns to the last explicit choice.
let projectBeforeSearch
function projectSelection(selected,searching,refresh){
 if(refresh)projectBeforeSearch=undefined
 if(searching){
  projectBeforeSearch??=selected
  return selected
 }
 const target=projectBeforeSearch??selected
 projectBeforeSearch=undefined
 return target
}
function rememberProjectChoice(r){
 if(projectBeforeSearch!==undefined)projectBeforeSearch=r.id
 collapsedGroups.project.delete(projectOwner(r))
 for(const parent of projectAncestors(r))collapsedProjects.delete(projectKey(parent))
}

// Keep the two destinations visible even when one is empty. Searches only
// show groups containing a match. Never reorder the stored records.
function projectGroups(rows,query='',filter=''){
 const groups=projectOwners.filter(owner=>!filter||owner===filter).map(owner=>({owner,entries:[]}))
 const matches=r=>!query||[r.name,projectHost(r)].some(value=>value?.toLowerCase().includes(query))
 const children=new Map(), keys=new Set(rows.map(projectKey))
 for(const r of rows){
  if(!r.parentKey||r.parentKey===projectKey(r)||!keys.has(r.parentKey))continue
  if(!children.has(r.parentKey))children.set(r.parentKey,[])
  children.get(r.parentKey).push(r)
 }
 function collect(entries,r,parent,inheritedMatch){
  const matched=inheritedMatch||matches(r), index=entries.length
  entries.push({r,parent,context:!matched})
  for(const child of children.get(projectKey(r))||[])collect(entries,child,r,matched)
  if(!matched&&entries.length===index+1)entries.pop()
 }
 for(const r of rows){
  if(r.parentKey&&r.parentKey!==projectKey(r)&&keys.has(r.parentKey))continue
  const group=groups.find(g=>g.owner===projectOwner(r))
  if(group)collect(group.entries,r,undefined,false)
 }
 return query?groups.filter(group=>group.entries.length):groups
}

function projectHost(r){
 if(!r.url)return ''
 try{return new URL(r.url).host}catch{return ''}
}
function projectRow(r,selected,toggle='',count=0,tasksOpen=false){
 const host=projectHost(r)
 const hint=[r.name,host].filter(Boolean).join(' · ')
 const label=esc(`展开或收起「${r.name}」的 ${count} 条待办`)
 const badge=count?`<button type="button" class="projectTodoCount" data-act="toggleProjectTodos"
   data-id="${esc(projectKey(r))}" aria-expanded="${tasksOpen}" title="${label}" aria-label="${label}">${count}</button>`:''
 return `<div class="actionRow"${count?` style="--todo-digits:${String(count).length}"`:''}>
  ${toggle}
  <button class="item ${selected?'selected':''}" data-act="select" data-id="${esc(r.id)}" title="${esc(hint)}" aria-pressed="${selected}">
   ${logo(r,32)}
   <span class="truncate"><b>${esc(r.name)}</b>${host?`<small>${esc(host)}</small>`:''}</span>
  </button>
  ${rowMore(r.id,hint)}
  ${badge}
 </div>`
}
function projectTodoRow(task){
 const id=esc(task.id),title=esc(task.name)
 return `<div class="projectTodo">
  <button type="button" class="projectTodoName" data-act="todoMaterials" data-id="${id}" title="查看待办资料 · ${title} · ${todoStates[task.status]}" aria-pressed="false">
   ${icon(todoStateIcons[task.status],17,'todoStateIcon '+esc(task.status))}<bdi>${title}</bdi>${todoBadge(task.status)}
  </button>
  ${button('projectTodo','open','前往待办事项 · '+task.name,'',16,`data-id="${id}"`)}
 </div>`
}
function tasksByProject(){
 const tasks=new Map()
 for(const task of db.todos||[]){
  if(!task.projectKey)continue
  if(!tasks.has(task.projectKey))tasks.set(task.projectKey,[])
  tasks.get(task.projectKey).push(task)
 }
 return tasks
}
function projectList(groups,selected,searching){
 const tasks=tasksByProject()
 function branch({r,context},children=''){
  const key=projectKey(r)
  const todos=tasks.get(key)||[]
  if(!children&&!todos.length)return projectRow(r,r.id===selected)
  const open=searching||!collapsedProjects.has(key)
  const tasksOpen=!context&&expandedProjectTodos.has(key)
  const toggle=button(children?'toggleProject':'toggleProjectTodos','down',
   '展开或收起「'+r.name+'」的'+(children?'子项目':'待办'),'projectBranchToggle',16,
   `data-id="${esc(key)}" aria-expanded="${children?open:tasksOpen}"`)
  return `<div class="projectBranch">
   ${projectRow(r,r.id===selected,toggle,todos.length,tasksOpen)}
   ${todos.length?`<div class="projectChildren projectTasks" ${tasksOpen?'':'hidden'}>${context?'':todos.map(projectTodoRow).join('')}</div>`:''}
   ${children?`<div class="projectChildren" ${open?'':'hidden'}>${children}</div>`:''}
  </div>`
 }
 return groups.map(({owner,entries})=>{
  const branches=new Map()
  for(const entry of entries){
   if(!branches.has(entry.parent))branches.set(entry.parent,[])
   branches.get(entry.parent).push(entry)
  }
  const roots=branches.get(undefined)||[]
  const renderBranch=entry=>branch(entry,(branches.get(entry.r)||[]).map(renderBranch).join(''))
  const rows=roots.map(renderBranch).join('')
  const title=owner+'项目'
  const heading=`${icon(ownerIcon(owner),18,'ownerIcon')}<strong>${title}</strong><span class="projectCount">${roots.length}</span>`
  const add=button('new','plus','新建'+title,'',17,`data-id="${owner}"`)
  return collapsibleGroup('project',owner,heading,add,rows||'<p class="emptyGroup">暂无项目</p>',searching)
 }).join('')
}
function projectDetail(r){
 const owner=projectOwner(r)
 const ancestors=projectAncestors(r).reverse()
 const breadcrumb=ancestors.map(parent=>
  ` / <button class="link" data-act="select" data-id="${esc(parent.id)}" title="查看父项目资料">${esc(parent.name)}</button>`).join('')
 const site=r.url?detailField('globe','项目网址',`<button class="link" data-act="open" title="在 WorkNook 中打开"><bdi dir="ltr">${esc(r.url)}</bdi></button>`,button('copy','copy','复制网址','',18,'data-key="url"')):''
 const note=r.note?detailField('note','备注',`<div class="note">${esc(r.note)}</div>`):''
 return `<div class="projectDetail">
  <section class="sheet projectOverview">
   <div class="heading">${logo(r,60)}
    <div class="projectTitle"><h1 title="${esc(r.name)}">${esc(r.name)}</h1>
     <div class="ownerLabel">${icon(ownerIcon(owner),16)}<span>${owner}项目${breadcrumb}</span></div>
    </div>
    <div class="actions">
     <button class="outline" data-act="newProjectTodo">${icon('plus',16)}新建待办</button>
     <button class="${site?'outline':'primary'}" data-act="edit">${icon('edit',16)}编辑项目</button>
     ${site?`<button class="primary" data-act="open" title="在 WorkNook 中打开网站">访问网站${icon('open',16)}</button>`:''}
    </div>
   </div>
   ${site||note?`<div class="projectFields">${site}${note}</div>`:''}
  </section>
  ${!ancestors.length&&projectChildren(r).length?materialTreePanel(r.id):materialPanel(r.id,r.materials?.length)}
 </div>`
}

function projectOwnerChoices(owner){
 return projectOwners.map(value=>`<label>
  <input type="radio" name="owner" value="${value}" ${owner===value?'checked':''}>
  <span>${icon(ownerIcon(value),16)}${value}</span>
 </label>`).join('')
}
function projectInputs(r,owner,parent){
 const name=input('name',parent?'子项目名称':'项目名称',r?.name,'输入项目名称','required')
 return `<div class="pair">
  ${name}
  ${parent?'':`
  <div class="control ownerField"><span id="ownerLabel">归属</span>
   <div class="ownerChoices" role="radiogroup" aria-labelledby="ownerLabel">${projectOwnerChoices(owner)}</div>
  </div>`}
 </div>
 ${parent?`<div class="control projectParentField">所属项目<div class="parentProjectName">${icon(ownerIcon(owner),16)}<span>${owner}项目 / ${esc(projectPath(parent))}</span></div></div>`:''}
 ${input('url','域名或网址（选填）',r?.url,'example.com','spellcheck="false" autocapitalize="none"',null)}
 <label class="control">备注（选填）<textarea id="note" maxlength="20000" placeholder="记录项目用途或其他说明">${esc(r?.note)}</textarea></label>`
}

function editProject(r,{owner='',parent}={}){
 if(r)parent=projectParent(r)
 const group=parent?projectOwner(parent):r?projectOwner(r):owner||$('#filter')?.value||projectOwners[0]
 const title=parent?(r?'编辑子项目':'添加子项目'):r?'编辑项目':'新建项目'
 const remove=r?'<button class="red" type="button" data-act="delete">移除</button>':''
 dialog(title,projectInputs(r,group,parent),'saveProject',r?'保存':'创建',remove)
 if(parent)$('#dialog').dataset.parentKey=projectKey(parent)
 formItem=r
}

async function saveProject(r){
 const {parentKey}=$('#dialog').dataset
 const parent=parentKey&&todoProject(parentKey)
 if(parentKey&&!parent)return notify('所属项目已不存在',true)
 const user=parent?projectOwner(parent):$('input[name=owner]:checked').value
 const name=$('#name').value.trim()
 if(!name)return notify('请填写必填项',true)
 let url
 try{url=checkedURL($('#url').value)}
 catch{return notify('请填写有效的网址',true)}
 const resetProfile=r&&url!==r.url
 const value={...r,id:r&&!resetProfile?r.id:uuid(),type:'project',name,user,url,
  note:$('#note').value.trim(),dedicated:true,updated:Date.now()}
 if(parent)value.parentKey=parentKey
 if(resetProfile)value.materialFolder=projectKey(r)
 if(!r)value.color=projectRecords().length%palette.length
 if(!await commit(()=>{
  if(r)db.items[db.items.findIndex(item=>item.id===r.id)]=value
  else insertProject(value)
  if(r&&projectOwner(r)!==user)
   for(const child of projectDescendants(value))child.user=user
 }))return
 if(resetProfile){
  tabGroups.delete(r.id)
  await native('remove',r.id)
 }
 if(section==='todo'){
  revealTodoProject(value)
  return
 }
 if(!r||r.id===selection.project)selection.project=value.id
 await render()
}
