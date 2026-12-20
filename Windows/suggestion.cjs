'use strict'
const {ipcRenderer}=require('electron')
ipcRenderer.on('label',(_,name,site)=>{
  document.querySelector('strong').textContent=name
  document.querySelector('small').textContent='WorkNook · '+site
})
document.addEventListener('click',e=>{if (e.isTrusted) ipcRenderer.send('accept')})
