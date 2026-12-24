import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import * as PE from 'resedit'
import {createPackage} from '@electron/asar'
import {execFileSync} from 'node:child_process'
import {buildStaticExit} from './static-exit-build.mjs'

const require=createRequire(import.meta.url)
if (process.platform!=='win32'||process.arch!=='x64') throw Error('请在 Windows x64 上构建')
const root=path.dirname(fileURLToPath(import.meta.url))
const {name,productName,main,version}=require('./package.json')
const output=path.resolve(root,'../.build')
const verification=process.argv.includes('--verification')
const release=process.argv.includes('--release')
const signing=process.env.WORKNOOK_SIGNING_CERT_THUMBPRINT?.replace(/\s+/g,'').toUpperCase()
if (release && verification) throw Error('正式发布不能使用验收模式')
if (signing && !/^[A-F0-9]{40}$/.test(signing)) throw Error('Windows 签名证书指纹无效')
const defaultOutput=release?'WorkNook-win-x64-'+version.replaceAll('.','-'):
  verification?'WorkNook-win-x64-verification':'WorkNook-win-x64'
const outputName=process.argv.find(arg=>arg.startsWith('--output-name='))?.slice(14)||
  defaultOutput
if (!/^WorkNook-win-x64(?:-[a-z0-9-]+)?$/.test(outputName)) throw Error('构建输出目录名称无效')
const folder=path.join(output,outputName)
if (signing && fs.existsSync(folder)) throw Error('签名发布请使用新的输出目录，避免旧文件混入目录清单')
const {assets}=await import('./prepare.mjs')
const staticExit=await buildStaticExit()
const dist=path.dirname(require('electron'))
const staging=fs.mkdtempSync(path.join(output,'windows-package-'))
const app=path.join(staging,'app')
fs.mkdirSync(app)
fs.cpSync(assets,path.join(app,'assets'),{recursive:true,filter:source=>path.basename(source)!=='MaterialPicker.exe'})
for (const file of ['main','browser','policy','preload','vault','memo','memo-cloud','memo-file-parser','memo-file-db','memo-vectors','memo-ocr','memo-export','memo-document','materials','authenticator','connections','update','static-exit']) {
  fs.copyFileSync(path.join(root,file+'.cjs'),path.join(app,file+'.cjs'))
}
for (const [location,metadata] of Object.entries(require('./package-lock.json').packages)) {
  if (location==='node_modules/@hyzyla/pdfium') {
    for (const part of ['package.json','LICENSE.md','THIRD_PARTY_NOTICES.md','dist/index.cjs','dist/pdfium.wasm'])
      fs.cpSync(path.join(root,location,part),path.join(app,location,part))
    continue
  }
  if (location && !metadata.dev && !location.startsWith("node_modules/sqlite-vec")) fs.cpSync(path.join(root,location),path.join(app,location),{recursive:true})
}
fs.mkdirSync(path.join(app,'tests'))
fs.copyFileSync(path.join(root,'tests/interactive.cjs'),path.join(app,'tests/interactive.cjs'))
fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({name,productName,main,version,...(verification?{verification:true}:{})}))
fs.mkdirSync(folder,{recursive:true})
for (const file of fs.readdirSync(dist)) {
  if (['electron.exe','resources'].includes(file)) continue
  fs.cpSync(path.join(dist,file),path.join(folder,file),{recursive:true})
}
fs.mkdirSync(path.join(folder,'resources'),{recursive:true})
// SQLite loads native extensions from disk, outside of the ASAR.
fs.copyFileSync(require('sqlite-vec').getLoadablePath(),path.join(folder,'resources/vec0.dll'))
fs.copyFileSync(path.join(root,'memo-sqlite-vec-LICENSE'),path.join(folder,'resources/memo-sqlite-vec-LICENSE'))
fs.copyFileSync(path.join(assets,'MaterialPicker.exe'),path.join(folder,'resources/MaterialPicker.exe'))
const exitResources=path.join(folder,'resources/static-exit')
fs.mkdirSync(path.join(exitResources,'geodata'),{recursive:true})
for (const file of ['WorkNookStaticExit.exe','mihomo.exe','geodata/geosite.dat','geodata/Country.mmdb'])
  fs.copyFileSync(path.join(staticExit,file),path.join(exitResources,file))
const exitNotices=path.join(exitResources,'notices')
fs.mkdirSync(exitNotices,{recursive:true})
for (const file of fs.readdirSync(path.join(staticExit,'notices'))) {
  const dest=path.join(exitNotices,file)
  if (fs.existsSync(dest)) fs.chmodSync(dest,0o666)
  fs.copyFileSync(path.join(staticExit,'notices',file),dest)
}
await createPackage(app,path.join(folder,'resources/app.asar'))
fs.rmSync(staging,{recursive:true})
const exe=PE.NtExecutable.from(fs.readFileSync(path.join(dist,'electron.exe')),{ignoreCert:true})
const res=PE.NtExecutableResource.from(exe)
const icon=PE.Data.IconFile.from(fs.readFileSync(path.join(assets,'icon.ico')))
const group=PE.Resource.IconGroupEntry.fromEntries(res.entries)[0]
PE.Resource.IconGroupEntry.replaceIconsForResource(res.entries,group.id,group.lang,icon.icons.map(i=>i.data))
for (const vi of PE.Resource.VersionInfo.fromEntries(res.entries)) {
  vi.setFileVersion(...version.split('.').map(Number),0,1033)
  vi.setProductVersion(...version.split('.').map(Number),0,1033)
  vi.setStringValues({lang:1033,codepage:1200},{FileDescription:productName,ProductName:productName,
    OriginalFilename:'WorkNook.exe',InternalName:productName,CompanyName:productName})
  vi.outputToResourceEntries(res.entries)
}
res.outputResource(exe)
const binary=path.join(folder,'WorkNook.exe')
fs.writeFileSync(binary,Buffer.from(exe.generate()))
if (signing) {
  const kits=path.join(process.env['ProgramFiles(x86)'],'Windows Kits/10/bin')
  const candidate=fs.existsSync(kits)?fs.readdirSync(kits).filter(name=>/^\d/.test(name)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true})).map(name=>path.join(kits,name,'x64/signtool.exe')).find(file=>fs.existsSync(file)):null
  const signTool=process.env.WORKNOOK_SIGNTOOL||candidate
  if (!signTool) throw Error('找不到 Windows SDK SignTool')
  const sign=file=>execFileSync(signTool,['sign','/sha1',signing,'/fd','SHA256',
    ...(process.env.WORKNOOK_TIMESTAMP_URL?['/tr',process.env.WORKNOOK_TIMESTAMP_URL,'/td','SHA256']:[]),file],{windowsHide:true,stdio:'inherit'})
  sign(binary)
  sign(path.join(folder,'resources','MaterialPicker.exe'))
  sign(path.join(folder,'resources','static-exit','WorkNookStaticExit.exe'))
  const catalog=path.join(output,'.WorkNook-'+path.basename(folder)+'.cat')
  if (fs.existsSync(catalog)) throw Error('签名目录已存在，请先核对构建产物')
  const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
    '$ErrorActionPreference="Stop";[Console]::InputEncoding=New-Object Text.UTF8Encoding($false);$d=[Console]::In.ReadToEnd()|ConvertFrom-Json; New-FileCatalog -Path $d.folder -CatalogFilePath $d.catalog -CatalogVersion 2.0|Out-Null'],
    {windowsHide:true,input:JSON.stringify({folder,catalog})})
  sign(catalog)
  fs.renameSync(catalog,path.join(folder,'WorkNook.cat'))
  const {verifyCatalog}=require('./update.cjs')
  await verifyCatalog(folder,signing)
}
console.log(binary)
execFileSync('tar.exe',['-a','-cf',folder+'.zip','-C',output,path.basename(folder)],{windowsHide:true})
console.log(folder+'.zip')
