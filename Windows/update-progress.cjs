'use strict'
const {ipcRenderer}=require('electron')
window.addEventListener('DOMContentLoaded',()=>{
  const get=id=>document.getElementById(id)
  const heading=get('heading'),version=get('version'),detail=get('detail'),transfer=get('transfer')
  const label=get('status'),bar=get('progress'),primary=get('primary'),secondary=get('secondary')
  const text=(element,value='')=>{if (element.textContent!==value) element.textContent=value}
  ipcRenderer.on('update-status',(_,view)=>{
    const initial=primary.hidden && secondary.hidden
    text(heading,view.title)
    text(version,'当前版本 v'+view.current)
    text(detail,view.detail)
    detail.hidden=!view.detail
    transfer.hidden=!view.busy
    text(label,view.message)
    if (Number.isFinite(view.progress)) bar.value=view.progress*100
    else bar.removeAttribute('value')
    text(primary,view.primary)
    text(secondary,view.secondary)
    primary.hidden=!view.primary
    secondary.hidden=!view.secondary
    secondary.disabled=!!view.finalizing
    if (initial && !primary.hidden) primary.focus()
    else if (view.busy && document.activeElement===document.body && !secondary.disabled) secondary.focus()
  })
  primary.onclick=()=>ipcRenderer.send('update-primary')
  secondary.onclick=()=>ipcRenderer.send('update-dismiss')
  document.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !secondary.disabled) ipcRenderer.send('update-dismiss')
  })
})
