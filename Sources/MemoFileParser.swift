import Foundation
import PDFKit
import zlib

// Position is a stable, user-facing address in the immutable attachment.
// The source text of local parts lives only for the duration of a read.
struct MemoFilePart:Sendable {
    let position:String
    let text:String
    var scan:Int = 0
    var lineStart:Int?
}

enum MemoFileParser {
    // A single line of JSON or a long PDF page may be many megabytes.
    // Return just the neighborhood of the match over the WebKit bridge.
    static func preview(_ text:String,term:String) -> String {
        if text.utf8.count<=4096 { return text }
        let needle=String(term.prefix(256))
        guard let hit=text.range(of:needle,options:[.caseInsensitive,.widthInsensitive])
                ?? originalRange(in:text,term:needle) else { return String(text.prefix(512)) }
        let start=text.index(hit.lowerBound,offsetBy:-48,limitedBy:text.startIndex) ?? text.startIndex
        let end=text.index(hit.upperBound,offsetBy:160,limitedBy:text.endIndex) ?? text.endIndex
        return (start==text.startIndex ? "" : "…")+String(text[start..<end])+(end==text.endIndex ? "" : "…")
    }

    // Match the index's compatibility folding and spacing without replacing
    // original characters in the snippet (one ⑩ accounts for two digits).
    private static func originalRange(in text:String,term:String) -> Range<String.Index>? {
        func compact(_ value:String) -> String {
            let folded=value.precomposedStringWithCompatibilityMapping.lowercased()
            return String(folded.unicodeScalars.filter {
                !$0.properties.isWhitespace && $0.value != 8203 && $0.value != 65279
            })
        }
        let hit=(compact(text) as NSString).range(of:compact(term),options:.literal)
        guard hit.location != NSNotFound,hit.length>0 else {return nil}
        var offset=0,from=text.startIndex,first:String.Index?
        while from<text.endIndex {
            let to=text.index(from,offsetBy:4096,limitedBy:text.endIndex) ?? text.endIndex
            let next=offset+compact(String(text[from..<to])).utf16.count
            if next>hit.location {
                var index=from
                while index<to {
                    let end=text.index(after:index)
                    offset+=compact(String(text[index..<end])).utf16.count
                    if first==nil && offset>hit.location {first=index}
                    if let first,offset>=NSMaxRange(hit) {return first..<end}
                    index=end
                }
            }
            offset=next
            from=to
        }
        return nil
    }

    static func read(_ data:Data,name:String,at target:String? = nil) throws -> [MemoFilePart] {
        let ext=(name as NSString).pathExtension.lowercased()
        var parts=[MemoFilePart](),total=0
        func add(_ label:String,_ value:String,_ scan:Int=0) throws {
            guard target == nil || target == label else { return }
            let raw=value.trimmingCharacters(in:.whitespacesAndNewlines)
            guard !raw.isEmpty || scan>0 else { return }
            total+=raw.utf8.count
            guard total<=24*1024*1024,parts.count<200000 else { throw MemoFailure("文件文字过多") }
            parts.append(MemoFilePart(position:label,text:raw,scan:scan))
        }
        switch ext {
        case "pdf":
            guard let pdf=PDFDocument(data:data),!pdf.isLocked,pdf.allowsCopying,pdf.pageCount>0 else { throw VaultFailure.invalid }
            for i in 1...pdf.pageCount {
                let label="第 \(i) 页"
                if let target,target != label { continue }
                try autoreleasepool {
                    guard let page=pdf.page(at:i-1) else { throw VaultFailure.invalid }
                    let text=page.string ?? ""
                    let scan=text.rangeOfCharacter(from:.alphanumerics)==nil
                    try add(label,scan ? "" : text,scan ? i : 0)
                }
            }
        case "docx","xlsx","pptx":
            let zip=try OfficeArchive(data)
            if ext=="docx" {
                try OfficeXML.read(zip.part("word/document.xml"),block:"p") { n,_,value in
                    try add("第 \(n) 段",value)
                }
            } else if ext=="pptx" {
                let slides=zip.entries(prefix:"ppt/slides/slide")
                guard !slides.isEmpty else { throw VaultFailure.invalid }
                for (n,file) in slides {
                    let label="第 \(n) 张幻灯片"
                    if let target,target != label { continue }
                    var text=""
                    try OfficeXML.read(zip.part(file),block:"p") { _,_,value in text+=value+"\n" }
                    try add(label,text)
                }
            } else {
                var strings=[String]()
                if zip.has("xl/sharedStrings.xml") {
                    try OfficeXML.read(zip.part("xl/sharedStrings.xml"),block:"si") { _,_,value in strings.append(value) }
                }
                let sheets=zip.entries(prefix:"xl/worksheets/sheet")
                guard !sheets.isEmpty else { throw VaultFailure.invalid }
                for (n,file) in sheets {
                    let base="工作表 \(n) · "
                    if let target,!target.hasPrefix(base) { continue }
                    try OfficeXML.read(zip.part(file),block:"c") { i,attributes,raw in
                        var value=raw
                        if attributes["t"]=="s" {
                            guard let slot=Int(raw),strings.indices.contains(slot) else { return }
                            value=strings[slot]
                        }
                        try add(base+(attributes["r"] ?? "单元格 \(i)"),value)
                    }
                }
            }
        case "txt","md","markdown","csv","tsv","log","json","xml","yaml","yml","ini","sql":
            let lines=try decodedLines(data)
            try visit(lines) { number,start,line in
                let label="第 \(number) 行"
                if let target,target != label {return true}
                let before=parts.count
                try add(label,line)
                if parts.count>before {parts[before].lineStart=start}
                return target==nil
            }
        default: throw VaultFailure.invalid
        }
        return parts
    }

    private static func decodedLines(_ data:Data) throws -> NSString {
        let utf16=data.starts(with:[0xff,0xfe]) || data.starts(with:[0xfe,0xff])
        let gb=String.Encoding(rawValue:CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.GB_18030_2000.rawValue)))
        guard let text=String(data:data,encoding:utf16 ? .utf16 : .utf8) ?? String(data:data,encoding:gb),
              !text.utf8.contains(0) else { throw VaultFailure.invalid }
        return text as NSString
    }
    private static func visit(_ lines:NSString,from offset:Int=0,first:Int=1,through last:Int=Int.max,
                              _ consume:(Int,Int,String)throws->Bool) rethrows {
        var start=offset,end=0,contentsEnd=0,number=first
        while start<lines.length && number<=last {
            lines.getLineStart(nil,end:&end,contentsEnd:&contentsEnd,for:NSRange(location:start,length:0))
            if contentsEnd>start {
                let line=lines.substring(with:NSRange(location:start,length:contentsEnd-start))
                if try !consume(number,start,line) {break}
            }
            number+=1
            start=end
        }
    }
    static func matchingLine(_ data:Data,block:(line:Int,offset:Int),term:String) throws -> MemoFilePart? {
        let needle=" "+MemoFileDB.tokens(term)
        guard needle.count>1,block.line>0 else {return nil}
        let size=MemoFileLocation.groupSize,last=((block.line-1)/size+1)*size
        var hit:MemoFilePart?
        visit(try decodedLines(data),from:block.offset,first:block.line,through:last) { number,_,text in
            let raw=text.trimmingCharacters(in:.whitespacesAndNewlines)
            if (" "+MemoFileDB.tokens(raw)).range(of:needle,options:.literal)==nil {return true}
            hit=MemoFilePart(position:"第 \(number) 行",text:raw)
            return false
        }
        return hit
    }

    static func scan(_ data:Data,page number:Int) throws -> Data? {
        guard number>0,let pdf=PDFDocument(data:data),!pdf.isLocked,pdf.allowsCopying,
              number<=pdf.pageCount,let page=pdf.page(at:number-1),
              (page.string ?? "").rangeOfCharacter(from:.alphanumerics)==nil else { throw VaultFailure.invalid }
        let bounds=page.bounds(for:.cropBox),maxSide=max(bounds.width,bounds.height)
        guard maxSide.isFinite,maxSide>0,min(bounds.width,bounds.height)>0 else { throw VaultFailure.invalid }
        let scale=min(3,2400/maxSide)
        let size=CGSize(width:bounds.width*scale,height:bounds.height*scale)
        let image=page.thumbnail(of:size,for:.cropBox)
        guard let cg=image.cgImage(forProposedRect:nil,context:nil,hints:nil) else { throw VaultFailure.invalid }
        // Empty separator pages should not consume an OCR request.
        let rect=CGRect(x:0,y:0,width:cg.width,height:cg.height)
        if let bitmap=CGContext(data:nil,width:cg.width,height:cg.height,bitsPerComponent:8,
                                bytesPerRow:cg.width,space:CGColorSpaceCreateDeviceGray(),bitmapInfo:CGImageAlphaInfo.none.rawValue),
           let pixels=bitmap.data {
            bitmap.setFillColor(gray:1,alpha:1)
            bitmap.fill(rect)
            bitmap.draw(cg,in:rect)
            let gray=UnsafeBufferPointer(start:pixels.assumingMemoryBound(to:UInt8.self),count:cg.width*cg.height)
            if gray.allSatisfy({ $0==255 }) { return nil }
        }
        return try MemoStorage.encoded(cg,type:.jpeg)
    }
}

// Read only named OOXML entries, never extract archive paths to disk.
private final class OfficeArchive {
    private let bytes:Data
    private var entriesByName=[String:Int]()
    private var remaining=64*1024*1024
    init(_ data:Data) throws {
        bytes=data
        guard data.count>=22 else { throw VaultFailure.invalid }
        for i in stride(from:data.count-22,through:max(data.count-65557,0),by:-1) where data[i]==0x50 {
            guard int(i,4)==0x06054b50,i+22+int(i+20,2)==data.count else { continue }
            var offset=int(i+16,4)
            let count=int(i+10,2)
            guard count<20000 else { throw VaultFailure.invalid }
            for _ in 0..<count {
                guard offset+46<=i,int(offset,4)==0x02014b50 else { throw VaultFailure.invalid }
                let start=offset+46,end=start+int(offset+28,2)
                guard end<=i else { throw VaultFailure.invalid }
                let name=String(decoding:data[start..<end],as:UTF8.self)
                entriesByName[name]=offset
                offset=end+int(offset+30,2)+int(offset+32,2)
            }
            return
        }
        throw VaultFailure.invalid
    }
    private func int(_ offset:Int,_ length:Int)->Int {
        var n=0
        for i in 0..<length { n |= Int(bytes[offset+i]) << (i*8) }
        return n
    }
    func has(_ name:String)->Bool { entriesByName[name] != nil }
    func entries(prefix:String)->[(Int,String)] {
        entriesByName.keys.compactMap { name -> (Int,String)? in
            guard name.hasPrefix(prefix),name.hasSuffix(".xml"),let n=Int(name.dropFirst(prefix.count).dropLast(4)),n>0 else {return nil}
            return (n,name)
        }.sorted { $0.0<$1.0 }
    }
    func part(_ name:String) throws -> Data {
        guard let i=entriesByName[name],int(i+8,2)&1==0 else { throw VaultFailure.invalid }
        let size=int(i+24,4),packed=int(i+20,4),offset=int(i+42,4),method=int(i+10,2)
        guard size>0,size<=remaining,packed>0,offset+30<=bytes.count,int(offset,4)==0x04034b50 else { throw VaultFailure.invalid }
        remaining-=size
        let start=offset+30+int(offset+26,2)+int(offset+28,2)
        guard start+packed<=bytes.count else { throw VaultFailure.invalid }
        if method==0,size==packed { return bytes.subdata(in:start..<start+packed) }
        guard method==8 else { throw VaultFailure.invalid }
        var result=Data(count:size),stream=z_stream()
        guard inflateInit2_(&stream,-15,ZLIB_VERSION,Int32(MemoryLayout<z_stream>.size))==Z_OK else { throw VaultFailure.invalid }
        defer { inflateEnd(&stream) }
        let status=bytes.withUnsafeBytes { input in
            result.withUnsafeMutableBytes { output -> Int32 in
                stream.next_in=UnsafeMutablePointer(mutating:input.bindMemory(to:UInt8.self).baseAddress!+start)
                stream.avail_in=UInt32(packed)
                stream.next_out=output.bindMemory(to:UInt8.self).baseAddress
                stream.avail_out=UInt32(size)
                return inflate(&stream,Z_FINISH)
            }
        }
        guard status==Z_STREAM_END,stream.total_out==size else { throw VaultFailure.invalid }
        return result
    }
}

private final class OfficeXML:NSObject,XMLParserDelegate {
    private var block="",text="",capture=false,active=false,count=0
    private var attrs=[String:String]()
    private var sink:((Int,[String:String],String)throws->Void)?
    static func read(_ data:Data,block:String,emit:(Int,[String:String],String)throws->Void) throws {
        guard !data.contains(0),data.range(of:Data("<!DOCTYPE".utf8))==nil else { throw VaultFailure.invalid }
        try withoutActuallyEscaping(emit) { emit in
            let delegate=OfficeXML(),parser=XMLParser(data:data)
            delegate.block=block
            delegate.sink=emit
            defer {delegate.sink=nil}
            parser.shouldResolveExternalEntities=false
            parser.delegate=delegate
            guard parser.parse() else { throw VaultFailure.invalid }
        }
    }
    func parser(_ parser:XMLParser,didStartElement element:String,namespaceURI:String?,qualifiedName:String?,attributes:[String:String]) {
        let name=element.split(separator:":").last
        if name==Substring(block) { active=true;count+=1;attrs=attributes;text="" }
        if active {
            if name=="t" || name=="v" { capture=true }
            if name=="br" || name=="tab" { text+="\t" }
        }
    }
    func parser(_ parser:XMLParser,foundCharacters string:String) { if capture {text+=string} }
    func parser(_ parser:XMLParser,didEndElement element:String,namespaceURI:String?,qualifiedName:String?) {
        let name=element.split(separator:":").last
        if name=="t" || name=="v" { capture=false }
        if name==Substring(block) {
            active=false
            do { try sink?(count,attrs,text) } catch { parser.abortParsing() }
        }
    }
}
