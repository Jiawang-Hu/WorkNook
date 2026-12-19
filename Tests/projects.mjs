import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const ctx=vm.createContext({URL,document:{addEventListener(){}},window:{webkit:{messageHandlers:{
 desktop:{postMessage:()=>new Promise(()=>{})}
}}}})
for(const file of ['icons','projects','materials','tabs','app']){
 vm.runInContext(readFileSync(new URL('../UI/'+file+'.js',import.meta.url),'utf8'),ctx)
}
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
