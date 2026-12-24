'use strict'
;(()=>{
  const desktop=window.webkit.messageHandlers.desktop
  desktop.onCommand((cmd,data)=>{
    if(cmd==='exitDelay'){exitDelayEvent(data);return}
    if(cmd==='exitStopped'){
      if(exitWorking==='disconnect'){
        exitForwardingStopped=true
        paintExitStatus()
        measureExit('stop.acknowledged',exitStopStarted)
      }
      return
    }
    if (cmd==='browserFailure') {
      const slot=$('.webPage')
      if (!slot || webID!==data.id || lastTab(webID)?.id!==data.tab) return
      slot.innerHTML=data.error ? '<div class="connectionError"><h2>无法打开网页</h2><p></p><div><button class="primary" data-act="refresh">重试</button><button class="outline" data-act="external">在外部浏览器打开</button></div></div>' :
        data.waiting ? '<div class="connectionWaiting" role="status">正在重新连接，请稍候…</div>' : ''
      if (data.error) slot.querySelector('p').textContent=data.error
      return
    }
    return receive(cmd,data)
  })
  let gesture=null, sequence=0
  let leftFailure=0
  document.addEventListener('pointerout',event=>{
    const slot=$('.webPage')
    if (slot?.querySelector('.connectionError') && slot.contains(event.target) && !slot.contains(event.relatedTarget))
      leftFailure=event.clientY<=slot.getBoundingClientRect().top+2?Date.now():0
  })
  document.addEventListener('pointerover',event=>{
    const slot=$('.webPage')
    if (!leftFailure || !slot?.contains(event.target) || slot.contains(event.relatedTarget)) return
    const elapsed=Date.now()-leftFailure;leftFailure=0
    if (elapsed>=1000 && slot.querySelector('.connectionError') && webID) native('recoverConnection',webID).catch(()=>{})
  })
  document.addEventListener('keydown',event=>{
    if (busy || event.isComposing || event.altKey || event.shiftKey) return
    const key=event.key
    if (event.ctrlKey && materialKey(event,key.length===1?key.toLowerCase():key,true)) event.stopImmediatePropagation()
    if (key==='Delete' && materialKey(event,'Backspace',true)) event.stopImmediatePropagation()
  },true)
  document.addEventListener('pointerdown',e=>{
    if (e.button!==0) return
    const row=e.target.closest('.materialRow:not(.missing),.treeFile[data-draggable=true]')
    const panel=activeMaterialPanel()
    if (!row || !panel?.contains(row) || $('#dialog') || (!panel.treeDrag && e.target.closest('input,button'))) return
    gesture={panel,row,pointer:e.pointerId,x:e.clientX,y:e.clientY}
  },true)
  function zoneAt(panel,x,y) {
    const zone=panel.dropZones().find(({rect:[l,t,w,h]})=>x>=l && x<l+w && y>=t && y<t+h)
    return zone && {to:zone.to,anchor:zone.anchor,after:y>=zone.middle}
  }
  function createListDragPreview(row,count) {
    const preview=document.createElement('div')
    preview.className='treeDragPreview listDragPreview'
    preview.setAttribute('aria-hidden','true')
    const name=row.querySelector('.materialName')
    preview.append(...Array.from(name.children,node=>node.cloneNode(true)))
    if (count>1) {
      const label=document.createElement('span')
      label.textContent=`${count} 项`
      preview.append(label)
    }
    document.body.append(preview)
    return preview
  }
  function finishGesture() {
    const drag=gesture
    gesture=null
    if (!drag) return
    if (drag.ids) drag.panel.treeDrag?.({active:false,sequence:drag.sequence})
    drag.preview?.remove()
    if (drag.panel.hasPointerCapture(drag.pointer)) drag.panel.releasePointerCapture(drag.pointer)
  }
  function dropTree(panel,data) {
    if (data.sourceOwner===data.to && (!data.anchor || data.anchor===data.sourceFile)) return
    panel.treeDropStart()
    native('materials',panel.dataset.owner,{op:'dropTree',...data})
      .then(result=>panel.treeDropFinish({to:data.to,message:result?.copied?'已复制资料':'已移动资料'}),err=>panel.treeDropFinish({error:err.message}))
      .catch(report)
  }
  document.addEventListener('pointermove',e=>{
    const drag=gesture
    if (!drag || drag.pointer!==e.pointerId) return
    if (!(e.buttons&1) || !drag.panel.isConnected || drag.panel.writing || busy || $('#dialog')) return finishGesture()
    const {panel}=drag,x=e.clientX,y=e.clientY
    if (!drag.ids) {
      if (Math.hypot(x-drag.x,y-drag.y)<4) return
      const selection=panel.dragAt(drag.x,drag.y)
      if (panel.treeDrag) {
        if (!selection) return finishGesture()
        drag.sourceOwner=selection.owner
        drag.ids=[selection.file]
        drag.sequence=++sequence
      } else {
        if (!selection.length) return finishGesture()
        drag.sourceOwner=panel.dataset.owner
        drag.ids=selection
        drag.preview=createListDragPreview(drag.row,selection.length)
      }
      panel.setPointerCapture(e.pointerId)
    }
    e.preventDefault()
    if (x<0 || y<0 || x>=innerWidth || y>=innerHeight) {
      finishGesture()
      desktop.drag(panel.dataset.owner,drag.sourceOwner,drag.ids)
      return
    }
    if (drag.preview) {
      const {offsetWidth,offsetHeight}=drag.preview
      drag.preview.style.left=Math.max(0,Math.min(x+12,innerWidth-offsetWidth-8))+'px'
      drag.preview.style.top=Math.max(0,Math.min(y+12,innerHeight-offsetHeight-8))+'px'
    } else panel.treeDrag({...zoneAt(panel,x,y),sourceOwner:drag.sourceOwner,sourceFile:drag.ids[0],
      x,y,sequence:drag.sequence,active:true})
  },true)
  document.addEventListener('pointerup',e=>{
    const drag=gesture
    if (!drag || drag.pointer!==e.pointerId) return
    const {panel,ids,sourceOwner}=drag
    finishGesture()
    if (!ids || !panel.isConnected || panel.writing || busy || $('#dialog')) return
    e.preventDefault()
    if (!panel.treeDrag) return
    const zone=zoneAt(panel,e.clientX,e.clientY)
    if (zone) {
      dropTree(panel,{...zone,sourceOwner,sourceFile:ids[0]})
    }
  },true)
  document.addEventListener('pointercancel',finishGesture)
  document.addEventListener('lostpointercapture',finishGesture)
  window.addEventListener('blur',finishGesture)
  document.addEventListener('keydown',e=>{if(e.key==='Escape') finishGesture()},true)
  function reset() {
    materialDrag('leave')
    $('.materialTree')?.treeDrag({active:false,sequence})
  }
  document.addEventListener('dragend',reset)
  document.addEventListener('dragleave',e=>{if (!e.relatedTarget) reset()})
  for (const type of ['dragover','drop']) document.addEventListener(type,e=>{
    e.preventDefault()
    const panel=activeMaterialPanel(), target=materialTarget(panel)
    if (!target || !target.contains(e.target) || panel.writing || busy ||
        !e.dataTransfer.types.includes('Files')) return reset()
    const x=e.clientX,y=e.clientY
    // WorkNook performs the requested move after the drop (or confirmation).
    // The shell must not remove the original on its own.
    e.dataTransfer.dropEffect='copy'
    if (target!==panel || !panel.treeDrag) {
      materialDrag(type==='drop'?'drop':'enter')
      return
    }
    const data=zoneAt(panel,x,y)
    if (!data) return reset()
    if (type==='dragover') return panel.treeDrag({...data,x,y,sequence,active:true})
    dropTree(panel,data)
  })
})()
