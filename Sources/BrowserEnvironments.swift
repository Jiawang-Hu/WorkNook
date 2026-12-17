import WebKit

// An entry owns its tabs and credential permissions. Only WebKit's website
// data store can be shared. The assignments live inside the encrypted library.
struct BrowserEnvironments {
    struct Entry {
        let id:UUID
        let kind:PageKind
        let home:URL
        let family:String
        let dedicated:Bool
        let allowsPreconnect:Bool
        var store:UUID

        init?(_ row:[String:Any]) {
            guard row["sample"] as? Bool != true,
                  let raw = row["id"] as? String, let id = UUID(uuidString:raw),
                  let kind = PageKind(rawValue:row["type"] as? String ?? ""), kind != .preview,
                  let url = secureURL(row["url"] as? String ?? ""), let host = url.host else { return nil }
            dedicated = kind == .project || row["dedicated"] as? Bool == true
            allowsPreconnect = kind != .mail || row["restore"] as? Bool != false
            self.id = id
            self.kind = kind
            self.home = url
            family = BrowserEnvironments.family(host)
            store = id
        }
    }
    // Deliberately group too broadly on multi-label suffixes rather than
    // risk sharing a parent-domain cookie. Ports and paths are not boundaries.
    static func family(_ host:String) -> String {
        let labels = host.lowercased().split(separator:".")
        let root = labels.suffix(2).joined(separator:".")
        switch root {
        case "chatgpt.com","openai.com": return "openai.com"
        case "anthropic.com","claude.ai","claude.com": return "anthropic.com"
        case "microsoft.com","microsoftonline.com","live.com","office.com","office365.com","outlook.com","hotmail.com": return "microsoft.com"
        case "apple.com","icloud.com": return "apple.com"
        case "gmail.com","google.com","googlemail.com": return "google.com"
        case "qq.com","foxmail.com": return "qq.com"
        default: return root
        }
    }

    private(set) var entries:[UUID:Entry] = [:]
    private(set) var order:[UUID] = []
    private var sealed = Set<UUID>()
    func store(for id:UUID,kind:PageKind,home:URL) -> UUID {
        guard let item = entries[id], item.kind == kind, item.home == home else { return id }
        return item.store
    }

    // Never accept an environment assignment from a save message. Restore
    // only native metadata read from disk. Enumerate WebKit stores just once
    // when upgrading a pre-pool library.
    @MainActor
    mutating func restore(_ json:String) async throws -> String {
        if json.isEmpty { return json }
        let library = try Self.library(json)
        let legacy = library["browserStores"] == nil ? await WKWebsiteDataStore.allDataStoreIdentifiers : []
        return try reconcile(json,library:library,legacy:Set(legacy))
    }
    private static func library(_ json:String) throws -> [String:Any] {
        guard let object = try JSONSerialization.jsonObject(with:Data(json.utf8)) as? [String:Any] else { throw VaultFailure.invalid }
        return object
    }
    mutating func reconcile(_ json:String, legacy:Set<UUID>? = nil, warm:Set<UUID> = []) throws -> String {
        try reconcile(json,library:Self.library(json),legacy:legacy,warm:warm)
    }
    private mutating func reconcile(_ json:String,library original:[String:Any],legacy:Set<UUID>?,warm:Set<UUID> = []) throws -> String {
        var library = original
        guard var rows = library["items"] as? [[String:Any]] else { throw VaultFailure.invalid }
        let saved = library["browserStores"] as? [String:String] ?? [:]
        var migrated = false
        if let legacy {
            sealed = Set((library["sealedStores"] as? [String] ?? []).compactMap(UUID.init(uuidString:)))
            for i in rows.indices {
                guard let item = Entry(rows[i]) else { continue }
                let savedStore = saved[item.id.uuidString]
                // An old pool may still hold the project's third-party session.
                if item.kind == .project, let store = savedStore.flatMap(UUID.init(uuidString:)), store != item.id {
                    sealed.insert(store)
                }
                guard rows[i]["dedicated"] as? Bool != true,
                      item.kind == .project || (item.kind == .account && legacy.contains(item.id) && savedStore == nil) else { continue }
                rows[i]["dedicated"] = true
                migrated = true
            }
            if migrated { library["items"] = rows }
        }
        let items = rows.compactMap(Entry.init)
        let ids = Set(items.map(\.id))
        guard ids.count == items.count else { throw VaultFailure.invalid }
        // A removed identity may have used a third-party sign-in domain.
        // Never assign its remaining store to a new identity, even after restart.
        for old in entries.values where !ids.contains(old.id) { sealed.insert(old.store) }
        var assigned:[UUID:Entry] = [:]
        var pending:[Entry] = []
        var occupied:[UUID:Set<String>] = [:]
        var mail:[UUID:Bool] = [:]
        var pool:[UUID] = []
        func place(_ item:Entry,_ store:UUID) {
            var entry = item
            entry.store = store
            assigned[item.id] = entry
            if occupied[store] == nil && !sealed.contains(store) { pool.append(store) }
            occupied[store,default:[]].insert(item.family)
            mail[store] = item.kind == .mail
        }
        for item in items {
            let store:UUID?
            if let legacy {
                store = item.kind == .project ? item.id :
                    saved[item.id.uuidString].flatMap(UUID.init(uuidString:)) ?? (legacy.contains(item.id) ? item.id : nil)
            } else {
                if let old = entries[item.id], old.kind != item.kind || old.home != item.home || old.dedicated != item.dedicated {
                    throw VaultFailure.invalid // Changing identity requires a fresh record ID.
                }
                store = entries[item.id]?.store
            }
            guard let store else { pending.append(item); continue }
            if store == item.id { sealed.insert(store) }
            guard (!item.dedicated || store == item.id), (store == item.id || !ids.contains(store)),
                  occupied[store]?.contains(item.family) != true,
                  mail[store] == nil || mail[store] == (item.kind == .mail) else {
                throw VaultFailure.invalid
            }
            place(item,store)
        }
        // Preserve existing placements before filling free positions. Keep
        // mail separate so web SSO cannot silently pick a mailbox identity.
        for item in pending {
            if item.dedicated {
                sealed.insert(item.id)
                place(item,item.id)
                continue
            }
            let compatible = pool.filter { mail[$0] == (item.kind == .mail) && occupied[$0]?.contains(item.family) == false }
            place(item,compatible.first(where:warm.contains) ?? compatible.first ?? UUID())
        }
        entries = assigned
        order = items.map(\.id)
        sealed.formIntersection(occupied.keys)
        let stores = Dictionary(uniqueKeysWithValues:assigned.map { ($0.key.uuidString,$0.value.store.uuidString) })
        if !migrated && stores == saved && sealed == Set((library["sealedStores"] as? [String] ?? []).compactMap(UUID.init(uuidString:))) { return json }
        library["browserStores"] = stores
        library["sealedStores"] = sealed.map(\.uuidString).sorted()
        return String(decoding:try JSONSerialization.data(withJSONObject:library),as:UTF8.self)
    }

    @MainActor
    func erase(_ old:Entry) {
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        if entries.values.contains(where:{ $0.store == old.store }) {
            let store = WKWebsiteDataStore(forIdentifier:old.store)
            store.fetchDataRecords(ofTypes:types) { records in
                let owned = records.filter { Self.family($0.displayName) == old.family }
                if !owned.isEmpty { store.removeData(ofTypes:types,for:owned) {} }
            }
        } else {
            WKWebsiteDataStore.remove(forIdentifier:old.store) { error in
                if error != nil {
                    WKWebsiteDataStore(forIdentifier:old.store).removeData(ofTypes:types,modifiedSince:.distantPast) {}
                }
            }
        }
    }
}
