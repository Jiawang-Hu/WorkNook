'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {randomUUID}=require('node:crypto')
const {web,loginOrigin,locationFor,mailboxLoginComplete,mailboxProvider}=require('../policy.cjs')
const {Vault}=require('../vault.cjs')
const {Materials,branch,safeName}=require('../materials.cjs')
const {renderQR,decodeQR}=require('../authenticator.cjs')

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
  assert.equal(mailboxLoginComplete(home,page),true)
  assert.equal(mailboxProvider(home,home+'mail/?authuser=1#inbox'),'gmail')
  assert.equal(mailboxLoginComplete(home,home+'mail/?authuser=1#inbox'),false)
  for (const raw of [home+'mail/',home+'mail/?authuser=1',home+'mail/#login',
      home+'mail/login#inbox','https://mail.google.com.evil.test/mail/#inbox',
      'https://mail.google.com:9443/mail/#inbox','http://mail.google.com/mail/#inbox']) {
    assert.equal(mailboxLoginComplete(home,raw),false,raw)
  }
  assert.equal(mailboxLoginComplete(home,'https://other.test/mail/u/0/'),false)
  const outlook='https://outlook.live.com/mail/'
  assert.equal(mailboxLoginComplete(outlook,outlook),true)
  assert.equal(mailboxLoginComplete(outlook,outlook+'?prompt=select_account'),false)
  assert.equal(mailboxLoginComplete(outlook,'https://login.live.com/'),false)
  const work='https://outlook.office.com/mail/'
  assert.equal(mailboxLoginComplete(work,work+'inbox'),true)
  assert.equal(mailboxLoginComplete(work,'https://outlook.cloud.microsoft/mail/inbox'),true)
  assert.equal(mailboxLoginComplete(work,'https://outlook.office365.com/mail/inbox'),true)
  assert.equal(mailboxLoginComplete(outlook,work),false)
  const qq='https://mail.qq.com/'
  assert.equal(mailboxLoginComplete(qq,qq+'cgi-bin/frame_html'),true)
  assert.equal(mailboxLoginComplete(qq,'https://wx.mail.qq.com/home/index#/list/1'),true)
  assert.equal(mailboxLoginComplete(qq,qq+'cgi-bin/loginpage'),false)
})
test('session evidence stays on the official Apple mail page or the custom HTTPS origin',()=>{
  const apple='https://www.icloud.com/mail/'
  assert.equal(mailboxProvider(apple,apple+'#inbox'),'icloud')
  assert.equal(mailboxProvider(apple,'https://www.icloud.com.cn/mail/'),'icloud')
  assert.equal(mailboxProvider(apple,'https://www.icloud.com/photos/'),undefined)
  assert.equal(mailboxProvider(apple,'https://www.icloud.com.example.test/mail/'),undefined)
  const custom='https://webmail.example.test:8443/login'
  assert.equal(mailboxProvider(custom,'https://webmail.example.test:8443/mail'),'custom')
  assert.equal(mailboxProvider(custom,'https://webmail.example.test/mail'),undefined)
  assert.equal(mailboxProvider(custom,'https://other.example.test:8443/mail'),undefined)
  assert.equal(mailboxProvider('http://webmail.example.test/','http://webmail.example.test/mail'),undefined)
  assert.equal(mailboxLoginComplete(custom,custom),false)
})
test('authenticator QR generation and decoding work locally',async()=>{
  const uri='otpauth://totp/WorkNook%3Aunit?secret=JBSWY3DPEHPK3PXP&issuer=WorkNook'
  const png=await renderQR(uri)
  assert.equal(await decodeQR(Buffer.from(png,'base64')),uri)
  await assert.rejects(renderQR('https://example.test/'),/无法生成二维码/)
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
  const cross=path.join(root,'cross.txt')
  fs.writeFileSync(cross,'cross-volume fixture')
  const rename=fs.promises.rename
  fs.promises.rename=async (from,to)=>{
    if (from===cross && path.dirname(to)===files.folder(project.id)) {
      const error=Error('cross volume');error.code='EXDEV';throw error
    }
    return rename(from,to)
  }
  try {
    const result=await files.write(project.id,[{path:cross,move:true}])
    assert.equal(result.moved,1)
    assert.equal(fs.readFileSync(path.join(files.folder(project.id),'cross.txt'),'utf8'),'cross-volume fixture')
    assert.equal(fs.existsSync(cross),false)
  } finally { fs.promises.rename=rename }
  const original=path.join(files.folder(project.id),'cross.txt')
  fs.utimesSync(original,1000000000,1000000123)
  let clipboardPaths=[]
  files.fileClipboard=async paths=>{
    if (!paths) return clipboardPaths
    clipboardPaths=paths
    return true
  }
  await files.action({value:project.id,op:'copy',ids:['cross.txt']})
  files.setTarget({value:sub.id,batch:''})
  const copy=await files.action({value:sub.id,op:'paste'})
  assert.deepEqual(copy,{moved:0,copied:1})
  const duplicate=path.join(files.folder(sub.id),'cross.txt')
  assert.equal(fs.readFileSync(duplicate,'utf8'),fs.readFileSync(original,'utf8'))
  assert.equal(fs.statSync(duplicate).mtimeMs,fs.statSync(original).mtimeMs)
  assert.ok(vault.state.order[files.orderKey(project.id,files.folder(project.id))].includes('cross.txt'))
  await files.action({value:sub.id,op:'paste'})
  assert.ok(fs.existsSync(path.join(files.folder(sub.id),'cross (2).txt')))
  fs.unlinkSync(duplicate)
  fs.unlinkSync(path.join(files.folder(sub.id),'cross (2).txt'))
  const treeDrop={value:project.id,op:'dropTree',to:todo,sourceOwner:project.id,sourceFile:'材料.txt'}
  files.setTarget({value:project.id,batch:'',tree:false})
  await assert.rejects(files.action(treeDrop),/请在资料树中操作/)
  files.setTarget({value:project.id,batch:'',tree:true})
  await files.action(treeDrop)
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
