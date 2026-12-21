import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const ctx=vm.createContext({URL,document:{addEventListener(){}},window:{webkit:{messageHandlers:{
 desktop:{postMessage:()=>new Promise(()=>{})}
}}}})
for(const file of ['icons','projects','todos','materials','tabs','app']){
 vm.runInContext(readFileSync(new URL('../UI/'+file+'.js',import.meta.url),'utf8'),ctx)
}
vm.runInContext('db={items:[]}',ctx)
const {projectGroups,projectList,projectDetail,projectInputs}=ctx
const rows=[
 {type:'project',id:'a',name:'博客',user:'公司',url:'https://team.example.com/posts?id=3&lang=en'},
 {type:'project',id:'b',name:'博客',user:'个人',url:'https://blog.example.org/',note:'周记'},
 {type:'project',id:'c',name:'内部工具',user:'公司'}
]
const ids=groups=>Array.from(groups,g=>Array.from(g.entries,entry=>entry.r.id))

test('both groups start open in owner order and preserve the order within each group',()=>{
 const original=structuredClone(rows)
 const groups=projectGroups(rows)
 assert.deepEqual(ids(groups),[['b'],['a','c']])
 const html=projectList(groups,'a',false)
 assert.equal(html.match(/aria-expanded="true"/g).length,2)
 assert.equal(html.match(/aria-pressed="true"/g).length,1)
 assert.match(html,/新建个人项目/)
 assert.match(html,/新建公司项目/)
 assert.match(html,/team.example.com/)
 assert.doesNotMatch(html,/posts\?id/)
 assert.deepEqual(rows,original)
})

test('empty groups stay accessible while browsing and disappear in search',()=>{
 const group=projectGroups(rows.slice(0,1))
 assert.deepEqual(ids(group),[[],['a']])
 assert.match(projectList(group,'a',false),/暂无项目/)
 assert.deepEqual(ids(projectGroups(rows,'博客')),[['b'],['a']])
 assert.deepEqual(ids(projectGroups(rows,'博客','公司')),[['a']])
 assert.deepEqual(ids(projectGroups(rows,'公司项目')),[])
 assert.deepEqual(ids(projectGroups(rows,'周记')),[])
 assert.deepEqual(ids(projectGroups(rows,'posts?id')),[])
 assert.deepEqual(ids(projectGroups(rows,'team.example.com')),[['a']])
 assert.deepEqual(ids(projectGroups(rows,'','公司')),[['a','c']])
 assert.deepEqual(ids(projectGroups(rows,'blog.example.org','公司')),[])
 assert.deepEqual(ids(projectGroups(rows,'周记','公司')),[])
})

test('subprojects stay beneath a stable parent key and search reveals their branch',()=>{
 const parent={...rows[0],id:'new-browser-id',materialFolder:'a'}
 const portal={type:'project',id:'portal',parentKey:'a',name:'门户端',user:'公司',url:'https://portal.example.com/'}
 const ops={type:'project',id:'ops',parentKey:'a',name:'运营端',user:'公司'}
 const projects=[portal,rows[1],parent,ops,rows[2]]
 const groups=projectGroups(projects)
 assert.deepEqual(ids(groups),[['b'],['new-browser-id','portal','ops','c']])
 assert.deepEqual(ids(projectGroups(projects,'portal.example.com')),[['new-browser-id','portal']])
 assert.deepEqual(ids(projectGroups(projects,'博客','公司')),[['new-browser-id','portal','ops']])
 assert.deepEqual(ids(projectGroups(projects,'门户','个人')),[])
 const html=projectList(groups,'portal',false)
 assert.match(html,/data-act="toggleProject"[^>]*data-id="a" aria-expanded="true"/)
 assert.match(html,/class="projectChildren"[^>]*>[\s\S]*门户端[\s\S]*运营端/)
 assert.match(html,/公司项目<\/strong><span class="projectCount">2<\/span>/)
 vm.runInContext('collapsedProjects.add("a")',ctx)
 assert.match(projectList(groups,'portal',false),/class="projectChildren" hidden/)
 assert.doesNotMatch(projectList(groups,'portal',true),/class="projectChildren" hidden/)
 vm.runInContext('collapsedProjects.clear()',ctx)
 assert.match(projectInputs(portal,'公司',parent),/公司项目 \/ 博客/)
 assert.doesNotMatch(projectInputs(portal,'公司',parent),/name="owner"/)
})

test('project removal describes the trash and retained tasks without a legacy file notice',t=>{
 const parent={...rows[0]}
 const child={...rows[2],parentKey:parent.id,materials:[{id:'legacy',name:'资料.pdf'}]}
 const checkbox={checked:true},childNotice={}
 const fields={'#removeChildren':checkbox,'#childRemovalNotice':childNotice}
 const originalDialog=ctx.dialog,originalQuery=ctx.document.querySelector
 let content
 ctx.dialog=(_,html)=>{content=html}
 ctx.document.querySelector=selector=>fields[selector]
 ctx.fixture={items:[parent,child,rows[1]],todos:[{projectKey:rows[1].id}]}
 vm.runInContext('db=fixture;section="project"',ctx)
 t.after(()=>{
  ctx.dialog=originalDialog
  ctx.document.querySelector=originalQuery
  vm.runInContext('db={items:[]};section="mail";formItem=null',ctx)
  delete ctx.fixture
 })
 const trash='项目资料文件夹及其中的全部文件将移到废纸篓，包括拖入的原件。'
 ctx.confirmRemoval(rows[1])
 assert.ok(content.endsWith(trash+'关联的 1 条待办将保留在「未关联项目」中。</p>'))
 ctx.confirmRemoval(parent)
 assert.ok(content.includes(trash+'</p>'))
 assert.equal(childNotice.textContent,'所属的 1 个子项目及其资料文件夹也将移除。')
 checkbox.checked=false
 checkbox.onchange()
 assert.equal(childNotice.textContent,'所属的 1 个子项目将提升为独立项目，保留其资料和待办。')
 ctx.confirmRemoval(child)
 assert.ok(content.endsWith(trash+'</p>'))
})

test('project icons migrate old duplicates and stay unique when projects are added, edited or removed',()=>{
 const projects=Array.from({length:500},(_,i)=>({type:'project',id:String(i),name:'项目 '+i,color:i%6}))
 projects[10].iconIndex=16
 projects[11].iconIndex=16
 ctx.assignProjectIcons(projects)
 assert.equal(projects[10].iconIndex,16)
 assert.equal(new Set(projects.map(p=>p.iconIndex)).size,projects.length)
 assert.equal(new Set(projects.map(p=>ctx.logo(p,32))).size,projects.length)
 assert.equal(new Set(projects.slice(0,30).map(p=>ctx.projectAppearance(p)[1])).size,30)
 const retained=projects.slice(1)
 const original=retained.map(p=>p.iconIndex)
 retained[0].id='new-id'
 retained[0].name='改名'
 retained.push({type:'project',id:'new',name:'新项目',color:0})
 ctx.assignProjectIcons(retained)
 assert.deepEqual(retained.slice(0,-1).map(p=>p.iconIndex),original)
 assert.equal(new Set(retained.map(p=>ctx.logo(p,32))).size,retained.length)
})

test('details show the full address, escape text and omit missing optional fields',()=>{
 const r={...rows[0],name:'<img src=x>',note:'</textarea><b>项目</b>'}
 const html=projectDetail(r)
 assert.match(html,/https:\/\/team.example.com\/posts\?id=3&amp;lang=en/)
 assert.match(html,/&lt;img src=x&gt;/)
 assert.match(html,/&lt;b&gt;项目&lt;\/b&gt;/)
 assert.doesNotMatch(projectInputs(r,'公司'),/<img src=x>|<b>项目/)
 assert.doesNotMatch(projectDetail(rows[2]),/data-act="open"|data-act="copy"|未填写/)
})

test('materials appear in projects with or without a website, with escaped names and no origin badges',()=>{
 for(const project of rows){
  const html=projectDetail(project)
  assert.match(html,/项目资料/)
  assert.match(html,/添加资料/)
  assert.match(html,/批量删除/)
  assert.match(html,/全选资料/)
  assert.match(html,/名称.*种类.*修改日期/s)
 }
 const file={id:'copy-"',name:'<svg onload="bad">.txt',path:'/a/"<b>',kind:'<b>文本</b>'}
 const copy=ctx.materialRow(file,true)
 assert.match(copy,/aria-selected="true"/)
 assert.doesNotMatch(copy,/class="source|副本|原件|项目内/)
 assert.doesNotMatch(copy,/type="checkbox"/)
 assert.match(ctx.materialRow(file,true,true),/type="checkbox"[^>]+ checked>/)
 assert.doesNotMatch(copy,/<button|更多操作/)
 assert.doesNotMatch(copy,/<svg onload|<b>|data-file="copy-""/)
 const linked=ctx.materialRow({...file,linked:true,missing:true},false)
 assert.match(linked,/资料不可用/)
 assert.doesNotMatch(linked,/class="source|副本|原件|项目内/)
 assert.equal(ctx.materialRow({...file,linked:true},true),copy)
})

test('material sort uses numeric filename order, kind and timestamps without changing stored order',()=>{
 const files=[{name:'a10',kind:'b',modified:1},{name:'a2',kind:'a',modified:3},{name:'b',missing:true}]
 const sorted=(i,asc)=>Array.from(ctx.sortMaterials(files,i,asc),f=>f.name)
 assert.deepEqual(sorted(0,true),['a2','a10','b'])
 assert.deepEqual(sorted(1,false),['a10','a2','b'])
 assert.deepEqual(sorted(2,false),['a2','a10','b'])
 assert.deepEqual(files.map(f=>f.name),['a10','a2','b'])
})

test('only top-level projects with children show the full material tree',t=>{
 const parent={...rows[0],id:'new-parent',materialFolder:'a'}
 const child={...rows[2],id:'new-child',materialFolder:'c',parentKey:'a'}
 const grandchild={type:'project',id:'grandchild',name:'移动端',user:'公司',parentKey:'c'}
 const direct={id:'direct',name:'直属任务',projectKey:'a',status:'done'}
 const task={id:'nested',name:'子任务 <1>',projectKey:'c',status:'pending'}
 ctx.fixture={items:[parent,child,grandchild,rows[1]],todos:[direct,task,{...task,id:'other',name:'无关任务',projectKey:'b'}]}
 vm.runInContext('db=fixture',ctx)
 t.after(()=>{vm.runInContext('db={items:[]}',ctx);delete ctx.fixture})
 const overview=projectDetail(parent)
 assert.match(overview,/materialTree/)
 assert.match(overview,/data-owner="new-parent"[\s\S]*addMaterials/)
 assert.doesNotMatch(overview,/batchMaterials/)
 for(const project of [child,grandchild,rows[1]]){
  assert.match(projectDetail(project),new RegExp('class="sheet materials" data-owner="'+project.id+'"'))
  assert.doesNotMatch(projectDetail(project),/materialTree/)
 }
 const file={name:'<文档>.md',id:'copy-"',kind:'Markdown 文档'}
 const files={[parent.id]:[],[child.id]:[file],[grandchild.id]:[],'todo:nested':[file],'todo:direct':[],b:[file]}
 const branchStates=new Map([[child.id,false]])
 const render=()=>ctx.materialTreeContents(parent,files,branchStates)
 const {html,summary}=render()
 assert.equal(summary,'2 个子项目 · 2 条待办 · 2 项资料')
 assert.match(html,/data-branch="new-child"[\s\S]*data-branch="grandchild"/)
 assert.match(html,/data-branch="new-child"><button type="button" class="treeHeading treeToggle"[^>]*aria-expanded="false"[\s\S]*data-owner="new-child"[\s\S]*data-branch="todo:nested"[\s\S]*data-owner="todo:nested"/)
 assert.match(html,/data-branch="todo:nested"><button type="button" class="treeHeading treeToggle"[^>]*aria-expanded="false"/)
 branchStates.set('todo:nested',true)
 assert.match(render().html,/data-branch="todo:nested"><button type="button" class="treeHeading treeToggle"[^>]*aria-expanded="true"/)
 assert.match(html,/<\/button><\/li><li data-branch="todo:nested">/)
 assert.doesNotMatch(html,/treeGroup|直属待办/)
 assert.match(html,/class="treeFile" data-owner="new-child"[^>]*data-draggable="true"/)
 for(const owner of [parent.id,child.id,'todo:nested','todo:direct'])assert.ok(html.includes(`data-drop-owner="${owner}"`))
 assert.doesNotMatch(html,/data-act="(?:select|todoMaterials)"/)
 assert.match(html,/data-branch="todo:direct"[\s\S]*直属任务[\s\S]*已完成/)
 assert.match(html,/子任务 &lt;1&gt;/)
 assert.match(html,/&lt;文档&gt;.md/)
 assert.doesNotMatch(html,/无关任务|直属资料|<文档>|data-file="copy-""/)
 files[parent.id]=[{...file,missing:true}]
 delete files['todo:nested']
 assert.match(render().html,/<\/button>\s*<ul\s*>\s*<li class="treeAttachment"><button class="treeFile" data-owner="new-parent"[^>]*data-draggable="false"[\s\S]*资料不可用/)
 assert.doesNotMatch(render().html,/直属资料/)
 assert.doesNotMatch(render().html,/data-drop-owner="todo:nested"/)
 assert.match(render().summary,/部分读取失败/)
 task.projectKey='b'
 assert.doesNotMatch(render().html,/子任务/)
 assert.doesNotMatch(render().html,/aria-label="(?:项目资料|待办事项)"/)
 ctx.fixture.items.splice(1,2)
 assert.match(projectDetail(parent),/class="sheet materials" data-owner="new-parent"/)
})
