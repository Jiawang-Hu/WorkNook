// Run the renderer policy in isolated JS contexts with fake DOM metadata only.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const script=readFileSync(new URL('../UI/passkey-suggestions.js',import.meta.url),'utf8')
class Input {
 constructor(hint){ this.hint=hint; this.writes=0 }
 get value(){ throw Error('must not read field content') }
 getAttribute(key){ assert.equal(key,'autocomplete'); return this.hint }
 setAttribute(key,value){ assert.equal(key,'autocomplete'); this.hint=value; this.writes++ }
 removeAttribute(key){ this.setAttribute(key,null) }
}
function container(fields){
 return {firstElementChild:fields[0],querySelectorAll(selector){
  assert.equal(selector,'input[autocomplete~="webauthn" i]')
  return fields
 }}
}
function install({origin='https://accounts.google.com',fields=[],key,secure=true}={}){
 const hooks={}
 const document={
  ...container(fields),
  addEventListener(name,callback,capture){assert.equal(capture,true); hooks[name]=callback}
 }
 class MutationObserver {
  constructor(callback){hooks.change=callback}
  observe(target,options){
   assert.equal(target,document)
   assert.equal(options.attributeFilter[0],'autocomplete')
   assert.equal(options.childList,true)
   assert.equal(options.subtree,true)
  }
 }
 const ctx={location:{origin},document,HTMLInputElement:Input,MutationObserver,
            isSecureContext:secure,PublicKeyCredential:key,
            get navigator(){throw Error('must not access credential requests')}}
 vm.runInNewContext(script,ctx)
 return hooks
}

test('Google, Microsoft and embedded or custom sign-ins share one policy',async()=>{
 for(const origin of ['https://accounts.google.com','https://login.microsoftonline.com',
                      'https://login.live.com','https://idmsa.apple.com',
                      'https://xui.ptlogin2.qq.com','https://mail.example.org']){
  const key={isConditionalMediationAvailable:async()=>true}
  const fields=['username webauthn','section-user current-password WebAuthn',
                'email webauthn','webauthn'].map(x=>new Input(x))
  install({origin,fields,key})
  assert.equal(await key.isConditionalMediationAvailable(),false,origin)
  assert.deepEqual(fields.map(x=>x.hint),['username','section-user current-password','email',null],origin)
 }
})

test('only conditional get is disabled in modern capability checks',async()=>{
 const original=Object.freeze({conditionalGet:true,conditionalCreate:true,hybridTransport:true,other:false})
 const explicit=async()=>true
 const key={async getClientCapabilities(){assert.equal(this,key); return original},
            isUserVerifyingPlatformAuthenticatorAvailable:explicit}
 install({key})
 assert.deepEqual({...await key.getClientCapabilities()},{...original,conditionalGet:false})
 assert.equal(key.isUserVerifyingPlatformAuthenticatorAvailable,explicit)
 assert.equal(original.conditionalGet,true)
})

test('handles replacement, re-applied attributes and synchronous focus in open shadow trees',()=>{
 const hooks=install()
 const field=new Input('username webauthn')
 const other=new Input('webAuthn')
 hooks.change([{type:'childList',addedNodes:[container([field]),{},other]}])
 assert.equal(field.hint,'username')
 assert.equal(other.hint,null)
 field.hint='username webauthn'
 hooks.change([{type:'attributes',target:field}])
 assert.equal(field.hint,'username')
 hooks.change([{type:'attributes',target:field}])
 assert.equal(field.writes,2)
 for(const type of ['focus','pointerdown']){
  field.hint='username webauthn'
  hooks[type]({target:{},composedPath:()=>[field,{}]})
  assert.equal(field.hint,'username')
 }
})

test('preserves other hints, codes, password setup and unannotated controls',()=>{
 const hints=['one-time-code','new-password','username','email','off',null,'webauthn-other']
 const fields=hints.map(x=>new Input(x))
 const multi=new Input('section-me username WebAuthn\twebidentity webauthn')
 install({fields:[...fields,multi]})
 assert.deepEqual(fields.map(x=>x.hint),hints)
 assert.ok(fields.every(x=>x.writes===0))
 assert.equal(multi.hint,'section-me username webidentity')
})

test('does not install hooks in an insecure context',()=>{
 const key={isConditionalMediationAvailable:async()=>true}
 const original=key.isConditionalMediationAvailable
 const field=new Input('username webauthn')
 assert.deepEqual(install({secure:false,key,fields:[field]}),{})
 assert.equal(key.isConditionalMediationAvailable,original)
 assert.equal(field.hint,'username webauthn')
})
