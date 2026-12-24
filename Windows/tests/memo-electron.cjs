'use strict'
// Exercise the actual Electron image protocol and print engine with an isolated
// workspace. Never open a real user library, clipboard or export picker.
const desktop=require('electron')
const {app,BrowserWindow,ipcMain}=desktop
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const assert=require('node:assert/strict')
const {Vault}=require('../vault.cjs')
const {Memos}=require('../memo.cjs')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'WorkNook-memo-test-'))
app.setPath('userData',dir)
app.setPath('sessionData',dir)
const storage={isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async s=>Buffer.from(s)}
async function test(){
  await app.whenReady()
  const win=new BrowserWindow({width:1204,height:726,show:false,webPreferences:{partition:'memo-test',preload:path.resolve(__dirname,'../preload.cjs'),sandbox:true,contextIsolation:true}})
  const ui=win.webContents,vault=new Vault(dir,storage)
  await vault.open()
  const memos=new Memos(vault,{nativeImage:desktop.nativeImage,BrowserWindow,session:desktop.session,
    dialog:{showOpenDialog:async()=>({filePaths:[dir]})}},win)
  let draggedFile
  ui.session.protocol.handle('nook-memo',request=>memos.imageResponse(request))
  ipcMain.handle('workspace',async(e,d)=>{
    assert.equal(e.sender,ui)
    assert.equal(e.senderFrame,ui.mainFrame)
    if (d.action==='load') return {result:'{"items":[]}'}
    if (d.action==='recentPages') return {result:{open:{},mail:[]}}
    if (d.action==='memoRecognize'&&process.platform!=='win32') return {result:[]}
    if (d.action==='memoDragAttachment') {
      draggedFile=memos.stageAttachment(d.value)
      return {result:true}
    }
    return {result:d.action.startsWith('memo')?await memos.handle(d):true}
  })
  await win.loadFile(path.resolve(__dirname,'../../UI/index.html'))
  const file=await ui.executeJavaScript(`(async()=>{
    for(let i=0;i<100&&!db;i++)await new Promise(resolve=>setTimeout(resolve,20))
    if(!db)throw Error('Workspace did not finish opening')
    await run('note')
    const root=$('#memoHost').shadowRoot
    if (!root.querySelector('#thought')) throw Error(root.textContent.slice(-100))
    const canvas=document.createElement('canvas')
    canvas.width=850;canvas.height=180
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='white';ctx.fillRect(0,0,850,180)
    ctx.fillStyle='black';ctx.font='bold 64px Arial';ctx.fillText('WorkNook 2026',20,100)
    const id=await native('memoImage',canvas.toDataURL().split(',')[1])
    const img=new Image()
    img.src='nook-memo://image/'+id
    await img.decode()
    if(img.naturalWidth!==850)throw Error('image decode failed')
    return id
  })()`)
  assert.equal(desktop.session.defaultSession.protocol.isProtocolHandled('nook-memo'),false)
  // Send real mouse events, including mousedown, to catch focus/selection loss.
  async function toggleInEditor(selector) {
    await ui.executeJavaScript(`(()=>{
      const el=$('#memoHost').shadowRoot.querySelector('${selector}')
      el.focus()
      el.textContent='甲乙丙'
      el.dispatchEvent(new Event('input',{bubbles:true}))
      getSelection().setBaseAndExtent(el.firstChild,1,el.firstChild,2)
    })()`)
    async function click(selector) {
      const point=await ui.executeJavaScript(`(()=>{
        const button=$('#memoHost').shadowRoot.querySelector('${selector}')
        const r=button.getBoundingClientRect()
        window.clicked=new Promise(resolve=>{
          const timer=setTimeout(()=>resolve(false),2000)
          button.addEventListener('click',()=>{clearTimeout(timer);resolve(true)},{once:true})
        })
        return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}
      })()`)
      for (const type of ['mouseDown','mouseUp']) ui.sendInputEvent({...point,type,button:'left',clickCount:1})
      assert.ok(await ui.executeJavaScript('window.clicked'),'click not delivered to '+selector)
    }
    for (const name of ['bold','italic','underline','strikeThrough','hiliteColor']) {
      const button='[data-cmd='+name+']'
      for (const on of [true,false]) {
        await click('#format')
        assert.equal(await ui.executeJavaScript(`$('#memoHost').shadowRoot.querySelector('${button}').getAttribute('aria-pressed')`),String(!on),name)
        await click(button)
        assert.ok(await ui.executeJavaScript("$('#memoHost').shadowRoot.querySelector('#floating').hidden"),'format menu closes')
        assert.equal(await ui.executeJavaScript('getSelection().toString()'),'乙')
      }
    }
    // A retained selection alone doesn't prove that a second click clears
    // the typing style at the caret. Check actual newly inserted characters.
    await ui.executeJavaScript(`(()=>{
      const el=$('#memoHost').shadowRoot.querySelector('${selector}')
      getSelection().collapse(el,el.childNodes.length)
    })()`)
    for (const [name,styled,plain] of [['bold','粗','常'],['italic','斜','规']]) {
      for (const value of [styled,plain]) {
        await click('#format')
        await click('[data-cmd='+name+']')
        await ui.insertText(value)
      }
    }
    const runs=await ui.executeJavaScript(`memoParagraphs($('#memoHost').shadowRoot.querySelector('${selector}').innerHTML).flatMap(p=>p.runs||[])`)
    const styles=runs.flatMap(run=>Array.from(run.text,()=>[
      run.flags.some(f=>f==='strong'||f==='b'),run.flags.some(f=>f==='em'||f==='i')
    ]))
    assert.equal(runs.map(run=>run.text).join('').slice(-4),'粗常斜规')
    assert.deepEqual(styles.slice(-4),[[true,false],[false,false],[false,true],[false,false]])
  }
  win.show()
  await ui.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
  const attachment=await ui.executeJavaScript(`(async()=>{
    const root=$('#memoHost').shadowRoot,files=new DataTransfer()
    files.items.add(new File(['资料甲'],'演示文稿.pptx',{type:'application/octet-stream'}))
    files.items.add(new File(['资料乙'],'清单.txt',{type:'text/plain'}))
    const picker=root.querySelector('#files')
    picker.files=files.files
    picker.dispatchEvent(new Event('change'))
    for(let i=0;i<100&&!root.querySelector('[data-open-file]');i++)await new Promise(resolve=>setTimeout(resolve,20))
    const group=root.querySelector('.memoAttachments')
    if(group?.children.length!==2)throw Error('attachments have separate rows')
    const r=group.querySelector('[data-open-file]').getBoundingClientRect()
    return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}
  })()`)
  ui.sendInputEvent({type:'mouseDown',...attachment,button:'left',clickCount:1})
  ui.sendInputEvent({type:'mouseMove',x:attachment.x+20,y:attachment.y,modifiers:['leftButtonDown']})
  for (let i=0;i<50&&!draggedFile;i++) await new Promise(resolve=>setTimeout(resolve,20))
  ui.sendInputEvent({type:'mouseUp',x:attachment.x+20,y:attachment.y,button:'left',clickCount:1})
  assert.ok(draggedFile,'did not request attachment drag')
  assert.equal(path.basename(draggedFile),'演示文稿.pptx')
  assert.equal(fs.readFileSync(draggedFile,'utf8'),'资料甲')
  memos.discardAttachmentCopy(draggedFile)
  await toggleInEditor('#thought')
  await ui.executeJavaScript("$('#memoHost').shadowRoot.querySelector('#expand').click()")
  await toggleInEditor('.prose')
  assert.equal(await ui.executeJavaScript("!!$('#memoHost').shadowRoot.querySelector('#saveEdit')"),false)
  assert.ok(await ui.executeJavaScript('memoWorkspace.finish()'))
  if (process.platform==='win32') {
    const rows=await memos.handle({action:'memoRecognize',value:file})
    assert.ok(rows.some(row=>row.text.includes('2026')&&row.rect.length===4))
  }
  const {token}=await memos.handle({action:'memoExport',value:'choose'})
  const notes=[{title:'速记',date:'2026-01-01',time:'11:00',category:'工作',tags:['验收'],
    body:[{runs:[{text:'正常 <b>文字</b>',flags:['b','u'],highlight:'B5EFD9'}]},{image:file,caption:'截图'}]}]
  for (const format of ['docx','pdf']){
    const result=await memos.handle({action:'memoExport',value:'save',name:'图文测试',token,notes,format})
    const bytes=fs.readFileSync(path.join(dir,result.files[0]))
    assert.ok(bytes.includes(format==='docx'?'PK':'%PDF-'))
    if (format==='pdf') assert.ok(bytes.includes('/Subtype /Image'))
  }
  win.destroy()
  fs.rmSync(memos.root,{recursive:true,force:true})
  for (const name of ['Library.nook','图文测试.docx','图文测试.pdf']) fs.rmSync(path.join(dir,name),{force:true})
  console.log('PASS Electron memo workspace, image, Word and PDF')
}
const timer=setTimeout(()=>app.exit(2),60000)
test().then(()=>{clearTimeout(timer);app.exit(0)},err=>{console.error(err);app.exit(1)})
