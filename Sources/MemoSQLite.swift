import Foundation
import SQLite3

// Both indexes are owned by MemoIndex. Each database has its own connection.
class MemoSQLite {
    let db:OpaquePointer
    init(storage:MemoStorage,filename:String) throws {
        // macOS exposes temporary profiles via /var -> /private/var. Resolve
        // the trusted directory only, keeping NOFOLLOW for the database file.
        guard let directory = realpath(storage.root.path,nil) else { throw VaultFailure.invalid }
        defer { free(directory) }
        let path = String(cString:directory)+"/"+filename
        var pointer:OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW
        guard sqlite3_open_v2(path,&pointer,flags,nil)==SQLITE_OK,let connection=pointer else {
            sqlite3_close(pointer)
            throw VaultFailure.invalid
        }
        self.db = connection
        try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:path)
        try exec("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA temp_store=MEMORY")
    }
    deinit { sqlite3_close(db) }

    func exec(_ sql:String) throws {
        guard sqlite3_exec(db,sql,nil,nil,nil)==SQLITE_OK else { throw VaultFailure.invalid }
    }
    func transaction(_ body:() throws -> Void) throws {
        try exec("BEGIN")
        do { try body();try exec("COMMIT") }
        catch { try? exec("ROLLBACK");throw error }
    }
    func statement(_ sql:String,_ block:(OpaquePointer) throws -> Void) throws {
        var pointer:OpaquePointer?
        guard sqlite3_prepare_v2(db,sql,-1,&pointer,nil)==SQLITE_OK,let stmt=pointer else { throw VaultFailure.invalid }
        defer { sqlite3_finalize(stmt) }
        try block(stmt)
    }
    func column(_ stmt:OpaquePointer,_ pos:Int32) -> String {
        guard let chars=sqlite3_column_text(stmt,pos) else { return "" }
        return String(cString:chars)
    }
    func bind(_ stmt:OpaquePointer,_ values:[String],_ data:Data?) throws {
        let copy = unsafeBitCast(-1,to:sqlite3_destructor_type.self)
        for (index,text) in values.enumerated() {
            guard sqlite3_bind_text(stmt,Int32(index+1),text,-1,copy)==SQLITE_OK else { throw VaultFailure.invalid }
        }
        if let data {
            let status = data.withUnsafeBytes {
                sqlite3_bind_blob(stmt,Int32(values.count+1),$0.baseAddress,Int32($0.count),copy)
            }
            guard status==SQLITE_OK else { throw VaultFailure.invalid }
        }
    }
    func step(_ stmt:OpaquePointer) throws -> Bool {
        switch sqlite3_step(stmt) {
        case SQLITE_ROW: return true
        case SQLITE_DONE: return false
        default: throw VaultFailure.invalid
        }
    }
    func run(_ sql:String,_ values:[String],_ data:Data?=nil) throws {
        try statement(sql) { stmt in
            try bind(stmt,values,data)
            _ = try step(stmt)
        }
    }
}
