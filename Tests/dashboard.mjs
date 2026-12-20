import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

function fixture(library){
 const writes=[]
 const ctx=vm.createContext({
  URL,library,document:{addEventListener(){},querySelector(){return null}},
  window:{webkit:{messageHandlers:{desktop:{postMessage:async msg=>{
   if(msg.action==='load')return new Promise(()=>{})
   writes.push(msg)
   if(msg.action==='save'&&ctx.fail)throw Error('simulated failed write')
  }}}}}
 })
 for(const name of ['icons','accounts','projects','todos','dashboard','app']){
  vm.runInContext(readFileSync(new URL('../UI/'+name+'.js',import.meta.url),'utf8'),ctx)
 }
 vm.runInContext('db=library; notify=()=>{}',ctx)
 return {ctx,writes}
}

test('dashboard uses direct, stable project links and includes unlinked tasks only in status totals',()=>{
 const {ctx}=fixture({items:[
  {type:'project',id:'new',materialFolder:'old',user:'公司',name:'博客'},
  {type:'project',id:'child',parentKey:'old',user:'公司',name:'子项目'},
  {type:'project',id:'empty',name:'博客'}],
  todos:[{id:'one',status:'done',projectKey:'old'},{id:'two',status:'doing',projectKey:'child'},
   {id:'three',status:'pending',projectKey:'removed'},{id:'four',status:'pending',projectKey:''}]})
 const data=ctx.dashboardData()
 assert.equal(data.groups.get('公司').length,2)
 assert.equal(data.groups.get('个人').length,1)
 assert.equal(data.linked.get('new').length,1)
 assert.equal(data.linked.get('new')[0].id,'one')
 assert.equal(data.linked.get('child')[0].id,'two')
 assert.equal(data.linked.get('empty').length,0)
 assert.equal(data.states.pending.length,2)
 assert.equal(data.todo.length,4)
})

test('shortcuts count only saved providers and actual account sites on a legacy library',()=>{
 const {ctx}=fixture({items:[
  {type:'mail',url:'https://mail.google.com/',user:'a@example.test'},
  {type:'mail',url:'https://mail.google.com/',user:'b@example.test'},
  {type:'account',url:'https://github.com/',user:'private',pass:'secret'},
  {type:'account',platformName:'内部平台',url:'https://portal.example.test'}]})
 const data=ctx.dashboardData()
 assert.equal(data.todo.length,0)
 assert.deepEqual(Object.fromEntries(data.mail),{Gmail:2})
 assert.deepEqual(Object.fromEntries(data.account),{GitHub:1,内部平台:1})
})

test('status moves persist through the usual save and failed moves roll back',async()=>{
 const {ctx,writes}=fixture({items:[],todos:[{id:'a',status:'pending'},{id:'b',status:'done'}]})
 assert.equal(await ctx.saveTaskStatus('a','unknown'),false)
 assert.equal(await ctx.saveTaskStatus('missing','doing'),false)
 assert.equal(writes.length,0)
 assert.equal(await ctx.saveTaskStatus('a','doing'),true)
 assert.equal(JSON.parse(writes[0].value).todos[0].status,'doing')
 ctx.fail=true
 assert.equal(await ctx.saveTaskStatus('a','done'),false)
 const data=ctx.dashboardData()
 assert.equal(data.states.doing[0].id,'a')
 assert.equal(data.states.done.length,1)
})
