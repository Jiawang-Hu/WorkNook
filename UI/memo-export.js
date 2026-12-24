'use strict'
const memoHighlightColors=[
 ['ffe89a','黄色'],['e6c7ff','紫色'],['ffc6dc','粉色'],
 ['ffcf9f','橙色'],['b5efd9','薄荷色'],['b9dcff','蓝色']
]
function memoHighlightColor(value){
 const rgb=/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value)
 const hex=rgb?rgb.slice(1).map(n=>Number(n).toString(16).padStart(2,'0')).join(''):value?.slice(1).toLowerCase()
 return memoHighlightColors.find(([color])=>color===hex)?.[0]
}

// Only send the native document renderer text runs, table values and vault image IDs.
// HTML, external references and paths never enter the document writer.
function memoParagraphs(markup){
 const container=document.createElement('template')
 container.innerHTML=markup
 const paragraphs=[]
 let runs=[]
 function end(){
  if(runs.length)paragraphs.push({runs})
  runs=[]
 }
 function text(value,flags,highlight){
  const lines=value.split('\n')
  for(const [i,line] of lines.entries()){
   if(i)end()
   if(line)runs.push({text:line,flags,highlight})
  }
 }
 function visit(node,parent,inheritedHighlight){
  if(node.nodeType===Node.TEXT_NODE){text(node.data,parent,inheritedHighlight);return}
  const tag=node.localName
  if(!tag)return
  if(tag==='br'){end();return}
  if(tag==='table'){
   end()
   for(const row of node.rows)paragraphs.push({cells:Array.from(row.cells,cell=>cell.textContent)})
   return
  }
  const block=/^(h[2-4]|div|p|pre|blockquote|[ou]l|li)$/.test(tag)
  if(block)end()
  const flags=[...parent,tag],style=node.style
  if(['bold','700'].includes(style.fontWeight))flags.push('b')
  if(style.fontStyle==='italic')flags.push('i')
  if(style.textDecoration.includes('underline'))flags.push('u')
  if(style.textDecoration.includes('line-through'))flags.push('s')
  const highlight=memoHighlightColor(style.backgroundColor)||inheritedHighlight
  if(tag==='li'){
   const list=node.parentElement
   const marker=list.localName==='ol'?(Array.from(list.children).indexOf(node)+1)+'. ':list.classList.contains('dash')?'–  ':'•  '
   text(marker,flags,highlight)
  }
  if(tag==='input')text(node.checked?'☑  ':'☐  ',flags,highlight)
  for(const child of node.childNodes)visit(child,flags,highlight)
  if(block)end()
 }
 for(const child of container.content.childNodes)visit(child,[])
 end()
 return paragraphs
}

function memoExporter({$, $$,glyph,showDialog,title,imgs,books,bookColor,dateLabel}){
 const fileManager=window.worknookDesktop?'文件资源管理器':'访达'
 let lastFormat='docx'
 const cleanName=t=>String(t||'').replace(/[\\/:*?"<>|\r\n]/g,'-').trim().replace(/\.(pdf|docx?)$/i,'').slice(0,68)

 function prepareRecord(n){
  const body=n.body.flatMap(v=>{
   if(typeof v==='string')return memoParagraphs(v)
   if(v.kind==='file')return [{runs:[{text:'附件 · '+v.name,flags:[]}]}]
   return [{image:v.file,caption:v.caption,name:v.name}]
  })
  return {title:n.title.trim(),color:bookColor(n.book),category:books[n.book],date:n.date,time:n.time,tags:n.tags,body}
 }
 async function exportRequest(action,payload={}){
  const result=await native('memoExport',action,payload)
  if(result.expired)throw Object.assign(Error('保存位置已失效，请重新选择。'),{expired:true})
  return result
 }
 let writing=null
 function exportComplete(result,folder){
  const modal=$('#sheet')
  const count=result.files.length
  const name=count===1?result.files[0]:'已导出 '+count+' 个文件'
  showDialog('导出完成','<div class="doneInfo"><span>'+glyph('check',27)+'</span><b>'+esc(name)+'</b><p dir="auto">'+esc(folder.path)+'</p></div>'+
   '<div id="revealStatus" role="status"></div><div class="batchFoot doneActions">'+
   '<button class="cancel" id="exportDone">完成</button><button class="primary" id="revealExport" title="在'+fileManager+'中显示'+(count===1?'文件':'这 '+count+' 个文件')+'">'+glyph('folder-open',18)+'打开查看</button></div>')
  const open=$('#revealExport'),status=$('#revealStatus')
  if(result.warning)status.textContent=result.warning
  $('#exportDone').onclick=()=>modal.close()
  open.onclick=async()=>{
   if(open.disabled)return
   open.disabled=true;status.textContent=''
   try{
    await exportRequest('reveal',{token:folder.token,receipt:result.receipt})
    if(open.isConnected&&modal.open)modal.close()
   }catch(error){
    status.textContent=error.message||'暂时无法打开'+fileManager+'，请重试。'
    open.disabled=false
   }
  }
 }


 function exportDialog(rows,back=null){
  const multi=rows.length>1,n=rows[0]
  const same=rows.every(row=>row.book===n.book)
  const dates=rows.map(row=>row.date).sort()
  const first=dates[0],last=dates[dates.length-1]
  const periodName=first===last?first:first.slice(0,7)===last.slice(0,7)?dateLabel(first.slice(0,7)):first+' 至 '+last
  const label=cleanName(multi?(same?books[n.book]:'备忘录合集')+' · '+periodName:title(n))||'备忘录'
  const form='<div class="exportForm"><div class="exportIntro">'+(multi?'<span class="multiFile">'+glyph('files',22)+'</span>':imgs(n)[0]?'<img alt="" src="'+imgs(n)[0].url+'">':'<span class="multiFile">'+glyph('file-text',22)+'</span>')+'<div><b class="clip">'+(multi?'已选 '+rows.length+' 条记录':esc(title(n)))+'</b><small class="clip">'+(multi?rows.map(n=>esc(title(n))).join('、'):esc(books[n.book])+' · '+n.date+' · '+imgs(n).length+' 张图片')+'</small></div></div>'+
  '<div class="exportLabel">文件格式</div><div class="formatsExport">'+[['docx','Word','W'],['pdf','PDF','PDF']].map(([k,t,l])=>'<button data-format="'+k+'"><span class="fileBadge '+k+'">'+l+'</span><span><b>'+t+'</b><small>.'+k+'</small></span>'+glyph('check',16)+'</button>').join('')+'</div>'+
  (multi?'<fieldset id="mergeMode"><legend>导出方式</legend><label><input type="radio" name="split" value="one" checked>合并为一个文档</label><label><input type="radio" name="split" value="many">每条单独保存</label></fieldset>':'')+
  '<label class="editorField" id="fileLabel">文件名<span class="fileInput"><input id="fileName" maxlength="68" value="'+esc(label)+'" autocomplete="off"><span id="extension"></span></span></label>'+
  '<div class="exportLabel">保存位置</div><button id="pickFolder">'+glyph('folder',18)+'<span class="clip" id="folderPath"></span><span id="folderAction"></span></button>'+
  '<div id="exportError" role="status"></div><div class="batchFoot"><button class="link" id="exportBack">'+(back?glyph('left',16)+'上一步':'取消')+'</button><span class="spacer"></span><button class="primary" id="writeFile">'+glyph('download',17)+'导出</button></div></div>'
  showDialog(back?'批量导出':'导出备忘录',form)
  const modal=$('#sheet'),save=$('#writeFile'),status=$('#exportError'),file=$('#fileName'),picker=$('#pickFolder')
  let busy=false,exportFolder=null

  const split=()=>multi&&$('input[name=split]:checked').value==='many'
  function paint(){
   $$('[data-format]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.format===lastFormat)))
   $('#extension').textContent='.'+lastFormat
   $('#fileLabel').hidden=split()
   $('#folderPath').textContent=exportFolder?.path||'选择文件夹'
   $('#folderPath').title=exportFolder?.path||''
   $('#folderAction').textContent=exportFolder?'更改':'浏览…'
   save.innerHTML=glyph('download',17)+(multi?'导出 '+(split()?rows.length+' 个文件':'合集'):'导出')
  }
  function lock(on){
   busy=on
   modal.querySelectorAll('button,input').forEach(el=>el.disabled=on)
   modal.oncancel=on?e=>e.preventDefault():null
   if(on)modal.onclick=null
  }
  function setStatus(t,error=false){status.textContent=t;status.classList.toggle('bad',error)}
  async function folder(){
   setStatus('请在系统窗口中选择文件夹')
   const choice=await exportRequest('choose',exportFolder?{token:exportFolder.token}:{})
   setStatus('')
   if(choice.cancelled)return false
   exportFolder=choice;paint();return true
  }
  async function run(write){
   if(busy)return
   const name=cleanName(file.value)
   if(write&&!split()&&!name){setStatus('请填写文件名',true);file.focus();return}
   const onClick=modal.onclick
   lock(true)
   try{
    await locationReady
    if((!write||!exportFolder)&&!await folder())return
    if(!write)return
    const payload={format:lastFormat,split:split(),name,notes:[],token:exportFolder.token}
    for(const n of rows){
     setStatus('正在整理 '+(payload.notes.length+1)+' / '+rows.length+' 条记录')
     payload.notes.push(prepareRecord(n))
    }
    setStatus('正在生成 '+(lastFormat==='docx'?'Word':'PDF')+' 文档…')
    const result=await exportRequest('save',payload)

    modal.oncancel=null
    exportComplete(result,exportFolder)
   }catch(e){
    if(e.expired)exportFolder=null
    setStatus(e.message||'导出失败，请重新尝试。',true)
   }
   finally{if(save.isConnected){lock(false);modal.onclick=onClick;paint()}}
  }
  $$('[data-format]').forEach(b=>b.onclick=()=>{lastFormat=b.dataset.format;paint()})
  $$('[name=split]').forEach(b=>b.onchange=paint)
  $('#exportBack').onclick=()=>back?back():modal.close()
  picker.onclick=()=>run(false);save.onclick=()=>{writing=run(true).finally(()=>{writing=null})}
  paint()
  async function restoreLocation(){

   $('#folderPath').textContent='正在读取保存位置…'
   try{
    const previous=await exportRequest('restore')
    if(!picker.isConnected)return
    if(previous.unavailable)setStatus('上次的文件夹已不可用，请重新选择保存位置。')
    else if(previous.token)exportFolder=previous
   }catch{
    if(picker.isConnected)setStatus('无法读取上次的保存位置，请重新选择。')
   }finally{if(picker.isConnected)paint()}
  }
  const locationReady=restoreLocation()
 }

 return {exportDialog,finish:()=>writing}
}
