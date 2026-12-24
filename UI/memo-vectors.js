'use strict'

// The native hosts build the input from saved visual metadata only. Neither
// raw vectors nor credentials cross the bridge. Equal dimensions do not mean
// interchangeable embeddings, so a switch always opens a separate index.
const memoVectorModels=['BAAI/bge-m3','BAAI/bge-large-zh-v1.5']
// Recognition can finish while the native save is pending. Capture the
// visual objects belonging to the exact revision that is being written.
function memoPhotoSources(images){
 const result=new Map()
 for(const p of images)if(p.kind!=='file'&&p.recognition?.glm)result.set(p.file,p.recognition.glm)
 return result
}
function memoPhotoSearch(request,refresh){
 let enabled=false,sources=new Map(),generation=0,active=false,timer
 let model=0,backupUntil=0,retryAt=0,failures=0,rounds=0
 let needsBatch=false,indexed=0,term='',scope=null,due=0,search=false,hits=[],unavailable=false
 function switchTo(next){
  model=next
  backupUntil=next?Date.now()+600000:0
  failures=0
  indexed=0
  needsBatch=true
  hits=[]
  search=!!term
 }
 function wake(){
  clearTimeout(timer)
  if(!enabled||!sources.size||active||!needsBatch&&!search)return
  const now=Date.now()
  if(model&&now>=backupUntil)switchTo(0)
  const delay=Math.max(retryAt-now,needsBatch?0:due-now)
  if(delay>0){timer=setTimeout(wake,delay);return}
  void work()
 }
 function retry(error){
  const shared=['auth','missing','billing','storage'].includes(error)
  if(!shared&&++failures<2){
   retryAt=Date.now()+1200
  }else if(!shared&&!model){
   switchTo(1)
  }else{
   unavailable=true
   failures=0
   retryAt=Date.now()+(shared?1800000:Math.min(900000,15000*2**Math.min(6,rounds++)))
  }
 }
 async function work(){
  active=true
  const version=generation,filter=scope,query=search&&indexed&&Date.now()>=due?term:''
  const op=query?'photoQuery':'photoBatch'
  let result
  try{
   result=await request(op,{model:memoVectorModels[model],...(query?{query,scope:filter}:{})})
  }catch{result={error:'network'}}
  active=false
  if(version!==generation||query&&(query!==term||filter!==scope)){wake();return}
  if(result?.error||!(query?Array.isArray(result?.hits):Number.isInteger(result?.count))){
   retry(result?.error||'format')
  }else{
   unavailable=false
   failures=rounds=retryAt=0
   if(query){
    hits=result.hits.filter(h=>Number.isFinite(h.score)&&sources.has(h.file))
    search=false
   }else{
    const before=indexed
    indexed=result.count
    needsBatch=!!result.more
    // Show the first partial results, then re-score on completion. The host
    // retains one query vector in memory for re-scoring without another upload.
    if(!needsBatch)search=!!term&&indexed>0
    else if(!before&&term)search=true
   }
  }
  if(term&&(query||unavailable||!needsBatch))refresh()
  wake()
 }
 return {
  available:()=>enabled&&sources.size>0,
  keys(present){
   enabled=!!present
   generation++
   unavailable=false
   rounds=retryAt=0
   switchTo(0)
   wake()
   refresh()
  },
  saved(next){
   if(next.size===sources.size&&[...next].every(([id,info])=>sources.get(id)===info))return
   sources=next
   generation++
   hits=[]
   needsBatch=true
   search=!!term
   wake()
   if(term)refresh()
  },
  online(){retryAt=0;wake()},
  find(text,eligible=null){
   const next=text.length<=160?text.trim():''
   if(term!==next||scope?.length!==eligible?.length||eligible?.some((id,i)=>scope[i]!==id)){
    scope=eligible
    term=next
    due=Date.now()+450
    search=!!term
    hits=[]
    wake()
   }
   if(!enabled||!term||!sources.size)return {hits:[]}
   return {hits,model,unavailable,loading:search&&!unavailable}
  }
 }
}

function memoSemanticPhotos(result,scope,literal,images){
 if(!result.hits.length)return []
 const seen=new Set(literal.map(row=>row.p.file))
 const allowed=new Map()
 for(const n of scope)for(const p of images(n)){
  if(!seen.has(p.file)&&p.recognition?.glm)allowed.set(p.file,{n,p})
 }
 // Keep weak nearest neighbours out of empty searches. Cutoffs are local
 // heuristics per model, not confidence percentages.
 const ranked=result.hits.filter(h=>allowed.has(h.file)).sort((a,b)=>b.score-a.score)
 if(!ranked.length)return []
 const floor=Math.max(result.model===1 ? .62 : .48,ranked[0].score-.13)
 return ranked.filter(h=>h.score>=floor).slice(0,24).map(h=>allowed.get(h.file))
}
