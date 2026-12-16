import Foundation
import CryptoKit
import Security

final class KeyService:NSObject, NSXPCListenerDelegate, NookKeyProtocol {
    func listener(_ listener:NSXPCListener, shouldAcceptNewConnection connection:NSXPCConnection) -> Bool {
        guard connection.effectiveUserIdentifier == geteuid() else { return false }
        connection.setCodeSigningRequirement(NookSigning.requirement(NookSigning.client))
        connection.exportedInterface = NSXPCInterface(with:NookKeyProtocol.self)
        connection.exportedObject = self
        connection.resume()
        return true
    }
    private func query(_ scope:String) -> [CFString:Any]? {
        #if TESTING
        guard let id = UUID(uuidString:scope) else { return nil }
        let service = "local.nook.test." + id.uuidString
        #else
        guard scope.isEmpty else { return nil }
        let service = "local.nook.workspace"
        #endif
        return [kSecClass:kSecClassGenericPassword,kSecAttrService:service,kSecAttrAccount:"Nook Local Library v2"]
    }
    func open(_ scope:String, create:Bool, reply:@escaping (Data?,Int32)->Void) {
        guard let item = query(scope) else { reply(nil,errSecParam); return }
        var lookup = item
        lookup[kSecReturnData] = true
        var result:CFTypeRef?
        #if TESTING
        // Disallow interaction while retrieving a previously created key.
        if !create { precondition(SecKeychainSetUserInteractionAllowed(false) == errSecSuccess) }
        defer { if !create { precondition(SecKeychainSetUserInteractionAllowed(true) == errSecSuccess) } }
        #endif
        let status = SecItemCopyMatching(lookup as CFDictionary,&result)
        if status == errSecItemNotFound && create {
            let bytes = SymmetricKey(size:.bits256).withUnsafeBytes { Data($0) }
            var add = item
            add[kSecValueData] = bytes
            add[kSecAttrLabel] = "Nook 本地资料加密密钥 v2"
            let added = SecItemAdd(add as CFDictionary,nil)
            reply(added == errSecSuccess ? bytes:nil,added)
        } else {
            reply(result as? Data,status)
        }
    }

    #if TESTING
    func removeTestKey(_ scope:String, reply:@escaping (Int32)->Void) {
        guard let item = query(scope) else { reply(errSecParam); return }
        reply(SecItemDelete(item as CFDictionary))
    }
    #endif
}

let delegate = KeyService()
let listener = NSXPCListener.service()
listener.delegate = delegate
listener.resume()
