'use strict'

// Relationships use material keys. Navigation always uses the current record ID.
function dashboardData(){
 const projects=projectRecords()
 const todo=(db.todos||[]).map(task=>Object.hasOwn(todoStates,task.status)?task:{...task,status:'pending'})
 const byKey=new Map(projects.map(p=>[projectKey(p),p]))
 const linked=new Map(projects.map(p=>[p.id,[]]))
 const states={doing:[],pending:[],done:[]}
 for(const task of todo){
  states[task.status].push(task)
  const project=byKey.get(task.projectKey)
  if(project)linked.get(project.id).push(task)
 }
 const owners=[...projectOwners].reverse()
 const groups=new Map(owners.map(owner=>[owner,projects.filter(p=>projectOwner(p)===owner)]))
 const services=type=>{
  const counts=new Map()
  for(const row of db.items){
   if(row.type!==type)continue
   const name=category(row)
   counts.set(name,(counts.get(name)||0)+1)
  }
  return [...counts].sort((a,b)=>b[1]-a[1])
 }
 return {projects,todo,states,byKey,linked,groups,mail:services('mail'),account:services('account')}
}

function mountDashboard(root,initial='home'){
 const {projects,todo,states,byKey,linked,groups,mail,account}=dashboardData()
 const progress=projects.flatMap(item=>{
  const tasks=linked.get(item.id)
  if(!tasks.length)return []
  const done=tasks.filter(task=>task.status==='done').length
  return [{item,done,taskCount:tasks.length,ratio:done/tasks.length}]
 }).sort((a,b)=>a.ratio-b.ratio)
 const byID=new Map(todo.map(t=>[t.id,t]))
 const individual=states.doing.length+states.pending.length<=10
 const activeStates=['doing','pending']
 const view={kind:initial,current:[...groups.values()].find(rows=>rows.length)?.[0].id}
 const chart={saved:null,scroll:{doing:0,pending:0}}
 const total=n=>`<span class="wg-total">${n}</span>`
 const button=(style,attrs,content)=>`<button type="button" class="${style}" ${attrs}>${content}</button>`
 const status=task=>`<span class="wg-state" data-status="${task.status}">${todoStates[task.status]}</span>`
 const arrow=icon('down',16,'wg-chevron')
 const showAll=kind=>button('wg-more',`data-act="${kind}" aria-label="查看全部${names[kind]}"`,'查看全部'+icon('right',15))
 const part=(name,n,state)=>`<span class="wg-part" ${state?'data-flow="'+state+'"':''}><span>${esc(name)}</span><b>${n}</b></span>`
 function tile(key,count,parts){
  const text=`<span class="wg-name">${names[key]}${icon('down',16)}</span>
   <strong class="wg-amount">${count}</strong><span class="wg-object" aria-hidden="true"></span>
   <span class="wg-context">${parts.join('')}</span>`
  return `<div class="wg-host" data-module="${key}">${button('wg-tile',`data-section="${key}" aria-controls="dashboard-content" aria-pressed="false"`,text)}</div>`
 }
 function shortcut(key,services){
  const count=services.reduce((sum,[,n])=>sum+n,0)
  const summary=services.slice(0,2).map(([label,n])=>part(label,n)).join('')
  const hint=services.map(([label,n])=>label+' '+n).join(' · ')
  return button('wg-quick',`data-act="${key}" data-module="${key}" title="${esc(hint||moduleTitle(key))}"`,
   `<span class="wg-object" aria-hidden="true"></span><span class="wg-main-text">
     <span class="wg-name">${names[key]}<b>${count}</b></span>
     <span class="wg-context">${summary||'暂无'+names[key]}${services.length>2?' 等':''}</span>
    </span>${icon('right',16)}`)
 }
 root.innerHTML=`<div class="wg-stage">
   <div class="wg-header"><h1>驾驶舱</h1>${button('wg-view','data-overview hidden',icon('left',15)+'返回概览')}</div>
   <div class="wg-overview" role="group" aria-label="工作区概览">
    ${tile('todo',todo.length,Object.entries(states).map(([key,rows])=>part(todoStates[key],rows.length,key)))}
    ${tile('project',projects.length,[...groups].map(([name,rows])=>part(name,rows.length)))}
    <div class="wg-shortcuts">${shortcut('mail',mail)}${shortcut('account',account)}</div>
   </div>
   <div class="wg-body" id="dashboard-content"></div>
   <span class="wg-live" role="status"></span>
  </div>`
 const nav=root.querySelector('.wg-overview')
 const body=root.querySelector('.wg-body')
 const overview=root.querySelector('[data-overview]')

 function taskNote(task,board=false){
   const p=byKey.get(task.projectKey)
   const title=esc(task.name)
   const source=p?logo(p,board?18:16)+'<span>'+esc(p.name)+'</span>':'未关联项目'
   return button('wg-note',`data-act="todo" data-record="${esc(task.id)}" title="${title}" aria-label="${esc(task.name)}，${esc(p?.name||'未关联项目')}，${todoStates[task.status]}"`,
     `<span class="wg-headline"><span class="wg-note-title">${title}</span>${icon('right',15,'wg-chevron')}</span>
     <span class="wg-secondary">${source}</span>`)
 }
 const stateGlyph=(key,size=18)=>icon(todoStateIcons[key],size)
 function board(){
   const lanes=Object.keys(todoStates).map(key=>{
     const group=states[key]
     const empty={pending:'暂无待办',doing:'暂无进行中的事项',done:'暂无已完成事项'}
     const contents=group.map(t=>taskNote(t,true)).join('')||`<p class="wg-blank">${stateGlyph(key,32)}${empty[key]}</p>`
     return `<section class="wg-lane" data-flow="${key}" aria-label="${todoStates[key]}">
       <h3>${stateGlyph(key)}${todoStates[key]}<b>${group.length}</b></h3>
       <div class="wg-stack">${contents}</div></section>`
   })
   return `<section class="wg-panel wg-board" aria-label="待办看板">
     <div class="wg-bar"><h2>待办看板</h2>${button('wg-more','data-act="todo"','管理待办'+icon('right',15))}</div>
     <div class="wg-lanes">${lanes.join('')}</div></section>`
 }

 function annulus(i,n,count,hit=false){
   const step=Math.PI*2/n
   const gap=count===n ? 0.00005 : hit ? 0 : Math.min(.025,step*.06)
   const start=i*step+gap, end=(i+count)*step-gap
   const out=hit?100:91, inside=hit?49:58, cr=hit||count===n?0:Math.min(4.3,step*5)
   const point=(a,r)=>[100+Math.sin(a)*r,100-Math.cos(a)*r].map(v=>v.toFixed(3)).join(' ')
   const large=end-start>Math.PI?1:0
   const outer=cr/out, inner=cr/inside
   return `M${point(start+outer,out)} A${out} ${out} 0 ${large} 1 ${point(end-outer,out)}
     Q${point(end,out)} ${point(end,out-cr)} L${point(end,inside+cr)}
     Q${point(end,inside)} ${point(end-inner,inside)} A${inside} ${inside} 0 ${large} 0 ${point(start+inner,inside)}
     Q${point(start,inside)} ${point(start,inside+cr)} L${point(start,out-cr)}
     Q${point(start,out)} ${point(start+outer,out)} Z`
 }
 function taskWheel(){
   const tasks=activeStates.flatMap(key=>states[key])
   const all=showAll('todo')
   const keys=activeStates.map(key=>{
     const n=states[key].length
     return button('wg-key-button',`data-flow="${key}" data-choose="${key}" aria-controls="wn-card-preview" aria-pressed="false" aria-label="${todoStates[key]} ${n} 项" ${n?'':'disabled'}`,
       `<span class="wg-chip"></span>${todoStates[key]}<strong>${n}</strong><span class="wg-key-icon">${icon('right',14)}</span>`)
   })
   // Keep the individual hit areas large. Long lists share two status arcs.
   const count=tasks.length
   const segments=!individual?activeStates.map((key,i)=>({
     key,start:i?states.doing.length:0,length:states[key].length
   })).filter(s=>s.length):tasks.map((t,i)=>({key:t.status,id:t.id,start:i,length:1}))
   const marks=segments.map(({key,id,start,length})=>
     `<path class="wg-slice" data-piece="${esc(id||key)}" d="${annulus(start,count,length)}" fill="url(#dashboard-${key})"/>`)
   const hits=segments.map(({key,id,start,length})=>
     `<path fill="transparent" data-hit="${esc(id)}" data-state="${key}" d="${annulus(start,count,length,true)}"/>`)
   const wheel=`<div class="wg-wheel">
     <svg viewBox="0 0 200 200" role="img" aria-label="${tasks.length} 项未完成，进行中 ${states.doing.length} 项，待办 ${states.pending.length} 项">
     <defs><linearGradient id="dashboard-doing" x1=".3" y1="0" x2=".72" y2="1" gradientUnits="objectBoundingBox">
       <stop stop-color="var(--wheel-start)"/><stop offset="1" stop-color="var(--wheel-end)"/></linearGradient>
       <linearGradient id="dashboard-pending" x1="0" x2=".8" y1="0" y2="1"><stop stop-color="var(--waiting-start)"/><stop offset="1" stop-color="var(--waiting-end)"/></linearGradient></defs>
       ${marks.join('')}${hits.join('')}</svg>
     <span class="wg-ring-number"><b>${tasks.length}</b>未完成</span></div>`
   return `<section class="wg-panel" aria-label="未完成待办" data-panel="todo"><div class="wg-bar"><h2>未完成待办</h2>${all}</div>
     ${tasks.length?`<div class="wg-facts"><div class="wg-chart">${wheel}
       <div class="wg-key" role="group" aria-label="按状态查看待办">${keys.join('')}</div></div>
       <div id="wn-card-preview" class="wg-previews" role="group"></div></div>`:
       `<div class="wg-all-clear">${stateGlyph('done',49)}<b>${todo.length?'待办已全部完成':'暂无待办事项'}</b></div>`}</section>`
 }
 function validChoice(choice){
   if(!choice||!activeStates.includes(choice.key)||!states[choice.key].length) return null
   const task=byID.get(choice.id)
   return {key:choice.key,id:task?.status===choice.key?task.id:null,arc:choice.arc}
 }
 function paintChart(choice,force=false){
   const section=body.querySelector('.wg-facts')
   if(!section)return
   const keyDefault=activeStates.find(key=>states[key].length)
   chart.saved=validChoice(chart.saved)
   const next=validChoice(choice)||chart.saved||{key:keyDefault,id:null}
   const preview=section.querySelector('.wg-previews')
   const group=states[next.key]
   const pinned=chart.saved
   if(force||preview.dataset.group!==next.key){
     if(preview.dataset.group)chart.scroll[preview.dataset.group]=preview.scrollTop
     preview.dataset.group=next.key
     preview.classList.toggle('is-dense',group.length>2)
     preview.setAttribute('aria-label',todoStates[next.key]+'的事项')
     preview.innerHTML=group.map(t=>taskNote(t)).join('')
     preview.scrollTop=chart.scroll[next.key]
   }
   for(const k of section.querySelectorAll('[data-choose]')){
     const on=k.dataset.choose===next.key, fixed=k.dataset.choose===pinned?.key
     k.setAttribute('aria-pressed',String(on))
     k.classList.toggle('is-fixed',fixed)
     const slot=k.querySelector('.wg-key-icon')
     if(slot.dataset.fixed!==String(fixed)){
       slot.dataset.fixed=String(fixed)
       slot.innerHTML=icon(fixed?'pin':'right',14)
     }
     k.setAttribute('aria-label',todoStates[k.dataset.choose]+' '+states[k.dataset.choose].length+' 项，'+(fixed?'取消固定':'固定预览'))
   }
   // Grouped arcs have a status key instead of an individual task ID.
   const raised=individual?next.id:next.arc?next.key:null
   for(const piece of section.querySelectorAll('[data-piece]')){
     const active=piece.dataset.piece===raised
     piece.classList.toggle('is-raised',active)
     piece.classList.toggle('is-muted',!!raised&&!active)
   }
   if(individual)for(const card of preview.querySelectorAll('[data-record]')){
     const active=next.id===card.dataset.record
     card.classList.toggle('is-lit',active)
     if(active&&card.offsetTop<preview.scrollTop)preview.scrollTop=card.offsetTop
     if(active&&card.offsetTop+card.offsetHeight>preview.scrollTop+preview.clientHeight)
       preview.scrollTop=card.offsetTop+card.offsetHeight-preview.clientHeight
   }
 }
 function choiceOf(el){
   if(el.dataset.state){
     return {key:el.dataset.state,id:el.dataset.hit||null,arc:true}
   }
   return {key:el.dataset.choose,id:null}
 }
 function attachChart(){
   const zone=body.querySelector('.wg-facts')
   if(!zone) return
   paintChart(null,true)
   const live=root.querySelector('.wg-live')
   let hoverTimer=0
   zone.addEventListener('pointerover',e=>{
     if(e.pointerType==='touch')return
     // The transparent hit paths stay stationary while the visible arcs pop out.
     const hit=e.target.closest('[data-hit]')
     if(hit){
       clearTimeout(hoverTimer)
       paintChart(choiceOf(hit))
       return
     }
     if(chart.saved)return
     const trigger=e.target.closest('[data-choose]:not(:disabled)')
     if(trigger&&!trigger.contains(e.relatedTarget)){
       clearTimeout(hoverTimer)
       const next=choiceOf(trigger)
       hoverTimer=setTimeout(()=>{if(zone.isConnected&&!chart.saved)paintChart(next)},80)
     }
     const note=e.target.closest('[data-record]')
     if(note&&individual&&!note.contains(e.relatedTarget)){
       paintChart({key:note.parentElement.dataset.group,id:note.dataset.record})
     }
   })
   zone.addEventListener('pointerout',e=>{
     const mark=e.target.closest('[data-choose]')
     if(mark&&!mark.contains(e.relatedTarget))clearTimeout(hoverTimer)
     if(e.target.matches('[data-hit]')&&!e.relatedTarget?.closest?.('[data-hit]')){
       // Keep unpinned cards reachable when moving from the wheel to the list.
       paintChart(chart.saved||{key:e.target.dataset.state})
     }
   })
   zone.addEventListener('pointerleave',()=>{
     clearTimeout(hoverTimer)
     if(!zone.contains(document.activeElement))paintChart(null)
   })
   zone.addEventListener('focusin',e=>{
     const key=e.target.dataset.choose
     if(key&&e.target.matches(':focus-visible'))paintChart({key})
   })
   zone.addEventListener('focusout',e=>{
     if(e.relatedTarget&&!zone.contains(e.relatedTarget))paintChart(null)
   })
   zone.addEventListener('click',e=>{
     const trigger=e.target.closest('[data-hit],[data-choose]:not(:disabled)')
     if(!trigger)return
     clearTimeout(hoverTimer)
     const next=choiceOf(trigger)
     const fixed=chart.saved?.key===next.key&&(!next.id||next.id===chart.saved.id)
     chart.saved=fixed?null:next
     paintChart(chart.saved)
     live.textContent=(fixed?'已取消固定':'已固定')+(next.id?byID.get(next.id).name:todoStates[next.key])
   })
 }

 function progressPanel(){
   return `<section class="wg-panel" aria-label="项目进度" data-panel="project">
     <div class="wg-bar"><h2>项目进度${total(progress.length)}</h2>${showAll('project')}</div>
     <div class="wg-scroll">${progress.map(projectRow).join('')||'<p class="wg-empty">暂无关联待办的项目</p>'}</div>
    </section>`
 }
 function projectRow({item,done,taskCount,ratio}) {
   const state=ratio===1?'complete':ratio===0?'empty':'partial'
   const summary=`${item.name}，共 ${taskCount} 项待办，已完成 ${done} 项`
   const go=button('wg-project-link',`data-act="project" data-record="${esc(item.id)}" aria-label="${esc(summary)}"`,
     logo(item,35)+`<span class="wn-metric" data-state="${state}">
       <span class="wn-meter-line"><span class="wg-line-title">${esc(item.name)}</span>
         <span class="wn-fraction">已完成 <strong>${done}</strong><i>/</i>${taskCount}</span>
       </span>
       <span class="wn-track" aria-hidden="true"><span style="width:${ratio*100}%"></span></span>
     </span>`)
   const chevron=button('wg-expand',`data-expand="${esc(item.id)}" aria-expanded="false" aria-controls="dashboard-linked-${esc(item.id)}" aria-label="展开 ${esc(item.name)} 的关联待办"`,arrow)
   return `<div class="wg-entry" role="group" aria-label="${esc(item.name)}">
     <div class="wg-prow">${go}${chevron}</div>
     <div class="wg-inset" id="dashboard-linked-${esc(item.id)}" hidden></div>
   </div>`
 }

 function projectOption(item) {
   const tasks=linked.get(item.id)
   const n=tasks.filter(t=>t.status!=='done').length
   const count=tasks.length?(n?n+' 项未完成':'全部完成'):'暂无待办'
   const chosen=item.id===view.current
   const caption=`<span class="wn-caption">${count}</span>`
   const link=button('wn-open',`data-act="project" data-record="${esc(item.id)}" aria-label="打开项目 ${esc(item.name)}"`,
     `${logo(item,26)}<span class="wn-project-label">${esc(item.name)}</span>`)
   const preview=button('wn-preview',`data-preview="${esc(item.id)}" aria-pressed="${chosen}" aria-controls="dashboard-tasks" aria-label="预览${esc(item.name)}的关联待办，${count}"`,
     `${caption}<span class="wn-next">${icon('right',15)}</span>`)
   return `<div class="wn-option">${link}${preview}</div>`
 }
 function ownerNav(){
   const header=name=>icon(ownerIcon(name),17)+`<span>${name}项目</span><small>${groups.get(name).length}</small>`
   return `<div class="wg-scroll wn-list">${[...groups.keys()].map(name=>
     `<section class="wn-collection" data-symbol="${ownerIcon(name)}" aria-label="${name}项目">
       <h3>${header(name)}</h3>
       ${groups.get(name).map(projectOption).join('')}
     </section>`).join('')}</div>`
 }
 function taskPane(){
   const item=projects.find(p=>p.id===view.current)
   const tasks=linked.get(item.id)
   const attrs=`data-act="project" data-record="${esc(item.id)}"`
   const go=button('wn-launch',attrs,'打开项目'+icon('open',14))
   const title=button('wn-project-title',attrs,logo(item,43)+`<span>${esc(item.name)}</span>`)
   const taskState=t=>`<span class="wn-status" data-status="${t.status}">${stateGlyph(t.status,16)}${todoStates[t.status]}</span>`
   const rows=tasks.map(task=>button('wg-entry wg-task',`data-act="todo" data-record="${esc(task.id)}"`,
      `<span class="wg-task-inner"><span class="wg-line-title">${esc(task.name)}</span>${taskState(task)}${icon('right',15,'wg-chevron')}</span>`))
   return `<div class="wn-sheet">
     <div class="wn-titleband"><h2>${title}</h2>${go}</div>
     <div class="wn-details"><h3>关联待办 ${total(tasks.length)}</h3>
     <div class="wg-scroll">${rows.join('')||'<p class="wg-empty">暂无关联待办</p>'}</div></div>
   </div>`
 }
 function pairedProjects(){
   if(!projects.length)return `<section class="wg-panel"><div class="wg-bar"><h2>项目</h2>${showAll('project')}</div><p class="wg-empty">暂无项目</p></section>`
   return `<div class="wn-unified">
     <div class="wn-index" aria-label="项目分组">${ownerNav()}</div>
     <section class="wn-detail" id="dashboard-tasks" aria-label="项目关联待办" aria-live="polite">${taskPane()}</section>
   </div>`
 }
 function selectProject(id){
   const nav=body.querySelector('.wn-index')
   const detail=body.querySelector('.wn-detail')
   if(id!==view.current){
     view.current=id
     for(const btn of nav.querySelectorAll('[data-preview]')) btn.setAttribute('aria-pressed',String(btn.dataset.preview===id))
     detail.innerHTML=taskPane()
   }
 }

 function renderPanel() {
   const isOverview=view.kind==='home'
   overview.hidden=isOverview
   for(const tile of nav.querySelectorAll('[data-section]')) {
     const active=tile.dataset.section===view.kind
     tile.setAttribute('aria-pressed',String(active))
     tile.closest('.wg-host').classList.toggle('is-open',active)
   }
   body.innerHTML=isOverview
     ?`<div class="wg-columns">${taskWheel()}${progressPanel()}</div>`
     :view.kind==='project'?pairedProjects():board()
   if(isOverview)attachChart()
   else if(view.kind==='todo')attachBoard(body.querySelector('.wg-board'))
 }
 function chooseSection(next) {
   const previous=view.kind
   view.kind=next===previous?'home':next
   renderPanel()
   if(view.kind==='home') nav.querySelector(`[data-section="${previous}"]`)?.focus({preventScroll:true})
 }
 function keepVisible(item) {
   const list=item?.closest('.wg-scroll')
   if(!list) return
   const area=list.getBoundingClientRect()
   const box=item.getBoundingClientRect()
   if(box.top<area.top||box.height>area.height) list.scrollTop+=box.top-area.top
   else if(box.bottom>area.bottom) list.scrollTop+=box.bottom-area.bottom
 }
 function expandLinked(control) {
   const row=control.closest('.wg-entry')
   const section=row.querySelector('.wg-inset')
   if(!section.children.length){
     const children=linked.get(control.dataset.expand).map(task=>button('wg-related',
       `data-act="todo" data-record="${esc(task.id)}"`,
       `<span>${esc(task.name)}</span>${status(task)}${icon('right',14)}`))
     section.innerHTML=`<div class="wg-linked">${children.join('')}</div>`
   }
   section.hidden=!section.hidden
   control.setAttribute('aria-expanded',String(!section.hidden))
   control.setAttribute('aria-label',(section.hidden?"展开 ":"收起 ")+row.getAttribute("aria-label")+" 的关联待办")
   if(!section.hidden)keepVisible(row)
 }
 root.onclick=e=>{
  const control=e.target.closest('button')
  if(!control||busy)return
  const data=control.dataset
  if(data.section)chooseSection(data.section)
  else if('overview' in data)chooseSection('home')
  else if(data.preview)selectProject(data.preview)
  else if(data.expand)expandLinked(control)
 }
 root.onkeydown=e=>{
  if(e.isComposing||busy)return
  if(e.key==='Escape'){
   const expanded=e.target.closest('.wg-entry')?.querySelector('[data-expand][aria-expanded=true]')
   if(expanded){
    expandLinked(expanded)
    expanded.focus()
   }else if(view.kind!=='home')chooseSection('home')
   else if(chart.saved){chart.saved=null;paintChart(null)}
  }else if(e.target.matches('[data-preview]')&&['ArrowDown','ArrowUp'].includes(e.key)){
   e.preventDefault()
   const options=[...body.querySelectorAll('[data-preview]')]
   const step=e.key==='ArrowDown'?1:-1
   const next=options[(options.indexOf(e.target)+step+options.length)%options.length]
   next.focus()
   selectProject(next.dataset.preview)
  }
 }
 // Keep card moves inside the board. Native drag sessions are for files.
 function attachBoard(panel){
  let drag,blockClick=false
  const laneAt=e=>document.elementFromPoint(e.clientX,e.clientY)?.closest('.wg-lane')
  function cancel(){
   if(!drag)return
   const {card,pointerId,ghost,target}=drag
   drag=null
   window.removeEventListener('blur',cancel)
   window.removeEventListener('keydown',escape,true)
   document.removeEventListener('lostpointercapture',lost)
   ghost?.remove()
   target?.classList.remove('is-target')
   card.classList.remove('is-moving')
   if(card.hasPointerCapture(pointerId))card.releasePointerCapture(pointerId)
  }
  function escape(e){
   if(e.key!=='Escape')return
   e.stopPropagation()
   cancel()
  }
  function lost(e){
   if(e.pointerId===drag?.pointerId)cancel()
  }
  // Pointer capture can generate a click on the source even after a long drag.
  panel.addEventListener('click',e=>{
   if(blockClick&&e.detail){
    e.preventDefault()
    e.stopPropagation()
   }
  },true)
  panel.ondragstart=e=>e.preventDefault()
  panel.onpointerdown=e=>{
   if(!e.isPrimary||e.button!==0)return
   cancel()
   blockClick=false
   const card=e.target.closest('.wg-stack .wg-note')
   if(!card||busy||e.ctrlKey)return
   card.setPointerCapture(e.pointerId)
   drag={card,pointerId:e.pointerId,x:e.clientX,y:e.clientY,rect:card.getBoundingClientRect()}
   window.addEventListener('blur',cancel)
   window.addEventListener('keydown',escape,true)
   document.addEventListener('lostpointercapture',lost)
  }
  panel.onpointercancel=lost
  panel.onpointermove=e=>{
   if(e.pointerId!==drag?.pointerId)return
   const {card,rect,x,y}=drag
   const dx=e.clientX-x,dy=e.clientY-y
   if(!drag.ghost){
    if(Math.hypot(dx,dy)<6)return
    blockClick=true
    const ghost=card.cloneNode(true)
    ghost.inert=true
    ghost.removeAttribute('data-act')
    ghost.removeAttribute('data-record')
    ghost.classList.add('wg-floating')
    ghost.style.width=rect.width+'px'
    ghost.style.height=rect.height+'px'
    panel.append(ghost)
    drag.ghost=ghost
    card.classList.add('is-moving')
   }
   const box=panel.getBoundingClientRect()
   drag.ghost.style.transform='translate('+(rect.left-box.left+dx)+'px,'+(rect.top-box.top+dy)+'px) rotate(-1.5deg)'
   const lane=laneAt(e)
   const target=lane&&!lane.contains(card)?lane:null
   if(drag.target!==target){
    drag.target?.classList.remove('is-target')
    target?.classList.add('is-target')
    drag.target=target
   }
  }
  panel.onpointerup=async e=>{
   if(e.pointerId!==drag?.pointerId)return
   const {card,ghost,x,y}=drag
   const lane=laneAt(e)
   blockClick=!!ghost||Math.hypot(e.clientX-x,e.clientY-y)>=6
   cancel()
   if(!blockClick||!lane||lane.contains(card)||busy)return
   const id=card.dataset.record,key=lane.dataset.flow
   const scroll=[...panel.querySelectorAll('.wg-stack')].map(stack=>stack.scrollTop)
   if(!await saveTaskStatus(id,key)||!panel.isConnected)return
   mountDashboard(root,'todo')
   root.querySelectorAll('.wg-stack').forEach((stack,i)=>stack.scrollTop=scroll[i])
   const moved=[...root.querySelectorAll('.wg-note')].find(note=>note.dataset.record===id)
   moved?.scrollIntoView({block:'nearest'})
   root.querySelector('.wg-live').textContent=byID.get(id).name+'已移至'+todoStates[key]
  }
 }
 renderPanel()
}
