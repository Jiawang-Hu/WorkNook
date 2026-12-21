'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {randomUUID}=require('node:crypto')

// Launch the real packaged workspace using only disposable demonstration files.
async function openVerification(start,root) {
  const {win,ui,vault,files}=await start({testing:true,title:'WorkNook 资料验收'})
  await vault.open()
  const parent={id:randomUUID(),type:'project',name:'资料验收项目',user:'个人'}
  const child={id:randomUUID(),type:'project',name:'子项目',user:'个人',parentKey:parent.id}
  const flat={id:randomUUID(),type:'project',name:'普通项目',user:'个人'}
  await files.save({value:JSON.stringify({items:[parent,child,flat]})})
  const input=path.join(root,'导入来源'),output=path.join(root,'拖出目标')
  fs.mkdirSync(input);fs.mkdirSync(output)
  fs.writeFileSync(path.join(input,'验收文件.txt'),'WorkNook import fixture')
  fs.mkdirSync(path.join(input,'验收文件夹'))
  fs.writeFileSync(path.join(input,'验收文件夹','内部文件.txt'),'WorkNook folder fixture')
  fs.writeFileSync(path.join(files.folder(flat.id),'拖出测试.txt'),'WorkNook drag-out fixture')
  fs.writeFileSync(path.join(files.folder(child.id),'资料树测试.txt'),'WorkNook tree fixture')
  await ui.executeJavaScript('tabGroups.clear();init()')
  win.on('page-title-updated',event=>event.preventDefault())
  win.setTitle('WorkNook 资料验收')
  win.show()
  win.focus()
  return {win,ui}
}

module.exports={openVerification}
