// Runs in the browser's isolated world, once per document/frame. Never send
// field contents, selectors or URLs through the focus notification channel.
(report => {
  if (!isSecureContext || globalThis.nookWatchingLogin) return
  globalThis.nookWatchingLogin = true
  let current, timer, expires
  // Only watch the focused control and its small local form during hydration.
  // No document-wide polling. Native cancellation always wins over retries.
  function ready(){
    if (timer) return
    timer = setTimeout(()=>{
      timer = null
      if (current?.isConnected && !current.value) report('ready')
    },80)
  }
  const observer = new MutationObserver(ready)
  const layout = new MutationObserver(ready)
  const visibility = new IntersectionObserver(entries=>{
    if (entries.some(e=>e.target===current && e.isIntersecting)) ready()
  })
  function disconnect(){
    observer.disconnect()
    layout.disconnect()
    visibility.disconnect()
  }
  function stop() {
    disconnect()
    clearTimeout(timer)
    clearTimeout(expires)
    timer = null
    if (current) report('blur')
    current = null
  }
  function changed() {
    let el = document.activeElement
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
    if (el === current) return
    stop()
    if (!(el instanceof HTMLInputElement) || !['text','email','tel','password','number','search'].includes(el.type)) return
    if (el.value) return
    current = el
    // Empty signal asks native code to inspect from the top-level page.
    let sameOrigin = window === top
    if (!sameOrigin) {
      try { sameOrigin = top.location.origin === location.origin } catch {}
    }
    report(sameOrigin ? '' : location.origin)
    visibility.observe(el)
    observer.observe(el,{attributeFilter:['readonly','type','autocomplete','aria-label','aria-labelledby','placeholder','disabled','name','id','class','style','aria-hidden']})
    // Login dialogs often animate a wrapper while keeping the field focused.
    for(let node=el.parentElement;node&&node!==document.body;node=node.parentElement)
      layout.observe(node,{attributeFilter:['class','style','aria-hidden','hidden','inert']})
    const panel=el.form||el.closest('[role="dialog"],[role="form"]')||el.parentElement
    if (panel && panel!==document.body) observer.observe(panel,{subtree:true,childList:true,
      attributeFilter:['aria-hidden','hidden','inert','readonly','disabled','type','autocomplete']})
    expires=setTimeout(disconnect,12000)
  }
  // Catch focus moving within a single shadow host as well as between hosts.
  const roots = new WeakSet()
  function focused(event) {
    for (const node of event.composedPath()) {
      if (node instanceof ShadowRoot && !roots.has(node)) {
        roots.add(node)
        watch(node)
      }
    }
    changed()
  }
  function watch(root) {
    root.addEventListener('focusin',focused,true)
    root.addEventListener('input',event=>{
      if (!current && event.composedPath()[0] instanceof HTMLInputElement && !event.composedPath()[0].value) changed()
      if (current && event.composedPath()[0] === current && current.value) {
        stop()
      }
    },true)
    root.addEventListener('focusout',event=>{
      if (current && event.composedPath()[0] === current) {
        stop()
      }
    },true)
  }
  watch(document)
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden) current ? ready() : changed()
  })
  // WebKit may set activeElement without sending focusin to an inactive view.
  for (const event of ['DOMContentLoaded','pageshow','load']) addEventListener(event,changed)
  if (document.readyState !== 'loading') changed()
})
