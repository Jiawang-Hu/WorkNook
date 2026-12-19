import WebKit

// Parse a local connection hint in the entry's own network session. The helper
// never has a login script, workspace bridge or a place in the tab's history.
@MainActor
final class BrowserPreconnect:NSObject, WKNavigationDelegate {
    let store:WKWebsiteDataStore
    private var hint:WKWebView?
    private var submitted:(()->Void)?
    private let origin:URL
    private let created = Date()
    private var failed = false
    var age:TimeInterval { -created.timeIntervalSinceNow }
    var current:Bool { !failed && route == NetworkChanges.shared.revision && (0..<30).contains(age) }
    private let route = NetworkChanges.shared.revision

    // A long-lived scheduling slot doesn't guarantee a live connection.
    func matches(origin:URL,store:WKWebsiteDataStore) -> Bool {
        self.store === store && self.origin == origin && current
    }

    static func origin(for url:URL) -> URL? {
        guard webURL(url.absoluteString) != nil,
              var parts = URLComponents(url:url,resolvingAgainstBaseURL:false) else { return nil }
        parts.scheme = parts.scheme?.lowercased()
        parts.host = parts.host?.lowercased()
        if parts.port == (parts.scheme == "http" ? 80 : 443) { parts.port = nil }
        parts.path = "/"
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }

    init(origin:URL,store:WKWebsiteDataStore) {
        self.store = store
        self.origin = origin
        super.init()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let page = WKWebView(frame:.zero,configuration:config)
        hint = page
        page.navigationDelegate = self
        page.loadHTMLString("<link rel=preconnect href='/'>",baseURL:origin)
        // Bound the lifetime of a background parser even if WebKit stalls.
        DispatchQueue.main.asyncAfter(deadline:.now()+2) { [weak self] in self?.finish(failed:true) }
    }

    // Wait for the local parser only, never for the network handshake.
    // If WebKit is busy, let the actual navigation proceed independently.
    func whenSubmitted(_ load:@escaping ()->Void) {
        guard hint != nil else { load(); return }
        submitted = load
        DispatchQueue.main.asyncAfter(deadline:.now()+0.25) { [weak self] in self?.finish(failed:true) }
    }

    private func finish(failed:Bool = false) {
        guard hint != nil else { return }
        self.failed = failed
        hint = nil
        let load = submitted
        submitted = nil
        load?()
    }

    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) { finish() }
    func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) { finish(failed:true) }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) { finish(failed:true) }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView) { finish(failed:true) }
}

// Time to first main document commit includes proxy, redirects and server
// response. It is a scheduling signal, not an estimate of TLS duration.
struct SiteUsage:Codable {
    private static let trialCost = 0.75
    var delay:Double = 0
    var visits:Int = 0
    var last:TimeInterval = 0
    mutating func sample(_ seconds:Double, hinted:Bool = false) {
        let value = min(15,max(0.001,seconds))
        // A successful preconnect can make a slow origin look fast. Let
        // unassisted measurements correct the estimate more quickly.
        if hinted && value < Self.trialCost {
            delay = max(delay,Self.trialCost)
            return
        }
        let weight = hinted && value < delay ? 0.1 : 0.3
        delay = delay == 0 ? value : delay + weight * (value - delay)
    }
    func priority(now:TimeInterval) -> Double {
        // Frequency alone should never crowd out a slow first connection.
        if delay > 0 && delay < 0.5 { return 0 }
        let recent = last > 0 ? max(0,1 - max(0,now-last)/(7*86400)) : 0
        let frequency = min(1,log2(Double(visits)+1)/4)
        let cost = delay == 0 ? Self.trialCost : min(10,delay)
        return cost * (1 + recent + frequency)
    }
    var lifetime:TimeInterval { delay >= 3 ? 150 : delay >= 1 || visits >= 4 ? 90 : 45 }
}

@MainActor
final class SiteConnections {
    typealias Entry = BrowserEnvironments.Entry
    let pool = BrowserPool()
    private struct Hint {
        let entry:Entry
        let connection:BrowserPreconnect
        let expires:TimeInterval
        let revisit:TimeInterval
        let directed:Bool
        let maintained:Bool
    }
    // An expiring hint is a prediction, never proof of a live socket.
    private var hints:[UUID:Hint] = [:]
    private var queued:[Entry] = []
    private var deferred:[Entry] = []
    private var preferred:Entry?
    private var expired:[UUID:Entry] = [:]
    // Visits and timings are cheap to record. Freeze the ranking separately
    // so a burst of restored pages doesn't keep reshuffling the queue.
    private var scores:[UUID:Double] = [:]
    private var nextReview:TimeInterval = 0
    private static let reviewInterval:TimeInterval = 15*60
    private var stores:[UUID] = []
    private var suspended = false
    private var siteDelay:[URL:Double] = [:]
    private var hintedOpens = Set<UUID>()
    private var nextBatch:TimeInterval = 0
    private var timer:Timer?
    private let capacity = 16
    private let unknownLimit = 4
    private let maintenanceLimit = 4
    private var usage:[UUID:SiteUsage] = {
        guard let data = UserDefaults.standard.data(forKey:"siteUsage"),
              let decoded = try? JSONDecoder().decode([UUID:SiteUsage].self,from:data) else { return [:] }
        return decoded
    }()
    #if TESTING
    var count:Int { hints.count }
    var reviewDeadline:TimeInterval { nextReview }
    func score(_ id:UUID) -> Double? { scores[id] }
    func advanceReview() { nextReview = 0 }
    func hintAge(_ id:UUID) -> TimeInterval? { hints[id]?.connection.age }
    func isMaintained(_ id:UUID) -> Bool { hints[id]?.maintained == true }
    var warmupWindowOverride:TimeInterval?
    var deferredIDs:[UUID] { deferred.map(\.id) }
    var pendingIDs:[UUID] { queued.map(\.id) }
    func isPrepared(_ id:UUID) -> Bool { hints[id]?.connection.current == true }
    private(set) var lastCommit:[UUID:TimeInterval] = [:]
    func visits(_ id:UUID) -> Int { usage[id]?.visits ?? 0 }
    #endif

    func recordVisit(_ id:UUID) {
        usage[id,default:SiteUsage()].visits += 1
        usage[id]?.last = Date.timeIntervalSinceReferenceDate
    }
    func recordDelay(_ seconds:Double,entry:Entry) {
        #if TESTING
        lastCommit[entry.id] = seconds
        #endif
        let hinted = hintedOpens.remove(entry.id) != nil
        var stats = hinted ? estimate(entry) : (usage[entry.id] ?? SiteUsage())
        stats.sample(seconds,hinted:hinted)
        usage[entry.id] = stats
        if let origin = BrowserPreconnect.origin(for:entry.home), stats.delay > siteDelay[origin,default:0] {
            siteDelay[origin] = stats.delay
        }
    }
    // Borrow only a timing estimate, never another entry's login environment.
    private func estimate(_ entry:Entry) -> SiteUsage {
        var stats = usage[entry.id] ?? SiteUsage()
        if stats.delay == 0, let origin = BrowserPreconnect.origin(for:entry.home) {
            stats.delay = siteDelay[origin] ?? 0
        }
        return stats
    }
    func persist() {
        UserDefaults.standard.set(try? JSONEncoder().encode(usage),forKey:"siteUsage")
    }

    func acquire(id:UUID,storeID:UUID) -> (store:WKWebsiteDataStore,hint:BrowserPreconnect?,standby:WKWebView?) {
        let candidate = hints[id]
        let hint = candidate?.entry.store == storeID && candidate?.connection.current == true ? candidate?.connection : nil
        let (store,blank) = pool.acquire(storeID,hinted:hint?.store)
        remove(id)
        if hint != nil { hintedOpens.insert(id) }
        prepareStores()
        return (store,hint,blank)
    }

    func prepareStores() {
        let active = hints.values.sorted { scores[$0.entry.id,default:0] > scores[$1.entry.id,default:0] }
        pool.prepare(active.map(\.entry.store) + queued.map(\.store) + stores)
    }

    func schedule(_ entries:[Entry]) {
        var existing = Set(hints.keys).union(queued.map(\.id)).union(deferred.map(\.id))
        if let preferred { existing.insert(preferred.id) }
        let new = entries.filter { $0.kind.supportsEmbeddedTabs && existing.insert($0.id).inserted }
        guard !new.isEmpty else { return }
        for entry in new { expired[entry.id] = nil }
        queued += new
        rank()
        prepareStores()
        if !suspended { pump() }
    }

    // Returning to the workspace lets other previously visited sites warm up.
    func returned(to kind:PageKind? = nil) {
        guard !expired.isEmpty, !suspended else { return }
        let candidates = expired.values.filter { (kind == nil || $0.kind == kind) && (usage[$0.id]?.visits ?? 0) > 0 }
            .sorted { scores[$0.id,default:0] > scores[$1.id,default:0] }
        schedule(Array(candidates.prefix(4)))
    }

    // A deliberate hover or a details selection beats a historical estimate.
    // Reuse a recent hint even if the same row emits both events.
    func prioritize(_ entry:Entry) {
        guard !suspended, entry.kind.supportsEmbeddedTabs else { return }
        if let hint = hints[entry.id], hint.connection.current, hint.connection.age < 15 { return }
        if let previous = preferred, previous.id != entry.id { queued.append(previous) }
        remove(entry.id)
        preferred = entry
        pool.prepare([entry.store] + stores)
        pump()
    }

    private func rank() {
        let uptime = ProcessInfo.processInfo.systemUptime
        if uptime >= nextReview {
            scores.removeAll(keepingCapacity:true)
            nextReview = uptime + Self.reviewInterval
        }
        let now = Date.timeIntervalSinceReferenceDate
        let candidates = (queued + deferred).compactMap { entry -> (entry:Entry,score:Double,unknown:URL?)? in
            let stats = estimate(entry)
            let score = scores[entry.id] ?? stats.priority(now:now)
            scores[entry.id] = score
            guard score > 0 else { return nil }
            return (entry,score,stats.delay == 0 ? BrowserPreconnect.origin(for:entry.home) : nil)
        }.sorted { $0.score > $1.score }
        let unknown = hints.values.filter { !$0.directed && estimate($0.entry).delay == 0 }
        var remaining = max(0,unknownLimit-unknown.count)
        var seen = Set(unknown.compactMap { BrowserPreconnect.origin(for:$0.entry.home) })
        var duplicates:[Entry] = []
        queued.removeAll(keepingCapacity:true)
        deferred.removeAll(keepingCapacity:true)
        for (entry,_,origin) in candidates {
            if let origin {
                guard remaining > 0 else { deferred.append(entry); continue }
                guard seen.insert(origin).inserted else { duplicates.append(entry); continue }
                remaining -= 1
            }
            queued.append(entry)
        }
        queued += duplicates.prefix(remaining)
        deferred += duplicates.dropFirst(remaining)
    }

    private func requeue() {
        timer?.invalidate()
        queued += hints.values.sorted { $0.expires < $1.expires }.map(\.entry)
        hints.removeAll()
        nextBatch = 0
        rank()
    }
    func afterSleep() {
        // Timers use uptime, which stops during sleep. Hint age includes it.
        if hints.values.contains(where:{ !$0.connection.current }) { networkChanged() }
        returned()
    }
    func networkChanged() {
        requeue()
        if !suspended { wake(after:0.65) }
    }
    func suspend(discardStandby:Bool = false) {
        suspended = true
        pool.setSuspended(true,discardStandby:discardStandby)
        requeue()
    }
    func resume() {
        suspended = false
        pool.setSuspended(false)
        prepareStores()
        pump()
    }

    private func issue(_ entry:Entry,now:TimeInterval,until:TimeInterval? = nil,directed:Bool = false,maintained:Bool = false) {
        guard let origin = BrowserPreconnect.origin(for:entry.home) else { return }
        let stats = estimate(entry)
        var window = stats.delay == 0 ? 25 : stats.lifetime
        #if TESTING
        window = warmupWindowOverride ?? window
        #endif
        let expiry = until ?? (now + window)
        let connection = BrowserPreconnect(origin:origin,store:pool.store(entry.store))
        // Renew slow predictions within their finite budget. Never issue a
        // last handshake with too little time to be useful.
        let revisit = min(expiry,now+25)
        hints[entry.id] = Hint(entry:entry,connection:connection,expires:expiry,revisit:revisit,directed:directed,maintained:maintained)
    }

    private func maintenanceCandidates() -> [Entry] {
        expired.values.filter { entry in
            guard let history = usage[entry.id] else { return false }
            return history.visits > 0 && history.delay >= 1
        }.sorted { scores[$0.id,default:0] > scores[$1.id,default:0] }
    }

    private func pump() {
        guard !suspended else { return }
        timer?.invalidate()
        let now = ProcessInfo.processInfo.systemUptime
        let elapsed = hints.filter { $0.value.expires <= now ||
            ($0.value.revisit <= now && $0.value.expires-now < 8) }
        for (id,hint) in elapsed {
            hints[id] = nil
            expired[id] = hint.entry
        }
        if (!elapsed.isEmpty && !deferred.isEmpty) || (now >= nextReview && !queued.isEmpty) { rank() }
        guard !NetworkChanges.shared.offline else { return }
        if now >= nextBatch {
            var remaining = 4
            if let preferred {
                if hints.count == capacity, let victim = hints.values.min(by:{
                    if $0.directed != $1.directed { return !$0.directed }
                    return $0.revisit < $1.revisit
                }) {
                    hints[victim.entry.id] = nil
                    queued.append(victim.entry)
                    rank()
                }
                issue(preferred,now:now,directed:true)
                self.preferred = nil
                remaining -= 1
            }
            let due = hints.values.filter { $0.revisit <= now }.sorted { $0.revisit < $1.revisit }
            for item in due.prefix(remaining) {
                issue(item.entry,now:now,until:item.expires,directed:item.directed,maintained:item.maintained)
                remaining -= 1
            }
            while remaining > 0 && hints.count < capacity && !queued.isEmpty {
                issue(queued.removeFirst(),now:now)
                remaining -= 1
            }
            // Use spare slots after regular work has been dispatched. Keep
            // previously visited slow sites warm without polling their pages.
            let maintained = hints.values.count(where: \.maintained)
            let available = min(remaining,capacity-hints.count,maintenanceLimit-maintained)
            if available > 0 {
                for entry in maintenanceCandidates().prefix(available) {
                    expired[entry.id] = nil
                    issue(entry,now:now,maintained:true)
                    remaining -= 1
                }
            }
            if remaining < 4 { nextBatch = now + 0.25 }
        }
        if preferred != nil || (!queued.isEmpty && hints.count < capacity) {
            wake(after:max(0.01,nextBatch-now))
        } else if let next = hints.values.map(\.revisit).min() {
            wake(after:max(0.01,max(nextBatch,next)-now))
        }
    }
    private func wake(after seconds:TimeInterval) {
        guard !suspended else { return }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval:seconds,repeats:false) { [weak self] _ in
            MainActor.assumeIsolated { self?.pump() }
        }
    }
    func remove(_ id:UUID) {
        hintedOpens.remove(id)
        expired[id] = nil
        if preferred?.id == id { preferred = nil }
        deferred.removeAll { $0.id == id }
        let before = queued.count
        queued.removeAll { $0.id == id }
        let freed = hints.removeValue(forKey:id) != nil || before != queued.count
        if freed && !deferred.isEmpty { rank() }
        if freed && !queued.isEmpty { wake(after:0.25) }
    }
    func reconcile(_ plan:BrowserEnvironments) {
        let valid = plan.entries.filter { $0.value.kind.supportsEmbeddedTabs }
        siteDelay.removeAll(keepingCapacity:true)
        for entry in valid.values {
            guard let delay = usage[entry.id]?.delay, let origin = BrowserPreconnect.origin(for:entry.home) else { continue }
            siteDelay[origin] = max(siteDelay[origin,default:0],delay)
        }
        pool.reconcile(valid)
        stores = plan.order.compactMap { valid[$0]?.store }
        hintedOpens.formIntersection(valid.keys)
        for id in hints.keys where valid[id] == nil { remove(id) }
        queued.removeAll { valid[$0.id] == nil }
        deferred.removeAll { valid[$0.id] == nil }
        if let preferred, valid[preferred.id] == nil { self.preferred = nil }
        expired = expired.filter { valid[$0.key] != nil }
        scores = scores.filter { valid[$0.key] != nil }
        if !deferred.isEmpty { rank() }
        if !queued.isEmpty { wake(after:0.25) }
        let oldCount = usage.count
        usage = usage.filter { valid[$0.key] != nil }
        if usage.count != oldCount { persist() }
    }
    func clear() {
        timer?.invalidate()
        hints.removeAll()
        hintedOpens.removeAll()
        queued.removeAll()
        preferred = nil
        deferred.removeAll()
        expired.removeAll()
        stores.removeAll()
        scores.removeAll()
        pool.clear()
    }
}
