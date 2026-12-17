import Foundation
import Network
import SystemConfiguration

// One observer for the workspace. A proxy can change without changing the
// default route, and a node switch behind a local proxy can change neither.
@MainActor
final class NetworkChanges {
    static let shared = NetworkChanges()
    private let monitor = NWPathMonitor()
    private var proxies:SCDynamicStore?
    private var changed:(()->Void)?
    private var reachable:Bool?
    private(set) var revision = 0
    private var settings = SCDynamicStoreCopyProxies(nil) as? [String:Any] ?? [:]
    var usesProxy:Bool {
        ["HTTPSEnable","SOCKSEnable","ProxyAutoConfigEnable","ProxyAutoDiscoveryEnable"].contains {
            (settings[$0] as? NSNumber)?.boolValue == true
        }
    }

    private func proxiesChanged() {
        let updated = SCDynamicStoreCopyProxies(nil) as? [String:Any] ?? [:]
        guard !NSDictionary(dictionary:settings).isEqual(to:updated) else { return }
        settings = updated
        revision += 1
        changed?()
    }
    var offline:Bool { reachable == false }

    func start(_ changed:@escaping()->Void) {
        self.changed = changed
        monitor.pathUpdateHandler = { [weak self] path in
            MainActor.assumeIsolated {
                self?.update(available:path.status != .unsatisfied)
            }
        }
        monitor.start(queue:.main)

        guard let store = SCDynamicStoreCreate(nil,"WorkNook" as CFString,{ _,_,_ in
            MainActor.assumeIsolated { NetworkChanges.shared.proxiesChanged() }
        },nil),
        SCDynamicStoreSetNotificationKeys(store,[SCDynamicStoreKeyCreateProxies(nil)] as CFArray,nil),
        SCDynamicStoreSetDispatchQueue(store,.main) else { return }
        proxies = store
    }

    func update(available:Bool) {
        guard reachable != available else { return }
        let initial = reachable == nil
        reachable = available
        if !initial || !available {
            revision += 1
            changed?()
        }
    }

    func stop() {
        changed = nil
        monitor.cancel()
        if let proxies { SCDynamicStoreSetDispatchQueue(proxies,nil) }
        proxies = nil
    }
}
