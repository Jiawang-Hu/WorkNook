'use strict'
const {WebContentsView,session,net,ipcMain,shell,dialog}=require('electron')
const path=require('node:path')
const {web,loginOrigin,locationFor,mailIdentity}=require('./policy.cjs')
const {uuid}=require('./vault.cjs')
const outlook='https://outlook.live.com/mail/'
const picker=outlook+'?prompt=select_account'
const builtin=['mail.google.com','mail.qq.com','outlook.live.com','outlook.office.com','www.icloud.com']
const secure={sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}
function valid(raw) { try { return web(raw) } catch { return null } }

class Browser {
  constructor(win,vault,assets,send,shortcuts) {
    Object.assign(this,{win,vault,assets,send,shortcuts,profiles:new Map(),pages:new Map(),current:null,queue:[]})
    ipcMain.on('mail-field',(e,data)=>this.login(e,data).catch(()=>{
      this.dismiss()
      if (!this.win.isDestroyed()) this.send('materialError',{message:'无法显示登录建议，请从邮箱详情复制账号。'})
    }))
    this.network=setInterval(()=>{
      const online=net.isOnline()
      if (online && !this.online) { this.recover(); this.prefetch(this.queue) }
      this.online=online
    },3000)
    this.online=net.isOnline()
  }
  get state() { return this.vault.state }
  get recent() { return this.state.recent }
  record(id) {
    return this.state.db.items.find(r=>r.id===id && (r.type==='mail'||r.type==='project'))
  }
  profile(row) {
    if (this.profiles.has(row.id)) return this.profiles.get(row.id)
    const ses=session.fromPartition('persist:nook-'+row.id)
    ses.setPermissionCheckHandler((wc,p)=>p==='clipboard-sanitized-write')
    ses.setPermissionRequestHandler(async (wc,p,done,details)=>{
      const url=valid(details.requestingUrl||wc.getURL())
      if (p==='clipboard-sanitized-write') return done(true)
      const label={media:'摄像头或麦克风',notifications:'通知',geolocation:'位置','clipboard-read':'剪贴板'}[p]
      if (!label || this.current?.wc!==wc || url?.protocol!=='https:' || !details.isMainFrame) return done(false)
      const result=await dialog.showMessageBox(this.win,{message:url.host+' 请求访问'+label,buttons:['拒绝','允许'],cancelId:0})
      done(result.response===1 && this.current?.wc===wc && valid(wc.getURL())?.origin===url.origin)
    })
    if (row.type==='mail') {
      const name=builtin.includes(web(row.url).hostname)?'builtin.cjs':'custom.cjs'
      ses.registerPreloadScript({type:'frame',filePath:path.join(this.assets,name),matches:['https://*/*']})
      if (row.url===outlook) ses.webRequest.onBeforeRequest((d,cb)=>{
        const inbox=d.webContents?.getURL()?.startsWith(outlook)
        const ad=/^https?:\/\/(?:[\w-]+\.)*(?:adnxs\.com|taboola\.com|3lift\.com|srtb\.msn\.com)\//i.test(d.url) ||
          /^https:\/\/outlook\.live\.com\/ows\/[^/]+\/OutlookOptions\/AdsAggregate[/?#]?/.test(d.url) ||
          /\/owa\.MailBoot~MessageAdList\.json([?#]|$)/.test(d.url)
        cb({cancel:!!inbox && ad && d.resourceType!=='mainFrame'})
      })
    }
    this.profiles.set(row.id,ses)
    return ses
  }
  prefetch(ids) {
    const stats=this.state.timing
    const score=id=>{
      const s=stats[id]
      return s?Math.min(10000,s.ms)+Math.min(50,s.visits)*100+(Date.now()-s.last<604800000?1000:0):0
    }
    this.queue=[...new Set(ids)].filter(id=>this.record(id)?.url && (!stats[id] || stats[id].ms>=500))
      .sort((a,b)=>score(b)-score(a)).slice(0,16)
    clearTimeout(this.batch)
    const pump=()=>{
      if (!net.isOnline()) return
      for (const id of this.queue.splice(0,4)) this.prime(id)
      if (this.queue.length) this.batch=setTimeout(pump,300)
    }
    pump()
  }
  prime(id) {
    const row=this.record(id)
    if (!row?.url || this.pages.has(id) || !net.isOnline()) return
    this.profile(row).preconnect({url:web(row.url).origin,numSockets:1})
  }
  create(row,tab) {
    const id=row.id
    const view=new WebContentsView({webPreferences:{...secure,session:this.profile(row)}})
    const wc=view.webContents
    const page={id,tab,view,wc,home:row.url,mail:row.type==='mail',primary:tab===id,progress:1,attempt:0}
    this.pages.set(tab,page)
    this.shortcuts(wc)
    wc.setWindowOpenHandler(({url})=>{
      if (this.current===page && valid(url)) this.send('openLinkTab',{id,tab,url})
      return {action:'deny'}
    })
    wc.on('will-navigate',e=>{ if (!valid(e.url)) e.preventDefault() })
    wc.on('will-redirect',e=>{
      if (!e.isMainFrame) return
      if (!valid(e.url)) e.preventDefault()
      clearTimeout(page.deadline)
      page.retry=false
    })
    wc.on('did-start-navigation',e=>{
      if (!e.isMainFrame) return
      if (this.current===page) this.dismiss()
      if (!e.isSameDocument) {
        page.progress=.16
        page.error=''
        if (e.url!==page.request) {
          clearTimeout(page.deadline)
          page.retry=false
        }
        page.url=e.url
        this.update(page)
      }
    })
    wc.on('did-navigate',(_,url)=>{
      clearTimeout(page.deadline)
      page.url=url
      page.retry=false
      page.error=''
      page.progress=.75
      if (page.primary && page.started) {
        const old=this.state.timing[id]||{visits:0}
        const ms=Date.now()-page.started
        this.state.timing[id]={ms:old.ms ? .7*old.ms+.3*ms : ms,visits:old.visits+1,last:Date.now()}
        this.vault.changed()
      }
      page.started=0
      this.update(page)
    })
    wc.on('did-navigate-in-page',(_,url,main)=>{
      if (!main) return
      page.url=url
      if (this.current===page) this.dismiss()
      this.update(page)
    })
    wc.on('did-finish-load',()=>{page.progress=1;this.update(page)})
    wc.on('page-title-updated',()=>setImmediate(()=>this.update(page)))
    wc.on('did-fail-load',(_,code,description,url,main)=>{
      if (!main || code===-3 || wc.isDestroyed()) return
      clearTimeout(page.deadline)
      page.error=description||'连接失败'
      page.progress=1
      page.url=url||page.url
      page.started=0
      if (![-7,-21,-100,-101,-102,-103,-104,-105,-106,-109,-118,-130,-137,-324].includes(code)) page.retry=false
      if (page.retry && url===page.request && page.attempt<([-7,-118].includes(code)?1:3)) {
        clearTimeout(page.timer)
        page.timer=setTimeout(()=>this.recover(page),[4000,10000,25000][page.attempt])
      }
      this.update(page)
    })
    wc.on('render-process-gone',()=>{page.error='网页进程已退出';page.retry=false;this.update(page)})
    wc.on('before-input-event',(e,input)=>{
      if (this.offer?.page!==page || !this.offer.visible || input.type!=='keyDown') return
      if (['ArrowDown','ArrowUp','Enter','Escape'].includes(input.key)) {
        e.preventDefault()
        if (input.key==='Enter') this.accept()
        else if (input.key==='Escape') this.dismiss()
      } else this.dismiss()
    })
    return page
  }
  load(page,raw,entry=false,again=false) {
    const url=web(raw).href
    clearTimeout(page.timer)
    clearTimeout(page.deadline)
    if (!again) page.attempt=0
    page.blank=false
    page.error=''
    page.url=page.request=url
    page.started=Date.now()
    page.retry=entry && (!/[?#]/.test(url) || url===picker || !!locationFor(page.home,url))
    if (page.retry) page.deadline=setTimeout(()=>{
      if (!page.retry || page.wc.isDestroyed() || page.url!==url) return
      page.wc.stop()
      page.error='连接超时，请检查网络后重试'
      page.progress=1
      this.update(page)
      if (!page.attempt) page.timer=setTimeout(()=>this.recover(page),4000)
    },60000)
    page.progress=.08
    if (this.current===page) this.dismiss()
    this.update(page)
    page.wc.loadURL(url).catch(()=>{}) // did-fail-load owns error presentation.
  }
  recover(page=this.current) {
    if (!page?.error || this.current!==page || !page.retry || !net.isOnline() || !this.win.isVisible()) return
    page.attempt++
    this.load(page,page.request,true,true)
  }
  update(page) {
    const {id,tab,wc}=page
    if (wc.isDestroyed() || !this.pages.has(tab)) return
    const url=valid(page.url), host=url?.host||'', blank=!!page.blank
    const title=blank?'':page.error?host:wc.getTitle().slice(0,180)
    this.send('tabTitle',{id,tab,title,host,blank})
    if (page.mail && page.primary && !page.error && page.progress>=.75) {
      const loc=locationFor(page.home,page.url)
      if (this.state.locations[id]!==loc) {
        if (loc) this.state.locations[id]=loc
        else delete this.state.locations[id]
        this.vault.changed()
      }
    }
    if (this.current!==page) return
    if (page.mail && !page.error && page.progress>=.75) {
      const account=mailIdentity(page.home,page.url,title)
      if (account && account!==page.identity) {
        page.identity=account
        const signedIn=account.includes('@') && Date.now()<(page.signingUntil||0)
        if (signedIn) page.signingUntil=0
        this.send('mailIdentity',{id,tab,account,signedIn})
      }
    }
    page.view.setVisible(!page.error)
    this.send('browserFailure',{id,tab,error:page.error||''})
    const history=wc.navigationHistory
    this.send('address',{id,tab,url:page.url||'',host,blank,progress:page.progress,
      error:!!page.error,https:url?.protocol==='https:',back:history.canGoBack(),forward:history.canGoForward(),
      loginOrigin:page.mail?loginOrigin(page.home,page.url):'',retryOutlook:page.home===outlook && (page.error || host.startsWith('login.'))})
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
    const id=d.value,row=this.record(id),tab=warm?id:d.tab
    if (!row || row.url!==d.url || row.type!==d.kind || !uuid.test(tab)) throw Error('此条目无法在内置浏览器中打开')
    if (warm && (!Object.hasOwn(this.recent.open,id) || (row.type==='project' && /[?#]/.test(row.url)))) return
    const existing=this.pages.get(tab)
    const page=existing||this.create(row,tab)
    if (page.id!==id) throw Error('标签与当前条目不匹配')
    if (!warm) {
      this.layout(page,d)
      if (this.current!==page) {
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
      if (d.blank) page.blank=true
      else {
        const saved=page.primary && page.mail && locationFor(row.url,this.state.locations[id])
        this.load(page,d.destination || (d.newMailbox && row.url===outlook ? picker : saved||row.url),!d.destination)
      }
    } else if (!warm && page.error) this.recover(page)
    this.update(page)
  }
  hide() {
    this.dismiss()
    if (!this.current) return
    this.win.contentView.removeChildView(this.current.view)
    this.current=null
    this.win.webContents.focus()
  }
  close(id,tab,forget=true) {
    if (forget && tab===id) {delete this.recent.open[id];this.vault.changed()}
    const page=this.pages.get(tab)
    if (!page || page.id!==id) return
    if (this.current===page) this.hide()
    clearTimeout(page.timer)
    clearTimeout(page.deadline)
    this.pages.delete(tab)
    page.wc.close()
  }
  async remove(id) {
    if (!uuid.test(id) || this.record(id)) throw Error('无法移除正在使用的浏览环境')
    for (const p of this.pages.values()) if (p.id===id) this.close(id,p.tab)
    this.recent.mail=this.recent.mail.filter(key=>key!==id)
    for (const map of [this.recent.open,this.state.locations,this.state.timing]) delete map[id]
    for (const key of ['lastMail','lastAccount','project']) if (this.recent[key]===id) delete this.recent[key]
    this.vault.changed()
    const ses=this.profiles.get(id)||session.fromPartition('persist:nook-'+id)
    this.profiles.delete(id)
    await ses.clearData()
    await ses.clearCache()
  }
  shutdown() {
    clearInterval(this.network)
    clearTimeout(this.batch)
    for (const p of this.pages.values()) this.close(p.id,p.tab,false)
    for (const ses of this.profiles.values()) ses.flushStorageData()
    this.suggestion?.webContents.close()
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
        this.load(p,d.url);break
      case 'home': if (p && p.id===d.value) this.load(p,p.home,true);break
      case 'retryOutlook': if (p?.home===outlook) this.load(p,picker,true);break
      case 'back': case 'forward':
        if (p) { p.retry=false; p.wc.navigationHistory[d.action==='back'?'goBack':'goForward']() }
        break
      case 'refresh':
        if (p && !p.blank) {
          if (p.error && p.retry) this.load(p,p.request,true)
          else {p.error='';p.wc.reload();this.update(p)}
        }
        break
      case 'remove': await this.remove(d.value);break
      case 'closeTab': this.close(d.value,d.tab);break
      case 'external': await shell.openExternal(web(d.value).href);break
      case 'anticipate': this.prime(d.value);break
      case 'preconnect': this.prefetch(d.ids);break
      case 'enterModule':
        this.prefetch(this.state.db.items.filter(r=>r.type===d.value && this.state.timing[r.id]).map(r=>r.id))
        break
      case 'fillLogin': return this.accept() ? 3 : 0
      default: throw Error('未知操作')
    }
    return true
  }
  dismiss() {
    if (this.offer?.visible) this.win.contentView.removeChildView(this.suggestion)
    this.offer=null
  }
  accept() {
    const offer=this.offer
    this.dismiss()
    if (!offer?.visible) return false
    const {page,frame,origin,id,address}=offer
    const row=this.record(page.id)
    if (!row || !row.user || this.current!==page || !this.win.isFocused() || frame.detached ||
        frame.url!==address || loginOrigin(row.url,page.wc.getURL(),frame.url)!==origin) return false
    page.wc.focus()
    frame.send('mail-fill',{origin,id,user:row.user,password:row.pass||''})
    return true
  }
  async login(event,d) {
    const page=this.current, frame=event.senderFrame
    if (!page?.mail || page.wc!==event.sender || !frame || frame.detached || page.error) return
    const row=this.record(page.id)
    if (!row || !this.win.isFocused()) return
    const origin=loginOrigin(row.url,page.wc.getURL(),frame.url)
    if (!origin || origin!==frame.origin) return
    if (d.remember) return frame.send('mail-remember')
    if (d.qq) {
      if (row.pass && /^[1-9]\d+@qq\.com$/i.test(row.user)) frame.send('mail-mode')
      return
    }
    if (d.failed) return this.send('loginFieldChanged')
    if (d.close) { if (this.offer?.frame===frame) this.dismiss();return }
    if (!uuid.test(d.id) || ![1,2].includes(d.kind)) return
    page.signingUntil=Date.now()+900000
    if (!row.user || (d.kind===2 && !row.pass) || (d.mailUser && d.mailUser.toLowerCase()!==row.user.toLowerCase())) return
    this.dismiss()
    if (!this.suggestion) {
      const view=this.suggestion=new WebContentsView({webPreferences:{...secure,preload:path.join(this.assets,'suggestion.cjs')}})
      view.setBorderRadius(9)
      view.webContents.on('will-navigate',e=>e.preventDefault())
      view.webContents.setWindowOpenHandler(()=>({action:'deny'}))
      view.webContents.ipc.on('accept',()=>this.accept())
      this.ready=view.webContents.loadFile(path.join(this.assets,'suggestion.html'))
    }
    const offer=this.offer={page,frame,origin,id:d.id,address:frame.url}
    await this.ready
    if (this.offer!==offer) return
    const bounds=page.view.getBounds()
    const width=Math.min(340,bounds.width),height=55
    const x=frame===page.wc.mainFrame?Math.round(d.x):bounds.width-width-10
    const y=frame===page.wc.mainFrame?Math.round(d.y)+4:10
    this.suggestion.setBounds({x:bounds.x+Math.max(0,Math.min(x,bounds.width-width)),
      y:bounds.y+Math.max(0,Math.min(y,bounds.height-height)),width,height})
    this.suggestion.webContents.send('label',row.user,origin)
    this.win.contentView.addChildView(this.suggestion)
    offer.visible=true
  }
}
module.exports={Browser,secure}
