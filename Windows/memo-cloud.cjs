'use strict'

const jobs='https://paddleocr.aistudio-app.com/api/v2/ocr/jobs'
const chat='https://api.siliconflow.cn/v1/chat/completions'
const glmChat='https://open.bigmodel.cn/api/paas/v4/chat/completions'
const imageModels={glm:'glm-4.6v-flash',siliconflow:'Qwen/Qwen3.5-4B',siliconflow35:'Qwen/Qwen3.5-35B-A3B'}
const services=['paddle',...Object.keys(imageModels)]
const keyFile='recognition-keys'
const validJob=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(id)
const validate=key=>{
  if(typeof key!=='string'||!/^[!-~]{1,4096}$/.test(key))throw Error('请检查密钥格式。')
}
class ServiceError extends Error {
  constructor(kind,code,status){
    super(kind)
    this.code=code
    this.status=status
  }
}
function checkResponse(status,json){
  const value=json?.code??json?.error?.code
  const code=(typeof value==='number'||typeof value==='string')&&/^[1-9][0-9]{0,5}$/.test(String(value))?Number(value):undefined
  const kind={401:'auth',1305:'busy',1113:'billing',1302:'rateLimit',12001:'quota',12002:'rateLimit'}[code]
  if(!kind&&!code&&status>=200&&status<300)return
  const httpError={401:'auth',402:'billing',403:'permission',404:'expired',410:'expired',
    400:'file',413:'file',422:'file',429:'restricted'}
  throw new ServiceError(kind||httpError[status]||'service',code,status)
}
async function send(url,key,body,limit=1024*1024,timeout=90000){
  const headers={}
  if(key)headers.Authorization='Bearer '+key
  if(typeof body==='string')headers['Content-Type']='application/json'
  let response
  try{
    response=await fetch(url,{method:body?'POST':'GET',body,headers,redirect:'error',signal:AbortSignal.timeout(timeout)})
  }catch{throw new ServiceError('network')}
  const chunks=[]
  let length=0
  try{
    if(response.body)for await(const chunk of response.body){
      length+=chunk.length
      if(length>limit)throw new ServiceError('file')
      chunks.push(chunk)
    }
  }catch(error){
    if(error instanceof ServiceError)throw error
    throw new ServiceError('network')
  }
  return {text:Buffer.concat(chunks).toString('utf8'),status:response.status}
}
async function request(url,key,body,timeout){
  const {text,status}=await send(url,key,body,undefined,timeout)
  let json
  try{json=JSON.parse(text)}catch{}
  checkResponse(status,json)
  if(!json||typeof json!=='object')throw new ServiceError('format')
  return json
}
async function poll(job,key){
  if(!validJob(job))throw new ServiceError('format')
  const {data}=await request(jobs+'/'+job,key)
  if(['pending','running'].includes(data?.state))return {job}
  if(data?.state!=='done'||!data.resultUrl?.jsonUrl)throw new ServiceError('expired')
  const url=new URL(data.resultUrl.jsonUrl)
  if(url.protocol!=='https:'||url.username||url.password||url.port||
    !/(^|\.)(bcebos|baidubce|aistudio-app|paddleocr|baidu|bdstatic)\.com$/.test(url.hostname))throw new ServiceError('format')
  // Do not forward the bearer token to the signed object-storage URL.
  const {text:raw,status}=await send(url,undefined,undefined,32*1024*1024)
  checkResponse(status)
  const pages=raw.trim().split('\n').filter(v=>v.trim()).flatMap(line=>JSON.parse(line).result.layoutParsingResults)
  if(!pages.length||pages.some(p=>typeof p?.markdown?.text!=='string'))throw new ServiceError('format')
  const text=pages.map(p=>p.markdown.text).join('\n').trim().slice(0,250000)
  return {text}
}
async function memoCloud(store,d){
  const keys=JSON.parse(store.read(keyFile)?.toString('utf8')??'{}')
  keys.siliconflow??=keys.siliconflow35
  delete keys.siliconflow35
  delete keys.imageModel
  if(d.value==='save'||d.value==='status'){
    if(d.value==='save'){
      if(d.useStoredGlm===true){
        if(!keys.glm)throw Error('请先填写智谱密钥')
        keys.glmEnabled='1'
      }
      for(const [s,key] of Object.entries(d.edits)){
        if(!['paddle','glm','siliconflow'].includes(s))throw Error('无效的识别服务')
        if(key==='')delete keys[s]
        else{validate(key);keys[s]=key}
        if(s==='glm'){
          if(key)keys.glmEnabled='1'
          else delete keys.glmEnabled
        }
      }
      store.write(keyFile,Buffer.from(JSON.stringify(keys)))
      if('siliconflow' in d.edits)store.vectors.last=null
    }
    return {paddle:!!keys.paddle,siliconflow:!!keys.siliconflow,
      glm:!!keys.glm&&keys.glmEnabled==='1',storedGlm:!!keys.glm}
  }
  if(d.value==='photoBatch'||d.value==='photoQuery'){
    const key=keys.siliconflow
    if(!key)return {error:'missing'}
    validate(key)
    try{
      return await store.vectors.perform(d,async input=>{
        const {data,model}=await request('https://api.siliconflow.cn/v1/embeddings',key,JSON.stringify({model:d.model,input}),15000)
        const now=JSON.parse(store.read(keyFile)?.toString('utf8')??'{}')
        if((now.siliconflow??now.siliconflow35)!==key)throw new ServiceError('missing')
        if((model!==undefined&&model!==d.model)||!Array.isArray(data)||data.length!==input.length)throw new ServiceError('format')
        const vectors=[]
        for(const row of data){
          const i=row?.index,values=row?.embedding
          if(!Number.isInteger(i)||i<0||i>=input.length||vectors[i]||!Array.isArray(values)||values.length!==1024||
              !values.every(Number.isFinite))throw new ServiceError('format')
          const floats=Float32Array.from(values)
          if(!floats.every(Number.isFinite)||!floats.some(v=>v!==0))throw new ServiceError('format')
          vectors[i]=Buffer.from(floats.buffer)
        }
        return vectors
      })
    }catch(error){return {error:error instanceof ServiceError?error.message:'storage'}}
  }
  const test=d.value==='test',s=d.service
  if(!services.includes(s)||(!test&&d.value!=='read'))throw Error('无效的识别请求')
  if(s==='siliconflow35'&&(test||d.fallback!==true))return {error:'permission'}
  if(!test&&s==='glm'&&keys.glmEnabled!=='1')return {error:'permission'}
  const key=test&&d.key||keys[s==='siliconflow35'?'siliconflow':s]
  if(!key)return {error:'missing'}
  validate(key)
  try{
    let bytes,ext='jpg'
    if(test){
      if(typeof d.sample!=='string'||d.sample.length>100000)return {error:'file'}
      bytes=Buffer.from(d.sample,'base64')
      if(bytes.subarray(0,4).toString('hex')!=='89504e47')return {error:'file'}
      ext='png'
    }else{
      const id=String(d.file).toUpperCase()
      if(d.pdf||!store.searchable.has(id))return {error:'file'}
      if(s==='paddle'&&d.job)return await poll(d.job,key)
      let image=store.desktop.nativeImage.createFromBuffer(store.image(id))
      const {width,height}=image.getSize(),limit=s==='paddle'?3000:1280
      if(Math.max(width,height)>limit)image=image.resize(width>=height?{width:limit}:{height:limit})
      bytes=image.toJPEG(92)
    }
    const type=ext==='png'?'image/png':'image/jpeg'
    if(s!=='paddle'){
      const content=[{type:'image_url',image_url:{url:'data:'+type+';base64,'+bytes.toString('base64')}},
        {type:'text',text:String(d.prompt||'').slice(0,1200)}]
      const result=await request(s==='glm'?glmChat:chat,key,JSON.stringify({
        model:imageModels[s],...(s==='glm'?{thinking:{type:'disabled'}}:{enable_thinking:false,temperature:0.2}),
        max_tokens:1024,messages:[{role:'user',content}]
      }))
      const reply=result.choices?.[0]?.message?.content
      if(!reply||typeof reply!=='string')return {error:'format'}
      return {content:reply}
    }
    return await submitPage(bytes,type,ext,key)
  }catch(e){
    if(e instanceof ServiceError){
      return {error:e.message,...(e.code&&{code:e.code}),...(e.status&&{status:e.status})}
    }
    return {error:e instanceof SyntaxError?'format':'file'}
  }
}
async function submitPage(bytes,type,ext,key){
    const body=new FormData()
    body.set('model','PaddleOCR-VL-1.8')
    body.set('file',new Blob([bytes],{type}),'input.'+ext)
    const job=(await request(jobs,key,body)).data?.jobId
    return validJob(job)?{job}:{error:'format'}
}
// Called only by the native file index with a validated, rendered scan.
async function documentPage(store,jpeg,job){
  const current=()=>JSON.parse(store.read(keyFile)?.toString('utf8')??'{}').paddle
  const key=current()
  if(!key)return {error:'missing'}
  try{
    validate(key)
    const result=job?await poll(job,key):await submitPage(jpeg,'image/jpeg','jpg',key)
    return current()===key?result:{error:'auth'}
  }catch(e){return {error:e instanceof ServiceError?e.message:'network'}}
}
module.exports={memoCloud,documentPage}
