'use strict'
const path=require('node:path')
const {readFileSync}=require('node:fs')
const {imageSize}=require('image-size')
const {randomUUID}=require('node:crypto')

const clean=value=>String(value??'').replace(/[\x00-\x1f]/g,' ')
const escape=value=>clean(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const meta=row=>[row.date,row.time,row.category,...row.tags.map(tag=>'#'+tag)].join('    ')
function highlightColor({flags,highlight}) {
  if (typeof highlight==='string'&&/^[\da-f]{6}$/i.test(highlight)) return highlight.toUpperCase()
  if (flags.includes('mark')) return 'FFEA98'
}
function style(flags) {
  const has=(...values)=>values.some(value=>flags.includes(value))
  return {bold:has('b','strong','h2','h3','h4'),italics:has('em','i'),strike:has('s','del','strike'),
    underline:has('u')?{}:undefined,
    font:has('pre','code')?'Consolas':'Microsoft YaHei',size:has('h2')?36:has('h3')?32:has('h4')?28:23}
}
async function word(rows,store) {
  const {Document,Paragraph,TextRun,ImageRun,Table,TableRow,TableCell,Packer,Header,Footer,PageNumber,ImportedXmlComponent}=require('docx')
  const assets=path.basename(__dirname)==='app.asar'?'assets':'../UI'
  const marker=readFileSync(path.join(__dirname,assets,'memo-marker.xml'),'utf8').trim()
  const children=[]
  const text=(value,format={})=>new TextRun({...format,text:clean(value)})
  const paragraph=(runs,{before=0,after=120,line=380,...options}={})=>
    new Paragraph({spacing:{before,after,line,lineRule:'atLeast'},children:runs,...options})
  for (const [index,row] of rows.entries()) {
    // The inline marker belongs to the first line. Paragraph borders would
    // stretch through the 44 pt record gap and every line of a wrapped title.
    const color=/^#[0-9a-f]{6}$/i.test(row.color)?row.color.slice(1):'647392'
    const bar=ImportedXmlComponent.fromXmlString(marker.replaceAll('MARKER_ID',String(1000000+index))
      .replace('MARKER_COLOR',color)).root[0]
    const first={before:index?880:0,indent:{left:240,hanging:240},tabStops:[{type:'left',position:240}]}
    if (row.title) children.push(paragraph([bar,text(row.title,{bold:true,size:rows.length>1?34:40,color:'172A45'})],
      {...first,line:rows.length>1?500:580,after:80,keepNext:true}))
    children.push(paragraph([...(row.title?[]:[bar]),text(meta(row),{color:'586C87',size:20})],
      {...(row.title?{}:first),after:200,line:row.title?340:420,keepNext:row.body.length>0}))
    let table
    for (const block of row.body) {
      if (block.cells) {
        if (!table) { table=[]; children.push(table) }
        table.push(new TableRow({children:block.cells.map(value=>new TableCell({
          children:[paragraph([text(value,{size:21})],{after:0,line:320})]
        }))}))
        continue
      }
      table=null
      if (block.image) {
        const data=store.image(block.image)
        const {type,width,height}=imageSize(data), scale=Math.min(1,627/width,395/height)
        children.push(paragraph([new ImageRun({data,type,transformation:{width:width*scale,height:height*scale}})],
          {alignment:'center',keepNext:!!block.caption}))
        if (block.caption) children.push(paragraph([text(block.caption,{size:19,color:'586C87'})],{alignment:'center'}))
      } else children.push(paragraph(block.runs.map(run=>{
        const fill=highlightColor(run)
        return text(run.text,{...style(run.flags),shading:fill?{type:'clear',fill}:undefined})
      })))
    }
  }
  const header=new Header({children:[paragraph([text('WorkNook',{color:'345DC7',bold:true,size:20}),
    text('     /     备忘录',{color:'586C87',size:19})],{after:0,line:240})]})
  const footer=new Footer({children:[paragraph([new TextRun({children:['第 ',PageNumber.CURRENT,' 页'],size:18,color:'586C87'})],
    {alignment:'right',after:0,line:240})]})
  return Packer.toBuffer(new Document({sections:[{
    properties:{page:{margin:{top:1332,right:1191,bottom:1247,left:1191,header:624,footer:624}}},
    headers:{default:header},footers:{default:footer},
    children:children.map(child=>Array.isArray(child)?new Table({rows:child,width:{size:100,type:'pct'}}):child)
  }]}))
}

function html(rows,store,images) {
  function run(value) {
    const f=style(value.flags),fill=highlightColor(value)
    const decoration=[f.underline?'underline':'',f.strike?'line-through':''].join(' ').trim()||'none'
    return '<span style="font:'+ (f.italics?'italic ':'')+(f.bold?'bold ':'')+f.size/2+'pt '+f.font+
      ';text-decoration:'+decoration+';background:'+(fill?'#'+fill:'transparent')+'">'+escape(value.text)+'</span>'
  }
  let body=''
  for (const row of rows) {
    const color=/^#[0-9a-f]{6}$/i.test(row.color)?row.color:'#647392'
    body+='<section style="--accent:'+color+'">'+(row.title?'<h1>'+escape(row.title)+'</h1>':'')+'<p class="meta">'+escape(meta(row))+'</p>'
    let table=false
    for (const block of row.body) {
      if (block.cells) {
        if (!table) body+='<table>'
        table=true
        body+='<tr>'+block.cells.map(cell=>'<td>'+escape(cell)+'</td>').join('')+'</tr>'
        continue
      }
      if (table) { body+='</table>';table=false }
      if (block.image) {
        const url='https://memo.invalid/'+images.size
        images.set(url,store.image(block.image))
        body+='<figure><img src="'+url+'"><figcaption>'+escape(block.caption)+'</figcaption></figure>'
      } else body+='<p>'+block.runs.map(run).join('')+'</p>'
    }
    body+=(table?'</table>':'')+'</section>'
  }
  return '<!doctype html><meta charset="utf-8"><style>@page{size:A4;margin:22mm 21mm}'+
    'body{font:11.5pt/1.6 "Microsoft YaHei",sans-serif;color:#172a45;overflow-wrap:anywhere;white-space:pre-wrap}'+
    'h1,.meta{break-after:avoid;margin:0 0 10pt}h1{font-size:'+(rows.length>1?17:20)+'pt;margin-bottom:4pt}'+
    'section+section{margin-top:44pt}section>:first-child{padding-left:12pt;position:relative}'+
    'section>:first-child:before{content:"";position:absolute;left:0;top:calc(.8em - 7.5pt);width:4.5pt;height:15pt;border-radius:3pt;background:var(--accent)}'+
    'table{border-collapse:collapse;width:100%;table-layout:fixed}td{border:1px solid #bdcada;padding:6px}'+
    'figure,tr{break-inside:avoid}figure{margin:12pt 0}img{max-width:100%;max-height:216mm}'+
    'figcaption,.meta{font-size:10pt;color:#586c87}</style>'+body
}
async function pdf(rows,store) {
  const {BrowserWindow,session}=store.desktop
  const images=new Map(),page=html(rows,store,images)
  // In-memory print session without the workspace preload, scripts or network.
  const ses=session.fromPartition('memo-print-'+randomUUID())
  ses.protocol.handle('https',req=>{
    if (req.url==='https://memo.invalid/') return new Response(page,{headers:{
      'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"}})
    const data=images.get(req.url)
    return data?new Response(data,{headers:{'Content-Type':data[0]===137?'image/png':'image/jpeg'}}):new Response(null,{status:404})
  })
  let win
  try {
    win=new BrowserWindow({show:false,webPreferences:{session:ses,sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false}})
    await win.loadURL('https://memo.invalid/')
    return await win.webContents.printToPDF({printBackground:true,preferCSSPageSize:true})
  } finally {
    win?.destroy()
    ses.protocol.unhandle('https')
  }
}
module.exports={word,pdf}
