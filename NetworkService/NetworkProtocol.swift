import Foundation

enum NetworkInstallation {
    static let label = NookSigning.client + ".network"
    static let root = "/Library/PrivilegedHelperTools/" + label
    static let helper = root + "/WorkNookNetwork"
    static let plist = "/Library/LaunchDaemons/" + label + ".plist"
    // v6 upgrades early v5 installations that rejected progressive node tests.
    static let version = "6"
}

let networkServiceRoot = NetworkInstallation.root

@objc(StaticExitNetworkProtocol) protocol StaticExitNetworkProtocol {
    func request(_ payload: Data, withReply reply: @escaping (Data) -> Void)
}

// v1 and v2 can only be used to restore a pending time zone before upgrading.
@objc(WorkNookNetworkProtocol) protocol WorkNookNetworkProtocol {
    func perform(_ request: Data, reply: @escaping (String) -> Void)
}

func jsonData(_ value: [String: Any]) -> Data {
    (try? JSONSerialization.data(withJSONObject: value, options: [.withoutEscapingSlashes])) ?? Data("{}".utf8)
}
