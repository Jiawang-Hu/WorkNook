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
 rows.find(p=>!p.parentKey&&projectKey(p)===r.parentKey):undefined
const projectChildren=(r,rows=projectRecords())=>r.parentKey?[]:rows.filter(p=>p.parentKey===projectKey(r))
const projectPath=(r,rows=projectRecords())=>[projectParent(r,rows)?.name,r.name].filter(Boolean).join(' / ')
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
 const parent=projectParent(r)
 if(parent)collapsedProjects.delete(projectKey(parent))
}

// Keep the two destinations visible even when one is empty. Searches only
// show groups containing a match. Never reorder the stored records.
function projectGroups(rows,query='',filter=''){
 const groups=projectOwners.filter(owner=>!filter||owner===filter).map(owner=>({owner,entries:[]}))
 const matches=r=>!query||[r.name,projectHost(r)].some(value=>value?.toLowerCase().includes(query))
 for(const r of rows){
  if(projectParent(r,rows))continue
  const group=groups.find(g=>g.owner===projectOwner(r))
  if(!group)continue
  const matched=matches(r)
  const children=projectChildren(r,rows).filter(child=>matched||matches(child))
  if(!matched&&!children.length)continue
  group.entries.push({r,context:!matched},...children.map(child=>({r:child,parent:r})))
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
  const roots=entries.filter(entry=>!entry.parent)
  const rows=roots.map(root=>{
   const children=entries.filter(entry=>entry.parent===root.r)
   return branch(root,children.map(child=>branch(child)).join(''))
  }).join('')
  const title=owner+'项目'
  const heading=`${icon(ownerIcon(owner),18,'ownerIcon')}<strong>${title}</strong><span class="projectCount">${roots.length}</span>`
  const add=button('new','plus','新建'+title,'',17,`data-id="${owner}"`)
  return collapsibleGroup('project',owner,heading,add,rows||'<p class="emptyGroup">暂无项目</p>',searching)
 }).join('')
}
function projectDetail(r){
 const owner=projectOwner(r)
 const parent=projectParent(r)
 const breadcrumb=parent?` / <button class="link" data-act="select" data-id="${esc(parent.id)}" title="查看父项目资料">${esc(parent.name)}</button>`:''
 const site=r.url?detailField('globe','项目网址',`<button class="link" data-act="open" title="在 WorkNook 中打开"><bdi dir="ltr">${esc(r.url)}</bdi></button>`,button('copy','copy','复制网址','',18,'data-key="url"')):''
 const note=r.note?detailField('note','备注',`<div class="note">${esc(r.note)}</div>`):''
 return `<div class="projectDetail">
  <section class="sheet projectOverview">
   <div class="heading">${logo(r,60)}
    <div class="projectTitle"><h1 title="${esc(r.name)}">${esc(r.name)}</h1>
     <div class="ownerLabel">${icon(ownerIcon(owner),16)}<span>${owner}项目${breadcrumb}</span></div>
    </div>
    <div class="actions">
     <button class="${site?'outline':'primary'}" data-act="edit">${icon('edit',16)}编辑项目</button>
     ${site?`<button class="primary" data-act="open" title="在 WorkNook 中打开网站">访问网站${icon('open',16)}</button>`:''}
    </div>
   </div>
   ${site||note?`<div class="projectFields">${site}${note}</div>`:''}
  </section>
  ${projectChildren(r).length?materialTreePanel():materialPanel(r.id,r.materials?.length)}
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
 ${parent?`<div class="control projectParentField">所属项目<div class="parentProjectName">${icon(ownerIcon(owner),16)}<span>${owner}项目 / ${esc(parent.name)}</span></div></div>`:''}
 ${input('url','域名或网址（选填）',r?.url,'example.com','spellcheck="false" autocapitalize="none"',null)}
 <label class="control">备注（选填）<textarea id="note" maxlength="20000" placeholder="记录项目用途或其他说明">${esc(r?.note)}</textarea></label>`
}
