const assert=(ok,what)=>{if(!ok)throw new Error(what)}
const click=s=>{assert(!!$(s),'missing '+s);$(s).click()}
const act=name=>click('[data-act="'+name+'"]')
const nav=name=>click('[data-id="'+name+'"]')
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async()=>{await pause(100);for(let i=0;i<30&&busy;i++)await pause(50)}
const provider=async name=>{click('.provider[data-id="'+name+'"]');await wait()}
const submitForm=async()=>{click('button[type=submit]');await wait()}
const navItems=$$('aside.sidebar nav [data-act=nav]')
assert(navItems.length===3&&!$('header [data-act=nav]'),'all modules in sidebar')
assert(navItems[0].getBoundingClientRect().bottom<navItems[1].getBoundingClientRect().top,'vertical navigation')
if(stage==='create')act('new')
if(stage==='start'||stage==='create'){
 const cards=$$('.provider')
 assert(cards.map(el=>el.dataset.id||el.dataset.act).join(',')==='Gmail,Outlook,iCloud,Microsoft 365,QQ 邮箱,custom','provider order')
 assert(cards[0].textContent.includes('Gmail')&&$('#user').required&&$('#pass').type==='password'&&$('button[type=submit]').disabled,'account fields visible before selection')
}
if(stage==='start'){
 const sample={id:uuid(),type:'account',name:'旧示例',url:'https://example.test/',sample:true}
 await native('save',JSON.stringify({items:[sample],showSamples:true}))
 await init()
 assert(section==='mail'&&$('#first'),'first view')
 assert(!db.items.length&&!$('.item')&&!$('#dialog'),'retired example does not appear even with the old setting enabled')
 assert($('.sidebar .settings')&&!('idle' in db)&&!('onLaunch' in db),'settings is available in an empty workspace')
 act('settings')
 assert($('#accountAutofill').checked&&$('#accountAutofill').getAttribute('role')==='switch'&&
  $('#dialog [data-act=checkForUpdates]')?.type==='button','settings offers manual updates separately from saving')
 const version=await native('appVersion')
 assert(/^\d+\.\d+\.\d+$/.test(version)&&$('.settingsVersion')?.textContent==='v'+version,'settings shows the installed bundle version')
 click('.settingsClose')
 assert(!$('#dialog'),'settings closes from its title area')
}
if(stage==='compact'){
 await provider('custom')
 assert($('#url').required&&$('#user').required&&!$('#pass').required,'custom account form')
 $('#user').value='demo@example.com'
 $('#url').value='http://mail.example.com'
 await submitForm()
 assert($('#first')&&!items().length&&!webID,'invalid URL rejected')
 $('#pass').value='temporary'
 await provider('QQ 邮箱')
 assert(!$('#pass').value&&$('#url').disabled&&$('#customURL').hidden,'provider change resets password and disables custom URL')
 $('#user').value='invalid'
 await submitForm()
 assert(!items().length&&!webID,'invalid QQ rejected')
 $('#user').value='123456789'
 $('#user').dispatchEvent(new Event('input',{bubbles:true}))
 assert(!$('#toast').classList.contains('error'),'error cleared while correcting')
 assert($('#first').getBoundingClientRect().bottom<=innerHeight,'compact form fits')
}
if(stage==='browse'){
 await submitForm()
 assert(webID===current()?.id&&!!$('.webbar')&&current().url===providers['QQ 邮箱'],'open QQ after save')
 assert(current().user==='123456789@qq.com'&&!current().pass&&$('.selected b').textContent==='123456789'&&$('.selected small').textContent==='QQ 邮箱','QQ login with optional password')
}
if(stage==='narrow'||stage==='expanded'){
 act('panel')
 await wait()
 assert($('#root').classList.contains('compact')===(stage==='narrow'),'toggle')
 const rect=s=>$(s).getBoundingClientRect()
 assert(rect('.sidebar').right<rect('.library').left&&rect('.library').right<rect('.webPage').left,'independent panes')
 assert(rect('.webbar').bottom<rect('.webPage').top&&rect('.webPage').width>=460,'page below controls')
 if(stage==='narrow')window.compactWidth=rect('.webPage').width
 else assert(rect('.webPage').width<window.compactWidth,'collapse gives the browser more room')
 const details=$('.tabDetails')
 assert(details?.textContent==='邮箱详情'&&details.getBoundingClientRect().right<=innerWidth&&!$('.webbar [data-act=copy]'),'mail details button')
 assert(webID===current().id,'mail preserved')
}
if(stage==='create'){
 await provider('QQ 邮箱')
 assert($('#dialog')&&!webID&&items().length===1&&document.activeElement===$('#user'),'selection alone creates no profile')
 $('#user').value='demo@qq.com'
 $('#pass').value='fake-only'
 assert($('#dialog').scrollHeight===$('#dialog').clientHeight,'all fields visible')
}
if(stage==='switch'){
 await submitForm()
 assert(current().user==='demo@qq.com'&&webID===current().id&&$('.selected b').textContent==='demo','another QQ')
 assert(new Set(items().map(x=>x.id)).size===2,'separate profiles')
 const saved=JSON.parse(await native('load')).items[0]
 assert(saved.pass==='fake-only'&&saved.id===webID&&loginSummary().saved&&loginSummary().user===saved.user,'available at first login')
 act('details')
 click('.mailDetail [data-act=delete]')
 assert($('#dialog h2').textContent==='移除邮箱'&&$('#dialog .hint').textContent.includes(saved.user)&&!$('#pass'),'direct confirmation for selected mailbox')
 act('close')
 await wait()
 act('open')
 await wait()
 assert(webID===saved.id&&items().length===2&&current().pass===saved.pass,'cancel removal preserves mailbox')
}
if(stage==='return'){
 $$('.item')[1].click()
 await wait()
 const id=current().id
 assert(id===items()[1].id&&webID===id,'switch via single click')
 act('details')
 act('edit')
 assert(!webID&&$('#dialog')&&$('#pass').getClientRects().length&&!$('details')&&!$('#user').required,'optional credentials')
 assert($('#pass').type==='password'&&$('#pass').getBoundingClientRect().top<$('#name').getBoundingClientRect().top,'password always visible above alias')
 $('#user').value='office@example.com'
 $('#pass').value='test-only'
 $('#name').value='工作邮箱'
 await submitForm()
 assert(current().name==='工作邮箱'&&!webID&&$('.mailDetail')&&$('.tabStrip'),'rename preserves details and the open tab')
 assert(current().id===id&&!('restore' in current())&&current().pass==='test-only','saved password and mailbox identity')
 act('new')
 await provider('Outlook')
 $('#user').value='discard@example.com'
 $('#pass').value='discarded'
 act('close')
 await wait()
 assert(items().length===2&&!webID&&$('.mailDetail'),'cancel picker returns to details')
 const other=items()[0].id
 await select(other)
 assert(webID===other,'switching back to an open mailbox restores its web tab')
 await run('closeActiveTab')
 await select(id)
 assert(!webID&&$('.mailDetail')&&$('.tabStrip'),'switching back to mailbox details keeps the open tab in the background')
 await select(other)
 assert(!webID&&$('.mailDetail')&&!$('.tabStrip'),'switching back to a closed mailbox leaves its page closed')
 await run('account')
 await run('mail')
 assert(current().id===other&&!webID&&$('.mailDetail')&&!$('.tabStrip'),'returning from another module preserves a closed mailbox')
 await run('open')
 assert(webID===other&&lastTab(other).primary,'open explicitly recreates the primary tab')
 await select(id)
 assert(!webID&&$('.mailDetail')&&$('.tabStrip'),'the other mailbox still shows details')
 await run('open')
}
if(stage==='mailEdit'){
 act('details')
 assert($('[data-key=pass]').textContent==='复制密码'&&$('[data-key=user]').textContent==='复制账号','readable copy actions')
 const eye=$('[data-act=reveal]')
 assert(eye.getAttribute('aria-label')==='显示密码'&&$('#secret').textContent===passwordMask,'mail password starts masked')
 eye.click()
 assert(eye.getAttribute('aria-label')==='隐藏密码'&&$('#secret').textContent==='test-only','eye shows selected mailbox password')
 eye.click()
 assert($('#secret').textContent===passwordMask,'second click masks the password')
 eye.click()
 receive('conceal')
 assert(eye.getAttribute('aria-label')==='显示密码'&&$('#secret').textContent===passwordMask,'conceal masks the revealed password')
 act('edit')
 assert(!$('#engine')&&!$('#dialog').innerText.includes('内核'),'no engine picker')
 assert(!$('#dialog .loginHint')&&!$('#dialog input[type=checkbox]'),'mail editor has no password hint or restore checkbox')
 assert($$('#dialog .foot button').map(b=>b.textContent.trim()).join('/')==='清除登录状态/取消/保存','mail editor offers reset, cancel and save')
 assert($('#pass').type==='password'&&$('#pass').getClientRects().length,'masked password')
}
if(stage==='account'){
 act('close')
 nav('account')
 assert(!current()&&!webID,'account empty')
 act('new')
 const toggle=$('[data-act=extras]')
 assert($('#accountExtras').hidden&&toggle.getAttribute('aria-expanded')==='false'&&toggle.innerText.includes('展开'),'optional fields collapsed')
 assert(toggle.getBoundingClientRect().top>$('#pass').getBoundingClientRect().bottom&&$('.accountOptions').offsetWidth===$('.accountFields').offsetWidth&&toggle.offsetWidth===$('.accountOptions [data-act=setupOTP]').offsetWidth,'paired optional settings after credentials')
 assert($('#pass').required&&$('#pass').type==='password'&&!$('[data-act=generate]'),'manual password entry')
 $('#name').value='Claude Pro'
 $('#user').value='one@gmail.com'
 $('#pass').value='test-manual'
 $('#url').value='claude.ai'
 const key='JBSWY3DPEHPK3PXP'
 const typeKey=async value=>{
  $('#otpKey').value=value
  $('#otpKey').dispatchEvent(new Event('input'))
  await pause(450)
 }
 click('.accountOptions [data-act=setupOTP]')
 await typeKey(key)
 click('#otpDialog [type=submit]')
 assert($('#dialog').totp.secret===key&&!items().length&&$('#pass').value==='test-manual','draft and other inputs preserved')
 act('formEye')
 assert($('#pass').type==='text'&&$('#pass').value==='test-manual','reveal typed password')
 act('formEye')
 act('extras')
 assert(!$('#accountExtras').hidden&&toggle.getAttribute('aria-expanded')==='true'&&document.activeElement===$('#usage'),'open optional fields')
 $('#usage').value='工作'
 $('#note').value='日常写作和代码辅助'
 act('extras')
 assert($('#accountExtras').hidden&&toggle.innerText.includes('已填写')&&$('#pass').type==='password','collapse without clearing')
 await submitForm()
 assert(current().pass==='test-manual'&&current().usage==='工作'&&current().note==='日常写作和代码辅助','save manual password and collapsed fields')
 assert(current().totp.secret===key&&/^\d{3} \d{3}$/.test($('.otpDigits').innerText),'optional 2FA saved at creation')
 act('edit')
 click('.accountOptions [data-act=setupOTP]')
 assert(!$('#otpCurrent').hidden&&$('#otpSetup').hidden&&!$('#otpDialog').innerHTML.includes(key),'manual key masked on reopen')
 click('#otpReveal')
 assert($('#otpSecret').textContent===key,'reveal saved key')
 receive('conceal')
 assert(!$('#otpDialog').innerHTML.includes(key),'key hidden on deactivate')
 click('#otpReplace')
 await typeKey('GEZDGNBVGY3TQOJQ')
 click('#otpDialog .cancel')
 assert(!$('#otpCurrent').hidden&&!$('#otpKey').value&&$('#dialog').totp.secret===key,'cancel replacement returns to saved configuration')
 click('#otpRemove')
 click('#otpDialog [type=submit]')
 assert(!$('#dialog').totp&&current().totp,'only staged for removal')
 await submitForm()
 assert(!current().totp&&$('.otpAdd'),'removed on outer save')
 click('.otpAdd')
 await typeKey('123456')
 assert(!$('#otpError').hidden&&$('#otpDialog .primary').disabled,'reject a code used as a secret')
 click('.otpMethods button:nth-child(2)')
 const file=new File([Uint8Array.from(atob(otpImage),c=>c.charCodeAt(0))],'test.png',{type:'image/png'})
 $('#otpDrop').ondrop({preventDefault(){},dataTransfer:{files:[file]}})
 for(let i=0;i<100&&$('#otpDialog .primary').disabled&&$('#otpError').hidden;i++)await pause(50)
 assert(!$('#otpDialog .primary').disabled,'native QR import '+$('#otpError').textContent)
 await submitForm()
 const config=JSON.parse(await native('load')).items.find(x=>x.id===current().id).totp
 assert(config.secret===key&&config.period===60&&config.digits===8&&config.algorithm==='SHA256','saved QR parameters')
 assert(/^\d{4} \d{4}$/.test($('.otpDigits').innerText)&&!document.body.innerHTML.includes(key),'live code without exposing key')
 act('edit')
 click('.accountOptions [data-act=setupOTP]')
 click('#otpReveal')
 assert($('#otpSecret').textContent===key,'show key from imported QR')
 click('#otpViewQR')
 for(let i=0;i<100&&$('#otpQRPanel').hidden;i++)await pause(50)
 const png=$('#otpQRPanel img').src.split(',')[1]
 assert(png&&!$('#otpDialog').innerHTML.includes(key)&&/^\d{4} \d{4}$/.test($('#otpCurrent .otpDigits').innerText),'QR view hides raw secret and shows current code')
 const restored=parseTOTP(await native('authenticatorQR',png,{source:'drop'}),true)
 assert(Object.keys(restored).length===Object.keys(config).length&&Object.keys(config).every(key=>restored[key]===config[key]),'generated QR decodes to original key and parameters')
 receive('conceal')
 assert($('#otpQRPanel').hidden&&!$('#otpQRPanel img').hasAttribute('src'),'clear QR on deactivate')
 click('#otpDialog [type=submit]')
 click('#dialog .cancel')
 act('reveal')
 assert($('#secret').textContent===current().pass,'reveal')
 act('reveal')
 assert(!document.body.innerText.includes('关联')&&!current().projects,'no links')
 act('settings')
 assert(!$('#samples')&&$('#accountAutofill').checked,'manual suggestions enabled')
 $('#accountAutofill').checked=false
 await submitForm()
 assert(JSON.parse(await native('load')).accountAutofill===false,'remember no suggestions')
 act('settings')
 assert(!$('#accountAutofill').checked,'current suggestion setting')
 $('#accountAutofill').checked=true
 await submitForm()
 assert(JSON.parse(await native('load')).accountAutofill===true,'manual suggestions restored')
 const first=current()
 const other={...first,id:uuid(),user:'two@example.com'}
 db.items.push(other)
 render()
 const more=()=>click(`.accountChildren [data-act=rowMore][data-id="${other.id}"]`)
 assert($$('.accountChildren [data-act=rowMore]').length===2,'one menu per account')
 more()
 assert($$('#rowMenu button').map(b=>b.textContent).join(',')==='编辑账号,移除账号','account actions')
 click('#rowMenu [data-option=edit]')
 assert($('#user').value===other.user&&current().id===first.id,'edit by row even with duplicate names')
 assert($('#accountExtras').hidden&&$('.extrasStatus').textContent==='已填写'&&!$('[data-act=generate]'),'editing keeps optional info collapsed')
 act('extras')
 assert($('#usage').value===other.usage&&$('#note').value===other.note,'preserve optional info')
 $('#name').value='Claude Team'
 await submitForm()
 assert(items().find(x=>x.id===other.id).name==='Claude Team'&&current().name==='Claude Pro','save just the target account')
 more()
 click('#rowMenu [data-option=delete]')
 assert($('#dialog .hint').textContent.includes(other.user)&&items().length===2,'confirm before removing')
 act('close')
 assert(items().length===2&&current().id===first.id,'cancel leaves accounts untouched')
 more()
 click('#rowMenu [data-option=delete]')
 await submitForm()
 assert(items().length===1&&current().id===first.id,'remove only the target account')
}
if(stage==='project'){
 nav('project')
 act('new')
 assert(!$('#dedicated')&&!$('#dialog').textContent.includes('独立浏览环境'),'no environment option when creating a project')
 $('#name').value='工作室'
 click('[name=owner][value="公司"]')
 $('#url').value='demo.example'
 $('#note').value='工作室官网'
 await submitForm()
 assert(current().user==='公司'&&current().url==='https://demo.example/'&&current().dedicated,'project uses a dedicated environment')
 assert(!document.body.innerText.includes('关联')&&!current().projects&&items().length===1,'standalone')
 const studio=current()
 const groups=()=>$$('.projectGroup')
 const search=value=>{$('#q').value=value;$('#q').oninput()}
 assert(groups().length===2&&$$('.projectRows[hidden]').length===0,'both project groups open by default')
 assert($('.emptyGroup')&&$('.filter').hidden&&$('.ownerLabel').textContent==='公司项目','empty group and no redundant filter')
 click('.projectGroup:first-child [data-act=new]')
 assert($('[name=owner]:checked').value==='个人','add to personal group')
 $('#name').value='博客'
 await submitForm()
 const blog=current()
 assert(!$('.projectDetail .field')&&!$('.projectDetail [data-act=open]'),'no empty fields or dead actions')
 assert(listed().map(r=>r.id).join()===[blog.id,studio.id].join()&&!$('.filter').hidden,'group order and filter')
 click('.projectGroup:last-child .groupToggle')
 assert(listed().length===1,'keyboard skips collapsed project rows')
 search('官网')
 assert(current()===studio&&!$('.projectRows').hidden&&groups().length===1,'search notes in folded group')
 search('404')
 assert(!current()&&!$('.projectDetail'),'no stale project when search is empty')
 act('clearSearch')
 assert(current()===blog&&$$('.projectRows')[1].hidden,'clearing restores selection and collapsed group')
 $('#filter').value='公司'
 $('#filter').onchange()
 assert(current()===studio&&groups().length===1,'filter by owner')
 act('new')
 assert($('[name=owner]:checked').value==='公司','use active filter when creating')
 act('close')
 act('clearFilter')
 act('edit')
 click('[name=owner][value="公司"]')
 await submitForm()
 assert(current().id===blog.id&&current().user==='公司'&&!$$('.projectRows')[1].hidden,'moving reveals destination')
 click('.projectGroup:last-child [data-act=new]')
 assert($('[name=owner]:checked').value==='公司','add to company group')
 act('close')
 click('.selected + [data-act=rowMore]')
 click('#rowMenu [data-option=delete]')
 assert($('.hint').textContent.includes(blog.name+' · 公司项目'),'confirm project by name and owner')
 await submitForm()
 assert(current().id===studio.id&&items().length===1,'remove only target project')
 act('edit')
 assert(!$('#dedicated')&&!$('#dialog').textContent.includes('独立浏览环境'),'no environment option when editing a project')
 $('#note').value='官网'
 await submitForm()
 assert(current().id===studio.id&&current().dedicated&&current().note==='官网','editing project details keeps its dedicated identity')
}
if(stage==='tests'){
 act('edit')
 act('delete')
 await submitForm()
 assert(!items().length,'remove')
 nav('mail')
 await wait()
 assert(items().length===2&&current().name==='工作邮箱','mail retained')
 await run('next')
 assert(current()===items()[0]&&!current().name,'switch next')
 await run('previous')
 assert(current().name==='工作邮箱','switch prev')
 $('#q').value='Claude'
 $('#q').oninput()
 assert(!$('.item'),'scoped search')
 await init()
 await wait()
 assert(current()?.name==='工作邮箱'&&current().pass==='test-only'&&!('restore' in current()),'reload last mail')
 nav('account')
 assert(items().length===1&&current().name==='Claude Pro','account retained')
}
if(stage==='google'){
 nav('mail')
 act('new')
 await provider('Gmail')
 const suffix=$('#mailboxSuffix'),user=$('#user')
 const box=suffix.getBoundingClientRect(),field=user.getBoundingClientRect()
 assert(suffix.textContent==='@gmail.com'&&box.width>0&&box.left===field.right&&box.height===field.height,'Gmail suffix inside the right edge of the input')
 user.value='demo@example.com'
 user.dispatchEvent(new Event('input',{bubbles:true}))
 assert(!suffix.getClientRects().length&&user.getBoundingClientRect().width>field.width,'full address uses entire field')
 $('#user').value='test.user'
 user.dispatchEvent(new Event('input',{bubbles:true}))
 assert(suffix.getClientRects().length&&suffix.textContent==='@gmail.com','suffix restored for short username')
 await submitForm()
 assert(current().user==='test.user@gmail.com'&&!current().name&&$('.selected b').textContent==='test.user'&&items().length===3,'Gmail short username saves full address')
 // Simulate an older entry that was created without an address.
 current().user=''
}
if(stage==='labels'){
 const active=current()
 const sample=(name,url,user='')=>({id:uuid(),type:'mail',name,url,user,labelFixture:true})
 const outlook=sample('Outlook 2',providers.Outlook)
 const google=sample('Gmail 2',providers.Gmail)
 const qq=sample('123456789',providers['QQ 邮箱'],'123456789@qq.com')
 const personal=sample('个人邮箱',providers.Outlook,'home@outlook.com')
 active.name='Gmail 1'
 db.items.unshift(outlook,personal,google)
 db.items.splice(4,0,qq)
 const identify=(r,account)=>receive('mailIdentity',{id:r.id,account})
 identify(active,'work.box@gmail.com')
 identify(google,'weekend@gmail.com')
 identify(outlook,'Alex Chen')
 identify(qq,'other@qq.com')
 assert(current()===active&&webID===active.id&&active.user===''&&mailAddress(active)==='work.box@gmail.com','same profile and no automatic credential changes')
 assert($$('.entries b').map(x=>x.textContent).slice(0,5).join(',')==='Alex Chen,个人邮箱,weekend,work.box,123456789','distinct old and new account names')
 assert($$('.entries small').map(x=>x.textContent).slice(0,5).join(',')==='Outlook,home@outlook.com,Gmail,Gmail,QQ 邮箱','no repeated handle')
 assert($('.selected').title==='work.box@gmail.com','full address on hover')
 assert($$('.mailGroup').length===3&&$('.groupToggle strong').textContent==='Outlook','mail grouped by service')
 assert($$('.mailRow .item').every(row=>row.firstElementChild.matches('.logo')),'mail account rows start with the provider logo')
 act('toggleGroup')
 assert($('.mailRows').hidden,'collapse provider')
 $('#filter').value='Gmail'
 $('#filter').onchange()
 assert($$('.mailGroup').length===1&&$$('.item').length===2&&listed().length===2,'service filter')
 act('clearFilter')
 assert($('.mailRows').hidden,'clear filter keeps collapsed state')
 act('toggleGroup')
 act('rowMore')
 assert($('#rowMenu')&&$('[data-option=delete]').dataset.id===outlook.id,'menu targets its row')
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
 assert(!$('#rowMenu')&&current()===active,'dismiss menu without switching mail')
 act('rowMore')
 click('[data-option=edit]')
 assert(formItem===outlook&&current()===active&&!webID,'edit a different row without navigating')
 act('close')
 await wait()
 act('rowMore')
 click('#rowMenu [data-option=delete]')
 assert($('#dialog .hint').textContent.includes('Alex Chen')&&formItem===outlook,'confirm removal of the selected row')
 act('close')
 await wait()
 assert(current()===active&&webID===active.id,'cancel restores previous page')
 act('addToGroup')
 assert($('.provider[aria-pressed=true]').dataset.id==='Outlook'&&!webID,'add within service')
 act('close')
 await wait()
 assert(mailLabel({...qq,name:qq.user}).subtitle==='QQ 邮箱','address as QQ title is not repeated')
 assert(mailLabel({...google,name:'Gmail2',user:'old@gmail.com'}).title==='old','manual address overrides detection')
 assert(mailLabel({...google,name:'team',user:'team@school.edu'}).subtitle==='Gmail · school.edu','workspace domain remains visible')
 $('#q').value='WEEKEND@gmail.com'
 list()
 assert($$('.item').length===1&&$('.item').dataset.id===google.id,'find a detected address')
 $('#q').value=''
 list()
 act('details')
 act('edit')
 assert(!$('#name').value&&$('#user').value==='work.box@gmail.com','automatic title stays editable')
 $('#name').value='工作'
 identify(outlook,'alex@outlook.com')
 assert($('#name').value==='工作'&&$('#dialog'),'background detection keeps editor')
 act('close')
 await wait()
 assert(JSON.parse(await native('load')).items.find(x=>x.id===active.id).detectedAccount==='work.box@gmail.com','detected label persisted')
}
if(stage==='legacy'){
 db.items=db.items.filter(r=>!r.labelFixture)
 await run('details')
 click('.mailDetail [data-act=delete]')
 await submitForm()
 assert(items().length===2&&items().some(x=>x.name==='工作邮箱'),'mailboxes removed independently')
 nav('account')
 const kept=db.items.find(r=>r.type==='mail'&&r.name==='工作邮箱')
 kept.engine='WebKit'
 kept.restore=false
 const example={id:uuid(),type:'mail',name:'旧示例',url:providers.Gmail,user:'test@example.com',sample:true}
 const old={id:uuid(),type:'project',name:'旧项目',user:'个人',url:'https://test.example/',note:'旧备注',tags:[],projects:[]}
 const saved=db.items.find(r=>r.type==='account')
 const secret=saved.pass
 saved.projects=[old.id]
 db.items.unshift(example,old)
 await native('save',JSON.stringify({...db,idle:1,onLaunch:true,showSamples:true,accountAutofill:false}))
 await init()
 await wait()
 assert(!('idle' in db)&&!('onLaunch' in db),'old workspace preferences discarded')
 act('settings')
 assert(!$('#samples')&&!$('#accountAutofill').checked&&!$('[data-act=lock]'),'keeps the saved login suggestion preference and hides retired options')
 $('#accountAutofill').checked=true
 await submitForm()
 const updated=JSON.parse(await native('load'))
 assert(!('showSamples' in updated)&&updated.items.every(r=>!r.sample)&&updated.accountAutofill===true,'saving omits retired examples and preserves login suggestions')
 nav('mail')
 const migrated=items().find(r=>r.id===kept.id)
 assert(migrated&&!('engine' in migrated)&&!('restore' in migrated)&&migrated.user===kept.user&&migrated.pass===kept.pass&&migrated.name===kept.name,'legacy mail preferences dropped without losing mailbox metadata')
 assert(!document.body.innerText.includes('旧示例')&&items().length===2,'only personal mailboxes are shown')
 nav('project')
 assert(current()?.name==='旧项目'&&$('.note').textContent==='旧备注','old record')
 act('edit')
 $('#name').value='已改名'
 await submitForm()
 nav('account')
 assert(current().pass===secret&&!document.body.innerText.includes('已改名'),'old fields intact, independent')
 nav('mail')
 const first=items()[0],firstTab=lastTab(first.id)
 const legacy={id:uuid(),name:'QQ 邮箱',user:'prior@example.com',url:providers['QQ 邮箱'],type:'mail'}
 db.items.push(legacy)
 render()
 await select(legacy.id)
 assert($('.selected b').textContent==='prior'&&$('.selected small').textContent==='QQ 邮箱 · example.com'&&$('.selected').title===legacy.user,'old mailbox label')
 assert(!webID&&$('.mailDetail')&&!$('.tabStrip')&&!$('[data-act=reveal]'),'unopened legacy mailbox starts in details without a password control')
 act('edit')
 $('#name').value='个人'
 await submitForm()
 assert(current()?.id===legacy.id&&current().user===legacy.user,'old profile retained')
 current().name='address.only@qq.com'
 current().user=''
 assert(!webID&&$('.mailDetail'),'editing a closed mailbox preserves details')
 act('edit')
 assert($('#user').value==='address.only@qq.com'&&!$('#name').value,'email stored in old name is editable')
 await submitForm()
 assert(current().id===legacy.id&&current().user==='address.only@qq.com'&&$('.selected b').textContent==='address.only','address-only record survives edit')
 click('.mailDetail [data-act=delete]')
 await submitForm()
 assert(items().length===2&&!items().some(r=>r.id===legacy.id)&&current()===first&&webID===(firstTab?first.id:null),'toolbar removal affects only selected mailbox and preserves the next view')

}
return [stage,section,current()?.name,db.items.length]
