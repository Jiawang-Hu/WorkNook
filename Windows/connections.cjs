'use strict'
function originOf(raw) { try { return new URL(raw).origin } catch { return null } }

// Chromium supplies native preconnect; scheduling is per entry and never
// fetches a page or transfers cookies between sessions.
class SiteConnections {
  constructor(browser) {
    this.browser=browser
    this.pending=new Set()
    this.hints=new Map()
    this.expired=new Set()
    this.scores=new Map()
    this.nextReview=0
    this.nextBatch=0
  }
  get timing() { return this.browser.state.timing }
  entry(id) {
    const row=this.browser.record(id)
    return originOf(row?.url) && ![...this.browser.pages.values(),...this.browser.sleeping.values()].some(page=>page.id===id) ? row : null
  }
  estimate(id) {
    const stat=this.timing[id]||{}
    if (stat.ms) return stat
    const row=this.entry(id)
    if (!row) return stat
    const origin=originOf(row.url)
    const ms=Math.max(0,...this.browser.state.db.items.filter(other=>originOf(other.url)===origin)
      .map(other=>this.timing[other.id]?.ms||0))
    return {...stat,ms}
  }
  score(id,now) {
    if (now>=this.nextReview) { this.scores.clear();this.nextReview=now+900000 }
    if (!this.scores.has(id)) {
      const {ms=0,visits=0,last=0}=this.estimate(id)
      const recent=last?Math.max(0,1-Math.max(0,now-last)/604800000):0
      this.scores.set(id,ms>0&&ms<500?0:Math.min(10000,ms||750)*(1+recent+Math.min(1,Math.log2(visits+1)/4)))
    }
    return this.scores.get(id)
  }
  schedule(ids) {
    for (const id of Array.isArray(ids)?ids:[]) if (this.entry(id) && !this.hints.has(id)) {
      this.pending.add(id)
      this.expired.delete(id)
    }
    this.pump()
  }
  prioritize(id) {
    if (!this.entry(id)) return
    const hint=this.hints.get(id)
    if (hint && Date.now()-hint.issued<15000) return
    this.preferred=id
    this.pending.delete(id)
    this.expired.delete(id)
    this.pump()
  }
  returned(kind) {
    const now=Date.now()
    const candidates=[...this.expired].filter(id=>this.entry(id) && (!kind||this.entry(id).type===kind) && this.timing[id]?.visits)
      .sort((a,b)=>this.score(b,now)-this.score(a,now)).slice(0,4)
    this.schedule(candidates)
  }
  issue(id,now,previous,maintained=false,directed=false) {
    const row=this.entry(id)
    if (!row) return false
    const {ms=0,visits=0}=this.estimate(id),unknown=!ms
    const lifetime=unknown?25000:ms>=3000?150000:ms>=1000||visits>=4?90000:45000
    const expires=previous?.expires??now+lifetime
    try { this.browser.profile(row).preconnect({url:new URL(row.url).origin,numSockets:1}) } catch { return false }
    this.hints.set(id,{issued:now,expires,renew:Math.min(expires,now+25000),unknown,
      maintained:previous?.maintained??maintained,directed:previous?.directed??directed})
    return true
  }
  pump() {
    clearTimeout(this.timer)
    if (!this.browser.state || !this.browser.online || this.browser.lowMemory) return
    const now=Date.now()
    for (const [id,hint] of this.hints) {
      if (!this.entry(id)) this.remove(id,false)
      else if (hint.expires<=now || (hint.renew<=now && hint.expires-now<8000)) {
        this.hints.delete(id)
        this.expired.add(id)
      }
    }
    for (const id of this.pending) if (!this.entry(id) || !this.score(id,now)) this.pending.delete(id)
    if (now>=this.nextBatch) {
      let remaining=4
      if (this.preferred) {
        const id=this.preferred;this.preferred=null
        this.hints.delete(id)
        if (this.hints.size>=16) {
          const victim=[...this.hints].sort((a,b)=>Number(a[1].directed)-Number(b[1].directed)||a[1].renew-b[1].renew)[0][0]
          this.hints.delete(victim);this.pending.add(victim)
        }
        if (this.issue(id,now,null,false,true)) remaining--
      }
      for (const [id,hint] of [...this.hints].filter(([,hint])=>hint.renew<=now).sort((a,b)=>a[1].renew-b[1].renew)) {
        if (!remaining) break
        this.hints.delete(id)
        if (this.issue(id,now,hint)) remaining--
      }
      const ranked=[...this.pending].sort((a,b)=>this.score(b,now)-this.score(a,now))
      let unknown=[...this.hints.values()].filter(hint=>hint.unknown&&!hint.directed).length
      for (const id of ranked) {
        if (!remaining || this.hints.size>=16) break
        const trial=!this.estimate(id).ms
        if (trial && unknown>=4) continue
        this.pending.delete(id)
        if (this.issue(id,now)) { remaining--;if(trial) unknown++ }
      }
      let maintained=[...this.hints.values()].filter(hint=>hint.maintained).length
      const slow=[...this.expired].filter(id=>this.entry(id) && this.timing[id]?.visits && this.timing[id].ms>=1000)
        .sort((a,b)=>this.score(b,now)-this.score(a,now))
      for (const id of slow) {
        if (!remaining || this.hints.size>=16 || maintained>=4) break
        this.expired.delete(id)
        if (this.issue(id,now,null,true)) { remaining--;maintained++ }
      }
      if (remaining<4) this.nextBatch=now+250
    }
    const unknown=[...this.hints.values()].filter(hint=>hint.unknown&&!hint.directed).length
    const canIssue=this.preferred || (this.hints.size<16 && [...this.pending].some(id=>unknown<4||this.estimate(id).ms))
    const next=canIssue?Math.max(now+10,this.nextBatch):Math.min(...[...this.hints.values()].map(hint=>Math.max(hint.renew,this.nextBatch)))
    if (Number.isFinite(next)) this.timer=setTimeout(()=>this.pump(),Math.max(10,next-now))
  }
  remove(id,pump=true) {
    const hinted=this.hints.has(id)
    this.hints.delete(id);this.pending.delete(id);this.expired.delete(id)
    if (this.preferred===id) this.preferred=null
    if (pump) this.pump()
    return hinted
  }
  reset() {
    for (const id of this.hints.keys()) this.pending.add(id)
    this.hints.clear()
    this.nextBatch=0
    this.pump()
  }
  shutdown() { clearTimeout(this.timer) }
}

module.exports={SiteConnections}
