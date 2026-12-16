(() => {
  if (!globalThis.isSecureContext) return
  const key = globalThis.PublicKeyCredential
  if (typeof key?.isConditionalMediationAvailable === 'function') {
    key.isConditionalMediationAvailable = async () => false
  }
  const capabilities = key?.getClientCapabilities
  if (typeof capabilities === 'function') {
    key.getClientCapabilities = async function() {
      return {...await capabilities.call(this), conditionalGet:false}
    }
  }

  // Some pages set the hint without checking support. Preserve every other
  // token, including username, current-password, one-time-code and webidentity.
  const selector = 'input[autocomplete~="webauthn" i]'
  function adjust(field) {
    if (!(field instanceof HTMLInputElement)) return
    const hint = field.getAttribute('autocomplete')
    if (!hint || !/(?:^|\s)webauthn(?:\s|$)/i.test(hint)) return
    const tokens = hint.trim().split(/\s+/).filter(t => t.toLowerCase() !== 'webauthn')
    if (tokens.length) field.setAttribute('autocomplete',tokens.join(' '))
    else field.removeAttribute('autocomplete')
  }
  function scan(root) {
    if (root instanceof HTMLInputElement) adjust(root)
    else if (root.firstElementChild) root.querySelectorAll(selector).forEach(adjust)
  }
  const observer = new MutationObserver(records => {
    for (const change of records) {
      if (change.type === 'attributes') adjust(change.target)
      else change.addedNodes.forEach(scan)
    }
  })
  observer.observe(document,{subtree:true,childList:true,attributeFilter:['autocomplete']})
  // Synchronous focus can precede mutation delivery, including in shadow DOM.
  const onField = event => adjust(event.composedPath()[0])
  document.addEventListener('focus',onField,true)
  document.addEventListener('pointerdown',onField,true)
  scan(document)
})()
