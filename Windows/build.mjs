import {assets} from './prepare.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import * as PE from 'resedit'
import {createPackage} from '@electron/asar'
import {execFileSync} from 'node:child_process'

const require=createRequire(import.meta.url)
if (process.platform!=='win32'||process.arch!=='x64') throw Error('请在 Windows x64 上构建')
const root=path.dirname(fileURLToPath(import.meta.url))
const {name,productName,main,version}=require('./package.json')
const dist=path.dirname(require('electron'))
const output=path.resolve(root,'../.build')
const folder=path.join(output,'WorkNook-win-x64')
const staging=fs.mkdtempSync(path.join(output,'windows-package-'))
const app=path.join(staging,'app')
fs.mkdirSync(app)
fs.cpSync(assets,path.join(app,'assets'),{recursive:true})
for (const file of ['main','browser','policy','preload','vault','materials']) {
  fs.copyFileSync(path.join(root,file+'.cjs'),path.join(app,file+'.cjs'))
}
fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({name,productName,main,version}))
fs.mkdirSync(folder,{recursive:true})
for (const file of fs.readdirSync(dist)) {
  if (['electron.exe','resources'].includes(file)) continue
  fs.cpSync(path.join(dist,file),path.join(folder,file),{recursive:true})
}
fs.mkdirSync(path.join(folder,'resources'),{recursive:true})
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
console.log(binary)
execFileSync('tar.exe',['-a','-cf',folder+'.zip','-C',output,path.basename(folder)],{windowsHide:true})
console.log(folder+'.zip')
