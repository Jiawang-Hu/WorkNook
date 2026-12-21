import Foundation

enum NetworkInstallation {
    static let label = NookSigning.client + ".network"
    static let root = "/Library/PrivilegedHelperTools/" + label
    static let helper = root + "/WorkNookNetwork"
    static let worker = root + "/WorkNookStaticExit"
    static let plist = "/Library/LaunchDaemons/" + label + ".plist"
    static let version = "2"
}

@objc(WorkNookNetworkProtocol) protocol WorkNookNetworkProtocol {
    func perform(_ request: Data, reply: @escaping (String) -> Void)
}
