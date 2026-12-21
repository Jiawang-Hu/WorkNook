'use strict'
const {ipcRenderer}=require('electron')
let offerID,primaryAction
ipcRenderer.on('label',(_,name,site,id,available,hasPassword)=>{
  offerID=id
  primaryAction=available?'fillLogin':'prepareLogin'
  document.querySelector('strong').textContent=available?name:'添加账号和密码'
  document.querySelector('small').textContent=available?(hasPassword?'账号和密码 · WorkNook':'邮箱账号 · WorkNook'):'在本机加密保存并填入登录页'
  document.querySelector('#edit').hidden=!available
  document.querySelectorAll('button').forEach(button=>button.classList.remove('highlighted'))
})
ipcRenderer.on('highlight',(_,index)=>document.querySelectorAll('button').forEach((button,i)=>button.classList.toggle('highlighted',i===index)))
document.addEventListener('click',e=>{
  const button=e.target.closest('button')
  if (e.isTrusted && offerID && button) ipcRenderer.send('accept',offerID,button.id==='edit'?'edit':primaryAction)
})
