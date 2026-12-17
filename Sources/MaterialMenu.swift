import AppKit

// A standalone AppKit popup keeps tracking the pointer even when another
// application is key. It never enters WKWebView's default menu delegate.
@MainActor
final class MaterialMenu: NSObject, NSMenuDelegate {
    enum Action {
        case open, reveal, delete, openWith(URL?), store
    }

    let menu = NSMenu()
    private(set) var choice:Action?
    private let urls:[URL]

    init(urls:[URL]) {
        self.urls = urls
        super.init()
        menu.autoenablesItems = false
        let open = add("打开",.open,icon:"arrow.up.forward.square")
        let apps = menu.addItem(withTitle:"打开方式",action:nil,keyEquivalent:"")
        let submenu = NSMenu(title:apps.title)
        submenu.delegate = self
        apps.submenu = submenu
        let reveal = add("在访达中显示",.reveal,icon:"folder")
        for item in [open,apps,reveal] { item.isEnabled = !urls.isEmpty }
        menu.addItem(.separator())
        add("删除",.delete,icon:"trash")
    }

    @discardableResult
    private func add(_ title:String, _ action:Action, icon:String? = nil, to parent:NSMenu? = nil) -> NSMenuItem {
        let item = (parent ?? menu).addItem(withTitle:title,action:#selector(choose(_:)),keyEquivalent:"")
        item.target = self
        item.representedObject = action
        if let icon { item.image = NSImage(systemSymbolName:icon,accessibilityDescription:nil) }
        return item
    }

    @objc private func choose(_ item:NSMenuItem) {
        choice = item.representedObject as? Action
    }

    // Populate on first hover. Offer only applications registered for every
    // selected item, with the common default first. Keep the OS's preferred
    // installation if Launch Services returns more than one copy of an app.
    func menuNeedsUpdate(_ submenu:NSMenu) {
        guard submenu.items.isEmpty, let first = urls.first else { return }
        let workspace = NSWorkspace.shared
        var preferred = workspace.urlForApplication(toOpen:first)
        var candidates = workspace.urlsForApplications(toOpen:first)
        if let preferred { candidates.insert(preferred,at:0) }
        for url in urls.dropFirst() {
            let other = workspace.urlForApplication(toOpen:url)
            if preferred != other { preferred = nil }
            var supported = Set(workspace.urlsForApplications(toOpen:url))
            if let other { supported.insert(other) }
            candidates.removeAll { !supported.contains($0) }
            if candidates.isEmpty { break }
        }
        var seen = Set<String>()
        var applications:[(url:URL,name:String)] = []
        for url in candidates {
            let name = FileManager.default.displayName(atPath:url.path)
            let key = Bundle(url:url)?.bundleIdentifier ?? name
            if seen.insert(key).inserted { applications.append((url,name)) }
        }
        applications.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        func appendApp(_ url:URL, _ name:String, isDefault:Bool) {
            let title = name + (isDefault ? "（默认）" : "")
            let item = add(title,.openWith(url),to:submenu)
            let icon = workspace.icon(forFile:url.path)
            icon.size = NSSize(width:16,height:16)
            item.image = icon
            if isDefault {
                let label = NSMutableAttributedString(string:name)
                label.append(NSAttributedString(string:"（默认）",attributes:[.foregroundColor:NSColor.secondaryLabelColor]))
                item.attributedTitle = label
            }
        }
        if let preferred, let index = applications.firstIndex(where:{ $0.url == preferred }) {
            let app = applications.remove(at:index)
            appendApp(app.url,app.name,isDefault:true)
            submenu.addItem(.separator())
        }
        for app in applications { appendApp(app.url,app.name,isDefault:false) }
        if !applications.isEmpty { submenu.addItem(.separator()) }
        if !first.hasDirectoryPath && !first.pathExtension.isEmpty {
            add("App Store…",.store,to:submenu)
        }
        add("其他…",.openWith(nil),to:submenu)
    }
}
