import Foundation

// swiftc Sources/{UpdateReminder,UpdateInstall,NetworkService}.swift KeyService/Protocol.swift NetworkService/NetworkProtocol.swift Tests/UpdateCheck.swift -o .build/update-check-test
private final class ReleaseResponse: URLProtocol {
    typealias Page = (status: Int, body: String, link: String?)
    static let endpoint = "https://api.github.com/repos/Jiawang-Hu/WorkNook/releases?per_page=100&page="
    // Tests change the fixture between completed requests.
    nonisolated(unsafe) static var pages: [Page] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        precondition(url.absoluteString.hasPrefix(Self.endpoint))
        let page = Int(url.absoluteString.dropFirst(Self.endpoint.count))!
        precondition(page > 0)
        precondition(request.value(forHTTPHeaderField: "Accept") == "application/vnd.github+json")
        guard !Self.pages.isEmpty else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let fixture = Self.pages[page - 1]
        let response = HTTPURLResponse(url: url, statusCode: fixture.status, httpVersion: nil,
                                       headerFields: fixture.link.map { ["Link": $0] })!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(fixture.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main
struct UpdateCheckTests {
    static func main() async throws {
        let bundledVersion = NetworkInstallation.version
        // The published 1.25.0 bundled service 2. Local builds used versions 4 and 5.
        for oldVersion in ["2", "4", "5"] {
            // A cancelled upgrade is offered on the next launch. A successful one is not.
            let launches = [oldVersion, oldVersion, bundledVersion]
            precondition(launches.map {
                ExitNetworkService.needsAutomaticUpgrade(from: $0, to: bundledVersion)
            } == [true, true, false])
        }
        let futureVersion = String(Int(bundledVersion)! + 1)
        for version in [nil, "unknown", futureVersion] {
            precondition(!ExitNetworkService.needsAutomaticUpgrade(from: version, to: bundledVersion))
        }

        let installed = WorkNookVersion("1.17.9")!
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ReleaseResponse.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let digest = String(repeating: "a", count: 64)
        func asset(_ name: String) -> String {
            """
            {"name":"\(name)","state":"uploaded","size":123,"digest":"sha256:\(digest)",
             "browser_download_url":"https://example.invalid/"}
            """
        }
        func release(_ tag: String, assets: [String], draft: Bool = false, prerelease: Bool = false) -> String {
            """
            {"tag_name":"\(tag)","draft":\(draft),"prerelease":\(prerelease),"assets":[\(assets.joined(separator: ","))]}
            """
        }
        func page(_ releases: [String], link: String? = nil) -> ReleaseResponse.Page {
            (200, "[\(releases.joined(separator: ","))]", link)
        }
        let patchRelease = release("v1.25.1", assets: [asset("WorkNook-1.25.1-macos-arm64.zip")])
        ReleaseResponse.pages = [page([patchRelease])]
        let patch = try await WorkNookRelease.newer(than: WorkNookVersion("1.25.0")!, using: session)
        precondition(patch?.version.description == "1.25.1")
        precondition(patch?.download.lastPathComponent == "WorkNook-1.25.1-macos-arm64.zip")
        let current = try await WorkNookRelease.newer(than: WorkNookVersion("1.25.1")!, using: session)
        precondition(current == nil)

        let macAsset = asset("WorkNook-1.17.10-macos-arm64.zip")
        let mac = release("v1.17.10", assets: [macAsset, asset("WorkNook-1.17.10-windows-x64.exe")])
        let windows = release("v2.0.0", assets: [asset("WorkNook-2.0.0-windows-x64.exe")])
        let windowsTag = release("windows-v2.1.0", assets: [asset("WorkNook-2.1.0-windows-x64.exe")])
        let olderMac = release("v1.17.9", assets: [asset("WorkNook-1.17.9-macos-arm64.zip")])
        let nextPage = "<\(ReleaseResponse.endpoint)2>; rel=\"next\", <\(ReleaseResponse.endpoint)2>; rel=\"last\""
        let previousPage = "<\(ReleaseResponse.endpoint)1>; rel=\"prev\""

        for pages in [
            [page([windows, windowsTag, mac])],
            [page([windows, windowsTag], link: nextPage), page([mac], link: previousPage)],
            [page([release("v1.17.2", assets: [asset("WorkNook-1.17.2-macos-arm64.zip")])], link: nextPage),
             page([mac], link: previousPage)]
        ] {
            ReleaseResponse.pages = pages
            let update = try await WorkNookRelease.newer(than: WorkNookVersion("1.17.1")!, using: session)
            precondition(update?.version.description == "1.17.10")
            precondition(update?.download.absoluteString == "https://github.com/Jiawang-Hu/WorkNook/releases/download/v1.17.10/WorkNook-1.17.10-macos-arm64.zip")
            precondition(update?.size == 123 && update?.sha256 == digest)
        }

        let nonUpdates = [windows, windowsTag, olderMac,
                          release("v1.18.0", assets: [asset("WorkNook-1.18.0-macos-arm64.zip")], draft: true),
                          release("v1.19.0", assets: [asset("WorkNook-1.19.0-macos-arm64.zip")], prerelease: true),
                          release("../2.0.0", assets: [asset("WorkNook-2.0.0-macos-arm64.zip")]),
                          release("v1.20.0", assets: [asset("WorkNook-1.20.0-macos-arm64.dmg")])]
        ReleaseResponse.pages = [page(nonUpdates)]
        let upToDate = try await WorkNookRelease.newer(than: installed, using: session)
        precondition(upToDate == nil)

        for pages: [ReleaseResponse.Page] in [
            [(200, "{}", nil)],
            [(403, "{}", nil)],
            [],
            [page([mac], link: nextPage), (500, "{}", nil)]
        ] {
            ReleaseResponse.pages = pages
            do {
                _ = try await WorkNookRelease.newer(than: installed, using: session)
                preconditionFailure("Invalid or unavailable release feed was accepted")
            } catch {}
        }

        for invalidAsset in [macAsset.replacingOccurrences(of: digest, with: "invalid"),
                             macAsset.replacingOccurrences(of: "\"uploaded\"", with: "\"new\""),
                             macAsset.replacingOccurrences(of: ":123", with: ":999999999")] {
            let invalid = release("v1.17.10", assets: [invalidAsset])
            ReleaseResponse.pages = [page([invalid, olderMac])]
            let fallback = try await WorkNookRelease.newer(than: WorkNookVersion("1.17.8")!, using: session)
            precondition(fallback?.version.description == "1.17.9")
            do {
                _ = try await WorkNookRelease.newer(than: installed, using: session)
                preconditionFailure("An invalid update package was accepted")
            } catch WorkNookRelease.Failure.missingPackage {}
        }
        print("PASS: macOS release selection, package metadata, offline checks and network helper update policy")
    }
}
