// Exercise the shipped script with real input elements in an isolated Chrome.
// No Apple events, real browser profile, external site or form submission.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {promisify} from 'node:util'

const chrome=process.platform==='win32'
 ? join(process.env.ProgramFiles,'Google','Chrome','Application','chrome.exe')
 : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const script=readFileSync(new URL('../UI/login-fields.js',import.meta.url),'utf8')

async function runChrome(profile,url,flags=[]){
 const {stdout}=await promisify(execFile)(chrome,[
  '--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
  '--disable-sync','--use-mock-keychain','--user-data-dir='+profile,'--dump-dom',...flags,url
 ],{timeout:20000,windowsHide:true})
 assert.equal(stdout.match(/<body>([^<]*)<\/body>/)?.[1],'passed')
}

function check(fill){
 const user='unit@example.test', password='测试 " & \\ 🧪'
 const form='<h1>Sign in to GitHub</h1><form action="/session" method="post">'+
  '<input id="login_field" name="login" autocomplete="username webauthn">'+
  '<input id="password" type="password" autocomplete="current-password">'+
  '<input type="hidden" name="captcha"><button>Sign in</button></form>'
 const errors=[],events=[]
 const expect=(ok,what)=>{if(!ok)errors.push(what)}
 const mount=()=>{
  document.body.innerHTML=form
  document.forms[0].elements[0].focus()
  events.length=0
  return document.forms[0].elements
 }
 for(const type of ['input','change','submit','click','keydown'])document.addEventListener(type,e=>{
  if(type==='submit')e.preventDefault()
  events.push(type+'-'+e.target.id)
 })
 const run=()=>fill(location.origin,user,password,false,true,location.href)
 expect(fill(location.origin)===0,'delayed rendering')
 let [login,secret]=mount()
 expect(fill(location.origin,'','',true,true)[0]===1&&!login.value&&!secret.value,'read-only probe')
 expect(run()===3&&login.value===user&&secret.value===password,'both fields')
 expect(events.join(',')==='input-login_field,change-login_field,input-password,change-password','fill only')
 const cases={
  'previous account':a=>a.value='other',
  'existing password':(_,b)=>b.value='other',
  'hidden password':(_,b)=>b.hidden=true,
  'disabled':a=>a.disabled=true,
  'read-only':(_,b)=>b.readOnly=true,
  'new password':(_,b)=>b.autocomplete='new-password',
  'verification':(_,b)=>b.autocomplete='one-time-code',
  'OTP':a=>a.form.insertAdjacentHTML('beforeend','<input name="otpCode">'),
  'another form':(_,b)=>b.setAttribute('form','other'),
  'multiple passwords':a=>a.form.insertAdjacentHTML('beforeend','<input type="password">'),
  'cross-origin form':a=>a.form.action='https://other.example/',
  'cross-origin button':a=>a.form.querySelector('button').formAction='https://other.example/',
  'verification page':()=>document.querySelector('h1').innerText='Verify your identity'
 }
 for(const [label,change] of Object.entries(cases)){
  const [a,b]=mount()
  change(a,b)
  const before=[a.value,b.value]
  expect(run()===0&&!events.length&&before[0]===a.value&&before[1]===b.value,label)
 }
 mount()
 expect(fill('https://other.example',user,password)===0&&!events.length,'wrong origin')
 ;[login,secret]=mount()
 login.oninput=()=>login.form.action='https://other.example/'
 expect(run()===1&&!secret.value,'action changed on input')
 ;[login,secret]=mount()
 secret.remove()
 expect(fill(location.origin,'','',true,true)[0]===1&&fill(location.origin,user,'',false,true)===1&&
        login.value===user&&events.length===2,'username-only step')
 history.replaceState(null,'','/')
 const probe=()=>fill(location.origin,'','',true,true,location.href)
 for(const [name,markup,mask] of [
  ['login and create combined','<form><h2>登录或创建账号</h2><input type="email"><button>继续</button></form>',1],
  ['signup only','<form><h2>创建账户</h2><input type="email"><button>继续</button></form>',0],
  ['welcome back','<form><h2>Welcome back</h2><input type="email"></form>',1],
  ['search-style username','<form><input type="search" autocomplete="username webauthn"><input type="password"><button>Sign in</button></form>',3],
  ['ordinary search','<form><input type="search"><button>Sign in</button></form>',0],
  ['explicit search role','<form role="search"><input type="search" autocomplete="username"><button>Sign in</button></form>',0],
  ['fieldset inside page form','<form><fieldset><legend>Sign in</legend><input name="username"><input type="password"></fieldset><footer><input type="email"><button>Subscribe</button></footer></form>',3],
  ['phone without country code','<form><input autocomplete="username" placeholder="Email/Phone (without country code)"><button>Log In</button></form>',1],
  ['area prefix alongside phone','<input type="tel" placeholder="请输入手机号"><input name="web-login-area-code-input" value="+86"><input placeholder="请输入验证码">',1],
  ['never replace area prefix','<input name="area_code"><input type="tel" placeholder="请输入手机号"><button>登录</button>',0],
  ['page-wide form','<form><fieldset class="loginForm"><input name="LoginUserName"><input name="LoginPassword" type="password"><button>Sign In</button></fieldset><footer><input type="email"><button>Subscribe</button></footer></form>',3],
  ['page-wide form footer','<form><footer><input type="email"><button>Subscribe</button></footer><fieldset class="loginForm"><input name="LoginUserName"><input name="LoginPassword" type="password"><button>Sign In</button></fieldset></form>',0],
  ['external submitter still blocked','<form><fieldset class="loginForm"><input name="username"><input type="password"></fieldset><button formaction="https://other.example">Login</button></form>',0],
  ['text control magic link','<form><input type="email"><div>Send me a magic link</div></form>',1],
  ['text control sign in','<div role="dialog"><input><div>Sign in</div></div>',1],
  ['input incorrectly marked as new','<form><input name="username" autocomplete="new-password"><input type="password" autocomplete="current-password"><button>登录</button></form>',3],
  ['text new password remains blocked','<form><input type="text" placeholder="New password" autocomplete="new-password"><button>登录</button></form>',0],
  ['new identifier on signup','<form><input name="username" autocomplete="new-password"><button>注册</button></form>',0],
  ['invisible clone','<form><input autocomplete="username"><input type="password"><input type="email" style="width:1px;height:1px;padding:0;border:0"><button>登录</button></form>',3],
  ['search CSS reset','<form><input class="webkit-search-reset" type="email" data-testid="login/email-input"><button>Continue with email</button></form>',1],
  ['background field by dialog','<input class="el-input__inner"><form><input placeholder="手机号"><button>注册/登录</button></form>',0],
  ['outside form','<div class="login-container"><form><label>+86<input placeholder="输入手机号"></label></form><span>新用户可直接登录</span></div><input class="search-input">',1],
  ['sibling next','<div><h1>登录</h1><form><input name="account" aria-label="请输入电子邮件或电话号码"><input type="password" hidden></form><button>下一步</button></div>',1],
  ['JS no-op','<form action="javascript:void(0)"><input type="email"><button>继续</button></form>',1],
  ['JS action','<form action="javascript:void(0);alert(1)"><input type="email"><button>继续</button></form>',0],
  ['image code separate','<form><input name="username"><input type="password"><input name="captcha"><button>登录</button></form>',3],
  ['never fill image code','<form><input name="captcha"><input name="username"><input type="password"><button>登录</button></form>',0],
  ['background search','<input class="search-input" placeholder="登录探索更多内容"><div class="login-container"><button>登录</button></div>',0],
  ['email-first', '<h1>追问未来</h1><form><input type="email" autocomplete="email" placeholder="输入您的电子邮箱"><button>继续</button></form>',1],
  ['label-only', '<form><label>工作邮箱<input></label><button>Next</button></form>',1],
  ['sms contact only','<form><input type="tel" name="username" placeholder="手机号"><input type="tel" placeholder="输入 6 位短信验证码"><button>登录/注册</button></form>',1],
  ['sms code never filled','<form><input type="tel" autocomplete="one-time-code"><input name="username" type="tel"><button>登录</button></form>',0],
  ['phone-first', '<form><input type="tel" aria-label="手机号码"><button>下一步</button></form>',1],
  ['staged form','<form><input autocomplete="email"><button>Continue</button></form><form hidden><input type="password" autocomplete="new-password"></form>',1],
  ['password-only','<form><input type="password" autocomplete="current-password"></form>',2],
  ['unlabelled form','<form><input id="first"><input type="password"><button>登录</button></form>',3],
  ['hidden hint and masked form action','<form action="/login"><input name="identifier" autocomplete="username"><input type="hidden" name="action"><input type="password" hidden><button>Next</button></form>',1],
  ['staged invisible current password','<h2>登录</h2><form><input type="email" autocomplete="username"><input type="password" aria-hidden="true" style="opacity:0" autocomplete="current-password"></form>',1],
  ['responsive duplicate','<input autocomplete="username"><input type="password"><div hidden><input autocomplete="username"><input type="password"></div>',3],
  ['aria reference','<form><span id="id1">Phone number</span><input aria-labelledby="id1"><button>Next</button></form>',1],
  ['label outside form','<span id="id1">Email address</span><form><input aria-labelledby="id1"><button aria-label="Continue"></button></form>',1],
  ['custom dialog','<div role="dialog"><input><input type="password"><div role="button">登入</div></div><input type="email">',3],
  ['Korean mobile step','<form><input type="tel"><button>다음</button></form>',1],
  ['formless multilingual','<section><input placeholder="Correo"><button>Continuar</button></section>',1],
  ['unlabelled pair','<form><input><input type="password"></form>',3],
  ['separate form owner','<input form="a" autocomplete="username"><form id="a"><input type="password"></form>',3],
  ['masked unsafe form action','<form action="https://other.example/"><input name="username"><input name="action" type="hidden"><input type="password"></form>',0],
  ['masked unsafe external button','<form id="f"><input name="username"><input name="elements" type="hidden"><input type="password"></form><button form="f" formaction="https://other.example/">Sign in</button>',0],
  ['ambiguous owner','<input form="missing" autocomplete="username"><input type="password">',0],
  ['password step with fixed login','<form><input type="password" autocomplete="current-password"><input type="hidden" autocomplete="username" value="unit@example.test"></form>',2],
  ['password step with read-only login','<form><input type="password" autocomplete="current-password"><input readonly name="email" value="unit@example.test"></form>',2],
  ['new password reset','<form><input type="password" placeholder="Confirm password"></form>',0],
  ['PIN','<form><input type="password" aria-label="PIN"><button>Login</button></form>',0],
  ['promo','<form><input name="promoCode"><button>Login</button></form>',0],
  ['payment','<form><input autocomplete="cc-number"><button>Login</button></form>',0],
  ['search on login','<form><input name="q" placeholder="Search"><input type="password"><button>Sign in</button></form>',0],
  ['password reveal','<form><input type="text" name="password"><button>Sign in</button></form>',0],
  ['text search','<form><input placeholder="搜索"><button>登录</button></form>',0],
  ['newsletter','<form><input type="email"><button>Subscribe</button></form>',0],
  ['registration','<h1>注册</h1><form><input type="email"><button>继续</button></form>',0],
  ['verification','<form><input placeholder="邮箱验证码"><button>下一步</button></form>',0],
  ['different submit destination','<form action="https://other.example"><input type="email"><button>Continue</button></form>',0],
  ['two identifiers','<form><input type="email"><input name="username"><button>Continue</button></form>',0]
 ]){
  document.body.innerHTML=markup
  const entry=document.querySelector('input')
  entry.focus()
  events.length=0
  expect((probe()?.[0]||0)===(mask===3?1:mask)&&!entry.value,name+' inspect')
  const filled=run()
  for(const el of document.querySelectorAll('input[type=password]')){
   if(!el.getClientRects().length||el.getAttribute('aria-hidden')==='true')expect(!el.value,name+' hidden password')
   else if(mask===3)expect(el.value===password,name+' password')
  }
  expect(filled===mask&&entry.value===(mask&1?user:mask===2?password:'')&&!events.some(s=>/^(click|submit|keydown)/.test(s)),name+' fill')
 }
 const review=(id,confirmed=false)=>fill(location.origin,user,password,false,true,location.href,false,false,id,confirmed)
 for(const attributes of ['type="hidden" autocomplete="username"','readonly name="email"','name="username"']){
  document.body.innerHTML='<form><input '+attributes+' value="other"><input type="password" autocomplete="current-password"></form>'
  const [selected,target]=document.querySelectorAll('input')
  target.focus()
  events.length=0
  expect(probe()[0]===2&&review('first')===-1&&!target.value&&!events.length,'mismatch requires confirmation '+attributes)
  expect(review('different',true)===0&&!target.value,'approval belongs to the pending selection')
  selected.value='changed'
  expect(review('first',true)===0&&!target.value,'reject changed account after prompt')
  expect(review('second')===-1&&review('second',true)===2&&target.value===password&&
    selected.value==='changed'&&events.join(',')==='input-,change-','only the password is filled '+attributes)
  target.value=''
  expect(review('second',true)===0&&!target.value,'approval is one-time')
  expect(review('third')===-1,'can request a new approval')
  target.form.action='https://other.example/'
  expect(review('third',true)===0&&!target.value,'form origin is rechecked after approval')
 }
 document.body.innerHTML='<form><input type="hidden" name="identifier" value="new@example.test"><input type="password" autocomplete="current-password"></form>'
 const [chosen,mailPassword]=document.querySelectorAll('input')
 mailPassword.focus()
 const inspectMail=()=>fill(location.origin,'','',true,false,location.href)
 events.length=0
 const offer=inspectMail()
 expect(offer.mailUser==='new@example.test'&&offer.bounds[0]===2&&!mailPassword.value&&!events.length,'identify a different mailbox without filling')
 expect(!probe().mailUser,'account inspection stays separate')
 chosen.value=''
 expect(!inspectMail().mailUser,'missing mail identity')
 mailPassword.autocomplete='one-time-code'
 expect(!inspectMail(),'skip OTP')
 mailPassword.autocomplete='current-password'
 mailPassword.value='fixture'
 expect(!inspectMail()&&!events.length,'leave entered passwords alone')
 document.body.innerHTML='<div id="component"></div>'
 const shadow=document.querySelector('#component').attachShadow({mode:'open'})
 shadow.innerHTML='<form><input placeholder="Email address"><button>Continue</button></form>'
 shadow.querySelector('input').focus()
 expect(probe()[0]===1&&run()===1&&shadow.querySelector('input').value===user,'open shadow component')
 document.body.innerHTML='<form><div id="id"></div><div id="secret"></div><button>Sign in</button></form>'
 const first=document.querySelector('#id').attachShadow({mode:'open'})
 const second=document.querySelector('#secret').attachShadow({mode:'open'})
 first.innerHTML='<input autocomplete="username">'
 second.innerHTML='<input type="password">'
 first.querySelector('input').focus()
 expect(probe()[0]===1&&run()===3&&second.querySelector('input').value===password,'paired components')
 first.querySelector('input').value=second.querySelector('input').value=''
 document.forms[0].action='https://other.example'
 expect(!probe()&&!run()&&!second.querySelector('input').value,'component cross-site form')
 history.replaceState(null,'','/login/email')
 document.body.innerHTML='<form><input name="username"><input type="password" autocomplete="new-password"><button>登录</button></form>'
 const conflict=document.querySelector('input')
 conflict.focus()
 const allowOnce=()=>fill(location.origin,user,password,false,true,location.href,false,true)
 expect(probe()[0]===3&&!run()&&!conflict.value,'conflicting login needs separate confirmation')
 document.querySelector('button').textContent='注册'
 expect(!probe()&&!allowOnce()&&!conflict.value,'reject registration even with prior confirmation')
 document.querySelector('button').textContent='登录'
 document.querySelector('input[type=password]').placeholder='新密码'
 expect(!probe()&&!allowOnce(),'reject real new password')
 document.querySelector('input[type=password]').placeholder='密码'
 expect(allowOnce()===3&&conflict.value===user,'confirmed mislabeled login')
 document.body.innerHTML='<form><input name="username" value="other"><div class="login-panel"><input type="password"></div></form>'
 document.querySelector('input[type=password]').focus()
 expect(review('nested')===-1&&!document.querySelector('input[type=password]').value,'nested password wrapper requires confirmation')
 document.body.innerHTML='<form class="login-form"><input name="email" placeholder="邮箱账号或手机号码"><input type="password" autocomplete="new-password" placeholder="输入密码"><input id="pwdtext" placeholder="输入密码"><div>登  录</div></form>'
 const [mail,masked,revealed]=document.querySelectorAll('input')
 mail.focus()
 expect(probe()?.[0]===3&&!run(),'embedded-style login needs review')
 revealed.focus()
 expect(!probe()&&!allowOnce(),'never write to reveal control')
 masked.focus()
 expect(allowOnce()===3&&mail.value===user&&masked.value===password&&!revealed.value,'only the masked field receives password')
 document.body.innerHTML='<div class="login-box"><input placeholder="用户名/邮箱/手机号"><input type="password" autocomplete="new-password"><a>登录</a></div>'
 history.replaceState(null,'','/resources/login.html')
 document.querySelector('input').focus()
 expect(probe()?.[0]===3&&!run(),'html login route')
 history.replaceState(null,'','/reset-password')
 expect(!probe()&&!allowOnce(),'same controls on reset path')
 history.replaceState(null,'','/')
 mount()
 expect(fill(location.origin,'','',true,true,location.origin)?.[0]===1,'bare host URL')
 expect(!fill(location.origin,'','',true,true,location.origin+'/?other'),'different query')
 ;[login,secret]=mount()
 login.oninput=()=>secret.placeholder='One-time code'
 expect(run()===1&&!secret.value,'control changed during fill')
 document.body.textContent=errors.length?errors.join(', '):'passed'
}

test('Chrome fills login fields once and skips unrelated or unsafe forms',{skip:!existsSync(chrome)},async()=>{
 const profile=mkdtempSync(join(tmpdir(),'nook-account-'))
 const server=createServer((request,response)=>{
  if(request.url!=='/login'||request.method!=='GET')return response.writeHead(404).end()
  response.setHeader('Content-Type','text/html; charset=utf-8')
  response.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'")
  response.end(`<!doctype html><body><script>addEventListener('load',()=>{(${check})(${script})})</script>`)
 })
 try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  await runChrome(profile,'http://127.0.0.1:'+server.address().port+'/login')
 }finally{
  server.close()
  rmSync(profile,{recursive:true,force:true,maxRetries:3})
 }
})
