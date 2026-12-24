import AppKit
import CoreText

// One A4 layout pass for both formats. Use measured line breaks and image
// dimensions so the next record's starting page is independent of file type.
final class MemoDocument {
    typealias Record = MemoExportRequest.Record
    static let page = CGSize(width:595.28,height:841.89)
    static let left:CGFloat = 59.53
    static let top:CGFloat = 66.61
    static let bottom:CGFloat = 62.36
    static let width = page.width - 2*left
    static let height = page.height - top - bottom
    static let gap:CGFloat = 44
    static func needsPage(remaining:CGFloat) -> Bool { remaining < height*2/5 }

    private let storage:MemoStorage
    private var pdf:CGContext?
    private var word:MemoWord?
    private var pageNumber = 0
    private var used:CGFloat = 0
    private var after:CGFloat = 0
    private let ink = "172A45", secondary = "586C87", accent = "345DC7"
    private var baseline:CGFloat { Self.page.height - Self.top - used }
    private var remaining:CGFloat { Self.height - used }
    init(storage:MemoStorage) { self.storage = storage }

    private func color(_ value:String) -> NSColor {
        let n = UInt32(value,radix:16) ?? 0x172A45
        return NSColor(srgbRed:CGFloat((n>>16)&255)/255,green:CGFloat((n>>8)&255)/255,
                       blue:CGFloat(n&255)/255,alpha:1)
    }

    private func styled(_ text:String,_ size:CGFloat,_ tint:String,bold:Bool = false,
                        flags:Set<String> = [],highlight:String? = nil) -> NSAttributedString {
        let weight = bold || !flags.isDisjoint(with:["b","strong"])
        let mono = !flags.isDisjoint(with:["pre","code"])
        let face = mono ? "Courier New" : "PingFang SC"
        var font = NSFont(name:face,size:size) ?? NSFont.systemFont(ofSize:size)
        var traits = NSFontDescriptor.SymbolicTraits()
        if weight { traits.insert(.bold) }
        if !flags.isDisjoint(with:["i","em"]) { traits.insert(.italic) }
        if let variant = NSFont(descriptor:font.fontDescriptor.withSymbolicTraits(traits),size:size) { font = variant }
        let background = highlight.flatMap { $0.utf8.count == 6 && UInt32($0,radix:16) != nil ? $0.uppercased() : nil }
        let style = MemoStyle(size:size,tint:tint,bold:weight,italic:traits.contains(.italic),
                              underline:flags.contains("u"),strike:!flags.isDisjoint(with:["s","strike","del"]),
                              mono:mono,highlight:background ?? (flags.contains("mark") ? "FFEA98" : nil))
        var attrs:[NSAttributedString.Key:Any] = [.font:font,.foregroundColor:color(tint),.memoStyle:style]
        if style.underline { attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        let clean = text.components(separatedBy:CharacterSet.controlCharacters).joined(separator:" ")
        return NSAttributedString(string:clean,attributes:attrs)
    }

    private func draw(_ text:NSAttributedString,x:CGFloat,y:CGFloat,center:Bool = false) {
        guard let pdf else { return }
        let line = CTLineCreateWithAttributedString(text)
        let start = center ? x - CGFloat(CTLineGetTypographicBounds(line,nil,nil,nil))/2 : x
        text.enumerateAttribute(.memoStyle,in:NSRange(location:0,length:text.length)) { value,range,_ in
            guard let style = value as? MemoStyle,style.highlight != nil || style.strike else { return }
            let a = CTLineGetOffsetForStringIndex(line,range.location,nil)
            let b = CTLineGetOffsetForStringIndex(line,NSMaxRange(range),nil)
            if let highlight = style.highlight {
                pdf.setFillColor(color(highlight).cgColor)
                pdf.fill(CGRect(x:start+a,y:y-style.size*0.2,width:b-a,height:style.size*1.18))
            }
            if style.strike {
                pdf.setFillColor(color(style.tint).cgColor)
                pdf.fill(CGRect(x:start+a,y:y+style.size*0.34,width:b-a,height:0.8))
            }
        }
        pdf.textPosition = CGPoint(x:start,y:y)
        CTLineDraw(line,pdf)
    }

    private func newPage(){
        if pageNumber>0 { pdf?.endPDFPage();word?.nextPage() }
        pageNumber += 1
        used = 0
        after = 0
        guard let pdf else { return }
        pdf.beginPDFPage(nil)
        pdf.textMatrix = .identity
        let y = Self.page.height-42
        draw(styled("WorkNook",10,accent,bold:true),x:Self.left,y:y)
        draw(styled("/     备忘录",9.5,secondary),x:Self.left+67,y:y)
        pdf.setFillColor(color("DCE4F3").cgColor)
        pdf.fill(CGRect(x:Self.left,y:y-9,width:Self.width,height:0.6))
        draw(styled("第  \(pageNumber)  页",9,secondary),x:Self.page.width-Self.left-44,y:34)
    }

    private func begin(_ height:CGFloat) {
        if remaining < after+height && used>0 { newPage() }
        else if after>0 {
            word?.space(after)
            used += after
        }
        after = 0
    }

    private func lines(_ text:NSAttributedString,width:CGFloat) -> [NSAttributedString] {
        var index = 0
        let typesetter = CTTypesetterCreateWithAttributedString(text)
        var result:[NSAttributedString] = []
        while index < text.length {
            var count = CTTypesetterSuggestLineBreak(typesetter,index,Double(width))
            if count == 0 { count = (text.string as NSString).rangeOfComposedCharacterSequence(at:index).length }
            result.append(text.attributedSubstring(from:NSRange(location:index,length:count)))
            index += count
        }
        return result
    }

    private func paragraph(_ text:NSAttributedString,line:CGFloat,space:CGFloat,
                           indent:CGFloat = 0,marker:String? = nil,center:Bool = false,keep:Bool = false) {
        let list = lines(text,width:Self.width-indent-5)
        guard !list.isEmpty else { return }
        begin(line+(keep ? 20 : 0))
        var segment:[NSAttributedString] = []
        var firstMarker = marker
        for item in list {
            if remaining < line {
                word?.paragraph(segment,line:line,indent:indent,marker:firstMarker,center:center)
                newPage()
                segment.removeAll()
                firstMarker = nil
            }
            if let firstMarker,segment.isEmpty,let pdf {
                pdf.setFillColor(color(firstMarker).cgColor)
                let bar = CGRect(x:Self.left,y:baseline-(line+15)/2,width:4.5,height:15)
                pdf.addPath(CGPath(roundedRect:bar,cornerWidth:2.25,cornerHeight:2.25,transform:nil))
                pdf.fillPath()
            }
            draw(item,x:center ? Self.page.width/2 : Self.left+indent,y:baseline-line*0.74,center:center)
            segment.append(item)
            used += line
        }
        word?.paragraph(segment,line:line,indent:indent,marker:firstMarker,center:center)
        after = space
    }

    private func tableRow(_ cells:[String]) {
        guard !cells.isEmpty else { return }
        let width = Self.width/CGFloat(cells.count)
        let columns = cells.map { lines(styled($0,10.5,ink),width:max(1,width-15)) }
        let count = max(1,columns.map(\.count).max() ?? 1)
        var offset = 0
        while offset<count {
            begin(26)
            let length = min(count-offset,max(1,Int((remaining-10)/16)))
            let height = CGFloat(length)*16+10
            let block = columns.map { Array($0.dropFirst(offset).prefix(length)) }
            for (i,cell) in block.enumerated() {
                let x = Self.left + CGFloat(i)*width
                pdf?.setStrokeColor(color("DCE4F3").cgColor)
                pdf?.stroke(CGRect(x:x,y:baseline-height,width:width,height:height),width:0.6)
                for (j,line) in cell.enumerated() { draw(line,x:x+6,y:baseline-17-CGFloat(j)*16) }
            }
            word?.row(block,height:height)
            used += height
            offset += length
        }
    }

    private func record(_ row:Record,merged:Bool) throws {
        let hex = String(row.color.dropFirst())
        let marker = hex.count==6 && hex.allSatisfy(\.isHexDigit) ? hex : "647392"
        if !row.title.isEmpty {
            paragraph(styled(row.title,merged ? 17 : 20,ink,bold:true),line:merged ? 25 : 29,
                      space:4,indent:12,marker:marker,keep:true)
        }
        let meta = NSMutableAttributedString(attributedString:styled(row.date+"  "+row.time+"       "+row.category,10,secondary))
        for tag in row.tags { meta.append(styled("     #"+tag,10,accent)) }
        paragraph(meta,line:row.title.isEmpty ? 21 : 17,space:10,indent:row.title.isEmpty ? 12 : 0,
                  marker:row.title.isEmpty ? marker : nil,keep:!row.body.isEmpty)
        var wasTable = false
        for item in row.body {
            if let cells = item.cells {
                guard cells.count<=32 else { throw MemoFailure("表格列数过多，请拆分后导出。") }
                tableRow(cells)
                wasTable = true
                continue
            }
            if wasTable { after = 7;wasTable = false }
            if let runs = item.runs {
                let string = NSMutableAttributedString()
                var line:CGFloat = 19,indent:CGFloat = 0
                for run in runs {
                    let flags = Set(run.flags)
                    let size:CGFloat = flags.contains("h2") ? 16 : flags.contains("h3") ? 14 : flags.contains("h4") ? 12.5 : 11.5
                    let quote = flags.contains("blockquote")
                    if quote { indent = 17 }
                    line = max(line,ceil(size+7.5))
                    string.append(styled(run.text,size,quote ? secondary : ink,bold:size>11.5,flags:flags,highlight:run.highlight))
                }
                paragraph(string,line:line,space:6,indent:indent,keep:line>19)
            } else if let id = item.image {
                try autoreleasepool {
                    guard let image = MemoStorage.thumbnail(try storage.image(id),limit:2200) else { throw MemoFailure("图片读取失败，无法完成导出。") }
                    let caption = item.caption ?? ""
                    let w = CGFloat(image.width), h = CGFloat(image.height)
                    let scale = min((Self.width-6)/w,296/h)
                    let size = CGSize(width:w*scale,height:h*scale)
                    begin(size.height+4+(caption.isEmpty ? 0 : 19))
                    pdf?.draw(image,in:CGRect(x:(Self.page.width-size.width)/2,y:baseline-size.height,width:size.width,height:size.height))
                    try word?.picture(image,size:size,description:caption.isEmpty ? item.name ?? "" : caption)
                    used += size.height+4
                    after = caption.isEmpty ? 7 : 4
                    if !caption.isEmpty { paragraph(styled(caption,9.5,secondary),line:15,space:10,center:true) }
                }
            }
        }
    }

    func render(_ rows:[Record],format:MemoExportRequest.Format,to url:URL) throws {
        if format == .pdf {
            var box = CGRect(origin:.zero,size:Self.page)
            pdf = CGContext(url as CFURL,mediaBox:&box,[kCGPDFContextCreator:"WorkNook"] as CFDictionary)
            guard pdf != nil else { throw MemoFailure("无法创建 PDF。") }
        } else { word = try MemoWord(parent:url.deletingLastPathComponent()) }
        newPage()
        defer { pdf?.endPDFPage();pdf?.closePDF() }
        for (i,row) in rows.enumerated() {
            // Test the remaining body area before applying the inter-record gap.
            if i>0 {
                if Self.needsPage(remaining:remaining) { newPage() }
                else { after = Self.gap }
            }
            try record(row,merged:rows.count>1)
        }
        try word?.finish(to:url)
    }
}
