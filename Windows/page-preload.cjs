'use strict'
// Only an edit signal leaves the document. Drafts, field values and form
// contents are never collected by the workspace.
const {ipcRenderer}=require('electron')
const events=['beforeinput','input','change','drop','compositionstart','submit']
function edited() {
  for (const event of events) window.removeEventListener(event,edited,true)
  ipcRenderer.send('page-edited')
  window.addEventListener('pageshow',event=>{if(event.persisted)ipcRenderer.send('page-edited')})
}
for (const event of events) window.addEventListener(event,edited,true)
