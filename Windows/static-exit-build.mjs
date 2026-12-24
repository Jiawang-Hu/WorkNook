import fs from 'node:fs/promises'
import path from 'node:path'
import {execFile,execFileSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {compileWindowsCore} from './tun-core-build.mjs'
import staticExit from './static-exit.cjs'

const script=fileURLToPath(import.meta.url)
const root=path.resolve(path.dirname(script),'..')
const source=path.join(root,'StaticExit')
const {coreVersion,coreHash}=staticExit
const project='https://github.com/MetaCubeX/mihomo'
const geoRevision='16a61e77b8ecf0d8e28893ad2c74f91bd96654cb'
const geoProject='zhilideng/static-exit-manager'
const raw=(repo,file,ref)=>`https://raw.githubusercontent.com/${repo}/${ref}/${file}`
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')

async function asset(file,url,expected) {
  const cached=await fs.readFile(file).catch(()=>null)
  if (cached && digest(cached)===expected) return file
  const temp=file+'.'+randomUUID()+'.tmp'
  try {
    const powershell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
    await new Promise((resolve,reject)=>{
      const child=execFile(powershell,['-NoProfile','-NonInteractive','-Command',
        '$ErrorActionPreference="Stop"; [Console]::InputEncoding=New-Object Text.UTF8Encoding($false); ' +
        '$d=[Console]::In.ReadToEnd()|ConvertFrom-Json; ' +
        '[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; ' +
        'Invoke-WebRequest -UseBasicParsing -Uri $d.url -OutFile $d.file -TimeoutSec 120'],
      {windowsHide:true,timeout:125000},error=>error?reject(error):resolve())
      child.stdin.on('error',reject)
      child.stdin.end(JSON.stringify({url,file:temp}))
    })
    if (digest(await fs.readFile(temp))!==expected) throw Error(`${path.basename(file)} 的 SHA-256 校验失败`)
    await fs.rename(temp,file)
    return file
  } finally { await fs.rm(temp,{force:true}) }
}

export async function buildStaticExit() {
  const goBin=process.env.WORKNOOK_GO || 'go'
  const go=(...args)=>execFileSync(goBin,args,{cwd:source,encoding:'utf8',windowsHide:true,
    env:{...process.env,CGO_ENABLED:'0',GOOS:'windows',GOARCH:'amd64'}}).trim()
  const folder=path.join(root,'.build','windows','amd64')
  const cache=path.join(root,'.build','mihomo',coreVersion)
  const geo=path.join(folder,'geodata'),notices=path.join(folder,'notices')
  await Promise.all([cache,geo,notices].map(dir=>fs.mkdir(dir,{recursive:true})))
  try { go('build','-trimpath','-o',path.join(folder,'WorkNookStaticExit.exe'),'.') }
  catch (error) {
    if (error.code==='ENOENT') throw Error('找不到 Go。请安装 Go 1.24 或更新版本，或用 WORKNOOK_GO 指定 go.exe。')
    throw error
  }
  const config=await fs.readFile(path.join(source,'tun_config.go'),'utf8')
  const worker=await fs.readFile(path.join(source,'tun_worker.go'),'utf8')
  if (!config.includes(`const tunVersion = "${coreVersion}"`) || !worker.match(/"windows\/amd64":\s*"([0-9a-f]{64})"/)?.includes(coreHash))
    throw Error('Windows 打包使用的 Mihomo 版本或校验值与 Go 组件不一致')
  const geoHashes=await fs.readFile(path.join(source,'geodata.go'),'utf8')
  const [patched,license]=await Promise.all([
    compileWindowsCore(cache),
    asset(path.join(cache,'LICENSE'),raw('MetaCubeX/mihomo','LICENSE',coreVersion),
      '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986'),
    ...['geosite.dat','Country.mmdb'].map(name=>{
      const expected=[...geoHashes.matchAll(/"([\w.]+)":\s*"([0-9a-f]{64})"/g)].find(match=>match[1]===name)?.[2]
      if (!expected) throw Error(`缺少 ${name} 的校验值`)
      return asset(path.join(geo,name),raw(geoProject,`vendor/geodata/${name}`,geoRevision),expected)
    })
  ])
  const core=patched.binary
  if (digest(core)!==coreHash) throw Error('Mihomo EXE 的 SHA-256 校验失败')
  await fs.writeFile(path.join(folder,'mihomo.exe'),core)
  const goroot=go('env','GOROOT')
  const yaml=go('list','-m','-f','{{.Dir}}','go.yaml.in/yaml/v3')
  const sys=go('list','-m','-f','{{.Dir}}','golang.org/x/sys')
  const noticeFiles={
    'Mihomo-LICENSE':license,'Go-LICENSE':path.join(goroot,'LICENSE'),'Go-PATENTS':path.join(goroot,'PATENTS'),
    'Go-sys-LICENSE':path.join(sys,'LICENSE'),'Go-sys-PATENTS':path.join(sys,'PATENTS'),
    'YAML-LICENSE':path.join(yaml,'LICENSE'),'YAML-NOTICE':path.join(yaml,'NOTICE')
  }
  await Promise.all([
    ...Object.entries(noticeFiles).map(async([name,file])=>{
      // Go's module cache marks its files read-only on Windows.
      const dest=path.join(notices,name)
      await fs.chmod(dest,0o666).catch(error=>{if(error.code!=='ENOENT')throw error})
      await fs.writeFile(dest,await fs.readFile(file))
    }),
    fs.writeFile(path.join(notices,'sing-tun-LICENSE'),patched.license),
    ...['tun-core-build.mjs','tun-idle.go.in','tun-channel.go.in'].map(file=>fs.copyFile(path.join(root,'Windows',file),path.join(notices,file))),
    fs.writeFile(path.join(notices,'Mihomo-SOURCE.txt'),`Mihomo ${coreVersion}-worknook (Windows adapter reuse)\nGo 1.27.5, see tun-core-build.mjs and tun-idle.go.in.\nhttps://github.com/MetaCubeX/sing-tun/tree/v0.4.30\n${project}/tree/${coreVersion}\nhttps://github.com/${geoProject}/tree/${geoRevision}/vendor/geodata\n`)
  ])
  return folder
}

if (process.argv[1] && path.resolve(process.argv[1])===script) await buildStaticExit()
