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
