'use strict'

// Native pages and these in-memory strips have the same record and tab IDs.
// Each primary tab can claim its entry's preloaded page.
const tabGroups=new Map()
const tabsFor=id=>tabGroups.get(id)||[]
const lastTab=id=>tabsFor(id).find(t=>t.selected)
function selectTab(tab){
 for(const t of tabsFor(tab.owner))t.selected=t===tab
}
function addTab(r,blank=false,destination){
 const tabs=tabsFor(r.id)
 const primary=!blank&&!destination
 const tab={id:primary?r.id.toLowerCase():uuid(),owner:r.id,primary,blank,title:'',
            host:blank?'':new URL(destination||r.url).hostname}
 tabs.push(tab)
 tabGroups.set(r.id,tabs)
 selectTab(tab)
 return tab
}
function tabLabel(tab,r){
 if(r?.type==='mail'&&tab.primary&&!tab.blank)return mailLabel(r).account||mailLabel(r).title
 return tab.blank?'新标签页':tab.title||tab.host||'新标签页'
}
function tabIcon(r,tab){
 if(!tab.host||tab.host!==new URL(r.url).hostname)return icon('globe',15)
 return logo(r,15)
}
function tabStrip(r,active){
 const tabs=tabsFor(r.id)
 if(!tabs.length)return ''
 const content=tabs.map(tab=>{
  const title=esc(tabLabel(tab,r))
  return `<div class="accountTab ${active===tab?'active':''}">
   <button class="tabName" data-act="switchTab" data-id="${tab.id}" title="${title}" aria-pressed="${active===tab}">
    ${tabIcon(r,tab)}<span dir="auto">${title}</span></button>
   ${button('closeTab','close','关闭标签页','',13,`data-id="${tab.id}"`)}
  </div>`
 }).join('')
 return `<div class="tabStrip" role="group" aria-label="已打开的网页">
  <div class="tabList">${content}</div>
  ${button('newTab','plus','新建空白标签页  ⌘T','',17)}
  ${active?`<button class="tabDetails" data-act="details" title="查看详情并保留网页">${icon(r.type,14)}${names[r.type]}详情</button>`:''}
 </div>`
}
function revealTab(){
 $('.accountTab.active')?.scrollIntoView({block:'nearest',inline:'nearest'})
}
function activateTab(tab){
 if(!tab||current()?.id!==tab.owner)return
 selectTab(tab)
 return openBrowser(current())
}
function openEntry(r){
 if(!r.url){
  if(r.type==='mail')notify('请先添加邮箱登录网址',true)
  return
 }
 if(r.type==='account'){
  conceal()
  return native('external',r.url)
 }
 const primary=tabsFor(r.id).find(t=>t.primary)
 if(primary)return activateTab(primary)
 addTab(r)
 return openBrowser(r)
}
function closeTab(r,id){
 const tabs=tabsFor(r.id),index=tabs.findIndex(t=>t.id===id)
 if(index<0)return
 const [tab]=tabs.splice(index,1)
 const next=tabs[index]||tabs[index-1]
 if(!next)tabGroups.delete(r.id)
 else if(tab.selected)selectTab(next)
 const closing=native('closeTab',r.id,{tab:id})
 if(!webID||!next)show(true)
 else if(tab.selected)openBrowser(r)
 else{
  $('.tabStrip').outerHTML=tabStrip(r,lastTab(r.id))
  revealTab()
 }
 return closing
}
function updateTabTitle(data){
 const tab=tabsFor(data.id).find(t=>t.id===data.tab)
 if(!tab)return
 const changed=tab.host!==data.host||tab.blank!==data.blank
 if(!changed&&tab.title===data.title)return
 Object.assign(tab,{host:data.host,title:data.title,blank:data.blank})
 if(current()?.id!==data.id)return
 const button=$$('.tabName').find(el=>el.dataset.id===data.tab)
 if(!button)return
 if(changed)button.firstElementChild.outerHTML=tabIcon(current(),tab)
 button.title=tabLabel(tab,current())
 button.lastElementChild.textContent=button.title
}
function refreshMailTabLabels(r){
 for(const button of $$('.tabName')){
  const tab=tabsFor(r.id).find(t=>t.id===button.dataset.id)
  if(!tab?.primary)continue
  button.title=tabLabel(tab,r)
  button.lastElementChild.textContent=button.title
 }
}
function bindTabAddress(r){
 const input=$('.tabURL'),host=$('.host')
 if(!input)return
 const tab=lastTab(r.id)
 host.onclick=editAddress
 input.onblur=()=>{input.hidden=true;host.hidden=false}
 input.onkeydown=e=>{
  e.stopPropagation()
  if(e.isComposing)return
  if(e.key==='Escape')input.blur()
  if(e.key==='Enter'){
   let url
   try{url=checkedURL(input.value)}catch{}
   if(!url){notify('请输入有效的网址',true);return}
   input.blur()
   native('navigate',r.id,{tab:tab.id,url}).catch(report)
  }
 }
}
function editAddress(){
 const input=$('.tabURL')
 if(!input||webID!==current()?.id)return
 $('.host').hidden=true
 input.hidden=false
 input.value=input.dataset.url??(lastTab(webID).blank?'':current().url)
 input.focus()
 input.select()
}
