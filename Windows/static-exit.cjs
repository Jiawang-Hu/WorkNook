'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {spawn}=require('node:child_process')
const {createHash}=require('node:crypto')

const coreVersion='v1.19.35'
const coreHash='b20433f22a8af3d4574524194827acf34c64b9ed1b7f1f8d14188d35b68f9687'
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
  normalizeBypass:{bypass:'string',apps:'apps'},startLatency:strings('text relay subscriptionID'),latency:strings('text relay'),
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
  constructor(exe,args) {
    const child=this.child=spawn(exe,args,{windowsHide:true,stdio:['pipe','pipe','ignore']})
    this.done=new Promise(resolve=>{
      child.once('exit',resolve)
      child.once('error',resolve)
    })
    let chunks=[],size=0
    child.stdout.on('data',chunk=>{
      if (this.stopping) return
      const newline=chunk.indexOf(10)
      const line=newline<0?chunk:chunk.subarray(0,newline)
      size+=line.length
      if (size>=maxMessage || (newline>=0 && newline!==chunk.length-1) || !this.pending) return this.retire()
      chunks.push(line)
      if (newline<0) return
      let reply
      try { reply=JSON.parse(Buffer.concat(chunks,size).toString('utf8')) } catch { return this.retire() }
      if (!object(reply) || (typeof reply.error!=='string' && !own(reply,'result'))) return this.retire()
      size=0;chunks=[]
      const {resolve,reject,timer}=this.pending
      this.pending=null
      clearTimeout(timer)
      if (reply.error) reject(Error(reply.error))
      else resolve(reply.result)
    })
    child.stdout.on('error',()=>this.retire())
    child.stdout.on('end',()=>this.retire())
    child.stdin.on('error',()=>this.retire())
    this.done.then(()=>this.retire())
  }
  async request(req) {
    if (this.stopping || this.pending) throw Error(unavailable)
    const line=JSON.stringify(req)+'\n'
    if (Buffer.byteLength(line)>=maxMessage) throw Error('静态出口请求超过 64 MB。')
    const budget=['latency','connect','installNetworkService'].includes(req.action)?165000:75000
    return new Promise((resolve,reject)=>{
      this.pending={action:req.action,resolve,reject,timer:setTimeout(()=>this.retire(),budget)}
      this.child.stdin.write(line,'utf8',error=>{if(error)this.retire()})
    })
  }
  cancelConnect() {
    if (!this.stopping && this.pending?.action==='connect') {
      this.child.stdin.write('{"action":"cancelConnect"}\n','utf8',error=>{if(error)this.retire()})
    }
  }
  retire() {
    if (this.stopping) return this.stopping
    const pending=this.pending
    this.pending=null
    clearTimeout(pending?.timer)
    // EOF cancels a request and lets Go release the tunnel and restore settings.
    this.child.stdin.end()
    const kill=setTimeout(()=>this.child.kill(),55000)
    kill.unref()
    this.stopping=this.done.finally(()=>clearTimeout(kill))
    pending?.reject(Error(unavailable))
    return this.stopping
  }
}

class StaticExit {
  constructor({resources,userData,dialog,win}) {
    Object.assign(this,{resources,dialog,win,root:path.join(userData,'StaticExit'),queue:Promise.resolve()})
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
    await this.process.request({action:'recoverSettings'})
    return this.process
  }
  publicStatus(status) {
    const {proxy,...info}=status
    return {...info,coreReady:this.coreReady,serviceInstalled:info.serviceInstalled??null}
  }
  handle(data) {
    const action=data.value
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
      const backend=await this.backend()
      if (requiresCore.has(action)&&!this.coreReady) throw Error('内置 Mihomo 不可用，请重新安装 WorkNook。')
      const result=await backend.request(req)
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

module.exports={StaticExit,coreHash,coreVersion}
