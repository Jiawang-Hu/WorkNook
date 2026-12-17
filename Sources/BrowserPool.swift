import WebKit

// Only never-navigated views are transferable. A restored tab contributes
// its store to the pool but keeps its own controller, history and document.
@MainActor
final class BrowserPool {
    var profiles:()->[UUID:BrowserProfile] = { [:] }
    private var liveStores:[UUID:WKWebsiteDataStore] {
        var stores:[UUID:WKWebsiteDataStore] = [:]
        for profile in profiles().values {
            if let id = profile.store.identifier { stores[id] = profile.store }
        }
        return stores
    }
    private let known = NSMapTable<NSUUID,WKWebsiteDataStore>.strongToWeakObjects()
    private var recent:[WKWebsiteDataStore] = []
    private var spare:[UUID:WKWebView] = [:]
    // A restored store only fills a position if an unopened entry can use it.
    private let target:Int = {
        let gib = ProcessInfo.processInfo.physicalMemory >> 30
        return gib >= 32 ? 24 : gib >= 16 ? 16 : 8
    }()
    private var assignments:[UUID:UUID] = [:]
    private var pending:Timer?
    private var suspended = false
    var visible:()->Bool = { true }
    #if TESTING
    var standbyIDs:Set<UUID> { Set(spare.keys) }
    func standby(_ id:UUID) -> WKWebView? { spare[id] }
    #endif

    var warm:Set<UUID> {
        Set(liveStores.keys).union(spare.keys).union(recent.compactMap(\.identifier))
    }

    func store(_ id:UUID) -> WKWebsiteDataStore {
        if let existing = liveStores[id] ?? known.object(forKey:id as NSUUID) { return existing }
        let session = WKWebsiteDataStore(forIdentifier:id)
        known.setObject(session,forKey:id as NSUUID)
        return session
    }

    func acquire(_ id:UUID, hinted:WKWebsiteDataStore?) -> (WKWebsiteDataStore,WKWebView?) {
        let session = hinted ?? store(id)
        let blank = spare.removeValue(forKey:id)
        if !suspended {
            recent.removeAll { $0.identifier == id }
            recent.append(session)
            if recent.count > target { recent.removeFirst() }
        }
        return (session,blank?.configuration.websiteDataStore === session ? blank : nil)
    }

    func reconcile(_ plan:BrowserEnvironments) {
        let entries = plan.entries.values
        let existing = Set(entries.map(\.store))
        assignments = plan.entries.filter { $0.value.allowsPreconnect }.mapValues(\.store)
        let eligible = Set(assignments.values)
        recent.removeAll { $0.identifier.map(existing.contains) != true }
        spare = spare.filter { eligible.contains($0.key) }
    }

    // Let startup restoration claim stores first. Prepare at most one blank
    // surface per turn, only for identities already assigned by the library.
    func prepare(_ ordered:[UUID]) {
        pending?.invalidate()
        guard !suspended else { return }
        pending = Timer.scheduledTimer(withTimeInterval:0.18,repeats:false) { [weak self] _ in
            MainActor.assumeIsolated { self?.fill(ordered) }
        }
    }

    private func fill(_ ordered:[UUID]) {
        guard !suspended, visible() else { return }
        let live = liveStores
        let open = profiles()
        let available = Set(assignments.compactMap { open[$0.key] == nil ? $0.value : nil })
        let limit = max(0,target-available.intersection(live.keys).count)
        var selected = Set<UUID>()
        var ids:[UUID] = []
        for id in ordered {
            if ids.count == limit { break }
            if available.contains(id), live[id] == nil, selected.insert(id).inserted { ids.append(id) }
        }
        spare = spare.filter { ids.contains($0.key) }
        guard let id = ids.first(where:{ spare[$0] == nil }) else { return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store(id)
        let page = WKWebView(frame:.zero,configuration:config)
        spare[id] = page
        // Start the content process without navigating, creating history or
        // installing a login script. No callback gates the first real load.
        page.evaluateJavaScript("void 0",in:nil,in:.defaultClient) { _ in }
        if spare.count < ids.count { prepare(ordered) }
    }

    func clear() {
        pending?.invalidate()
        pending = nil
        known.removeAllObjects()
        spare.removeAll()
        recent.removeAll()
    }
    func setSuspended(_ value:Bool) {
        suspended = value
        if value { clear() }
    }
}
