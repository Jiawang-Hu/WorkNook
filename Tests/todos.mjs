import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

function fixture(){
 const projects=[
  {type:'project',name:'博客',id:'personal',user:'个人'},
  {type:'project',name:'博客',id:'work-new',materialFolder:'work',user:'公司'},
  {type:'project',name:'API',id:'api',user:'公司'}
 ]
 const library={items:[...projects,{type:'account',id:'account',name:'文档',pass:'dummy'}]}
 const fields={},writes=[]
 const ctx=vm.createContext({
  URL,crypto,library,document:{addEventListener(){},querySelector:s=>fields[s]},
  window:{webkit:{messageHandlers:{desktop:{postMessage:msg=>{
   if(msg.action==='load')return new Promise(()=>{})
   writes.push(msg)
   return Promise.reject(Error('simulated failed write'))
  }}}}}
 })
 for(const file of ['icons','projects','todos','app']){
  vm.runInContext(readFileSync(new URL('../UI/'+file+'.js',import.meta.url),'utf8'),ctx)
 }
 vm.runInContext("db=library; section='todo'; notify=()=>{}",ctx)
 return {ctx,projects,library,fields,writes}
}

test('only projects match, unique names are reused and duplicate names require an explicit choice',()=>{
 const {ctx,projects,library}=fixture()
 assert.equal(ctx.resolveTodoProject('api',''),projects[2])
 assert.equal(ctx.resolveTodoProject('博客','work'),projects[1])
 assert.throws(()=>ctx.resolveTodoProject('博客',''),/同名项目/)
 assert.equal(ctx.resolveTodoProject('',''),null)
 const project=ctx.resolveTodoProject('文档','')
 assert.equal(project.type,'project')
 assert.equal(project.user,'个人')
 assert.equal(ctx.resolveTodoProject('公司新项目','','公司').user,'公司')
 assert.equal(ctx.resolveTodoProject('api','','个人'),projects[2])
 assert.notEqual(project.id,'account')
 assert.equal(library.items.length,4)
 assert.doesNotMatch(ctx.todoProjectOptions(),/dummy|文档/)
})

test('the picker filters partial names, paths and domains without resolving a partial name automatically',()=>{
 const {ctx,projects}=fixture()
 const child={type:'project',id:'portal',name:'门户端',parentKey:'work',user:'公司',url:'https://portal.example.test/'}
 projects.push(child)
 const labels=ctx.todoProjectLabels(projects)
 const matches=query=>Array.from(ctx.todoPickerMatches([null,...projects],labels,query),p=>p?.id)
 assert.deepEqual(matches('博客'),['personal','work-new','portal'])
 assert.deepEqual(matches('门户'),['portal'])
 assert.deepEqual(matches('portal.example'),['portal'])
 assert.deepEqual(matches('不存在'),[])
 assert.deepEqual(matches(''),[undefined,'personal','work-new','api','portal'])
 assert.equal(ctx.resolveTodoProject('AP','').name,'AP')
})

test('unlinked group actions include missing legacy associations and status rows have individual menus',async()=>{
 const {ctx,library,fields,writes}=fixture()
 library.todos=[
  {id:'pending',name:'未关联',projectKey:'',status:'pending'},
  {id:'missing',name:'旧项目',projectKey:'missing',status:'done'},
  {id:'legacy',name:'旧待办',status:'doing'},
  {id:'linked',name:'关联',projectKey:'api',status:'pending'}
 ]
 const before=structuredClone(library)
 const labels=ctx.todoProjectLabels(library.items.filter(p=>p.type==='project'))
 const unlinked=ctx.todoGroups(library.todos,labels,'','','','project').groups.find(g=>g.id==='')
 assert.match(ctx.todoListGroup(unlinked,false,false),/data-id=""[^>]*data-menu="todoGroup"/)
 const statuses=ctx.todoGroups(library.todos,labels,'','','','status')
 const html=ctx.todoListGroup(statuses.groups[0],true,false)
 assert.equal((html.match(/data-act="rowMore"/g)||[]).length,2)
 assert.doesNotMatch(html,/data-menu="todoGroup"/)
 fields['#dialog.todoTransfer']={dataset:{sourceKey:''},elements:{}}
 fields['#todoProject']={value:'API',dataset:{key:'api'}}
 await ctx.transferProjectTodos()
 assert.deepEqual(JSON.parse(writes[0].value).todos.map(t=>t.projectKey),['api','api','api','api'])
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(db)',ctx)),before)
 fields['#dialog']={dataset:{sourceKey:''}}
 await ctx.removeProjectTodos()
 assert.deepEqual(JSON.parse(writes[1].value).todos.map(t=>t.id),['linked'])
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(db)',ctx)),before)
})

test('duplicate projects stay separate across status filters and project removal',()=>{
 const {ctx,projects,library}=fixture()
 const labels=ctx.todoProjectLabels(projects)
 const rows=library.todos=[
  {id:'1',projectKey:'work',name:'<img>',status:'doing'},
  {id:'2',projectKey:'personal',name:'同步',status:'doing'},
  {id:'3',projectKey:'work',name:'整理',status:'done'}
 ]
 const {groups,counts}=ctx.todoGroups(rows,labels,'','','doing','status')
 assert.deepEqual(Array.from(groups,g=>g.id),['personal','work','api'])
 assert.notEqual(groups[0].title,groups[1].title)
 assert.equal(counts.done,1)
 assert.equal(counts[''],3)
 assert.match(ctx.todoListGroup(groups[1],false,false),/&lt;img&gt;/)
 assert.match(ctx.todoRemovalNotice(projects[1]),/2 条待办/)
 ctx.detachTodos(projects[1])
 assert.deepEqual(rows.map(r=>r.projectKey),['','personal',''])
 assert.equal(ctx.todoGroups(rows,labels,'','','','status').groups.length,2)
})

test('project grouping keeps empty projects available for creating their first todo',()=>{
 const {ctx,projects,library}=fixture()
 const child={type:'project',id:'portal',name:'门户端',parentKey:'work',user:'公司'}
 library.items.push(child)
 const labels=ctx.todoProjectLabels([...projects,child])
 const {groups,counts}=ctx.todoGroups([],labels,'','','','project')
 assert.deepEqual(Array.from(groups,g=>g.id),['personal','work','api','portal'])
 assert.deepEqual({...counts},{'':0,pending:0,doing:0,done:0})
 const html=ctx.todoListGroup(groups[3],false,false)
 assert.match(html,/博客 \/ 门户端/)
 assert.match(html,/class="projectCount">0<\/span>/)
 assert.match(html,/data-act="newProjectTodo"[^>]+data-id="portal"/)
 assert.match(html,/data-act="rowMore"[^>]+data-id="portal"[^>]+data-menu="todoGroup"/)
 assert.doesNotMatch(html,/data-act="toggleGroup"/)
 const rows=[
  {id:'api-1',projectKey:'api',name:'接口验收',status:'done'},
  {id:'api-2',projectKey:'api',name:'接口文档',status:'doing'},
  {id:'personal-1',projectKey:'personal',name:'任务甲',status:'done'},
  {id:'personal-2',projectKey:'personal',name:'任务乙',status:'done'},
  {id:'work-1',projectKey:'work',name:'接口部署',status:'pending'}
 ]
 const groupIds=(query,status='')=>Array.from(ctx.todoGroups(rows,labels,query,'',status,'project').groups,g=>g.id)
 assert.deepEqual(groupIds(''),['personal','api','work','portal'])
 assert.deepEqual(groupIds('','pending'),['work','personal','api','portal'])
 assert.deepEqual(groupIds('接口'),['api','work'])
 const filtered=ctx.todoGroups(rows,labels,'','api','pending','project').groups
 assert.equal(filtered.length,1)
 assert.equal(filtered[0].entries.length,0)
 assert.match(ctx.todoListGroup(filtered[0],false,false),/data-menu="todoGroup"/)
})

test('project branches use stable keys and separate the file and jump actions',()=>{
 const {ctx,projects,library}=fixture()
 const child={type:'project',id:'portal',name:'门户端',parentKey:'work',user:'公司'}
 library.items.push(child)
 library.todos=[
  {id:'task-"',projectKey:'work',name:'<任务>',status:'pending'},
  {id:'done',projectKey:'work',name:'归档',status:'done'},
  {id:'personal',projectKey:'personal',name:'个人任务',status:'pending'},
  {id:'child',projectKey:'portal',name:'子项目任务',status:'doing'},
  {id:'legacy',name:'旧待办',status:'pending'}
 ]
 const tree=(rows,query='')=>ctx.projectList(ctx.projectGroups(rows,query),'',!!query)
 const html=tree([projects[1]])
 const counts=html=>Array.from(html.matchAll(/class="projectTodoCount"[^>]*data-id="([^"]+)"[^>]*>(\d+)<\/button>/g),m=>[m[1],Number(m[2])])
 assert.deepEqual(counts(html),[['work',2]])
 assert.match(html,/projectBranchToggle[^>]*aria-expanded="false"/)
 assert.match(html,/class="projectChildren projectTasks" hidden/)
 assert.deepEqual(counts(tree([projects[1],child])),[['work',2],['portal',1]])
 vm.runInContext('expandedProjectTodos.add("work")',ctx)
 assert.doesNotMatch(tree([projects[1]]),/class="projectChildren projectTasks" hidden/)
 assert.match(html,/data-act="todoMaterials" data-id="task-&quot;"/)
 assert.match(html,/data-act="projectTodo"[^>]*data-id="task-&quot;"/)
 assert.match(html,/<bdi>&lt;任务&gt;<\/bdi>.*todoBadge pending">待办/)
 assert.match(html,/<bdi>归档<\/bdi>.*todoBadge done">已完成/)
 assert.doesNotMatch(html,/个人任务|子项目任务|旧待办/)
 const subtree=tree([...projects,child],'门户端')
 assert.match(subtree,/class="projectChildren projectTasks" hidden/)
 assert.match(subtree,/<bdi>子项目任务<\/bdi>.*todoBadge doing">进行中/)
 assert.doesNotMatch(subtree,/个人任务|归档|旧待办/)
 assert.doesNotMatch(tree([projects[2]]),/toggleProject|projectTodo/)
 library.todos[0].projectKey='api'
 assert.deepEqual(counts(tree([projects[1],projects[2]])),[['work',1],['api',1]])
 assert.doesNotMatch(tree([projects[1]]),/task-&quot;/)
 assert.match(tree([projects[2]]),/task-&quot;/)
})

test('todo details guide users to project files or to linking a missing project',()=>{
 const {ctx,fields}=fixture()
 fields.main={}
 fields['.todoSheet .todoChoices']={}
 const task={id:'task',name:'整理',projectKey:'work',status:'doing'}
 ctx.showTodo(task)
 assert.match(fields.main.innerHTML,/data-act="todoProject"/)
 assert.match(fields.main.innerHTML,/状态[\s\S]*待办资料[\s\S]*data-act="openTodoMaterials"[\s\S]*查看资料[\s\S]*data-act="addTodoMaterials"[\s\S]*添加资料[\s\S]*任务描述/)
 for(const projectKey of ['',undefined,'missing']){
  ctx.showTodo({...task,projectKey})
  assert.doesNotMatch(fields.main.innerHTML,/data-act="(todoProject|openTodoMaterials|addTodoMaterials)"/)
  assert.match(fields.main.innerHTML,/待办资料[\s\S]*data-act="edit">关联项目/)
 }
})

test('search matches task names and counts without matching notes or project labels',()=>{
 const {ctx}=fixture()
 const labels=new Map([['test','我的测试GPT'],['codex','Codex'],['other','1']])
 const rows=[
  {id:'1',projectKey:'other',name:'得到的',status:'pending'},
  {id:'2',projectKey:'other',name:'的',status:'done'},
  {id:'3',projectKey:'test',name:'等等',status:'doing'},
  {id:'4',projectKey:'codex',name:'1等等',note:'待完成的工作',status:'pending'},
  {id:'5',projectKey:'codex',name:'Codex Task',status:'doing'}
 ]
 const result=(query,filter='',status='',grouping='project')=>ctx.todoGroups(rows,labels,query,filter,status,grouping)
 const ids=result=>Array.from(result.groups.flatMap(g=>g.entries),({r})=>r.id)
 for(const grouping of ['project','status']){
  const matched=result('的','','',grouping)
  assert.deepEqual(ids(matched),['1','2'])
  assert.deepEqual({...matched.counts},{'':2,pending:1,doing:0,done:1})
  assert.deepEqual(ids(result('的','','done',grouping)),['2'])
 }
 assert.deepEqual(ids(result('的','test')),[])
 assert.deepEqual(ids(result('','test')),['3'])
 assert.deepEqual(ids(result('codex')),['5'])
 assert.deepEqual(ids(result('的','other')),['1','2'])
})

test('tasks are ordered by status within projects and kept together by project within statuses',()=>{
 const {ctx,projects}=fixture()
 const labels=ctx.todoProjectLabels(projects)
 const rows=[
  {id:'work-done-1',projectKey:'work',status:'done'},
  {id:'personal-done',projectKey:'personal',status:'done'},
  {id:'work-doing',projectKey:'work',status:'doing'},
  {id:'missing-done',projectKey:'missing',status:'done'},
  {id:'work-done-2',projectKey:'work',status:'done'},
  {id:'work-pending',projectKey:'work',status:'pending'},
  {id:'unlinked-done',projectKey:'',status:'done'}
 ]
 const original=structuredClone(rows)
 const groupIds=(grouping,id,status='')=>{
  const {groups}=ctx.todoGroups(rows,labels,'','',status,grouping)
  return Array.from(groups.find(g=>g.id===id).entries,({r})=>r.id)
 }
 assert.deepEqual(groupIds('project','work'),['work-pending','work-doing','work-done-1','work-done-2'])
 assert.deepEqual(groupIds('status','done'),['personal-done','work-done-1','work-done-2','missing-done','unlinked-done'])
 assert.deepEqual(groupIds('status','work','done'),['work-done-1','work-done-2'])
 assert.deepEqual(rows,original)
 rows[5].status='done'
 assert.deepEqual(groupIds('project','work'),['work-doing','work-done-1','work-done-2','work-pending'])
 assert.deepEqual(groupIds('status','done'),['personal-done','work-done-1','work-done-2','work-pending','missing-done','unlinked-done'])
})

test('failed save rolls back both the task and its project on a legacy library',async()=>{
 const {ctx,library,fields,writes}=fixture()
 const before=structuredClone(library)
 fields['#dialog.todoEditor']={dataset:{id:''},elements:{status:{value:'doing'},owner:{value:'公司'}}}
 fields['#todoName']={value:'任务'}
 fields['#todoNote']={value:'说明'}
 fields['#todoProject']={value:'新项目',dataset:{key:''}}
 await ctx.saveTodo()
 assert.equal(writes.length,1)
 const payload=JSON.parse(writes[0].value)
 assert.equal(payload.todos[0].projectKey,payload.items[0].id)
 assert.equal(payload.items[0].name,'新项目')
 assert.equal(payload.items[0].user,'公司')
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(db)',ctx)),before)
 assert.equal(fields['#todoNote'].value,'说明')
})

test('bulk transfer and removal include every status of the exact project and roll back together',async()=>{
 const {ctx,library,fields,writes}=fixture()
 const child={type:'project',id:'portal',name:'门户端',parentKey:'work',user:'公司'}
 library.items.push(child)
 library.todos=[
  {id:'pending',name:'待办',projectKey:'work',status:'pending'},
  {id:'done',name:'完成',projectKey:'work',status:'done'},
  {id:'child',name:'门户',projectKey:'portal',status:'doing'},
  {id:'personal',name:'个人',projectKey:'personal',status:'pending'}
 ]
 const before=structuredClone(library)
 assert.equal(ctx.todoProjectLabels(library.items.filter(p=>p.type==='project')).get('portal'),'博客 / 门户端')
 fields['#dialog.todoTransfer']={dataset:{sourceKey:'work'},elements:{owner:{value:'公司'}}}
 fields['#todoProject']={value:'新目标',dataset:{key:''}}
 await ctx.transferProjectTodos()
 const transferred=JSON.parse(writes[0].value)
 const target=transferred.items[0]
 assert.equal(target.user,'公司')
 assert.deepEqual(transferred.todos.map(t=>t.projectKey),[target.id,target.id,'portal','personal'])
 assert.deepEqual(transferred.todos.map(t=>t.status),['pending','done','doing','pending'])
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(db)',ctx)),before)
 fields['#todoProject']={value:'博客',dataset:{key:'work'}}
 await ctx.transferProjectTodos()
 assert.equal(writes.length,1)
 fields['#dialog']={dataset:{sourceKey:'work'}}
 await ctx.removeProjectTodos()
 const removed=JSON.parse(writes[1].value)
 assert.deepEqual(removed.todos.map(t=>t.id),['child','personal'])
 assert.deepEqual(removed.items,before.items)
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(db)',ctx)),before)
})

test('detail status changes roll back the stored status and the selected capsule on a failed save',async()=>{
 const {ctx,library,writes}=fixture()
 library.todos=[{id:'todo',name:'任务',projectKey:'api',status:'pending',updated:1}]
 const previous={}
 const choices={
  setAttribute(){},removeAttribute(){},
  querySelector(selector){
   assert.equal(selector,'input[value="pending"]')
   return previous
  }
 }
 await ctx.changeTodoStatus('todo','doing',choices)
 assert.equal(JSON.parse(writes[0].value).todos[0].status,'doing')
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(db.todos)',ctx)),
  [{id:'todo',name:'任务',projectKey:'api',status:'pending',updated:1}])
 assert.equal(previous.checked,true)
})
