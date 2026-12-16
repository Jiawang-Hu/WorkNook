import Foundation

// Only clients signed by this Nook installation may use its dedicated service.
enum NookSigning {
    #if TESTING
    static let client = "local.nook.test"
    #else
    static let client = "local.nook.workspace"
    #endif
    static let service = client + ".keys"
    static let certificate = "081D2FFB98F44A776B6B4A8C7D1B72C8254900DE"
    static func requirement(_ id:String) -> String {
        "identifier \"\(id)\" and certificate leaf = H\"\(certificate)\""
    }
}

@objc(NookKeyProtocol) protocol NookKeyProtocol {
    func open(_ scope:String, create:Bool, reply:@escaping (Data?,Int32)->Void)
    #if TESTING
    func removeTestKey(_ scope:String, reply:@escaping (Int32)->Void)
    #endif
}
