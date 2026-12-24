'use strict'
let memoWorkspace, memoLoading

// Keep a single editor in an isolated DOM. No page navigation or third-party frame
// is needed and the main workspace retains ownership of the native bridge.
async function mountMemo(){
 if(memoWorkspace)return memoWorkspace.enter()
 if(memoLoading)return memoLoading
 const host=$('#memoHost'),root=host.shadowRoot||host.attachShadow({mode:'open'})
 root.innerHTML='<div class="center">正在打开备忘录…</div>'
 memoLoading=(async()=>{
  try{
   // Avoid transitioning initially unstyled controls from system button colors.
   const template=$('#memoTemplate').content.cloneNode(true)
   const links=[template.querySelector('link')]
   if(!window.worknookDesktop){
    const mac=links[0].cloneNode()
    mac.href='memo-mac.css'
    links.push(mac)
   }
   const styles=links.map(link=>new Promise((resolve,reject)=>{
    link.onload=resolve
    link.onerror=()=>reject(Error('无法加载备忘录样式。'))
   }))
   root.prepend(...links)
   const [saved]=await Promise.all([native('memoLoad'),...styles])
   const data=saved?JSON.parse(saved):null
   root.querySelector('.center').replaceWith(template)
   memoWorkspace=buildMemo(root,data)
  }catch(e){
   root.innerHTML='<div class="center"><span></span><button class="outline">重新打开</button></div>'
   root.querySelector('span').textContent=e.message||'备忘录读取失败，原文件已保留。'
   root.querySelector('button').onclick=mountMemo
  }finally{memoLoading=null}
 })()
 return memoLoading
}

function buildMemo(root,data){
 const $=s=>root.querySelector(s), $$=s=>Array.from(root.querySelectorAll(s))
 const glyph=(k,n=18)=>memoIcons[k]?memoIcons[k].replaceAll('SIZE',n):icon(k,n)
 const btn=(id,k,t,c='')=>'<button id="'+id+'" class="ib '+c+'" title="'+t+'" aria-label="'+t+'">'+glyph(k,20)+'</button>'
 $$('i[data-icon]').forEach(i=>i.outerHTML=glyph(i.dataset.icon,19))
 // :only-child ignores text nodes, so text<br>text must not count as an empty line.
 function syncHint(el){
  el.toggleAttribute('data-blank-line',el.childNodes.length===1&&el.firstChild.localName==='br')
 }
 if(window.worknookDesktop)$('.lookup kbd').textContent='Ctrl+F'
 const mobile=()=>innerWidth<=730
 function hideNav(){ $('#root').classList.remove('open');$('#root').classList.add('quiet') }
 function showNav(){ $('#root').classList.remove('quiet');$('#root').classList.add('open') }
 $('#collapse').onclick=hideNav;$('#showSide').onclick=showNav
 $('.navtitle h2').insertAdjacentHTML('afterbegin',glyph('note',23))
 const views={day:['sun','今日速记'],all:['notebook-text','全部记录'],pics:['images','图片库'],documents:['files','文件库'],pinned:['pin','置顶记录']}
 // IDs survive renames and removals. 0 is an unassigned record, never a user category.
 const books=['未分类','工作日志','生活日常','旅行灵感','读书摘录']
 const inks=['#647392','#4976eb','#23a88d','#f29b42','#9667d9','#d6598c','#478594']
 const liveBooks=()=>books.map((name,id)=>({id,name})).filter(b=>b.id&&b.name)
 const firstBook=()=>liveBooks()[0]?.id||0
 const selectableBooks=()=>notes.some(n=>!n.book)?[...liveBooks(),{name:books[0],id:0}]:liveBooks()
 const optionsFor=(items,id)=>items.map(o=>'<option value="'+o.id+'" '+(String(id)===String(o.id)?'selected':'')+'>'+esc(o.name)+'</option>').join('')
 const categoryOptions=id=>optionsFor([{id:'',name:'全部类别'},...selectableBooks()],id)
 const bookColor=i=>inks[i%inks.length]
 function bookIcon(i,size=18){return '<span class="bookIcon" style="color:'+bookColor(i)+'">'+glyph('folder',size)+'</span>'}
 function renderRail(){
  $('#views').innerHTML=Object.entries(views).map(([id,[k,v]])=>'<button class="destination" data-place="'+id+'" aria-pressed="'+(mode===id)+'">'+glyph(k,20)+v+'</button>').join('')
  $('#shelves').innerHTML=liveBooks().map(({name,id})=>'<button class="destination" data-place="b'+id+'" aria-pressed="'+(mode==='b'+id)+'" title="'+esc(name)+'">'+bookIcon(id,19)+'<span class="clip">'+esc(name)+'</span></button>').join('')||'<button class="link noCategory" id="emptyBook">添加类别</button>'
  if($('#emptyBook'))$('#emptyBook').onclick=()=>$('#addBook').click()
  $$('[data-place]').forEach(b=>b.onclick=()=>navTo(b.dataset.place,today))
  $('#clear').hidden=!query;$('.lookup kbd').hidden=!!query
  $('#bin').innerHTML=glyph('trash',18)+'最近删除'+(bin.length?'<small>'+bin.length+'</small>':'')
 }
 $('#foldBooks').onclick=()=>{$('#shelves').hidden=!$('#shelves').hidden;$('#foldBooks').setAttribute('aria-expanded',!$('#shelves').hidden)}
 $('#addBook').onclick=()=>createBook(i=>navTo('b'+i))
 $('#manageBooks').onclick=manageBooks
 function manageBooks(){
  const rows=liveBooks().map(({id,name})=>'<div class="manageRow">'+bookIcon(id,19)+'<span class="clip" title="'+esc(name)+'">'+esc(name)+'</span><small>'+notes.filter(n=>n.book===id).length+' 条</small><button data-rename="'+id+'" aria-label="修改'+esc(name)+'">修改</button><button class="erase" data-remove-book="'+id+'" aria-label="删除'+esc(name)+'">删除</button></div>').join('')
  showDialog('管理类别','<div class="manageList">'+(rows||'<p>还没有类别</p>')+'</div><div class="dateActions"><button id="addManaged" class="link">'+glyph('plus',16)+'添加类别</button><button class="primary" id="managed">完成</button></div>')
  $('#managed').onclick=()=>$('#sheet').close()
  $('#addManaged').onclick=()=>createBook(manageBooks,0,true)
  $$('[data-rename]').forEach(b=>b.onclick=()=>createBook(manageBooks,+b.dataset.rename,true))
  $$('[data-remove-book]').forEach(b=>b.onclick=()=>removeBook(+b.dataset.removeBook))
 }
 function updateCategoryView(){
  renderRail()
  if(current){const y=$('#page')?.scrollTop;render();if($('#page'))$('#page').scrollTop=y||0}
  else surfaceAtPosition()
 }
 function bookNameField(name=''){
  return '<input class="field" id="bookName" autocomplete="off" aria-label="类别名称" aria-describedby="bookError" placeholder="输入类别名称" value="'+esc(name)+'" maxlength="24"><div id="bookError" role="alert"></div>'
 }
 function readBookName(id=0){
  const name=$('#bookName').value.trim()
  let error=''
  if(!name)error='请填写类别名称'
  else if(books.some((v,i)=>v&&i!==id&&v.toLocaleLowerCase()===name.toLocaleLowerCase()))error='已有同名类别'
  $('#bookError').textContent=error
  return error?'':name
 }
 function createBook(done,id=0,managing=false){
  showDialog(id?'修改类别':'添加类别',bookNameField(id?books[id]:'')+'<div class="dateActions end"><button id="cancelBook" class="cancel">取消</button><button class="primary" id="make">'+(id?'保存':'创建')+'</button></div>')
  const input=$('#bookName');input.focus();input.select()
  $('#cancelBook').onclick=()=>managing?manageBooks():$('#sheet').close()
  $('#make').onclick=()=>{
   const name=readBookName(id)
   if(!name)return
   const key=id||books.length;books[key]=name;changed();$('#sheet').close()
   $('#shelves').hidden=false;$('#foldBooks').setAttribute('aria-expanded',true)
   if(managing)updateCategoryView();else renderRail()
   done(key)
  }
  input.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter')$('#make').click()}
 }
 function removeBook(id){
  const affected=()=>[...notes,...bin,...drafts.values(),current,edit?.source].filter(n=>n?.book===id)
  const hasContent=affected().length>0
  const assigned=notes.filter(n=>n.book===id).length
  const content='其中的 '+assigned+' 条记录、相关草稿和「最近删除」中的内容'
  const options=optionsFor([
   {id:'delete',name:'直接删除全部内容'},
   {id:'new',name:'移至自定义新类别'},
   ...liveBooks().filter(b=>b.id!==id).map(({id,name})=>({id,name:'移至「'+name+'」'}))
  ],'delete')
  const fields=hasContent?'<label class="editorField">内容处理方式<select id="bookDisposition">'+options+'</select></label>'+
   '<div class="editorField" id="newBookField" hidden>'+bookNameField()+'</div>':''
  showDialog('删除类别？','<p>将删除「'+esc(books[id])+'」。'+(hasContent?'<span id="bookRemovalEffect" aria-live="polite">'+content+'将被永久删除。</span>':'')+'</p>'+fields+
   '<div class="dateActions end"><button class="cancel" id="keepBook">取消</button><button class="danger" id="removeBook">删除类别</button></div>')
  const disposition=$('#bookDisposition'),input=$('#bookName'),confirm=$('#removeBook')
  if(disposition){
   const nameField=$('#newBookField')
   const effect=$('#bookRemovalEffect')
   disposition.onchange=()=>{
    nameField.hidden=disposition.value!=='new'
    effect.textContent=content+(disposition.value==='delete'?'将被永久删除。':'会保留，并归入所选类别。')
   }
   input.oninput=()=>{$('#bookError').textContent=''}
   disposition.focus()
  }
  $('#keepBook').onclick=manageBooks
  if(!disposition)$('#keepBook').focus()
  confirm.onclick=async()=>{
   const choice=disposition?.value||'delete'
   const name=choice==='new'?readBookName():''
   if(choice==='new'&&!name){input.focus();return}
   // Let pending edits finish before removing the records they may update.
   if(importing||editorSave){
    confirm.disabled=true
    if(disposition)disposition.disabled=true
    if(input)input.disabled=true
    await importing
    await editorSave
    if(!confirm.isConnected||!$('#sheet').open)return
   }
   if(choice==='delete')deleteBookContents(id)
   else{
    const target=choice==='new'?books.length:Number(choice)
    if(choice==='new')books.push(name)
    for(const n of affected())n.book=target
   }
   books[id]=null;changed()
   if(mode==='b'+id)mode='all'
   if(priorView?.mode==='b'+id)priorView.mode='all'
   if(categoryFilter===String(id))categoryFilter=''
   if(priorView?.categoryFilter===String(id))priorView.categoryFilter=''
   $('#sheet').close()
   updateCategoryView()
   manageBooks()
  }
 }
 function deleteBookContents(id){
  const removed=new Set([...notes,...bin,...drafts.values()].filter(n=>n.book===id))
  for(const n of removed){
   for(const part of n.body)if(part?.file)retiredFiles.add(fileKey(part))
  }
  notes=notes.filter(n=>!removed.has(n))
  bin=bin.filter(n=>!removed.has(n))
  for(const [date,draft] of drafts)if(removed.has(draft))drafts.delete(date)

  if(removed.has(current)||removed.has(edit?.source)||(edit?.creating&&current.book===id)){
   for(const key of edit?.imports||[])retiredFiles.add(key)
   edit=null;current=null;picked=null
  }else if(edit){
   if(current.book===id)current.book=edit.source.book
   if(edit.creating&&edit.source.book===id)edit.source.book=current.book
  }
 }
 function bookPicker(el,selected,done){
  const f=floating(el,liveBooks().map(({name,id})=>'<button data-b="'+id+'">'+bookIcon(id)+'<span class="clip">'+esc(name)+'</span><span class="spacer"></span>'+(selected===id?glyph('check',16):'')+'</button>').join('')+'<button class="addFolder">'+glyph('plus')+'添加类别</button>')
  f.querySelectorAll('[data-b]').forEach(b=>b.onclick=()=>{closePopup();done(+b.dataset.b)})
  f.querySelector('.addFolder').onclick=()=>{closePopup();createBook(done)}
 }
 let categoryFilter=''
 const selectedBook=()=>mode.startsWith('b')?+mode.slice(1):['all','pics','documents','search'].includes(mode)&&categoryFilter!==''?+categoryFilter:null
 function categoryButton(){
  return '<button id="byCategory" aria-expanded="false" class="'+(categoryFilter!==''?'filtered':'')+'">'+glyph('folder',17)+'<span class="clip">'+esc(categoryFilter===''?'全部类别':books[+categoryFilter])+'</span>'+icon('down',14)+'</button>'
 }
 function chooseFilter(){
  const el=$('#byCategory')
  if(el.getAttribute('aria-expanded')==='true')return closePopup()
  const entries=[{id:'',name:'全部类别'},...selectableBooks()]
  const menu=floating(el,entries.map(({id,name})=>'<button data-which="'+id+'">'+(id===''?glyph('list',17):bookIcon(id))+'<span class="clip">'+esc(name)+'</span><span class="spacer"></span>'+(categoryFilter===String(id)?glyph('check',15):'')+'</button>').join(''))
  el.setAttribute('aria-expanded','true')
  menu.querySelectorAll('[data-which]').forEach(b=>b.onclick=()=>{
   categoryFilter=b.dataset.which;folded.clear();surface()
  })
 }

 let noticeTimer
 function hint(t){clearTimeout(noticeTimer);$('#notice').textContent=t;$('#notice').className='on';noticeTimer=setTimeout(()=>$('#notice').className='',2350)}
 let seq=0
 const pad=x=>String(x).padStart(2,'0')
 const iso=d=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')
 let now=new Date(),today=iso(now)
 const prior=days=>iso(new Date(now.getFullYear(),now.getMonth(),now.getDate()-days))
 const monthAgo=(i,d)=>iso(new Date(now.getFullYear(),now.getMonth()-i,d))
 const dateLabel=s=>s.split('-').map((v,i)=>+v+['年','月','日'][i]).join('')
 const showStamp=n=>dateLabel(n.date)+'  '+n.time
 let period='全部时间',from='',until='',grouping='月',year=now.getFullYear(),folded=new Set(),bin=[]
 const inRange=n=>(!from||n.date>=from)&&(!until||n.date<=until)
 function place(el,anchor,align='left'){
  const r=anchor.getBoundingClientRect(),w=el.offsetWidth,h=el.offsetHeight
  el.style.left=Math.max(10,Math.min((align==='right'?r.right-w:r.left),innerWidth-w-10))+'px'
  el.style.top=Math.max(10,r.bottom+h+16<innerHeight?r.bottom+8:Math.max(r.top-h-8,Math.min(r.bottom+8,innerHeight-h-12)))+'px'
 }
 function closePopup(){
  $('#format')?.setAttribute('aria-expanded','false')
  $('#table')?.setAttribute('aria-expanded','false')
  $('#popup').hidden=true;$('#floating').hidden=true
  $('#when')?.setAttribute('aria-expanded',false)
  $('#byCategory')?.setAttribute('aria-expanded',false)
 }
 function floating(el,html,align){
  closePopup()
  let f=$('#floating');f.innerHTML=html;f.hidden=false;place(f,el,align)
  return f
 }
 function resetDates(){period='全部时间';from='';until='';folded.clear();closePopup()}
 function filterDates(label,start='',end=''){
  period=label;from=start;until=end;folded.clear();closePopup();surface()
 }
 function editTags(n){
  showDialog('编辑标签','<input class="field" aria-label="标签" id="tagIn" placeholder="用空格分隔多个标签" value="'+esc(n.tags.join(' '))+'"><div class="dateActions end"><button id="tagOk" class="primary">完成</button></div>')
  $('#tagIn').focus()
  $('#tagOk').onclick=()=>{n.tags=[...new Set($('#tagIn').value.split(/[#，,\s]+/).filter(Boolean))];$('#sheet').close();update();render()}
  $('#tagIn').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('#tagOk').click()}
 }
 function withBook(n){
  const el=$('#editDate')
  el.insertAdjacentHTML('afterend','<button id="nBook">'+bookIcon(n.book,16)+'<span class="clip">'+esc(books[n.book])+'</span></button>')
  $('#nBook').onclick=()=>bookPicker($('#nBook'),n.book,i=>{n.book=i;update();render()})
 }
 root.addEventListener('pointerdown',e=>{
  if(!e.target.closest('#popup,#floating,#when,#format,#byCategory,#table'))closePopup()
  if(mobile()&&e.target.closest('main'))hideNav()
 })
 window.addEventListener('resize',closePopup)


 function timeChoices(){return [['全部时间','',''],['今天',today,today],['昨天',prior(1),prior(1)],['近 7 天',prior(6),today],['近 30 天',prior(29),today],['本月',monthAgo(0,1),iso(new Date(now.getFullYear(),now.getMonth()+1,0))],['上个月',monthAgo(1,1),monthAgo(0,0)],['今年',today.slice(0,4)+'-01-01',today.slice(0,4)+'-12-31']]}
 function openDates(){
  const d=$('#popup')
  const quick=timeChoices()
  const months=Array.from({length:12},(_,i)=>{const key=year+'-'+pad(i+1);let count=notes.filter(n=>n.date.startsWith(key)&&byCategory(n)).length
  return '<button data-month="'+key+'" aria-pressed="'+(period===dateLabel(key))+'" '+(count?'':'disabled')+'>'+ (i+1)+'月'+(count?'<small>'+count+' 条</small>':'')+'</button>'}).join('')
  d.hidden=false;$('#when').setAttribute('aria-expanded',true);place(d,$('#when'),'left')
  d.innerHTML='<div class="paneTitle">按时间查找<span class="spacer"></span>'+btn('closeDates','close','关闭时间筛选')+'</div><div class="quick">'+quick.map(([t],i)=>'<button data-q="'+i+'" aria-pressed="'+(t===period)+'">'+t+'</button>').join('')+'</div><div class="years">'+btn('prev','left','上一年')+'<button id="whole" title="查看全年">'+year+' 年</button>'+btn('next','right','下一年')+'</div><div class="months">'+months+'</div><div class="rangeTitle">自定义日期范围</div><div class="rangeInputs"><input aria-label="开始日期" type="date" id="from" value="'+(from||prior(29))+'"><span>至</span><input aria-label="结束日期" type="date" id="until" value="'+(until||today)+'"></div><div id="dateError" role="alert"></div><div class="dateActions"><button class="link" id="resetDates">重置</button><button class="primary" id="applyDates">应用范围</button></div>'
  $('#closeDates').onclick=closePopup;$('#resetDates').onclick=()=>filterDates('全部时间')
  $('#prev').onclick=()=>{year--;openDates()};$('#next').onclick=()=>{year++;openDates()}
  $('#whole').onclick=()=>filterDates(year+'年',year+'-01-01',year+'-12-31')
  $$('[data-q]').forEach(b=>b.onclick=()=>filterDates(...quick[+b.dataset.q]))
  $$('[data-month]').forEach(b=>b.onclick=()=>{const s=b.dataset.month;filterDates(dateLabel(s),s+'-01',iso(new Date(year,+s.slice(5),0)))})
  $('#applyDates').onclick=()=>{
   let a=$('#from').value,b=$('#until').value
   if(!a||!b||a>b){$('#dateError').textContent='请检查起止日期，结束日期不能早于开始日期。';return}
   const fmt=s=>s.slice(2).replaceAll('-','.')
   filterDates(a===b?dateLabel(a):fmt(a)+' – '+fmt(b),a,b)
  }
 }
 function showDialog(heading,content,onDismiss){
  const el=$('#sheet')
  const dismiss=onDismiss||(()=>el.close())
  el.innerHTML='<div class="paneTitle">'+heading+'<span class="spacer"></span>'+btn('dismiss','close','关闭')+'</div>'+content
  $('#dismiss').onclick=dismiss
  if(!el.open)el.showModal()
  el.oncancel=onDismiss?e=>{e.preventDefault();dismiss()}:null
  el.onclick=e=>{if(e.target===el){const r=el.getBoundingClientRect();if(e.clientY<r.top||e.clientY>r.bottom||e.clientX<r.left||e.clientX>r.right)dismiss()}}
 }
 function editDate(n){
  showDialog('调整记录时间','<p>备忘录和图片会一起归入所选日期。编辑内容会保留这个时间。</p><div class="rangeInputs editTime"><input aria-label="记录日期" type="date" id="recordDate" value="'+n.date+'"><input aria-label="记录时间" type="time" id="recordTime" value="'+n.time+'"></div><div id="dateError"></div><div class="dateActions"><button class="link" id="setNow">设为现在</button><button class="primary" id="applyTime">保存时间</button></div>')
  $('#setNow').onclick=()=>{$('#recordDate').value=iso(new Date());$('#recordTime').value=new Date().toTimeString().slice(0,5)}
  $('#applyTime').onclick=()=>{
   const key=$('#recordDate').value,t=$('#recordTime').value
   if(!key||!t){$('#dateError').textContent='请填写日期和时间';return}
   if(n.draft&&key!==edit.source.date&&inProgress(drafts.get(key))){$('#dateError').textContent='这一天还有未提交的速记，请先记录后再调整日期';return}
   if((n.draft||edit.creating)&&(n.date!==key||n.time!==t))n.fixedTime=true
   n.date=key;n.time=t;$('#sheet').close();update()
  }
 }
 function restore(n){
  if(!bin.includes(n))return
  bin=bin.filter(a=>a!==n);notes.push(n);sort();changed();$('#sheet').close();navTo('day',n.date);hint('已恢复到 '+dateLabel(n.date))
 }
 function openBin(){
  showDialog('最近删除','<p>恢复备忘录时，图片、标签和原记录时间会一并保留。</p>'+(bin.length?'<div class="binList">'+bin.map((n,i)=>'<div><span><b class="clip">'+esc(title(n))+'</b><small>'+showStamp(n)+' · '+imgs(n).length+' 张图片</small></span><button class="link" data-restore="'+i+'">'+glyph('rotate-ccw',16)+'恢复</button></div>').join('')+'</div>':'<div class="binEmpty">'+glyph('trash',28)+'暂无已删除的备忘录</div>'))
  $$('[data-restore]').forEach(b=>b.onclick=()=>restore(bin[b.dataset.restore]))
 }
 $('#bin').onclick=openBin
 function removeNotes(rows,back){
  const count=rows.length,photos=rows.reduce((sum,n)=>sum+imgs(n).length,0)
  const label=count===1?'「'+esc(title(rows[0]))+'」':count+' 条备忘录'
  showDialog(count===1?'删除备忘录？':'删除这 '+count+' 条记录？',
   '<p>'+label+(photos?'和其中的 '+photos+' 张图片':'')+'将移到「最近删除」，可以随时恢复。</p>'+
   '<div class="dateActions end"><button class="cancel" id="keep">'+(back?'返回选择':'取消')+'</button>'+
   '<button class="danger" id="removeNote">'+glyph('trash',16)+'确认删除</button></div>')
  $('#keep').onclick=back||(()=>$('#sheet').close())
  $('#keep').focus()
  $('#removeNote').onclick=()=>{
   $('#sheet').close()
   const selected=new Set(rows)
   notes=notes.filter(n=>!selected.has(n))
   bin=rows.concat(bin)
   if(!current)originY=$('main').scrollTop
   surface(true);changed()
   hint('已将 '+count+' 条记录移到最近删除')
   $('#notice').insertAdjacentHTML('beforeend','<button id="undo">撤销</button>')
   $('#undo').onclick=()=>{
    notes=notes.concat(bin.filter(n=>selected.has(n)))
    bin=bin.filter(n=>!selected.has(n))
    sort();changed()
    if(!current)surfaceAtPosition()
    else renderRail()
    hint('已撤销删除')
   }
   clearTimeout(noticeTimer)
   noticeTimer=setTimeout(()=>{$('#notice').className='';$('#notice').innerHTML=''},5500)
  }
 }
 function readable(html,includeTables=true){
  const d=document.createElement('div');d.innerHTML=html
  if(!includeTables)d.querySelectorAll('table').forEach(table=>table.remove())
  d.querySelectorAll('.taskLine input').forEach(e=>e.replaceWith(e.parentElement.textContent.trim()?(e.hasAttribute('checked')?'☑  ':'☐  '):''))
  d.querySelectorAll('br').forEach(e=>e.replaceWith('\n'))
  d.querySelectorAll('div,p,li,h2,h3,h4,pre,blockquote').forEach(e=>{if(e.tagName==='LI')e.prepend('• ');e.append('\n')})
  d.querySelectorAll('table').forEach(table=>{
   const rows=Array.from(table.rows,row=>Array.from(row.cells,cell=>cell.textContent.trim()).filter(Boolean).join('  |  ')).filter(Boolean)
   table.replaceWith(rows.length?'\n'+rows.join('\n')+'\n':'')
  })
  return d.textContent.trim()
 }
 function batchSelection(deleting){
  const scope=mode.startsWith('b')?mode.slice(1):null
  const dates=[...timeChoices(),['自定义日期','','']]
  const found=dates.findIndex(([,a,b])=>from===a&&until===b)
  let which=found<0?dates.length-1:found,a=from||prior(29),b=until||today
  let cat=scope??categoryFilter,text=query,top=0
  // Export starts with the filtered records. Deletion always requires an explicit selection.
  const scopeIDs=()=>notes.filter(n=>scope===null||n.book===+scope).map(n=>n.id)
  let selectedIDs=new Set(deleting?[]:scopeIDs())
  const checked=id=>selectedIDs.has(id)
  function set(id,on){if(on)selectedIDs.add(id);else selectedIDs.delete(id)}
  function draw(){
   const category=scope===null?'<select aria-label="筛选类别" id="batchCategory">'+categoryOptions(cat)+'</select>':''
   const heading=(deleting?'批量删除':'批量导出')+(scope===null?'':'<small class="clip">'+esc(books[scope])+'</small>')
   showDialog(heading,'<div class="batchForm"><div class="batchInputs"><label class="batchQuery">'+glyph('search',16)+'<input type="search" autocomplete="off" id="batchTerm" value="'+esc(text)+'" placeholder="搜索记录、图片和文件" aria-label="批量搜索"></label><select aria-label="时间范围" id="batchPeriod">'+optionsFor(dates.map(([name],id)=>({id,name})),which)+'</select>'+category+'</div>'+
    '<div class="batchRange" hidden><input type="date" aria-label="起始日期" id="batchFrom" value="'+a+'"><span>至</span><input type="date" aria-label="截止日期" id="batchUntil" value="'+b+'"></div>'+
    '<div class="selectTop"><label><input type="checkbox" id="batchAll">全选<span id="batchCount"></span></label><span class="spacer"></span><button class="link" id="clearBatch">重置筛选</button></div><div id="batchRows"></div><div class="batchFoot"><span id="selectionCount" aria-live="polite"></span><span class="spacer"></span><button class="cancel" id="cancelBatch">取消</button>'+
    (deleting?'<button class="danger" id="batchNext">删除所选</button>':'<button class="primary" id="batchNext">下一步'+glyph('right',15)+'</button>')+'</div></div>')
   let shown=[]
   const list=$('#batchRows'),all=$('#batchAll')
   function selected(){return shown.filter(n=>checked(n.id))}
   function sync(){
    const count=selected().length
    all.checked=count>0&&count===shown.length
    all.indeterminate=count>0&&count<shown.length
    all.disabled=!shown.length;$('#batchNext').disabled=!count
    $('#batchCount').textContent='共 '+shown.length+' 条'
    $('#selectionCount').innerHTML='已选 <b>'+count+'</b> 条'
    list.querySelectorAll('[data-select]').forEach(c=>c.checked=checked(+c.dataset.select))
   }
   function filter(){
    which=+$('#batchPeriod').value;cat=scope??$('#batchCategory').value;text=$('#batchTerm').value
    a=$('#batchFrom').value;b=$('#batchUntil').value
    const custom=which===dates.length-1
    $('.batchRange').hidden=!custom
    const [start,end]=custom?[a,b]:dates[which].slice(1)
    const error=custom&&(!start||!end||start>end)
    const batchSearch=memoSearchQuery(text)
    shown=error?[]:notes.filter(n=>{
     if(cat!==''&&n.book!==+cat||start&&n.date<start||end&&n.date>end)return false
     return !text.trim()||batchSearch.all([...noteFields(n),books[n.book]])
    })
    if(sortReverse)shown.reverse()
    list.innerHTML=shown.map(n=>'<label class="batchItem"><input type="checkbox" data-select="'+n.id+'"><span class="batchText"><b class="clip">'+esc(title(n))+'</b><small>'+bookIcon(n.book,14)+'<span class="clip">'+esc(books[n.book])+'</span>'+(imgs(n).length?'<span class="picCount">'+glyph('image',13)+imgs(n).length+'</span>':'')+'</small></span><time>'+n.date.replaceAll('-','.')+'</time></label>').join('')||'<div class="noResults">'+glyph(error?'calendar-days':'search-x',24)+(error?'请检查起止日期':'没有符合条件的记录')+'</div>'
    list.scrollTop=0;sync()
   }
   all.onchange=()=>{shown.forEach(n=>set(n.id,all.checked));sync()}
   list.onchange=e=>{const c=e.target;if(c.dataset.select){set(+c.dataset.select,c.checked);sync()}}
   $('#batchTerm').oninput=filter
   for(const el of $$('.batchRange input,.batchInputs select'))el.onchange=filter
   $('#clearBatch').onclick=()=>{which=0;cat=scope??'';text='';a=prior(29);b=today;top=0;selectedIDs=new Set(deleting?[]:scopeIDs());draw()}
   $('#cancelBatch').onclick=()=>$('#sheet').close()
   $('#batchNext').onclick=()=>{
    const rows=selected()
    if(!rows.length)return
    top=list.scrollTop
    if(deleting)removeNotes(rows,draw)
    else exportDialog(rows,draw)
   }
   filter();list.scrollTop=top
  }
  draw()
 }
 const memo=(title,body,date,time,tags=[],pin=false)=>({id:++seq,title,body,date,time,tags,pin})
 let notes=[]
 const isAttachment=v=>v?.kind==='file'
 const attachments=n=>n.body.filter(isAttachment)
 const imgs=n=>n.body.filter(v=>typeof v==='object'&&!isAttachment(v))
 const prose=(n,includeTables=true)=>n.body.filter(v=>typeof v==='string').map(v=>readable(v,includeTables)).join(' ').trim()
 const title=n=>n.title||prose(n).split('\n')[0].slice(0,26)||imgs(n)[0]?.caption||imgs(n)[0]?.name||attachments(n)[0]?.name||'新备忘录'
 let current=null, mode='day', picked=null, query='', range=null, edit=null, quickHistory
 let matcher=memoSearchQuery('')
 const matches=text=>matcher.matches(text)
 // Retain the query for Back, but never mix search decorations into the editor.
 const highlight=text=>edit?esc(text):matcher.highlight(text)
 const excerpt=text=>matcher.excerpt(text)
 const cloudHit=p=>query&&memoCloudFields(p).find(([,value])=>matches(value))
 const localText=p=>p.ocr?.map(row=>row.text).join('\n')||''
 const ocrHit=p=>query&&matches(localText(p))
 const mediaFields=p=>isAttachment(p)?[p.name,...fileSearch.fields(p)]:[p.name,localText(p),...memoCloudFields(p).map(([,v])=>v)]
 const mediaHit=p=>!query||matcher.all(mediaFields(p))
 const noteFields=n=>[n.title,prose(n),...n.tags.map(t=>'#'+t),...n.body.filter(v=>v?.file).flatMap(mediaFields)]
 const pill=(daily=false)=>'<div class="formatBar" role="toolbar" aria-label="编辑工具"><button id="format" aria-haspopup="true" aria-expanded="false" title="文字格式">格式</button>'+btn('checklist','list-checks','核对清单')+btn('table','table-2','插入表格')+btn(daily?'attach':'insert','paperclip','添加文件或图片')+btn('undoEdit','rotate-ccw','撤销（'+modifier+'Z）')+'</div>'
 // WebKit can return the shadow host for getRangeAt(0). Never insert at
 // that document-level position. Keep the actual range inside one editable block.
 function editorRange(){
  const selection=getSelection()
  let r=selection.rangeCount?selection.getRangeAt(0):null
  if(r?.startContainer.getRootNode()!==root&&selection.getComposedRanges){
   let value
   try{value=selection.getComposedRanges({shadowRoots:[root]})[0]}catch{}
   if(value?.startContainer.getRootNode()!==root){
    try{value=selection.getComposedRanges(root)[0]}catch{}
   }
   if(!value||value.startContainer.getRootNode()!==root)return null
   r=document.createRange()
   r.setStart(value.startContainer,value.startOffset)
   r.setEnd(value.endContainer,value.endOffset)
  }
  if(!r)return null
  const block=r.commonAncestorContainer
  if(block.getRootNode()!==root)return null
  const host=(block.nodeType===1?block:block.parentElement)?.closest('#thought,.prose')
  return host?r.cloneRange():null
 }
 function restoreCursor(){
  const s=getSelection()
  let target=range?.startContainer,el=(target?.nodeType===1?target:target?.parentElement)?.closest('.prose,#thought')
  if(!el?.isConnected){el=$('#thought')||$('.prose');if(!el)return
   range=document.createRange();range.selectNodeContents(el);range.collapse(false)}
  const saved=range.cloneRange()
  el.focus({preventScroll:true})
  s.setBaseAndExtent(saved.startContainer,saved.startOffset,saved.endContainer,saved.endOffset)
  return el
 }
 function activeBlock(){
  const target=(editorRange()||range)?.startContainer
  return target?.nodeType===1?target:target?.parentElement
 }
 function placeCaret(el){
  const r=document.createRange();r.selectNodeContents(el);r.collapse(true)
  const s=getSelection();s.setBaseAndExtent(r.startContainer,r.startOffset,r.endContainer,r.endOffset);range=r.cloneRange()
 }
 // Replacing a live selection clears pending typing styles in WebKit.
 function formatTarget(){
  const live=editorRange()
  const node=live?.startContainer
  const editor=(node?.nodeType===1?node:node?.parentElement)?.closest('#thought,.prose')
  if(live)range=live
  return editor===root.activeElement&&editor?editor:restoreCursor()
 }
 const inlineCommands=[['bold','bold','加粗'],['italic','italic','斜体'],['underline','underline','下划线'],['strikeThrough','strikethrough','删除线']]
 let typingFormats, lastHighlight=memoHighlightColors[0][0]
 // WebKit can report the surrounding underline or strike after toggling it off
 // at a caret. Keep the pending state only while the caret stays there.
 function atTypingCaret(cursor){
  return typingFormats&&cursor?.collapsed&&cursor.startContainer===typingFormats.node&&cursor.startOffset===typingFormats.offset
 }
 function inlineActive(cmd,cursor){
  return (atTypingCaret(cursor)?typingFormats.overrides[cmd]:undefined)??document.queryCommandState(cmd)
 }
 function highlightActive(){
  return memoHighlightColor(document.queryCommandValue('backColor'))
 }
 function applyHighlight(color,cursor){
  // Transparent typing color in WebKit inherits the surrounding highlight.
  // An almost transparent color splits the highlight and is stripped on save.
  document.execCommand('hiliteColor',false,color?'#'+color:cursor?.collapsed?'rgba(255, 255, 255, 0.004)':'transparent')
 }
 function toggleInline(cmd){
  const cursor=editorRange()
  if(!cursor?.collapsed){document.execCommand(cmd);return}
  const desired=Object.fromEntries(inlineCommands.map(([name])=>[name,inlineActive(name,cursor)]))
  desired[cmd]=!desired[cmd]
  if(desired[cmd]===document.queryCommandState(cmd)){
   // Reset the browser's pending styles to the text at the same caret,
   // then restore any other formats the user set for their next input.
   const highlight=highlightActive()
   const {startContainer,startOffset}=cursor
   getSelection().setBaseAndExtent(startContainer,startOffset,startContainer,startOffset)
   for(const [name] of inlineCommands){
    if(desired[name]!==document.queryCommandState(name))document.execCommand(name)
   }
   if(highlight!==highlightActive())applyHighlight(highlight,cursor)
  }else document.execCommand(cmd)
  const overrides=Object.fromEntries(inlineCommands.filter(([name])=>desired[name]!==document.queryCommandState(name))
   .map(([name])=>[name,desired[name]]))
  typingFormats={node:cursor.startContainer,offset:cursor.startOffset,overrides}
 }
 // WebKit removes the marked text before inserting the confirmed IME result.
 // That deletion can restore the surrounding formats and discard an explicit
 // toggle. Restore the typing styles before WebKit commits the final text.
 let compositionFormat
 root.addEventListener('compositionstart',e=>{
  compositionFormat=undefined
  const cursor=editorRange()
  if(!e.target.matches('#thought,.prose')||!cursor?.collapsed)return
  compositionFormat={
   editor:e.target,
   inline:inlineCommands.map(([name])=>inlineActive(name,cursor)),
   highlight:highlightActive()
  }
 })
 root.addEventListener('compositionend',()=>{compositionFormat=undefined})
 root.addEventListener('beforeinput',e=>{
  if(e.inputType!=='insertFromComposition'||compositionFormat?.editor!==e.target)return
  const {inline,highlight}=compositionFormat
  for(const [i,[command]] of inlineCommands.entries()){
   if(inline[i]!==document.queryCommandState(command))document.execCommand(command)
  }
  if(highlight!==highlightActive())applyHighlight(highlight,editorRange())
 })
 function styleMenu(){
  const anchor=$('#format')
  if(anchor.getAttribute('aria-expanded')==='true'){closePopup();return}
  if(!formatTarget())return
  const styles=[['h2','标题'],['h3','小标题'],['h4','副标题'],['p','正文'],['pre','等宽样式'],['ul','•  项目符号列表'],['dash','–  短划线列表'],['ol','1.  编号列表'],['blockquote','块引用']]
  const cursor=editorRange(),color=highlightActive()
  const format=activeBlock()?.closest('h2,h3,h4,blockquote,pre,ul,ol,p')
  const kind=format?.classList.contains('dash')?'dash':format?.localName||'p'
  const html='<div class="formats"><div class="emphasis">'+inlineCommands.map(([name,k,text])=>'<button title="'+text+'" aria-label="'+text+'" data-cmd="'+name+'" aria-pressed="'+inlineActive(name,cursor)+'">'+glyph(k,18)+'</button>').join('')+
  '<button data-cmd="hiliteColor" title="荧光笔" aria-label="荧光笔" aria-pressed="'+!!color+'" style="--highlight:#'+(color||lastHighlight)+'">'+glyph('highlighter',18)+'</button></div>'+
  '<div class="highlightColors" role="group" aria-label="荧光笔颜色">'+memoHighlightColors.map(([hex,label])=>
   '<button data-highlight="'+hex+'" aria-label="'+label+'" title="'+label+'" aria-pressed="'+(hex===color)+'"><span style="background-color:#'+hex+'"></span></button>').join('')+'</div>'+
  styles.map(([tag,t])=>'<button data-block="'+tag+'" aria-pressed="'+(tag===kind)+'"><span>'+(tag===kind?glyph('check',16):'')+'</span>'+t+'</button>').join('')+'</div>'
  const f=floating(anchor,html)
  anchor.setAttribute('aria-expanded','true')
  f.querySelectorAll('button').forEach(b=>{
   b.onmousedown=e=>e.preventDefault()
   b.onclick=()=>{
    const el=formatTarget()
    if(!el)return
    const {cmd,block,highlight}=b.dataset
    if(cmd||highlight){
     if(cmd==='hiliteColor'||highlight){
      const current=highlightActive()
      if(highlight||current)lastHighlight=highlight||current
      const turnOff=highlight?highlight===current:!!current
      applyHighlight(turnOff?undefined:lastHighlight,editorRange())
     }else toggleInline(cmd)
     range=editorRange()||range
     closePopup()
     return
    }
    if(['ul','ol','dash'].includes(block)){
     const list=activeBlock()?.closest('ul,ol')
     const order=block==='ol'
     if(!list||list.localName!==(order?'ol':'ul')||block===kind)document.execCommand(order?'insertOrderedList':'insertUnorderedList')
     activeBlock()?.closest('ul')?.classList.toggle('dash',block==='dash')
    }else{
     const list=activeBlock()?.closest('ul,ol')
     if(list)document.execCommand(list.localName==='ol'?'insertOrderedList':'insertUnorderedList')
     document.execCommand('formatBlock',false,block)
    }
    closePopup();el.dispatchEvent(new Event('input',{bubbles:true}))
   }
  })
 }
 function tablePicker(event){
  const anchor=$('#table')
  if(anchor.getAttribute('aria-expanded')==='true'){closePopup();return}
  if(!formatTarget())return
  if(activeBlock()?.closest('table')){hint('按 Tab 键移动到下一格，末格可新增一行');return}
  const rows=8,columns=10
  const cells=Array.from({length:rows*columns},(_,i)=>{
   const row=Math.floor(i/columns)+1,col=i%columns+1
   return '<button type="button" data-rows="'+row+'" data-columns="'+col+'" tabindex="'+(i===0?0:-1)+
    '" aria-label="'+row+' 行 '+col+' 列"></button>'
  }).join('')
  const popup=floating(anchor,`<div class="tablePicker"><div id="tableDimensions">插入表格</div>
   <div class="tableGrid" role="group" aria-label="选择表格行列数">${cells}</div>
   <button id="customTable" type="button">${glyph('table-2',17)}自定义行列…</button></div>`)
  anchor.setAttribute('aria-expanded','true')
  const grid=popup.querySelector('.tableGrid'),buttons=[...grid.children]
  function previewSize(button){
   const row=+button.dataset.rows,col=+button.dataset.columns
   $('#tableDimensions').textContent=col+' 列 × '+row+' 行'
   for(const cell of buttons)cell.classList.toggle('inSize',+cell.dataset.rows<=row&&+cell.dataset.columns<=col)
  }
  grid.onpointerover=e=>{if(e.target.matches('[data-rows]'))previewSize(e.target)}
  grid.onfocusin=e=>{
   if(!e.target.matches('[data-rows]'))return
   for(const button of buttons)button.tabIndex=button===e.target?0:-1
   previewSize(e.target)
  }
  grid.onkeydown=e=>{
   const [row,col]=[+e.target.dataset.rows,+e.target.dataset.columns]
   const move={ArrowLeft:[row,col-1],ArrowRight:[row,col+1],ArrowUp:[row-1,col],ArrowDown:[row+1,col]}[e.key]
   if(!move)return
   e.preventDefault()
   const [nextRow,nextCol]=move
   if(nextRow>=1&&nextRow<=rows&&nextCol>=1&&nextCol<=columns)buttons[(nextRow-1)*columns+nextCol-1].focus()
  }
  grid.onmousedown=e=>e.preventDefault()
  grid.onclick=e=>{
   if(e.target.matches('[data-rows]'))insertTable(+e.target.dataset.rows,+e.target.dataset.columns)
  }
  if(event?.detail===0)buttons[0].focus({preventScroll:true})
  $('#customTable').onclick=()=>{
   popup.innerHTML=`<form class="tableSize" id="tableSize" aria-label="插入表格">
    <label>行数<input id="tableRows" type="number" min="1" max="50" value="2" required></label>
    <label>列数<input id="tableColumns" type="number" min="1" max="20" value="2" required></label>
    <button class="primary" type="submit">插入表格</button></form>`
   place(popup,anchor)
   $('#tableRows').focus({preventScroll:true})
   $('#tableSize').onsubmit=e=>{
    e.preventDefault()
    insertTable($('#tableRows').valueAsNumber,$('#tableColumns').valueAsNumber)
   }
  }
 }
 function insertTable(rows,columns){
  const el=restoreCursor()
  closePopup()
  if(!el)return
  const cursor=range.cloneRange()
  const table=document.createElement('table')
  table.innerHTML='<tbody>'+('<tr>'+'<td><br></td>'.repeat(columns)+'</tr>').repeat(rows)+'</tbody>'
  cursor.collapse(false);cursor.insertNode(table)
  if(!table.nextSibling||!table.nextSibling.textContent)table.insertAdjacentHTML('afterend','<div><br></div>')
  placeCaret(table.rows[0].cells[0])
  el.dispatchEvent(new Event('input',{bubbles:true}))
 }
 function insertChecklist(){
  const el=restoreCursor()
  if(!el)return
  const r=range.cloneRange()
  let target
  const item=activeBlock()?.closest('.taskLine')
  if(item){
   const text=item.querySelector('.taskText')
   item.replaceWith(...text.childNodes);el.focus()
  }else{
   const data=r.toString()
   r.deleteContents()
   const line=document.createElement('div')
   line.className='taskLine'
   line.innerHTML='<input type="checkbox" aria-label="勾选清单项" contenteditable="false"><span class="taskText">'+(data?esc(data):'<br>')+'</span>'
   r.insertNode(line);target=line.querySelector('span')
  }
  if(target)placeCaret(target)
  el.dispatchEvent(new Event('input',{bubbles:true}))
 }
 function setupFormat(){
  $$('.formatBar button').forEach(b=>b.onmousedown=e=>e.preventDefault())
  $('#format').onclick=styleMenu
  $('#checklist').onclick=insertChecklist
  $('#table').onclick=tablePicker
  $('#table').setAttribute('aria-haspopup','true')
  $('#table').setAttribute('aria-expanded','false')
  $('#undoEdit').setAttribute('aria-keyshortcuts','Meta+Z Control+Z')
  $('#undoEdit').onclick=()=>undoEdit()
  syncUndo()
 }
 root.addEventListener('change',e=>{
  if(e.target.matches('.taskLine input')){e.target.toggleAttribute('checked',e.target.checked);e.target.closest('.prose,#thought')?.dispatchEvent(new Event('input',{bubbles:true}))}
 })
 root.addEventListener('keydown',e=>{
  if(e.isComposing||e.ctrlKey||e.metaKey||!e.target.closest('.prose,#thought'))return
  const a=activeBlock(),cell=a?.closest('td'),task=a?.closest('.taskLine')
  if(e.key==='Tab'&&cell){
   const table=cell.closest('table'),cells=Array.from(table.querySelectorAll('td')),idx=cells.indexOf(cell)+(e.shiftKey?-1:1)
   if(idx<0)return
   e.preventDefault()
   if(idx===cells.length)table.insertRow().innerHTML='<td><br></td>'.repeat(cell.parentElement.cells.length)
   placeCaret(table.querySelectorAll('td')[idx]);e.target.dispatchEvent(new Event('input',{bubbles:true}))
  }
  if(task&&e.key==='Enter'){
   e.preventDefault()
   const next=task.cloneNode(true)
   if(task.textContent.trim()){
    next.querySelector('input').checked=false;next.querySelector('input').removeAttribute('checked')
    next.querySelector('span').innerHTML='<br>'
    const r=editorRange()||range?.cloneRange()
    if(r&&task.querySelector('span').contains(r.startContainer)){
     r.setEndAfter(task.querySelector('span').lastChild||task.querySelector('span'))
     const right=r.extractContents()
     if(right.textContent)next.querySelector('span').replaceChildren(right)
    }
    task.after(next);placeCaret(next.querySelector('span'))
   }else{const p=document.createElement('div');p.innerHTML='<br>';task.replaceWith(p);placeCaret(p)}
   e.target.dispatchEvent(new Event('input',{bubbles:true}))
  }
 })


 let brief=true
 const overrides=new Set()
 function viewToggle(){
  return '<div class="viewStyle" role="group" aria-label="记录显示方式" data-selected="'+(brief?'brief':'detail')+'"><span class="selection" aria-hidden="true"></span><button data-view="brief" aria-pressed="'+brief+'" title="只看一行摘要">简略</button><button data-view="detail" aria-pressed="'+!brief+'" title="展开正文、图片和附件">详细</button></div>'
 }
 function applyView(row){
  const compact=overrides.has(+row.dataset.id)?!brief:brief
  row.classList.toggle('brief',compact)
  const toggle=row.querySelector('.disclose')
  toggle.setAttribute('aria-expanded',String(!compact))
  toggle.title=compact?'展开这条记录':'收起这条记录'
  toggle.setAttribute('aria-label',toggle.title)
 }
 function changeRows(rows){
  const visible=[]
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
   for(const row of rows){
    const {top,bottom,height}=row.getBoundingClientRect()
    if(height&&top<innerHeight+400&&bottom>0)visible.push({row,height})
   }
  }
  for(const row of rows){
   row.getAnimations({subtree:true}).forEach(a=>{if(a.id==='noteFold')a.cancel()})
   applyView(row)
  }
  const targets=visible.map(({row})=>row.getBoundingClientRect().height)
  visible.forEach(({row,height},i)=>{
   if(Math.abs(height-targets[i])<1)return
   const options={id:'noteFold',duration:270,easing:'cubic-bezier(.22,.72,.25,1)'}
   row.animate({height:[height+'px',targets[i]+'px'],clipPath:['inset(-14px -30px 0)','inset(-14px -30px 0)']},options)
   row.querySelectorAll('.strip,.hashes,.snippet').forEach(el=>{
    el.animate({opacity:[.3,1],transform:['translateY('+(brief?'-3':'4')+'px)','translateY(0)']},options)
   })
  })
 }
 function chooseView(compact){
  brief=compact;overrides.clear();changed(true)
  $('.viewStyle').dataset.selected=brief?'brief':'detail'
  $$('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String((b.dataset.view==='brief')===brief)))
  changeRows($$('.moment'))
 }
 function toggleRow(row,id){
  if(overrides.has(id))overrides.delete(id);else overrides.add(id)
  changeRows([row])
 }
 function bindView(){
  $$('.moment').forEach(applyView)
  $$('[data-view]').forEach(b=>{
   b.onclick=()=>chooseView(b.dataset.view==='brief')
   b.onkeydown=e=>{
    if(!['ArrowRight','ArrowLeft','Home','End'].includes(e.key))return
    e.preventDefault()
    const compact=e.key==='ArrowLeft'||e.key==='Home'
    chooseView(compact)
    $(compact?'[data-view=brief]':'[data-view=detail]').focus({preventScroll:true})
   }
  })
 }

 const drafts=new Map()
 let day=today, originY=0, priorView=null, searchTab='notes', sortReverse=false
 let sectionLabel=()=>mode==='search'?'搜索结果':views[mode]?.[1]||books[+mode.slice(1)]
 function navTo(id,date=today){
  return afterEditor(()=>navigate(id,date))
 }
 function navigate(id,date=today){
  priorView=null;current=null;picked=null;categoryFilter='';mode=id;day=date;resetDates();query='';matcher=memoSearchQuery('');$('#keyword').value='';searchTab='notes'
  surface();if(mobile())hideNav();else if(id==='day')$('#thought').focus({preventScroll:true})
 }
 function search(t){
  if(edit){$('#keyword').value=query;return afterEditor(()=>showSearch(t))}
  return showSearch(t)
 }
 function showSearch(t){
  if(mode!=='search')priorView={mode,day,originY:current?originY:$('main').scrollTop,period,from,until,categoryFilter}
  current=null;picked=null;query=t.trim();$('#keyword').value=t
  if(!query)matcher=memoSearchQuery('')
  if(!query&&priorView){
   const was=priorView;priorView=null
   mode=was.mode;day=was.day;categoryFilter=was.categoryFilter;period=was.period;from=was.from;until=was.until;originY=was.originY;folded.clear();surface(true)
  }else if(query){if(mode!=='search'){searchTab=mode==='pics'?'photos':mode==='documents'?'files':'notes';categoryFilter='';resetDates()}mode='search';folded.clear();surface()}
  else navTo('day')
 }
 const keyword=$('#keyword')
 let composingQuery=false
 // WebKit can deliver the last input while the IME still owns the text.
 // Commit at compositionend and ignore a duplicate input after it.
 keyword.addEventListener('compositionstart',()=>{composingQuery=true;vectors.find('')})
 keyword.addEventListener('compositionend',()=>{
  composingQuery=false
  if(keyword.value.trim()!==query)search(keyword.value)
  else if(query&&searchTab!=='files')refreshResults()
 })
 keyword.oninput=e=>{
  if(!composingQuery&&!e.isComposing&&keyword.value.trim()!==query)search(keyword.value)
 }
 keyword.onkeydown=e=>{
  if(e.key!=='Enter'||e.isComposing||composingQuery||e.keyCode===229)return
  if(keyword.value.trim()!==query)search(keyword.value)
  if(mobile())hideNav()
  keyword.blur()
 }
 $('#clear').onclick=e=>{e.preventDefault();search('')}
 function openRecord(n,p=null){
  originY=$('main').scrollTop
  picked=p
  if(p){current=n;render()}
  else{
   startEditing(n)
   if(query)locateMatch($('#page'))
  }
 }
 function locateMatch(page){
  // Scroll to the first matching line without changing the caret or inserting markup.
  const walker=document.createTreeWalker(page.querySelector('.content'),NodeFilter.SHOW_TEXT)
  while(walker.nextNode()){
   const node=walker.currentNode,hit=matcher.ranges(node.data,1)[0]
   if(!hit)continue
   const location=document.createRange()
   location.setStart(node,hit[0]);location.setEnd(node,hit[1])
   const rect=location.getBoundingClientRect(),area=page.getBoundingClientRect()
   if(rect.bottom>area.bottom)page.scrollTop+=rect.top-area.top-area.height/3
   return
  }
 }
 function startEditing(n,creating=false){
  current=snapshot(n)
  edit={source:n,history:newHistory(current),imports:new Set(),creating}
  render()
  $(creating?'.article h1':'#return').focus({preventScroll:true})
 }
 const returnButton='<button id="return" title="返回列表">'+icon('left',20)+'<span class="clip">返回</span></button><span class="vline"></span>'
 function back(){
  $('main').scrollTop=0
  $('#return').onclick=()=>afterEditor(()=>{
   const wasDraft=current?.draft
   surface(!wasDraft)
   if(wasDraft)focusEnd($('#thought'))
  })
 }
 function surface(keep=false){
  releaseEdit()
  closePopup();current=null;picked=null;range=null;renderRail()
  const main=$('main'),isDay=mode==='day'
  if(isDay)vectors.find('')
  if(mode!=='search')fileSearch.find('')
  main.innerHTML=isDay?dailyMarkup():archiveMarkup()
  if(isDay)mountDay();else mountArchive()
  main.scrollTop=keep?originY:0
 }
 function preview(n,p){
  if(matcher.evidence){
   const words=matcher.evidence(mediaFields(p))
   if(words.length)return '匹配词 · '+words.map(highlight).join('、')
  }
  if(ocrHit(p))return '图中文字 · '+matcher.excerpt(localText(p),5)
  if(matches(p.name))return '文件名 · '+matcher.excerpt(p.name,5)
  const hit=cloudHit(p)
  if(hit)return esc(hit[0])+' · '+matcher.excerpt(hit[1],5)
  return highlight(p.caption||p.name)
 }
 function parseDay(s){const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d)}
 function shift(step){const date=parseDay(day);date.setDate(date.getDate()+step);return iso(date)}
 function weekdays(s){return '星期'+'日一二三四五六'[parseDay(s).getDay()]}
 function calendar(){
  let thisPage=parseDay(day);thisPage.setDate(1)
  const draw=()=>{
   const y=thisPage.getFullYear(),m=thisPage.getMonth()
   const offset=(thisPage.getDay()+6)%7
   const count=new Date(y,m+1,0).getDate()
   const dates=Array.from({length:Math.ceil((count+offset)/7)*7},(_,i)=>iso(new Date(y,m,i+1-offset)))
   let html='<div class="calHead">'+btn('lastMonth','left','上个月')+'<b>'+y+' 年 '+(m+1)+' 月</b>'+btn('nextMonth','right','下个月')+'</div><div class="calBody">'+Array.from('一二三四五六日').map(c=>'<span>'+c+'</span>').join('')
   for(const date of dates){
    const hits=notes.filter(n=>n.date===date).length
    html+='<button data-date="'+date+'" title="'+dateLabel(date)+'，'+hits+' 条记录" aria-pressed="'+(date===day)+'" class="'+(date===today?'now ':'')+(date.slice(0,7)===iso(thisPage).slice(0,7)?'':'off ')+(hits?'hasNotes':'')+'">'+Number(date.slice(8))+'</button>'
   }
   const f=floating($('#dayPick'),html+'</div><div class="calFoot"><span>圆点代表当天有记录</span><button class="link" id="calNow">回到今天</button></div>')
   $('#lastMonth').onclick=()=>{thisPage.setMonth(m-1);draw()}
   $('#nextMonth').onclick=()=>{thisPage.setMonth(m+1);draw()}
   $('#calNow').onclick=()=>navTo('day')
   f.querySelectorAll('[data-date]').forEach(b=>b.onclick=()=>navTo('day',b.dataset.date))
  }
  draw()
 }

 function emptyNote(date,book){
  return {...memo('',[''],date,new Date().toTimeString().slice(0,5)),book}
 }
 // Only quick notes and their expanded editor share the daily draft.
 const emptyDraft=(date,book=firstBook())=>({...emptyNote(date,book),draft:true})
 function draftForDay(){
  if(!drafts.has(day))drafts.set(day,emptyDraft(day))
  return drafts.get(day)
 }
 const canRecord=d=>!!d&&(!!d.title.trim()||d.body.some(v=>typeof v!=='string'||!!readable(v)||v.includes('<table')))
 const inProgress=d=>!!d&&(canRecord(d)||d.tags.length||d.body.some(v=>typeof v==='string'&&v.includes('taskLine')))
 const modifier=window.worknookDesktop?'Ctrl+':'⌘'
 const recordButton=(label='记录')=>'<button id="record" title="'+label+'（'+modifier+'Enter）" aria-label="'+label+'" aria-keyshortcuts="Meta+Enter Control+Enter">'+label+' <span>'+modifier+'</span>'+glyph('corner-down-left',14)+'</button>'
 function dailyMarkup(){
  const isToday=day===today
  const dateIcon=window.worknookDesktop?'':glyph('calendar-days',17)
  return '<div class="dayPage"><div class="cover"></div><div class="dayColumn"><div class="dayHead"><h1>'+(isToday?'今日速记':'每日速记')+'</h1><div class="dayPicker"><button id="dayPick" aria-label="选择日期">'+dateIcon+dateLabel(day)+'<span>'+weekdays(day)+'</span>'+glyph('down',15)+'</button><span class="fine"></span>'+btn('yesterday','left','前一天')+btn('tomorrow','right','后一天')+(isToday?'':'<button id="today">今天</button>')+'</div></div>'+
  '<div id="composer"><div class="quickHead"><input id="quickTitle" type="text" placeholder="标题（选填）" aria-label="速记标题（选填）" autocomplete="off"><button id="expand" title="打开完整编辑页">'+glyph('maximize-2',16)+'展开编写</button></div>'+
  '<div id="quickBody"></div><div id="draftTags"></div><div class="composerFoot">'+pill(true)+'<button id="addTag" title="插入标签" aria-label="插入标签">'+glyph('hash',20)+'</button><span class="fine"></span><button id="pickBook" title="选择类别"></button><span class="spacer"></span><small id="draftMark"></small>'+recordButton()+'</div></div>'+
  '<section id="feed"></section></div></div>'
 }
 function syncComposer(){
  const d=current||draftForDay()
  $('#record').disabled=!!importing||!!(edit?.creating&&editorSave)||!canRecord(d)
  if(!$('#composer'))return
  $('#draftMark').textContent=$('#record').disabled?'':'草稿'
  $('#pickBook').innerHTML=bookIcon(d.book,18)+'<span class="clip">'+esc(books[d.book])+'</span>'+glyph('down',14)
 }
 function removeAttachment(n,i){
  const a=n.body[i-1],b=n.body[i+1]
  n.body.splice(i-1,3,a+(a&&b?'<br>':'')+b)
 }
 function attachmentButton(file,index,icon,extra=''){
  return '<button class="openAttachment" data-open-file="'+index+'" data-attachment-id="'+esc(file.file)+'"'+
   (window.worknookDesktop?' draggable="true"':'')+' title="双击打开，拖出复制 · '+esc(file.name)+
   '" aria-label="打开附件 '+esc(file.name)+'">'+icon+'<span class="clip">'+highlight(file.name)+'</span>'+extra+'</button>'
 }
 function attachmentCard(file,index){
  return '<div class="memoAttachment">'+attachmentButton(file,index,glyph('file-text',19))+
   '<button data-save-file="'+index+'" title="另存附件" aria-label="另存附件">'+glyph('download',17)+'</button>'+
   '<button data-remove-file="'+index+'" title="移除附件" aria-label="移除附件">'+glyph('close',17)+'</button></div>'
 }
 function bodyMarkup(body,renderBlock){
  const html=[]
  for(let i=0;i<body.length;i++){
   if(!isAttachment(body[i])){html.push(renderBlock(body[i],i));continue}
   const cards=[attachmentCard(body[i],i)]
   // Empty editable blocks between attachments remain in the saved body.
   // Only the blocks with content need a visible place between the cards.
   while((body[i+1]===''||body[i+1]==='<br>')&&isAttachment(body[i+2])){
    i+=2
    cards.push(attachmentCard(body[i],i))
   }
   html.push('<div class="memoAttachments">'+cards.join('')+'</div>')
  }
  return html.join('')
 }
 let savingAttachment=null, openingAttachment=null
 function bindAttachmentButton(button){
  const id=button.dataset.attachmentId
  const open=()=>{
   if(openingAttachment)return
   button.setAttribute('aria-busy','true')
   openingAttachment=native('memoOpenAttachment',id)
    .catch(error=>hint(error.message||'无法打开附件。'))
    .finally(()=>{button.removeAttribute('aria-busy');openingAttachment=null})
  }
  button.ondblclick=button.closest('.fileResult')?null:open
  button.onclick=e=>{e.stopPropagation();if(e.detail===0||e.detail===1&&button.closest('.fileResult'))open()}
  if(window.worknookDesktop)button.ondragstart=e=>{
   e.preventDefault()
   if(e.isTrusted)native('memoDragAttachment',id)
    .catch(error=>hint(error.message||'无法拖出附件。'))
  }
 }
 function bindAttachments(note,afterRemove){
  $$('.memoAttachment [data-open-file]').forEach(bindAttachmentButton)
  $$('[data-save-file]').forEach(button=>button.onclick=()=>{
   if(savingAttachment)return
   const file=note.body[button.dataset.saveFile]
   button.disabled=true
   savingAttachment=(async()=>{
    // A copy of a pending attachment does not commit its new log.
    if(edit&&!edit.creating&&!await resolveEditor())return
    if(await flush()&&await native('memoSaveAttachment',file.file))hint('已保存附件副本')
   })().catch(error=>hint(error.message||'无法保存附件。')).finally(()=>{
    button.disabled=false;savingAttachment=null
   })
  })
  $$('[data-remove-file]').forEach(button=>button.onclick=()=>{
   removeAttachment(note,+button.dataset.removeFile)
   if(edit)update()
   else{quickHistory=newHistory(note);changed()}
   afterRemove();syncUndo()
  })
 }
 function mountBlocks(){
  const d=draftForDay()
  const body=$('#quickBody')
  body.innerHTML=bodyMarkup(d.body,(v,i)=>{
   if(typeof v==='string'){
    if(i&&!v&&i!==d.body.length-1)return ''
    return '<div '+(i?'class="prose"':'id="thought"')+' data-i="'+i+'" contenteditable="true" role="textbox" aria-multiline="true" aria-label="速记内容" data-hint="'+(i||d.body.length>1?'':'此刻，想记下什么？')+'">'+v+'</div>'
   }
   return '<span class="draftImage"><button data-see="'+i+'" title="查看图片"><img alt="'+esc(v.caption||v.name)+'" src="'+v.url+'"></button><button data-drop="'+i+'" aria-label="移除图片">'+glyph('close',14)+'</button></span>'
  })
  syncHint($('#thought'))
  body.querySelectorAll('[data-i]').forEach(el=>el.oninput=e=>{
   if(!+el.dataset.i)syncHint(el)
   d.body[+el.dataset.i]=safeMarkup(el.innerHTML);updateQuick(e)
  })
  $$('[data-see]').forEach(b=>b.onclick=()=>zoom(d.body[b.dataset.see]))
  $$('[data-drop]').forEach(b=>b.onclick=()=>{removeAttachment(d,+b.dataset.drop);quickHistory=newHistory(d);mountBlocks();changed()})
  bindAttachments(d,mountBlocks)
  $('#draftTags').innerHTML=d.tags.map((tag,i)=>'<button data-remove="'+i+'" title="移除标签">#'+esc(tag)+glyph('close',12)+'</button>').join('')
  $$('[data-remove]').forEach(b=>b.onclick=()=>{d.tags.splice(+b.dataset.remove,1);mountBlocks();updateQuick()})
  syncComposer();syncUndo()
 }
 function focusEnd(el){
  el.focus({preventScroll:true})
  const r=document.createRange()
  r.selectNodeContents(el);r.collapse(false)
  const s=getSelection();s.setBaseAndExtent(r.startContainer,r.startOffset,r.endContainer,r.endOffset);range=r.cloneRange()
 }
 function openFull(){
  const d=draftForDay()
  openRecord(d)
  if(!d.title.trim()&&!prose(d))$('.article h1').focus()
  else focusEnd($$('.content .prose').at(-1))
 }

 function addTag(t){
  closePopup();range=null;const el=restoreCursor()
  document.execCommand('insertText',false,(el.innerText&&!/\s$/.test(el.innerText)?' ':'')+'#'+t+(t?' ':''))
  el.oninput()
 }
 function tagsPopup(){
  const tags=[...new Set(notes.flatMap(n=>n.tags))].slice(0,8)
  const f=floating($('#addTag'),tags.map((t,i)=>'<button data-insert-tag="'+i+'">'+glyph('hash',16)+esc(t)+'</button>').join('')+'<button id="customTag">'+glyph('plus',16)+'新标签</button>')
  f.querySelectorAll('[data-insert-tag]').forEach(b=>b.onclick=()=>addTag(tags[b.dataset.insertTag]))
  $('#customTag').onclick=()=>addTag('')
 }
 function prepareRecord(d){
  d.title=d.title.trim()
  // Extract typed hashtags once, keeping the formatting in every paragraph.
  const tags=new Set(d.tags)
  const body=d.body.map(v=>{
   if(typeof v!=='string')return v
   const tmp=document.createElement('div')
   tmp.innerHTML=v
   const walker=document.createTreeWalker(tmp,NodeFilter.SHOW_TEXT)
   while(walker.nextNode())walker.currentNode.data=walker.currentNode.data.replace(/(^|\s)#([^\s#，。！？,;；]+)/gu,(_,space,word)=>{tags.add(word);return space})
   return tmp.innerHTML
  })
  if(canRecord({...d,body})){d.body=body;d.tags=[...tags]}
  if(!d.fixedTime)d.time=new Date().toTimeString().slice(0,5)
  delete d.fixedTime;delete d.draft
 }
 async function submitRecord(){
  const creating=edit?.creating
  if(edit&&!await resolveEditor('submit'))return
  const d=creating?current:draftForDay()
  if(!canRecord(d)||importing)return
  if(!creating){
   prepareRecord(d)
   notes.unshift(d);sort();drafts.set(day,emptyDraft(day,d.book))
   changed()
  }
  surface()
  const row=$('[data-id="'+d.id+'"]')
  row?.classList.add('arrive')
  $('#thought')?.focus({preventScroll:true})
  hint(creating?'已创建日志':d.date===today?'已记录到'+books[d.book]:'已记到 '+dateLabel(d.date))
 }
 function mountDay(){
  const d=draftForDay(),title=$('#quickTitle')
  quickHistory=newHistory(d)
  title.value=d.title
  title.oninput=e=>{d.title=title.value;updateQuick(e)}
  title.onkeydown=e=>{
   if(e.key==='Enter'&&!e.isComposing&&!e.metaKey&&!e.ctrlKey){
    e.preventDefault();$('#thought').focus()
   }
  }
  $('#expand').onclick=openFull
  setupFormat()
  $('#dayPick').onclick=calendar
  $('#yesterday').onclick=()=>navTo('day',shift(-1))
  $('#tomorrow').onclick=()=>navTo('day',shift(1))
  if($('#today'))$('#today').onclick=()=>navTo('day')
  $('#attach').onclick=()=>$('#files').click()
  $('#addTag').onclick=tagsPopup
  $('#pickBook').onclick=()=>bookPicker($('#pickBook'),d.book,i=>{d.book=i;updateQuick();$('#thought').focus()})
  $('#record').onclick=submitRecord
  mountBlocks();refreshFeed()
 }
 function updateQuick(event){
  if(remember(quickHistory,draftForDay(),event))changed(true)
  syncComposer();syncUndo()
 }

 function refreshFeed(){
  let records=notes.filter(n=>n.date===day),isRecent=day===today&&!records.length
  if(isRecent)records=notes.filter(n=>n.date<today).slice(0,5)
  const heading=isRecent?'最近记录':day===today?'今天的记录':(+day.slice(5,7))+'月'+(+day.slice(8))+'日的记录'
  $('#feed').innerHTML='<div class="feedTitle"><h2>'+heading+'</h2><span class="spacer"></span>'+(records.length?viewToggle():'')+'<button id="showAll">全部记录 '+glyph('right',16)+'</button></div>'+
  (records.length?records.map(n=>moment(n,isRecent)).join(''):'<div class="emptyDay">'+glyph('calendar-days',28)+'<span>这一天还没有记录</span><button class="link" id="begin">写下第一条</button></div>')
  $('#showAll').onclick=()=>navTo('all')
  if($('#begin'))$('#begin').onclick=()=>elFocus()
  bindRows()
 }
 function elFocus(){ $('#thought')?.focus() }

 function fileBadge(item){
  const ext=item.name.match(/^.+\.([a-z0-9]{1,4})$/i)?.[1].toUpperCase()
  return ext?'<span class="fileBadge" data-ext="'+ext+'" aria-hidden="true">'+ext+'</span>':glyph('file-text',32)
 }
 function previewStrip(n,match){
  const items=n.body.filter(v=>typeof v==='object')
  if(!items.length)return ''
  if(match)items.sort((a,b)=>Number(b===match)-Number(a===match))
  const tiles=items.slice(0,4).map((item,i)=>{
   const more=i===3&&items.length>4?'<span class="more">+'+(items.length-4)+'</span>':''
   if(isAttachment(item)){
    return attachmentButton(item,n.body.indexOf(item),fileBadge(item),more)
   }
   const label=esc(item.caption||item.name)
   return '<button data-img="'+item.id+'" title="'+label+'" aria-label="打开图片 '+esc(item.name)+'"><img src="'+item.url+'" alt="'+label+'">'+more+'</button>'
  })
  return '<div class="strip" data-total="'+items.length+'">'+tiles.join('')+'</div>'
 }
 function markNoteLead(block){
  let line=block
  while(line.firstChild?.matches?.('p,div:not(.taskLine),h2,h3,h4'))line=line.firstChild
  const leadRange=document.createRange()
  leadRange.selectNodeContents(line)
  const walker=document.createTreeWalker(line,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT)
  while(walker.nextNode()){
   const node=walker.currentNode
   if(node.nodeType===Node.ELEMENT_NODE){
    if(node.matches('br,p,div,h2,h3,h4,blockquote,pre,ul,ol,table,input')){
     leadRange.setEndBefore(node);break
    }
   }else{
    const newline=node.data.search(/[\r\n]/)
    if(newline!==-1){leadRange.setEnd(node,newline);break}
   }
  }
  if(!leadRange.toString().trim())return
  // Wrap only the opening line in the preview, preserving its inline formatting.
  const lead=document.createElement('span')
  lead.className='noteLead'
  lead.append(leadRange.extractContents())
  leadRange.insertNode(lead)
 }
 function moment(n,withDate=true){
  const when=(withDate?(n.date===today?'今天':n.date===prior(1)?'昨天':dateLabel(n.date))+' ':'')+n.time
  const bodyMatch=query&&attachments(n).find(p=>fileSearch.fields(p).length)
  const fileMatch=bodyMatch||query&&attachments(n).find(mediaHit)
  const text=fileMatch?'附件 · '+fileMatch.name:prose(n,false)
  const structure=n.body.some(v=>typeof v==='string'&&v.includes('<table>'))?'表格':
   n.body.some(v=>typeof v==='string'&&v.includes('taskLine'))?'核对清单':''
  const hit=query&&imgs(n).find(mediaHit)
  const summary=query?excerpt(text):esc(text)
  const hasTitle=n.title||(!text&&!structure)
  const detail=n.body.filter(v=>typeof v==='string'&&v).map((v,i)=>{
   const block=document.createElement('div')
   block.className='noteBlock'
   block.innerHTML=v
   block.querySelectorAll('input').forEach(el=>el.disabled=true)
   if(!i&&!hasTitle&&!fileMatch)markNoteLead(block)
   markText(block)
   return block.outerHTML
  }).join('')
  const folder=books[n.book]
  return '<article class="moment" style="--entry-color:'+bookColor(n.book)+'" data-id="'+n.id+'"><div class="momentBar"><button class="disclose" data-act="toggle">'+glyph('chevron-down',15)+'</button><button data-act="day" class="lineTime" title="'+esc(showStamp(n))+'">'+when+'</button><span class="fine"></span><button class="lineBook" data-act="book">'+bookIcon(n.book,15)+'<span class="clip">'+esc(folder)+'</span></button><span class="spacer"></span>'+
  '<button data-act="pin" class="'+(n.pin?'pinned':'')+'" aria-label="'+(n.pin?'取消置顶':'置顶')+'" title="'+(n.pin?'取消置顶':'置顶')+'">'+glyph('pin',17)+'</button><button data-act="export" title="导出" aria-label="导出">'+glyph('download',17)+'</button><button data-act="trash" title="删除" aria-label="删除">'+glyph('trash',17)+'</button></div>'+
  '<div class="noteText" data-act="edit"><button class="noteOpen" title="查看和编辑" aria-label="查看和编辑 '+esc(title(n))+'"></button>'+(hasTitle?'<b class="noteTitle noteLead">'+highlight(title(n))+'</b>':'')+(text||(!n.title&&structure)?'<span class="snippet'+(hasTitle?'':' noteLead')+(detail&&!fileMatch?' summaryOnly':'')+'">'+(text?summary:structure)+'</span>':'')+(detail?'<div class="notePreview">'+detail+'</div>':'')+'</div>'+
  previewStrip(n,fileMatch||hit)+(bodyMatch?fileSearch.preview(bodyMatch):'')+
  (hit?'<button data-img="'+hit.id+'" class="matchInfo">'+glyph('scan-text',16)+'<span>'+preview(n,hit)+'</span></button>':'')+
  (n.tags.length?'<div class="hashes">'+n.tags.map((tag,i)=>'<button data-find="'+i+'">'+highlight('#'+tag)+'</button>').join('')+'</div>':'')+
  '</article>'
 }
 function bindRows(){
  fileSearch.observe($$('.documentHit'))
  bindView()
  $$('.strip [data-open-file],.fileResult [data-open-file]').forEach(bindAttachmentButton)
  $$('[data-id]').forEach(row=>row.onclick=e=>{
   const n=notes.find(x=>x.id===+row.dataset.id)
   const target=e.target.closest('button,.noteText')
   if(!n||!target)return
   if(target.dataset.img){openRecord(n,imgs(n).find(p=>p.id===+target.dataset.img));return}
   if(target.dataset.find){search('#'+n.tags[target.dataset.find]);return}
   switch(target.dataset.act){
    case 'toggle':
     toggleRow(row,n.id);break
    case 'day':navTo('day',n.date);break
    case 'book':navTo('b'+n.book);break
    case 'pin':n.pin=!n.pin;changed();surfaceAtPosition();hint(n.pin?'已置顶':'已取消置顶');break
    case 'export':exportDialog([n]);break
    case 'trash':originY=$('main').scrollTop;removeNotes([n]);break
    default:openRecord(n)
   }
  })
 }
 function surfaceAtPosition(){originY=$('main').scrollTop;surface(true)}
 function byCategory(n){
  const book=selectedBook()
  return book===null||n.book===book
 }
 function fileResult({n,file}){
  const status=fileSearch.status(file)
  const open=' data-open-file="'+n.body.indexOf(file)+'" data-attachment-id="'+esc(file.file)+'"'
  return '<article class="fileResult" data-id="'+n.id+'">'+
   '<button class="fileName"'+open+(window.worknookDesktop?' draggable="true"':'')+' title="打开 '+esc(file.name)+'">'+fileBadge(file)+
   '<span class="fileInfo"><b class="clip">'+highlight(file.name)+'</b></span></button>'+
   '<button class="fileOrigin" data-act="edit" title="查看原文">'+bookIcon(n.book,14)+'<span class="clip">'+esc(books[n.book])+' · '+esc(n.title||prose(n).slice(0,40)||showStamp(n))+'</span>'+glyph('right',14)+'</button>'+
   '<button class="outline openAttachment"'+open+' aria-label="打开附件 '+esc(file.name)+'">打开</button>'+
   (status?'<div class="fileProgress">'+esc(status)+'</div>':'')+fileSearch.preview(file)+'</article>'
 }
 function photoGrid(rows,semantic=false){
  return '<div class="photos">'+rows.map(({n,p})=>{
   const visual=p.recognition?.glm
   const detail=semantic?esc(visual.description||visual.tags?.join('、')||visual.names?.join('、')||p.name):
    query?preview(n,p):esc(p.caption||p.name)
   return '<div data-id="'+n.id+'"><button class="picture" data-img="'+p.id+'"><img loading="lazy" src="'+p.url+'" alt="'+esc(p.name)+'"><b class="clip">'+highlight(query?p.name:title(n))+'</b><span class="clip">'+detail+'</span></button></div>'
  }).join('')+'</div>'
 }
 function archiveMarkup(){
  const newLabel=selectedBook()!==null?'新建日志':inProgress(drafts.get(today))?'继续编写':'<span>新建<span class="extraLabel">备忘录</span></span>'
  const scope=notes.filter(n=>inRange(n)&&byCategory(n)&&(mode!=='pinned'||n.pin))
  // Always retry the literal query when filters change or indexing finishes.
  fileSearch.find(query)
  matcher=memoSearchQuery(query)
  let base=query?scope.filter(n=>matcher.all(noteFields(n))):scope
  const related=query&&!base.length&&scope.length&&matcher.related(scope,noteFields)
  if(related){base=related.results;matcher=related.matcher}
  const qty=base.length
  const onlyPics=mode==='pics'||mode==='search'&&searchTab==='photos'
  const onlyFiles=mode==='documents'||mode==='search'&&searchTab==='files'
  const pics=onlyPics||query?base.flatMap(n=>imgs(n).filter(mediaHit).map(p=>({n,p}))):[]
  const files=onlyFiles||query?base.flatMap(n=>attachments(n).filter(mediaHit).map(file=>({n,file}))):[]
  const items=onlyPics?pics:onlyFiles?files:base.map(n=>({n}))
  // Apply dates, categories and literal exclusions before vec0 chooses its top 24.
  let photoQuery='',eligible=null
  if(mode==='search'&&!onlyFiles&&query&&section==='note'&&!composingQuery&&vectors.available()){
   const seen=new Set(pics.map(row=>row.p.file))
   const ids=scope.flatMap(imgs).filter(p=>p.recognition?.glm&&!seen.has(p.file)).map(p=>p.file)
   if(ids.length){
    photoQuery=query
    if(seen.size||scope.length!==notes.length)eligible=ids
   }
  }
  const vectorResult=vectors.find(photoQuery,eligible)
  const semantic=memoSemanticPhotos(vectorResult,scope,pics,imgs)
  if(sortReverse)items.reverse()
  const groups=new Map()
  for(const x of items){
   const k=dateLabel(x.n.date.slice(0,grouping==='年'?4:grouping==='月'?7:10))
   if(!groups.has(k))groups.set(k,[])
   groups.get(k).push(x)
  }
  let html=''
  for(const [label,rows] of groups){
   const hidden=folded.has(label)
   html+='<button data-fold="'+label+'" class="fold" aria-expanded="'+!hidden+'">'+glyph(hidden?'right':'down',16)+label+'<small>'+rows.length+'</small></button>'
   if(hidden)continue
   if(onlyPics)html+=photoGrid(rows)
   else if(onlyFiles)html+='<div class="fileResults">'+rows.map(fileResult).join('')+'</div>'
   else html+=rows.map(({n})=>moment(n,true)).join('')
  }
  if(!html&&!vectorResult.loading&&fileSearch.loading()&&!onlyPics)html='<div class="semanticStatus" role="status">正在搜索文件正文…</div>'
  if(semantic.length)html+='<section class="semanticMatches" aria-labelledby="semanticHeading"><h2 id="semanticHeading" class="semanticTitle">其他相关内容</h2>'+photoGrid(semantic,true)+'</section>'
  if(vectorResult.loading&&!html)html='<div class="semanticStatus" role="status">正在搜索相关图片…</div>'
  if(vectorResult.unavailable)html+='<div class="semanticStatus" role="status">暂时无法搜索相关图片</div>'
  return '<div class="archive"><div class="archiveHead"><div class="archiveTitle"><h1 class="clip">'+esc(sectionLabel())+'</h1><span class="spacer"></span>'+(onlyPics||onlyFiles||!items.length?'':viewToggle())+(mode==='all'||mode.startsWith('b')?'<div class="batchActions"><button id="batchExport">'+glyph('download',15)+'批量导出</button><button id="batchDelete">'+glyph('trash',15)+'批量删除</button></div>':'')+'<button class="primary" id="new">'+glyph('square-pen')+newLabel+'</button></div>'+
  (mode==='search'?'<div class="results"><button id="asNotes" aria-pressed="'+(searchTab==='notes')+'">记录 '+qty+'</button><button id="asPhotos" aria-busy="'+!!vectorResult.loading+'" aria-pressed="'+onlyPics+'">图片 '+(pics.length+semantic.length)+'</button><button id="asFiles" aria-pressed="'+onlyFiles+'">文件 '+files.length+'</button><span class="clip">“'+esc(query)+'”</span><span class="spacer"></span><button class="leave">结束搜索</button></div>':'')+
  '<div class="filters"><button id="when" class="'+(from?'filtered':'')+'" aria-expanded="false">'+glyph('calendar-days',17)+'<span class="clip">'+esc(period)+'</span>'+icon('down',14)+'</button>'+(!mode.startsWith('b')&&mode!=='pinned'?categoryButton():'')+'<span class="spacer"></span><div id="unit">'+['年','月','日'].map(v=>'<button data-unit="'+v+'" aria-label="按'+v+'分组" aria-pressed="'+(v===grouping)+'">'+v+'</button>').join('')+'</div><button id="sort" title="'+(sortReverse?'最早在前':'最新在前')+'">'+glyph(sortReverse?'arrow-up-wide-narrow':'arrow-down-wide-narrow',18)+'</button></div></div>'+
  (related&&items.length?'<div class="nearResults" role="status"><b>可能相关</b>没有完整匹配，已标出相关词</div>':'')+
  (html||'<div class="emptyDay">'+glyph('search-x',30)+'<b>'+(query?'没有找到匹配的内容':'这里还没有记录')+'</b>'+(from||categoryFilter!==''?'<button id="clearPeriod" class="link">清除筛选</button>':query?'<button class="link leave">结束搜索</button>':'')+'</div>')+'</div>'
 }
 function mountArchive(){
  if($('#byCategory'))$('#byCategory').onclick=chooseFilter
  if($('#batchExport')){
   $('#batchExport').onclick=()=>batchSelection(false)
   $('#batchDelete').onclick=()=>batchSelection(true)
  }
  $('#when').onclick=()=>{if(!$('#popup').hidden)return closePopup();closePopup();year=+(from||today).slice(0,4);openDates()}
  $('#sort').onclick=()=>{sortReverse=!sortReverse;changed();surface()}
  $$('[data-unit]').forEach(b=>b.onclick=()=>{grouping=b.dataset.unit;changed();folded.clear();surface()})
  $$('[data-fold]').forEach(b=>b.onclick=()=>{const v=b.dataset.fold;folded.has(v)?folded.delete(v):folded.add(v);surfaceAtPosition()})
  if($('#clearPeriod'))$('#clearPeriod').onclick=()=>{categoryFilter='';filterDates('全部时间')}
  $('#new').onclick=create
  if(mode==='search'){
   for(const [id,tab] of [['#asNotes','notes'],['#asPhotos','photos'],['#asFiles','files']]){
    $(id).onclick=()=>{searchTab=tab;folded.clear();surface()}
   }
   $$('.leave').forEach(b=>b.onclick=()=>search(''))
  }
  bindRows()
 }

 function box(p){
  if(edit||!query)return ''
  const hits=matcher.ranges(localText(p),500)
  let offset=0
  return p.ocr.filter(row=>{
   const start=offset
   offset+=row.text.length+1
   return hits.some(([a,b])=>a<offset-1&&b>start)
  }).map(({rect:[x,y,w,h]})=>'<span class="focusbox" style="left:'+x+'%;top:'+y+'%;width:'+w+'%;height:'+h+'%"></span>').join('')
 }
 function full(p){return '<div class="full"><img src="'+p.url+'" alt="'+esc(p.caption||p.name)+'">'+box(p)+'</div>'}
 function zoom(p){
  const d=$('#lightbox')
  d.innerHTML='<div class="zoomtop">'+glyph('image')+'<span class="clip">'+esc(p.name)+'</span><span class="spacer"></span>'+'<button id="readZoom">'+glyph('scan-text',17)+'识别结果</button>'+btn('x','close','关闭预览')+'</div>'+full(p)
  $('#readZoom').onclick=()=>{d.close();recognitionResult(p)}
  $('#x').onclick=()=>d.close();d.onclick=e=>{if(e.target===d||e.target.tagName==='IMG')d.close()};d.showModal()
 }
 // AppKit routes Command-C through the standard Edit menu.
 function copyPhoto(e){
  if($('#sheet').open||!getSelection().isCollapsed||root.activeElement?.closest?.('input,textarea,[contenteditable]'))return
  const image=$('#lightbox[open] .full img')||$('#zoom .full img')
  if(!image)return
  e.preventDefault()
  native('memoCopy',image.src.split('/').pop()).then(()=>hint('图片已复制')).catch(e=>hint(e.message))
 }
 document.addEventListener('copy',e=>{if(section==='note'&&!$('#dialog'))copyPhoto(e)})
 document.addEventListener('keydown',e=>{
  if(section!=='note'||document.querySelector('#dialog')||e.isComposing||e.altKey||!(e.metaKey||e.ctrlKey))return
  const key=e.key.toLowerCase()
  if(key==='c'&&!e.shiftKey)copyPhoto(e)
  if($('#sheet').open||$('#lightbox').open)return
  if(key==='s'&&!e.shiftKey&&(edit||$('#composer'))){
   e.preventDefault()
   if(!e.repeat&&!edit?.creating){
    if(edit)saveEditor()
    else if(!importing&&inProgress(draftForDay()))flush()
   }
  }
  if(key==='z'&&canUndoEditor()){
   e.preventDefault()
   undoEdit(e.shiftKey)
  }
  if(key==='f'){
   e.preventDefault();showNav();$('#keyword').focus();$('#keyword').select()
  }
 })
 function canUndoEditor(){
  const active=root.activeElement
  return (edit||$('#composer'))&&(!active||active.closest('main'))&&
   !active?.matches('input:not(#quickTitle,[type=checkbox]),textarea')
 }
 function photoPage(p){
  $('main').innerHTML='<div class="tools">'+returnButton+glyph('image',20)+'<span class="clip">'+highlight(p.name)+'</span><span class="spacer"></span>'+'<button id="readImage" class="action">'+glyph('scan-text',17)+'识别结果</button>'+btn('maximize','maximize-2','放大图片')+'</div><div class="photoPage"><button id="zoom" aria-label="预览原图">'+full(p)+'</button><div>'+highlight(p.caption||p.name)+'</div>'+(ocrHit(p)||cloudHit(p)?'<div class="prompt">'+glyph('scan-text')+'<span>'+preview(current,p)+'</span></div>':'')+'</div><div class="source"><div style="min-width:0"><small class="dim">来自备忘录</small><b class="clip">'+highlight(title(current))+'</b></div><span class="spacer"></span><button class="outline" id="origin">查看原文 '+icon('arrow',16)+'</button></div>'
  $('#readImage').onclick=()=>recognitionResult(p)
  $('#zoom').onclick=$('#maximize').onclick=()=>zoom(p)
  $('#origin').onclick=()=>{picked=null;startEditing(current);const fig=$('[data-pid="'+p.id+'"]');fig?.scrollIntoView({block:'center'})};back()
 }
 function figure(p,idx){
  return '<figure data-pid="'+p.id+'" data-index="'+idx+'"><button class="frame '+(p.natural?'natural':'')+'" aria-label="放大图片"><img alt="'+esc(p.name)+'" src="'+p.url+'">'+box(p)+'<span class="expand">'+glyph('maximize-2',16)+'</span></button>'+btn('del'+idx,'trash','移除这张图片','remove')+'</figure>'
 }
 function markText(el){
  if(!query)return
  const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),nodes=[]
  while(walk.nextNode())if(matches(walk.currentNode.data))nodes.push(walk.currentNode)
  for(const node of nodes){const tmp=document.createElement('template');tmp.innerHTML=highlight(node.data);node.replaceWith(tmp.content)}
 }
 function render(){
  range=null
  closePopup()
  const n=current
  if(!n){$('main').innerHTML='<div class="empty">'+glyph(mode==='all'?'note':'image',44)+'<b>'+(query||from?'没有匹配的内容':mode==='pics'?'还没有图片':'还没有备忘录')+'</b><button class="primary" id="start">新建备忘录</button></div>';$('#start').onclick=create;return}
  if(picked){photoPage(picked);return}
  const stamp=showStamp(n)
  const composing=n.draft||edit.creating
  const draftBack='<button id="return" title="收起并返回速记（Esc）" aria-label="返回速记">'+icon('left',20)+'<span>返回速记</span></button>'
  $('main').innerHTML='<div class="tools richTools'+(composing?' drafting':'')+'">'+(n.draft?draftBack:returnButton)+'<div class="spacer"></div>'+pill()+'<div class="spacer"></div>'+(composing?recordButton(edit.creating?'创建':'记录'):btn('pin','pin',n.pin?'取消置顶':'置顶',n.pin?'active':'')+'<button id="exportOne" aria-label="导出" class="action">'+glyph('download')+'导出</button><button id="trash" class="action removeNote">'+icon('trash')+'删除</button>')+'</div>'+
  '<div id="page"><div class="article"><h1 role="textbox" contenteditable="plaintext-only" data-hint="标题（选填）" aria-label="标题">'+highlight(n.title)+'</h1><div class="meta"><button id="editDate" title="调整记录日期和时间">'+glyph('calendar-clock',16)+'<span id="stamp">'+stamp+'</span>'+icon('down',14)+'</button><span class="vline"></span><span class="tagline">'+n.tags.map((tag,i)=>'<button class="tag" data-tag="'+i+'">'+highlight('#'+tag)+'</button>').join('')+'<button id="changeTag" title="编辑标签">'+glyph('tag',15)+(n.tags.length?'':'添加标签')+'</button></span></div><div class="content">'+
  bodyMarkup(n.body,(v,i)=>typeof v==='string'?'<div role="textbox" aria-label="正文" class="prose" contenteditable="true" data-i="'+i+'" data-hint="'+(n.body.length===1?'随手记点什么，或粘贴、拖入文件…':'')+'">'+v+'</div>':figure(v,i))+'</div></div></div>'+
  '<div class="foot">'+glyph('check-check',17)+'<span id="saved" role="status"></span><span class="spacer"></span><span id="count"></span><span class="vline"></span>'+glyph('image',16)+imgs(n).length+' 张图片</div>'
  back();count();withBook(n)
  $('#editDate').onclick=()=>editDate(n)
  $('#insert').onclick=()=>$('#files').click()
  if(composing){
   $('#record').onclick=submitRecord
  }else{
   $('#exportOne').onclick=()=>exportDialog([n])
   $('#pin').onclick=()=>{n.pin=!n.pin;update();render()}
   $('#trash').onclick=()=>afterEditor(()=>removeNotes([edit.source]))
  }
  $$('[data-tag]').forEach(b=>b.onclick=()=>composing?editTags(n):search('#'+n.tags[b.dataset.tag]))
  $('#changeTag').onclick=()=>editTags(n)
  $$('figure').forEach(el=>{
   const idx=+el.dataset.index
   el.querySelector('.frame').onclick=()=>zoom(n.body[idx])
   el.querySelector('.remove').onclick=()=>{removeAttachment(n,idx);update();render()}
  })
  bindAttachments(n,render)
  syncHint($('.article h1'))
  // Some IMEs finish composition without a final non-composing input.
  $('#page').oncompositionend=()=>scheduleEditorSave()
  $$('[contenteditable]:not([contenteditable=false])').forEach(el=>{
   el.onkeydown=e=>{if(!el.matches('.prose')&&e.key==='Enter'&&!e.isComposing&&!e.ctrlKey&&!e.metaKey){e.preventDefault();$('.prose').focus()}}
   el.oninput=e=>{
    if(el.matches('h1')){syncHint(el);n.title=el.innerText.replaceAll('\n','')}
    else n.body[+el.dataset.i]=safeMarkup(el.innerHTML)
    update(e)
   }
  })
  setupFormat()
  syncEditor()
 }
 function count(){if($('#count'))$('#count').textContent=(prose(current)+current.title).replace(/\s/g,'').length+' 字'}
 function sort(){
  notes.sort((a,b)=>(b.date+b.time).localeCompare(a.date+a.time))
 }
 function update(event){
  remember(edit.history,current,event)
  $('#stamp').textContent=showStamp(current)
  scheduleEditorSave(event);count()
 }
 function snapshot(n){return {...n,fixedTime:n.fixedTime,tags:[...n.tags],body:[...n.body]}}
 function sameNote(a,b){
  return ['title','date','time','book','fixedTime','pin'].every(key=>a[key]===b[key])&&
   a.tags.length===b.tags.length&&a.tags.every((tag,i)=>tag===b.tags[i])&&
   a.body.length===b.body.length&&a.body.every((part,i)=>{
    const other=b.body[i]
    return part===other||(part?.file&&part.file===other?.file)
   })
 }
 const newHistory=n=>({last:snapshot(n),undo:[],redo:[],typing:null})
 function remember(history,n,event){
  if(sameNote(history.last,n))return false
  const type=event?.isComposing?'composition':event?.inputType
  const typing=['composition','insertCompositionText','insertText','deleteContentBackward','deleteContentForward'].includes(type)
  const previous=history.typing,now=performance.now()
  if(!typing||previous?.type!==type||previous.target!==event.target||now-previous.time>700){
   history.undo.push(history.last)
   if(history.undo.length>100)history.undo.shift()
  }
  history.last=snapshot(n)
  history.redo.length=0
  history.typing=typing?{type,target:event.target,time:now}:null
  return true
 }
 function syncUndo(){
  if($('#undoEdit'))$('#undoEdit').disabled=!!editorSave||!(edit?.history||quickHistory)?.undo.length
 }
 function undoEdit(redo=false){
  if($('#sheet').open||$('#lightbox').open||importing||editorSave)return
  const history=edit?.history||($('#thought')&&quickHistory)
  const stack=redo?history?.redo:history?.undo
  if(!stack?.length)return
  const active=root.activeElement,scroll=$('#page')?.scrollTop
  const key=active?.dataset.i!==undefined?'[data-i="'+active.dataset.i+'"]':
   active?.matches('.article h1,#quickTitle')?(edit?'.article h1':'#quickTitle'):null
  const n=edit?current:draftForDay(),state=stack.pop()
  const opposite=redo?history.undo:history.redo
  opposite.push(history.last)
  history.last=state
  history.typing=null
  if(!books[state.book])state.book=n.book
  Object.assign(n,snapshot(state))
  if(edit){render();$('#page').scrollTop=scroll;scheduleEditorSave()}
  else{$('#quickTitle').value=n.title;mountBlocks();changed(true)}
  const target=(key&&$(key))||$('#thought,.prose')
  if(target?.isContentEditable)focusEnd(target)
  else target?.focus({preventScroll:true})
 }
 const dirty=()=>edit&&(edit.creating?canRecord(current):!sameNote(current,edit.source))
 let editorSave=null,editorTimer,failedCreation=null
 const retiredFiles=new Set()
 function scheduleEditorSave(event){
  clearTimeout(editorTimer)
  // A category log is private to this editor until the user chooses to create it.
  if(!edit.creating&&dirty()&&!event?.isComposing){
   const session=edit
   editorTimer=setTimeout(()=>{if(session===edit)resolveEditor()},400)
  }
  syncEditor()
 }
 function syncEditor(){
  const status=$('#saved')
  if(!status||!edit)return
  status.textContent=editorSave?'保存中…':dirty()&&!$('#memoError').hidden?'保存失败':
   edit.creating?'新建日志':dirty()?'保存中…':current.draft?'草稿已保存':'已保存'
  if($('#record'))syncComposer()
  syncUndo()
 }
 function fileKey(item){return (isAttachment(item)?'file-':'')+item.file}
 function pruneHistory(session,files){
  const valid=n=>n.body.every(part=>!part?.file||!files.has(fileKey(part)))
  const history=session.history
  history.undo=history.undo.filter(valid)
  history.redo=history.redo.filter(valid)
  syncUndo()
 }
 function retireImports(){
  if(!edit?.imports.size)return
  const live=new Set(edit.source.body.filter(v=>v?.file).map(fileKey))
  const removed=new Set([...edit.imports].filter(key=>!live.has(key)))
  edit.imports.clear()
  if(!removed.size)return
  removed.forEach(key=>retiredFiles.add(key))
  pruneHistory(edit,removed)
  changed()
 }
 function releaseEdit(){
  clearTimeout(editorTimer)
  if(failedCreation&&failedCreation===edit?.source){
   failedCreation=null
   $('#memoError').hidden=true
  }
  retireImports()
  edit=null
 }
 function saveEditor(allowCreate=false){
  if(editorSave)return editorSave
  clearTimeout(editorTimer)
  if(!edit)return Promise.resolve(true)
  if(edit.creating&&!allowCreate)return Promise.resolve(false)
  const session=edit
  editorSave=(async()=>{
   await importing
   while(saving)await saving
   if(!dirty())return true
   const note=snapshot(current),source=session.source
   const creating=session.creating
   const original=creating?snapshot(current):null
   if(creating)prepareRecord(note)
   if(note.draft&&note.date!==source.date&&inProgress(drafts.get(note.date))){
    hint('这一天还有未提交的速记，请先记录后再调整日期');return false
   }
   const kept=new Set(note.body.filter(v=>v?.file).map(fileKey))
   const removed=new Set(source.body.filter(v=>v?.file).map(fileKey).filter(key=>!kept.has(key)))
   return flush({note,source,creating,apply(){
    if(!books[note.book])note.book=source.book
    if(creating||note.date!==source.date){
     if(!inRange(note))resetDates()
     folded.clear()
    }
    if(note.draft&&note.date!==source.date){drafts.delete(source.date);drafts.set(note.date,source);day=note.date}
    Object.assign(source,note)
    if(creating){
     notes.unshift(source)
     session.creating=false
     if(sameNote(current,original)){
      current=snapshot(source)
      session.history.last=snapshot(current)
     }
     render()
    }
    sort()
    pruneHistory(session,removed)
   }})
  })().finally(()=>{editorSave=null;syncEditor()})
  syncEditor()
  return editorSave
 }
 function confirmNewLog(){
  closePopup()
  return new Promise(resolve=>{
   const finish=choice=>{$('#sheet').close();resolve(choice)}
   showDialog('创建日志？','<p>这条日志尚未创建。离开前要创建吗？</p><div class="dateActions end"><button id="keepEditing" class="cancel">继续编辑</button><button id="discardEdit" class="cancel">放弃</button><button id="saveAndLeave" class="primary">创建</button></div>',()=>finish('cancel'))
   $('#keepEditing').onclick=()=>finish('cancel')
   $('#discardEdit').onclick=()=>finish('discard')
   $('#saveAndLeave').onclick=()=>finish('create')
   $('#keepEditing').focus()
  })
 }
 async function resolveEditor(action='save'){
  const session=edit
  // Drain the in-flight snapshot and any edits made while it was being written.
  do{
   await importing
   if(session!==edit)return false
   if(!editorSave&&!dirty())return true
   if(!editorSave&&session.creating&&action!=='submit'){
    if(action!=='leave'||$('#sheet').open||$('#lightbox').open)return false
    const choice=await confirmNewLog()
    if(session!==edit||choice==='cancel')return false
    if(choice==='discard'){
     surface(true)
     return true
    }
    action='submit'
   }
   if(!await saveEditor(action==='submit'))return false
  }while(session===edit)
  return false
 }
 function afterEditor(next){
  if(!importing&&!editorSave&&!dirty())return next()
  return resolveEditor('leave').then(allowed=>{if(allowed)return next()})
 }
 function create(){
  return afterEditor(createDraft)
 }
 function createDraft(){
  const book=selectedBook()
  if(book!==null){
   if(!current)originY=$('main').scrollTop
   releaseEdit()
   picked=null
   startEditing(emptyNote(today,book),true)
   return
  }
  navigate('day',today)
  const d=draftForDay()
  if(!inProgress(d))d.book=firstBook()
  openFull()
 }
 document.addEventListener('selectionchange',()=>{
  if(section!=='note')return
  const cursor=editorRange()
  if(!atTypingCaret(cursor))typingFormats=undefined
  if(cursor)range=cursor
 })
 let importing=null
 function insertFiles(files){
  const list=Array.from(files)
  if(!list.length)return
  if(importing)return hint('正在添加附件，请稍候')
  if(!current&&mode!=='day')navTo('day')
  if(picked){picked=null;startEditing(current)}
  const n=current||draftForDay()
  const target=range?.startContainer
  const el=(target?.nodeType===1?target:target?.parentElement)?.closest('#quickBody [data-i],.content .prose')
  const cursor=el?.isConnected?range.cloneRange():null
  const before=n.body.slice()
  const request=async()=>{
   const added=[]
   let failure
   for(const file of list){
    try{
     if(file.size>40*1024*1024)throw Error('单个文件不能超过 40 MB。')
     const value=await new Promise((resolve,reject)=>{
      const reader=new FileReader()
      reader.onerror=()=>reject(Error('无法读取文件。'))
      reader.onload=()=>resolve(reader.result.split(',')[1])
      reader.readAsDataURL(file)
     })
     const picture=file.type.startsWith('image/')
     const key=picture?await native('memoImage',value):await native('memoFile',value,{name:file.name})
     const item={id:++seq,file:key,name:file.name}
     // Existing records without this field stay local until explicitly queued.
     if(picture)item.recognition={}
     added.push(picture?{...item,natural:true,ocr:[],pending:true,url:imageURL(key)}:{...item,kind:'file'})
    }catch(error){failure??=error}
   }
   if(!added.length)throw failure
   // A late file dialog or a slow import must never overwrite edits or land in another record.
   const visible=current===n||(!current&&mode==='day'&&drafts.get(day)===n)
   const atCursor=visible&&cursor&&el.isConnected&&before.length===n.body.length&&before.every((v,i)=>n.body[i]===v)
   const index=atCursor?+el.dataset.i:n.body.length-1
   let left=n.body[index],right=''
   if(atCursor){
    const part=cursor.cloneRange(),tmp=document.createElement('div')
    const start=part.startContainer
    const table=(start.nodeType===1?start:start.parentElement)?.closest('table')
    if(table)part.setStartAfter(table)
    part.setEnd(el,el.childNodes.length);tmp.append(part.extractContents())
    left=safeMarkup(el.innerHTML);right=safeMarkup(tmp.innerHTML)
   }
   const blocks=[left,...added.flatMap(p=>[p,''])]
   blocks[blocks.length-1]=right
   n.body.splice(index,1,...blocks)
   if(current===n&&edit){added.forEach(item=>edit.imports.add(fileKey(item)));update()}
   else{
    if(visible)quickHistory=newHistory(n)
    changed()
   }
   added.filter(v=>!isAttachment(v)).forEach(recognize)
   if(current===n&&!picked){
    render()
    const target=$('[data-i="'+(index+blocks.length-1)+'"]')
    target.focus();target.scrollIntoView({block:'nearest'})
   }else if(visible)mountBlocks()
   hint(failure?'已添加 '+added.length+' 项。'+failure.message:'已添加 '+added.length+' 项附件')
  }
  importing=request().catch(e=>hint(e.message||'添加附件失败，请重试。')).finally(()=>{
   importing=null
   if(edit)syncEditor();else if($('#record'))syncComposer()
  })
  if(edit)syncEditor();else if($('#record'))syncComposer()
 }
 function imageURL(id){
  if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))throw Error('图片编号无效')
  return 'nook-memo://image/'+id
 }
 async function recognize(p){
  const result=await native('memoRecognize',p.file).catch(()=>null)
  const stored=[...notes,...bin,...drafts.values()].flatMap(imgs).filter(image=>image.file===p.file)
  const history=edit?.history
  const open=edit?[current,history.last,...history.undo,...history.redo].flatMap(imgs).filter(image=>image.file===p.file):[]
  for(const image of [p,...stored,...open]){
   if(Array.isArray(result)){image.ocr=result;delete image.localUnavailable}
   else image.localUnavailable=true
   delete image.pending
  }
  if(stored.length||editorSave)changed(true)
  refreshResults()
 }
 $('#files').onchange=e=>{insertFiles(e.target.files);e.target.value=''}
 root.addEventListener('paste',e=>{
  if($('#sheet').open||$('#lightbox').open||e.target===$('#keyword')||e.target.closest('#popup'))return
  if(e.clipboardData.files.length){e.preventDefault();insertFiles(e.clipboardData.files)}
  else if(e.target.closest('[contenteditable]')){e.preventDefault();document.execCommand('insertText',false,e.clipboardData.getData('text/plain'))}
 })
 root.addEventListener('dragover',e=>{e.preventDefault();if(e.dataTransfer.types.includes('Files'))$('main').classList.add('drag')})
 root.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('main').classList.remove('drag')})
 root.addEventListener('drop',e=>{e.preventDefault();$('main').classList.remove('drag');if(!$('#sheet').open&&!$('#lightbox').open&&e.dataTransfer.files.length)insertFiles(e.dataTransfer.files)})
 root.addEventListener('keydown',e=>{
  if(e.target.closest('#thought,.prose')&&$('#format')?.getAttribute('aria-expanded')==='true'&&e.key!=='Escape')closePopup()
  if($('#sheet').open||$('#lightbox').open||e.isComposing)return
  if(e.key==='Escape'){
   if(!$('#popup').hidden||!$('#floating').hidden){
    if($('#table')?.getAttribute('aria-expanded')==='true'&&$('#floating').contains(root.activeElement))restoreCursor()
    closePopup();return
   }
   if(current){e.preventDefault();$('#return').click();return}
   if(query){search('');return}
   if(mobile())hideNav()
  }
  if(e.metaKey||e.ctrlKey){
   if(e.key==='Enter'&&$('#record')&&e.target.closest('#composer,#page,.drafting')){
    e.preventDefault();if(!e.repeat)$('#record').click();return
   }
   if(e.key.toLowerCase()==='n'&&!e.repeat){e.preventDefault();create()}
  }
 })
 function tick(){
  const dt=new Date()
  if(today===iso(dt))return
  const before=today;now=dt;today=iso(now)
  if(mode==='day'&&!current){
   if(day===before&&!inProgress(draftForDay()))day=today
   surface()
  }
 }



 // Keep only elements the editor creates. Never restore URLs, event attributes or foreign markup.
 function safeMarkup(html){
  const container=document.createElement('template')
  container.innerHTML=html
  for(const el of container.content.querySelectorAll('*')){
   const tag=el.localName
   if(!/^(p|div|br|h[2-4]|blockquote|pre|code|strong|em|b|i|u|del|s|strike|ul|ol|li|span|table|tbody|tr|td|input)$/.test(tag)||
      el.namespaceURI!=='http://www.w3.org/1999/xhtml'){
    el.replaceWith(...el.childNodes);continue
   }
   const cls=el.className,checked=el.hasAttribute('checked')
   const {fontWeight,fontStyle,textDecoration,textDecorationLine,backgroundColor}=el.style
   for(const attr of [...el.attributes])el.removeAttribute(attr.name)
   if(tag==='input'){
    el.type='checkbox'
    el.toggleAttribute('checked',checked)
    el.setAttribute('contenteditable','false')
    el.setAttribute('aria-label','勾选清单项')
    continue
   }
   if(['dash','taskText','taskLine'].includes(cls))el.className=cls
   if(['bold','700'].includes(fontWeight))el.style.fontWeight='bold'
   if(fontStyle==='italic')el.style.fontStyle='italic'
   const lines=['underline','line-through'].filter(line=>(textDecorationLine||textDecoration).includes(line))
   if(lines.length)el.style.textDecoration=lines.join(' ')
   const highlight=memoHighlightColor(backgroundColor)
   if(highlight)el.style.backgroundColor='#'+highlight
  }
  return container.innerHTML
 }

 const indexable=rows=>new Set(rows.flatMap(n=>n.body.filter(item=>item?.file).map(fileKey)))
 let committed=indexable(data?.notes||[])
 let revision=0,savedRevision=0,saving=null,timer
 function changed(typing=false){
  revision++
  clearTimeout(timer)
  if(typing)timer=setTimeout(flush,280)
  else flush()
 }
 // Serialize writes. If a write fails, keep the newer revision in the editor for retry.
 function flush(commit=null){
  clearTimeout(timer)
  if(saving)return saving
  if(!commit&&revision===savedRevision)return Promise.resolve(true)
  saving=(async()=>{
   try{
    do{
     const next=revision
     const substitute=n=>n===commit?.source?commit.note:n
     const state={version:1,books,notes:notes.map(substitute),bin,drafts:[...drafts.values()].map(substitute).filter(inProgress),seq,brief,grouping,sortReverse}
     if(commit?.creating)state.notes.unshift(commit.note)
     const discarded=[...retiredFiles],files=indexable(state.notes)
     const photoSources=memoPhotoSources(state.notes.flatMap(imgs))
     await native('memoSave',JSON.stringify(state,(key,value)=>key==='url'?undefined:value),{discarded})
     committed=files
     discarded.forEach(key=>retiredFiles.delete(key))
     if(commit){commit.apply();commit=null}
     savedRevision=next
     fileSearch.saved(state.notes.flatMap(attachments))
     vectors.saved(photoSources)
     recognition.wake()
    }while(savedRevision!==revision)
    failedCreation=null
    $('#memoError').hidden=true
    return true
   }catch(e){
    failedCreation=commit?.creating?commit.source:null
    $('#memoError span').textContent=(failedCreation?'日志未创建。':'备忘录未保存。')+(e.message||'请重试。')
    $('#memoError').hidden=false
    if(section!=='note')notify('备忘录未保存，请返回备忘录重试。',true)
    return false
   }finally{
    saving=null
   }
  })()
  return saving
 }
 $('#memoError button').onclick=()=>{
  if(edit?.creating)return failedCreation===edit.source?submitRecord():flush()
  if(!dirty())return flush()
  return saveEditor()
 }
 const exporter=memoExporter({$, $$,glyph,showDialog,title,imgs,books,bookColor,dateLabel})
 const {exportDialog}=exporter
 if(data){
  if(data.version!==1||!Array.isArray(data.books)||!data.books.length||!Number.isSafeInteger(data.seq))throw Error('无法读取此版本的备忘录，原文件已保留。')
  books.splice(0,books.length,...data.books)
  notes=data.notes;bin=data.bin;seq=data.seq
  brief=data.brief;grouping=data.grouping;sortReverse=data.sortReverse
  for(const n of [...notes,...bin,...data.drafts]){
   if(!Number.isSafeInteger(n.id)||!/^\d{4,}-\d\d-\d\d$/.test(n.date)||!/^\d\d:\d\d$/.test(n.time)||!Array.isArray(n.tags)||!books[n.book])throw Error('备忘录格式有误，原文件已保留。')
   n.body=n.body.map(v=>{
    if(typeof v==='string')return safeMarkup(v)
    if(!Number.isSafeInteger(v.id))throw Error('图片编号无效')
    const url=imageURL(v.file)
    delete v.searchTags
    if(!isAttachment(v)){
     v.url=url
     v.recognition??={}
     if(!Array.isArray(v.ocr)){v.ocr=[];v.pending=true}
    }
    else {delete v.recognition;delete v.ocr;delete v.indexBody}
    return v
   })
  }
  for(const draft of data.drafts)drafts.set(draft.date,draft)
 }
 let searchRefresh
 function refreshResults(){
  clearTimeout(searchRefresh)
  if(current||!query&&mode!=='documents')return
  if($('#sheet').open){
   $('#sheet').addEventListener('close',refreshResults,{once:true})
   return
  }
  searchRefresh=setTimeout(()=>{
   if(!current&&(query||mode==='documents')&&!$('#sheet').open)surfaceAtPosition()
  },80)
 }
 const vectors=memoPhotoSearch((op,data)=>native('memoCloud',op,data),refreshResults)
 vectors.saved(memoPhotoSources(notes.flatMap(imgs)))
 const fileSearch=memoDocuments((op,data)=>native('memoCloud',op,data),refreshResults)
 const recognition=memoRecognitionQueue({
  documentKey:present=>fileSearch.keys(present),documentCounts:()=>fileSearch.counts(),
  vectorKeys:present=>vectors.keys(present),
  items:()=>notes.flatMap(imgs).filter(item=>committed.has(fileKey(item))),
  request:(op,params)=>native('memoCloud',op,params),
  persist:()=>changed(),
  refresh(item){
   if($('#sheet').open&&$('#resultContent'))updateRecognitionResult?.()
   if(item)refreshResults()
  }
 })
 let updateRecognitionResult
 function recognitionResult(item){
  if(isAttachment(item))return
  showDialog('识别结果','<div class="recognitionFile"><span class="clip">'+esc(item.name)+'</span><span class="spacer"></span>'+
   '<div id="readHits" hidden><span aria-live="polite"></span>'+btn('previousHit','left','上一个匹配位置')+btn('nextHit','right','下一个匹配位置')+'</div></div><div id="resultContent"></div>'+
   '<div class="dateActions"><button id="readAgain" class="link"></button><span class="spacer"></span><button class="cancel" id="copyRead">复制文字</button><button class="primary" id="readDone">完成</button></div>')
  $('#readDone').onclick=()=>$('#sheet').close()
  const again=$('#readAgain')
  const text=()=>item.recognition?.paddle?.text||
   localText(item)||item.recognition?.glm?.description||''
  let lastHTML,marks=[],position=0
  const content=$('#resultContent')
  function locate(direction){
   if(!marks.length)return
   marks[position].classList.remove('currentMatch')
   position=(position+direction+marks.length)%marks.length
   const target=marks[position]
   target.classList.add('currentMatch')
   $('#readHits span').textContent=(position+1)+' / '+marks.length
   content.scrollTop+=target.getBoundingClientRect().top-content.getBoundingClientRect().top-64
  }
  $('#previousHit').onclick=()=>locate(-1)
  $('#nextHit').onclick=()=>locate(1)
  updateRecognitionResult=()=>{
   const r=item.recognition,route=memoPictureRoute(item)
   const active=!!r&&recognition.running(item),queued=notes.some(n=>n.body.some(v=>v?.file===item.file))
   const wait=memoNeeded(item)
   const waitingNames=wait.map(s=>s==='paddle'?memoServices.paddle:memoServices[recognition.imageModel()]||'图像识别')
   const status=!queued?'提交记录后自动识别':item.pending?'本地识别中':active?'识别中…':wait.length?'等待识别 · '+waitingNames.join('、'):'已识别'
   const fields=memoCloudFields(item)
   if(item.ocr?.length)fields.push(['本机文字',localText(item)])
   const routeText=item.pending?'图片':item.localUnavailable?'本机识别不可用':route.length===2?'图文混合':route[0]==='glm'?'未检测到文字':'文字密集'
   const model=memoServices[r?.glm?.provider]
   const html='<small>'+esc(routeText)+' · '+esc(status)+(model?' · '+esc(model):'')+'</small>'+fields.map(([k,v])=>'<h4>'+esc(k)+'</h4><div>'+highlight(v)+'</div>').join('')
   if(lastHTML!==html){
    content.innerHTML=lastHTML=html
    marks=Array.from(content.querySelectorAll('mark'))
    $('#readHits').hidden=marks.length<2
    position=Math.min(position,Math.max(marks.length-1,0))
    locate(0)
   }
   $('#copyRead').disabled=!text()
   again.hidden=!r?.glm&&!r?.paddle
   again.textContent='重新识别'
   again.disabled=active||!queued||!!item.pending
   again.title=again.textContent
  }
  $('#sheet').addEventListener('close',()=>{updateRecognitionResult=undefined},{once:true})
  again.onclick=()=>{
   const r=item.recognition||{}
   // Keep the previous searchable results until their replacements arrive.
   r.both=true
   r.repeat={glm:true,paddle:true}
   delete r.retry;delete r.job
   item.recognition=r
   $('#sheet').close()
   changed()
  }
  $('#copyRead').onclick=()=>{
   const area=document.createElement('textarea')
   area.value=text();$('#sheet').append(area);area.select()
   if(document.execCommand('copy'))$('#copyRead').textContent='已复制'
   area.remove()
  }
  updateRecognitionResult()
 }
 fileSearch.saved(notes.flatMap(attachments))
 recognition.start()
 window.addEventListener('online',()=>{recognition.online();vectors.online();fileSearch.online()})
 setInterval(tick,30000);document.addEventListener('visibilitychange',tick)
 sort();navTo('day',today)
 for(const n of [...notes,...bin,...drafts.values()])imgs(n).filter(p=>p.pending).forEach(recognize)
 return {
  recognition,
  attachmentAt(x,y){
   if(section!=='note'||$('#sheet').open||$('#lightbox').open||document.querySelector('#dialog'))return null
   return root.elementFromPoint(x,y)?.closest('[data-attachment-id]')?.dataset.attachmentId
  },
  attachmentError(message){hint(message||'无法拖出附件。')},
  modal:()=>$('#sheet').open||$('#lightbox').open,
  enter:()=>{tick();if(query&&searchTab!=='files')refreshResults()},
  async leave(){
   if(!await resolveEditor('leave'))return false
   vectors.find('');closePopup();return flush()
  },
  async finish(){
   await openingAttachment;await savingAttachment;await exporter.finish()
   if(!await resolveEditor('leave'))return false
   retireImports()
   if(!await flush())return false
   return resolveEditor('leave')
  },
  command(action){
   if(action==='memoUndo'||action==='memoRedo'){
    if(canUndoEditor())undoEdit(action==='memoRedo')
    else document.execCommand(action==='memoRedo'?'redo':'undo')
   }
   if(action==='today')navTo('day')
   if(action==='new')create()
   if(action==='search'){showNav();$('#keyword').focus();$('#keyword').select()}
   if(action==='edit')$('.article h1,#quickTitle')?.focus()
   if(!current&&mode==='day'&&['next','previous'].includes(action))navTo('day',shift(action==='next'?1:-1))
  }
 }
}
