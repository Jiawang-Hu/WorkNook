import Foundation

// Positive numbers are one-based addresses. The extension identifies the unit.
// Negative addresses are either unlabelled spreadsheet cells or blocks of lines.
enum MemoFileLocation {
    static let groupSize=32
    static let stride=1<<26 // UTF-16 indices fit here within the 40 MiB attachment limit.
    static let sheetSize=1<<34
    static func isText(_ name:String)->Bool {
        switch (name as NSString).pathExtension.lowercased() {
        case "txt","md","markdown","csv","tsv","log","json","xml","yaml","yml","ini","sql": return true
        default:return false
        }
    }
    // SQLite INTEGER affinity preserves unusual legacy labels as TEXT.
    static func pack(_ position:String)->String {
        let fields=position.split(separator:" ")
        if fields.count==3,fields[0]=="第",let n=Int(fields[1]),n>0 { return String(n) }
        guard fields.count>=4,fields[0]=="工作表",let sheet=Int(fields[1]),(1...524287).contains(sheet) else {return position}
        let base=(sheet-1)*sheetSize
        if fields.count==5,fields[3]=="单元格",let cell=Int(fields[4]),(1...sheetSize).contains(cell) {
            return String(-(base+cell))
        }
        let letters=fields[3].prefix(while:{$0>="A" && $0<="Z"})
        guard fields.count==4,!letters.isEmpty,letters.count<=3,
              let row=Int(fields[3].dropFirst(letters.count)),(1...1048576).contains(row) else {return position}
        let col=letters.utf8.reduce(0){$0*26+Int($1)-64}
        guard col<=16384 else {return position}
        return String(base+(row-1)*16384+col)
    }
    static func label(_ stored:String,name:String)->String {
        guard let n=Int(stored),n != 0,n != Int.min else {return stored}
        let unit:String
        switch (name as NSString).pathExtension.lowercased() {
        case "xlsx":
            let index=abs(n)-1,cell=index%sheetSize
            let base="工作表 \(index/sheetSize+1) · "
            if n<0 {return base+"单元格 \(cell+1)"}
            var col=cell%16384+1,letters=""
            while col>0 {
                col-=1
                letters=String(UnicodeScalar(65+col%26)!)+letters
                col/=26
            }
            return base+letters+String(cell/16384+1)
        case "docx":unit="段"
        case "pdf":unit="页"
        case "pptx":unit="张幻灯片"
        default:
            if n<0 {return ""} // The exact line is resolved with the visible excerpt.
            unit="行"
        }
        return "第 \(n) \(unit)"
    }
    static func block(_ stored:String,name:String)->(line:Int,offset:Int)? {
        guard let code=Int(stored),code<0,code > -stride*stride,isText(name) else {return nil}
        return (-code/stride,-code%stride)
    }
}
