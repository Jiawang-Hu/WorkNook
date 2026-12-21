'use strict'
const {BrowserWindow,WebContentsView,session,net,ipcMain,shell,dialog,powerMonitor}=require('electron')
const path=require('node:path')
const os=require('node:os')
const {spawn}=require('node:child_process')
const {web,loginOrigin,locationFor,outlookPlaceholder,officeMailHosts,
  mailboxProvider,mailboxLoginComplete}=require('./policy.cjs')
const {uuid}=require('./vault.cjs')
const {SiteConnections}=require('./connections.cjs')
const outlook='https://outlook.live.com/mail/'
const picker=outlook+'?prompt=select_account'
const gmail='https://mail.google.com/'
const icloud='https://www.icloud.com/mail/'
const builtin=['mail.google.com','mail.qq.com','outlook.live.com','outlook.office.com','www.icloud.com']
const secure={sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}
const retryDelays=[4000,10000,25000]
const transientErrors=new Set([-7,-21,-100,-101,-102,-103,-104,-105,-106,-109,-118,-130,-137,-324])
function valid(raw) { try { return web(raw) } catch { return null } }
function mailboxAddress(row) {
  const user=row.user?.trim() || (/^[^@\s]+@[^@\s]+$/.test(row.name?.trim()||'')?row.name.trim():'')
  if (!row.loginInput && ['outlook.live.com','outlook.office.com'].includes(valid(row.url)?.host) && outlookPlaceholder(user)) return ''
  return user
}
function outlookLanding(raw) {
  const url=valid(raw)
  return url?.origin==='https://www.microsoft.com' && url.pathname.toLowerCase().split('/').includes('outlook')
}

// The unnumbered /mail/ entry is also reachable before sign-in. Confirm the
// Google account menu in Gmail's header without reading the displayed account.
function gmailMailboxReady(expectedURL) {
  if (location.href!==expectedURL || location.origin!=='https://mail.google.com') return false
  const visible=el=>el.getClientRects().length && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
  if ([...document.querySelectorAll('input[type="password"],#identifierId')].some(visible)) return false
  return [...document.querySelectorAll('#gb a[href]')].some(link=>{
    const url=new URL(link.href,location.href)
    return url.origin==='https://accounts.google.com' && url.pathname==='/SignOutOptions' && visible(link)
  })
}

// Check for an authenticated custom webmail page without reading its account.
function customMailboxReady(expectedURL) {
  if (location.href!==expectedURL) return false
  const visible=el=>el.getClientRects().length && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
  if ([...document.querySelectorAll('input[type="password"]')].some(visible)) return false
  if (document.head?.querySelectorAll('meta[name="worknook-mailbox-account"]').length===1) return true
  if (document.querySelector('#layout-menu #taskmenu a.logout')) return true
  return [...document.querySelectorAll('header,[role="banner"]')].some(banner=>
    visible(banner) && !banner.closest('main,article,section,[role="main"]') &&
    banner.querySelector('a[rel~="logout"],a[href$="/logout"],a[href$="/signout"],button[data-action="signout"]'))
}

async function iCloudMailboxReady(expectedURL) {
  if (location.href!==expectedURL || !['https://www.icloud.com','https://www.icloud.com.cn'].includes(location.origin)) return false
  const server=location.hostname==='www.icloud.com.cn'?'https://setup.icloud.com.cn':'https://setup.icloud.com'
  const response=await fetch(server+'/setup/ws/1/validate',{
    method:'POST',credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)
  })
  if (!response.ok) return false
  const session=await response.json()
  return !!session.dsInfo && !session.dsInfo.locked && !session.hsaChallengeRequired && session.webservices?.mail?.status==='active'
}

// A focused iframe's input bounds are relative to that frame's viewport.
// Walk its focused owners in the enclosing documents, including cross-origin
// frames. Only geometry crosses origins; the form and credentials stay isolated.
const focusedFrameBounds=`(()=>{
  let el=document.activeElement
  while(el?.shadowRoot?.activeElement)el=el.shadowRoot.activeElement
  if(!['iframe','frame'].includes(el?.localName))return null
  const r=el.getBoundingClientRect()
  if(!el.offsetWidth||!el.offsetHeight||!el.clientWidth||!el.clientHeight||
     el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false)return null
  const sx=r.width/el.offsetWidth,sy=r.height/el.offsetHeight
  return {x:r.left+el.clientLeft*sx,y:r.top+el.clientTop*sy,sx,sy,
    width:el.clientWidth,height:el.clientHeight}
})()`
async function fieldBounds(page,frame,{x,y,width,height}) {
  if (![x,y,width,height].every(Number.isFinite) || width<=0 || height<=0) return
  for (let owner=frame;owner!==page.wc.mainFrame;) {
    const parent=owner.parent
    if (!parent || owner.detached || parent.detached) return
    const r=await parent.executeJavaScript(focusedFrameBounds)
    if (!r || ![r.x,r.y,r.sx,r.sy,r.width,r.height].every(Number.isFinite) || r.sx<=0 || r.sy<=0 ||
        x+width<=0 || y+height<=0 || x>=r.width || y>=r.height) return
    x=r.x+x*r.sx
    y=r.y+y*r.sy
    width*=r.sx
    height*=r.sy
    owner=parent
  }
  const zoom=page.wc.getZoomFactor()
  return {x:x*zoom,y:y*zoom,width:width*zoom,height:height*zoom}
}

class Browser {
  constructor(win,vault,assets,send,shortcuts,testing=false) {
    Object.assign(this,{win,vault,assets,send,shortcuts,profiles:new Map(),pages:new Map(),selectedTabs:new Map(),
      standby:new Map(),sleeping:new Map(),proxyRoutes:new Map(),retired:new Set(),current:null,online:net.isOnline(),testing,
      lowMemory:!testing&&os.freemem()<Math.min(1024**3,os.totalmem()*.08)})
    this.connections=new SiteConnections(this)
    ipcMain.on('mail-field',(e,data)=>this.login(e,data).catch(()=>{
      this.dismiss()
      if (!this.win.isDestroyed()) this.send('materialError',{message:'无法显示登录建议，请从邮箱详情复制账号。'})
    }))
    // A submit can navigate immediately and destroy its renderer. Acknowledge
    // the identifier while its original document and frame are still live.
    ipcMain.on('mail-login-input',(event,value)=>{
      event.returnValue=false
      const page=this.current,frame=event.senderFrame
      if (!page?.mail || page.wc!==event.sender || !frame || frame.detached ||
          page.error || page.reconnecting || !page.committed || typeof value!=='string' ||
          !this.win.isFocused() || !/^[^\s\x00-\x1f\x7f]{1,240}$/.test(value)) return
      const row=this.record(page.id)
      const origin=row&&loginOrigin(row.url,page.wc.getURL(),frame.url)
      if (!origin || origin!==frame.origin || this.selectedTabs.get(page.id)!==page.tab) return
      page.mailLogin={value,expires:performance.now()+900000}
      page.iCloudAuthenticated=false
      page.edited=true
      page.retry=false
      event.returnValue=true
    })
    ipcMain.on('page-edited',event=>{
      const page=[...this.pages.values()].find(page=>page.wc===event.sender)
      if (page && event.senderFrame && valid(event.senderFrame.url)) {
        page.edited=true;page.retry=false;clearTimeout(page.deadline)
      }
    })
    this.network=setInterval(()=>this.checkNetwork().catch(()=>{}),3000)
    if (!testing) this.watchNativeNetwork()
    this.onResume=()=>{this.connections.reset();this.connections.returned();this.recover()}
    powerMonitor.on('resume',this.onResume)
    win.on('move',()=>this.dismiss())
    win.on('resize',()=>this.dismiss())
    win.on('hide',()=>this.dismiss())
    win.on('minimize',()=>this.dismiss())
    win.on('focus',()=>{
      if(this.current) {this.update(this.current);this.showQQMode(this.current)}
      this.connections.returned();this.prepareStandby()
    })
  }
  get state() { return this.vault.state }
  get recent() { return this.state.recent }
  record(id) {
    return this.state?.db.items.find(r=>r.id===id && (r.type==='mail'||r.type==='project'))
  }
  watchNativeNetwork() {
    const helper=path.join(__dirname.endsWith('.asar')?path.dirname(__dirname):this.assets,'MaterialPicker.exe')
    const child=spawn(helper,['--watch-network'],{windowsHide:true,stdio:['pipe','pipe','ignore']})
    this.nativeWatcher=child
    child.on('error',()=>{})
    child.stdin.on('error',()=>{})
    let buffer=''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{
      buffer+=chunk
      let at
      while ((at=buffer.indexOf('\n'))>=0) {
        const event=buffer.slice(0,at).trim();buffer=buffer.slice(at+1)
        if (event==='low-memory'||event==='normal-memory') {
          this.nativeLowMemory=event==='low-memory'
          this.checkNetwork().catch(()=>{})
        } else if (event==='network'||event==='proxy') {
          this.connections.reset()
          const page=this.current
          const refresh=event==='proxy'&&page?page.wc.session.forceReloadProxyConfig():Promise.resolve()
          refresh.catch(()=>{}).then(()=>{
            if (page && this.current===page && net.isOnline()) {
              if (!this.recover(page) && event==='proxy' && page.retry && !page.committed && page.wc.isLoadingMainFrame())
                this.load(page,page.request,true,true)
            }
            this.checkNetwork().catch(()=>{})
          })
        }
      }
    })
  }
  profile(row) {
    if (this.profiles.has(row.id)) return this.profiles.get(row.id)
    const ses=session.fromPartition('persist:nook-'+row.id)
    this.retired.delete(row.id)
    ses.setPermissionCheckHandler((wc,p)=>p==='clipboard-sanitized-write')
    ses.setPermissionRequestHandler(async (wc,p,done,details)=>{
      const url=valid(details.requestingUrl||wc.getURL())
      if (p==='clipboard-sanitized-write') return done(true)
      const label={media:'摄像头或麦克风',notifications:'通知',geolocation:'位置','clipboard-read':'剪贴板'}[p]
      if (!label || this.current?.wc!==wc || url?.protocol!=='https:' || !details.isMainFrame) return done(false)
      const result=await dialog.showMessageBox(this.win,{message:url.host+' 请求访问'+label,buttons:['拒绝','允许'],cancelId:0})
      const allowed=result.response===1 && this.current?.wc===wc && valid(wc.getURL())?.origin===url.origin
      if (allowed && p==='media') this.current.mediaUsed=true
      done(allowed)
    })
    ses.registerPreloadScript({type:'frame',filePath:path.join(this.assets,'page-preload.cjs'),matches:['https://*/*','http://*/*']})
    if (row.type==='mail') {
      const name=builtin.includes(web(row.url).hostname)?'builtin.cjs':'custom.cjs'
      ses.registerPreloadScript({type:'frame',filePath:path.join(this.assets,name),matches:['https://*/*']})
    }
    const owner=wc=>[...this.pages.values()].find(page=>page.wc===wc)
    ses.webRequest.onBeforeRequest((d,cb)=>{
      const page=owner(d.webContents)
      if (page && d.resourceType==='mainFrame' && d.method!=='GET') {
        page.submitted=true;page.retry=false;clearTimeout(page.deadline)
      }
      const inbox=row.url===outlook && d.webContents?.getURL()?.startsWith(outlook)
      const ad=/^https?:\/\/(?:[\w-]+\.)*(?:adnxs\.com|taboola\.com|3lift\.com|srtb\.msn\.com)\//i.test(d.url) ||
        /^https:\/\/outlook\.live\.com\/ows\/[^/]+\/OutlookOptions\/AdsAggregate[/?#]?/.test(d.url) ||
        /\/owa\.MailBoot~MessageAdList\.json([?#]|$)/.test(d.url)
      cb({cancel:!!inbox && ad && d.resourceType!=='mainFrame'})
    })
    ses.webRequest.onHeadersReceived((d,cb)=>{
      const page=owner(d.webContents)
      // Once real response headers arrive, a slow body or login challenge
      // must finish naturally. Redirect handling retains only Gmail's canonical GETs.
      if (page && d.resourceType==='mainFrame' && (d.statusCode<300 || d.statusCode>=400)) {
        page.retry=false;clearTimeout(page.deadline)
      }
      cb({})
    })
    if (row.type==='mail' && row.url===icloud) {
      ses.webRequest.onCompleted({urls:['https://setup.icloud.com/setup/ws/1/accountLogin*','https://setup.icloud.com.cn/setup/ws/1/accountLogin*']},d=>{
        if (d.method!=='POST' || d.statusCode!==200 || valid(d.url)?.pathname!=='/setup/ws/1/accountLogin') return
        const page=owner(d.webContents)||[...this.pages.values()].find(page=>page.wc.id===d.webContentsId)
        if (!page || this.selectedTabs.get(page.id)!==page.tab || !page.mailLogin ||
            mailboxProvider(page.home,page.wc.getURL())!=='icloud') return
        page.iCloudAuthenticated=true
        this.readMailboxSession(page)
      })
    }
    this.profiles.set(row.id,ses)
    return ses
  }
  async checkNetwork() {
    const online=net.isOnline(),changed=online!==this.online
    this.online=online
    const free=os.freemem(),total=os.totalmem(),lowMemory=!this.testing&&(this.nativeLowMemory||free<Math.min(1024**3,total*.08))
    const critical=!this.testing&&free<Math.min(512*1024**2,total*.04)
    if (critical && !this.criticalMemory) this.releaseIdle().catch(()=>{})
    this.criticalMemory=critical
    if (lowMemory!==this.lowMemory) {
      this.lowMemory=lowMemory
      if (lowMemory) {
        clearTimeout(this.standbyTimer)
        for (const view of this.standby.values()) view.webContents.close()
        this.standby.clear()
      } else { this.connections.pump();this.prepareStandby() }
    }
    if (!this.state) return
    if (changed) this.connections.reset()
    if (online && changed) this.recover()
    const page=this.current
    if (page?.mail) this.syncMailIdentity(page)
    if (!online || !page || this.checkingProxy) return
    this.checkingProxy=true
    try {
      const origin=web(page.home).origin
      const route=await page.wc.session.resolveProxy(origin)
      const previous=this.proxyRoutes.get(origin)
      this.proxyRoutes.set(origin,route)
      if (previous!==undefined && previous!==route) {
        this.connections.reset()
        if (this.current===page && !this.recover(page) && page.retry && !page.committed && page.wc.isLoadingMainFrame())
          this.load(page,page.request,true,true)
      }
    } finally { this.checkingProxy=false }
  }
  prefetch(ids) {
    this.connections.schedule(ids)
    this.prepareStandby()
  }
  prime(id) {
    this.connections.prioritize(id)
    this.prepareStandby(id)
  }
  newView(row) {
    return new WebContentsView({webPreferences:{...secure,session:this.profile(row),nodeIntegrationInSubFrames:true}})
  }
  async releaseIdle() {
    const eligible=page=>this.current!==page && !page.wc.isDestroyed() && page.hasContent && !page.wc.isLoading() &&
      !page.wc.isCurrentlyAudible() && !page.edited && !page.submitted && !page.mediaUsed && !page.error &&
      performance.now()-page.hiddenSince>=1800000
    let released=0
    const candidates=[...this.pages.values()].sort((a,b)=>a.hiddenSince-b.hiddenSince)
    for (const page of candidates) {
      if (released>=2 || !eligible(page)) continue
      let timer
      const playing=await Promise.race([
        Promise.all(page.wc.mainFrame.framesInSubtree.map(frame=>frame.executeJavaScript(
          '[...document.querySelectorAll("video,audio")].some(media=>!media.paused&&!media.ended)').catch(()=>true))),
        new Promise(resolve=>{timer=setTimeout(()=>resolve([true]),1000)})
      ])
      clearTimeout(timer)
      if (playing.some(Boolean) || !eligible(page) || this.pages.get(page.tab)!==page) continue
      const history=page.wc.navigationHistory,entries=history.getAllEntries(),index=history.getActiveIndex()
      if (index<0 || !entries.length) continue
      this.sleeping.set(page.tab,{id:page.id,entries,index,url:page.url,location:page.location})
      this.pages.delete(page.tab)
      clearTimeout(page.timer);clearTimeout(page.deadline)
      clearTimeout(page.outlookTimer)
      page.wc.close()
      released++
    }
  }
  prepareStandby(preferred) {
    clearTimeout(this.standbyTimer)
    if (!this.state || this.lowMemory) return
    const gib=os.totalmem()/1024**3,target=this.testing?2:gib>=32?24:gib>=16?16:8
    const open=new Set([...this.pages.values(),...this.sleeping.values()].map(page=>page.id))
    const candidates=this.state.db.items.filter(row=>(row.type==='mail'||row.type==='project') && valid(row.url) && !open.has(row.id))
    if (preferred) candidates.sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred))
    const selected=candidates.slice(0,target),ids=new Set(selected.map(row=>row.id))
    for (const [id,view] of this.standby) if (!ids.has(id)) { view.webContents.close();this.standby.delete(id) }
    const next=selected.find(row=>!this.standby.has(row.id))
    if (!next) return
    this.standbyTimer=setTimeout(()=>{
      if (this.lowMemory || !this.record(next.id) || [...this.pages.values()].some(page=>page.id===next.id)) return
      try {
        const view=this.newView(next)
        this.standby.set(next.id,view)
        view.webContents.executeJavaScript('void 0').catch(()=>{})
      } catch {}
      this.prepareStandby()
    },180)
  }
  create(row,tab) {
    const id=row.id
    // Mail preloads must run in login iframes too. The remote documents
    // still use the same sandbox and context isolation as the main frame.
    const view=this.standby.get(id)||this.newView(row)
    this.standby.delete(id)
    const wc=view.webContents
    const page={id,tab,view,wc,home:row.url,mail:row.type==='mail',primary:tab===id.toLowerCase(),progress:1,attempt:0,
      hiddenSince:-Infinity,hinted:this.connections.remove(id,false)}
    this.pages.set(tab,page)
    this.prepareStandby()
    this.shortcuts(wc)
    const replaceLanding=(url,event)=>{
      const entry=page.outlookEntry
      if (!entry || entry.redirecting || valid(url)?.origin==='https://outlook.live.com') return false
      if (!outlookLanding(url)) { page.outlookEntry=null;return false }
      // Retry only an automatic Outlook entry navigation, once, in its own profile.
      entry.redirecting=true
      event?.preventDefault()
      setImmediate(()=>{
        if (page.outlookEntry===entry && !wc.isDestroyed()) this.load(page,picker,true)
      })
      return true
    }
    wc.setWindowOpenHandler(({url,postBody,referrer})=>{
      if (this.current===page && valid(url)) {
        if (postBody) {
          const contentType=postBody.contentType+(postBody.boundary?'; boundary='+postBody.boundary:'')
          page.retry=false;page.submitted=true;clearTimeout(page.deadline)
          setImmediate(()=>{if(!wc.isDestroyed())wc.loadURL(url,{postData:postBody.data,extraHeaders:'Content-Type: '+contentType, httpReferrer:referrer}).catch(()=>{})})
        } else this.send('openLinkTab',{id,tab,url})
      }
      return {action:'deny'}
    })
    wc.on('will-navigate',e=>{
      if (!valid(e.url)) e.preventDefault()
      else replaceLanding(e.url,e)
    })
    wc.on('will-redirect',e=>{
      if (!e.isMainFrame) return
      if (!valid(e.url)) e.preventDefault()
      else replaceLanding(e.url,e)
      // Gmail canonicalizes its entry path before serving the inbox. Keep the
      // retry eligible for these built-in same-origin GET destinations.
      if (page.retry && page.mail && page.home===gmail &&
          /^https:\/\/mail\.google\.com\/mail\/(?:u\/\d+\/?)?$/.test(e.url)) {
        page.url=page.request=e.url
        return
      }
      clearTimeout(page.deadline)
      page.retry=false
    })
    wc.on('did-start-navigation',e=>{
      if (!e.isMainFrame) return
      page.navigation=(page.navigation||0)+1
      if (this.current===page) this.dismiss()
      if (!e.isSameDocument) {
        if (this.preparedFill?.page===page) this.preparedFill=null
        page.focusedOrigin=null
        page.qqFrame=null
        clearTimeout(page.outlookTimer)
        page.slow=false
        if (page.home===outlook) page.outlookTimer=setTimeout(()=>{page.slow=true;this.update(page)},10000)
        page.committed=false
        page.titleReady=false
        page.progress=.16
        page.error=''
        if (e.url!==page.request) {
          clearTimeout(page.deadline)
          clearTimeout(page.timer)
          page.reconnecting=false
          page.retry=false
        }
        page.url=e.url
        this.update(page)
      }
    })
    wc.on('did-navigate',(_,url)=>{
      clearTimeout(page.deadline)
      if (replaceLanding(url)) return
      clearTimeout(page.timer)
      page.url=url
      page.committed=true
      page.committedURL=url
      page.edited=false
      page.hasContent=true
      page.restoring=false
      page.crashRecovering=false
      page.crashed=false
      page.titleReady=false
      page.retry=false
      page.reconnecting=false
      page.error=''
      page.progress=.75
      if (page.primary && page.started && page.measure) {
        const old=this.state.timing[id]||{visits:0}
        const ms=Math.min(15000,Math.max(1,Date.now()-page.started))
        const weight=page.hinted && ms<(old.ms||750) ? .1 : .3
        const estimate=page.hinted&&ms<750?Math.max(old.ms||0,750):old.ms?old.ms+weight*(ms-old.ms):ms
        this.state.timing[id]={...old,ms:estimate}
        this.vault.changed()
      }
      page.hinted=false
      page.started=0
      if (page.mail && loginOrigin(page.home,url)) wc.mainFrame.send('mail-remember')
      this.update(page)
    })
    wc.on('did-navigate-in-page',(_,url,main)=>{
      if (!main) return
      page.url=url
      if (this.current===page) this.dismiss()
      this.update(page)
    })
    wc.on('did-finish-load',()=>{
      page.progress=1
      if (page.committed) page.titleReady=true
      this.update(page)
      this.showQQMode(page)
    })
    wc.on('page-title-updated',()=>{
      if (page.committed) page.titleReady=true
      setImmediate(()=>this.update(page))
    })
    wc.on('did-stop-loading',()=>this.syncMailIdentity(page))
    wc.on('did-fail-load',(_,code,description,url,main)=>{
      if (!main || code===-3 || wc.isDestroyed()) return
      this.fail(page,code,description||'连接失败',url)
    })
    wc.on('render-process-gone',()=>{
      page.crashed=true
      page.mailLogin=null
      if (this.current!==page || !this.restoreCrash(page)) this.fail(page,0,'网页进程已退出')
    })
    wc.on('blur',()=>{if (this.offer?.page===page) this.dismiss()})
    wc.on('before-mouse-event',(_,input)=>{if (input.type==='mouseDown') page.outlookEntry=null})
    wc.on('before-input-event',(e,input)=>{
      if (input.type==='keyDown') page.outlookEntry=null
      if (this.offer?.page!==page || !this.offer.visible || input.type!=='keyDown') return
      if (['ArrowDown','ArrowUp','Enter','Escape'].includes(input.key)) {
        e.preventDefault()
        if (input.key==='Enter') this.accept(this.offer.id,this.offer.actions[this.offer.index??0])
        else if (input.key==='Escape') this.dismiss()
        else {
          const offer=this.offer,down=input.key==='ArrowDown'
          offer.index=Math.min(offer.actions.length-1,Math.max(0,(offer.index??(down?-1:offer.actions.length))+(down?1:-1)))
          this.suggestion.webContents.send('highlight',offer.index)
        }
      } else this.dismiss()
    })
    return page
  }
  load(page,raw,entry=false,again=false,restoring=false) {
    const url=entry && page.mail && raw===gmail ? gmail+'mail/' : web(raw).href
    clearTimeout(page.timer)
    clearTimeout(page.deadline)
    if (!again) {page.attempt=0;page.restoring=restoring}
    page.blank=false
    page.committed=false
    page.titleReady=false
    page.mailLogin=null
    page.focusedOrigin=null
    if (this.preparedFill?.page===page) this.preparedFill=null
    page.reconnecting=again || (entry && !!page.error)
    page.error=''
    page.url=page.request=url
    page.outlookEntry=entry && page.mail && page.home===outlook &&
      (url===outlook || locationFor(page.home,url)) ? {} : null
    page.started=Date.now()
    page.measure=entry && web(url).origin===web(page.home).origin
    if (entry && !again && !page.hasContent && !page.hinted && net.isOnline()) {
      try { page.wc.session.preconnect({url:web(url).origin,numSockets:1}) } catch {}
    }
    page.retry=entry && (!/[?#]/.test(url) || url===picker || !!locationFor(page.home,url))
    if (page.retry) page.deadline=setTimeout(()=>{
      if (!page.retry || page.wc.isDestroyed() || page.url!==page.request) return
      page.wc.stop()
      this.fail(page,-7,'连接超时，请检查网络后重试',page.url)
    },60000)
    page.progress=.08
    if (this.current===page) this.dismiss()
    this.update(page)
    page.wc.loadURL(url).catch(()=>{}) // did-fail-load owns error presentation.
  }
  fail(page,code,message,url=page.url) {
    clearTimeout(page.deadline)
    clearTimeout(page.timer)
    page.error=message
    page.committed=false
    page.titleReady=false
    page.mailLogin=null
    page.progress=1
    page.url=url||page.url
    page.started=0
    if (!transientErrors.has(code)) page.retry=false
    const limit=[-7,-118].includes(code)?1:retryDelays.length
    page.reconnecting=page.retry && page.url===page.request && page.attempt<limit && net.isOnline()
    if (!page.reconnecting && page.restoring && net.isOnline() && code!==0) {
      delete this.state.locations[page.id]
      this.vault.changed()
      this.load(page,page.home,true)
      return
    }
    if (page.reconnecting) page.timer=setTimeout(()=>{
      if (!this.recover(page)) {
        page.reconnecting=false
        this.update(page)
      }
    },retryDelays[page.attempt])
    this.update(page)
  }
  recover(page=this.current) {
    if (!page?.error || this.current!==page || !page.retry || !net.isOnline() || !this.win.isVisible()) return false
    page.attempt++
    this.load(page,page.request,true,true)
    return true
  }
  restoreCrash(page) {
    if (page.blank || page.crashRecovering || !page.crashed) return false
    page.crashRecovering=true
    page.hasContent=false
    const saved=page.mail && locationFor(page.home,page.location||this.state.locations[page.id])
    this.load(page,saved||page.home,true,false,!!saved)
    return true
  }
  update(page) {
    const {id,tab,wc}=page
    if (wc.isDestroyed() || !this.pages.has(tab)) return
    const url=valid(page.url), host=url?.host||'', blank=!!page.blank
    const title=blank?'':page.error?host:wc.getTitle()
    const internalTitle=(host==='outlook.live.com' || officeMailHosts.has(host)) && title.split(' - ').slice(-2).some(outlookPlaceholder)
    this.send('tabTitle',{id,tab,title:internalTitle?'Outlook':title.slice(0,180),host,blank})
    if (page.mail && page.committed && !page.error && !page.reconnecting && page.progress>=.75) {
      page.location=locationFor(page.home,page.url)
      const loc=this.pages.get(this.selectedTabs.get(id))?.location||this.pages.get(id.toLowerCase())?.location
      if (this.state.locations[id]!==loc) {
        if (loc) this.state.locations[id]=loc
        else delete this.state.locations[id]
        this.vault.changed()
      }
    }
    this.syncMailIdentity(page)
    if (this.current!==page) return
    const error=page.reconnecting?'':page.error||''
    page.view.setVisible(!page.error && !page.reconnecting)
    this.send('browserFailure',{id,tab,error,waiting:!!page.reconnecting})
    const history=wc.navigationHistory
    this.send('address',{id,tab,url:page.url||'',host,blank,progress:page.reconnecting ? .16 : page.progress,
      error:!!error,https:url?.protocol==='https:',back:history.canGoBack(),forward:history.canGoForward(),
      loginOrigin:page.mail?(page.focusedOrigin||loginOrigin(page.home,page.url)):'',retryOutlook:this.canRetryOutlook(page,error)})
  }
  syncMailIdentity(page) {
    const {tab,wc,mailLogin}=page
    if (!mailLogin || this.selectedTabs.get(page.id)!==tab ||
        wc.isDestroyed() || !page.committed || page.error || page.reconnecting) return
    const raw=wc.getURL(),url=valid(raw)
    if (!url || valid(page.committedURL)?.origin!==url.origin) return
    if (performance.now()>=mailLogin.expires) {
      page.mailLogin=null
      return
    }
    if (mailboxLoginComplete(page.home,raw)) {
      // Wait for main-document content, even if an image is still loading.
      if (page.titleReady || !wc.isLoading()) this.reportMailIdentity(page)
    } else this.readMailboxSession(page)
  }
  async readMailboxSession(page) {
    const {wc,mailLogin,navigation}=page
    if (!mailLogin || page.readingMailboxSession || wc.isLoading()) return
    const raw=wc.getURL(),provider=mailboxProvider(page.home,raw)
    if (provider!=='custom' && provider!=='gmail' && !(provider==='icloud' && page.iCloudAuthenticated)) return
    const now=performance.now()
    if (now<(mailLogin.nextCheck||0) && mailLogin.checkedNavigation===navigation) return
    mailLogin.nextCheck=now+(provider==='icloud'?10000:1500)
    mailLogin.checkedNavigation=navigation
    const check=provider==='icloud'?iCloudMailboxReady:provider==='gmail'?gmailMailboxReady:customMailboxReady
    const code=`(${check})(${JSON.stringify(raw)})`
    page.readingMailboxSession=true
    try {
      const ready=await wc.executeJavaScriptInIsolatedWorld(1001,[{code}])
      if (ready===true && this.selectedTabs.get(page.id)===page.tab &&
          page.mailLogin===mailLogin && now<mailLogin.expires && page.committed && !page.error && !page.reconnecting &&
          !wc.isDestroyed() && page.navigation===navigation && wc.getURL()===raw) this.reportMailIdentity(page)
    } catch {} finally { page.readingMailboxSession=false }
  }
  reportMailIdentity(page) {
    const {id,tab,home,mailLogin}=page
    page.mailLogin=null
    this.send('mailIdentity',{id,tab,home,loginInput:mailLogin.value,signedIn:true})
  }
  canRetryOutlook(page,error=page.error) {
    if (page.home!==outlook) return false
    const host=valid(page.url)?.host
    return !!(error || outlookLanding(page.url) || (page.slow && (
      (host==='login.live.com'||host==='login.microsoftonline.com')&&page.wc.isLoading() ||
      host==='outlook.live.com'&&(page.wc.isLoading()||page.wc.getTitle()==='Outlook'&&[outlook,picker].includes(page.url)))))
  }
  showQQMode(page) {
    const frame=page?.qqFrame,row=page&&this.record(page.id)
    if (!frame || frame.detached || !row?.pass || this.current!==page || !this.win.isFocused() || !page.preferQQPassword ||
        !/^[1-9]\d+@qq\.com$/i.test(mailboxAddress(row)) || !loginOrigin(page.home,page.wc.getURL(),frame.url)) return
    page.preferQQPassword=false;page.qqFrame=null
    frame.send('mail-mode')
  }
  layout(page,d) {
    const [w,h]=this.win.getContentSize()
    const {left:x,top:y,inset,radius}=d
    if (![x,y,inset,radius].every(Number.isInteger) || x<300 || y<55 || y>165 || x>=w || y>=h || inset<0 || inset>32) throw Error('窗口尺寸不足')
    page.view.setBounds({x,y,width:Math.max(1,w-x-inset),height:Math.max(1,h-y-inset)})
    page.view.setBorderRadius(Math.min(36,Math.max(0,radius)))
    this.dismiss()
  }
  browse(d,warm=false) {
    const id=d.value,row=this.record(id),tab=warm?id?.toLowerCase():d.tab
    if (!row || row.url!==d.url || row.type!==d.kind || !uuid.test(tab)) throw Error('此条目无法在内置浏览器中打开')
    if (warm && this.lowMemory) return 'stop'
    if (warm && (!Object.hasOwn(this.recent.open,id) || (row.type==='project' && /[?#]/.test(row.url)))) return
    const existing=this.pages.get(tab)
    const sleeping=this.sleeping.get(tab)
    if (warm && sleeping) return
    if (sleeping && sleeping.id!==id) throw Error('标签与当前条目不匹配')
    const page=existing||this.create(row,tab)
    if (page.id!==id) throw Error('标签与当前条目不匹配')
    if (!warm) {
      this.layout(page,d)
      page.preferQQPassword=!!d.preferQQPassword
      const previous=this.pages.get(this.selectedTabs.get(id))
      if (previous && previous!==page) previous.mailLogin=null
      this.selectedTabs.set(id,tab)
      if (this.current!==page) {
        if (page.primary) {
          const old=this.state.timing[id]||{visits:0}
          this.state.timing[id]={...old,visits:old.visits+1,last:Date.now()}
        }
        this.hide()
        this.current=page
        this.win.contentView.addChildView(page.view)
      }
      if (page.primary || Object.hasOwn(this.recent.open,id)) this.recent.open[id]=true
      if (page.mail) {
        this.recent.lastMail=id
        this.recent.mail=[id,...this.recent.mail.filter(key=>key!==id)].slice(0,11)
      } else this.recent.project=id
      this.vault.changed()
    }
    if (!existing) {
      if (sleeping) {
        this.sleeping.delete(tab)
        page.url=sleeping.url;page.location=sleeping.location;page.progress=.08
        page.wc.navigationHistory.restore({entries:sleeping.entries,index:sleeping.index}).catch(()=>{})
      } else if (d.blank) page.blank=true
      else {
        const saved=page.primary && page.mail && locationFor(row.url,this.state.locations[id])
        this.load(page,d.destination || (d.newMailbox && row.url===outlook ? picker : saved||row.url),!d.destination,false,!!saved&&!d.destination&&!d.newMailbox)
      }
    } else if (!warm && page.crashed) this.restoreCrash(page)
    else if (!warm && page.error) this.recover(page)
    this.update(page)
    if (!warm) this.showQQMode(page)
  }
  hide() {
    this.dismiss()
    if (!this.current) return
    this.current.hiddenSince=performance.now()
    this.win.contentView.removeChildView(this.current.view)
    this.current=null
    this.win.webContents.focus()
  }
  close(id,tab,forget=true) {
    if (forget && tab===id.toLowerCase()) {delete this.recent.open[id];this.vault.changed()}
    const page=this.pages.get(tab)
    if (!page || page.id!==id) {
      if (this.sleeping.get(tab)?.id===id) this.sleeping.delete(tab)
      if (this.selectedTabs.get(id)===tab) this.selectedTabs.delete(id)
      return
    }
    if (this.current===page) this.hide()
    if (this.preparedFill?.page===page) this.preparedFill=null
    clearTimeout(page.timer)
    clearTimeout(page.deadline)
    clearTimeout(page.outlookTimer)
    this.pages.delete(tab)
    if (this.selectedTabs.get(id)===tab) this.selectedTabs.delete(id)
    page.wc.close()
    this.prepareStandby()
  }
  async remove(id) {
    if (!uuid.test(id) || this.record(id)) throw Error('无法移除正在使用的浏览环境')
    if (this.retired.has(id)) return
    for (const p of this.pages.values()) if (p.id===id) this.close(id,p.tab)
    for (const [tab,page] of this.sleeping) if (page.id===id) this.close(id,tab)
    this.recent.mail=this.recent.mail.filter(key=>key!==id)
    for (const map of [this.recent.open,this.state.locations,this.state.timing]) delete map[id]
    for (const key of ['lastMail','lastAccount','project']) if (this.recent[key]===id) delete this.recent[key]
    this.vault.changed()
    const ses=this.profiles.get(id)||session.fromPartition('persist:nook-'+id)
    this.profiles.delete(id)
    const standby=this.standby.get(id)
    if (standby) { this.standby.delete(id);standby.webContents.close() }
    this.connections.remove(id)
    await ses.clearData()
    await ses.clearCache()
    this.retired.add(id)
  }
  shutdown() {
    clearInterval(this.network)
    this.nativeWatcher?.stdin.end()
    powerMonitor.removeListener('resume',this.onResume)
    this.connections.shutdown()
    this.lowMemory=true
    clearTimeout(this.standbyTimer)
    for (const view of this.standby.values()) view.webContents.close()
    this.standby.clear()
    this.sleeping.clear()
    for (const p of this.pages.values()) this.close(p.id,p.tab,false)
    for (const ses of this.profiles.values()) ses.flushStorageData()
    if (this.suggestion && !this.suggestion.isDestroyed()) this.suggestion.destroy()
  }
  async handle(d) {
    const p=this.current
    switch (d.action) {
      case 'warmPage': return this.browse(d,true)
      case 'browse': return this.browse(d)
      case 'layoutBrowser': if (p?.id===d.value) this.layout(p,d); break
      case 'hide':
        if (p?.mail && d.details && p.id===d.value && this.recent.open[p.id]) {
          this.recent.open[p.id]=false
          this.vault.changed()
        }
        this.hide()
        break
      case 'navigate':
        if (!p || p.id!==d.value || p.tab!==d.tab) throw Error('标签页已更改')
        this.load(p,d.url,web(d.url).href===p.home || web(d.url).pathname==='/');break
      case 'home': if (p && p.id===d.value) this.load(p,p.home,true);break
      case 'retryOutlook': if (p?.home===outlook) this.load(p,picker,true);break
      case 'recoverConnection': if (p?.id===d.value) this.recover(p);break
      case 'back': case 'forward':
        if (p) {
          clearTimeout(p.timer);clearTimeout(p.deadline)
          p.retry=false;p.reconnecting=false;p.outlookEntry=null;p.mailLogin=null
          p.wc.navigationHistory[d.action==='back'?'goBack':'goForward']()
        }
        break
      case 'refresh':
        if (p && !p.blank) {
          if ((p.error || p.reconnecting) && p.retry) this.load(p,p.request,true)
          else {p.error='';p.outlookEntry=null;p.mailLogin=null;p.wc.reload();this.update(p)}
        }
        break
      case 'remove': await this.remove(d.value);break
      case 'closeTab': this.close(d.value,d.tab);break
      case 'external': await shell.openExternal(web(d.value===outlook && p && this.canRetryOutlook(p)?picker:d.value).href);break
      case 'anticipate': this.prime(d.value);break
      case 'preconnect': this.prefetch(d.ids);break
      case 'enterModule':
        this.connections.returned(d.value);this.prepareStandby()
        break
      case 'fillLogin': {
        const offer=this.preparedFill||this.offer
        const prepared=offer===this.preparedFill
        if (!offer || offer.page!==p || p.id!==d.value || p.tab!==d.tab || offer.origin!==d.origin) return 0
        this.preparedFill=null
        this.dismiss()
        return this.fill(offer,prepared)
      }
      default: throw Error('未知操作')
    }
    return true
  }
  dismiss() {
    const visible=this.offer?.visible
    this.offer=null
    if (visible && this.suggestion && !this.suggestion.isDestroyed()) this.suggestion.hide()
  }
  async fill(offer,prepared=false) {
    const {page,frame,origin,id,address}=offer
    const row=this.record(page.id),user=row&&mailboxAddress(row)
    if (!row || !user || user.length>240 || (row.pass||'').length>2048 || this.current!==page || !this.win.isFocused() || frame.detached ||
        frame.url!==address || loginOrigin(row.url,page.wc.getURL(),frame.url)!==origin || frame.origin!==origin) return 0
    if (prepared) page.wc.focus()
    if (this.fillResult) this.fillResult.finish(0)
    return new Promise(resolve=>{
      const result={page,frame,id,finish:mask=>{
        clearTimeout(result.timer)
        if (this.fillResult===result) this.fillResult=null
        resolve(mask)
      }}
      this.fillResult=result
      result.timer=setTimeout(()=>result.finish(0),2500)
      try { frame.send('mail-fill',{origin,id,user,password:row.pass||'',prepared}) }
      catch { result.finish(0) }
    })
  }
  accept(selectedID,action) {
    const offer=this.offer
    if (!offer || selectedID!==offer.id || !offer.actions.includes(action)) return false
    this.dismiss()
    if (!offer?.visible) return false
    const {page,frame,origin,id,address}=offer
    const row=this.record(page.id)
    if (!row || this.current!==page || !this.win.isFocused() || frame.detached ||
        frame.url!==address || loginOrigin(row.url,page.wc.getURL(),frame.url)!==origin) return false
    this.preparedFill=null
    if (action==='fillLogin') this.fill(offer).then(mask=>{if(!mask)this.send('loginFieldChanged')})
    else {
      if (action==='prepareLogin') {
        this.preparedFill=offer
        frame.send('mail-prepare',id)
      }
      this.send('chooseLogin',{id:page.id,tab:page.tab,origin,action})
    }
    return true
  }
  async login(event,d) {
    const page=this.current, frame=event.senderFrame
    if (d.result!==undefined) {
      const result=this.fillResult
      if (result?.page.wc===event.sender && result.frame===frame && result.id===d.id) result.finish([1,2,3].includes(d.result)?d.result:0)
      return
    }
    if (d.qq) {
      const box=[...this.pages.values()].find(page=>page.mail&&page.wc===event.sender)
      if (box && frame && !frame.detached && box.home==='https://mail.qq.com/' && loginOrigin(box.home,box.wc.getURL(),frame.url)) {
        box.qqFrame=frame;this.showQQMode(box)
      }
      return
    }
    if (!page?.mail || page.wc!==event.sender || !frame || frame.detached || page.error || page.reconnecting) return
    const row=this.record(page.id)
    if (!row || !this.win.isFocused()) return
    const origin=loginOrigin(row.url,page.wc.getURL(),frame.url)
    if (!origin || origin!==frame.origin) return
    if (d.remember) return frame.send('mail-remember')
    if (d.failed) return this.send('loginFieldChanged')
    if (d.close) { if (this.offer?.frame===frame) this.dismiss();return }
    if (d.moved) {
      for (let owner=this.offer?.frame;owner;owner=owner.parent) {
        if (owner===frame) { this.dismiss();break }
      }
      return
    }
    if (!uuid.test(d.id) || ![1,2].includes(d.kind)) return
    const user=mailboxAddress(row),available=!!user && (d.kind!==2||!!row.pass)
    if ((d.kind===2 && !available) || (d.mailUser && d.mailUser.toLowerCase()!==user.toLowerCase())) return
    page.focusedOrigin=origin
    this.update(page)
    this.dismiss()
    if (!this.suggestion) {
      // A separate non-activating window keeps the webpage's input focused
      // while the user clicks the suggestion with the mouse.
      const view=this.suggestion=new BrowserWindow({parent:this.win,show:false,frame:false,focusable:false,
        skipTaskbar:true,resizable:false,hasShadow:false,roundedCorners:false,transparent:true,backgroundColor:'#00000000',
        webPreferences:{...secure,preload:path.join(this.assets,'suggestion.cjs')}})
      view.webContents.on('will-navigate',e=>e.preventDefault())
      view.webContents.setWindowOpenHandler(()=>({action:'deny'}))
      view.webContents.ipc.on('accept',(_,id,action)=>{
        if (typeof id==='string') this.accept(id,action)
      })
      view.on('closed',()=>{
        this.suggestion=null
        this.offer=null
      })
      this.ready=view.webContents.loadFile(path.join(this.assets,'suggestion.html'))
    }
    const offer=this.offer={page,frame,origin,id:d.id,address:frame.url,actions:available?['fillLogin','edit']:['prepareLogin']}
    const [field]=await Promise.all([fieldBounds(page,frame,d),this.ready])
    if (this.offer!==offer || this.current!==page || !this.win.isFocused() || frame.detached || frame.url!==offer.address) return
    const bounds=page.view.getBounds()
    if (!field || field.x+field.width<=0 || field.y+field.height<=0 || field.x>=bounds.width || field.y>=bounds.height) {
      this.dismiss()
      return
    }
    const width=Math.min(Math.max(200,Math.round(field.width)),420,bounds.width),height=available?87:55,gap=4
    const x=Math.round(field.x)
    const below=Math.round(field.y+field.height)+gap
    const y=below+height<=bounds.height?below:Math.round(field.y)-height-gap
    const content=this.win.getContentBounds()
    this.suggestion.setContentBounds({x:content.x+bounds.x+Math.max(0,Math.min(x,bounds.width-width)),
      y:content.y+bounds.y+Math.max(0,Math.min(y,bounds.height-height)),width,height})
    this.suggestion.webContents.send('label',user,origin,offer.id,available,!!row.pass)
    offer.visible=true
    this.suggestion.showInactive()
  }
}
module.exports={Browser,secure}
