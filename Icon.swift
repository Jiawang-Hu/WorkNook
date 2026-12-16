import AppKit
let fm = FileManager.default
let folder = URL(fileURLWithPath: ".build/Nook.iconset")
try fm.createDirectory(at: folder, withIntermediateDirectories:true)
for size in [16,32,128,256,512] {
    for scale in 1...2 {
        let n = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes:nil, pixelsWide:n, pixelsHigh:n, bitsPerSample:8, samplesPerPixel:4, hasAlpha:true, isPlanar:false, colorSpaceName:.deviceRGB, bytesPerRow:0, bitsPerPixel:0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep:bitmap)
        let context = NSGraphicsContext.current!.cgContext
        context.scaleBy(x:CGFloat(n)/1024, y:CGFloat(n)/1024)
        func color(_ r:CGFloat,_ g:CGFloat,_ b:CGFloat) -> NSColor {
            NSColor(srgbRed:r/255,green:g/255,blue:b/255,alpha:1)
        }
        let base = NSBezierPath(roundedRect:NSRect(x:96,y:96,width:832,height:832),xRadius:190,yRadius:190)
        NSGradient(starting:color(4,42,90),ending:color(36,71,148))!.draw(in:base,angle:-70)
        // The same three faces as the sidebar mark, with enough separation
        // to keep the edges distinct at small Finder and Dock sizes.
        func face(_ points:[NSPoint], _ start:NSColor, _ end:NSColor, _ angle:CGFloat) {
            let path = NSBezierPath()
            path.move(to:points[0])
            for point in points.dropFirst() { path.line(to:point) }
            path.close()
            path.lineJoinStyle = .round
            path.lineWidth = 14
            start.setStroke()
            path.stroke()
            NSGradient(starting:start,ending:end)!.draw(in:path,angle:angle)
        }
        face([NSPoint(x:512,y:811),NSPoint(x:766,y:669),NSPoint(x:512,y:524),NSPoint(x:258,y:669)],
             color(26,255,228),color(0,211,255),-40)
        face([NSPoint(x:250,y:633),NSPoint(x:492,y:495),NSPoint(x:492,y:215),NSPoint(x:250,y:354)],
             color(9,232,255),color(2,187,255),-85)
        face([NSPoint(x:774,y:633),NSPoint(x:532,y:495),NSPoint(x:532,y:215),NSPoint(x:774,y:354)],
             color(4,195,255),color(0,122,255),-45)
        NSGraphicsContext.current = nil
        try bitmap.representation(using:.png, properties:[:])!.write(to:folder.appendingPathComponent("icon_\(size)x\(size)\(scale==2 ? "@2x":"").png"))
    }
}
func chunk(_ name:String,_ data:Data)->Data {
    var length = UInt32(data.count+8).bigEndian
    return Data(name.utf8)+Data(bytes:&length,count:4)+data
}
var body = Data()
for (name,suffix) in [("icp4","16x16"),("ic11","16x16@2x"),("icp5","32x32"),("ic12","32x32@2x"),("ic07","128x128"),("ic13","128x128@2x"),("ic08","256x256"),("ic14","256x256@2x"),("ic09","512x512"),("ic10","512x512@2x")] {
    body += chunk(name,try Data(contentsOf:folder.appendingPathComponent("icon_\(suffix).png")))
}
try chunk("icns",body).write(to:URL(fileURLWithPath:".build/Nook.icns"))
