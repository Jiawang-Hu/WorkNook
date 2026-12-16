import Foundation

enum BrowserData {
    // Only explicit resets and deletions retire pre-WebKit profile directories.
    #if TESTING
    private static let roots:[URL] = []
    #else
    private static let roots:[URL] = {
        let support = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
        return ["Nook/Browsers","Nook/Chromium"].map { support.appendingPathComponent($0) }
    }()
    #endif

    static func retire(_ id:UUID) {
        for root in roots {
            let directory = root.appendingPathComponent(id.uuidString)
            if FileManager.default.fileExists(atPath:directory.path) {
                try? Data().write(to:root.appendingPathComponent("retire-"+id.uuidString),options:.atomic)
            }
        }
    }

    static func cleanup() {
        let fm = FileManager.default
        for base in roots {
            for name in (try? fm.contentsOfDirectory(atPath:base.path)) ?? [] where name.hasPrefix("retire-") {
                guard let id = UUID(uuidString:String(name.dropFirst(7))) else { continue }
                do {
                    for dir in roots {
                        let url = dir.appendingPathComponent(id.uuidString)
                        if fm.fileExists(atPath:url.path) { try fm.removeItem(at:url) }
                    }
                    try fm.removeItem(at:base.appendingPathComponent(name))
                } catch { continue }
            }
        }
    }
}
