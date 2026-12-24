import Foundation
import SQLite3
import CryptoKit

// One vec0 table per embedding space. Only IDs are kept in the ready set.
final class MemoPhotoDB:MemoSQLite {
    static let filename = "photo-vectors-v1.sqlite"
    static let dimension = 1024
    private(set) var ready = [String:Set<String>]()

    static func source(_ item:[String:Any]) -> String? {
        guard let result = item["recognition"] as? [String:Any],
              let visual = result["glm"] as? [String:Any] else { return nil }
        var fields = [visual["description"] as? String ?? ""]
        for key in ["tags","names","related"] { fields += visual[key] as? [String] ?? [] }
        let text = fields.joined(separator:" ").trimmingCharacters(in:.whitespacesAndNewlines)
        return text.isEmpty ? nil : String(text.prefix(360))
    }

    init(storage:MemoStorage,photos:[String:String]) throws {
        try super.init(storage:storage,filename:Self.filename)
        guard sqlite3_vec_init(db,nil,nil)==SQLITE_OK else { throw VaultFailure.invalid }
        try transaction {
            for model in Self.models {
                let table = try tableName(model)
                try exec("""
                    CREATE VIRTUAL TABLE IF NOT EXISTS \(table) USING vec0(
                        file TEXT PRIMARY KEY, embedding FLOAT[1024] distance_metric=cosine,
                        +fingerprint TEXT, chunk_size=64);
                    """)
                var stale = [String]()
                try statement("SELECT file,fingerprint FROM \(table)") { stmt in
                    while try step(stmt) {
                        let file = column(stmt,0)
                        if let text=photos[file],column(stmt,1)==fingerprint(text) {
                            ready[model,default:[]].insert(file)
                        } else { stale.append(file) }
                    }
                }
                for file in stale { try run("DELETE FROM \(table) WHERE file=?",[file]) }
            }
            var legacy = false
            try statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name='photos'") {
                legacy = try step($0)
            }
            if legacy {
                // Convert valid legacy vectors in place without cloud inference.
                try statement("SELECT file,model,sealed FROM photos") { stmt in
                    while try step(stmt) {
                        let file = column(stmt,0),model = column(stmt,1)
                        guard let text=photos[file],Self.models.contains(model),
                              ready[model]?.contains(file) != true,
                              sqlite3_column_bytes(stmt,2)==Self.dimension*4+28,
                              let blob=sqlite3_column_blob(stmt,2),
                              let vector=try? storage.unseal(Data(bytes:blob,count:Int(sqlite3_column_bytes(stmt,2))),
                                as:"photo-embedding-v1/"+file+"/"+model+"/"+text) else { continue }
                        try insert(file,text,vector,model)
                    }
                }
                try exec("DROP TABLE photos")
            }
            try exec("PRAGMA user_version=2")
        }
    }

    static let models = ["BAAI/bge-m3","BAAI/bge-large-zh-v1.5"]

    private func tableName(_ model:String) throws -> String {
        guard let i=Self.models.firstIndex(of:model) else { throw VaultFailure.invalid }
        return ["photo_m3","photo_zh"][i]
    }
    private func fingerprint(_ text:String) -> String {
        Data(SHA256.hash(data:Data(text.utf8))).base64EncodedString()
    }
    private func insert(_ file:String,_ text:String,_ vector:Data,_ model:String) throws {
        guard vector.count==Self.dimension*4 else { throw VaultFailure.invalid }
        let table = try tableName(model)
        try run("INSERT INTO \(table)(file,fingerprint,embedding) VALUES(?,?,?)",[file,fingerprint(text)],vector)
        ready[model,default:[]].insert(file)
    }
    func put(_ rows:[(String,String,Data)],model:String) throws {
        try transaction {
            for (file,text,vector) in rows where ready[model]?.contains(file) != true {
                try insert(file,text,vector,model)
            }
        }
    }
    func retire(_ ids:[String]) throws {
        guard !ids.isEmpty else { return }
        try transaction {
            for model in Self.models {
                let table = try tableName(model)
                for id in ids where ready[model]?.contains(id) == true {
                    try run("DELETE FROM \(table) WHERE file=?",[id])
                    ready[model]?.remove(id)
                }
            }
        }
    }
    func search(_ vector:Data,model:String,scope:[String]?=nil) throws -> [[String:Any]] {
        let table = try tableName(model)
        var values = [String]()
        if let scope {
            let allowed = scope.filter { ready[model]?.contains($0) == true }
            guard !allowed.isEmpty else { return [] }
            values.append(String(decoding:try JSONEncoder().encode(allowed),as:UTF8.self))
        }
        let filter = values.isEmpty ? "" : " AND file IN (SELECT value FROM json_each(?1))"
        var matches = [[String:Any]]()
        try statement("SELECT file,1-distance FROM \(table) WHERE embedding MATCH ?\(values.count+1) AND k=24"+filter+" ORDER BY distance") { stmt in
            try bind(stmt,values,vector)
            while try step(stmt) {
                let score = sqlite3_column_double(stmt,1)
                if score.isFinite { matches.append(["file":column(stmt,0),"score":score]) }
            }
        }
        return matches
    }
}
