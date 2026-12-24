'use strict'
const path=require('node:path')
const {inflateRawSync}=require('node:zlib')
const {setImmediate:yieldTurn}=require('node:timers/promises')
const sax=require('sax')
const {memoSearchQuery}=require(path.join(__dirname,path.basename(__dirname)==='app.asar'?'assets':'../UI','memo-documents.js'))
const invalid=()=>{throw Error('无法解析文件')}

// Read only the requested OOXML members. No archive member becomes a path.
function archive(data){
  const u16=i=>data.readUInt16LE(i),u32=i=>data.readUInt32LE(i)
  const names=new Map()
  let remaining=64*1024*1024
  for(let i=data.length-22;i>=Math.max(0,data.length-65557);i--){
    if(u32(i)!==0x06054b50||i+22+u16(i+20)!==data.length)continue
    let offset=u32(i+16)
    const count=u16(i+10)
    if(count>=20000)invalid()
    for(let j=0;j<count;j++){
      if(offset+46>i||u32(offset)!==0x02014b50)invalid()
      const end=offset+46+u16(offset+28)
      if(end>i)invalid()
      names.set(data.toString('utf8',offset+46,end),offset)
      offset=end+u16(offset+30)+u16(offset+32)
    }
    break
  }
  return {
    has:name=>names.has(name),
    list(pattern){
      const result=[]
      for(const name of names.keys()){
        const match=name.match(pattern)
        if(match)result.push([Number(match[1]),name])
      }
      if(!result.length)invalid()
      return result.sort((a,b)=>a[0]-b[0])
    },
    part(name){
      const i=names.get(name)
      if(i===undefined||(u16(i+8)&1))invalid()
      const size=u32(i+24),packed=u32(i+20),header=u32(i+42),method=u16(i+10)
      if(!size||!packed||size>remaining||u32(header)!==0x04034b50)invalid()
      remaining-=size
      const start=header+30+u16(header+26)+u16(header+28)
      if(start+packed>data.length)invalid()
      const part=data.subarray(start,start+packed)
      const raw=method===8?inflateRawSync(part,{maxOutputLength:size}):method===0?part:invalid()
      if(raw.length!==size||raw.includes(0))invalid()
      return raw.toString('utf8')
    }
  }
}
async function blocks(text,block,visit){
  if(text.includes('<!DOCTYPE'))invalid()
  const reader=sax.parser(true,{strictEntities:true})
  let attrs,value='',count=0,capture=false
  reader.onopentag=node=>{
    const tag=node.name.split(':').pop()
    if(tag===block){count++;attrs=node.attributes;value=''}
    if(!attrs)return
    if(tag==='t'||tag==='v')capture=true
    if(tag==='br'||tag==='tab')value+='\t'
  }
  reader.ontext=reader.oncdata=s=>{if(capture)value+=s}
  reader.onclosetag=name=>{
    const tag=name.split(':').pop()
    if(tag==='t'||tag==='v')capture=false
    if(tag===block){visit(count,attrs,value);attrs=null}
  }
  for(let i=0;i<text.length;i+=131072){
    reader.write(text.slice(i,i+131072))
    if(i)await yieldTurn()
  }
  reader.close()
}

let library
async function withPDF(data,fn){
  library??=require('@hyzyla/pdfium').PDFiumLibrary.init()
  const pdf=await (await library).loadDocument(data)
  try{return await fn(pdf)}finally{pdf.destroy()}
}
const readable=text=>/[\p{L}\p{N}]/u.test(text)
function isText(name){
  return /^\.(txt|md|markdown|csv|tsv|log|json|xml|yaml|yml|ini|sql)$/i.test(path.extname(name))
}
// UTF-16 offsets point into the decoded attachment, including blank lines.
function* textLines(data,first=1,start=0,last=Infinity){
  const encoding=data[0]===255&&data[1]===254?'utf-16le':data[0]===254&&data[1]===255?'utf-16be':'utf-8'
  let text
  try{text=new TextDecoder(encoding,{fatal:true}).decode(data)}
  catch{text=new TextDecoder('gb18030',{fatal:true}).decode(data)}
  if(text.includes('\0'))invalid()
  const lineBreak=/\r\n?|[\n\u2028\u2029]/g
  lineBreak.lastIndex=start
  let count=0,total=0
  for(let i=first;start<text.length&&i<=last;i++){
    const match=lineBreak.exec(text),end=match?.index??text.length
    const line=text.slice(start,end).trim()
    if(line){
      total+=Buffer.byteLength(line)
      if(total>24*1024*1024||++count>200000)invalid()
      yield {position:'第 '+i+' 行',text:line,lineStart:start,scan:0}
    }
    if(!match)break
    start=lineBreak.lastIndex
  }
}

async function read(data,name,target){
  const parts=[]
  let total=0
  function add(position,text,scan=0){
    if(target&&target!==position)return
    text=text.trim()
    if(!text&&!scan)return
    total+=Buffer.byteLength(text)
    if(total>24*1024*1024||parts.length>=200000)invalid()
    parts.push({position,text,scan})
  }
  const ext=path.extname(name).toLowerCase()
  if(ext==='.pdf'){
    await withPDF(data,async pdf=>{
      if(!pdf.getPageCount())invalid()
      for(let n=1;n<=pdf.getPageCount();n++){
        const label='第 '+n+' 页'
        if(target&&target!==label)continue
        const page=pdf.getPage(n-1)
        try{
          const text=page.getText()
          if(readable(text))add(label,text)
          else add(label,'',n)
        }finally{page.close()}
        if(n%5===0)await yieldTurn()
      }
    })
  }else if(ext==='.docx'){
    await blocks(archive(data).part('word/document.xml'),'p',(n,_,text)=>add('第 '+n+' 段',text))
  }else if(ext==='.pptx'){
    const zip=archive(data)
    for(const [n,file] of zip.list(/^ppt\/slides\/slide(\d+)\.xml$/)){
      const label='第 '+n+' 张幻灯片'
      if(target&&target!==label)continue
      let text=''
      await blocks(zip.part(file),'p',(_,attrs,v)=>{text+=v+'\n'})
      add(label,text)
    }
  }else if(ext==='.xlsx'){
    const zip=archive(data),strings=[]
    if(zip.has('xl/sharedStrings.xml'))await blocks(zip.part('xl/sharedStrings.xml'),'si',(_,attrs,v)=>strings.push(v))
    for(const [n,file] of zip.list(/^xl\/worksheets\/sheet(\d+)\.xml$/)){
      const base='工作表 '+n+' · '
      if(target&&!target.startsWith(base))continue
      await blocks(zip.part(file),'c',(i,a,v)=>add(base+(a.r||'单元格 '+i),a.t==='s'?strings[Number(v)]??'':v))
    }
  }else if(isText(name)){
    for(const item of textLines(data)){
      if(target&&item.position!==target)continue
      add(item.position,item.text)
      parts[parts.length-1].lineStart=item.lineStart
      if(target)break
      if(parts.length%4000===0)await yieldTurn()
    }
  }else invalid()
  return parts
}

async function scan(data,number,desktop){
  return withPDF(data,async pdf=>{
    const page=pdf.getPage(number-1)
    try{
      if(readable(page.getText()))invalid()
      const {originalWidth:w,originalHeight:h}=page.getOriginalSize()
      if(!(w>0&&h>0&&Number.isFinite(w+h)))invalid()
      const {width,height,data}=await page.render({scale:Math.min(3,2400/Math.max(w,h)),render:'bitmap'})
      const pixels=Buffer.from(data)
      let blank=true
      for(let i=0;i<pixels.length;i+=4){
        if(pixels[i]!==255||pixels[i+1]!==255||pixels[i+2]!==255)blank=false
        const red=pixels[i]
        pixels[i]=pixels[i+2]
        pixels[i+2]=red
      }
      if(blank)return null
      const image=desktop.nativeImage.createFromBitmap(pixels,{width,height})
      if(image.isEmpty())invalid()
      return image.toJPEG(92)
    }finally{page.close()}
  })
}
// Keep large PDF pages and single-line files off the renderer's IPC queue.
function preview(text,term=''){
  if(text.length<=4096)return text
  const [at,stop]=memoSearchQuery(term.slice(0,256)).ranges(text,1)[0]||[0,0]
  const start=Math.max(0,at-48),end=stop+160
  return (start?'…':'')+text.slice(start,end)+(end<text.length?'…':'')
}
module.exports={read,scan,preview,isText,textLines}
