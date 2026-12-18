import Foundation

// swiftc Sources/UpdateReminder.swift Sources/UpdateInstall.swift KeyService/Protocol.swift Tests/UpdateCheck.swift -o .build/update-check-test
private final class ReleaseResponse: URLProtocol {
    // Tests change the fixture between completed requests.
    nonisolated(unsafe) static var fixture: (status: Int, body: String)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        precondition(url.absoluteString == "https://api.github.com/repos/Jiawang-Hu/WorkNook/releases/latest")
        precondition(request.value(forHTTPHeaderField: "Accept") == "application/vnd.github+json")
        guard let fixture = Self.fixture else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: fixture.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(fixture.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main
struct UpdateCheckTests {
    static func main() async throws {
        let installed = WorkNookVersion("1.17.9")!
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ReleaseResponse.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let digest = String(repeating: "a", count: 64)
        let asset = """
            {"name":"WorkNook-1.17.10-macos-arm64.zip","state":"uploaded","size":123,
             "digest":"sha256:\(digest)","browser_download_url":"https://example.invalid/"}
            """

        for (tag, draft, prerelease, newer) in [
            ("v1.17.10", false, false, true),
            ("v1.17.9", false, false, false),
            ("v1.16.99", false, false, false),
            ("v1.18.0", true, false, false),
            ("v2.0.0-beta.1", false, true, false)
        ] {
            ReleaseResponse.fixture = (200, """
                {"tag_name":"\(tag)","draft":\(draft),"prerelease":\(prerelease),"assets":[\(asset)]}
                """)
            let update = try await WorkNookRelease.newer(than: installed, using: session)
            precondition((update != nil) == newer, "Unexpected result for \(tag)")
            if let update {
                precondition(update.version.description == "1.17.10")
                precondition(update.download.absoluteString == "https://github.com/Jiawang-Hu/WorkNook/releases/download/\(tag)/WorkNook-1.17.10-macos-arm64.zip")
                precondition(update.size == 123 && update.sha256 == digest)
            }
        }

        for fixture in [
            (200, #"{"tag_name":"../2.0.0","draft":false,"prerelease":false,"assets":[]}"#),
            (200, "{}"),
            (403, "{}"),
            nil
        ] {
            ReleaseResponse.fixture = fixture
            do {
                _ = try await WorkNookRelease.newer(than: installed, using: session)
                preconditionFailure("Invalid or unavailable release feed was accepted")
            } catch {}
        }

        for assets in ["", asset.replacingOccurrences(of: digest, with: "invalid"),
                       asset.replacingOccurrences(of: "\"uploaded\"", with: "\"new\""),
                       asset.replacingOccurrences(of: ":123", with: ":999999999")] {
            ReleaseResponse.fixture = (200, """
                {"tag_name":"v1.17.10","draft":false,"prerelease":false,"assets":[\(assets)]}
                """)
            do {
                _ = try await WorkNookRelease.newer(than: installed, using: session)
                preconditionFailure("An invalid update package was accepted")
            } catch WorkNookRelease.Failure.missingPackage {}
        }
        print("PASS: version ordering, trusted download URL, stable releases, package metadata and offline checks")
    }
}
