const assert=(ok,what)=>{if(!ok)throw new Error(what)}
const click=s=>{assert(!!$(s),'missing '+s);$(s).click()}
const act=name=>click('[data-act="'+name+'"]')
const nav=name=>click('[data-id="'+name+'"]')
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async()=>{await pause(100);for(let i=0;i<30&&busy;i++)await pause(50)}
const provider=async name=>{click('.provider[data-id="'+name+'"]');await wait()}
const submitForm=async()=>{
 $('.mailboxForm #user')?.dispatchEvent(new Event('input',{bubbles:true}))
 click('button[type=submit]')
 await wait()
}
const checkTodoFiles=async task=>{
 assert(section==='todo'&&current().id===task.id&&!$('.materials,.addMaterials'),'todo only shows shortcuts to files')
 const project=todoProject(current().projectKey)
 act('openTodoMaterials')
 const selected=$('.projectTodoName.selected')
 assert(section==='project'&&current()===project&&selected?.dataset.id===task.id&&!selected.closest('[hidden]'),'reveal the task under its current project')
 assert(!$('.todoFileActions,#dialog')&&$('.materials').dataset.owner==='todo:'+task.id,'view opens the task folder without a dialog')
 await $('.materials').refresh()
 assert($('.materialName bdi')?.textContent==='验收清单.md','jump preserves task files')
 click('[data-act=projectTodo][data-id="'+task.id+'"]')
 await wait()
 assert(section==='todo'&&current().id===task.id&&!$('.materials'),'return to the same todo without a file panel')
}
const attachFile=async(label='待办资料')=>{
 await $('.materials').refresh()
 assert(!$('.materialRow')&&$('.materialBar h2').textContent===label,'independent empty folder')
 if(!$('#dialog.materialDialog'))click('.addMaterials')
 await $('.pickFiles').onclick()
 await $('#dialog').onsubmit({preventDefault(){}})
 await $('.materials').refresh()
 assert($('.materialName bdi')?.textContent==='验收清单.md','attach file')
}
const navItems=$$('aside.sidebar nav [data-act=nav]')
assert(navItems.slice(0,5).map(item=>item.dataset.id).join() === 'dashboard,mail,account,project,todo'&&!$('header [data-act=nav]'),'core modules are ordered in the sidebar')
assert(navItems[0].getBoundingClientRect().bottom<navItems[1].getBoundingClientRect().top,'vertical navigation')
if(stage.startsWith('memo')){
 if(section!=='note'||!memoWorkspace)await run('note')
 const root=$('#memoHost').shadowRoot
 const q=s=>root.querySelector(s),all=s=>Array.from(root.querySelectorAll(s))
 const press=s=>{assert(q(s),'missing '+s+' '+root.textContent.slice(-140));q(s).click()}
 const input=(s,value)=>{
  const el=q(s)
  assert(el,'missing '+s)
  if(el.isContentEditable)el.textContent=value
  else el.value=value
  el.dispatchEvent(new Event(el.matches('select')?'change':'input',{bubbles:true}))
 }
 async function until(check,what){
  for(let i=0;i<180;i++){if(check())return;await pause(60)}
  throw Error(what+' '+(q('#exportError')?.textContent||q('#notice')?.textContent||''))
 }
 const flush=async()=>assert(await memoWorkspace.finish(),'write')
 const view=id=>press('[data-place="'+id+'"]')
 if(stage==='memo'){
  assert((await native('memoExport','save',{token:'unselected'})).expired,'reject an unselected export location')
  assert(all('#shelves .destination').length===4&&!q('.moment'),'clean start, four categories')
  const thought=q('#thought')
  const showsHint=()=>getComputedStyle(thought,'::before').content.includes('此刻')
  for(const html of ['<br>','第一行<br>第二行','第一行<br>','<br>第二行','']){
   thought.innerHTML=html
   thought.dispatchEvent(new Event('input',{bubbles:true}))
   assert(showsHint()===!thought.textContent,'placeholder for '+html)
  }
  press('#table')
  q('[data-rows="3"][data-columns="4"]').dispatchEvent(new Event('pointerover',{bubbles:true}))
  assert(q('#tableDimensions').textContent==='4 列 × 3 行'&&all('.tableGrid .inSize').length===12,'preview table size')
  press('[data-rows="3"][data-columns="4"]')
  const table=q('#thought table')
  assert(table?.rows.length===3&&[...table.rows].every(row=>row.cells.length===4),'insert 3 × 4 table')
  const cell=table.rows[2].cells[3]
  getSelection().setBaseAndExtent(cell,0,cell,0)
  thought.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}))
  assert(table.rows.length===4&&table.rows[3].cells.length===4,'Tab keeps the column count')
  q('#thought').focus()
  input('#thought','')
  view('day')
  press('#checklist')
  assert(q('#thought .taskLine input'),'insert checklist')
  input('#thought','')
  view('day')
  input('#thought','标题段落')
  q('#thought').focus()
  const selection=getSelection(),r=document.createRange()
  r.selectNodeContents(q('#thought'));selection.setBaseAndExtent(r.startContainer,r.startOffset,r.endContainer,r.endOffset)
  await pause(120)
  const styled=q('#thought')
  const toggle=(cmd,active)=>{
   press('#format')
   const selector='[data-cmd="'+cmd+'"]'
   assert(q(selector)?.getAttribute('aria-pressed')===String(active),cmd+' menu '+active+' '+styled.innerHTML)
   press(selector)
   assert(q('#floating').hidden&&q('#format').getAttribute('aria-expanded')==='false','menu closes after '+cmd)
  }
  for(const cmd of ['bold','italic','underline','strikeThrough','hiliteColor']){
   toggle(cmd,false)
   assert(selection.toString()==='标题段落','keep selected text')
   toggle(cmd,true)
   assert(selection.toString()==='标题段落','keep selection when disabling')
  }
  for(const [cmd,flag] of [['bold','b'],['italic','i'],['underline','u'],['strikeThrough','strike'],['hiliteColor','mark']]){
   input('#thought','')
   selection.setBaseAndExtent(styled,0,styled,0)
   toggle(cmd,false)
   document.execCommand('insertText',false,'样式')
   toggle(cmd,true)
   // Check consecutive reopen/toggle operations while the caret is still
   // inside styled text, including WebKit's pending underline and strike.
   toggle(cmd,false)
   toggle(cmd,true)
   document.execCommand('insertText',false,'常规')
   const [formatted,plain]=memoParagraphs(styled.innerHTML)[0].runs
   assert((formatted.flags.includes(flag)||formatted.highlight)&&plain.text==='常规'&&!plain.flags.includes(flag)&&!plain.highlight,
    cmd+' styled and plain text '+styled.innerHTML)
  }
  input('#thought','')
  selection.setBaseAndExtent(styled,0,styled,0)
  press('#format');press('[data-highlight="e6c7ff"]')
  document.execCommand('insertText',false,'紫色')
  press('#format');press('[data-highlight="b5efd9"]')
  document.execCommand('insertText',false,'薄荷')
  toggle('hiliteColor',true)
  document.execCommand('insertText',false,'常规')
  assert(memoParagraphs(styled.innerHTML)[0].runs.map(run=>run.highlight||'plain').join()==='e6c7ff,b5efd9,plain',
   'switch and clear highlight '+styled.innerHTML)
  input('#thought','')
  view('day')
  input('#quickTitle','工作室常用链接')
  q('#thought').innerHTML='把<span style="background-color:#e6c7ff">常用链接</span>放在公司项目里，点开项目就能直接访问。 #工作 #界面'
  q('#thought').dispatchEvent(new Event('input',{bubbles:true}))
  press('#expand')
  assert(q('.article h1').textContent==='工作室常用链接','draft title')
  const canvas=document.createElement('canvas')
  canvas.width=980;canvas.height=300
  const ctx=canvas.getContext('2d')
  ctx.fillStyle='#e9efff';ctx.fillRect(0,0,980,300)
  ctx.fillStyle='#334fa9';ctx.font='bold 52px Arial';ctx.fillText('WorkNook',64,96)
  ctx.fillStyle='#394d6a';ctx.font='42px Arial';ctx.fillText('StudioProject 2026',64,196)
  const file=new File([await new Promise(r=>canvas.toBlob(r))],'资料预览.png',{type:'image/png'})
  const transfer=new DataTransfer();transfer.items.add(file)
  q('#files').files=transfer.files
  q('#files').dispatchEvent(new Event('change'))
  await until(()=>q('figure img')?.naturalWidth>0,'encrypted image')
  assert(q('figure img').src.startsWith('nook-memo://image/'),'local attachment URL')
  assert(!q('figcaption,.imageResult,figure .prompt')&&q('figure .remove'),'image has zoom and remove controls only')
  press('figure .frame')
  assert(q('#lightbox[open] .full img'),'image preview')
  press('#x')
  const report=new File(['测试附件内容'],'访谈提纲.txt',{type:'text/plain'})
  const files=new DataTransfer()
  files.items.add(report)
  q('#files').files=files.files
  q('#files').dispatchEvent(new Event('change'))
  await until(()=>q('.memoAttachment')?.textContent.includes(report.name),'import non-image attachment')
  const attachment=q('[data-open-file]')
  attachment.dispatchEvent(new MouseEvent('click',{detail:1,bubbles:true}))
  assert(!attachment.hasAttribute('aria-busy'),'single click leaves the attachment unopened')
  attachment.dispatchEvent(new MouseEvent('dblclick',{detail:2,bubbles:true}))
  assert(attachment.getAttribute('aria-busy')==='true','double click opens the unsaved attachment')
  await until(()=>!attachment.hasAttribute('aria-busy'),'finish opening the attachment copy')
  press('[data-save-file]')
  await until(()=>q('#notice').textContent==='已保存附件副本','save attachment copy')
  press('#record')
  await until(()=>q('#quickTitle'),'submit expanded draft')
  input('#quickTitle','产品周会随记')
  q('#thought').innerHTML='<p>'+('新版先把搜索做顺手。输入关键词后，直接显示匹配的那一行。').repeat(5)+
   ' #工作</p><table><tr><td>'+('会议记录。').repeat(16)+'</td><td></td></tr></table><p>表格后的正文</p>'
  q('#thought').dispatchEvent(new Event('input',{bubbles:true}))
  press('#record')
  input('#quickTitle','早春散步')
  input('#thought','周末沿湖边慢慢走一圈。')
  press('#pickBook');press('[data-b="2"]');press('#record')
  assert(all('.moment').length===3,'saved rows')
  await flush()
  press('[data-view=detail]')
  await until(()=>!q('.brief'),'details')
  const strip=q('.moment .strip'),picture=strip.querySelector('[data-img]'),tile=strip.querySelector('[data-open-file]')
  assert(strip.dataset.total==='2'&&tile?.textContent.includes(report.name)&&tile.offsetWidth===picture.offsetWidth&&
   tile.offsetTop===picture.offsetTop,'picture and attachment share the expanded preview strip')
  press('[data-view=brief]')
  assert(picture.offsetWidth>0&&!tile.offsetWidth,'brief shows only the first preview')
  await pause(2500)
 }
 if(stage==='memo-all'){
  view('all')
  assert(all('.moment').length===3,'all rows')
  press('#batchDelete')
  assert(q('#batchNext').disabled,'delete starts empty')
  input('#batchCategory','2');input('#batchPeriod','1')
  assert(all('[data-select]').length===1,'category and date intersect')
  press('#batchAll');press('#batchNext');press('#keep')
  assert(q('#batchAll').checked,'back preserves selection')
  press('#batchNext');press('#removeNote')
  assert(all('.moment').length===2,'only selected item removed')
  press('#undo');assert(all('.moment').length===3,'undo')
  await pause(2500)
  await flush()
 }
 if(stage==='memo-small'){
  view('b1')
  assert(all('.moment').length===2,'category contents')
  for(const s of ['#batchDelete','#batchExport','#new','.viewStyle']){
   const r=q(s).getBoundingClientRect(),main=q('main').getBoundingClientRect()
   assert(r.x>=main.x&&r.right<=main.right&&r.width>0,'action out of bounds '+s)
  }
 }
 if(stage==='memo-batch'){
  press('#batchExport')
  assert(!q('#batchCategory')&&all('[data-select]:checked').length===2,'category scope')
  input('#batchPeriod','2');assert(!q('[data-select]'),'filter')
  press('#clearBatch');assert(all('[data-select]').length===2&&!q('#batchCategory'),'reset stays in scope')
 }
 if(stage==='memo-export'){
  for(const format of ['docx','pdf','docx']){
   if(!q('#sheet').open)press('#batchExport')
   press('#batchNext')
   press('[data-format="'+format+'"]')
   input('#fileName','工作日志')
   press('#writeFile')
   await until(()=>q('#revealExport'),'export '+format)
   if(format==='pdf')assert(q('.doneInfo b').textContent.startsWith('工作日志'),'name')
   press('#revealExport')
   await until(()=>!q('#sheet').open,'reveal')
  }
  const saved=async()=>JSON.parse(await native('memoLoad'))
  for(let i=0;i<90&&(await saved()).notes.some(n=>n.body.some(b=>b.pending));i++)await pause(100)
  const image=(await saved()).notes.flatMap(n=>n.body).find(b=>b.file)
  assert(image.ocr.length,'native OCR')
  input('#keyword',image.ocr[0].text)
  assert(q('.matchInfo')&&all('.moment').length===1,'find by OCR')
  press('#asPhotos');assert(all('.picture').length===1,'image search')
  press('.picture');press('#origin')
  assert(q('figure img').alt==='资料预览.png'&&!q('figcaption,.imageResult,figure .prompt,.focusbox,.article mark'),'open original without caption or recognition controls')
  press('#exportOne')
  press('[data-format="pdf"]')
  press('#writeFile')
  await until(()=>q('#revealExport'),'single export')
  press('#exportDone')
  press('#return');view('b1')
  press('#batchDelete');assert(!q('#batchCategory'),'scoped delete')
  press('#batchAll');press('#batchNext');press('#removeNote')
  assert(!q('.moment')&&q('#bin small').textContent==='2','batch trash')
  view('all');assert(all('.moment').length===1&&q('.moment').textContent.includes('早春散步'),'other category unaffected')
  press('#bin');press('[data-restore="0"]')
  press('#bin');press('[data-restore="0"]')
  press('#addBook');input('#bookName','临时类别');press('#make')
  press('#manageBooks');press('[data-rename="5"]');input('#bookName','重新命名');press('#make')
  press('[data-remove-book="5"]');press('#removeBook');press('#managed')
  view('day');input('#quickTitle','重开后继续')
  press('#expand');input('.prose','保存到本机草稿')
  await run('dashboard')
  assert(!q('#sheet').open&&section==='dashboard','leave without a prompt')
  await run('note')
  assert(q('.article h1').textContent==='重开后继续','preserve editor between modules')
  await flush()
  input('.article h1','退出时保存的速记')
  assert(await memoWorkspace.finish()&&!q('#sheet').open,'save draft on quit without a prompt')
 }
 if(stage==='memo-reopen'){
  assert(q('#quickTitle').value==='关闭窗口时自动保存'&&q('#thought').textContent==='保存到本机草稿','persist draft on quit')
  view('all');assert(all('.moment').length===3,'restored library')
  await until(()=>q('.moment img')?.naturalWidth>0,'reload picture')
  input('#keyword','测试附件内容')
  await until(()=>q('#asFiles').textContent==='文件 1'&&q('.documentHit mark')?.textContent==='测试附件内容','local snippet after reopening')
  input('#keyword','访谈提纲')
  assert(q('#asFiles').textContent==='文件 1'&&q('#asPhotos').textContent==='图片 0','name matches only this file')
  press('#asFiles')
  assert(q('.fileInfo b mark')?.textContent==='访谈提纲','file name highlighted')
  press('#asNotes')
  assert(all('.moment').length===1,'search by attached file name after reopening')
  const attachment=q('.strip [data-open-file]')
  assert(attachment?.offsetWidth>0&&attachment.querySelector('mark')?.textContent==='访谈提纲','matching file is the brief preview')
  const rect=attachment.getBoundingClientRect()
  assert(memoWorkspace.attachmentAt(rect.x+rect.width/2,rect.y+rect.height/2)===attachment.dataset.attachmentId,
   'native drag resolves the visible file in the list')
  attachment.dispatchEvent(new MouseEvent('dblclick',{detail:2,bubbles:true}))
  await until(()=>!attachment.hasAttribute('aria-busy'),'open attachment from the list after reopening')
  press('.moment .noteText')
  assert(q('.memoAttachment')?.textContent.includes('访谈提纲.txt'),'reload file attachment')
  assert(q('[data-open-file]').dataset.attachmentId===attachment.dataset.attachmentId,'list and editor refer to the same file')
  const exportedRuns=memoParagraphs(q('.prose').innerHTML).flatMap(p=>p.runs||[])
  assert(exportedRuns.some(run=>run.highlight==='e6c7ff'),'reload colored highlights')
  press('[data-save-file]')
  await until(()=>q('#notice').textContent==='已保存附件副本','save attachment after reopening')
  input('#keyword','')
  view('all')
  press('#batchExport');press('#batchNext')
  await until(()=>q('#folderAction').textContent==='更改','restored destination')
  press('input[value="many"]');press('#writeFile')
  await until(()=>q('#revealExport'),'split export')
  assert(q('.doneInfo b').textContent.includes('3 个文件'),'three files')
  press('#revealExport')
  await until(()=>!q('#sheet').open,'reveal three files')
  view('b2')
  assert(q('#new').textContent==='新建日志','category ignores the restored quick draft')
  press('#new')
  assert(!q('.article h1').textContent&&!q('.prose').textContent&&q('#nBook').textContent==='生活日常','blank category editor')
  input('.prose','重启后单独记录')
  press('#return')
  await until(()=>q('#sheet').open,'new log asks before creation')
  press('#keepEditing')
  assert(q('.prose').textContent==='重启后单独记录','continue editing the same log')
  press('#return')
  await until(()=>q('#sheet').open,'ask again on return')
  press('#saveAndLeave')
  await until(()=>all('.moment').length===2,'new record in the selected category')
  press('#new')
  assert(!q('.prose').textContent&&q('#record').disabled,'next log starts empty')
  const pending=new DataTransfer()
  pending.items.add(new File(['测试附件内容'],'访谈提纲.txt',{type:'text/plain'}))
  q('#files').files=pending.files
  q('#files').dispatchEvent(new Event('change'))
  await until(()=>q('[data-save-file]'),'pending attachment')
  press('[data-save-file]')
  await until(()=>q('#notice').textContent==='已保存附件副本','save a copy without creating a log')
  press('#return')
  await until(()=>q('#sheet').open,'attachment alone requires confirmation')
  press('#discardEdit')
  await until(()=>q('#new'),'discard pending attachment')
  await flush()
  assert(all('.moment').length===2,'attachment copy does not create a log')
  view('day')
  assert(q('#quickTitle').value==='关闭窗口时自动保存'&&q('#thought').textContent==='保存到本机草稿','category creation preserves the restored quick draft')
 }
 return
}
if(stage==='dashboard'){
 assert(section==='dashboard'&&$('.dashboard')&&!webID,'dashboard is the first screen')
 assert($('.wg-all-clear')&&$('.wg-empty'),'empty database')
 click('[data-section=project]')
 assert($('.wg-empty'),'no projects')
 const projects=['WorkNook 迭代','官网改版','品牌资料库','阅读笔记','个人工具集'].map((name,i)=>({
  id:uuid(),type:'project',name,user:i<3?'公司':'个人',materialFolder:uuid(),iconIndex:[24+2*projectIcons.length,0,4,26,6][i]
 }))
 const mail=Array.from({length:6},(_,i)=>({type:'mail',id:uuid(),user:'test'+i+'@example.test',url:i<3?providers.Outlook:providers.Gmail}))
 const accounts=Array.from({length:8},(_,i)=>({type:'account',id:uuid(),user:'test'+i,url:i<5?'https://github.com':'https://figma.com'}))
 db.items=[...projects,...mail,...accounts]
 db.todos=['核对发版回归清单','整理官网导航结构','撰写更新说明','确认首页文案','归档品牌源文件',
  '整理本周阅读摘录','统一应用图标尺寸','梳理旧版页面','归档常用脚本'].map((name,i)=>({
   id:uuid(),name,status:i<2?'doing':i<6?'pending':'done',projectKey:projectKey(projects[[0,1,0,1,2,3,0,1,4][i]])
  }))
 await render()
 assert($$('.wg-slice').length===6&&$$('.wg-note').length===2,'ring shows unfinished tasks and previews active ones')
 assert($$('.wn-fraction').map(node=>node.textContent.replace(/\D/g,'')).join()==='01,01,13,13,11','direct completion counts in ascending order')
 assert($$('.wg-project-link').map(node=>node.dataset.record).join() === [2,3,0,1,4].map(i=>projects[i].id).join(),'equal progress retains project order')
 assert(!$('.dashboard').textContent.includes('@example.test'),'hide mailbox addresses')
}
// Use WebKit's hit test at the middle radius, not a direct call to the chart handler.
const hoverArc=degrees=>{
 const wheel=$('.wg-wheel svg').getBoundingClientRect()
 const angle=degrees*Math.PI/180
 const clientX=wheel.left+wheel.width*(.5+.37*Math.sin(angle))
 const clientY=wheel.top+wheel.height*(.5-.37*Math.cos(angle))
 const path=document.elementFromPoint(clientX,clientY)
 assert(path?.matches('[data-hit]'),'pointer lands on a stable arc target')
 path.dispatchEvent(new PointerEvent('pointerover',{pointerType:'mouse',bubbles:true,clientX,clientY}))
 assert($$('.wg-slice.is-raised').length===1&&$('.wg-slice.is-raised').dataset.piece===(path.dataset.hit||path.dataset.state),'hover raises the matching segment immediately')
 return path
}
if(stage==='dashboard-hover'){
 hoverArc(30)
 assert($('.wg-note.is-lit')?.dataset.record===db.todos[0].id,'single task preview follows first arc')
 hoverArc(150)
 assert($('.wg-note.is-lit')?.dataset.record===db.todos[2].id&&$$('.wg-slice.is-muted').length===5,'fast pointer changes highlight a different status')
}
if(stage==='dashboard-wide'){
 assert($('.dashboard').scrollWidth<=$('.dashboard').clientWidth,'no horizontal scrolling')
 click('[data-choose=pending]')
 assert($$('.wg-note').length===4,'preview pending')
 click('[data-choose=doing]')
 click('.wg-expand[data-expand="'+todoProject(db.todos[0].projectKey).id+'"]')
 assert(section==='dashboard'&&$$('.wg-inset:not([hidden]) .wg-related').length===3,'expand directly linked tasks')
 todoStatus='doing'
 click('.wg-inset:not([hidden]) .wg-related:last-child')
 assert(section==='todo'&&!todoStatus&&current()===db.todos[6]&&$('.todoRows .selected'),'open completed task with all statuses')
 await run('dashboard')
}
if(stage==='dashboard-board'){
 click('[data-section=todo]')
 assert($$('.wg-lane').length===3&&$$('.wg-note').length===9,'all three states in board')
}
if(stage==='dashboard-projects'){
 assert(!$('.wg-floating,.wg-lane.is-target,.wg-note.is-moving'),'drag presentation cleared')
 assert(db.todos[2].status==='doing'&&$$('.wg-lane[data-flow=doing] .wg-note').length===3,'move task and update dashboard')
 assert($('.dashboard').scrollHeight<=$('.dashboard').clientHeight+1,'board scrolls in lanes only')
 click('[data-section=project]')
 assert($('.wg-host.is-open [data-section=project][aria-pressed=true]')&&!$('[data-section=todo][aria-pressed=true]'),'only project tile is active')
 assert($$('.wn-collection').length===2&&$$('.wg-task').length===3,'owner groups with task preview')
 click('.wn-collection:last-child .wn-preview')
 assert($('.wn-project-title').textContent==='阅读笔记'&&$$('.wg-task').length===1,'preview personal project')
}
if(stage==='dashboard-links'){
 click('.wn-project-title')
 assert(section==='project'&&current().name==='阅读笔记','open selected project')
 await run('dashboard')
 click('[data-module=account]')
 assert(section==='account'&&$('.accountDetail'),'direct account shortcut')
 await run('dashboard')
 click('[data-module=mail]')
 assert(section==='mail'&&$('.mailDetail'),'direct mail shortcut')
 db.todos.push(...Array.from({length:30},(_,i)=>({id:uuid(),name:'事项 '+i,status:'pending',projectKey:db.todos[0].projectKey})))
 await run('dashboard')
 assert($$('.wg-slice').length===2,'large sets are grouped')
 click('[data-choose=pending]')
 const pending=db.todos.filter(t=>t.status==='pending')
 $('.wg-previews').scrollTop=120
 const arc=hoverArc(15)
 assert($$('.wg-note').length===3&&$('.wg-slice.is-raised').dataset.piece==='doing','group hover temporarily overrides pinned preview')
 arc.dispatchEvent(new PointerEvent('pointerout',{pointerType:'mouse',bubbles:true,relatedTarget:$('.wg-wheel svg')}))
 assert(!$('.wg-slice.is-raised')&&$('[data-choose=pending].is-fixed'),'leaving grouped arc restores pin')
 assert($('.wg-previews').scrollTop===120,'restoring a pin preserves its reading position')
 $('.wg-previews').scrollTop=0
 assert($$('.wg-note').length===pending.length&&$('.wg-previews').scrollHeight>$('.wg-previews').clientHeight,'long previews scroll')
 const progressRow=$$('.wg-entry').find(row=>row.getAttribute('aria-label')==='WorkNook 迭代')
 assert(progressRow.querySelector('.wn-fraction').textContent.trim()==='已完成 1/33','one continuous bar for all linked tasks')
 progressRow.querySelector('.wg-expand').click()
 assert($$('.wg-linked .wg-related').length===33&&$('[data-panel=project] .wg-scroll').scrollHeight>$('[data-panel=project] .wg-scroll').clientHeight,'long project expands and scrolls')
 progressRow.querySelector('.wg-expand').click()
 const extraTask=db.todos.at(-1)
 extraTask.status='done'
 await render()
 assert($$('.wn-fraction').map(node=>node.textContent.trim()).join()==='已完成 0/1,已完成 0/1,已完成 2/33,已完成 1/3,已完成 1/1','sort by completion ratio even when the completed count is higher')
 extraTask.status='pending'
 await render()
 click('[data-choose=pending]')
}
// WebKit may pause transitions while the test window is offscreen.
if(stage.startsWith('dashboard')){
 for(const animation of $('.dashboard').getAnimations({subtree:true}))animation.finish()
}
if(stage==='mailbox-add'){
 const enter=(id,value)=>{
  const field=$('#'+id)
  field.value=value
  field.dispatchEvent(new Event('input',{bubbles:true}))
 }
 const selected=()=>$('.provider[aria-pressed=true]')?.dataset.id
 const submit=()=>$('.mailboxForm [type=submit]')
 assert($('#first')&&submit().disabled&&submit().textContent==='保存','empty mailbox starts with Save')
 $('#user').focus()
 $('#pass').value='mail-fixture'
 enter('user','fixture@GMAIL.com')
 assert(selected()==='Gmail'&&submit().textContent==='保存并打开登录页','typed address selects Gmail')
 assert(document.activeElement===$('#user')&&$('#pass').value==='mail-fixture','inference leaves focus and password alone')
 enter('user','fixture@hotmail.com')
 assert(selected()==='Outlook','inference follows a corrected address')
 enter('user','fixture@unknown.example')
 assert(!selected()&&!submit().disabled&&submit().textContent==='保存','unknown domain can be saved without a provider')
 await submitForm()
 const saved=current()
 assert(saved.user==='fixture@unknown.example'&&saved.url===''&&!webID&&!tabsFor(saved.id).length&&$('.mailDetail'),
  'save-only opens details without a browser tab')
 assert(JSON.parse(await native('load')).items[0].pass==='mail-fixture','save-only persists the mailbox password')
 act('open')
 assert($('#toast').textContent.includes('请先添加邮箱登录网址')&&document.activeElement===$('#url')&&!webID,
  'opening without a URL shows the reminder and focuses the URL field')
 $('#url').value='mail.unknown.example'
 await submitForm()
 assert(current().id===saved.id&&current().pass===saved.pass&&current().url==='https://mail.unknown.example/'&&!webID&&!$('#toast.show'),
  'adding the first URL keeps the mailbox ID and password')
 act('new')
 await provider('custom')
 enter('user','custom@gmail.com')
 enter('url','mail.custom.example')
 assert(selected()==='custom'&&submit().textContent==='保存并打开登录页','manual custom provider overrides inference')
 enter('url','')
 assert(submit().textContent==='保存'&&!submit().disabled,'clearing the optional URL switches to Save')
 await submitForm()
 assert(current().url===''&&!webID&&!tabsFor(current().id).length,'custom mailbox also saves without a URL')
 act('new')
 enter('user','fixture@gmail.com')
 await submitForm()
 assert(current().url===providers.Gmail&&webID===current().id&&lastTab(current().id)?.primary,'auto-matched Gmail opens in its home tab')
}
if(stage==='duplicate-add'){
 const origin=new URL(originURL).origin
 const platform={id:'duplicate-site',name:'测试网站',url:origin+'/sign-in'}
 const mail={type:'mail',id:uuid(),url:origin+'/mail',user:'duplicate@example.test',pass:'original-mail'}
 const account={type:'account',id:uuid(),url:platform.url,user:'duplicate@example.test',pass:'original-account',
  platformId:platform.id,platformName:platform.name}
 db.items=[mail,account]
 db.accountPlatforms=[platform]
 await native('save',JSON.stringify(db))
 await render()
 for(const original of [mail,account]){
  const type=original.type
  await run(type)
  act('new')
  if(type==='mail')await provider('custom')
  else click('[data-act=pickPlatform][data-id='+platform.id+']')
  const form=$('#dialog'), login=$('#user'), password=$('#pass'), url=$('#url')
  const loginValue='Duplicate@example.test', passwordValue='duplicate-'+type
  login.value=loginValue
  password.value=passwordValue
  url.value=original.url
  const before=await native('load')

  await submitForm()
  const popup=$('#duplicateDialog')
  assert(popup?.open&&popup.querySelector('h2').textContent===names[type]+'已存在',type+' shows the duplicate confirmation')
  assert(popup.querySelector('.hint').textContent.includes(loginValue),type+' confirmation identifies the duplicate login')
  assert(document.activeElement===popup.querySelector('.cancel'),type+' focuses Cancel by default')
  assert(await native('load')===before,type+' waits for confirmation before saving')

  click('#duplicateDialog .cancel')
  await wait()
  assert(!$('#duplicateDialog')&&$('#dialog')===form&&document.activeElement===login,type+' cancel returns to the original form')
  assert(login.value===loginValue&&password.value===passwordValue&&url.value===original.url,type+' cancel preserves the draft')
  assert(await native('load')===before,type+' cancel leaves the library untouched')

  await submitForm()
  assert($('#duplicateDialog')?.open,type+' asks again on resubmit')
  click('#duplicateDialog .primary')
  await wait()
  assert(!$('#duplicateDialog')&&!$('#dialog'),type+' continue closes both dialogs after saving')
  const records=JSON.parse(await native('load')).items.filter(r=>r.type===type)
  const saved=records.find(r=>r.id!==original.id), previous=records.find(r=>r.id===original.id)
  assert(records.length===2&&saved?.id===current()?.id&&saved.user===loginValue&&saved.pass===passwordValue,
   type+' continue saves and selects exactly one new record')
  assert(previous?.user===original.user&&previous?.pass===original.pass&&previous?.url===original.url&&saved.url===original.url,
   type+' both records and their own credentials persist')
 }
}
if(stage==='search'){
 const record=(type,name,url,user,note='',extra={})=>({id:uuid(),type,name,url,user,note,...extra})
 const mail=record('mail','我的邮箱','https://mail-a.example.test/','first@example.test')
 const detected=record('mail','工作','https://mail-a.example.test/','','待处理的邮件',{detectedAccount:'second@example.test'})
 const otherMail=record('mail','备用','https://mail-b.example.test/hidden','third@example.test')
 const account=record('account','我的账号','https://login.example.test/','one@example.test','',{platformName:'我的平台'})
 const otherAccount=record('account','测试账号','https://login.example.test/private','two@example.test','测试的说明',{platformName:'我的平台'})
 const project=record('project','我的项目','https://project.example.test/','个人')
 const otherProject=record('project','Codex','https://other.example.test/private','公司','需要处理的记录')
 const extraProjects=Array.from({length:12},(_,i)=>record('project','项目 '+(i+1),'','个人'))
 db.items=[mail,detected,otherMail,account,otherAccount,project,otherProject,...extraProjects]
 const task={id:uuid(),name:'得到的',status:'pending',note:'',projectKey:project.id}
 db.todos=[task,{id:uuid(),name:'等等',status:'done',note:'要做的工作',projectKey:otherProject.id}]
 await native('save',JSON.stringify(db))
 await render()
 const search=value=>{$('#q').value=value;$('#q').oninput()}
 const results=()=>$$('.entries .item').map(row=>row.dataset.id).join()
 const openFilter=()=>{
  click('#filterButton')
  const menu=$('#filterMenu'),box=$('.searchBox').getBoundingClientRect(),rect=menu.getBoundingClientRect()
  assert(!menu.hidden&&$('#filter').hidden&&$('#filterButton').getAttribute('aria-expanded')==='true','custom filter opens')
  assert(rect.left>=box.left-1&&rect.right<=box.right+1&&rect.top>=box.bottom&&rect.bottom<innerHeight,'menu stays in list column')
  assert(document.activeElement===menu.querySelector('[aria-checked=true]'),'selected option receives focus')
 }
 const filterBy=label=>{
  openFilter()
  const option=$$('#filterMenu button').find(el=>el.textContent===label)
  assert(option,'filter option '+label)
  option.click()
  assert($('#filterMenu').hidden&&$('#filterButton').classList.contains('active')&&$('.applied span').textContent===label,'choose and display filter')
 }
 search('的')
 assert(results()===mail.id,'mail search excludes notes')
 search('second@example.test')
 assert(results()===detected.id&&$('.entries .item small').textContent==='second@example.test','search identified address')
 filterBy('mail-b.example.test')
 assert(!results(),'mail search and filter intersect')
 act('clearFilter')
 assert(results()===detected.id,'clearing filter retains search')
 await run('account')
 search('我的平台')
 assert(results()===account.id+','+otherAccount.id,'account search matches the website name')
 search('我的账号')
 assert(!results(),'search excludes the old account alias')
 search('测试的说明')
 assert(!results(),'account search excludes notes')
 search('two@example.test')
 assert(results()===otherAccount.id&&$('.entries .item').textContent.trim()==='two@example.test','matched login appears once')
 search('private')
 assert(!results(),'account excludes URL paths')
 search('login.example.test')
 assert(results()===account.id+','+otherAccount.id&&$$('.entries .item small').every(el=>el.textContent==='login.example.test'),'domain matches visible in account rows')
 filterBy('我的平台')
 assert($$('.entries .item').length===2,'account platform filter')
 await run('project')
 search('的')
 assert(results()===project.id,'project search excludes notes')
 search('公司项目')
 assert(!results(),'project search excludes owner groups')
 search('other.example.test')
 assert(results()===otherProject.id,'project search matches displayed domain')
 filterBy('个人')
 assert(!results(),'project owner filter intersects search')
 await run('todo')
 search('的')
 assert(results()===task.id,'todo search matches title')
 openFilter()
 document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))
 assert(document.activeElement===$('#filterMenu').lastElementChild,'filter keyboard end')
 document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
 assert($('#filterMenu').hidden&&$('#q').value==='的'&&document.activeElement===$('#filterButton'),'escape closes filter before clearing search')
 filterBy('我的项目')
 assert(results()===task.id,'todo project filter')
 openFilter()
 $('#q').click()
 assert($('#filterMenu').hidden,'outside click closes filter')
 act('clearFilter')
 search('')
 assert($$('.todoGroup').length===2+extraProjects.length,'all projects appear without a task search')
 filterBy('项目 1')
 const emptyProject=extraProjects[0]
 const groupAdd=()=>$('.todoGroup [data-act=newProjectTodo][data-id="'+emptyProject.id+'"]')
 assert(!results()&&$$('.todoGroup').length===1&&groupAdd()?.closest('.todoGroup').querySelector('.projectCount').textContent==='0'&&$('.welcome'),'filtered empty project shows a zero count and an add button')
 groupAdd().click()
 assert($('#dialog').dataset.projectKey===emptyProject.id&&!$('#todoProject,.todoPicker'),'empty project assignment is fixed')
 $('#todoName').value='首条项目待办'
 await submitForm()
 const first=current()
 assert(first?.projectKey===emptyProject.id&&results()===first.id&&$('#filter').value===emptyProject.id,'first todo is selected within its project filter')
 assert(JSON.parse(await native('load')).todos.find(t=>t.id===first.id)?.projectKey===emptyProject.id,'first todo is saved to the chosen project')
 act('delete')
 await submitForm()
 assert(!results()&&groupAdd(),'project remains available after deleting its last todo')
 act('clearFilter')
 assert(results()===task.id+','+db.todos[1].id,'empty filter clears and restores results')
 openFilter()
 assert($('#filterMenu').scrollHeight>$('#filterMenu').clientHeight,'long filter menu scrolls')
}
if(stage==='search-filter'){
 const menu=$('#filterMenu')
 assert(!menu.hidden,'filter menu stays open at compact width')
 const rect=menu.getBoundingClientRect(),box=$('.searchBox').getBoundingClientRect()
 assert(rect.left>=box.left-1&&rect.right<=box.right+1&&rect.bottom<innerHeight,'compact filter fits')
 const options=$$('#filterMenu button')
 document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))
 assert(document.activeElement===options.at(-1)&&menu.scrollTop>0,'keyboard focus scrolls long menu')
 options.at(-1).dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))
 assert(document.activeElement===options[0]&&menu.scrollTop===0,'home returns to top of menu')
}
if(stage==='todos'){
 await run('todo')
 assert(!items().length&&$('.welcome'),'old workspace without todos')
 act('new')
 assert($('#dialog.todoEditor[aria-modal=true]')&&$('#root').inert&&$('.welcome'),'modal above empty state')
 $('#todoProject').value='不应创建'
 act('close')
 assert(!todoProjects().length,'cancel creates no project')
 const create=async(name,project,status,note='')=>{
  act('new')
  $('#todoName').value=name
  $('#todoProject').value=project
  $('#todoNote').value=note
  $('#dialog.todoEditor input[value="'+status+'"]').click()
  await submitForm()
  assert(current()?.name===name&&!$('#dialog')&&!$('#root').inert,'create '+name)
 }
 await create('修复已知问题并发布更新','网上留言簿','done')
 await create('配置实时消息通知','网上留言簿','done')
 await create('支持多语言切换','AI 工作台','doing')
 await create('优化任务卡片布局','AI 工作台','pending')
 await create('整理接口文档','日志管理助手','pending')
 await create('完善日志查询功能',' 日志管理助手 ','doing','完善日志级别筛选、关键词搜索及实时增量加载。')
 assert(todoProjects().length===3&&$$('.todoGroup').length===3,'one project per name')
 assert($$('.todoTabs span').map(e=>e.textContent).join()==='6,2,2,2','status counts')
 assert($('.todoLink').textContent.includes('日志管理助手'),'project linked')
 assert($$('.todoGroup .groupToggle .logo').length===3&&!$('.todoRows .logo,.todoCircle'),'project marks appear once per group')
 const key=current().projectKey
 $('#filter').value=key
 $('#filter').onchange()
 assert($$('.item').length===2&&$('.applied span').textContent==='日志管理助手','project filter')
 click('.todoGroup [data-act=newProjectTodo]')
 assert($('#dialog').dataset.projectKey===key&&!$('#todoProject,.todoPicker'),'group addition fixes the project')
 assert($('.todoLink')&&document.activeElement===$('#todoName'),'retain details behind focused dialog')
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
 assert(!$('#dialog')&&!$('#root').inert&&$('#filter').value===key,'escape preserves project filter')
 act('clearFilter')
 const pending=items().find(t=>t.status==='pending')
 await select(pending.id)
 const choices=$('.todoSheet .todoChoices')
 click('.todoSheet input[value=done]')
 await wait()
 assert(current().status==='done'&&choices===$('.todoSheet .todoChoices'),'quick complete without replacing the slider')
 assert(JSON.parse(await native('load')).todos.find(t=>t.id===pending.id).status==='done','quick status is saved')
 click('.todoSheet input[value=pending]')
 await wait()
 assert(current().status==='pending','quick reopen')
 await select(items().find(t=>t.name==='完善日志查询功能').id)
 const card=$('main > .todoSheet.detail').getBoundingClientRect(),pane=$('main').getBoundingClientRect()
 assert(Math.abs(card.left+card.right-pane.left-pane.right)<2&&Math.abs(card.top+card.bottom-pane.top-pane.bottom)<40,'centered todo card')
}
if(stage==='todo-group-menu'){
 click('#todoGrouping')
 assert(!$('#todoGroupingMenu').hidden&&$('#todoGroupingMenu [aria-checked=true]').dataset.mode==='project','open custom grouping menu')
}
if(stage==='todo-group-status'){
 $('#todoGroupingMenu button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
 assert($('#todoGroupingMenu').hidden&&document.activeElement===$('#todoGrouping'),'escape closes grouping menu')
 click('#todoGrouping')
 click('#todoGroupingMenu [data-mode=status]')
 assert($('#todoGroupingMenu').hidden&&$$('.todoStateIcon').length===3,'distinct status group icons')
 assert($$('.todoRows .logo').length===6&&!$('.todoRows .todoBadge'),'project marks beside each status-grouped todo')
}
if(stage==='todo-filter'){
 click('.todoTabs [data-id=doing]')
 assert($('.todoGroupBy').hidden&&$$('.todoRows .item').length===2,'hide grouping choice when viewing one state')
 const id=current().id
 click('.todoSheet input[value=done]')
 await wait()
 assert(todoStatus===''&&current().id===id&&current().status==='done','changing filtered task keeps its detail visible')
 assert(!$('.todoGroupBy').hidden&&$$('.todoStateIcon').length===3,'restore grouping when task changes state')
 click('.todoSheet input[value=doing]')
 await wait()
 click('.todoTabs [data-id=doing]')
 assert($('.todoGroupBy').hidden,'single state filter stays compact')
 click('.todoGroup [data-act=newProjectTodo][data-id="'+current().projectKey+'"]')
 assert($('#dialog').elements.status.value==='doing'&&!$('#todoProject'),'filtered project group fixes the project and inherits the active status')
 act('close')
 const actions=$('.todoFileActions'),buttons=actions.querySelectorAll('button')
 assert(actions.scrollWidth===actions.clientWidth&&buttons[0].offsetTop===buttons[1].offsetTop&&
  [...buttons].every(button=>button.scrollWidth===button.clientWidth),'both file actions fit on one row at compact width')
}
if(stage==='todo-edit'){
 click('.todoTabs button')
 act('edit')
 const editor=$('#dialog.todoEditor')
 assert(editor&&$('#todoProject').dataset.key===current().projectKey&&editor.elements.status.value==='doing','edit project and status')
 assert(editor.scrollWidth===editor.clientWidth&&editor.scrollHeight===editor.clientHeight,'compact dialog fits')
 const savedName=current().name
 $('#todoName').value='保留草稿'
 click('#dialog [data-act=delete]')
 act('close')
 assert($('#todoName').value==='保留草稿'&&current().name===savedName,'cancel deletion retains edits')
 act('close')
 assert(!$('#dialog')&&$('.todoSheet h1').textContent===savedName,'cancel leaves details unchanged')
 act('edit')
}
if(stage==='todo-finish'){
 $('#dialog.todoEditor input[value=done]').click()
 await submitForm()
 const key=current().projectKey
 assert(current().status==='done'&&JSON.parse(await native('load')).todos.length===6,'saved status and todos')
 click('#todoGrouping')
 click('#todoGroupingMenu [data-mode=status]')
 assert($$('.todoGroup strong').map(e=>e.textContent).join()==='待办,进行中,已完成','group by status')
 click('.todoGroup [data-act=new][data-id=doing]')
 assert($('#dialog').elements.status.value==='doing'&&$('#todoProject'),'status group preselects status and allows choosing a project')
 act('close')
 click('.todoTabs [data-id=done]')
 assert($('.todoGroupBy').hidden&&$$('.todoGroup').length===todoProjects().length&&$$('.item').length===3,'single state grouped by project')
 assert($$('.todoGroup .projectCount').map(e=>e.textContent).join()==='2,1,0','project groups follow the displayed counts in descending order')
 click('.todoTabs button')
 assert(!$('.todoGroupBy').hidden&&$('#todoGroupingMenu [aria-checked=true]').dataset.mode==='status','restore grouping')
 $('#q').value='实时增量'
 $('#q').oninput()
 assert(!$$('.item').length,'search excludes notes')
 $('#q').value='日志管理助手'
 $('#q').oninput()
 assert(!$$('.item').length,'search excludes project name')
 $('#q').value='日志查询'
 $('#q').oninput()
 assert($$('.item').length===1&&current().projectKey===key,'search task name')
 const completed=current()
 const pending=projectTodos(key).find(t=>t.status==='pending')
 act('todoProject')
 await wait()
 assert(section==='project'&&current().id===key&&$('.materials'),'project details')
 const count=()=>$('.selected ~ .projectTodoCount')
 assert(count().textContent==='2'&&count().getAttribute('aria-expanded')==='false','count includes completed tasks, initially collapsed')
 count().click()
 assert($('.selected').closest('.projectBranch').querySelectorAll('.projectTodo').length===2,'project lists tasks of every status')
 act('edit')
 $('#name').value='日志查询'
 $('#url').value='https://example.test/'
 await submitForm()
 const changed=current()
 assert(changed.id!==key&&changed.materialFolder===key,'profile changed, directory retained')
 nav('todo')
 assert($('.todoLink').textContent.includes(changed.name),'link follows rename')
 click('.todoTabs [data-id=done]')
 $('#filter').value=key
 $('#filter').onchange()
 $('#q').value='日志查询'
 $('#q').oninput()
 act('todoProject')
 assert(current()===changed&&$('.projectDetail')&&!webID,'jump always shows details')
 assert(count().textContent==='2'&&count().getAttribute('aria-expanded')==='false','stable count after address edit and reentry')
 count().click()
 click('[data-act=projectTodo][data-id="'+pending.id+'"]')
 await wait()
 assert(section==='todo'&&current()===pending&&$('.todoSheet h1').textContent===pending.name,'project task opens its exact todo detail')
 assert(!todoStatus&&!$('#q').value&&!$('#filter').value&&$('.entries .selected').dataset.id===pending.id,'jump reveals task through previous status, search and project filters')
 assert(document.activeElement===$('.entries .selected'),'focus follows the linked task')
 act('todoProject')
 count().click()
 click('[data-act=todoMaterials][data-id="'+completed.id+'"]')
 assert(section==='project'&&$('.todoSheet h1').textContent===completed.name,'task name opens files in project tree')
 click('[data-act=projectTodo][data-id="'+completed.id+'"]')
 await wait()
 act('addTodoMaterials')
 await wait()
 assert(section==='project'&&$('.materials').dataset.owner==='todo:'+completed.id&&$('#dialog.materialDialog'),'add opens the selected task import dialog directly')
 await attachFile()
 let rejected=false
 try{await native('save',JSON.stringify(db),{removeTodos:[completed.id]})}catch{rejected=true}
 assert(rejected,'cannot retire files while their task is still saved')
 act('todoProject')
 assert(current()===changed&&$('.projectOverview')&&!$('.todoSheet')&&!webID,'preview links back to the project')
 click('[data-act=projectTodo][data-id="'+completed.id+'"]')
 await checkTodoFiles(completed)
 act('edit')
 const targetKey=projectKey(todoProjects().find(p=>p.name==='AI 工作台'))
 click('#todoPickerButton')
 assert(!$('#todoProjectMenu').hidden&&$('#todoProjectMenu [aria-selected=true]').dataset.key===key,'show current project')
 $('#todoProject').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
 assert($('#todoProjectMenu').hidden&&$('#dialog.todoEditor'),'escape only closes the project menu')
 click('#todoProject')
 click('#todoProjectMenu [data-key="'+targetKey+'"]')
 assert($('#todoProjectMenu').hidden&&$('#todoProject').value==='AI 工作台','pick project from menu')
 $('#todoName').value='重命名并转移任务'
 await submitForm()
 assert($('.todoLink').textContent.includes('AI 工作台'),'reassign existing project')
 await checkTodoFiles(completed)
 act('delete')
 await submitForm()
 assert(items().length===5&&todoProjects().length===3,'delete only todo')
 rejected=false
 try{await native('materials','todo:'+completed.id,{op:'list'})}catch{rejected=true}
 assert(rejected,'removed task cannot read files')
 await init()
 assert(items().length===5&&items().filter(t=>t.status==='done').length===2,'reopen saved library')
}
if(stage==='todo-project-owner'){
 act('new')
 $('#todoName').value='评测平台任务'
 const input=$('#todoProject')
 input.value='评测平台 MedUniBench'
 input.dispatchEvent(new Event('input'))
 assert(!$('.todoOwner').hidden,'show owner for new project')
 click('.todoOwner [value=公司]')
 assert($('#dialog').elements.owner.value==='公司','select company owner')
 assert($('#dialog').scrollHeight===$('#dialog').clientHeight,'new owner fits compact dialog')
}
if(stage==='todo-project-tree'){
 await submitForm()
 const parent=todoProject(current().projectKey)
 assert(parent.name==='评测平台 MedUniBench'&&parent.user==='公司','todo creates company project')
 act('edit')
 assert($('.todoOwner').hidden,'existing project inherits owner')
 $('#todoProject').value='编辑时的新项目'
 $('#todoProject').dispatchEvent(new Event('input'))
 assert(!$('.todoOwner').hidden,'editing can create a new project')
 click('.todoOwner [value=公司]')
 await submitForm()
 const editedProject=todoProject(current().projectKey)
 assert(editedProject.name==='编辑时的新项目'&&editedProject.user==='公司','editing creates company project')
 act('edit')
 click('#todoPickerButton')
 click('#todoProjectMenu [data-key="'+projectKey(parent)+'"]')
 assert($('.todoOwner').hidden,'existing project hides owner picker')
 await submitForm()
 act('todoProject')
 await wait()
 const parentRow=()=>$('.actionRow [data-act=rowMore][data-id="'+parent.id+'"]')
 const addChild=async(name,url)=>{
  parentRow().click()
  click('#rowMenu [data-option=addChild]')
  assert($('.parentProjectName').textContent.includes(parent.name)&&!$('[name=owner]'),'child inherits parent owner')
  $('#name').value=name
  $('#url').value=url
  await submitForm()
  assert(current().name===name&&current().parentKey===projectKey(parent)&&current().user==='公司','create '+name)
  return current()
 }
 const portal=await addChild('门户端','http://portal.example.test:2076/')
 assert(portal.url==='http://portal.example.test:2076/','child keeps its HTTP URL')
 const ops=await addChild('运营端','ops.example.test')
 const toggle=()=>$('.projectBranchToggle[data-id="'+projectKey(parent)+'"]')
 const branch=()=>toggle().closest('.projectBranch').querySelector(':scope > .projectChildren:not(.projectTasks)')
 assert(branch().contains($('.selected'))&&$('.ownerLabel').textContent.includes(parent.name),'nested detail and breadcrumb')
 assert($$('.projectChildren .item').length===2&&$('.projectGroup:last-child .projectCount').textContent===String(todoProjects().filter(p=>!p.parentKey&&p.user==='公司').length),'count top-level projects')
 toggle().click()
 assert(branch().hidden&&!listed().includes(portal)&&!listed().includes(ops),'collapse excludes children from keyboard navigation')
 $('#q').value='portal.example.test'
 $('#q').oninput()
 assert(current()===portal&&!branch().hidden,'search selects matching child')
 $('#q').value=''
 $('#q').oninput()
 assert(current()===ops&&branch().hidden,'clear search restores collapsed branch')
 toggle().click()
 click('.projectChildren [data-act=rowMore][data-id="'+portal.id+'"]')
 assert($('#rowMenu [data-option=addChild]'),'subprojects can have children')
 closeRowMenu()
 parentRow().click()
 click('#rowMenu [data-option=edit]')
 click('[name=owner][value=个人]')
 $('#name').value='评测平台'
 $('#url').value='platform.example.test'
 await submitForm()
 const updatedParent=todoProject(projectKey(parent))
 assert(updatedParent.id!==parent.id&&updatedParent.user==='个人'&&portal.user==='个人'&&ops.user==='个人','parent URL and owner edits retain both children')
 assert(projectParent(portal)===updatedParent&&$('.ownerLabel').textContent.includes('评测平台'),'parent path follows rename')
 click('.projectChildren [data-act=select][data-id="'+portal.id+'"]')
 click('.projectBranch .actionRow [data-act=rowMore][data-id="'+updatedParent.id+'"]')
}
if(stage==='todo-tree-materials'){
 closeRowMenu()
 const parent=todoProjects().find(p=>p.name==='评测平台')
 const portal=todoProjects().find(p=>p.name==='门户端')
 const ops=todoProjects().find(p=>p.name==='运营端')
 const rowNew=project=>{
  click('.actionRow [data-act=rowMore][data-id="'+project.id+'"]')
  click('#rowMenu [data-option=newTodo]')
 }
 $('#q').value='portal.example.test'
 $('#q').oninput()
 assert(current()===portal,'child search shows its parent as context')
 rowNew(parent)
 const before=await native('load')
 $('#todoName').value='取消的评测任务'
 click('#dialog .cancel')
 assert(!$('#dialog')&&current()===portal&&await native('load')===before,'cancel keeps the search selection and library')
 const add=async(name,project,status)=>{
  if(current()===project)act('newProjectTodo')
  else rowNew(project)
  const form=$('#dialog.todoEditor')
  assert(form?.dataset.projectKey===projectKey(project)&&!$('#todoProject'),'project creation fixes the association to the clicked project')
  assert(form.textContent.includes(projectPath(project))&&document.activeElement===$('#todoName'),'show the project path and focus the task name')
  assert(form.elements.status.value==='pending','project creation defaults to pending')
  $('#todoName').value=name
  $('#todoNote').value='从项目管理创建'
  click('#dialog .todoChoices [value="'+status+'"]')
  await submitForm()
  const task=JSON.parse(await native('load')).todos.find(t=>t.name===name)
  const leaf=$('.projectTodoName[data-id="'+task?.id+'"]')
  assert(task?.projectKey===projectKey(project)&&task.status===status&&task.note==='从项目管理创建','persist task on the exact project')
  assert(section==='project'&&current()===project&&leaf&&!leaf.closest('[hidden]'),'keep the project open and reveal the new task')
 }
 await add('已完成的评测任务',parent,'done')
 assert(!$('#q').value,'reveal a newly added direct task outside the child search')
 await add('进行中的评测任务',parent,'doing')
 await add('运营端任务',ops,'pending')
 nav('todo')
 click('.todoTabs button')
 click('#todoGrouping')
 click('#todoGroupingMenu [data-mode=project]')
 assert(current().name==='运营端任务'&&current().projectKey===projectKey(ops),'new task is available in todo management')
 click('.todoGroup [data-act=newProjectTodo][data-id="'+projectKey(portal)+'"]')
 assert($('#dialog').textContent.includes(projectPath(portal))&&!$('#todoProject,.todoPicker'),'child group shows a read-only project path')
 $('#todoName').value='门户端任务'
 await submitForm()
 assert(section==='todo'&&current().name==='门户端任务'&&current().projectKey===projectKey(portal),'stay in todo management and select the saved child task')
 assert(JSON.parse(await native('load')).todos.find(t=>t.id===current().id)?.projectKey===projectKey(portal),'group addition persists the exact child project')
 act('todoProject')
 const task=projectTodos(projectKey(portal))[0]
 const leaf=$('.projectTodoName[data-id="'+task.id+'"]')
 const toggle=$('.projectBranchToggle[data-id="'+projectKey(portal)+'"]')
 assert(leaf.closest('.projectBranch')===toggle.closest('.projectBranch'),'task belongs under its own subproject')
 const count=p=>$('.projectTodoCount[data-id="'+projectKey(p)+'"]')
 assert($$('.projectTasks').every(el=>el.hidden)&&!toggle.closest('[hidden]'),'only tasks start collapsed')
 assert(count(parent).textContent==='3'&&count(portal).textContent==='1'&&count(ops).textContent==='1','parent and children count direct tasks separately')
 function checkTaskStatus(row,label){
  const badge=row.querySelector('.todoBadge')
  const bounds=badge.getBoundingClientRect()
  const title=row.querySelector('bdi').getBoundingClientRect()
  const jump=row.querySelector('[data-act=projectTodo]').getBoundingClientRect()
  assert(badge.textContent===label&&bounds.width>20&&bounds.height>10&&getComputedStyle(badge).clipPath==='none','task status text is visible at compact width')
  assert((title.right<=bounds.left||title.bottom<=bounds.top+.5)&&bounds.right<=jump.left,'status fits beside or below the title without overlapping the jump button')
 }
 for(const badge of $$('.projectTodoCount')){
  const row=badge.closest('.actionRow')
  assert(row.querySelector('.truncate').getBoundingClientRect().right<=badge.getBoundingClientRect().left&&
   badge.getBoundingClientRect().right<=row.querySelector('[data-act=rowMore]').getBoundingClientRect().left,'badge fits between title and menu')
 }
 count(parent).click()
 assert(!count(parent).closest('.projectBranch').querySelector(':scope > .projectTasks').hidden&&leaf.closest('[hidden]'),'direct tasks expand independently')
 assert(count(parent).closest('.actionRow').nextElementSibling.matches('.projectTasks'),'direct tasks appear immediately below the project')
 const directTasks=count(parent).closest('.projectBranch').querySelectorAll(':scope > .projectTasks > .projectTodo')
 checkTaskStatus(directTasks[0],'进行中')
 checkTaskStatus(directTasks[1],'已完成')
 count(parent).click()
 count(portal).click()
 assert(!leaf.closest('[hidden]')&&toggle.getAttribute('aria-expanded')==='true','count reveals subproject tasks')
 toggle.click()
 assert(leaf.closest('[hidden]')&&count(portal).getAttribute('aria-expanded')==='false','arrow collapses same tasks')
 toggle.click()
 leaf.click()
 assert(current()===portal&&leaf.classList.contains('selected')&&$('.materials').dataset.owner==='todo:'+task.id,'preview task on another branch')
 await attachFile()
 assert($('.entries').scrollWidth===$('.entries').clientWidth,'tree fits compact width')
 assert(leaf.querySelector('bdi').scrollHeight<=leaf.clientHeight,'task title fits compact tree')
 checkTaskStatus(leaf.closest('.projectTodo'),'待办')
}
if(stage==='todo-material-overview'){
 const portal=todoProjects().find(p=>p.name==='门户端')
 const parent=projectParent(portal),task=projectTodos(projectKey(portal))[0]
 const direct=projectTodos(projectKey(parent))[0]
 const choose=p=>click('.entries .item[data-id="'+p.id+'"]')
 choose(portal)
 assert(!webID&&!$('.tabName')&&$('.materials').dataset.owner===portal.id,'click shows project materials')
 await attachFile('项目资料')
 click('.ownerLabel button')
 const panel=$('.materialTree')
 await panel.refresh()
 assert(current()===parent&&!webID&&!$('.tabName')&&!$('.materials')&&$('.addMaterials'),'parent is an overview with an add button')
 const tree=await native('materials',parent.id,{op:'tree'})
 assert(Object.keys(tree).length===8&&tree[portal.id].length===1&&tree['todo:'+task.id].length===1,'only the current parent, children and their tasks')
 for(const owner of [portal.id,'todo:'+task.id]){
  let denied=false
  try{await native('materials',owner,{op:'tree'})}catch{denied=true}
  assert(denied,'invalid tree owner')
 }
 const branch=()=>$('.treeList [data-branch="'+portal.id+'"]')
 const root=()=>$('.treeList > li:only-child')
 const rootToggle=()=>root().querySelector(':scope > .treeHeading.treeToggle')
 const rootChildren=()=>root().querySelector(':scope > ul')
 const childToggle=()=>branch().querySelector(':scope > .treeHeading.treeToggle')
 const taskBranch=()=>branch().querySelector('[data-branch="todo:'+task.id+'"]')
 const taskToggle=()=>taskBranch().querySelector(':scope > .treeHeading.treeToggle')
 const taskFiles=()=>taskBranch().querySelector(':scope > ul')
 const directRow=()=>rootChildren().querySelector(':scope > [data-branch="todo:'+direct.id+'"]')
 assert(root()?.dataset.branch===parent.id&&root().querySelector(':scope > .treeHeading .treeName bdi').textContent===parent.name,'parent is the single named root')
 assert(rootToggle().getAttribute('aria-expanded')==='true'&&branch().parentElement===rootChildren(),'root starts expanded with the child projects beneath it')
 assert(!rootChildren().querySelector(':scope > li > .treeFile')&&$$('.treeList .treeFile').length===2,'two distinct files, with none directly under the parent yet')
 assert($('.materialCount').textContent==='2 个子项目 · 5 条待办 · 2 项资料','overview counts all levels')
 const childItems=()=>branch().querySelector(':scope > ul')
 const projectFile=()=>childItems().querySelector(':scope > li > .treeFile')
 assert(projectFile()?.dataset.owner===portal.id&&projectFile().parentElement.nextElementSibling===taskBranch()&&
  taskFiles().querySelector('.treeFile')?.dataset.owner==='todo:'+task.id,
  'project files and tasks are adjacent siblings, with attachments under their task')
 assert(!$('.treeGroup')&&!childItems().hidden,'project children are visible without group headings')
 const taskIcon=getComputedStyle(taskToggle().querySelector('.treeName > .icon'))
 assert(taskIcon.color==='rgb(48, 109, 155)'&&taskIcon.backgroundColor==='rgba(83, 100, 192, 0.08)',
  'task icon uses a subtle tint from the tree palette')
 const taskBounds=taskToggle().querySelector('.treeName > .icon').getBoundingClientRect()
 const fileBounds=projectFile().querySelector('.icon').getBoundingClientRect()
 assert(taskBounds.left<fileBounds.left&&taskBounds.width>fileBounds.width&&
  taskToggle().querySelector('bdi').getBoundingClientRect().left<projectFile().querySelector('bdi').getBoundingClientRect().left,
  'task rows have less indentation and larger icons than files at the same level')
 assert(taskFiles().hidden&&taskToggle().getAttribute('aria-expanded')==='false'&&
  taskToggle().querySelector('.treeStats').textContent==='1 项资料','task attachments start collapsed with the file count visible')
 assert(directRow()?.querySelector('.treeStats').textContent==='暂无资料'&&!directRow().querySelector('.treeToggle'),'empty direct task stays under the root without a toggle')
 rootToggle().querySelector('bdi').click()
 await panel.refresh()
 assert(rootChildren().hidden&&rootToggle().getAttribute('aria-expanded')==='false'&&!branch().querySelector('ul').hidden,'collapsing the root persists without changing nested branches')
 rootToggle().click()
 assert(!rootChildren().hidden,'root toggle reveals its branches')
 childToggle().querySelector('.treeStats').click()
 await panel.refresh()
 assert(panel.isConnected&&current()===parent&&childItems().hidden&&!directRow().parentElement.hidden,
  'the child count collapses only that project and its tasks')
 click('.treeExpand')
 click('.treeExpand')
 assert($$('.treeList ul').every(ul=>ul.hidden),'collapse all includes projects and task attachments')
 click('.treeExpand')
 assert(!childItems().hidden&&!taskFiles().hidden,'expand all also opens task attachments')
 await panel.refresh()
 assert(!taskFiles().hidden,'refresh preserves explicitly expanded attachments')
 taskToggle().querySelector('bdi').click()
 await panel.refresh()
 assert(panel.isConnected&&current()===parent&&taskFiles().hidden&&
  taskToggle().getAttribute('aria-expanded')==='false'&&!branch().querySelector('ul').hidden,
  'task name collapses its files within the overview and refresh preserves the state')
 taskToggle().querySelector('.todoBadge').click()
 assert(!taskFiles().hidden,'clicking the status expands the files')
 taskToggle().querySelector('.treeStats').click()
 assert(taskFiles().hidden,'clicking the count collapses the files')
 taskToggle().click()
 assert(!taskFiles().hidden&&current()===parent,'clicking the task row expands the files without leaving the overview')
 childToggle().querySelector('bdi').click()
 assert(current()===parent&&branch().querySelector('ul').hidden&&
  childToggle().getAttribute('aria-expanded')==='false','child name collapses the branch')
 childToggle().click()
 assert(!branch().querySelector('ul').hidden,'clicking the row expands it again')
 choose(portal)
 assert($('.materials').dataset.owner===portal.id&&!webID,'open child materials from the project list')
 $('#q').value='门户端'
 $('#q').oninput()
 choose(parent)
 await $('.materialTree').refresh()
 assert(projectChildren(parent).every(child=>Array.from(rootChildren().children).some(row=>row.dataset.branch===child.id)),
  'parent shows full hierarchy during filtered search')
 directRow().querySelector('bdi').click()
 assert($('#q').value==='门户端'&&current()===parent&&$('.materialTree'),'clicking an empty task preserves the filtered overview')
 $('#q').value=''
 $('#q').oninput()
 choose(parent)
 click('.projectTodoCount[data-id="'+projectKey(parent)+'"]')
 click('.projectTodoCount[data-id="'+projectKey(portal)+'"]')
 await $('.materialTree').refresh()
 assert(taskFiles().hidden,'returning to the overview starts with attachments collapsed again')
 taskToggle().click()
 const taskFile=()=>taskFiles().querySelector('.treeFile')
 const singleClick={bubbles:true,detail:1}
 projectFile().dispatchEvent(new MouseEvent('click',singleClick))
 assert(projectFile().getAttribute('aria-pressed')==='true','single click selects the project file')
 taskFile().querySelector('bdi').dispatchEvent(new MouseEvent('click',singleClick))
 assert(taskFile().dataset.file===projectFile().dataset.file&&projectFile().getAttribute('aria-pressed')==='false'&&
  taskFile().getAttribute('aria-pressed')==='true','selecting a same-named attachment clears the project file selection')
 await $('.materialTree').refresh()
 assert($('.treeFile[aria-pressed=true]')===taskFile()&&document.activeElement===taskFile(),'refresh keeps the selected attachment and focus')
}
if(stage==='todo-material-compact'){
 const rootRow=$('.treeList > li > .treeHeading')
 const originalHeight=parseFloat(getComputedStyle($('.projectDetail')).fontSize)*3.05
 assert(Math.abs(rootRow.getBoundingClientRect().height/originalHeight-.8)<.02,'tree rows use the 80% scale')
 const list=$('.treeList'),main=$('main')
 assert(list.scrollWidth===list.clientWidth&&main.scrollWidth===main.clientWidth,
  `tree fits compact window (tree ${list.scrollWidth}/${list.clientWidth}, main ${main.scrollWidth}/${main.clientWidth})`)
 const collapsed=$$('.treeList ul[hidden]')
 assert(collapsed.length&&collapsed.every(ul=>ul.parentElement.dataset.branch.startsWith('todo:'))&&
  $('.materialTree').getBoundingClientRect().bottom<innerHeight,'only task attachments are collapsed and the tree scrolls inside the panel')
 tabGroups.delete(current().id)
 tabGroups.delete(todoProjects().find(p=>p.name==='门户端').id)
}
if(stage==='todo-material-move'){
 const panel=$('.materialTree'),parent=current()
 const original='copy-验收清单.md'
 click('.treeList > li > .treeToggle')
 click('.materialTree .addMaterials')
 await $('.pickFiles').onclick()
 await $('#dialog').onsubmit({preventDefault(){}})
 await panel.refresh()
 const parentFile=panel.querySelector(`.treeList > li > ul:not([hidden]) > li > .treeFile[data-owner="${parent.id}"][data-file="${original}"]`)
 assert(!$('#dialog')&&panel.isConnected&&parentFile,'parent add reveals the file directly under the parent')
}
if(stage==='todo-material-paste'){
 const root={id:uuid(),type:'project',name:'粘贴测试项目',user:'个人'}
 const child={id:uuid(),type:'project',name:'粘贴测试子项目',user:'个人',parentKey:root.id}
 const todo={id:uuid(),name:'粘贴测试待办',status:'pending',projectKey:root.id}
 db.items.unshift(root,child)
 db.todos??=[]
 db.todos.unshift(todo)
 await native('save',JSON.stringify(db))
 await init()
 nav('project')
 await select(root.id)
 const panel=$('.materialTree'),taskOwner='todo:'+todo.id
 await panel.refresh()
 const original='验收清单.md',next='验收清单 2.md',middle='验收清单 3.md',last='验收清单 4.md'
 const target=owner=>`.treeList [data-drop-owner="${owner}"]`
 const tree=()=>native('materials',root.id,{op:'tree'})
 async function paste(){
  receive('materialShortcut',{id:root.id,key:'v'})
  assert(panel.writing,'the selected paste destination is handled by the material shortcut')
  for(let i=0;i<40&&panel.writing;i++)await pause(30)
  assert(!panel.writing,'tree paste finished')
 }
 click(target(child.id))
 assert($(target(child.id)).getAttribute('aria-current')==='location','child is marked as the paste target')
 await paste()
 await paste()
 assert($(target(child.id)).getAttribute('aria-current')==='location','child stays selected across refreshes')
 const gap=()=>panel.querySelector(`.treePasteGap[data-paste-owner="${child.id}"][data-anchor="copy-${next}"]`)
 gap().scrollIntoView({block:'nearest'})
 const bounds=gap().getBoundingClientRect()
 assert(document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2)===gap(),'file gap is directly clickable')
 gap().click()
 assert(gap().getAttribute('aria-current')==='location'&&getComputedStyle(gap(),'::after').borderTopWidth==='2px','selected gap shows the insertion line')
 await paste()
 assert((await tree())[child.id].map(file=>file.name).join('|')===[original,middle,next].join('|'),'paste inserts before the selected anchor')
 const end=()=>panel.querySelector(`.treePasteGap[data-paste-owner="${child.id}"][data-after]`)
 end().click()
 await paste()
 assert(end().getAttribute('aria-current')==='location'&&(await tree())[child.id].at(-1).name===last,'last gap follows the end after appending')
 click(target(taskOwner))
 await paste()
 const result=await tree()
 assert(result[root.id].length===0&&result[taskOwner][0]?.name===original&&
  panel.querySelector(`.treeFile[data-owner="${taskOwner}"]`)?.closest('ul:not([hidden])'),'paste into an empty task leaves the root untouched and reveals the attachment')
 let rejected=false
 try{await native('materials',root.id,{op:'pasteInTree',to:uuid()})}catch{rejected=true}
 assert(rejected,'native paste cannot write outside the selected tree')
}
if(stage==='todo-bulk-menu'){
 const parent=todoProjects().find(p=>p.name==='评测平台')
 const portal=todoProjects().find(p=>p.name==='门户端')
 const task=projectTodos(projectKey(portal))[0]
 const other=projectTodos(projectKey(parent))[0]
 click('.projectTodoCount[data-id="'+projectKey(parent)+'"]')
 click('[data-act=todoMaterials][data-id="'+other.id+'"]')
 await $('.materials').refresh()
 assert(!$('.materialRow'),'another task has its own materials')
 await select(portal.id)
 await $('.materials').refresh()
 assert($('.materials').dataset.owner===portal.id&&$$('.materialRow').length===1,'child retains its own file')
 click('.projectTodoCount[data-id="'+projectKey(portal)+'"]')
 click('[data-act=projectTodo][data-id="'+task.id+'"]')
 collapsedProjects.add(projectKey(parent))
 await checkTodoFiles(task)
 $('#filter').value=projectKey(parent)
 $('#filter').onchange()
 click('.todoTabs [data-id=doing]')
 $('#q').value='进行中'
 $('#q').oninput()
 assert($$('.todoRows .item').length===1&&projectTodos(projectKey(parent)).length===3,'filter exposes only one of three tasks')
 click('.todoGroup [data-act=rowMore]')
 assert($('#rowMenu [data-option=transfer]')&&$('#rowMenu [data-option=delete]'),'all-todo menu in project grouping')
}
if(stage==='todo-bulk-transfer'){
 const parent=todoProjects().find(p=>p.name==='评测平台')
 const portal=todoProjects().find(p=>p.name==='门户端')
 if(!$('#rowMenu'))click('.todoGroup [data-act=rowMore]')
 click('#rowMenu [data-option=transfer]')
 assert($('.todoGroupHint').textContent.includes('3 条待办'),'transfer counts all tasks despite filters')
 click('#todoPickerButton')
 assert(!$('#todoProjectMenu [data-key="'+projectKey(parent)+'"]'),'source is not a transfer option')
 click('#todoProjectMenu [data-key="'+projectKey(portal)+'"]')
 await submitForm()
 assert(projectTodos(projectKey(parent)).length===0&&projectTodos(projectKey(portal)).length===4,'transfer all and preserve existing target tasks')
 assert($('#filter').value===projectKey(portal)&&current().projectKey===projectKey(portal),'filtered view follows target')
 click('.todoGroup [data-act=rowMore]')
 click('#rowMenu [data-option=transfer]')
 $('#todoProject').value='新归属项目'
 $('#todoProject').dispatchEvent(new Event('input'))
 click('.todoOwner [value=公司]')
 assert(!$('.todoOwner').hidden&&$('#dialog').elements.owner.value==='公司','transfer can create a company project')
}
if(stage==='todo-bulk-finish'){
 await submitForm()
 const target=todoProjects().find(p=>p.name==='新归属项目')
 const ops=todoProjects().find(p=>p.name==='运营端')
 const portal=todoProjects().find(p=>p.name==='门户端')
 const parent=projectParent(portal)
 assert(target.user==='公司'&&projectTodos(projectKey(target)).length===4&&!projectTodos(projectKey(portal)).length,'bulk transfer creates target with all tasks')
 click('.todoGroup [data-act=rowMore]')
 click('#rowMenu [data-option=delete]')
 assert($('.hint').textContent.includes('4 条待办'),'bulk delete counts all tasks')
 act('close')
 assert(projectTodos(projectKey(target)).length===4,'cancel deletion')
 click('.todoGroup [data-act=rowMore]')
 click('#rowMenu [data-option=delete]')
 await submitForm()
 assert(!projectTodos(projectKey(target)).length&&todoProject(projectKey(target))&&projectTodos(projectKey(ops)).length===1,'bulk deletion preserves projects and unrelated tasks')
 nav('project')
 await wait()
 assert(!$('.projectTodoCount[data-id="'+projectKey(parent)+'"]')&&!$('.projectTodoCount[data-id="'+projectKey(portal)+'"]')&&
  $('.projectTodoCount[data-id="'+projectKey(ops)+'"]').textContent==='1','transfer and deletion update counts and remove zero badges')
 click('.actionRow [data-act=rowMore][data-id="'+parent.id+'"]')
 click('#rowMenu [data-option=delete]')
 assert($('#removeChildren').checked&&$('#childRemovalNotice').textContent.includes('2 个子项目'),'parent removal defaults to cascade')
 click('#removeChildren')
 assert(!$('#removeChildren').checked&&$('#childRemovalNotice').textContent.includes('提升为独立项目'),'uncheck retains children')
 await submitForm()
 assert(!projectParent(portal)&&!projectParent(ops)&&!portal.parentKey&&!ops.parentKey,'children become independent when parent removed')
 await init()
 assert(!todoProject(projectKey(parent))&&todoProject(projectKey(ops))&&projectTodos(projectKey(ops)).length===1&&todoProject(projectKey(target)),'hierarchy and todo changes persist')
}
if(stage==='todo-picker-match'){
 nav('todo')
 click('.todoTabs button')
 act('new')
 click('#todoPickerButton')
 assert(!$('#todoProjectMenu').hidden,'open all projects initially')
 const input=$('#todoProject')
 const type=value=>{input.value=value;input.dispatchEvent(new Event('input'))}
 type('工作')
 assert(!$('#todoProjectMenu').hidden&&$$('#todoProjectMenu [role=option]').length===1&&$('#todoProjectMenu').textContent.includes('AI 工作台'),'partial project name filters open menu')
 input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))
 input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
 assert(input.value==='AI 工作台'&&input.dataset.key&&$('#todoProjectMenu').hidden,'keyboard picks filtered project')
 type('没有匹配的项目名称')
 assert($('#todoProjectMenu').hidden&&!$('.todoOwner').hidden,'no match closes menu and offers owner')
 type('工作')
 assert(!$('#todoProjectMenu').hidden,'matching input reopens menu')
}
if(stage==='todo-unlinked-menu'){
 act('close')
 click('#todoGrouping')
 click('#todoGroupingMenu [data-mode=project]')
 const add=async(name,status)=>{
  act('new')
  $('#todoName').value=name
  click('#dialog .todoChoices [value="'+status+'"]')
  await submitForm()
  assert(current().projectKey==='','created unlinked todo')
 }
 await add('未关联的待办','pending')
 assert(!$('.materials,.todoFileActions'),'unlinked task has no file panel or project destination')
 click('.todoSheet .field [data-act=edit]')
 assert($('#dialog.todoEditor')?.dataset.id===current().id&&!$('#todoProject').value,'link an unassigned task from the files row')
 act('close')
 await add('未关联的完成事项','done')
 click('.todoTabs [data-id=pending]')
 click('.todoGroup [data-act=rowMore][data-id=""]')
 assert($('#rowMenu [data-option=transfer]')&&$('#rowMenu [data-option=delete]'),'unlinked group supports bulk actions')
}
if(stage==='todo-status-row-menu'){
 if(!$('#rowMenu'))click('.todoGroup [data-act=rowMore][data-id=""]')
 click('#rowMenu [data-option=transfer]')
 assert($('.todoGroupHint').textContent.includes('2 条待办'),'unlinked transfer includes hidden status')
 $('#todoProject').value='工作'
 $('#todoProject').dispatchEvent(new Event('input'))
 const target=todoProjects().find(p=>p.name==='AI 工作台')
 assert(!$('#todoProjectMenu').hidden&&$$('#todoProjectMenu [role=option]').length===1,'transfer uses same fuzzy picker')
 click('#todoProjectMenu [data-key="'+projectKey(target)+'"]')
 await submitForm()
 assert(!projectTodos('').length&&projectTodos(projectKey(target)).filter(t=>t.name.startsWith('未关联的')).length===2,'all unlinked tasks transferred to existing project')
 click('.todoTabs button')
 const add=async(name,status)=>{
  act('new')
  $('#todoName').value=name
  click('#dialog .todoChoices [value="'+status+'"]')
  await submitForm()
  return current()
 }
 const first=await add('批量清除甲','pending')
 const second=await add('批量清除乙','done')
 click('#todoGrouping')
 click('#todoGroupingMenu [data-mode=status]')
 const taskMenu=id=>$('.todoRows [data-act=rowMore][data-id="'+id+'"]')
 assert(current().id===second.id&&taskMenu(first.id),'status grouping shows individual task menus')
 taskMenu(first.id).click()
 click('#rowMenu [data-option=edit]')
 assert($('#todoName').value===first.name&&current().id===second.id,'edit menu targets non-selected task')
 $('#todoName').value='批量清除甲已修改'
 await submitForm()
 assert(current().id===first.id&&current().name==='批量清除甲已修改'&&items().find(t=>t.id===second.id).name===second.name,'edit only selected menu task')
 taskMenu(second.id).click()
 click('#rowMenu [data-option=delete]')
 assert($('.hint').textContent.includes(second.name),'delete menu targets non-selected task')
 act('close')
 assert(items().some(t=>t.id===second.id),'cancel individual deletion')
 taskMenu(second.id).click()
 click('#rowMenu [data-option=delete]')
 await submitForm()
 assert(!items().some(t=>t.id===second.id)&&items().some(t=>t.id===first.id),'individual deletion targets the right task')
 await add('批量清除丙','done')
 taskMenu(first.id).click()
}
if(stage==='todo-unlinked-delete'){
 closeRowMenu()
 click('.todoTabs [data-id=done]')
 click('.todoGroup [data-act=rowMore][data-id=""]')
 click('#rowMenu [data-option=delete]')
 assert($('.hint').textContent.includes('2 条待办'),'unlinked delete includes hidden status')
 await submitForm()
 assert(!projectTodos('').length&&items().some(t=>t.name==='运营端任务'),'unlinked bulk delete preserves linked tasks')
}
if(stage==='todo-project-cascade'){
 nav('project')
 act('new')
 $('#name').value='待移除父项目'
 await submitForm()
 const parent=current()
 await attachFile('项目资料')
 const child=async(name)=>{
  click('.actionRow [data-act=rowMore][data-id="'+parent.id+'"]')
  click('#rowMenu [data-option=addChild]')
  $('#name').value=name
  await submitForm()
  return current()
 }
 const first=await child('待移除子项目甲')
 const second=await child('待移除子项目乙')
 click('.entries .item[data-id="'+parent.id+'"]')
 await $('.materialTree').refresh()
 const root=$('.treeList > li:only-child')
 assert(root?.dataset.branch===parent.id&&root.querySelector(':scope > ul > li > .treeFile')?.dataset.owner===parent.id&&$('.addMaterials'),'previous files appear directly under the parent')
 click('.entries .item[data-id="'+second.id+'"]')
 const projects=todoProjects()
 assert(new Set(projects.map(p=>logo(p,32))).size===projects.length,'every project including child has a unique icon')
 db.todos.push(...[parent,first,second].map(project=>({id:uuid(),name:project.name+'待办',projectKey:projectKey(project),status:'pending',note:''})))
 await native('save',JSON.stringify(db))
 const invalid=JSON.stringify({...db,items:db.items.filter(p=>p.id!==parent.id)})
 let rejected=false
 try{await native('save',invalid,{removeProjects:[parent.id,first.id]})}catch{rejected=true}
 assert(rejected&&JSON.parse(await native('load')).items.some(p=>p.id===parent.id),'native validates all folders before saving removal')
 click('.actionRow [data-act=rowMore][data-id="'+parent.id+'"]')
 click('#rowMenu [data-option=delete]')
 assert($('#removeChildren').checked&&$('#childRemovalNotice').textContent.includes('2 条待办'),'cascade confirmation describes child tasks')
}
if(stage==='todo-project-cascade-finish'){
 await submitForm()
 const removedNames=['待移除父项目','待移除子项目甲','待移除子项目乙']
 assert(todoProjects().every(p=>!removedNames.includes(p.name)),'cascade removes parents and children')
 assert(projectTodos('').filter(t=>removedNames.some(name=>t.name===name+'待办')).length===3,'cascade detaches all associated todos')
 assert(todoProjects().some(p=>p.name==='运营端'),'unrelated projects remain')
 await init()
 const projects=todoProjects()
 assert(projects.every(p=>!removedNames.includes(p.name))&&projectTodos('').length===3,'cascade persists')
 assert(new Set(projects.map(p=>logo(p,32))).size===projects.length,'project icons persist across reload')
}
if(stage==='todo-nested-projects'){
 nav('project')
 act('new')
 $('#name').value='多层项目'
 click('[name=owner][value=公司]')
 await submitForm()
 const root=current()
 nav('todo')
 click('.todoTabs [data-id=""]')
 if(todoGrouping!=='project'){
  click('#todoGrouping')
  click('#todoGroupingMenu [data-mode=project]')
 }
 const setFilter=project=>{
  $('#filter').value=projectKey(project)
  $('#filter').onchange()
 }
 setFilter(root)
 const openChildEditor=parent=>{
  click('.todoGroup [data-act=rowMore][data-id="'+projectKey(parent)+'"]')
  assert($$('#rowMenu button').length===1,'an empty project offers child creation')
  click('#rowMenu [data-option=addChild]')
  assert($('.parentProjectName').textContent.includes(projectPath(parent))&&!$('[name=owner]'),'assign the immediate parent and show its full path')
 }
 openChildEditor(root)
 $('#name').value='取消的子项目'
 click('#dialog .cancel')
 assert($('#filter').value===projectKey(root)&&!todoProjects().some(p=>p.name==='取消的子项目'),'cancel leaves filter and library intact')
 const addChild=async(parent,name)=>{
  openChildEditor(parent)
  $('#name').value=name
  await submitForm()
  const child=todoProject($('#filter').value)
  assert(section==='todo'&&child?.name===name&&child.parentKey===projectKey(parent)&&child.user==='公司','save and reveal the new child in todo')
  return child
 }
 const child=await addChild(root,'产品线')
 const nested=await addChild(child,'客户端')
 const leaf=await addChild(nested,'发布工作')
 const key=projectKey(leaf)
 assert(projectPath(leaf)==='多层项目 / 产品线 / 客户端 / 发布工作','show all four levels')
 click('.todoGroup [data-act=newProjectTodo][data-id="'+key+'"]')
 $('#todoName').value='多层项目验收'
 await submitForm()
 await init()
 assert(current()?.projectKey===key&&$('.todoLink').textContent.includes(projectPath(todoProject(key))),'reload keeps the task and its full project path')
 act('todoProject')
 await wait()
 assert(current()===todoProject(key)&&$('.projectChildren .projectChildren .projectChildren .item.selected'),'jump through all ancestor levels')
 const selectProject=project=>click('.entries .item[data-id="'+project.id+'"]')
 selectProject(child)
 assert($('.materials')?.dataset.owner===child.id&&!$('.materialTree'),'an intermediate project shows its own material list')
 await attachFile('项目资料')
 selectProject(nested)
 assert($('.materials')?.dataset.owner===nested.id&&!$('.materialTree'),'each nested parent shows its own material list')
 await $('.materials').refresh()
 assert(!$('.materialRow'),'nested project does not show files from its parent')
 selectProject(root)
 await $('.materialTree').refresh()
 assert($('.materialCount').textContent==='3 个子项目 · 1 条待办 · 1 项资料'&&
  $('.treeList .treeFile[data-owner="'+child.id+'"]')&&
  $('.treeList [data-branch="'+child.id+'"] [data-branch="'+nested.id+'"] [data-branch="'+leaf.id+'"] [data-branch="todo:'+selection.todo+'"]'),
  'root material tree includes files and tasks from all levels')
 click('.entries [data-act=rowMore][data-id="'+child.id+'"]')
 click('#rowMenu [data-option=delete]')
 click('#removeChildren')
 await submitForm()
 assert(todoProject(projectKey(nested)).parentKey===projectKey(root)&&todoProject(key).parentKey===projectKey(nested),
  'retaining descendants reparents direct children and preserves deeper relationships')
 click('.entries [data-act=rowMore][data-id="'+root.id+'"]')
 click('#rowMenu [data-option=delete]')
 assert($('#childRemovalNotice').textContent.includes('1 条待办'),'cascade includes deeply nested tasks')
 await submitForm()
 assert(!todoProject(key)&&projectTodos('').some(task=>task.name==='多层项目验收'),'cascade removes every descendant and detaches its tasks')
}
if(stage==='create')act('new')
if(stage==='start'||stage==='create'){
 const cards=$$('.provider')
 assert(cards.map(el=>el.dataset.id||el.dataset.act).join(',')==='Gmail,Outlook,iCloud,Microsoft 365,QQ 邮箱,custom','provider order')
 assert(cards[0].textContent.includes('Gmail')&&$('#user').required&&$('#pass').type==='password'&&$('button[type=submit]').disabled,'account fields visible before selection')
}
if(stage==='start'){
 const sample={id:uuid(),type:'account',name:'旧示例',url:'https://example.test/',sample:true}
 await native('save',JSON.stringify({items:[sample],showSamples:true}))
 await init()
 assert(section==='mail'&&$('#first'),'first view')
 assert(!db.items.length&&!$('.item')&&!$('#dialog'),'retired example does not appear even with the old setting enabled')
 assert($('.sidebar .settings')&&!('idle' in db)&&!('onLaunch' in db),'settings is available in an empty workspace')
 act('settings')
 assert(!$('#accountAutofill')&&!$('#dialog .cancel')&&$('#dialog [type=submit]').textContent==='完成'&&
  $('#dialog [data-act=checkForUpdates]')?.type==='button','settings offers manual updates and a Done button')
 const version=await native('appVersion')
 assert(/^\d+\.\d+\.\d+$/.test(version)&&$('.settingsVersion')?.textContent==='v'+version,'settings shows the installed bundle version')
 click('.settingsClose')
 assert(!$('#dialog'),'settings closes from its title area')
}
if(stage==='compact'){
 await provider('custom')
 assert(!$('#url').required&&$('#user').required&&!$('#pass').required,'custom account form has an optional URL')
 $('#user').value='demo@example.com'
 $('#url').value='file:///local'
 await submitForm()
 assert($('#first')&&!items().length&&!webID,'invalid URL rejected')
 $('#pass').value='temporary'
 await provider('QQ 邮箱')
 assert(!$('#pass').value&&$('#url').disabled&&$('#customURL').hidden,'provider change resets password and disables custom URL')
 $('#user').value='invalid'
 await submitForm()
 assert(!items().length&&!webID,'invalid QQ rejected')
 $('#user').value='123456789'
 $('#user').dispatchEvent(new Event('input',{bubbles:true}))
 assert(!$('#toast').classList.contains('error'),'error cleared while correcting')
 assert($('#first').getBoundingClientRect().bottom<=innerHeight,'compact form fits')
}
if(stage==='browse'){
 await submitForm()
 assert(webID===current()?.id&&!!$('.webbar')&&current().url===providers['QQ 邮箱'],'open QQ after save')
 assert(current().user==='123456789@qq.com'&&!current().pass&&$('.selected b').textContent==='123456789'&&$('.selected small').textContent==='QQ 邮箱','QQ login with optional password')
}
if(stage==='narrow'||stage==='expanded'){
 act('panel')
 await wait()
 assert($('#root').classList.contains('compact')===(stage==='narrow'),'toggle')
 const rect=s=>$(s).getBoundingClientRect()
 assert(rect('.sidebar').right<rect('.library').left&&rect('.library').right<rect('.webPage').left,'independent panes')
 assert(rect('.webbar').bottom<rect('.webPage').top&&rect('.webPage').width>=460,'page below controls')
 if(stage==='narrow')window.compactWidth=rect('.webPage').width
 else assert(rect('.webPage').width<window.compactWidth,'collapse gives the browser more room')
 const details=$('.tabDetails')
 assert(details?.textContent==='邮箱详情'&&details.getBoundingClientRect().right<=innerWidth&&!$('.webbar [data-act=copy]'),'mail details button')
 assert(webID===current().id,'mail preserved')
}
if(stage==='create'){
 await provider('QQ 邮箱')
 assert($('#dialog')&&!webID&&items().length===1&&document.activeElement===$('#user'),'selection alone creates no profile')
 $('#user').value='demo@qq.com'
 $('#pass').value='fake-only'
 assert($('#dialog').scrollHeight===$('#dialog').clientHeight,'all fields visible')
}
if(stage==='switch'){
 await submitForm()
 assert(current().user==='demo@qq.com'&&webID===current().id&&$('.selected b').textContent==='demo','another QQ')
 assert(new Set(items().map(x=>x.id)).size===2,'separate profiles')
 const saved=JSON.parse(await native('load')).items[0]
 assert(saved.pass==='fake-only'&&saved.id===webID&&loginSummary().saved&&loginSummary().user===saved.user,'available at first login')
 act('details')
 click('.mailDetail [data-act=delete]')
 assert($('#dialog h2').textContent==='移除邮箱'&&$('#dialog .hint').textContent.includes(saved.user)&&!$('#pass'),'direct confirmation for selected mailbox')
 act('close')
 await wait()
 act('open')
 await wait()
 assert(webID===saved.id&&items().length===2&&current().pass===saved.pass,'cancel removal preserves mailbox')
}
if(stage==='return'){
 $$('.item')[1].click()
 await wait()
 const id=current().id
 assert(id===items()[1].id&&webID===id,'switch via single click')
 act('details')
 act('edit')
 assert(!webID&&$('#dialog')&&$('#pass').getClientRects().length&&!$('details')&&!$('#user').required,'optional credentials')
 assert($('#pass').type==='password'&&$('#pass').getBoundingClientRect().top<$('#name').getBoundingClientRect().top,'password always visible above alias')
 $('#user').value='office@example.com'
 $('#pass').value='test-only'
 $('#name').value='工作邮箱'
 await submitForm()
 assert(current().name==='工作邮箱'&&!webID&&$('.mailDetail')&&$('.tabStrip'),'rename preserves details and the open tab')
 assert(current().id===id&&!('restore' in current())&&current().pass==='test-only','saved password and mailbox identity')
 act('new')
 await provider('Outlook')
 $('#user').value='discard@example.com'
 $('#pass').value='discarded'
 act('close')
 await wait()
 assert(items().length===2&&!webID&&$('.mailDetail'),'cancel picker returns to details')
 const other=items()[0].id
 await select(other)
 assert(webID===other,'switching back to an open mailbox restores its web tab')
 await run('closeActiveTab')
 await select(id)
 assert(!webID&&$('.mailDetail')&&$('.tabStrip'),'switching back to mailbox details keeps the open tab in the background')
 await select(other)
 assert(!webID&&$('.mailDetail')&&!$('.tabStrip'),'switching back to a closed mailbox leaves its page closed')
 await run('account')
 await run('mail')
 assert(current().id===other&&!webID&&$('.mailDetail')&&!$('.tabStrip'),'returning from another module preserves a closed mailbox')
 await run('open')
 assert(webID===other&&lastTab(other).primary,'open explicitly recreates the primary tab')
 await select(id)
 assert(!webID&&$('.mailDetail')&&$('.tabStrip'),'the other mailbox still shows details')
 await run('open')
}
if(stage==='mailEdit'){
 act('details')
 assert($('[data-key=pass]').textContent==='复制密码'&&$('[data-key=user]').textContent==='复制账号','readable copy actions')
 const eye=$('[data-act=reveal]')
 assert(eye.getAttribute('aria-label')==='显示密码'&&$('#secret').textContent===passwordMask,'mail password starts masked')
 eye.click()
 assert(eye.getAttribute('aria-label')==='隐藏密码'&&$('#secret').textContent==='test-only','eye shows selected mailbox password')
 eye.click()
 assert($('#secret').textContent===passwordMask,'second click masks the password')
 eye.click()
 receive('conceal')
 assert(eye.getAttribute('aria-label')==='显示密码'&&$('#secret').textContent===passwordMask,'conceal masks the revealed password')
 act('edit')
 assert(!$('#engine')&&!$('#dialog').innerText.includes('内核'),'no engine picker')
 assert(!$('#dialog .loginHint')&&!$('#dialog input[type=checkbox]'),'mail editor has no password hint or restore checkbox')
 assert($$('#dialog .foot button').map(b=>b.textContent.trim()).join('/')==='清除登录状态/取消/保存','mail editor offers reset, cancel and save')
 assert($('#pass').type==='password'&&$('#pass').getClientRects().length,'masked password')
}
if(stage==='account'){
 if($('#dialog'))act('close')
 nav('account')
 assert(!current()&&!webID,'account empty')
 act('new')
 const address=db.items.find(r=>r.type==='mail'&&r.name==='工作邮箱')?.user||'one@example.test'
 assert(!$('#name')&&!$('#usage')&&!$('#note')&&!$('[data-act=setupOTP]'),'creation shows login fields only')
 assert(document.activeElement===$('#user'),'creation focuses the account field')
 if(!db.items.some(r=>r.type==='mail')){
  click('.accountPicker .pickerButton')
  assert($('#accountMailMenu').textContent.includes('暂无可选邮箱'),'empty mailbox picker allows a manual login')
  click('.accountPicker .pickerButton')
 }
 click('[data-act=pickPlatform][data-id=claude]')
 assert($('#url').value==='https://claude.ai/'&&document.activeElement===$('#user'),'platform fills the URL and refocuses the account field')
 assert($('#pass').required&&$('#pass').type==='password'&&!$('[data-act=generate]'),'manual password entry')
 $('#user').value=' '+address+' '
 $('#pass').value='test-manual'
 act('formEye')
 assert($('#pass').type==='text'&&$('#pass').value==='test-manual','reveal typed password')
 act('formEye')
 const previousMail=selection.mail
 await submitForm()
 assert(section==='account'&&$('.accountDetail')&&selection.mail===previousMail&&!webID&&
  !$('#dialog')&&!$('#duplicateDialog')&&!$('#toast.show'),'mail creation stays silent and keeps the current mailbox selection')
 assert(current().name===address&&current().user===address&&current().pass==='test-manual'&&current().platformId==='claude','use the saved login as the account name')
 assert(!current().usage&&!current().note&&!current().totp,'create without optional details')
 const legacy={usage:'旧版用途',note:'旧版内部备注',totp:{secret:'JBSWY3DPEHPK3PXP',digits:6,period:30,algorithm:'SHA1'}}
 const account=current()
 Object.assign(account,legacy)
 account.name=address+'（个人）'
 await native('save',JSON.stringify(db))
 await show()
 const labels=$$('.accountDetail .field .label').map(el=>el.textContent.trim())
 assert(labels.join(',')==='账号,密码,登录网址','detail shows only account, password and URL')
 const detail=$('.accountDetail')
 assert(detail.querySelector('h1').textContent==='Claude'&&detail.textContent.split(address).length===2,'website title and one login in the detail')
 assert(!/个人|旧版用途|旧版内部备注|添加 2FA/.test(detail.textContent),'legacy metadata stays out of the detail')
 assert($('.accountChildren .item').textContent.trim()===address,'legacy alias is replaced by the login in the list')
 act('edit')
 assert($$('.accountFields input').map(el=>el.id).join(',')==='user,pass,url','editor has the same fields as creation')
 assert(document.activeElement===$('#user')&&$('#user').value===address&&$('#pass').value==='test-manual','edit focuses the login field and preserves credentials')
 assert($('#url').value==='https://claude.ai/'&&$('[data-act=openDraftURL]'),'edit keeps the login URL')
 $('#pass').value='new-test-password'
 await submitForm()
 const saved=JSON.parse(await native('load')).items.find(x=>x.id===account.id)
 assert(saved.name===address&&saved.pass==='new-test-password','saving uses the login as the account name')
 assert(saved.usage===legacy.usage&&saved.note===legacy.note&&saved.totp.secret===legacy.totp.secret,'legacy metadata survives save')
 act('reveal')
 assert($('#secret').textContent===current().pass,'reveal')
 act('reveal')
 const inbox=db.items.find(r=>r.id===current().mailId&&r.type==='mail')
 assert(inbox?.user===address&&$('.accountDetail [data-act=openAccountMail]').dataset.id===inbox.id&&!current().projects,'account links to the matching mailbox')
 if(address==='one@example.test')assert(inbox.pass===''&&inbox.url===''&&!tabsFor(inbox.id).length,'new mailbox contains only the address')
 act('settings')
 assert(!$('#samples')&&!$('#accountAutofill'),'retired settings are hidden')
 await submitForm()
 assert(!$('#dialog'),'settings closes with Done')
 const first=current()
 let other={...first,id:uuid(),user:'two@example.com'}
 db.items.push(other)
 render()
 const more=()=>click(`.accountChildren [data-act=rowMore][data-id="${other.id}"]`)
 assert($$('.accountChildren [data-act=rowMore]').length===2,'one menu per account')
 more()
 assert($$('#rowMenu button').map(b=>b.textContent).join(',')==='编辑账号,移除账号','account actions')
 click('#rowMenu [data-option=edit]')
 assert($('#user').value===other.user&&current().id===first.id,'open the editor for the chosen row')
 assert(!$('#name')&&!$('#usage')&&!$('#note')&&!$('[data-act=setupOTP]'),'row editor shows the same fields')
 const otherAddress='updated-login'
 $('#user').value=otherAddress
 await submitForm()
 other=items().find(x=>x.user===otherAddress)
 assert(items().length===2&&other?.name===otherAddress&&current().id===first.id&&current().user===address,'save just the target account')
 more()
 click('#rowMenu [data-option=delete]')
 assert($('#dialog .hint').textContent.split(otherAddress).length===2&&items().length===2,'confirm once with the updated login before removing')
 act('close')
 assert(items().length===2&&current().id===first.id,'cancel leaves accounts untouched')
 more()
 click('#rowMenu [data-option=delete]')
 await submitForm()
 assert(items().length===1&&current().id===first.id,'remove only the target account')
 act('new')
 act('newPlatform')
 const url='http://intranet:2076/login?next='+('a'.repeat(300))+'#form'
 $('#siteName').value='内网'
 $('#siteURL').value=url
 click('#siteDialog [type=submit]')
 await wait()
 assert(!$('#siteDialog')&&$('#url').value===url,'custom website keeps its full HTTP login URL')
 $('#user').value='sample'
 $('#pass').value='test-only'
 await submitForm()
 const library=JSON.parse(await native('load'))
 const savedAccount=library.items.find(x=>x.id===current().id)
 assert(savedAccount?.url===url&&library.accountPlatforms.find(x=>x.id===savedAccount.platformId)?.url===url,
  'account and custom website keep the same HTTP URL after saving')
 act('edit')
 act('delete')
 await submitForm()
 await select(first.id)
}
if(stage==='account-mail-edit'){
 const id=current().mailId
 assert($('[data-act=openAccountMail]').textContent.trim()==='打开邮箱','unconfigured mailbox uses the same shortcut label')
 act('openAccountMail')
 await wait()
 assert(current().id===id&&!webID&&$('.mailDetail')&&!$('[data-act=reveal]')&&
  $('#toast').textContent.includes('请先添加邮箱登录网址'),'unconfigured mailbox opens details and reminds the user to add a URL')
 act('open')
 assert(document.activeElement===$('#url')&&!$('#pass').value&&!$('[data-act=confirmMailReset]'),'first setup needs no reset')
 $('#url').value='https://mail.example.test/'
 $('#name').value='工作邮箱'
 $('#pass').value='mail-only'
 await submitForm()
 const mail=current()
 assert(mail.id===id&&!webID&&!$('#toast.show')&&mail.pass==='mail-only'&&linkedAccounts(mail).length===1,
  'configuring the mailbox clears the reminder and preserves its ID and link')
 act('mailAccount')
 await wait()
 const home={...mail,id:uuid(),name:'个人邮箱',user:'home@example.test',pass:'other-mail'}
 db.items.push(home,{...home,id:uuid(),name:'备用邮箱'})
 await native('save',JSON.stringify(db))
 await render()
 assert($('[data-act=openAccountMail]').dataset.id===mail.id&&current().mailId===id,'website still points to the configured mailbox')
 act('new')
 click('[data-act=pickPlatform][data-id=github]')
 const input=$('#user'),menu=$('#accountMailMenu')
 const type=value=>{input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}))}
 const key=key=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
 assert(input.getAttribute('role')==='combobox'&&!$('#accountMail')&&!$('#useMailAddress'),'login and mailbox share one field')
 input.click()
 assert(!menu.hidden&&menu.children.length===3,'click shows saved mailboxes')
 key('Escape')
 assert(menu.hidden&&$('#dialog'),'Escape closes only the picker')
 type('工作')
 assert(menu.children.length===1&&menu.firstElementChild.dataset.key===mail.id,'partial alias search')
 key('ArrowDown')
 key('Enter')
 assert(menu.hidden&&input.value===mail.user&&!$('#pass').value,'keyboard choice fills only the login')
 type('team-member')
 assert(menu.hidden&&input.readMailId()===undefined,'unmatched username stays independent')
 type('HOME@')
 assert(menu.children.length===2&&menu.textContent.includes('home@example.test'),'case insensitive partial address')
 type(home.user)
 assert(input.readMailId()===home.id,'typed duplicate defaults to the first matching mailbox')
 $('#pass').value='site-only'
 click('#accountMailMenu [data-key="'+home.id+'"]')
 assert(input.value===home.user&&input.readMailId()===home.id&&$('#pass').value==='site-only','click selects the exact mailbox and keeps the website password')
 type('mail.example')
 assert(menu.children.length===3,'search by mail service')
 click('#accountMailMenu [data-key="'+mail.id+'"]')
 assert(input.value===mail.user&&input.readMailId()===mail.id,'select a different mailbox')
 assert($('#dialog').scrollWidth===$('#dialog').clientWidth,'mailbox control fits the compact editor')
 click('.accountPicker .pickerButton')
 const rect=menu.getBoundingClientRect()
 assert(!menu.hidden&&rect.bottom<=innerHeight&&rect.top>=input.getBoundingClientRect().bottom,'dropdown fits the compact window')
}
if(stage==='account-mail-detail'){
 $('#user').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
 await submitForm()
 const account=current(),id=account.mailId
 const shortcut=$('.accountDetail .value [data-act=openAccountMail]')
 assert(id&&account.pass==='site-only'&&shortcut?.dataset.id===id&&shortcut.previousElementSibling.textContent===account.user,
  'saved link has an inbox shortcut next to the login')
 assert(shortcut.textContent.trim()==='打开邮箱'&&shortcut.querySelector('.logo')&&
  shortcut.getBoundingClientRect().right<=shortcut.closest('.value').getBoundingClientRect().right,'shortcut fits with a mailbox icon and visible action')
 assert($$('.accountDetail .field .label').map(el=>el.textContent.trim()).join(',')==='账号,密码,登录网址','linked accounts show the same three fields')
 assert(!$('.accountDetail').innerHTML.includes('mail-only')&&!loginSummary(),'no mailbox password or suggestions in account details')
 act('edit')
 assert($('#user').readMailId()===id&&$('#pass').value==='site-only','edit restores mailbox and website password')
 click('.accountPicker .pickerButton')
 const options=$$('#accountMailMenu [role=option]')
 assert(options.length===3&&options.every(o=>o.dataset.key)&&$('#accountMailMenu [aria-selected=true]').dataset.key===id,'only mailbox choices, with current login selected')
 click('#accountMailMenu [aria-selected=false]')
 const input=$('#user'),menu=$('#accountMailMenu')
 const type=()=>input.dispatchEvent(new Event('input',{bubbles:true}))
 input.value='@example.test'
 input.setSelectionRange(0,0)
 type()
 assert(!menu.hidden&&menu.textContent.includes('home@example.test'),'domain-only search shows matching mailboxes')
 for(const char of 'hom'){
  const caret=input.selectionStart
  input.setRangeText(char,caret,caret,'end')
  type()
  assert(!menu.hidden&&menu.children.length===2&&menu.textContent.includes('home@example.test'),'search keeps matching when typing before the domain')
 }
 assert(input.value==='hom@example.test'&&input.readMailId()===undefined&&$('#pass').value==='site-only','partial results leave the edit and its password intact')
 act('close')
 assert(current().mailId===id,'cancel keeps the saved link')
}
if(stage==='mail-accounts'){
 const id=current().mailId
 act('openAccountMail')
 await wait()
 assert(current().id===id&&current().pass==='mail-only'&&webID===id&&lastTab(id)?.primary,'open the exact mailbox in its home tab')
 await run('details')
 assert($$('[data-act=mailAccount]').length===2&&!$('.mailDetail').innerHTML.includes('site-only'),'one mailbox shows both websites without passwords')
 const previous=current().user,next='renamed@example.test'
 const accounts=linkedAccounts(current()).map(({id,pass})=>({id,pass}))
 const before=await native('load')
 act('edit')
 const form=$('#dialog'),input=$('#user')
 input.value=next
 await submitForm()
 const popup=$('#mailLinkDialog')
 assert(popup?.open&&popup.textContent.includes(previous)&&popup.textContent.includes(next)&&
  popup.textContent.includes('2 个网站登录账号'),'mail edit confirms the addresses and linked account count')
 assert(document.activeElement===popup.querySelector('.cancel')&&await native('load')===before,'mail edit waits for confirmation')
 click('#mailLinkDialog .cancel')
 await wait()
 assert(!$('#mailLinkDialog')&&$('#dialog')===form&&document.activeElement===input&&input.value===next&&
  await native('load')===before,'cancel returns to the draft without changes')
 await submitForm()
 click('#mailLinkDialog .primary')
 await wait()
 const saved=JSON.parse(await native('load')).items
 assert(!$('#dialog')&&!$('#mailLinkDialog')&&current().id===id&&current().user===next&&current().pass==='mail-only',
  'synchronizing a mailbox edit preserves the inbox and its password')
 assert(accounts.every(account=>saved.some(row=>row.id===account.id&&row.mailId===id&&row.user===next&&row.pass===account.pass))&&
  $$('[data-act=mailAccount]').length===2,'both linked website logins update with their own passwords')
}
if(stage==='account-mail-login'){
 const mail=current()
 const github=db.items.find(r=>r.platformId==='github')
 click('[data-act=mailAccount][data-id="'+github.id+'"]')
 await wait()
 assert(current()===github&&!webID,'reverse link opens the selected website details')
 const changeLogin=async user=>{
  act('edit')
  $('#user').value=user
  $('#user').dispatchEvent(new Event('input',{bubbles:true}))
  await submitForm()
  assert(section==='account'&&!webID&&!$('#dialog,#duplicateDialog,#toast.show')&&current().user===user&&current().pass==='site-only','changing the login is silent and preserves the password')
 }
 await changeLogin('team-member')
 assert(!$('.accountDetail [data-act=openAccountMail]')&&current().mailId===undefined,'a plain username has no mailbox')
 await changeLogin(mail.user.toUpperCase())
 assert(current().mailId===mail.id&&linkedAccounts(mail).length===2,'typing the address restores the link')
 await changeLogin('new-login\u200B＠company。test')
 const changed=current()
 const inbox=db.items.find(r=>r.id===changed.mailId)
 assert(inbox?.user==='new-login@company.test'&&inbox.pass===''&&mail.pass==='mail-only'&&linkedAccounts(mail).length===1,'changing the login moves only that website to a new blank mailbox')
 assert($('.accountMailShortcut')?.dataset.id===inbox.id,'pasted login shows the inbox shortcut')
 await select(items().find(r=>r.platformId==='claude').id)
 await run('openAccountMail',$('[data-act=openAccountMail]'))
 await run('details')
 act('delete')
 assert($('#dialog .hint').textContent.includes('1 个网站账号'),'mail removal shows remaining link count')
 await submitForm()
 const saved=JSON.parse(await native('load')).items
 assert(saved.find(r=>r.id===changed.id)?.mailId===inbox.id&&saved.find(r=>r.id===changed.id)?.pass==='site-only','other addresses and passwords stay intact')
 assert(!saved.some(r=>r.id===mail.id)&&saved.filter(r=>r.type==='account').length===2,'deleting mail keeps both websites')
 changed.mailId=''
 db.items.push({id:uuid(),type:'account',user:'old@company.test',pass:'old-site',url:'https://company.test/'})
 await native('save',JSON.stringify(db))
 await init()
 await wait()
 const restored=JSON.parse(await native('load')).items
 const added=restored.filter(r=>r.type==='mail'&&r.user==='old@company.test')
 assert(!$('#dialog')&&!$('#duplicateDialog')&&!$('#toast.show')&&!tabsFor(added[0]?.id).length,'startup backfill stays silent and opens no mailbox')
 assert(added.length===1&&!added[0].url&&added[0].pass===''&&restored.some(r=>r.type==='account'&&r.mailId===added[0].id),'startup creates and persists a missing mailbox for an older login')
 assert(!restored.some(r=>r.type==='mail'&&r.user===mail.user),'removed mail stays removed on restart')
 assert(linkedAccounts(inbox)[0]?.id===changed.id,'legacy empty link resolves by login on restart')
}
if(stage==='project'){
 nav('project')
 act('new')
 assert(!$('#dedicated')&&!$('#dialog').textContent.includes('独立浏览环境'),'no environment option when creating a project')
 $('#name').value='工作室'
 click('[name=owner][value="公司"]')
 $('#url').value='demo.example'
 $('#note').value='工作室官网'
 await submitForm()
 assert(current().user==='公司'&&current().url==='https://demo.example/'&&current().dedicated,'project uses a dedicated environment')
 assert(!document.body.innerText.includes('关联')&&!current().projects&&items().length===1,'standalone')
 const studio=current()
 const groups=()=>$$('.projectGroup')
 const search=value=>{$('#q').value=value;$('#q').oninput()}
 assert(groups().length===2&&$$('.projectRows[hidden]').length===0,'both project groups open by default')
 assert($('.emptyGroup')&&$('.filter').hidden&&$('.ownerLabel').textContent==='公司项目','empty group and no redundant filter')
 click('.projectGroup:first-child [data-act=new]')
 assert($('[name=owner]:checked').value==='个人','add to personal group')
 $('#name').value='博客'
 await submitForm()
 const blog=current()
 assert(!$('.projectDetail .field')&&!$('.projectDetail [data-act=open]'),'no empty fields or dead actions')
 assert(listed().map(r=>r.id).join()===[blog.id,studio.id].join()&&!$('.filter').hidden,'group order and filter')
 click('.projectGroup:last-child .groupToggle')
 assert(listed().length===1,'keyboard skips collapsed project rows')
 search('官网')
 assert(!current()&&!$('.projectDetail'),'search excludes notes')
 search('demo.example')
 assert(current()===studio&&!$('.projectRows').hidden&&groups().length===1,'search domain in folded group')
 search('404')
 assert(!current()&&!$('.projectDetail'),'no stale project when search is empty')
 act('clearSearch')
 assert(current()===blog&&$$('.projectRows')[1].hidden,'clearing restores selection and collapsed group')
 $('#filter').value='公司'
 $('#filter').onchange()
 assert(current()===studio&&groups().length===1,'filter by owner')
 act('new')
 assert($('[name=owner]:checked').value==='公司','use active filter when creating')
 act('close')
 act('clearFilter')
 act('edit')
 click('[name=owner][value="公司"]')
 await submitForm()
 assert(current().id===blog.id&&current().user==='公司'&&!$$('.projectRows')[1].hidden,'moving reveals destination')
 click('.projectGroup:last-child [data-act=new]')
 assert($('[name=owner]:checked').value==='公司','add to company group')
 act('close')
 click('.selected + [data-act=rowMore]')
 click('#rowMenu [data-option=delete]')
 assert($('.hint').textContent.includes(blog.name+' · 公司项目'),'confirm project by name and owner')
 await submitForm()
 assert(current().id===studio.id&&items().length===1,'remove only target project')
 act('edit')
 assert(!$('#dedicated')&&!$('#dialog').textContent.includes('独立浏览环境'),'no environment option when editing a project')
 $('#note').value='官网'
 await submitForm()
 assert(current().id===studio.id&&current().dedicated&&current().note==='官网','editing project details keeps its dedicated identity')
}
if(stage==='tests'){
 act('edit')
 act('delete')
 await submitForm()
 assert(!items().length,'remove')
 nav('mail')
 await wait()
 assert(items().length===2&&current().name==='工作邮箱','mail retained')
 await run('next')
 assert(current()===items()[0]&&!current().name,'switch next')
 await run('previous')
 assert(current().name==='工作邮箱','switch prev')
 $('#q').value='Claude'
 $('#q').oninput()
 assert(!$('.item'),'scoped search')
 await init()
 await wait()
 assert(current()?.name==='工作邮箱'&&current().pass==='test-only'&&!('restore' in current()),'reload last mail')
 nav('account')
 assert(items().length===1&&current().name==='office@example.com','account retained')
}
if(stage==='google'){
 nav('mail')
 act('new')
 await provider('Gmail')
 const suffix=$('#mailboxSuffix'),user=$('#user')
 const box=suffix.getBoundingClientRect(),field=user.getBoundingClientRect()
 assert(suffix.textContent==='@gmail.com'&&box.width>0&&box.left===field.right&&box.height===field.height,'Gmail suffix inside the right edge of the input')
 user.value='demo@example.com'
 user.dispatchEvent(new Event('input',{bubbles:true}))
 assert(!suffix.getClientRects().length&&user.getBoundingClientRect().width>field.width,'full address uses entire field')
 $('#user').value='test.user'
 user.dispatchEvent(new Event('input',{bubbles:true}))
 assert(suffix.getClientRects().length&&suffix.textContent==='@gmail.com','suffix restored for short username')
 await submitForm()
 assert(current().user==='test.user@gmail.com'&&!current().name&&$('.selected b').textContent==='test.user'&&items().length===3,'Gmail short username saves full address')
 // Simulate an older entry that was created without an address.
 current().user=''
}
if(stage==='labels'){
 const active=current()
 const sample=(name,url,user='')=>({id:uuid(),type:'mail',name,url,user,labelFixture:true})
 const outlook=sample('Outlook 2',providers.Outlook)
 const google=sample('Gmail 2',providers.Gmail)
 const qq=sample('123456789',providers['QQ 邮箱'],'123456789@qq.com')
 const personal=sample('个人邮箱',providers.Outlook,'home@outlook.com')
 active.name='Gmail 1'
 db.items.unshift(outlook,personal,google)
 db.items.splice(4,0,qq)
 const identify=(r,account)=>receive('mailIdentity',{id:r.id,account})
 identify(active,'work.box@gmail.com')
 identify(google,'weekend@gmail.com')
 identify(outlook,'Alex Chen')
 identify(qq,'other@qq.com')
 assert(current()===active&&webID===active.id&&active.user===''&&mailAddress(active)==='work.box@gmail.com','same profile and no automatic credential changes')
 assert($$('.entries b').map(x=>x.textContent).slice(0,5).join(',')==='Alex Chen,个人邮箱,weekend,work.box,123456789','distinct old and new account names')
 assert($$('.entries small').map(x=>x.textContent).slice(0,5).join(',')==='Outlook,home@outlook.com,Gmail,Gmail,QQ 邮箱','no repeated handle')
 assert($('.selected').title==='work.box@gmail.com','full address on hover')
 assert($$('.mailGroup').length===3&&$('.groupToggle strong').textContent==='Outlook','mail grouped by service')
 assert($$('.mailRow .item').every(row=>row.firstElementChild.matches('.logo')),'mail account rows start with the provider logo')
 act('toggleGroup')
 assert($('.mailRows').hidden,'collapse provider')
 $('#filter').value='Gmail'
 $('#filter').onchange()
 assert($$('.mailGroup').length===1&&$$('.item').length===2&&listed().length===2,'service filter')
 act('clearFilter')
 assert($('.mailRows').hidden,'clear filter keeps collapsed state')
 act('toggleGroup')
 act('rowMore')
 assert($('#rowMenu')&&$('[data-option=delete]').dataset.id===outlook.id,'menu targets its row')
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
 assert(!$('#rowMenu')&&current()===active,'dismiss menu without switching mail')
 act('rowMore')
 click('[data-option=edit]')
 assert(formItem===outlook&&current()===active&&!webID,'edit a different row without navigating')
 act('close')
 await wait()
 act('rowMore')
 click('#rowMenu [data-option=delete]')
 assert($('#dialog .hint').textContent.includes('Alex Chen')&&formItem===outlook,'confirm removal of the selected row')
 act('close')
 await wait()
 assert(current()===active&&webID===active.id,'cancel restores previous page')
 act('addToGroup')
 assert($('.provider[aria-pressed=true]').dataset.id==='Outlook'&&!webID,'add within service')
 act('close')
 await wait()
 assert(mailLabel({...qq,name:qq.user}).subtitle==='QQ 邮箱','address as QQ title is not repeated')
 assert(mailLabel({...google,name:'Gmail2',user:'old@gmail.com'}).title==='old','manual address overrides detection')
 assert(mailLabel({...google,name:'team',user:'team@school.edu'}).subtitle==='Gmail · school.edu','workspace domain remains visible')
 $('#q').value='WEEKEND@gmail.com'
 list()
 assert($$('.item').length===1&&$('.item').dataset.id===google.id,'find a detected address')
 $('#q').value=''
 list()
 act('details')
 act('edit')
 assert(!$('#name').value&&$('#user').value==='work.box@gmail.com','automatic title stays editable')
 $('#name').value='工作'
 identify(outlook,'alex@outlook.com')
 assert($('#name').value==='工作'&&$('#dialog'),'background detection keeps editor')
 act('close')
 await wait()
 assert(JSON.parse(await native('load')).items.find(x=>x.id===active.id).detectedAccount==='work.box@gmail.com','detected label persisted')
 active.user='before@gmail.com'
 active.pass='fixture-old'
 active.name='before'
 await receive('mailIdentity',{id:active.id,tab:active.id.toLowerCase(),account:'after@gmail.com',signedIn:true})
 assert(current()===active&&!webID&&$('.selected b').textContent==='after'&&$('.selected').title===active.user,'signed-in mailbox row updated in place')
 assert($('.mailDetail').textContent.includes('after@gmail.com')&&!$('.mailDetail [data-key=pass],.mailDetail [data-act=reveal]'),'details synchronized without password')
 const synced=JSON.parse(await native('load')).items.find(x=>x.id===active.id)
 assert(synced.user==='after@gmail.com'&&synced.pass===''&&!synced.detectedAccount,'new address persisted without old password')
}
if(stage==='legacy'){
 db.items=db.items.filter(r=>!r.labelFixture)
 await run('details')
 click('.mailDetail [data-act=delete]')
 await submitForm()
 assert(items().length===2&&items().some(x=>x.name==='工作邮箱'),'mailboxes removed independently')
 nav('account')
 const kept=db.items.find(r=>r.type==='mail'&&r.name==='工作邮箱')
 kept.engine='WebKit'
 kept.restore=false
 const example={id:uuid(),type:'mail',name:'旧示例',url:providers.Gmail,user:'test@example.com',sample:true}
 const old={id:uuid(),type:'project',name:'旧项目',user:'个人',url:'https://test.example/',note:'旧备注',tags:[],projects:[]}
 const saved=db.items.find(r=>r.type==='account')
 const secret=saved.pass
 saved.projects=[old.id]
 db.items.unshift(example,old)
 await native('save',JSON.stringify({...db,idle:1,onLaunch:true,showSamples:true,accountAutofill:false}))
 await init()
 await wait()
 assert(!('idle' in db)&&!('onLaunch' in db)&&!('accountAutofill' in db),'old workspace preferences discarded')
 act('settings')
 assert(!$('#samples')&&!$('#accountAutofill')&&!$('[data-act=lock]'),'retired options stay hidden for old preferences')
 await submitForm()
 nav('mail')
 const migrated=items().find(r=>r.id===kept.id)
 assert(migrated&&!('engine' in migrated)&&!('restore' in migrated)&&migrated.user===kept.user&&migrated.pass===kept.pass&&migrated.name===kept.name,'legacy mail preferences dropped without losing mailbox metadata')
 assert(!document.body.innerText.includes('旧示例')&&items().length===2,'only personal mailboxes are shown')
 nav('project')
 assert(current()?.name==='旧项目'&&$('.note').textContent==='旧备注','old record')
 act('edit')
 $('#name').value='已改名'
 await submitForm()
 const updated=JSON.parse(await native('load'))
 assert(!('showSamples' in updated)&&!('accountAutofill' in updated)&&updated.items.every(r=>!r.sample),'next regular save omits retired preferences and examples')
 nav('account')
 assert(current().pass===secret&&!document.body.innerText.includes('已改名'),'old fields intact, independent')
 nav('mail')
 const first=items()[0],firstTab=lastTab(first.id)
 const legacy={id:uuid(),name:'QQ 邮箱',user:'prior@example.com',url:providers['QQ 邮箱'],type:'mail'}
 db.items.push(legacy)
 render()
 await select(legacy.id)
 assert($('.selected b').textContent==='prior'&&$('.selected small').textContent==='QQ 邮箱 · example.com'&&$('.selected').title===legacy.user,'old mailbox label')
 assert(!webID&&$('.mailDetail')&&!$('.tabStrip')&&!$('[data-act=reveal]'),'unopened legacy mailbox starts in details without a password control')
 act('edit')
 $('#name').value='个人'
 await submitForm()
 assert(current()?.id===legacy.id&&current().user===legacy.user,'old profile retained')
 current().name='address.only@qq.com'
 current().user=''
 assert(!webID&&$('.mailDetail'),'editing a closed mailbox preserves details')
 act('edit')
 assert($('#user').value==='address.only@qq.com'&&!$('#name').value,'email stored in old name is editable')
 await submitForm()
 assert(current().id===legacy.id&&current().user==='address.only@qq.com'&&$('.selected b').textContent==='address.only','address-only record survives edit')
 click('.mailDetail [data-act=delete]')
 await submitForm()
 assert(items().length===2&&!items().some(r=>r.id===legacy.id)&&current()===first&&webID===(firstTab?first.id:null),'toolbar removal affects only selected mailbox and preserves the next view')

}
return [stage,section,current()?.name,db.items.length]
