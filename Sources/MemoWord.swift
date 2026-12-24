import AppKit

extension NSAttributedString.Key {
    static let memoStyle = Self("WorkNook.MemoStyle")
}
struct MemoStyle {
    let size:CGFloat
    let tint:String
    let bold,italic,underline,strike,mono:Bool
    let highlight:String?
}

// A small, editable WordprocessingML document. All package parts use fixed names;
// only text and image descriptions contain user strings, escaped as XML.
final class MemoWord {
    private struct Paragraph {
        let content,properties,layout:String
        let line,before:CGFloat
        let lineRule:String
    }

    private let root:URL
    private let docNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    private let relNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    private let pkgNS = "http://schemas.openxmlformats.org/package/2006/relationships"
    private var body = ""
    private var relations = ""
    private var pageBreak = false
    private var pictures = 0
    private let markerTemplate:String
    private var markerID = 1000000
    private var inTable = false
    private var pendingParagraph:Paragraph?
    private var gap:CGFloat = 0
    init(parent:URL) throws {
        guard let file=Bundle.main.url(forResource:"memo-marker",withExtension:"xml") else {
            throw MemoFailure("无法读取 Word 标题样式。")
        }
        markerTemplate=try String(contentsOf:file,encoding:.utf8)
        root = parent.appendingPathComponent(UUID().uuidString,isDirectory:true)
        for dir in ["_rels","word/_rels","word/media"] {
            try FileManager.default.createDirectory(at:root.appendingPathComponent(dir),withIntermediateDirectories:true)
        }
    }

    private func xml(_ value:String) -> String {
        let scalars = value.unicodeScalars.filter { $0.value >= 32 && $0.value != 65534 && $0.value != 65535 }
        return String(scalars).replacingOccurrences(of:"&",with:"&amp;").replacingOccurrences(of:"<",with:"&lt;")
            .replacingOccurrences(of:">",with:"&gt;").replacingOccurrences(of:"\"",with:"&quot;")
    }
    private func twips(_ points:CGFloat) -> Int { Int((points*20).rounded()) }
    private func runsXML(_ lines:[NSAttributedString]) -> String {
        var result = ""
        // Keep CoreText's page slices, and let Word wrap the text within each page.
        for line in lines {
            line.enumerateAttribute(.memoStyle,in:NSRange(location:0,length:line.length)) { value,range,_ in
                guard let style = value as? MemoStyle else { return }
                let face = style.mono ? "Courier New" : "Arial"
                let text = xml((line.string as NSString).substring(with:range))
                let flags = (style.bold ? "<w:b/>" : "")+(style.italic ? "<w:i/>" : "")+(style.strike ? "<w:strike/>" : "")
                let mark = style.highlight.map { #"<w:shd w:val="clear" w:color="auto" w:fill="\#($0)"/>"# } ?? ""
                let underline = style.underline ? #"<w:u w:val="single"/>"# : ""
                result += """
                <w:r><w:rPr><w:rFonts w:ascii="\(face)" w:hAnsi="\(face)" w:eastAsia="Heiti SC"/>\(flags)<w:color w:val="\(style.tint)"/><w:sz w:val="\(Int(style.size*2))"/>\(mark)\(underline)</w:rPr><w:t xml:space="preserve">\(text)</w:t></w:r>
                """
            }
        }
        return result
    }
    private func closeTable(){
        if inTable { body += "</w:tbl>"; inTable = false }
    }
    func nextPage(){
        gap = 0
        flushParagraph()
        closeTable()
        pageBreak = true
    }
    private func spacing(_ line:CGFloat,before:CGFloat = 0,after:CGFloat = 0,rule:String = "exact") -> String {
        "<w:spacing w:before=\"\(twips(before))\" w:after=\"\(twips(after))\" w:line=\"\(twips(line))\" w:lineRule=\"\(rule)\"/>"
    }
    func space(_ points:CGFloat) { gap = points }
    private func flushParagraph() {
        guard let paragraph = pendingParagraph else { return }
        body += "<w:p><w:pPr>"+paragraph.properties
            + spacing(paragraph.line,before:paragraph.before,after:gap,rule:paragraph.lineRule)
            + paragraph.layout+"</w:pPr>"+paragraph.content+"</w:p>"
        pendingParagraph = nil
        gap = 0
    }
    private func addParagraph(_ content:String,line:CGFloat,rule:String = "exact",tabs:String = "",layout:String = "") {
        // Apply spacing after the preceding paragraph, or before this one when following a table.
        flushParagraph()
        closeTable()
        let pagination = pageBreak ? "<w:pageBreakBefore/>" : ""
        pendingParagraph = Paragraph(content:content,properties:pagination+tabs,layout:layout,line:line,before:gap,lineRule:rule)
        gap = 0
        pageBreak = false
    }
    func paragraph(_ lines:[NSAttributedString],line:CGFloat,indent:CGFloat,marker:String?,center:Bool) {
        guard !lines.isEmpty else { return }
        var prefix = "", layout = ""
        if let marker {
            // Fixed 4.5 × 15 pt rounded shape, independent of spacing and wrapping.
            prefix = markerTemplate.replacingOccurrences(of:"MARKER_ID",with:String(markerID))
                .replacingOccurrences(of:"MARKER_COLOR",with:marker)
            markerID += 1
            layout = #"<w:ind w:left="240" w:hanging="240"/>"#
        } else if indent>0 { layout = "<w:ind w:left=\"\(twips(indent))\"/>" }
        if center { layout += #"<w:jc w:val="center"/>"# }
        let tabs = marker == nil ? "" : #"<w:tabs><w:tab w:val="left" w:pos="240"/></w:tabs>"#
        addParagraph(prefix+runsXML(lines),line:line,tabs:tabs,layout:layout)
    }
    func row(_ cells:[[NSAttributedString]],height:CGFloat){
        let width = twips(MemoDocument.width)/cells.count
        // A table starting a page needs a paragraph to carry the page break.
        if pageBreak { addParagraph("",line:1) }
        flushParagraph()
        if !inTable {
            let borders = ["top","left","bottom","right","insideH","insideV"].map {
                "<w:\($0) w:val=\"single\" w:sz=\"5\" w:color=\"DCE4F3\"/>"
            }.joined()
            let columns = String(repeating:"<w:gridCol w:w=\"\(width)\"/>",count:cells.count)
            body += "<w:tbl><w:tblPr><w:tblW w:w=\"\(width*cells.count)\" w:type=\"dxa\"/><w:tblBorders>\(borders)</w:tblBorders><w:tblLayout w:type=\"fixed\"/></w:tblPr><w:tblGrid>\(columns)</w:tblGrid>"
            inTable = true
        }
        body += "<w:tr><w:trPr><w:trHeight w:val=\"\(twips(height))\" w:hRule=\"atLeast\"/></w:trPr>"
        for cell in cells {
            body += "<w:tc><w:tcPr><w:tcW w:w=\"\(width)\" w:type=\"dxa\"/><w:vAlign w:val=\"center\"/></w:tcPr><w:p><w:pPr>"+spacing(16)+"</w:pPr>"+runsXML(cell)+"</w:p></w:tc>"
        }
        body += "</w:tr>"
    }

    private func relation(_ id:String,_ type:String,_ target:String) -> String {
        "<Relationship Id=\"\(id)\" Type=\"\(relNS)/\(type)\" Target=\"\(target)\"/>"
    }
    func picture(_ image:CGImage,size:CGSize,description:String) throws {
        pictures += 1
        let file = "media/pic\(pictures).jpg"
        try MemoStorage.encoded(image,type:.jpeg).write(to:root.appendingPathComponent("word/"+file))
        relations += relation("pic\(pictures)","image",file)
        let extent = "cx=\"\(Int(size.width*12700))\" cy=\"\(Int(size.height*12700))\""
        let content = """
        <w:r><w:rPr><w:sz w:val="2"/></w:rPr><w:drawing><wp:inline>
        <wp:extent \(extent)/><wp:docPr id="\(pictures)" name="Image \(pictures)" descr="\(xml(description))"/>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
        <pic:pic><pic:nvPicPr><pic:cNvPr id="\(pictures)" name="pic\(pictures)"/><pic:cNvPicPr/></pic:nvPicPr>
        <pic:blipFill><a:blip r:embed="pic\(pictures)"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
        <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext \(extent)/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
        </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
        """
        addParagraph(content,line:12,rule:"auto",layout:#"<w:jc w:val="center"/><w:rPr><w:sz w:val="2"/></w:rPr>"#)
    }
    private func part(_ file:String,_ content:String) throws {
        let text = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"+content
        try text.write(to:root.appendingPathComponent(file),atomically:false,encoding:.utf8)
    }

    func finish(to url:URL) throws {
        flushParagraph()
        closeTable()
        let base = "application/vnd.openxmlformats-officedocument.wordprocessingml."
        try part("[Content_Types].xml","""
        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/>
        <Override PartName="/word/document.xml" ContentType="\(base)document.main+xml"/>
        <Override PartName="/word/header.xml" ContentType="\(base)header+xml"/>
        <Override PartName="/word/footer.xml" ContentType="\(base)footer+xml"/></Types>
        """)
        try part("_rels/.rels","<Relationships xmlns=\"\(pkgNS)\">"+relation("doc","officeDocument","word/document.xml")+"</Relationships>")
        relations += relation("header","header","header.xml")+relation("footer","footer","footer.xml")
        try part("word/_rels/document.xml.rels","<Relationships xmlns=\"\(pkgNS)\">"+relations+"</Relationships>")
        try part("word/header.xml","""
        <w:hdr xmlns:w="\(docNS)"><w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="DCE4F3"/></w:pBdr></w:pPr>
        <w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:b/><w:color w:val="345DC7"/><w:sz w:val="20"/></w:rPr><w:t>WorkNook</w:t></w:r>
        <w:r><w:rPr><w:rFonts w:eastAsia="Heiti SC"/><w:color w:val="586C87"/><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">     /     备忘录</w:t></w:r></w:p></w:hdr>
        """)
        try part("word/footer.xml","""
        <w:ftr xmlns:w="\(docNS)"><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="Heiti SC"/><w:color w:val="586C87"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">第 </w:t></w:r><w:fldSimple w:instr="PAGE"/><w:r><w:rPr><w:rFonts w:eastAsia="Heiti SC"/><w:color w:val="586C87"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve"> 页</w:t></w:r></w:p></w:ftr>
        """)
        let margin = twips(MemoDocument.left)
        try part("word/document.xml","""
        <w:document xmlns:w="\(docNS)" xmlns:r="\(relNS)" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
        <w:body>\(body)<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/>
        <w:pgSz w:w="\(twips(MemoDocument.page.width))" w:h="\(twips(MemoDocument.page.height))"/>
        <w:pgMar w:top="\(twips(MemoDocument.top))" w:right="\(margin)" w:bottom="\(twips(MemoDocument.bottom))" w:left="\(margin)" w:header="624" w:footer="624" w:gutter="0"/>
        </w:sectPr></w:body></w:document>
        """)
        let archive = Process()
        archive.executableURL = URL(fileURLWithPath:"/usr/bin/zip")
        archive.currentDirectoryURL = root
        archive.arguments = ["-q","-X","-r",url.path,"[Content_Types].xml","_rels","word"]
        archive.environment = ["PATH":"/usr/bin:/bin"]
        try archive.run()
        archive.waitUntilExit()
        guard archive.terminationStatus == 0 else { throw MemoFailure("无法创建 Word 文档。") }
    }
}
