'use strict'
const fs=require('node:fs')
const path=require('node:path')
const models=['BAAI/bge-m3','BAAI/bge-large-zh-v1.5']
function photoText(item){
  const g=item.recognition?.glm
  if(!g)return ''
  const parts=[g.description,...[g.tags,g.names,g.related].flatMap(list=>Array.isArray(list)?list:[])]
  return Array.from(parts.filter(s=>typeof s==='string').join(' ').trim()).slice(0,360).join('')
}
const context=(id,model,text)=>'photo-embedding-v1/'+id+'/'+model+'/'+text

const tables=new Map([[models[0],'photo_m3'],[models[1],'photo_zh']])
const fingerprint=text=>require('node:crypto').createHash('sha256').update(text).digest('base64')

// vec0 owns the persistent embeddings. Only IDs and the current query are cached.
class PhotoVectors{
  constructor(store){
    this.store=store
    this.path=path.join(store.root,'photo-vectors-v1.sqlite')
    this.photos=new Map()
  }
  close(){
    this.db?.close()
    this.db=null
    this.last=null
  }
  open(){
    if(this.db)return
    const {DatabaseSync}=require('node:sqlite')
    if(fs.existsSync(this.path)&&!fs.lstatSync(this.path).isFile())throw Error('图片索引无效')
    const db=new DatabaseSync(this.path,{allowExtension:true})
    try{
      // Resolve beside this archive even when a test Electron hosts the packaged modules.
      const ext=path.basename(__dirname)==='app.asar'?path.join(path.dirname(__dirname),'vec0.dll'):
        require('sqlite-vec').getLoadablePath()
      db.loadExtension(ext)
      db.enableLoadExtension(false)
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; BEGIN')
      this.ready=new Map()
      for(const [model,table] of tables){
        db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS '+table+' USING vec0('+
          'file TEXT PRIMARY KEY, embedding FLOAT[1024] distance_metric=cosine, +fingerprint TEXT, chunk_size=64)')
        const ready=new Set(),stale=[]
        this.ready.set(model,ready)
        for(const row of db.prepare('SELECT file,fingerprint FROM '+table).iterate()){
          const text=this.photos.get(row.file)
          if(text&&fingerprint(text)===row.fingerprint)ready.add(row.file)
          else stale.push(row.file)
        }
        const remove=db.prepare('DELETE FROM '+table+' WHERE file=?')
        for(const file of stale)remove.run(file)
      }
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='photos'").get()){
        for(const {file,model,sealed} of db.prepare('SELECT file,model,sealed FROM photos').iterate()){
          const text=this.photos.get(file)
          if(!text||!tables.has(model)||sealed?.length!==4124)continue
          let vector
          try{vector=this.store.unseal(context(file,model,text),sealed)}catch{continue}
          this.insert(db,file,model,text,vector)
        }
        db.exec('DROP TABLE photos')
      }
      db.exec('PRAGMA user_version=2; COMMIT')
      this.db=db
    }catch(e){db.close();throw e}
  }
  insert(db,file,model,text,vector){
    if(this.ready.get(model).has(file))return
    db.prepare('INSERT INTO '+tables.get(model)+'(file,fingerprint,embedding) VALUES (?,?,?)')
      .run(file,fingerprint(text),vector)
    this.ready.get(model).add(file)
  }
  update(photos){
    const old=this.photos
    this.photos=photos
    try{
      if(!this.db){
        if(fs.existsSync(this.path))this.open()
        return
      }
      for(const [id,text] of old)if(photos.get(id)!==text){
        for(const [model,table] of tables){
          if(this.ready.get(model).delete(id))this.db.prepare('DELETE FROM '+table+' WHERE file=?').run(id)
        }
      }
    }catch{this.close()} // Keep saving usable even if the optional cache fails.
  }
  async perform({value,model,query,scope},embed){
    if(!models.includes(model))return {error:'model'}
    if(!this.photos.size)return {hits:[],count:0,more:false}
    this.open()
    const db=this.db,ready=this.ready.get(model)
    if(value==='photoQuery'){
      if(typeof query!=='string'||!query.trim()||query.length>160)return {error:'request'}
      if(!ready.size)return {hits:[]}
      if(this.last?.model!==model||this.last.query!==query){
        const [vector]=await embed([query])
        this.last={model,query,vector}
      }
      if(this.db!==db)return {error:'storage'}
      const args=[this.last.vector]
      let filter=''
      if(Array.isArray(scope)){
        const ids=scope.filter(file=>ready.has(file))
        if(!ids.length)return {hits:[]}
        filter=' AND file IN (SELECT value FROM json_each(?))'
        args.push(JSON.stringify(ids))
      }
      const hits=db.prepare('SELECT file,1-distance AS score FROM '+tables.get(model)+
        ' WHERE embedding MATCH ? AND k=24'+filter+' ORDER BY distance').all(...args)
      return {hits}
    }
    const batch=[]
    for(const row of this.photos){
      if(!ready.has(row[0]))batch.push(row)
      if(batch.length===12)break
    }
    if(batch.length){
      const values=await embed(batch.map(row=>row[1]))
      if(this.db!==db)return {error:'storage'}
      db.exec('BEGIN')
      try{
        batch.forEach(([file,text],i)=>{
          if(this.photos.get(file)===text)this.insert(db,file,model,text,values[i])
        })
        db.exec('COMMIT')
      }catch(e){
        this.close()
        throw e
      }
    }
    return {count:ready.size,more:ready.size<this.photos.size}
  }
}
module.exports={PhotoVectors,photoText}
