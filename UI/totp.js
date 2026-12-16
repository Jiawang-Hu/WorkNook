'use strict'

// Only normalized parameters belong in the vault. Discard QR labels and images.
function decodeBase32(raw){
 const text=raw.replace(/[\s-]/g,'')
 const invalid=()=>Error('请检查设置密钥，使用 A–Z 和 2–7 组成的 Base32 字符串。')
 if(!/^[a-z2-7]+={0,6}$/i.test(text)||text.includes('=')&&text.length%8)throw invalid()
 const secret=text.replace(/=+$/,'').toUpperCase()
 if(secret.length<16)throw Error('密钥太短，请复制网站提供的完整设置密钥。')
 if(secret.length>1024)throw invalid()
 const bytes=[]
 let bits=0,buffer=0
 for(const c of secret){
  buffer=(buffer<<5)|'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c)
  bits+=5
  if(bits>=8){
   bits-=8
   bytes.push(buffer>>bits)
   buffer&=(1<<bits)-1
  }
 }
 if(bits>=5||buffer)throw invalid()
 return {secret,bytes:new Uint8Array(bytes)}
}

function parseTOTP(raw,fromQR=false){
 let key=raw.trim(),algorithm='SHA1',digits=6,period=30
 if(!fromQR&&/^\d{6}(\d{2})?$/.test(key.replace(/\s/g,'')))
  throw Error('这里需要网站提供的设置密钥，不能使用一次性验证码。')
 if(fromQR||key.includes('://')){
  let url
  try{url=new URL(key)}catch{}
  if(url?.protocol!=='otpauth:'||url.host.toLowerCase()!=='totp'||url.username||url.password)
   throw Error('请使用网站设置验证器时提供的 TOTP 二维码或链接。')
  const params=url.searchParams
  if(['secret','algorithm','digits','period'].some(k=>params.getAll(k).length>1)||!params.get('secret'))
   throw Error('验证器链接缺少密钥或包含重复参数。')
  key=params.get('secret')
  algorithm=(params.get('algorithm')??algorithm).toUpperCase().replace(/^SHA-/,'SHA')
  if(!['SHA1','SHA256','SHA512'].includes(algorithm))throw Error('仅支持 SHA1、SHA256 和 SHA512 算法。')
  const length=params.get('digits')??'6',seconds=params.get('period')??'30'
  if(!/^[68]$/.test(length))throw Error('仅支持 6 位或 8 位验证码。')
  if(!/^\d+$/.test(seconds)||Number(seconds)<1||Number(seconds)>999)throw Error('验证码刷新周期应为 1 到 999 秒。')
  digits=Number(length)
  period=Number(seconds)
 }
 return {secret:decodeBase32(key).secret,algorithm,digits,period}
}

function totpURI(config,issuer,account){
 const {secret,algorithm,digits,period}=config
 const label=value=>encodeURIComponent(value.replaceAll(':',' ').trim())
 const site=label(issuer),user=label(account)||'WorkNook'
 return 'otpauth://totp/'+(site?site+':':'')+user+
  '?secret='+encodeURIComponent(secret)+'&algorithm='+algorithm+'&digits='+digits+'&period='+period+
  (site?'&issuer='+site:'')
}

// RFC 6238. Use wall time on every tick, including after sleep or a clock change.
async function totpCode({secret,algorithm,digits,period},now=Date.now()){
 const data=new DataView(new ArrayBuffer(8))
 data.setBigUint64(0,BigInt(Math.floor(now/(period*1000))))
 const key=await crypto.subtle.importKey('raw',decodeBase32(secret).bytes,
  {name:'HMAC',hash:algorithm.replace('SHA','SHA-')},false,['sign'])
 const mac=new DataView(await crypto.subtle.sign('HMAC',key,data))
 const offset=mac.getUint8(mac.byteLength-1)&15
 return String((mac.getUint32(offset)&0x7fffffff)%10**digits).padStart(digits,'0')
}
