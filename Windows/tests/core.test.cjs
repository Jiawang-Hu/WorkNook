'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {randomUUID}=require('node:crypto')
const {web,loginOrigin,locationFor,mailIdentity}=require('../policy.cjs')
const {Vault}=require('../vault.cjs')
const {Materials,branch,safeName}=require('../materials.cjs')

function tempDir(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'WorkNook-case-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}
const storage={
  isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async s=>Buffer.from(s),
  decryptStringAsync:async b=>({result:b.toString()})
}
test('vault round trip, authenticated failure, no overwrite on read errors',async t=>{
  const root=tempDir(t), vault=new Vault(root,storage)
  await vault.open()
  const db={items:[{id:randomUUID(),type:'account',pass:'演示密码'}],custom:{legacy:true}}
  vault.save(db)
  assert.deepEqual((await new Vault(root,storage).open()).db,db)
  const bytes=fs.readFileSync(vault.file)
  assert.ok(!bytes.includes('演示密码'))
  bytes[bytes.length-1]^=1
  fs.writeFileSync(vault.file,bytes)
  const broken=new Vault(root,storage)
  await assert.rejects(broken.open(),/无法解密/)
  broken.flush()
  assert.deepEqual(fs.readFileSync(vault.file),bytes)
})
test('web and credential destinations restrict schemes, ports, providers and frame origins',()=>{
  assert.equal(web('http://[::1]:9000').port,'9000')
  for (const bad of ['file:///C:/temp','about:blank','https://a:b@example.org','javascript:alert(0)']) assert.throws(()=>web(bad))
  const google='https://mail.google.com/'
  assert.equal(loginOrigin(google,'https://accounts.google.com/step'),'https://accounts.google.com')
  for (const bad of ['https://accounts.google.com.foo.test/','https://accounts.google.com:444/','http://accounts.google.com/']) assert.equal(loginOrigin(google,bad),undefined)
  assert.equal(loginOrigin(google,'https://accounts.google.com','https://other.test'),undefined)
  assert.equal(loginOrigin('https://mail.qq.com/','https://mail.qq.com/login','https://graph.qq.com/connect/'),'https://graph.qq.com')
  assert.equal(loginOrigin('https://mail.test:8080','https://mail.test/login'),undefined)
  assert.equal(loginOrigin('https://mail.test:8080','https://mail.test:8080/login'),'https://mail.test:8080')
})
test('restore only recognized inbox positions and addresses',()=>{
  const home='https://mail.google.com/',page=home+'mail/u/0/#inbox'
  assert.equal(locationFor(home,page),page)
  for (const raw of [home+'mail/u/0/?token=abc#inbox',home+'mail/u/0/#search/term','https://evil.test/inbox']) assert.equal(locationFor(home,raw),undefined)
  assert.equal(mailIdentity(home,page,'Inbox - unit@example.org - Gmail'),'unit@example.org')
  assert.equal(mailIdentity(home,page,'unit@example.org - Gmail'),undefined)
  assert.equal(mailIdentity(home,'https://other.test/mail/u/0/','Inbox - unit@example.org - Gmail'),undefined)
})
test('file import, collision handling, staged moves, scoped tree, rename and confirmed removal',async t=>{
  const root=tempDir(t), vault=new Vault(path.join(root,'data'),storage)
  await vault.open()
  const trashed=[]
  const files=new Materials(vault,{shell:{trashItem:async dir=>trashed.push(dir)}})
  const project={type:'project',id:randomUUID(),name:'资料'}
  const sub={...project,id:randomUUID(),parentKey:project.id}
  const task={id:randomUUID(),name:'任务',projectKey:sub.id}
  const todo='todo:'+task.id, db={items:[project,sub],todos:[task]}
  const save=extra=>files.save({value:JSON.stringify(db),...extra})
  await save()
  assert.deepEqual([...branch(db,project.id)],[project.id,sub.id,todo])
  assert.notEqual(files.folder(project.id),files.folder(sub.id))
  assert.equal(safeName('CON'), '_CON')
  const source=path.join(root,'材料.txt')
  fs.writeFileSync(source,'worknook')
  await files.write(sub.id,[{path:source},{path:source}])
  assert.equal((await files.entries(sub.id)).length,2)
  assert.ok(fs.existsSync(source))
  const batch=randomUUID()
  files.setTarget({value:project.id,batch})
  files.drops=[source]
  const staged=await files.action({value:project.id,op:'drop',batch})
  assert.ok(fs.existsSync(source))
  await files.action({value:project.id,op:'confirm',batch,ids:staged.map(e=>e.id)})
  assert.ok(!fs.existsSync(source))
  files.setTarget({value:project.id,batch:''})
  await files.action({value:project.id,op:'dropTree',to:todo,sourceOwner:project.id,sourceFile:'材料.txt'})
  assert.equal((await files.entries(todo)).length,1)
  assert.throws(()=>files.selected(todo,['..\\name']))
  sub.materialFolder=sub.id
  sub.id=randomUUID()
  sub.name='改名'
  await save()
  assert.equal((await files.entries(sub.id)).length,2)
  await assert.rejects(save({removeProjects:[sub.id]}))
  db.items.pop()
  await save({removeProjects:[sub.id]})
  assert.equal(trashed.length,1)
  assert.equal((await files.entries(todo)).length,1)
  vault.flush()
})
