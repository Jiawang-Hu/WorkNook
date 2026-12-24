'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {spawn}=require('node:child_process')
const {createHash}=require('node:crypto')

const coreVersion='v1.19.35'
const coreHash='a111eb918773c9eb31b61e7480520d033b4059dcb452bf42f566464746527cd6'
const maxDocument=16*1024*1024
const maxMessage=64*1024*1024
const unavailable='静态出口组件通信中断，请重试。'
const own=(obj,key)=>Object.hasOwn(obj,key)
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const strings=keys=>Object.fromEntries(keys.split(' ').map(key=>[key,'string']))
const route={...strings('text relay bypass'),exit:'exit',chinaDirect:'boolean',followTimezone:'boolean',apps:'apps'}
const operations={
  status:{},installNetworkService:{},subscription:strings('url filename text'),subscriptionUsage:strings('url'),importVerge:{files:'files'},
  csv:{text:'string'},validateExit:{exit:'exit'},validateBypass:{bypass:'string',apps:'apps'},
  normalizeBypass:{bypass:'string',apps:'apps'},startLatency:{...strings('text relay subscriptionID'),stream:'boolean'},latency:strings('text relay'),
  startSelectionLatency:strings('text subscriptionID'),
  latencyResult:{},cancelLatency:{},prewarm:route,connect:route,verify:{},disconnect:{},
  timezone:{enabled:'boolean'},chromeLanguage:{enabled:'boolean'}
}
const exitFields={...strings('protocol name server username password expected expires'),port:'number'}
const statusActions=new Set(['status','installNetworkService','connect','verify','disconnect','timezone','chromeLanguage'])
const requiresCore=new Set(['installNetworkService','connect','latency','startLatency','startSelectionLatency'])

function fields(input,schema) {
  if (!object(input)) throw Error('静态出口请求格式无效。')
  const result={}
  for (const [key,type] of Object.entries(schema)) {
    if (!own(input,key) || input[key]===undefined) continue
    const value=input[key]
    if (type==='exit' && value===null) continue
    if (type==='exit') result[key]=fields(value,exitFields)
    else if (type==='apps' && Array.isArray(value) && value.length<=500 && value.every(item=>typeof item==='string')) result[key]=value
    else if (type==='files' && object(value)) {
      let bytes=0
      for (const content of Object.values(value)) {
        if (typeof content!=='string') throw Error('迁移文件格式无效。')
        bytes+=Buffer.byteLength(content)
        if (bytes>maxDocument) throw Error('迁移文件超过 16 MB。')
      }
      result[key]=value
    } else if (typeof value===type && (type!=='number'||Number.isSafeInteger(value))) {
      if (type==='string' && Buffer.byteLength(value)>maxDocument) throw Error('静态出口资料超过 16 MB。')
      result[key]=value
    } else throw Error('静态出口请求格式无效。')
  }
  return result
}

const validExe=file=>typeof file==='string' && path.isAbsolute(file) && /\.exe$/i.test(file)

async function approvedCore(file) {
  if (!validExe(file)) return false
  try {
    const info=await fs.stat(file)
    return info.isFile() && info.size<=96*1024*1024 &&
      createHash('sha256').update(await fs.readFile(file)).digest('hex')===coreHash
  } catch { return false }
}

class StaticExitProcess {
  constructor(exe,args,launch=spawn) {
    const child=this.child=launch(exe,args,{windowsHide:true,stdio:['pipe','pipe','ignore']})
    this.done=new Promise(resolve=>{
      child.once('exit',resolve)
      child.once('error',resolve)
    })
    this.pending=new Map()
    this.sequence=0
    let chunks=[],size=0
    child.stdout.on('data',chunk=>{
      while (chunk.length && !this.stopping) {
        const newline=chunk.indexOf(10)
        const part=newline<0?chunk:chunk.subarray(0,newline)
        size+=part.length
        if (size>=maxMessage) return this.retire()
        chunks.push(part)
        if (newline<0) return
        let reply
        try { reply=JSON.parse(Buffer.concat(chunks,size).toString('utf8')) } catch { return this.retire() }
        if (!object(reply) || (typeof reply.error!=='string' && !own(reply,'result'))) return this.retire()
        chunk=chunk.subarray(newline+1)
        chunks=[];size=0
        if(reply.stream){
          if(reply.stream===this.stream){
            if(reply.error||!reply.result?.pending)this.stream=0
            this.event?.('exitDelay',reply)
          }
          continue
        }
        const record=this.pending.get(reply.seq)
        if (!record) return this.retire()
        if(record.action==='disconnect'&&reply.result?.forwardingStopped){this.event?.('exitStopped',{});continue}
        if(reply.result?.stream&&![...this.pending.values()].some(r=>r.action==='disconnect'))this.stream=reply.result.stream
        this.pending.delete(reply.seq)
        clearTimeout(record.timer)
        if (reply.error) record.reject(Error(reply.error))
        else record.resolve(reply.result)
      }
    })
    child.stdout.on('error',()=>this.retire())
    child.stdout.on('end',()=>this.retire())
    child.stdin.on('error',()=>this.retire())
    this.done.then(()=>this.retire())
  }
  async request(req) {
    if (this.stopping || (this.pending.size && req.action!=='disconnect')) throw Error(unavailable)
    if(['disconnect','cancelLatency','connect','startSelectionLatency','startLatency'].includes(req.action))this.stream=0
    const seq=++this.sequence
    const line=JSON.stringify({...req,seq})+'\n'
    if (Buffer.byteLength(line)>=maxMessage) throw Error('静态出口请求超过 64 MB。')
    const budget=['latency','connect','installNetworkService'].includes(req.action)?165000:75000
    return new Promise((resolve,reject)=>{
      this.pending.set(seq,{action:req.action,resolve,reject,timer:setTimeout(()=>this.retire(),budget)})
      this.child.stdin.write(line,'utf8',error=>{if(error)this.retire()})
    })
  }
  cancelConnect() {
    if (!this.stopping && [...this.pending.values()].some(r=>r.action==='connect')) {
      this.child.stdin.write('{"action":"cancelConnect"}\n','utf8',error=>{if(error)this.retire()})
    }
  }
  retire() {
    if (this.stopping) return this.stopping
    if(this.stream)this.event?.('exitDelay',{stream:this.stream,error:unavailable})
    const pending=[...this.pending.values()]
    this.pending.clear()
    // EOF cancels a request and lets Go release the tunnel and restore settings.
    this.child.stdin.end()
    const kill=setTimeout(()=>this.child.kill(),55000)
    kill.unref()
    this.stopping=this.done.finally(()=>clearTimeout(kill))
    for(const item of pending){clearTimeout(item.timer);item.reject(Error(unavailable))}
    return this.stopping
  }
}

class StaticExit {
  constructor({resources,userData,dialog,win}) {
    Object.assign(this,{resources,dialog,win,root:path.join(userData,'StaticExit'),queue:Promise.resolve(),generation:0})
  }
  enqueue(task) {
    const result=this.queue.then(()=>{
      if (this.closing) throw Error('静态出口正在关闭。')
      return task()
    })
    this.queue=result.catch(()=>{})
    return result
  }
  recover() { return this.enqueue(()=>this.backend()).catch(()=>{}) }
  async backend() {
    if (this.closing) throw Error('静态出口正在关闭。')
    if (this.process?.stopping) {
      await this.process.stopping
      this.process=null
      if (this.closing) throw Error('静态出口正在关闭。')
    }
    if (this.process) return this.process
    const exe=path.join(this.resources,'WorkNookStaticExit.exe')
    try { await fs.access(exe) } catch { throw Error('缺少静态出口组件，请重新构建或安装 WorkNook。') }
    const bundled=path.join(this.resources,'mihomo.exe')
    const coreReady=await approvedCore(bundled)
    const args=['-cache',path.join(this.root,'cache'),'-state',path.join(this.root,'state')]
    if (coreReady) args.push('-core',bundled)
    if (this.closing) throw Error('静态出口正在关闭。')
    this.coreReady=coreReady
    this.process=new StaticExitProcess(exe,args)
    this.process.event=(name,data)=>{
      const target=this.win?.webContents
      if(target&&!target.isDestroyed())target.send('command',name,data)
    }
    await this.process.request({action:'recoverSettings'})
    return this.process
  }
  publicStatus(status) {
    const {proxy,...info}=status
    return {...info,coreReady:this.coreReady,serviceInstalled:info.serviceInstalled??null}
  }
  disconnect() {
    if(this.disconnection)return this.disconnection
    ++this.generation
    // Bypass the normal Promise queue, including modal dialogs and slow
    // checks. The Go reader cancels the in-flight operation before dispatch.
    const stop=async backend=>this.publicStatus(await backend.request({action:'disconnect'}))
    const result=this.process&&!this.process.stopping?stop(this.process):this.enqueue(async()=>stop(await this.backend()))
    this.disconnection=result.finally(()=>{this.disconnection=null})
    return this.disconnection
  }
  handle(data) {
    const action=data.value
    if(action==='disconnect')return this.disconnect()
    const generation=this.generation
    if (action==='cancelConnect') {this.process?.cancelConnect();return true}
    if (action==='chooseBypassApplication') return this.enqueue(async()=>{
      const choice=await this.dialog.showOpenDialog(this.win,{title:'选择直连应用',properties:['openFile','multiSelections'],
        filters:[{name:'Windows 应用程序',extensions:['exe']}]})
      return choice.canceled?{}:{paths:choice.filePaths.filter(validExe)}
    })
    if (typeof action!=='string'||!own(operations,action)) throw Error('无效的静态出口操作。')
    const req={action,...fields(data,operations[action])}
    if (action==='connect'||action==='prewarm') req.system=true
    return this.enqueue(async()=>{
      if(generation!==this.generation)throw Error('操作已被断开请求取消。')
      if(this.disconnection)await this.disconnection
      const backend=await this.backend()
      if(generation!==this.generation)throw Error('操作已被断开请求取消。')
      if (requiresCore.has(action)&&!this.coreReady) throw Error('内置 Mihomo 不可用，请重新安装 WorkNook。')
      const result=await backend.request(req)
      if(generation!==this.generation)throw Error('操作已被断开请求取消。')
      if (action==='connect'&&(result?.state!=='connected'||result.system!==true||result.dns!==true)) {
        void backend.retire()
        throw Error('系统出口和 DNS 接管尚未通过校验。')
      }
      return statusActions.has(action)?this.publicStatus(result):result
    })
  }
  async close() {
    this.closing=true
    await this.process?.retire()
    await this.queue
    this.process=null
  }
  reopen() { this.closing=false; return this.recover() }
}

module.exports={StaticExit,StaticExitProcess,coreHash,coreVersion}
