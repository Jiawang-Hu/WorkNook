import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const ctx=vm.createContext({URL,crypto:webcrypto})
vm.runInContext(readFileSync(new URL('../UI/totp.js',import.meta.url),'utf8'),ctx)
const {totpCode,parseTOTP}=ctx
const key='JBSWY3DPEHPK3PXP'
const uri='otpauth://totp/Example:alice@example.com?secret='+key

test('recreate authenticator URI with escaped labels and preserve TOTP settings',()=>{
 const config=parseTOTP(uri+'&period=60&digits=8&algorithm=SHA512')
 const link=ctx.totpURI(config,'示例 & Co','work+me@example.com?secret=other')
 assert.equal(new URL(link).searchParams.get('issuer'),'示例 & Co')
 assert.deepEqual(parseTOTP(link,true),config)
 assert.deepEqual(parseTOTP(ctx.totpURI(config,'',''),true),config)
})

test('RFC 6238 Appendix B, including leading zeroes and 64-bit time',async()=>{
 const base='GEZDGNBVGY3TQOJQ'
 const keys=[base.repeat(2),base.repeat(3)+'GEZA',base.repeat(6)+'GEZDGNA']
 for(const [index,algorithm] of ['SHA1','SHA256','SHA512'].entries()){
  const config=parseTOTP('otpauth://totp/Test?secret='+keys[index]+'&algorithm='+algorithm+'&digits=8')
  for(const [time,...expected] of [
   [59,'94287082','46119246','90693936'],
   [1111111109,'07081804','68084774','25091201'],
   [1111111111,'14050471','67062674','99943326'],
   [1234567890,'89005924','91819424','93441116'],
   [2000000000,'69279037','90698825','38618901'],
   [20000000000,'65353130','77737706','47863826']
  ])assert.equal(await totpCode(config,time*1000),expected[index])
 }
})

test('manual key, QR defaults, custom period boundaries and URI normalization',async()=>{
 const config=parseTOTP(' jbsw-y3dp ehpk 3pxp ')
 assert.deepEqual({...config},{secret:key,algorithm:'SHA1',period:30,digits:6})
 assert.deepEqual(config,parseTOTP(uri,true))
 const custom=parseTOTP(uri+'&period=60&digits=8&algorithm=sha-256',true)
 assert.deepEqual({...custom},{secret:key,period:60,digits:8,algorithm:'SHA256'})
 assert.equal(await totpCode(custom,0),await totpCode(custom,59999))
 assert.notEqual(await totpCode(custom,59999),await totpCode(custom,60000))
 assert.equal(await totpCode(parseTOTP('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'),59000),'287082')
})

test('reject unrelated QR payloads, invalid keys and ambiguous settings',()=>{
 for(const input of [key,'https://example.org/?secret='+key,'otpauth://hotp/Test?secret='+key,
  'otpauth://totp/Test','otpauth-migration://offline?data=x',uri+'&secret='+key,uri+'&digits=7',
  uri+'&algorithm=md5',uri+'&period=0',uri+'&period=2.5',uri+'&period=30&period=60']){
  assert.throws(()=>parseTOTP(input,true))
 }
 for(const input of ['123456','',key+'=',key+'X',key+'01',key+'%','invalid',key+'=ABC']){
  assert.throws(()=>parseTOTP(input))
 }
})

test('countdown, period rollover, click-to-copy at boundary and detached view cleanup',async()=>{
 const config=parseTOTP(key)
 const calls=[]
 let now=25900,tick,ending,restore
 const copy={},refresh={},digits={}
 const hint={textContent:'点击数字复制',classList:new Set()}
 hint.classList.remove=hint.classList.delete
 const ring={firstElementChild:{},style:{setProperty(){}},setAttribute(){},classList:{toggle(_,flag){ending=flag}}}
 const live={
  isConnected:true,
  closest:()=>({querySelector:s=>s==='.otpCopyHint'?hint:s.includes('copy')?copy:refresh}),
  querySelector:s=>s.includes('Digits')?digits:ring
 }
 const ui=vm.createContext({
  window:{},totpCode,Date:{now:()=>now},notify(){},icon(){},report:assert.fail,
  native:async (...args)=>calls.push(args),
  clearTimeout(){},setTimeout(fn,ms){if(ms<=1005)tick=fn;else restore=fn;return 1}
 })
 vm.runInContext(readFileSync(new URL('../UI/authenticator.js',import.meta.url),'utf8'),ui)
 await ui.startOTP(live,config)
 assert.equal(ring.firstElementChild.textContent,5)
 assert.equal(ending,true)
 const old=digits.textContent
 await refresh.onclick()
 assert.equal(digits.textContent,old)
 now=30001
 await tick()
 assert.equal(ending,false)
 assert.equal(ring.firstElementChild.textContent,30)
 assert.notEqual(digits.textContent,old)
 now=60001
 await digits.onclick()
 assert.equal(calls[0][0],'copy')
 assert.equal(calls[0][1],await totpCode(config,now))
 assert.deepEqual({...calls[0][2]},{secret:true,expires:90000})
 assert.equal(hint.textContent,'已复制')
 restore()
 assert.equal(hint.textContent,'点击数字复制')
 now=88000
 await copy.onclick()
 assert.equal(hint.textContent,'已复制，即将过期')
 now=90001
 await tick()
 assert.equal(hint.textContent,'点击数字复制')
 live.isConnected=false
 const last=tick
 tick=null
 await last()
 assert.equal(tick,null)
})
