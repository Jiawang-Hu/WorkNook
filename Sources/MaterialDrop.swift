import AppKit

// A drag pasteboard only lives for the duration of the AppKit drop. Request
// promised files here, even when WebKit will confirm the import much later.
@MainActor
struct MaterialDrop {
    static let filenames = NSPasteboard.PasteboardType("NSFilenamesPboardType")
    static let promiseTypes = NSFilePromiseReceiver.readableDraggedTypes.map { NSPasteboard.PasteboardType($0) }
    static let types = [.fileURL,filenames,.URL] + promiseTypes

    enum Format { case files, urls, promises }

    static func format(_ board:NSPasteboard) -> Format? {
        let offered = board.types ?? []
        // A promised attachment can also advertise a placeholder file URL.
        if offered.contains(where:promiseTypes.contains) { return .promises }
        if offered.contains(.fileURL) || offered.contains(filenames) { return .files }
        if offered.contains(.URL), !localURLs(board).isEmpty { return .urls }
        return nil
    }

    // Never interpret plain text, web links or remote hosts as local paths.
    private static func localURLs(_ board:NSPasteboard) -> [URL] {
        (board.pasteboardItems ?? []).compactMap { item in
            guard let value = item.string(forType:.fileURL) ?? item.string(forType:.URL),
                  let url = URL(string:value), url.isFileURL, url.path.hasPrefix("/"),
                  ["","localhost"].contains(url.host?.lowercased() ?? "") else { return nil }
            return url
        }
    }

    static func read(_ board:NSPasteboard, format:Format, move:Bool) throws -> MaterialDrop {
        if format == .promises,
           let receivers = board.readObjects(forClasses:[NSFilePromiseReceiver.self]) as? [NSFilePromiseReceiver],
           !receivers.isEmpty {
            return try MaterialDrop(receivers:receivers)
        }
        var urls = ProjectFiles.files(from:board).filter(\.isFileURL)
        if urls.isEmpty, let paths = board.propertyList(forType:filenames) as? [String] {
            urls = paths.filter { $0.hasPrefix("/") }.map { URL(fileURLWithPath:$0) }
        }
        if urls.isEmpty { urls = localURLs(board) }
        guard !urls.isEmpty else { throw ProjectFiles.Failure.drop }
        return MaterialDrop(files:urls.map { .init(url:$0,move:move) })
    }

    private let files:[ProjectFiles.Import]
    private typealias Delivery = AsyncThrowingStream<ProjectFiles.Import,Error>
    private var deliveries:[(NSFilePromiseReceiver,Delivery,Delivery.Continuation)] = []

    init(files:[ProjectFiles.Import]) { self.files = files }

    init(receivers:[NSFilePromiseReceiver]) throws {
        files = []
        let folder = try MaterialDropFolder()
        // AppKit requires a shared destination for the whole drag. A legacy
        // receiver can supply multiple files. Keep source order across receivers.
        for receiver in receivers {
            let (stream,continuation) = Delivery.makeStream()
            deliveries.append((receiver,stream,continuation))
            receiver.receivePromisedFiles(atDestination:folder.url,options:[:],operationQueue:.main) { url,error in
                guard error == nil, url.isFileURL,
                      url.resolvingSymlinksInPath().deletingLastPathComponent().path == folder.url.path,
                      (try? url.resourceValues(forKeys:[.isSymbolicLinkKey]))?.isSymbolicLink == false
                else { continuation.finish(throwing:error ?? ProjectFiles.Failure.drop); return }
                continuation.yield(.init(url:url,move:false,temporary:folder))
            }
        }
    }

    func items() async throws -> [ProjectFiles.Import] {
        guard !deliveries.isEmpty else { return files }
        // A source that quits mid-transfer must not leave the panel busy forever.
        let continuations = deliveries.map { $0.2 }
        let timeout = Task {
            try await Task.sleep(for:.seconds(300))
            for continuation in continuations { continuation.finish(throwing:ProjectFiles.Failure.drop) }
        }
        defer { timeout.cancel() }
        var items = files
        for (receiver,stream,continuation) in deliveries {
            defer { continuation.finish() }
            let start = items.count
            for try await item in stream {
                items.append(item)
                // fileNames may be empty until delivery. Legacy sources may
                // list only one type for several files of that type.
                let names = receiver.fileNames
                if items.count - start >= (names.isEmpty ? receiver.fileTypes.count : names.count) { break }
            }
        }
        guard !items.isEmpty else { throw ProjectFiles.Failure.drop }
        return items
    }
}

// Keep the temporary copies alive through confirmation, cancellation or import.
final class MaterialDropFolder:Sendable {
    let url:URL
    init() throws {
        url = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
            .appendingPathComponent(UUID().uuidString,isDirectory:true)
        try FileManager.default.createDirectory(at:url,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
    }
    deinit { try? FileManager.default.removeItem(at:url) }
}
