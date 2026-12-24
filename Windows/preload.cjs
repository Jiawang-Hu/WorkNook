'use strict'
const {contextBridge,ipcRenderer,webUtils}=require('electron')

async function request(data) {
  const {result,error}=await ipcRenderer.invoke('workspace',data)
  if (error) throw Error(error)
  return result
}

// Only the packaged workspace gets this bridge. No generic IPC or path API.
contextBridge.exposeInMainWorld('worknookDesktop',{request})
contextBridge.exposeInMainWorld('webkit',{messageHandlers:{desktop:{
  postMessage:request,
  onCommand:callback=>{ ipcRenderer.on('command',(_,cmd,data)=>callback(cmd,data)) },
  drag:(root,owner,ids)=>ipcRenderer.send('drag-files',root,owner,ids)
}}})
document.addEventListener('drop',e=>{
  e.preventDefault()
  if (e.target.id==='memoHost') return
  if (!e.isTrusted || !e.dataTransfer.files.length) return
  const files=Array.from(e.dataTransfer.files,f=>webUtils.getPathForFile(f)).filter(Boolean)
  const allowed=e.dataTransfer.effectAllowed
  ipcRenderer.send('drop-files',{paths:files,move:!e.ctrlKey && ['all','move','copyMove','linkMove','uninitialized'].includes(allowed)})
},true)
