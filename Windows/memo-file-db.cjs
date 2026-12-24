'use strict'
const path=require('node:path')
const fs=require('node:fs')
const {DatabaseSync}=require('node:sqlite')
const parser=require('./memo-file-parser.cjs')
const {documentPage}=require('./memo-cloud.cjs')

function tokens(text){
  let result=''
  const chunks=[]
  for(const c of text.normalize('NFKC').toLowerCase()){
    const code=c.codePointAt(0)
    if(/\s|\u200b/.test(c))continue
    result+=(code<128&&!/[a-z0-9]/.test(c)?'x'+code:c)+' '
    if(result.length>=16384){chunks.push(result);result=''}
  }
  return chunks.length?chunks.join('')+result:result
}

// Same address format as MemoFileLocation on macOS.
const groupSize=32,stride=2**26,sheetSize=2**34
function pack(position){
  const number=position.match(/^第 (\d+) (行|段|页|张幻灯片)$/)
  if(number)return Number(number[1])
  const cell=position.match(/^工作表 (\d+) · (?:单元格 (\d+)|([A-Z]{1,3})(\d+))$/)
  if(!cell||+cell[1]<1||+cell[1]>524287)return position
  const base=(+cell[1]-1)*sheetSize
  if(cell[2])return -(base+Number(cell[2]))
  let column=0
  for(const c of cell[3])column=column*26+c.charCodeAt(0)-64
  if(column>16384||+cell[4]<1||+cell[4]>1048576)return position
  return base+(+cell[4]-1)*16384+column
}
function label(n,name){
  if(typeof n!=='number')return n
  const ext=path.extname(name).toLowerCase()
  if(ext==='.xlsx'){
    const index=Math.abs(n)-1,value=index%sheetSize
    const base='工作表 '+(Math.floor(index/sheetSize)+1)+' · '
    if(n<0)return base+'单元格 '+(value+1)
    let col=value%16384+1,letters=''
    while(col>0){
      col--
      letters=String.fromCharCode(65+col%26)+letters
      col=Math.floor(col/26)
    }
    return base+letters+(Math.floor(value/16384)+1)
  }
  if(n<0)return ''
  return '第 '+n+' '+({'.pdf':'页','.docx':'段','.pptx':'张幻灯片'}[ext]||'行')
}

class FileIndex {
  constructor(store){
    this.store=store
    this.path=path.join(store.root,'file-search-v1.sqlite')
    this.active=new Set()
    this.enabled=new Map()
  }
  close(){this.db?.close();this.db=null}
  open(){
    if(this.db)return this.db
    if(fs.existsSync(this.path)&&fs.lstatSync(this.path).isSymbolicLink())throw Error('索引路径无效')
    const db=new DatabaseSync(this.path)
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA temp_store=MEMORY')
      this.db=db
      const version=db.prepare('PRAGMA user_version').get().user_version
      if(version<0||version>2)throw Error('文件索引版本不兼容')
      if(version<2){
        let legacy
        this.transaction(()=>{
          legacy=!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='documents' AND type='table'").get()
          if(legacy)db.exec(`DROP INDEX IF EXISTS by_file;
            ALTER TABLE documents RENAME TO old_documents;
            ALTER TABLE parts RENAME TO old_parts;`)
          db.exec(`CREATE TABLE documents(id INTEGER PRIMARY KEY,file TEXT NOT NULL UNIQUE,name TEXT NOT NULL,state TEXT NOT NULL);
            CREATE TABLE parts(id INTEGER PRIMARY KEY AUTOINCREMENT,file INTEGER NOT NULL,
              position INTEGER NOT NULL,page INTEGER NOT NULL,ocr TEXT,job TEXT,started INTEGER);
            CREATE INDEX by_file ON parts(file,page);`)
          if(legacy)this.migrate()
          else db.exec("CREATE VIRTUAL TABLE terms USING fts5(tokens,tokenize='ascii',content='',detail=full,contentless_delete=1)")
          db.exec('PRAGMA user_version=2')
        })
        if(legacy)try{db.exec('VACUUM')}catch{}
      }
      this.retire()
      return db
    }catch(error){db.close();this.db=null;throw error}
  }
  migrate(){
    const db=this.db
    db.exec(`INSERT INTO documents(file,name,state) SELECT file,name,state FROM old_documents;
      INSERT INTO parts(id,file,position,page,ocr,job,started)
        SELECT p.id,(SELECT id FROM documents WHERE file=p.file),p.position,p.page,p.ocr,p.job,p.started
        FROM old_parts p;`)
    const update=db.prepare('UPDATE parts SET position=? WHERE id=?')
    for(const {id,position} of db.prepare('SELECT id,position FROM old_parts').iterate()){
      const packed=pack(position)
      if(packed!==position)update.run(packed,id)
    }
    db.exec('DROP TABLE old_parts; DROP TABLE old_documents')
    const candidates=db.prepare(`SELECT d.id,d.file,d.name,count(*) AS n FROM documents d JOIN parts p ON p.file=d.id
      GROUP BY d.id HAVING count(*)>=? AND max(p.page)=0`).all(groupSize)
    let changed=false
    for(const {id,file,name,n} of candidates){
      if(!parser.isText(name)||!require('./vault.cjs').uuid.test(file))continue
      let parts
      try{parts=Array.from(parser.textLines(this.store.read('file-'+file)))}catch{continue}
      if(parts.length!==n)continue
      this.removeParts(id)
      this.append(id,parts)
      changed=true
    }
    if(changed)db.exec("INSERT INTO terms(terms) VALUES('optimize')")
    db.exec("INSERT INTO terms(terms) VALUES('integrity-check')")
  }
  removeParts(id){
    this.db.prepare('DELETE FROM terms WHERE rowid IN (SELECT id FROM parts WHERE file=?)').run(id)
    this.db.prepare('DELETE FROM parts WHERE file=?').run(id)
  }
  transaction(fn){
    this.db.exec('BEGIN')
    try{fn();this.db.exec('COMMIT')}
    catch(error){this.db.exec('ROLLBACK');throw error}
  }
  update(enabled){
    this.enabled=enabled
    if(!this.db&&!fs.existsSync(this.path))return
    try{
      if(this.db)this.retire()
      else this.open()
    }catch{this.close()}
  }
  retire(){
    // A trashed item cannot be searched, but undo must not require another upload.
    const old=this.db.prepare('SELECT id,file,name FROM documents').all().filter(r=>this.store.live.get('file-'+r.file)!==r.name)
    if(!old.length)return
    this.transaction(()=>{
      for(const {id,file} of old){
        this.removeParts(id)
        this.db.prepare('DELETE FROM documents WHERE file=?').run(file)
      }
    })
  }
  put(file,name,parts){
    const state=!parts?'failed':parts.some(p=>p.scan)?'ocr':parts.length?'ready':'empty'
    this.transaction(()=>{
      const id=this.db.prepare('INSERT INTO documents(file,name,state) VALUES(?,?,?)').run(file,name,state).lastInsertRowid
      if(parts)this.append(id,parts)
    })
    return {state}
  }
  append(num,parts){
    const row=this.db.prepare('INSERT INTO parts(file,position,page) VALUES(?,?,?)')
    const fts=this.db.prepare('INSERT INTO terms(rowid,tokens) VALUES(?,?)')
    for(let i=0;i<parts.length;){
      const {position,text,scan,lineStart}=parts[i++]
      let value=tokens(text),pos=pack(position)
      if(parts.length>=groupSize&&lineStart!==undefined){
        const last=Math.ceil(pos/groupSize)*groupSize
        while(i<parts.length&&pack(parts[i].position)<=last){
          // Reserved delimiter cannot be produced by a single input scalar.
          value+='zz '+tokens(parts[i++].text)
        }
        pos=-(pos*stride+lineStart)
      }
      const id=row.run(num,pos,scan).lastInsertRowid
      if(!scan)fts.run(id,value)
    }
  }
  query(words){
    const hits=[]
    const find=this.db.prepare('SELECT d.file,min(p.id) AS part,p.position FROM terms JOIN parts p ON terms.rowid=p.id JOIN documents d ON p.file=d.id WHERE terms MATCH ? GROUP BY p.file')
    for(const term of words.slice(0,32)){
      if(typeof term!=='string'||term.length>256)continue
      const value=tokens(term)
      if(!value)continue
      for(const {file,part,position} of find.all('"'+value+'"')){
        if(this.enabled.has(file))hits.push({file,part:String(part),position:label(position,this.enabled.get(file)),term})
      }
    }
    return {hits}
  }
  async handle(d){
    const db=this.open()
    if(d.value==='fileList')return Object.fromEntries(db.prepare('SELECT file,state FROM documents').all()
      .filter(r=>this.enabled.has(r.file)).map(r=>[r.file,r.state]))
    if(d.value==='fileQuery')return this.query(d.terms)
    const file=String(d.file).toUpperCase(),name=this.enabled.get(file)
    const live=()=>this.enabled.get(file)===name&&this.db===db&&this.store.live?.has('file-'+file)
    if(!name||!live())return {error:'file'}
    const bytes=()=>this.store.read('file-'+file)
    if(d.value==='fileSnippet'){
      const row=db.prepare('SELECT position,ocr FROM parts WHERE file=(SELECT id FROM documents WHERE file=?) AND id=? AND (page=0 OR ocr IS NOT NULL)').get(file,d.part)
      if(!row)return {error:'file'}
      let position=label(row.position,name),text
      if(row.position<0&&parser.isText(name)){
        const first=Math.floor(-row.position/stride),start=-row.position%stride
        const needle=' '+tokens(d.term||'')
        if(needle.length===1)return {error:'file'}
        for(const line of parser.textLines(bytes(),first,start,Math.ceil(first/groupSize)*groupSize)){
          if(!(' '+tokens(line.text)).includes(needle))continue
          position=line.position
          text=line.text
          break
        }
      }else text=row.ocr??(await parser.read(bytes(),name,position))[0]?.text
      return live()&&text?{position,text:parser.preview(text,d.term)}:{error:'file'}
    }
    if(this.active.has(file))return {error:'busy'}
    this.active.add(file)
    try{
      if(d.value==='filePrepare'){
        const row=db.prepare('SELECT state FROM documents WHERE file=?').get(file)
        if(row)return row
        let parts
        try{parts=await parser.read(bytes(),name)}catch{}
        return live()?this.put(file,name,parts):{error:'file'}
      }
      const page=db.prepare('SELECT id,page,job,started FROM parts WHERE file=(SELECT id FROM documents WHERE file=?) AND page>0 AND ocr IS NULL ORDER BY page LIMIT 1').get(file)
      if(d.value!=='fileOCR'||!page)return {error:'file'}
      const job=page.started>Date.now()-3600000?page.job:null
      const jpeg=job?null:await parser.scan(bytes(),page.page,this.store.desktop)
      if(!live())return {error:'file'}
      const result=!job&&!jpeg?{text:''}:await documentPage(this.store,jpeg,job)
      if(!live())return {error:'file'}
      if(result.error){
        if(['expired','auth','format'].includes(result.error))db.prepare('UPDATE parts SET job=NULL,started=NULL WHERE id=?').run(page.id)
        return {state:'ocr',error:result.error}
      }
      if(result.job){
        db.prepare('UPDATE parts SET job=?,started=? WHERE id=?').run(result.job,job?page.started:Date.now(),page.id)
        return {state:'ocr',poll:true}
      }
      let state='ocr'
      this.transaction(()=>{
        db.prepare('UPDATE parts SET ocr=?,job=NULL,started=NULL WHERE id=?').run(result.text,page.id)
        if(result.text)db.prepare('INSERT INTO terms(rowid,tokens) VALUES(?,?)').run(page.id,tokens(result.text))
        if(!db.prepare('SELECT 1 FROM parts WHERE file=(SELECT id FROM documents WHERE file=?) AND page>0 AND ocr IS NULL LIMIT 1').get(file)){
          state=db.prepare('SELECT 1 FROM parts WHERE file=(SELECT id FROM documents WHERE file=?) AND (page=0 OR length(ocr)>0) LIMIT 1').get(file)?'ready':'empty'
          db.prepare('UPDATE documents SET state=? WHERE file=?').run(state,file)
        }
      })
      return {state,updated:true}
    }finally{this.active.delete(file)}
  }
}
module.exports={FileIndex}
