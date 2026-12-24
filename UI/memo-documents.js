'use strict'

// If a literal search misses, retain partial word matching for all tabs.
// No synonym tables, cloud requests or expansion of document contents.
let memoSegmenter
function memoRelatedTerms(query){
 if(query.length>80||/[^\p{L}\s]/u.test(query))return []
 const words=new Set()
 for(const part of query.trim().split(/\s+/)){
  if(!Intl.Segmenter)words.add(part)
  else{
   memoSegmenter??=new Intl.Segmenter('zh',{granularity:'word'})
   for(const {segment,isWordLike} of memoSegmenter.segment(part))if(isWordLike&&segment.length>1)words.add(segment)
  }
 }
 return words.size<2||words.size>8?[]:[...words]
}

// FTS5 indexes NFKC text. Keep its offsets separate from the original UTF-16
// ranges used by the editor, OCR boxes and file previews.
let memoGraphemes
const memoFold=text=>text.normalize('NFKC').toLowerCase()
const memoCompact=text=>memoFold(text).replace(/[\s\u200b]+/g,'')
function memoOriginalRanges(text,value,hits){
 if(!hits.length||text===value)return hits
 memoGraphemes??=new Intl.Segmenter(undefined,{granularity:'grapheme'})
 const result=[]
 let offset=0,i=0,start
 // Skip whole blocks before a distant match in a large attachment. Cut only
 // between graphemes, including when a base letter and its accent compose.
 const segments=memoGraphemes.segment(text)
 for(let from=0;from<text.length;){
  const last=segments.containing(Math.min(from+4095,text.length-1))
  const to=last.index+last.segment.length
  const block=text.slice(from,to)
  const end=offset+memoCompact(block).length
  if(end>hits[i][0]){
   for(const {segment,index} of memoGraphemes.segment(block)){
    offset+=memoCompact(segment).length
    while(hits[i][0]<offset){
     start??=from+index
     if(hits[i][1]>offset)break
     const stop=from+index+segment.length
     // Several matches can refer to one original character, e.g. 1 in ⑪.
     const previous=result.at(-1)
     if(previous&&start<previous[1])previous[1]=stop
     else result.push([start,stop])
     start=undefined
     if(++i===hits.length)return result
    }
   }
  }
  offset=end
  from=to
 }
 return result
}
function memoSearchQuery(query){
 // A file can participate in the note list, its own tab and a snippet in
 // the same search. Limit reuse to a small, query-scoped cache.
 const normalized=new Map()
 let budget=2000000
 function compact(text){
  if(normalized.has(text))return normalized.get(text)
  const value=memoCompact(text)
  if(text.length>1024&&text.length<=budget){
   normalized.set(text,value)
   budget-=text.length
  }
  return value
 }
 const terms=[...new Set(query.trim().split(/\s+/).map(compact).filter(Boolean))].sort((a,b)=>b.length-a.length)
 const matches=text=>{
  if(!terms.length)return true
  const value=compact(text||'')
  return terms.some(term=>value.includes(term))
 }
 function all(fields){
  if(!terms.length)return true
  if(terms.length===1)return fields.some(matches)
  const values=fields.filter(Boolean).map(compact)
  return terms.every(term=>values.some(value=>value.includes(term)))
 }
 function ranges(text,max){
  if(!terms.length)return []
  const value=compact(text),found=[]
  let pos=0
  while(pos<value.length&&found.length<max){
   let first=-1,length=0
   for(const term of terms){
    const i=value.indexOf(term,pos)
    if(i!==-1&&(first<0||i<first)){first=i;length=term.length}
   }
   if(first===-1)break
   pos=first+length
   found.push([first,pos])
  }
  return memoOriginalRanges(text,value,found)
 }
 function highlight(text){
  let html='',pos=0
  for(const [start,end] of ranges(text,500)){
   html+=esc(text.slice(pos,start))+'<mark>'+esc(text.slice(start,end))+'</mark>'
   pos=end
  }
  return html+esc(text.slice(pos))
 }
 function excerpt(text,before=10){
  const [a,b]=ranges(text,1)[0]||[0,0]
  const start=a>before+2?a-before:0,end=b+130
  return highlight((start?'…':'')+text.slice(start,end)+(end<text.length?'…':''))
 }
 function related(rows,fields){
  const groups=memoRelatedTerms(memoFold(query))
  if(!groups.length)return
  // Each distinct word contributes at most once.
  function evidence(parts){
   const values=parts.filter(Boolean).map(compact)
   return groups.filter(word=>values.some(v=>v.includes(word)))
  }
  let best=0,results=[]
  for(const row of rows){
   const value=evidence(fields(row)).length
   if(value>best){best=value;results=[]}
   if(value&&value===best)results.push(row)
  }
  if(best<Math.ceil(groups.length/2))return
  const near=memoSearchQuery(groups.join(' '))
  return {results,matcher:{...near,evidence,all:parts=>evidence(parts).length===best}}
 }
 return {matches,all,highlight,excerpt,ranges,related}
}

// Electron's main process also needs the original range before truncating a long page.
if(typeof module!=='undefined')module.exports={memoSearchQuery}

// Existing and newly committed files use the same persistent index states.
// The hosts also check that the ID belongs to a currently committed note.
const memoSupportedDocument=name=>/\.(pdf|docx|pptx|xlsx|txt|md|markdown|csv|tsv|log|json|xml|yaml|yml|ini|sql)$/i.test(name)
function memoDocuments(request,refresh,stats){
 let files=new Map(),states=new Map(),epoch=0,active=false,loading=false,paddle=false
 let timer,keyVersion=0,retryAt=0,failures=0,activeId,ocrBusy=false
 const deferred=new Map()
 let term='',hits=new Map(),generation=0,lookup,pending=false,observer,visible=[],reading=0
 const previews=new Map()
 function counts(){
  let ready=0,waiting=0
  for(const state of states.values()){
   if(state==='ready'||state==='empty')ready++
   else if(state!=='failed')waiting++
  }
  return {ready,waiting,running:Number(active)}
 }
 function invalidate(){
  clearTimeout(lookup)
  generation++
  pending=false
  hits.clear()
  previews.clear()
  term=''
 }
 function find(value){
  if(!files.size||!value){if(term)invalidate();return}
  if(term===value)return
  invalidate()
  term=value
  const serial=generation,terms=[...new Set(value.split(/\s+/).filter(Boolean))]
  pending=true
  lookup=setTimeout(async()=>{
   try{
    const result=await request('fileQuery',{terms})
    if(serial!==generation)return
    for(const match of result?.hits||[]){
     const file=String(match.file).toUpperCase()
     if(!files.has(file))continue
     if(!hits.has(file))hits.set(file,[])
     hits.get(file).push(match)
    }
   }catch{}finally{
    if(serial===generation){pending=false;refresh()}
   }
  },85)
 }
 async function saved(items){
  const next=new Map(items.filter(x=>memoSupportedDocument(x.name)).map(x=>[x.file.toUpperCase(),x.name]))
  if(files.size===next.size&&[...next].every(([id,name])=>files.get(id)===name))return
  files=next
  for(const id of deferred.keys())if(!files.has(id))deferred.delete(id)
  states=new Map()
  invalidate()
  const version=++epoch
  if(!files.size){loading=false;stats();refresh();return}
  loading=true
  async function load(){
   if(version!==epoch)return
   try{
    const savedStates=await request('fileList',{})
    if(version!==epoch)return
    for(const id of files.keys())states.set(id,savedStates?.[id]||'queued')
    loading=false
    wake();stats();refresh()
   }catch{setTimeout(load,30000)}
  }
  await load()
 }
 // Local parsing keeps moving even if Paddle has no key, is polling or is
 // out of quota. The native database owns pending job IDs across restarts.
 function wake(){
  clearTimeout(timer)
  if(active||loading)return
  const now=Date.now()
  let next=Infinity
  // Finish local indexing first, even if many scans are waiting.
  for(const target of ['queued','ocr']){
   if(target==='ocr'&&!paddle)continue
   for(const [id,state] of states){
    if(state!==target)continue
    const due=Math.max(state==='ocr'?retryAt:0,deferred.get(id)||0)
    if(due>now){next=Math.min(next,due);continue}
    run(id,state==='ocr')
    return
   }
  }
  if(next<Infinity)timer=setTimeout(wake,Math.max(0,next-now))
 }
 async function run(file,ocr){
  const key=keyVersion
  active=true;activeId=file;ocrBusy=ocr
  stats();refresh()
  try{
   const result=await request(ocr?'fileOCR':'filePrepare',{file})
   if(!files.has(file))return
   if(!result?.state||result.error){
    if(ocr&&key!==keyVersion)return
    const reason=result?.error
    if(!ocr||['file','format','expired','busy'].includes(reason)){
     // A damaged page or expired job should not hold up other files.
     deferred.set(file,Date.now()+(reason==='busy'?2000:60000))
    }else{
     const wait=['auth','missing','billing','quota','permission'].includes(reason)?30*60000:
      Math.min(900000,5000*2**Math.min(8,failures++))
     retryAt=Date.now()+wait
    }
   }else{
    deferred.delete(file)
    states.set(file,result.state)
    if(ocr){failures=0;retryAt=Date.now()+(result.poll?5000:500)}
    if(!ocr||result.updated)invalidate()
   }
  }catch{
   if(files.has(file)&&(!ocr||key===keyVersion))deferred.set(file,Date.now()+60000)
  }finally{
   active=false;activeId=null;ocrBusy=false
   stats()
   if(!loading)refresh()
   timer=setTimeout(wake,0)
  }
 }
 function status(file){
  if(!memoSupportedDocument(file.name))return ''
  const id=file.file.toUpperCase()
  if(activeId===id)return ocrBusy?'正在识别扫描页':'正在建立索引'
  switch(states.get(id)){
   case 'ready':return ''
   case 'failed':return '无法解析，可按文件名搜索'
   case 'empty':return '未检测到正文'
   case 'ocr':return paddle?'等待扫描页识别':'等待配置文字识别'
   default:return '等待建立索引'
  }
 }
 function preview(file){
  const match=hits.get(file.file.toUpperCase())?.[0]
  if(!match)return ''
  return '<div class="documentHit" data-part="'+esc(match.part)+'" data-document="'+esc(match.file)+'"><b>'+
   esc(match.position)+'</b><span>正在读取匹配正文…</span></div>'
 }
 function fill(){
  while(reading<2&&visible.length){
   const el=visible.shift()
   if(!el.isConnected)continue
   const {part,document:file}=el.dataset,serial=generation
   const display=({html,position})=>{
    if(position)el.querySelector('b').textContent=position
    el.querySelector('span').innerHTML=html
   }
   if(previews.has(part)){display(previews.get(part));continue}
   reading++
   request('fileSnippet',{part,file,term:hits.get(file)?.[0]?.term}).then(result=>{
    if(serial!==generation||!el.isConnected)return
    if(!result?.text)throw Error('missing')
    const html=memoSearchQuery(term).excerpt(result.text,22)
    if(previews.size>=32)previews.delete(previews.keys().next().value)
    const preview={html,position:result.position}
    previews.set(part,preview)
    display(preview)
   }).catch(()=>{if(el.isConnected)el.querySelector('span').textContent='无法读取片段，请打开原文件查看'})
    .finally(()=>{reading--;fill()})
  }
 }
 function observe(elements){
  observer?.disconnect()
  visible=[]
  if(!elements.length)return
  observer=new IntersectionObserver(entries=>{
   for(const {target,isIntersecting} of entries){
    if(!isIntersecting)continue
    observer.unobserve(target)
    visible.push(target)
   }
   fill()
  },{rootMargin:'250px'})
  for(const el of elements)observer.observe(el)
 }
 return {saved,find,counts,status,preview,observe,loading:()=>pending,
  fields:item=>hits.get(item.file.toUpperCase())?.map(h=>h.term)||[],
  keys(present){keyVersion++;paddle=!!present;failures=retryAt=0;deferred.clear();wake();refresh()},
  online(){retryAt=0;deferred.clear();wake()}
 }
}
