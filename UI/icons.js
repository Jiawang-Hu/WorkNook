const paths = {
 dashboard:'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
 code:'m7 7-5 5 5 5m10-10 5 5-5 5M14 3l-4 18',
 bot:'M5 6h14q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V8q0-2 2-2ZM12 6V2H9M1 12h2m18 0h2M8 11v1m8-1v1m-6 4h4',
 folder:'M2 7V5q0-2 2-2h5l3 3h8q2 0 2 2v10q0 2-2 2H4q-2 0-2-2ZM2 9h20',
 folderAdd:'M22 10V8q0-2-2-2h-8L9 3H4Q2 3 2 5v13q0 2 2 2h9M18 12v8m-4-4h8',
 transfer:'M15 19H4q-2 0-2-2V5q0-2 2-2h5l3 3h6q2 0 2 2v3m-7 5h9m-4-4 4 4-4 4',
 qr:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM6.5 6.5h.01m11 0h.01m-11 11h.01M14 14h3v3h4m0-3v.01M14 17v4h3m4 0h.01',
 mail:'M4 4.5h16q2 0 2 2v11q0 2-2 2H4q-2 0-2-2v-11q0-2 2-2ZM2.5 6l9.5 7 9.5-7',
 account:'M18 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM3 22a9 8 0 0 1 18 0',
 todo:'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2M8 11l4.5 4.5L22 6',
 sliders:'M2 5h11m4 0h5M2 12h4m4 0h12M2 19h11m4 0h5M17 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M10 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
 circleDownload:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v12m-5-5 5 5 5-5',
 trayDownload:'M12 2v13m-4-4 4 4 4-4M6 8H4q-2 0-2 2v9q0 2 2 2h16q2 0 2-2v-9q0-2-2-2h-2',
 exitRefresh:'M19.5 13a7.5 7.5 0 1 1-7.5-7.5h3m-3-3 3 3-3 3',
 serverRack:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM2 12h20M17 8.5h1m-1 7h1',
 chevrons:'m7 9 5-5 5 5M7 15l5 5 5-5',
 gauge:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 14l6-6m-9 4h.1M8 8h.1M12 6h.1M18 12h.1',
 locationPin:'M12 16V7m3-3a3 3 0 1 1-6 0 3 3 0 1 1 6 0M7 14c-7 2-5 7 5 7s12-5 5-7',
 bookmark:'M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-5Z',
 activity:'M2 12h5l3-8 5 16 3-8h4',
 power:'M12 2v10M6 5.5a8.5 8.5 0 1 0 12 0',
 circle:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z',
 staticExit:'M12 3v5m-3-3 3-2 3 2m-3 3L5 12v5m7-9 7 4v5M2 17h6v4H2zm14 0h6v4h-6z',
 project:'m12 2 10 4.8-10 4.8L2 6.8 12 2ZM6.7 9.2 2 11.9l10 4.9 10-4.9-4.7-2.7M6.7 14.4 2 17.1 12 22l10-4.9-4.7-2.7',
 back:'M21 12H3m8-8-8 8 8 8', forward:'M3 12h18m-8-8 8 8-8 8',
 star:'m12 2 3.08 6.32L22 9.35l-5 4.89 1.18 6.89L12 17.87l-6.18 3.26L7 14.24 2 9.35l6.92-1.03Z',
 recent:'M3 11a9 9 0 1 1 1.9 6.8M3 5.5V11h5.4M12 7v5l3 2',
 settings:'m10 2-1 2.4-2 .95-2.4-.46-2 3.4 1.6 1.95v3.52L2.6 15.7l2 3.4 2.4-.46 2 .96 1 2.4h4l1-2.4 2-.96 2.4.46 2-3.4-1.6-1.94v-3.52l1.6-1.95-2-3.4-2.4.46-2-.95L14 2ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
 left:'m14.5 5-7 7 7 7', right:'m9.5 5 7 7-7 7', down:'m5.5 9 6.5 6.5L18.5 9', plus:'M5 12h14M12 5v14',
 search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5',
 lock:'M6 10h12q2 0 2 2v8q0 2-2 2H6q-2 0-2-2v-8q0-2 2-2Zm1 0V7a5 5 0 1 1 10 0v3m-5 5v2',
 panel:'M4 3.5h16a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM9 4v16',
 sort:'M3 6h12M3 12h9M3 18h6M18 9v12m-3-3 3 3 3-3',
 filter:'M3 4h18l-4.5 7h-9L3 4Zm5 11h8l-2 5h-4l-2-5Z',
 pin:'M8 3h8l-1 7 3.5 3.5V15h-13v-1.5L9 10ZM12 15v7',
 edit:'m15 5 4 4M3.5 20.5l4.8-1L21 6.8a1.8 1.8 0 0 0 0-2.5L19.7 3a1.8 1.8 0 0 0-2.5 0L4.5 15.7Z',
 more:'M5 12h.01M12 12h.01M19 12h.01',
 user:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4.5 21c0-8.5 15-8.5 15 0',
 key:'M13.1 14.9a6.3 6.3 0 1 0-4-4L2.5 17.5v4h4v-3h3v-2ZM17 7h.01',
 copy:'M10 9h9q2 0 2 2v8q0 2-2 2h-9q-2 0-2-2v-8q0-2 2-2ZM15 5q0-2-2-2H5q-2 0-2 2v8q0 2 2 2',
 eye:'M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 eyeOff:'M3 3l18 18M9 5q7-2 13 7l-3 4M5 7l-3 5q6 9 14 7',
 globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-6 4-6 16 0 20 6-4 6-16 0-20Z',
 open:'M14 3h7v7M21 3 10 14m0-10H5q-2 0-2 2v13q0 2 2 2h13q2 0 2-2v-5',
 note:'M14 21H5q-2 0-2-2V5q0-2 2-2h14q2 0 2 2v9Zm0 0v-5q0-2 2-2h5M8 8h8m-8 4h4',
 link:'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 4a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
 clock:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 6v6l4 2',
 check:'m4 12 5 5L20 6', close:'M5 5l14 14M19 5 5 19',
 trash:'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
 refresh:'M20 11a8 8 0 1 0-1.5 6M20 5v6h-6',home:'M3 10l9-8 9 8v11h-6v-8H9v8H3Z',
 shield:'M12 2 3 6v6q0 6 9 10 9-4 9-10V6Zm-4 10 3 3 5-6',
 office:'M4 21V3h11v18M2 21h20m-7-13h5v13M8 7h3m-3 4h3m-3 4h3',
 tag:'M3 3h9l10 10-9 9L3 12ZM8 8h.01', arrow:'M4 12h16m-6-6 6 6-6 6'
}
const icon=(name,size=18,extra='')=>name==='mailFilled'?
 `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 6.1q0-2 2-2h16q2 0 2 2L12 13ZM2 8l10 6.9L22 8v10q0 2-2 2H4q-2 0-2-2Z"/></svg>`:
 `<svg class="icon ${extra}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name==='more'?3.8:1.75}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
const brandLogo=`<svg class="brandLogo" width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
 <defs><linearGradient id="lid" x2="1" y2=".7"><stop stop-color="#00ffea"/><stop offset="1" stop-color="#00cbff"/></linearGradient>
 <linearGradient id="face" x2=".4" y2="1"><stop stop-color="#00dfff"/><stop offset="1" stop-color="#009aff"/></linearGradient></defs>
 <path d="M18 1 33 9.4 18 18 3 9.4Z" fill="url(#lid)"/><path d="M3 11 17.2 19.2V35L3 26.7Z" fill="#00dafa"/>
 <path d="M33 11 18.8 19.2V35L33 26.7Z" fill="url(#face)"/></svg>`
const logoMap={
 qqmail:['linear-gradient(160deg,#ffda3c,#ff9805)','<rect x="6" y="12" width="36" height="25" rx="4.5" fill="white"/><path d="M7 15 22 26q2 1.4 4 0l15-11" stroke="#ffad16" stroke-width="2.8" fill="none"/>'],
 icloud:['#fff','<path fill="#36a7fa" d="M13 35a9 9 0 1 1 1-18 12 12 0 0 1 23 3 7.6 7.6 0 0 1-1 15Z"/><circle cx="14" cy="26" r="9" fill="#52bfff"/><circle cx="25" cy="22" r="11.5" fill="#2598f8"/><path d="M14 35a11 11 0 0 1 22 0" fill="#42b1fc"/>'],
 'microsoft 365':['white','<path fill="#f25022" d="M7 7h16v16H7Z"/><path fill="#7fba00" d="M25 7h16v16H25Z"/><path fill="#00a4ef" d="M7 25h16v16H7Z"/><path fill="#ffb900" d="M25 25h16v16H25Z"/>'],
 mail:['#7164ec','<g stroke="white" fill="none" stroke-width="2.8"><rect x="8" y="12" width="32" height="24" rx="5"/><path d="m9 15 15 11 15-11"/></g>'],
 claude:['linear-gradient(135deg,#f0784c,#fb8053)', Array.from({length:12},(_,i)=>`<path fill="white" transform="rotate(${i*30+(i%2)*3} 24 24)" d="M22.6 25 22.6 ${[8,8.3,7.5,8.5][i%4]}l${[3,3.2,2.8][i%3]} -.35L25.5 25Z"/>`).join('')],
 google:['#fff','<g transform="translate(7 7) scale(.71)"><path fill="#4285f4" d="M46 24.6c0-1.6-.1-3-.4-4.6H24v9h12.3c-.5 2.8-2.1 5.2-4.6 6.8l7.6 5.8C43.7 37.6 46 31.7 46 24.6Z"/><path fill="#34a853" d="M24 47c6.2 0 11.6-2.1 15.3-5.5l-7.6-5.8c-6.4 4.2-17.4 2.6-20.6-7.4l-7.9 6C7 42 14.9 47 24 47Z"/><path fill="#fbbc05" d="M11.1 28.4a14 14 0 0 1 0-8.8l-7.9-6.1a23 23 0 0 0 0 21Z"/><path fill="#ea4335" d="M24 10c3.4 0 6.5 1.2 8.9 3.5L39.7 7C35.5 3 30 1 24 1 15 1 7 6 3.2 13.6l7.9 6A13.6 13.6 0 0 1 24 10Z"/></g>'],
 gmail:['#fff','<path stroke="#4285f4" stroke-width="7" d="M9 37V14"/><path stroke="#34a853" stroke-width="7" d="M39 37V14"/><path fill="none" stroke="#ea4335" stroke-width="7" stroke-linejoin="round" d="m8 13 16 12 16-12"/><path fill="#c5221f" d="M5.5 19v-6q1-4 5-2l2 1.5v11Z"/><path fill="#fbbc04" d="M42.5 19v-6q-1-4-5-2l-2 1.5v11Z"/>'],
 chatgpt:['#fff',Array.from({length:6},(_,i)=>`<path transform="rotate(${60*i} 24 24)" fill="none" stroke="#17171c" stroke-linejoin="round" stroke-width="2.05" d="M18 27.46V15.8L28.8 9.6A9 9 0 0 1 40 22"/>`).join('')],
 outlook:['#fff','<rect x="14" y="7" width="26" height="32" rx="3" fill="#0866cb"/><path fill="#20b5fd" d="M27 12h13v14H27Z"/><path fill="#40b4fc" d="M14 35V21l14 8 15-8v16q0 3-3 3H17Z"/><path fill="#1384e2" d="M14 21l28 18-2 1H14Z"/><rect x="5" y="14" width="21" height="22" rx="2" fill="#0664bf"/><ellipse cx="15.5" cy="25" rx="5" ry="6" stroke="white" stroke-width="2.8" fill="none"/>'],
 github:['#fafafa','<path fill="#17181a" d="M24 5a19 19 0 0 0-6 37c1 .3 1.4-.4 1.4-1v-3.6c-6 1.3-7.4-2.8-7.4-2.8-1-2.4-2.5-3-2.5-3-2-1.4.2-1.4.2-1.4 2.3.2 3.5 2.4 3.5 2.4 2.1 3.5 5.2 2.5 6.4 2 .2-1.5.8-2.5 1.4-3.1-5-.6-10.2-2.5-10.2-10.8 0-2.4.9-4.4 2.3-6-.2-.6-1-2.8.2-5.9 0 0 1.9-.6 6.2 2.3 3.3-.9 6.7-.9 10 0 4.2-2.9 6.1-2.3 6.1-2.3 1.3 3.1.5 5.3.2 6a8.7 8.7 0 0 1 2.3 5.9c0 8.3-5.2 10.2-10.2 10.8 1 1 1.6 2.3 1.6 4.4v5c0 .7.4 1.3 1.5 1A19 19 0 0 0 24 5Z"/>'],
 figma:['#111115','<path fill="#ff4e24" d="M24 6h-6a6 6 0 0 0 0 12h6Z"/><path fill="#ff8173" d="M24 6h6a6 6 0 0 1 0 12h-6Z"/><path fill="#af61ff" d="M24 18h-6a6 6 0 0 0 0 12h6Z"/><circle fill="#18baff" cx="30" cy="24" r="6"/><path fill="#04cf8e" d="M24 30h-6a6 6 0 1 0 6 6Z"/>'],
 notion:['#fafafa','<path fill="none" stroke="#161616" stroke-width="2.5" d="M8 10l25-2 7 5v26l-26 2-6-6Zm0 0 6 5v26m0-26 26-2"/><text x="17" y="36" font-size="25" font-weight="bold" font-family="Georgia">N</text>'],
 vercel:['#070709','<path fill="white" d="m24 8 18 30H6Z"/>'],
 cloudflare:['linear-gradient(#ff972f,#ff710e)','<path fill="white" d="M5 31a6 6 0 0 1 6-7 12 12 0 0 1 23-1 7 7 0 0 1 9 8H5Z"/><path d="M17 28h23" stroke="#ff8920" stroke-width="1.4"/>'],
 aws:['#25252e','<text x="24" y="26" text-anchor="middle" font-family="Helvetica" font-size="16" font-weight="bold" fill="white">AWS</text><path d="M8 29q14 11 31 1m-5-1 6-1-2 6" fill="none" stroke="#ffa928" stroke-width="2.4" stroke-linecap="round"/>'],
 docker:['#1179c9','<path fill="white" d="M5 24h27q3 0 3-2-2-3 0-7 4 2 4 6 3-1 6 1-2 4-8 4-4 11-17 11T5 24Z"/><path stroke="white" stroke-width="4" stroke-dasharray="4 1" d="M8 21h24M13 16h14M23 11h4"/>'],
 stripe:['linear-gradient(135deg,#774bff,#6633f4)','<path fill="white" d="M34 12q-5-2-10-2-11 0-11 9c0 10 14 8 14 12 0 3-8 2-14-1v7q6 2 11 2 12 0 12-9c0-10-14-8-14-12 0-3 8-2 12 1Z"/>'],
 linear:['#6066dc','<circle cx="24" cy="24" r="16" fill="white"/><path stroke="#6066dc" stroke-width="2" d="m6 15 27 27M5 22l21 21M5 29l15 15"/>'],
}
const palette=['#7860ed','#349bb2','#5082ef','#d2774f','#d35b84','#429476']
const projectColors=[...palette,'#5067b7','#278c80','#b465d3','#b78332','#b84e54','#486c91']
const projectIcons=[
 '<path fill="white" d="M5 35 18 12l5 9-8 14Zm13 0 12-22 13 22Z"/>',
 '<path fill="white" d="M24 5 29 19 43 24 29 29 24 43 19 29 5 24 19 19Z"/>',
 '<path fill="none" stroke="white" stroke-width="3.5" d="M9 24 24 9l15 15-15 15ZM9 15 24 30 39 15"/>',
 '<circle cx="24" cy="24" r="13" fill="none" stroke="white" stroke-width="6"/>',
 ...[
  'M3 4h18v16H3ZM3 9h18M6 6.5h.01M9 6.5h.01', // browser
  'M3 19a9 9 0 0 1 18 0ZM12 19l5-7', // gauge
  paths.code,paths.office,paths.globe,'M13 2 4 14h7l-1 8 10-12h-7Z', // lightning
  paths.bot,paths.shield,paths.folder,paths.settings,paths.tag,
  'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', // grid
  'M4 4v17M4 5q4-3 8 0t8 0v10q-4 3-8 0t-8 0', // flag
  'M4 5h16v12H9l-5 4Z', // conversation
  'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0ZM4 6v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0', // database
  paths.activity,paths.home,paths.key,paths.mail,
  'M3 7h4l2-3h6l2 3h4v13H3ZM16 13.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z', // camera
  'M12 2 21 7v10l-9 5-9-5V7Zm0 10 9-5M12 12 3 7m9 5v10', // cube
  'M4 20V4m0 16h16M8 16v-4m5 4V8m5 8V5', // chart
  paths.note,paths.clock,paths.account,paths.search,
  'M3 12h18M12 3v18M5.6 5.6l12.8 12.8m0-12.8L5.6 18.4' // asterisk
 ].map(d=>`<path d="${d}" transform="translate(6 6) scale(1.5)" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`)
]
const validProjectIcon=index=>Number.isSafeInteger(index)&&index>=0
function assignProjectIcons(projects){
 const used=new Set(),pending=[]
 for(const project of projects){
  if(validProjectIcon(project.iconIndex)&&!used.has(project.iconIndex))used.add(project.iconIndex)
  else pending.push(project)
 }
 // Reserve the original colors where possible before filling the unused slots.
 const remaining=[]
 for(const project of pending){
  const index=project.color
  if(!validProjectIcon(project.iconIndex)&&validProjectIcon(index)&&index<palette.length&&!used.has(index)){
   project.iconIndex=index
   used.add(index)
  }else remaining.push(project)
 }
 let index=0
 for(const project of remaining){
  while(used.has(index))index++
  project.iconIndex=index
  used.add(index)
 }
}
function projectAppearance(r){
 const index=validProjectIcon(r.iconIndex)?r.iconIndex:validProjectIcon(r.color)?r.color:0
 const cycle=Math.floor(index/projectIcons.length)
 const glyphIndex=index%projectIcons.length
 const bg=projectColors[(glyphIndex+cycle)%projectColors.length]
 const glyph=cycle<projectColors.length?projectIcons[glyphIndex]:
  `<text x="24" y="25" dominant-baseline="middle" text-anchor="middle" fill="white" font-size="16" font-weight="650">${index+1}</text>`
 return [bg,glyph]
}
function initialColor(name){
 let hash=0
 for(const char of name)hash=(Math.imul(hash,31)+char.codePointAt(0))>>>0
 return palette[hash%palette.length]
}
function logo(r,size=42){
 let k=r.brand?.toLowerCase()
 if(r.type==='mail'){
  const host=r.url?new URL(r.url).hostname:''
  k=({'mail.qq.com':'qqmail','mail.google.com':'gmail','outlook.live.com':'outlook',
      'outlook.office.com':'microsoft 365','www.icloud.com':'icloud'})[host]||'mail'
 }
 let [bg,g]=r.type==='project'?projectAppearance(r):logoMap[k]||[initialColor(r.name),null]
 if(r.type==='mail'&&['outlook','gmail','microsoft 365','icloud'].includes(k)){
  bg='transparent'
  g=`<g transform="translate(-6 -6) scale(1.25)">${g}</g>`
 }
 const dimensions=r.type==='account'?'':`--logo-size:${size}px`
 return `<span class="logo" style="background:${bg};${dimensions}">${g?`<svg width="100%" height="100%" viewBox="0 0 48 48">${g}</svg>`:esc(Array.from(r.name)[0].toUpperCase())}</span>`
}
