'use strict'
;(()=>{
  const desktop=window.webkit.messageHandlers.desktop
  // Keep window controls outside the sidebar's render cycle.
  const controls=document.createElement('div')
  controls.className='windowButtons'
  for (const [action,title,symbol] of [['close','关闭到托盘','×'],['minimize','最小化','−'],['maximize','最大化或还原','+']]) {
    const button=document.createElement('button')
    button.className=action
    button.title=title
    button.setAttribute('aria-label',title)
    button.textContent=symbol
    button.onclick=()=>native('window',action).catch(report)
    controls.append(button)
  }
  document.body.append(controls)
  desktop.onCommand((cmd,data)=>{
    if (cmd==='browserFailure') {
      const slot=$('.webPage')
      if (!slot || webID!==data.id || lastTab(webID)?.id!==data.tab) return
      slot.innerHTML=data.error ? '<div class="connectionError"><h2>无法打开网页</h2><p></p><div><button class="primary" data-act="refresh">重试</button><button class="outline" data-act="external">在外部浏览器打开</button></div></div>' : ''
      if (data.error) slot.querySelector('p').textContent=data.error
      return
    }
    return receive(cmd,data)
  })
  let source=null, sequence=0
  document.addEventListener('keydown',event=>{
    if (busy || event.isComposing || event.altKey || event.shiftKey) return
    const key=event.key
    if (event.ctrlKey && materialKey(event,key.length===1?key.toLowerCase():key,true)) event.stopImmediatePropagation()
    if (key==='Delete' && materialKey(event,'Backspace',true)) event.stopImmediatePropagation()
  },true)
  document.addEventListener('pointerdown',e=>{
    const row=e.target.closest('.materialRow,.treeFile[data-draggable=true]')
    if (row) row.draggable=true
  },true)
  document.addEventListener('dragstart',e=>{
    const panel=activeMaterialPanel()
    if (!panel || !e.target.closest('[data-file]') || $('#dialog')) return
    const item=panel.dragAt(e.clientX,e.clientY)
    if (Array.isArray(item)) {
      e.preventDefault()
      if (item.length) desktop.drag(panel.dataset.owner,item)
    } else if (item) {
      source={sourceOwner:item.owner,sourceFile:item.file}
      sequence++
      e.dataTransfer.setData('application/x-worknook','tree')
      e.dataTransfer.effectAllowed='move'
    }
  })
  function reset() {
    materialDrag('leave')
    $('.materialTree')?.treeDrag({active:false,sequence})
  }
  document.addEventListener('dragend',()=>{source=null;reset()})
  document.addEventListener('dragleave',e=>{if (!e.relatedTarget) reset()})
  for (const type of ['dragover','drop']) document.addEventListener(type,e=>{
    e.preventDefault()
    const panel=activeMaterialPanel(), target=materialTarget(panel)
    if (!target || !target.contains(e.target) || panel.writing || busy ||
        (!source && !e.dataTransfer.types.includes('Files'))) return reset()
    const x=e.clientX,y=e.clientY
    e.dataTransfer.dropEffect='move'
    if (target!==panel || !panel.treeDrag) {
      if (!source) materialDrag(type==='drop'?'drop':'enter')
      return
    }
    const zone=panel.dropZones().find(({rect:[l,t,w,h]})=>x>=l && x<l+w && y>=t && y<t+h)
    if (!zone) return reset()
    const data={to:zone.to,anchor:zone.anchor,after:y>=zone.middle,...source}
    if (type==='dragover') return panel.treeDrag({...data,x,y,sequence,active:true})
    if (source?.sourceOwner===zone.to && (!zone.anchor || zone.anchor===source.sourceFile)) return reset()
    panel.treeDropStart()
    native('materials',panel.dataset.owner,{op:'dropTree',...data})
      .then(()=>panel.treeDropFinish({to:data.to,message:'资料已移动'}),err=>panel.treeDropFinish({error:err.message}))
      .catch(report)
  })
})()
