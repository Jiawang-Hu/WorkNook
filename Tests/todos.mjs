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
 assert.notEqual(project.id,'account')
 assert.equal(library.items.length,4)
 assert.doesNotMatch(ctx.todoProjectOptions(),/dummy|文档/)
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
 assert.deepEqual(Array.from(groups,g=>g.id),['personal','work'])
 assert.notEqual(groups[0].title,groups[1].title)
 assert.equal(counts.done,1)
 assert.equal(counts[''],3)
 assert.match(ctx.todoListGroup(groups[1],false,false),/&lt;img&gt;/)
 assert.match(ctx.todoRemovalNotice(projects[1]),/2 条待办/)
 ctx.detachTodos(projects[1])
 assert.deepEqual(rows.map(r=>r.projectKey),['','personal',''])
 assert.equal(ctx.todoGroups(rows,labels,'','','','status').groups.length,2)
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
 fields['#dialog.todoEditor']={dataset:{id:''},elements:{status:{value:'doing'}}}
 fields['#todoName']={value:'任务'}
 fields['#todoNote']={value:'说明'}
 fields['#todoProject']={value:'新项目',dataset:{key:''}}
 await ctx.saveTodo()
 assert.equal(writes.length,1)
 const payload=JSON.parse(writes[0].value)
 assert.equal(payload.todos[0].projectKey,payload.items[0].id)
 assert.equal(payload.items[0].name,'新项目')
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(db)',ctx)),before)
 assert.equal(fields['#todoNote'].value,'说明')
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
