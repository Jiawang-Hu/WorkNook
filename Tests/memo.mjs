import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {cpSync,existsSync,readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const chrome=process.env.CHROME_PATH|| (process.platform==='win32'
 ? join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe')
 : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')

function bridge(){
 let records=''
 window.worknookDesktop={request:async({action,value})=>{
  if(action==='load')return '{"items":[]}'
  if(action==='recentPages')return {mail:[],open:{}}
  if(action==='memoLoad')return records
  if(action==='memoOpenAttachment')window.openedAttachment=value
  if(action==='memoSave'){
   if(window.failMemoSave)throw Error('模拟保存失败')
   if(window.blockSave)await new Promise(resolve=>{window.releaseSave=resolve;window.blockSave=false})
   records=value
  }
  return true
 }}
}
async function check(){
 const expect=(ok,message)=>{if(!ok)throw Error(message)}
 await run('settings')
 await run('recognitionSettings')
 const form=$('#dialog.recognitionDialog')
 expect(form?.querySelector('#documentModels')&&form.querySelector('#imageModels'),'recognition services')
 expect(!form.textContent.includes('识别统计')&&form.querySelector('[type=submit]:enabled'),'recognition settings ready without statistics')
 await run('close')
 await run('note')
 const shadow=$('#memoHost').shadowRoot,q=s=>shadow.querySelector(s)
 expect(q('.lookup kbd')?.textContent==='Ctrl+F','search shortcut')
 expect(q('#dayPick .lucide-calendar-days')&&getComputedStyle(q('.dayHead'),'::after').backgroundImage.includes('memo-notebook.png'),'desktop daily note header')
 const el=q('#thought')
 el.focus()
 for(const html of ['第一行<br>第二行','第一行<br>','<br>第二行','<br>','']){
  el.innerHTML=html
  el.dispatchEvent(new Event('input',{bubbles:true}))
  expect(getComputedStyle(el,'::before').content.includes('此刻')===!el.textContent,'placeholder '+html)
 }
 document.execCommand('insertText',false,'甲乙丙')
 const sel=getSelection()
 sel.setBaseAndExtent(el.firstChild,1,el.firstChild,2)
 const toggle=(cmd,active)=>{
  q('#format').click()
  const b=q('[data-cmd="'+cmd+'"]')
  expect(b?.getAttribute('aria-pressed')===String(active),cmd+' flag '+active+' '+el.innerHTML)
  b.click()
  expect(q('#floating').hidden,'menu closes after '+cmd)
 }
 for(const cmd of ['bold','italic','underline','strikeThrough','hiliteColor']){
  toggle(cmd,false)
  expect(sel.toString()==='乙','selection '+cmd)
  toggle(cmd,true)
  expect(sel.toString()==='乙','selection after disabling '+cmd)
 }
 for(const [cmd,flags] of [['bold',['b','strong']],['italic',['i','em']],['underline',['u']],
                            ['strikeThrough',['s','strike','del']],['hiliteColor',[]]]){
  el.textContent=''
  sel.setBaseAndExtent(el,0,el,0)
  toggle(cmd,false)
  document.execCommand('insertText',false,'样式')
  toggle(cmd,true)
  toggle(cmd,false)
  toggle(cmd,true)
  document.execCommand('insertText',false,'常规')
  const [formatted,plain]=memoParagraphs(el.innerHTML)[0].runs
  expect((formatted.highlight||flags.some(flag=>formatted.flags.includes(flag)))&&
   plain?.text==='常规'&&!plain.highlight&&!flags.some(flag=>plain.flags.includes(flag)),cmd+' text: '+el.innerHTML)
 }
 el.textContent=''
 sel.setBaseAndExtent(el,0,el,0)
 for(const [color,value] of [['e6c7ff','紫色'],['ffcf9f','橙色'],['b9dcff','蓝色']]){
  q('#format').click()
  q('[data-highlight="'+color+'"]').click()
  expect(q('#floating').hidden,'menu closes after highlight color')
  document.execCommand('insertText',false,value)
 }
 toggle('hiliteColor',true)
 document.execCommand('insertText',false,'正常')
 expect(memoParagraphs(el.innerHTML)[0].runs.map(run=>run.highlight||'plain').join()==='e6c7ff,ffcf9f,b9dcff,plain',
  'highlight colors '+el.innerHTML)
 q('#table').click()
 const grid=shadow.querySelectorAll('.tableGrid button')
 expect(grid.length===80,'table size grid')
 const size=q('[data-rows="2"][data-columns="3"]')
 size.dispatchEvent(new Event('pointerover',{bubbles:true}))
 expect(q('#tableDimensions').textContent==='3 列 × 2 行'&&shadow.querySelectorAll('.inSize').length===6,'hover previews the area')
 q('#customTable').click()
 q('#tableRows').value=3
 q('#tableColumns').value=4
 q('#tableSize button').click()
 const table=el.querySelector('table')
 expect(table?.rows.length===3&&[...table.rows].every(row=>row.cells.length===4),'custom table')
 const cell=table.rows[2].cells[3]
 sel.setBaseAndExtent(cell,0,cell,0)
 el.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}))
 expect(table.rows.length===4&&table.rows[3].cells.length===4,'Tab adds four cells')
 const body=el.innerHTML
 el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}))
 await memoWorkspace.finish()
 const saved=JSON.parse(await native('memoLoad')).notes[0].body[0]
 expect(memoParagraphs(saved)[0].runs.map(run=>run.highlight||'plain').join()==='e6c7ff,ffcf9f,b9dcff,plain','preserve colors after saving')
 expect(saved.includes('<table>')&&body.includes('<table>'),'Ctrl+Enter saves the table')
 const waitFor=async predicate=>{
  for(let i=0;i<60;i++){if(predicate())return;await new Promise(r=>setTimeout(r,16))}
  throw Error('wait timed out')
 }
 const stored=async()=>JSON.parse(await native('memoLoad')).notes[0]
 const click=s=>q(s).click()
 const editBody=html=>{
  const el=q('.content .prose')
  el.innerHTML=html;el.dispatchEvent(new Event('input',{bubbles:true}))
 }
 const shortcut=(key,modifier)=>{
  const el=q('.content .prose');el.focus()
  return el.dispatchEvent(new KeyboardEvent('keydown',{key,[modifier]:true,bubbles:true,composed:true,cancelable:true}))
 }
 expect(!q('.snippet').textContent.includes('|')&&getComputedStyle(q('.notePreview')).display==='none','brief hides tables')
 click('[data-view=detail]')
 expect(q('.notePreview table').rows.length===4&&getComputedStyle(q('.notePreview')).display!=='none','detail shows rich table')
 click('.notePreview td')
 expect(!q('#saveEdit')&&q('#saved').textContent==='已保存','clicking the preview opens a clean editor')
 editBody('<i><s>可撤销</s></i><table><tbody><tr><td>行内内容</td><td><br></td></tr></tbody></table>')
 expect(q('#saved').textContent==='保存中…'&&(await stored()).body[0]===saved,'edit remains isolated before save')
 click('#undoEdit')
 expect(!q('#saveEdit')&&q('#saved').textContent==='已保存'&&q('.prose table').rows.length===4,'toolbar undo restores the saved body')
 const markup='<div><i><s>正文</s><br>后续正文</i></div><table><tbody><tr><td>新表格</td><td><br></td></tr></tbody></table>'
 editBody(markup)
 expect(!shortcut('z','ctrlKey')&&!q('#saveEdit')&&q('#saved').textContent==='已保存','Ctrl+Z undo')
 editBody(markup)
 window.failMemoSave=true
 click('#return')
 await waitFor(()=>!q('#memoError').hidden)
 expect(!q('#sheet').open&&(await stored()).body[0]===saved&&q('.prose').textContent.includes('新表格'),'failed autosave keeps both versions without prompting')
 expect(!await memoWorkspace.finish(),'a failed write prevents closing')
 window.failMemoSave=false
 click('#memoError button')
 await waitFor(()=>q('#saved').textContent==='已保存')
 click('#return')
 await waitFor(()=>q('.notePreview'))
 expect(q('.notePreview .noteLead i s')?.textContent==='正文'&&q('.notePreview .noteLead')?.textContent==='正文'&&
  q('.notePreview .noteBlock').textContent==='正文后续正文新表格'&&q('.notePreview td')?.textContent==='新表格',
  'only the formatted opening line is the hover target in detail')
 expect(q('.notePreview .noteLead').offsetWidth===q('.notePreview').clientWidth,'the opening line hover target fills the preview width')
 expect((await stored()).body[0]===markup,'preview decoration stays out of the stored note')
 click('[data-view=brief]')
 expect(q('.snippet.noteLead').textContent==='正文\n后续正文'&&getComputedStyle(q('.notePreview')).display==='none','brief uses the summary as the hover target and omits table cell text')
 click('.noteOpen');editBody('暂停后自动保存')
 await waitFor(()=>q('#saved').textContent==='已保存')
 expect((await stored()).body[0]==='暂停后自动保存'&&!q('#saveEdit'),'idle autosave without a button')
 click('#undoEdit')
 await run('dashboard')
 expect(section==='dashboard'&&(await stored()).body[0]===markup,'switching modules saves undo')
 await run('note')
 window.blockSave=true
 editBody('正在写入')
 expect(!shortcut('s','metaKey'),'Command+S flushes immediately')
 await waitFor(()=>window.releaseSave)
 editBody('退出前修改')
 const finish=memoWorkspace.finish()
 window.releaseSave()
 expect(await finish&&!q('#sheet').open&&(await stored()).body[0]==='退出前修改','close drains edits during a pending write')
 click('#return')
 q('#thought').textContent='保留这份速记'
 q('#thought').dispatchEvent(new Event('input',{bubbles:true}))
 await memoWorkspace.finish()
 const library=async()=>JSON.parse(await native('memoLoad'))
 const drafts=(await library()).drafts
 const beginLog=book=>{
  expect(q('#new').textContent==='新建日志','category always offers a new log')
  click('#new')
  expect(q('#nBook').textContent===book&&!q('.article h1').textContent&&!q('.prose').textContent&&
   !q('.tag')&&q('#record').disabled,'blank log in '+book)
  expect(q('#record').getAttribute('aria-label')==='创建'&&!q('#saveEdit'),'new log only offers create')
 }
 click('[data-place=b1]')
 beginLog('工作日志')
 click('#return')
 expect(q('[data-place=b1][aria-pressed=true]')&&shadow.querySelectorAll('.moment').length===1,'empty log returns to category')
 click('[data-place=b2]')
 beginLog('生活日常')
 editBody('第一条 #散步')
 shortcut('s','ctrlKey')
 expect(!q('#saveEdit')&&!q('#record').disabled&&(await library()).notes.length===1,'typing enables create without a save action')
 window.failMemoSave=true
 click('#record')
 await waitFor(()=>!q('#memoError').hidden&&!q('#record').disabled)
 expect((await library()).notes.length===1&&q('.prose').textContent==='第一条 #散步'&&
  q('#memoError span').textContent.startsWith('日志未创建。'),'failed creation can be retried')
 window.failMemoSave=false
 click('#memoError button')
 await waitFor(()=>q('#new'))
 expect(q('.snippet').textContent.trim()==='第一条'&&q('.hashes').textContent==='#散步','new log in category list')
 beginLog('生活日常')
 editBody('还没有决定是否创建')
 click('#return')
 await waitFor(()=>q('#sheet').open)
 expect(q('#sheet .paneTitle').textContent==='创建日志？'&&q('#keepEditing').textContent==='继续编辑'&&
  q('#discardEdit').textContent==='放弃'&&q('#saveAndLeave').textContent==='创建','category exit asks about creation')
 expect(!await memoWorkspace.finish()&&q('#sheet').open,'a second exit cannot bypass the pending decision')
 click('#keepEditing')
 expect(q('.prose').textContent==='还没有决定是否创建'&&(await library()).notes.length===2,'continue keeps the uncommitted text')
 const leave=run('dashboard')
 await waitFor(()=>q('#sheet').open)
 click('#dismiss')
 await leave
 expect(section==='note'&&q('.prose').textContent==='还没有决定是否创建','closing the dialog cancels module navigation')
 window.failMemoSave=true
 click('#record')
 await waitFor(()=>!q('#memoError').hidden&&!q('#record').disabled)
 window.failMemoSave=false
 click('[data-place=b1]')
 await waitFor(()=>q('#sheet').open)
 click('#discardEdit')
 await waitFor(()=>q('[data-place=b1][aria-pressed=true]'))
 expect(q('#memoError').hidden&&(await library()).notes.length===2,'discard clears a failed creation without adding a record')
 click('[data-place=b2]')
 beginLog('生活日常')
 editBody('第二条')
 shortcut('Escape','shiftKey')
 await waitFor(()=>q('#sheet').open)
 window.failMemoSave=true
 click('#saveAndLeave')
 await waitFor(()=>!q('#memoError').hidden&&!q('#record').disabled)
 expect(q('.prose').textContent==='第二条'&&(await library()).notes.length===2,'failed creation keeps the new editor open')
 window.failMemoSave=false
 click('#return')
 await waitFor(()=>q('#sheet').open)
 click('#saveAndLeave')
 await waitFor(()=>q('#new'))
 const state=await library(),logs=state.notes.filter(n=>n.book===2)
 expect(logs.length===2&&logs[0].id!==logs[1].id&&logs[0].body[0]==='第二条','separate category records')
 click('#when')
 expect(q('[data-month]:enabled small').textContent==='2 条','date filter counts only this category')
 click('#closeDates')
 click('[data-place=all]')
 expect(q('#new').textContent==='继续编写','unfiltered archive still offers the daily draft')
 click('#byCategory');click('[data-which="1"]')
 beginLog('工作日志')
 editBody('工作日志初稿')
 click('#return')
 await waitFor(()=>q('#sheet').open)
 click('#keepEditing')
 shortcut('Enter','ctrlKey')
 await waitFor(()=>q('#new'))
 const created=(await library()).notes.find(n=>n.body[0]==='工作日志初稿')
 click('[data-id="'+created.id+'"] .noteOpen')
 expect(q('#pin')&&!q('#saveEdit')&&q('#saved').textContent==='已保存','open the created log for editing')
 editBody('工作日志定稿')
 expect(q('#saved').textContent==='保存中…'&&!q('#record'),'existing log autosaves')
 shortcut('s','ctrlKey')
 await waitFor(()=>q('#saved').textContent==='已保存')
 click('#return')
 const result=await library()
 expect(result.notes.length===4&&result.notes.find(n=>n.id===created.id).body[0]==='工作日志定稿','saving updates the same log')
 expect(JSON.stringify(result.drafts)===JSON.stringify(drafts),'category writes preserve daily drafts')
 click('[data-place=day]')
 expect(q('#thought').textContent==='保留这份速记'&&q('#pickBook').textContent==='工作日志','original daily draft')
}
async function checkAttachments(){
 const expect=(ok,message)=>{if(!ok)throw Error(message)}
 let seq=0
 const file=name=>({kind:'file',id:++seq,file:crypto.randomUUID(),name})
 const photo={id:++seq,file:crypto.randomUUID(),name:'照片.png',caption:'散步',ocr:[]}
 const first=file('会议记录.pdf'),second=file('很长的文件名'.repeat(6)+'<草稿>.xlsx'),last=file('归档.zip')
 const note=(time,...items)=>({id:++seq,date:new Date().toLocaleDateString('sv-SE'),time,book:1,title:'工作资料',tags:[],
  body:['正文',...items.flatMap(item=>[item,''])]})
 const notes=[note('10:00',first,second),note('09:00',photo,file('资料'),file('文档.docx'),file('清单.txt'),last)]
 const draft={...note('11:00',file(first.name)),draft:true}
 await native('memoSave',JSON.stringify({version:1,books:['未分类','工作日志'],notes,drafts:[draft],bin:[],seq,brief:true,grouping:'月'}))
 await run('note')
 const root=$('#memoHost').shadowRoot,q=s=>root.querySelector(s)
 const strip=q('#feed .strip'),[a,b]=strip.children
 expect(q('.noteTitle.noteLead')?.textContent==='工作资料'&&!q('.notePreview .noteLead'),'an explicit title is the only hover target')
 expect(q('.noteTitle').offsetWidth===q('.noteText').clientWidth,'the title hover target fills the text column')
 expect(strip.dataset.total==='2'&&a.dataset.attachmentId===first.file&&a.offsetWidth>0&&!b.offsetWidth,'one file and total in brief')
 q('.disclose').click()
 expect(b.offsetWidth===a.offsetWidth&&a.offsetTop===b.offsetTop&&b.querySelector('.clip').textContent===second.name,
  'expanded files share a row and preserve the filename')
 expect(!strip.querySelector('[data-remove-file],[data-save-file]')&&strip.scrollWidth<=strip.clientWidth,'read-only strip fits the row')
 q('#quickBody [data-remove-file]').click()
 a.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}))
 expect(!window.openedAttachment&&q('#feed'),'single click leaves the list in place')
 a.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}))
 await memoWorkspace.finish()
 expect(window.openedAttachment===first.file&&q('#feed'),'open the saved file independently of the same-named draft')
 q('[data-place=all]').click()
 q('[data-view=detail]').click()
 const mixed=q('.strip[data-total="5"]')
 expect(mixed.children.length===4&&mixed.firstElementChild.dataset.img===String(photo.id)&&mixed.querySelector('.more').textContent==='+1',
  'images and files share the preview limit in body order')
 q('[data-view=brief]').click()
 q('#keyword').value='归档'
 q('#keyword').dispatchEvent(new Event('input'))
 expect(q('.strip').firstElementChild.dataset.attachmentId===last.file&&q('.strip mark').textContent==='归档','prioritize the matching file')
 q('.strip button').click()
 await memoWorkspace.finish()
 expect(window.openedAttachment===last.file&&q('.moment'),'keyboard activation opens the matching file')
 q('.noteOpen').click()
 expect(!q('.article mark')&&q('.article .memoAttachment'),'no search highlights on editor attachments')
 q('#return').click()
 expect(q('.strip mark')?.textContent==='归档','back restores file result highlight')
 q('[data-place=pics]').click()
 expect(root.querySelectorAll('.picture').length===1&&!q('.openAttachment'),'keep the photo library image-only')
}
async function checkInChrome(t,verify){
 const root=mkdtempSync(join(tmpdir(),'worknook-memo-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const ui=join(root,'UI'),index=join(ui,'index.html')
 cpSync(new URL('../UI/',import.meta.url),ui,{recursive:true})
 writeFileSync(index,readFileSync(index,'utf8').replace('<title>','<script src="mock.js"></script><title>'))
 writeFileSync(join(ui,'mock.js'),'('+bridge+')();window.onload=()=>('+verify+')().then(()=>document.body.textContent="passed",err=>document.body.textContent=err.stack)')
 const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-background-networking','--no-first-run','--disable-sync',
  '--use-mock-keychain','--user-data-dir='+join(root,'profile'),'--virtual-time-budget=6000','--dump-dom',pathToFileURL(index).href],{timeout:20000})
 assert.equal(stdout.split('<body>').at(-1).split('</body>')[0].slice(0,500),'passed')
}
test('Chromium memo formatting, rich previews, undo, automatic save and category creation',{skip:!existsSync(chrome)},t=>checkInChrome(t,check))
test('Chromium memo attachment previews and actions',{skip:!existsSync(chrome)},t=>checkInChrome(t,checkAttachments))

async function checkContentSearch(){
 const expect=(ok,msg)=>{if(!ok)throw Error(msg)}
 const root=()=>$('#memoHost').shadowRoot
 const q=s=>root().querySelector(s)
 const click=s=>q(s).click()
 const search=term=>{q('#keyword').value=term;q('#keyword').dispatchEvent(new Event('input'))}
 let seq=0
 const photo=name=>({file:crypto.randomUUID(),name,id:++seq,caption:'',ocr:[]})
 const file=name=>({...photo(name),kind:'file'})
 const car=photo('现场.png'),unrelated=photo('风景.jpg'),other=photo('旧照片.jpg')
 car.recognition={glm:{description:'白色轿车的前保险杠受损',tags:['轿车'],related:['定损'],provider:'siliconflow'}}
 car.ocr=[{text:'续',rect:[1,2,3,4]},{text:'费',rect:[1,6,3,4]}]
 const doc=file('同名.txt'),second=file('同名.txt'),legacy=file('扫描.pdf')
 car.searchTags=['IMAGE_TAG_123']
 car.caption='OLD_CAPTION_123'
 doc.searchTags=['保险条款','OLD_TAG_123']
 legacy.recognition={paddle:{text:'OLD_OCR_123'},job:{id:'legacy'}}
 legacy.ocr=[{text:'OLD_OCR_123'}]
 const note=(book,...items)=>({id:++seq,date:'2025-01-10',time:'10:00',book,title:'签署记录',tags:[],
  body:['文字',...items.flatMap(item=>[item,''])]})
 const state={version:1,books:['未分类','工作','生活'],notes:[note(1,car,doc,unrelated,legacy),note(2,other,second)],
  drafts:[note(2,file('草稿.txt'))],bin:[note(1,file('回收.txt'))],seq,brief:true,grouping:'月'}
 state.notes[0].body[0]='<span style="background-color: rgb(255, 232, 154)">签署</span>文字'
 state.notes[0].tags=['签署']
 await native('memoSave',JSON.stringify(state))
 const bridge=window.worknookDesktop,request=bridge.request,calls=[]
 const prepared=[]
 bridge.request=async d=>{
  if(d.action!=='memoCloud')return request(d)
  if(d.value==='status')return {}
  if(d.value==='save')return {glm:true}
  if(d.value==='read'){
   calls.push(d)
   return {content:JSON.stringify({description:'已处理'})}
  }
  if(d.value==='fileList')return {}
  if(d.value==='filePrepare'){
   prepared.push(d.file)
   return {state:d.file===legacy.file.toUpperCase()?'ocr':'ready'}
  }
  if(d.value==='fileQuery')return {hits:d.terms.includes('理赔凭证')?
   [{term:'理赔凭证',position:'第 9 行',file:doc.file.toUpperCase(),part:'71'}]:[]}
  if(d.value==='fileSnippet')return {text:'提交理赔凭证后存档'}
  calls.push(d)
  return {}
 }
 await run('note')
 for(let i=0;i<40&&prepared.length<3;i++)await new Promise(resolve=>setTimeout(resolve,20))
 expect(prepared.length===3&&[doc,second,legacy].every(item=>prepared.includes(item.file.toUpperCase())),'all old files from committed notes are indexed automatically')
 search('签署')
 expect(q('.noteTitle mark')?.textContent==='签署','highlight in results')
 click('.noteOpen')
 expect(!q('.article mark')&&q('.prose span')?.style.backgroundColor&&q('.tag').textContent==='#签署','source keeps manual highlighting only')
 click('#return')
 expect(q('.noteTitle mark')?.textContent==='签署','back restores query')
 search('OLD_OCR_123')
 expect(q('#asFiles').textContent==='文件 0'&&q('#asNotes').textContent==='记录 0','no legacy OCR text')
 search('OLD_TAG_123')
 expect(q('#asFiles').textContent==='文件 0'&&q('#asNotes').textContent==='记录 0','no legacy file search terms')
 for(const term of ['IMAGE_TAG_123','OLD_CAPTION_123']){
  search(term)
  expect(q('#asNotes').textContent==='记录 0'&&q('#asPhotos').textContent==='图片 0','no legacy image terms or captions')
 }
 search('保险')
 expect(q('#asNotes').textContent==='记录 1'&&q('#asPhotos').textContent==='图片 1'&&q('#asFiles').textContent==='文件 0','separate media counts')
 click('#asFiles')
 expect(!q('.fileResult'),'file tags excluded')
 search('同名')
 const names=[...root().querySelectorAll('.fileName')]
 expect(names.length===2&&names.every(b=>b.querySelector('mark')?.textContent==='同名'),'highlight both filenames')
 expect(q('.fileOrigin')&&!q('.fileSnippet,[data-read-file],#extraTags,#resultContent'),'no document recognition controls')
 names[1].click()
 expect(window.openedAttachment===names[1].dataset.attachmentId&&!q('#extraTags,#resultContent'),'name opens matching attachment')
 await memoWorkspace.finish()
 click('.openAttachment')
 expect(window.openedAttachment===names[0].dataset.attachmentId&&names[0].dataset.attachmentId!==names[1].dataset.attachmentId,'open distinct same-name file')
 search('签署 保险')
 expect(q('#asNotes').textContent==='记录 1'&&q('#asPhotos').textContent==='图片 0'&&q('#asFiles').textContent==='文件 0','combined note search')
 search('定损')
 click('#asPhotos')
 expect(q('.picture span').textContent.includes('关联词'),'image semantics')
 search('汽车')
 expect(!q('.picture')&&q('.emptyDay'),'offline search has no car dictionary')
 search('白色 西湖')
 expect(q('.nearResults')&&q('.picture b').textContent===car.name&&q('.picture span mark'),'labeled related photo')
 click('#byCategory');click('[data-which="2"]')
 expect(!q('.nearResults')&&!q('.picture')&&q('.emptyDay'),'respect current category')
 click('#clearPeriod')
 search('保单')
 click('#asFiles')
 for(let i=0;i<40&&!q('.emptyDay');i++)await new Promise(resolve=>setTimeout(resolve,20))
 expect(!q('.fileSnippet')&&q('.emptyDay'),'no policy dictionary or document vectors')
 search('扫描.pdf')
 expect(!q('.nearResults')&&q('#asFiles').textContent==='文件 1','literal filename with extension')
 search('太阳能望远镜')
 for(let i=0;i<40&&!q('.emptyDay');i++)await new Promise(resolve=>setTimeout(resolve,20))
 expect(!q('.nearResults')&&q('.emptyDay'),'no unrelated suggestions')
 expect(!calls.some(d=>d.value==='read'),'all queries are local')
 search('续费')
 click('#asPhotos')
 click('.picture')
 expect(root().querySelectorAll('.focusbox').length===2,'multiline OCR location')
 click('#readImage')
 expect(q('#resultContent').textContent.includes('保险杠')&&!q('#extraTags')&&!q('#sheet').textContent.includes('自定义检索词'),'recognition only')
 click('#readDone')
 click('#origin')
 expect(!q('.focusbox,.article mark'),'no search overlay on original photo')
 expect(q('figure .frame')&&q('figure .remove')&&!q('figcaption,.imageResult,figure .prompt'),'no caption or recognition controls under the image')
 click('figure .frame')
 click('#readZoom')
 expect(q('#resultContent').textContent.includes('保险杠'),'zoom keeps recognition details')
 click('#readDone')
 click('figure .remove')
 expect(root().querySelectorAll('figure').length===1&&q('figure img').alt===unrelated.name,'remove only the selected image')
 click('#undoEdit')
 expect(root().querySelectorAll('figure').length===2&&q('figure img').alt===car.name,'undo restores the image')
 click('#return')
 click('[data-place=documents]')
 expect(root().querySelectorAll('.fileResult').length===3,'file library')
 expect(!q('#legacyMedia')&&!calls.some(c=>c.value==='fileOCR'||c.value==='read'),'no opt-in controls or upload without keys')
 expect(q('.fileProgress')?.textContent.includes('文字识别'),'scan waits for credentials')
 click('[data-place=pics]')
 click('#byCategory');click('[data-which="1"]')
 expect(!q('#legacyMedia'),'no gallery opt-in controls')
 await memoWorkspace.recognition.save({glm:'mock'})
 for(let i=0;i<40&&calls.filter(d=>d.value==='read').length<2;i++)await new Promise(resolve=>setTimeout(resolve,20))
 await memoWorkspace.finish()
 const saved=JSON.parse(await native('memoLoad'))
 const fromFile=id=>saved.notes.flatMap(n=>n.body).find(i=>i?.file===id)
 const reads=calls.filter(d=>d.value==='read')
 expect(reads.length===2&&[unrelated,other].every(p=>fromFile(p.file).recognition.glm.description==='已处理'&&reads.some(d=>d.file===p.file)),'automatic recognition ignores filters and skips existing results')
 expect(!fromFile(legacy.file).recognition&&!fromFile(legacy.file).ocr&&!fromFile(doc.file).searchTags&&
  !fromFile(car.file).searchTags&&fromFile(car.file).caption==='OLD_CAPTION_123'&&fromFile(car.file).recognition.glm.tags[0]==='轿车','retire only manual terms')
 expect(prepared.length===3&&!calls.some(c=>c.value==='fileOCR'),'saving recognition results does not reindex files or upload scans')
 search('理赔凭证')
 click('#asFiles')
 await new Promise(resolve=>setTimeout(resolve,350))
 expect(q('#asNotes').textContent==='记录 1'&&q('#asFiles').textContent==='文件 1'&&
  q('.fileName')?.dataset.attachmentId===doc.file&&q('.documentHit b')?.textContent==='第 9 行','body hit identifies one same-name file')
}
test('Chromium memo file library, isolated media hits, OCR positions and automatic recognition of older files and pictures',{skip:!existsSync(chrome)},t=>checkInChrome(t,checkContentSearch))

async function checkPhotoSearch(){
 const expect=(ok,msg)=>{if(!ok)throw Error(msg)}
 const root=()=>$('#memoHost').shadowRoot,q=s=>root().querySelector(s)
 const search=term=>{q('#keyword').value=term;q('#keyword').dispatchEvent(new Event('input'))}
 const wait=()=>new Promise(r=>setTimeout(r,650))
 let seq=0
 const photo=(name,description)=>({id:++seq,file:crypto.randomUUID(),name,caption:'',ocr:[],
  recognition:{glm:{description,provider:'siliconflow'}}})
 const exact=photo('正面.jpg','蓝色汽车')
 const similar=photo('侧面.jpg','白色轿车')
 const doc={id:++seq,file:crypto.randomUUID(),name:'文档正文.txt',kind:'file'}
 const note=(book,item)=>({id:++seq,date:'2026-01-10',time:'10:00',book,title:'记录',tags:[],body:['正文',item,'']})
 const state={version:1,books:['未分类','工作','生活'],notes:[note(1,exact),note(2,similar),note(2,doc)],
  drafts:[],bin:[],seq,brief:true,grouping:'月'}
 await native('memoSave',JSON.stringify(state))
 const bridge=window.worknookDesktop,request=bridge.request,queries=[]
 bridge.request=async d=>{
  if(d.action!=='memoCloud')return request(d)
  if(d.value==='status')return {siliconflow:true}
  if(d.value==='photoBatch')return {count:2,more:false}
  if(d.value==='photoQuery'){
   queries.push(d.query)
   if(d.query==='汽车'&&d.scope?.join()!==similar.file)throw Error('KNN scope')
   return {hits:[{file:doc.file,score:1},{file:exact.file,score:.95},{file:similar.file,score:.9}]}
  }
  throw Error('unexpected request')
 }
 await run('note')
 q('[data-place=all]').click()
 const input=q('#keyword')
 input.focus()
 const compose=value=>{
  input.value=value
  input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,inputType:'insertCompositionText'}))
 }
 input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
 compose('qi che')
 compose('汽车')
 expect(!q('#asNotes')&&q('#clear').hidden,'no search during IME composition')
 input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'汽车'}))
 const result=q('#asNotes')
 expect(result?.textContent==='记录 1'&&q('.matchInfo mark')?.textContent==='汽车'&&!q('#clear').hidden,'commit starts search without another input event')
 input.dispatchEvent(new InputEvent('input',{bubbles:true}))
 expect(q('#asNotes')===result,'trailing input does not render the same search twice')
 expect(q('#asPhotos[aria-busy=true]')&&!q('#searchPhotos')&&!queries.length,'automatic search shows progress before sending')
 await wait()
 expect(queries.join()==='汽车'&&q('#asPhotos').textContent==='图片 2'&&q('#asPhotos[aria-busy=false]'),'automatic photo search after a record hit')
 expect(q('.semanticTitle')?.textContent==='其他相关内容'&&q('.semanticMatches img').alt===similar.name&&
  root().querySelectorAll('.semanticMatches .picture').length===1&&q('.moment ~ .semanticMatches'),'distinct photo group follows literal matches')
 q('#asPhotos').click()
 await wait()
 expect(queries.join()==='汽车','switching tabs reuses the same results')
 expect([...root().querySelectorAll('.picture img')].map(img=>img.alt).join()==='正面.jpg,侧面.jpg','literal first, distinct photos only')
 expect(q('.semanticTitle')?.textContent==='其他相关内容'&&q('#asPhotos').textContent==='图片 2','separate semantic group')
 q('#byCategory').click();q('[data-which="1"]').click()
 expect(q('#asPhotos').textContent==='图片 1'&&!q('.semanticTitle'),'semantic hits respect category')
 q('#byCategory').click();q('[data-which=""]').click()
 input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
 compose('wei wan cheng')
 await wait()
 expect(queries.length===1,'unconfirmed IME text never reaches vector service')
 input.value='未完成输入'
 input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:input.value}))
 q('#asFiles').click()
 search('文档正文')
 await wait()
 expect(queries.length===1&&q('#asFiles').textContent==='文件 1','file view cancels pending query')
 q('#asNotes').click()
 search('代步工具')
 expect(q('.semanticStatus')&&q('#asPhotos[aria-busy=true]')&&!q('.emptyDay,#searchPhotos'),'empty literal results wait for automatic search')
 await wait()
 expect(queries.join()==='汽车,代步工具'&&q('#asNotes').textContent==='记录 0'&&q('#asFiles').textContent==='文件 0'&&
  q('#asPhotos').textContent==='图片 2'&&root().querySelectorAll('.semanticMatches .picture').length===2,'automatic results only count as images')
 q('.semanticMatches .picture').click()
 expect(q('#origin')&&q('#readImage'),'related photos can be opened directly from records')
 q('#return').click()
 q('#clear').click()
 expect(!q('.semanticMatches,#asPhotos,.semanticStatus')&&q('[data-place=all][aria-pressed=true]'),'clearing removes related content')
}
test('Chromium commits IME search and shows distinct related photos automatically on records and photos only',{skip:!existsSync(chrome)},t=>checkInChrome(t,checkPhotoSearch))
