import AppKit
import ImageIO
import Vision
import UniformTypeIdentifiers
import CoreImage

enum AuthenticatorQR {
    static let limit = 20 * 1024 * 1024

    // Recreate the provisioning image in memory. Leave a four-module quiet zone.
    static func render(_ uri:String) -> String? {
        guard uri.hasPrefix("otpauth://totp/"), uri.utf8.count <= 2300,
              let filter = CIFilter(name:"CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(uri.utf8),forKey:"inputMessage")
        filter.setValue("M",forKey:"inputCorrectionLevel")
        guard let code = filter.outputImage else { return nil }
        let background = CIImage(color:.white).cropped(to:code.extent.insetBy(dx:-4,dy:-4))
        let image = code.composited(over:background).transformed(by:CGAffineTransform(scaleX:6,y:6))
        return CIContext().pngRepresentation(of:image,format:.RGBA8,colorSpace:CGColorSpaceCreateDeviceRGB())?.base64EncodedString()
    }

    enum Failure: LocalizedError {
        case image, missing, multiple, oversized
        var errorDescription: String? {
            switch self {
            case .image: return "无法读取图片，请选择或粘贴一张二维码截图。"
            case .missing: return "未识别到二维码，请保留完整边框，或改用密钥。"
            case .multiple: return "图片中有多个二维码，请只截取一个。"
            case .oversized: return "图片过大，请截取二维码区域后重试。"
            }
        }
    }

    static func decode(_ data: Data) throws -> String {
        guard data.count <= limit else { throw Failure.oversized }
        let options: [CFString:Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways:true,
            kCGImageSourceCreateThumbnailWithTransform:true,
            kCGImageSourceThumbnailMaxPixelSize:3072
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData,nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source,0,options as CFDictionary)
        else { throw Failure.image }
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        do { try VNImageRequestHandler(cgImage:image).perform([request]) }
        catch { throw Failure.image }
        let codes = request.results ?? []
        guard codes.count <= 1 else { throw Failure.multiple }
        guard let payload = codes.first?.payloadStringValue else { throw Failure.missing }
        return payload
    }

    @MainActor static func read(_ source:String, value:String, window:NSWindow,
                                reply:@escaping (Any?,String?)->Void) async {
        var file:URL?
        var paste:Data?
        switch source {
        case "choose":
            let panel = NSOpenPanel()
            panel.allowedContentTypes = [.image]
            panel.prompt = "识别二维码"
            guard await panel.beginSheetModal(for:window) == .OK else { reply(nil,nil); return }
            file = panel.url
        case "paste":
            let board = NSPasteboard.general
            paste = board.data(forType:.png) ?? board.data(forType:.tiff)
        case "drop": break
        default: reply(nil,Failure.image.localizedDescription); return
        }
        do {
            let text = try await Task.detached(priority:.userInitiated) { [file,paste] in
                let bytes:Data
                if let file {
                    guard let handle = try? FileHandle(forReadingFrom:file) else { throw Failure.image }
                    defer { try? handle.close() }
                    guard let data = try? handle.read(upToCount:limit+1) else { throw Failure.image }
                    bytes = data
                } else if let paste {
                    bytes = paste
                } else if source == "drop", value.utf8.count <= limit*4/3+4, let data = Data(base64Encoded:value) {
                    bytes = data
                } else { throw Failure.image }
                return try decode(bytes)
            }.value
            reply(text,nil)
        } catch { reply(nil,error.localizedDescription) }
    }
}
