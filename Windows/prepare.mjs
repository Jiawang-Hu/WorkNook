import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {Resvg} from '@resvg/resvg-js'
import {execFileSync} from 'node:child_process'

const here=path.dirname(fileURLToPath(import.meta.url))
export const assets=path.resolve(here,'../.build/windows-assets')
const read=name=>fs.readFileSync(path.join(here,name),'utf8').replaceAll('\r\n','\n')
const write=(name,value)=>fs.writeFileSync(path.join(assets,name),value)
fs.mkdirSync(assets,{recursive:true})
for (const name of fs.readdirSync(path.join(here,'../UI'))) {
  const file='../UI/'+name
  if (/\.(svg|png)$/.test(name)) fs.copyFileSync(path.join(here,file),path.join(assets,name))
  else {
    let source=read(file).replaceAll('⌘','Ctrl+').replaceAll('废纸篓','回收站')
    if (name==='index.html') source=source.replace('</head>',
      '<link rel="stylesheet" href="windows.css"><script defer src="renderer.js"></script></head>')
    if (name==='projects.js') source=source.replace(
      '${projectChildren(r).length?materialTreePanel(r.id)',
      '${!projectParent(r)&&projectChildren(r).length?materialTreePanel(r.id)')
    if (name==='materials.js') source=source.replace('!event.metaKey','!event.ctrlKey')
    if (name==='authenticator.js') source=source.replace('e.metaKey&&','e.ctrlKey&&')
    write(name,source)
  }
}
for (const name of ['renderer.js','windows.css','suggestion.cjs','suggestion.html','page-preload.cjs','update-progress.html','update-progress.cjs']) write(name,read(name))

// Windows' Explorer dialog needs a custom in-dialog selection button to
// accept files and folders in the same selection. Build with the inbox .NET compiler.
const compiler=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
execFileSync(compiler,['/nologo','/target:exe','/platform:x64','/optimize+','/codepage:65001',
  '/reference:System.Web.Extensions.dll','/reference:System.Windows.Forms.dll','/out:'+path.join(assets,'MaterialPicker.exe'),path.join(here,'MaterialPicker.cs'),
  path.join(here,'ShellAssociations.cs'),path.join(here,'UpdateInstaller.cs'),path.join(here,'NetworkWatcher.cs')],{windowsHide:true,stdio:'inherit'})

// Reuse the Mac login policy scripts in Electron's isolated preload context.
const remember=read('../Sources/RememberLogin.swift').split('return #"""')[1].split('"""#')[0]
  .replace(/if \(!.*\.includes\(location.origin\)\) return/,'')
const outlook=read('../Sources/OutlookAdRules.swift')
const notice=outlook.split('WKUserScript(source:#"""')[1].split('"""#')[0]
const slots=outlook.split('let slots = [')[1].split('\n    ]')[0]
const selectors=Array.from(slots.matchAll(/#"{1,3}([\s\S]*?)"{1,3}#/g),m=>m[1])
const shared=[
  'const recognize='+read('../UI/login-fields.js'),
  'const captureMailInput='+read('../UI/mail-login-input.js'),
  'const watchLogin='+read('../UI/login-focus.js'),
  'const qqLogin='+read('../UI/qq-mail.js'),
  'const passkeys='+JSON.stringify(read('../UI/passkey-suggestions.js')),
  'const rememberLogin=()=>{'+remember+'}',
  'const hideAdNotice=()=>{'+notice+'}',
  'const outlookCSS='+JSON.stringify(selectors.join(',')+'{display:none!important}'),
  read('mail-preload.js')
].join(';\n')
for (const type of ['builtin','custom']) {
  write(type+'.cjs',"'use strict';\n"+shared)
}

// Use the repository's original sidebar mark for the executable and tray.
const logo=read('../UI/icons.js').match(/const brandLogo=.([\s\S]*?<\/svg>)/)[1]
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 48 48">'+
  '<defs><linearGradient id="base" x2=".4" y2="1"><stop stop-color="#042a5a"/><stop offset="1" stop-color="#244794"/></linearGradient></defs>'+
  '<rect width="48" height="48" rx="11" fill="url(#base)"/>'+logo.replace('<svg ','<svg x="6" y="6" ')+'</svg>'
const sizes=[16,24,32,48,64,128,256]
const header=Buffer.alloc(6+16*sizes.length)
header.writeUInt16LE(1,2)
header.writeUInt16LE(sizes.length,4)
let offset=header.length
const images=sizes.map((size,i)=>{
  const png=new Resvg(svg,{fitTo:{mode:'width',value:size}}).render().asPng()
  const pos=6+16*i
  header[pos]=header[pos+1]=size%256
  header.writeUInt16LE(1,pos+4)
  header.writeUInt16LE(32,pos+6)
  header.writeUInt32LE(png.length,pos+8)
  header.writeUInt32LE(offset,pos+12)
  offset+=png.length
  if (size===256) write('icon.png',png)
  return png
})
write('icon.ico',Buffer.concat([header,...images]))
