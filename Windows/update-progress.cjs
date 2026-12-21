'use strict'
const {ipcRenderer}=require('electron')
window.addEventListener('DOMContentLoaded',()=>{
  const label=document.getElementById('status'),bar=document.getElementById('progress'),cancel=document.getElementById('cancel')
  ipcRenderer.on('update-status',(_,status)=>{
    label.textContent=status.message
    if (Number.isFinite(status.progress)) bar.value=status.progress*100
    else bar.removeAttribute('value')
    cancel.disabled=!!status.finalizing
  })
  cancel.onclick=()=>ipcRenderer.send('update-cancel')
})
