import Foundation
import SQLite3

// Local parts store only a numeric address and contentless FTS postings.
// Only scanned PDF pages can have an OCR result or a pending service job.
final class MemoFileDB:MemoSQLite {
    static let filename="file-search-v1.sqlite"
    private var canDelete=false
    init(_ storage:MemoStorage) throws {
        try super.init(storage:storage,filename:Self.filename)
        var version=0
        try statement("PRAGMA user_version") { s in
            if try step(s) {version=Int(sqlite3_column_int(s,0))}
        }
        guard (0...2).contains(version) else {throw VaultFailure.invalid}
        if version<2 {
            var legacy=false
            try transaction {
                try statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name='documents'") {legacy=try step($0)}
                if legacy {
                    try exec("""
                        DROP INDEX IF EXISTS by_file;
                        ALTER TABLE documents RENAME TO old_documents;
                        ALTER TABLE parts RENAME TO old_parts;
                        """)
                }
                try exec("""
                    CREATE TABLE documents(id INTEGER PRIMARY KEY,file TEXT NOT NULL UNIQUE,name TEXT NOT NULL,state TEXT NOT NULL);
                    CREATE TABLE parts(id INTEGER PRIMARY KEY AUTOINCREMENT,file INTEGER NOT NULL,
                        position INTEGER NOT NULL,page INTEGER NOT NULL,ocr TEXT,job TEXT,started INTEGER);
                    CREATE INDEX by_file ON parts(file,page);
                    """)
                if !legacy {
                    try exec("CREATE VIRTUAL TABLE terms USING fts5(tokens,tokenize='ascii',content='',detail=full\(sqlite3_libversion_number()>=3043000 ? ",contentless_delete=1":""))")
                }
                try checkTerms()
                if legacy {try migrate(storage)}
                try exec("PRAGMA user_version=2")
            }
            // Compaction is optional. A full disk must not roll back committed data.
            if legacy {try? exec("VACUUM")}
        } else { try checkTerms() }
    }

    private func checkTerms() throws {
        try statement("SELECT sql FROM sqlite_master WHERE name='terms'") { s in
            guard try step(s) else {throw VaultFailure.invalid}
            canDelete=column(s,0).contains("contentless_delete=1")
        }
    }

    private func migrate(_ storage:MemoStorage) throws {
        // Preserve all rowids, including trash, completed/empty OCR pages and
        // in-flight jobs. No request to a recognition provider is needed.
        try exec("""
            INSERT INTO documents(file,name,state) SELECT file,name,state FROM old_documents;
            INSERT INTO parts(id,file,position,page,ocr,job,started)
                SELECT p.id,(SELECT id FROM documents WHERE file=p.file),p.position,p.page,p.ocr,p.job,p.started
                FROM old_parts p;
            """)
        try statement("SELECT id,position FROM old_parts") { rows in
            try statement("UPDATE parts SET position=? WHERE id=?") { update in
                while try step(rows) {
                    let old=column(rows,1),packed=MemoFileLocation.pack(old)
                    if old==packed {continue}
                    sqlite3_reset(update)
                    try bind(update,[packed,column(rows,0)],nil)
                    _=try step(update)
                }
            }
        }
        try exec("DROP TABLE old_parts; DROP TABLE old_documents")
        var candidates=[(String,String,String,Int)]()
        try statement("""
            SELECT d.id,d.file,d.name,count(*) FROM documents d JOIN parts p ON p.file=d.id
            GROUP BY d.id HAVING count(*)>=\(MemoFileLocation.groupSize) AND max(p.page)=0
            """) { rows in
            while try step(rows) {
                let name=column(rows,2)
                if MemoFileLocation.isText(name) {
                    candidates.append((column(rows,0),column(rows,1),name,Int(sqlite3_column_int(rows,3))))
                }
            }
        }
        var regrouped=false
        for (num,file,name,count) in candidates {
            // An unavailable original can keep all of its old individual postings.
            guard let uuid=UUID(uuidString:file),
                  let rows=try? MemoFileParser.read(storage.attachment(uuid),name:name),rows.count==count else {continue}
            try removeParts(num)
            try append(rows,to:num)
            regrouped=true
        }
        if regrouped {try exec("INSERT INTO terms(terms) VALUES('optimize')")}
        try exec("INSERT INTO terms(terms) VALUES('integrity-check')")
    }

    // Encode ASCII punctuation so it cannot turn into query syntax or let
    // phrases run across separate spreadsheet cells. Keep OCR soft spaces.
    static func tokens(_ text:String) -> String {
        var result=""
        result.reserveCapacity(text.utf8.count)
        for c in text.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars {
            let v=c.value
            if c.properties.isWhitespace || v==8203 || v==65279 { continue }
            if v<128 && !(48...57).contains(v) && !(97...122).contains(v) {
                result+="x"+String(v)
            } else { result.unicodeScalars.append(c) }
            result+=" "
        }
        return result
    }

    func sync(_ retained:[String:String]) throws {
        var old=[(String,String)]()
        try statement("SELECT file,name,id FROM documents") { s in
            while try step(s) {
                let file=column(s,0)
                if retained["file-"+file] != column(s,1) { old.append((file,column(s,2))) }
            }
        }
        if !old.isEmpty { try transaction {
            for (file,num) in old {
                try removeParts(num)
                try run("DELETE FROM documents WHERE file=?",[file])
            }
        } }
    }
    private func removeParts(_ num:String) throws {
        if canDelete {
            try run("DELETE FROM terms WHERE rowid IN (SELECT id FROM parts WHERE file=?)",[num])
        } else {
            try exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.occ USING fts5vocab(main,terms,instance)")
            try run("""
                INSERT INTO terms(terms,rowid,tokens)
                SELECT 'delete',doc,group_concat(term,' ') FROM
                  (SELECT doc,term FROM occ WHERE doc IN (SELECT id FROM parts WHERE file=?) ORDER BY doc,offset)
                GROUP BY doc
                """,[num])
        }
        try run("DELETE FROM parts WHERE file=?",[num])
    }
    func state(for file:String) throws -> String? {
        var value:String?
        try statement("SELECT state FROM documents WHERE file=?") { s in
            try bind(s,[file],nil)
            if try step(s) { value=column(s,0) }
        }
        return value
    }
    func states() throws -> [String:String] {
        var states=[String:String]()
        try statement("SELECT file,state FROM documents") { s in
            while try step(s) { states[column(s,0)]=column(s,1) }
        }
        return states
    }
    func put(_ file:String,_ name:String,_ parts:[MemoFilePart]?) throws -> String {
        let state:String
        if let parts { state=parts.contains(where:{$0.scan>0}) ? "ocr":parts.isEmpty ? "empty":"ready" }
        else { state="failed" }
        try transaction {
            try run("INSERT INTO documents(file,name,state) VALUES(?,?,?)",[file,name,state])
            if let parts {try append(parts,to:String(sqlite3_last_insert_rowid(db)))}
        }
        return state
    }
    private func append(_ parts:[MemoFilePart],to num:String) throws {
        try statement("INSERT INTO parts(file,position,page) VALUES(?,?,?)") { row in
            try statement("INSERT INTO terms(rowid,tokens) VALUES(?,?)") { fts in
                func insert(_ pos:String,_ scan:Int,_ tokens:String) throws {
                    sqlite3_reset(row)
                    try bind(row,[num,pos,String(scan)],nil)
                    _=try step(row)
                    if scan>0 {return}
                    let id=String(sqlite3_last_insert_rowid(db))
                    sqlite3_reset(fts)
                    try bind(fts,[id,tokens],nil)
                    _=try step(fts)
                }
                let size=MemoFileLocation.groupSize
                var i=0
                while i<parts.count {
                    let part=parts[i],pos=MemoFileLocation.pack(part.position)
                    var value=Self.tokens(part.text)
                    i+=1
                    if parts.count>=size,let start=part.lineStart,let line=Int(pos) {
                        let last=((line-1)/size+1)*size
                        // "zz" can never be emitted by the single-scalar tokenizer.
                        // This prevents a phrase from crossing a physical line.
                        while i<parts.count,let next=Int(MemoFileLocation.pack(parts[i].position)),next<=last {
                            value+="zz "+Self.tokens(parts[i].text)
                            i+=1
                        }
                        try insert(String(-(line*MemoFileLocation.stride+start)),0,value)
                    } else {try insert(pos,part.scan,value)}
                }
            }
        }
    }
    func pending(_ file:String) throws -> (id:String,page:Int,job:String?)? {
        var next:(String,Int,String?)?
        try statement("SELECT id,page,job,started FROM parts WHERE file=(SELECT id FROM documents WHERE file=?) AND page>0 AND ocr IS NULL ORDER BY page LIMIT 1") { s in
            try bind(s,[file],nil)
            if try step(s) {
                let valid=sqlite3_column_int64(s,3)>Int64(Date().timeIntervalSince1970)-3600
                next=(column(s,0),Int(sqlite3_column_int(s,1)),valid ? column(s,2):nil)
            }
        }
        return next
    }
    func finish(_ file:String,_ id:String,result:[String:Any]) throws -> [String:Any] {
        if let error=result["error"] as? String {
            if ["expired","auth","format"].contains(error) {
                try run("UPDATE parts SET job=NULL,started=NULL WHERE id=?",[id])
            }
            return ["state":"ocr","error":error]
        }
        if let job=result["job"] as? String {
            try run("UPDATE parts SET job=?,started=CASE WHEN job=? THEN started ELSE strftime('%s','now') END WHERE id=?",[job,job,id])
            return ["state":"ocr","poll":true]
        }
        guard let text=result["text"] as? String else { throw VaultFailure.invalid }
        var state="ocr"
        try transaction {
            try run("UPDATE parts SET ocr=?,job=NULL,started=NULL WHERE id=?",[text,id])
            if !text.isEmpty { try run("INSERT INTO terms(rowid,tokens) VALUES(?,?)",[id,Self.tokens(text)]) }
            if try pending(file)==nil {
                state="empty"
                try statement("SELECT 1 FROM parts WHERE file=(SELECT id FROM documents WHERE file=?) AND (page=0 OR length(ocr)>0) LIMIT 1") { s in
                    try bind(s,[file],nil)
                    if try step(s) { state="ready" }
                }
                try run("UPDATE documents SET state=? WHERE file=?",[state,file])
            }
        }
        return ["state":state,"updated":true]
    }

    func search(_ words:[String],enabled:[String:String]) throws -> [[String:String]] {
        var hits=[[String:String]]()
        for word in words.prefix(32) where word.utf16.count<=256 {
            let tokens=Self.tokens(word)
            if tokens.isEmpty { continue }
            try statement("""
                SELECT d.file,min(p.id),p.position FROM terms JOIN parts p ON terms.rowid=p.id JOIN documents d ON d.id=p.file
                WHERE terms MATCH ? GROUP BY p.file
                """) { stmt in
                try bind(stmt,["\"" + tokens + "\""],nil)
                while try step(stmt) {
                    let file=column(stmt,0)
                    if let name=enabled[file] {
                        hits.append(["file":file,"part":column(stmt,1),"position":MemoFileLocation.label(column(stmt,2),name:name),"term":word])
                    }
                }
            }
        }
        return hits
    }

    func part(_ id:String,file:String) throws -> (String,String?) {
        var result:(String,String?)?
        try statement("SELECT position,ocr FROM parts WHERE id=? AND file=(SELECT id FROM documents WHERE file=?) AND (page=0 OR ocr IS NOT NULL)") { s in
            try bind(s,[id,file],nil)
            if try step(s) { result=(column(s,0),sqlite3_column_type(s,1)==SQLITE_NULL ? nil:column(s,1)) }
        }
        guard let result else { throw VaultFailure.invalid }
        return result
    }
}

extension MemoIndex {
    func updateFiles(_ enabled:[String:String],known:[String:String],in store:MemoStorage) {
        indexedFiles=enabled
        let retained=known.filter{$0.key.hasPrefix("file-")}
        if retained==retainedFiles && fileDB != nil { return }
        retainedFiles=retained
        guard fileDB != nil || FileManager.default.fileExists(atPath:store.root.appendingPathComponent(MemoFileDB.filename).path) else {return}
        do {
            if fileDB==nil { fileDB=try MemoFileDB(store) }
            try fileDB?.sync(retained)
        } catch { fileDB=nil }
    }
    func documentAction(_ op:String,_ data:[String:Any],in store:MemoStorage,cloud:MemoCloud) async throws -> Any {
        if fileDB==nil {
            let opened=try MemoFileDB(store)
            try opened.sync(retainedFiles)
            fileDB=opened
        }
        guard let db=fileDB else { throw VaultFailure.invalid }
        if op=="fileList" { return try db.states().filter { indexedFiles[$0.key] != nil } }
        if op=="fileQuery" { return ["hits":try db.search(data["terms"] as? [String] ?? [],enabled:indexedFiles)] }
        guard let raw=data["file"] as? String,let uuid=UUID(uuidString:raw),
              let name=indexedFiles[uuid.uuidString] else { return ["error":"file"] }
        let file=uuid.uuidString
        func live()->Bool { indexedFiles[file]==name && db===fileDB }
        if op=="fileSnippet" {
            let (address,cached)=try db.part(data["part"] as? String ?? "",file:file)
            let term=data["term"] as? String ?? ""
            let part=try await Task.detached(priority:.userInitiated) { () throws -> MemoFilePart? in
                if let block=MemoFileLocation.block(address,name:name) {
                    return try MemoFileParser.matchingLine(store.attachment(uuid),block:block,term:term)
                }
                let position=MemoFileLocation.label(address,name:name)
                if let cached {return MemoFilePart(position:position,text:cached)}
                return try MemoFileParser.read(store.attachment(uuid),name:name,at:position).first
            }.value
            guard live(),let part else {return ["error":"file"]}
            return ["text":MemoFileParser.preview(part.text,term:term),"position":part.position]
        }
        guard indexingFiles.insert(file).inserted else {return ["error":"busy"]}
        defer {indexingFiles.remove(file)}
        if op=="filePrepare" {
            if let state=try db.state(for:file) { return ["state":state] }
            let parts=await Task.detached(priority:.utility) {
                try? MemoFileParser.read(store.attachment(uuid),name:name)
            }.value
            guard live() else { return ["error":"file"] }
            return ["state":try db.put(file,name,parts)]
        }
        guard op=="fileOCR",let task=try db.pending(file) else {return ["error":"file"]}
        var jpeg:Data?
        if task.job==nil {
            jpeg=try await Task.detached(priority:.utility) {
                try MemoFileParser.scan(store.attachment(uuid),page:task.page)
            }.value
        }
        guard live() else {return ["error":"file"]}
        if task.job==nil && jpeg==nil { return try db.finish(file,task.id,result:["text":""]) }
        let result=await cloud.documentPage(jpeg,job:task.job,in:store)
        guard live() else {return ["error":"file"]}
        return try db.finish(file,task.id,result:result)
    }
}
