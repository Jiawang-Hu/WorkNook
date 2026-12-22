import CryptoKit
import Darwin
import Foundation

enum CoreRoute {
    static func interface(to address: UInt32 = 0x01010101) -> String? {
        let index = routeIndexForIPv4(address)
        var name = [CChar](repeating: 0, count: Int(IF_NAMESIZE))
        guard index != 0, if_indextoname(index, &name) != nil else { return nil }
        return String(cString: name)
    }
}

// Used on the service's serial queue. Cache only a successful local -t, never
// a route, relay selection, DNS answer or exit. The policy runs on every request.
final class CorePreflight {
    struct Asset: Equatable {
        let path: String
        let device: dev_t
        let inode: ino_t
        let size: off_t
        let modified, changed: Int
        let modifiedNS, changedNS: Int

        init?(_ path: String) {
            var info = stat()
            guard lstat(path, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { return nil }
            self.path = path
            device = info.st_dev
            inode = info.st_ino
            size = info.st_size
            modified = info.st_mtimespec.tv_sec
            modifiedNS = info.st_mtimespec.tv_nsec
            changed = info.st_ctimespec.tv_sec
            changedNS = info.st_ctimespec.tv_nsec
        }
    }

    private struct Identity: Equatable {
        let owner: pid_t
        let digest: SHA256.Digest
        let assets: [Asset]
    }

    private var last: Identity?

    private func identity(_ config: [String: Any], _ owner: pid_t, _ assets: [String]) -> Identity? {
        let files = assets.compactMap(Asset.init)
        guard owner > 0, !files.isEmpty, files.count == assets.count,
              let data = try? JSONSerialization.data(withJSONObject: config, options: [.sortedKeys]) else { return nil }
        return Identity(owner: owner, digest: SHA256.hash(data: data), assets: files)
    }

    func matches(_ config: [String: Any], owner: pid_t, assets: [String]) -> Bool {
        guard let last else { return false }
        return last == identity(config, owner, assets)
    }

    func validate(_ config: [String: Any], owner: pid_t, assets: [String], check: () throws -> Void) throws {
        let key = identity(config, owner, assets)
        if let key, key == last { return }
        last = nil
        try check()
        if let key, key == identity(config, owner, assets) { last = key }
    }
}

// Only expand after restrictedConfiguration has validated a single requested
// relay and every node. No upstream groups, automatic health checks or DIRECT.
enum CoreRelays {
    static func selected(_ config: [String: Any]) -> String? {
        let groups = config["proxy-groups"] as? [[String: Any]]
        return (groups?.first?["proxies"] as? [String])?.first
    }

    static func expanded(_ config: [String: Any], first: String? = nil) -> [String: Any] {
        guard let selected = selected(config),
              var groups = config["proxy-groups"] as? [[String: Any]],
              let nodes = config["proxies"] as? [[String: Any]] else { return config }
        let names = nodes.compactMap { $0["name"] as? String }.filter { $0 != "静态IP出口" }
        let primary = first ?? selected
        guard names.contains(primary), names.contains(selected) else { return config }
        groups[0]["proxies"] = [primary] + names.filter { $0 != primary }
        var expanded = config
        expanded["proxy-groups"] = groups
        return expanded
    }
}

// Owned only by the service queue. A standby has no user configuration and
// never counts as the session child. The private socket is its only listener.
final class CoreStandby {
    private var pid: pid_t = 0
    private var owner: pid_t = 0
    private var assets = [CorePreflight.Asset]()
    private var started = DispatchTime.now()
    private var expires = DispatchTime.now()
    private var file: URL?
    private var socket: URL?

    static func configuration(socket: String, secret: String) -> [String: Any] {
        ["external-controller-unix": socket, "secret": secret,
         "mode": "rule", "log-level": "silent", "allow-lan": false,
         "port": 0, "mixed-port": 0, "socks-port": 0, "redir-port": 0, "tproxy-port": 0,
         "tun": ["enable": false], "dns": ["enable": false],
         "geodata-mode": false, "geo-auto-update": false,
         "profile": ["store-selected": false, "store-fake-ip": false],
         "proxies": [], "proxy-groups": [],
         "rules": ["GEOSITE,cn,REJECT", "GEOIP,CN,REJECT", "MATCH,REJECT"]]
    }

    private func removeFile() {
        if let file { try? FileManager.default.removeItem(at: file) }
        file = nil
    }

    func stop() {
        if pid > 0 { NetworkService.stopCore(pid); pid = 0 }
        if let socket { try? FileManager.default.removeItem(at: socket) }
        socket = nil
        removeFile()
    }

    func refresh(now: DispatchTime = .now()) {
        guard pid > 0 else { return }
        var status: Int32 = 0
        let result = waitpid(pid, &status, WNOHANG)
        if result == pid || (result == -1 && errno == ECHILD) {
            pid = 0
            stop()
        } else if kill(owner, 0) != 0 || now >= expires {
            stop()
        } else if file != nil, let socket, FileManager.default.fileExists(atPath: socket.path) {
            removeFile()
        }
    }

    private func reusable(_ client: pid_t, _ paths: [String]) -> Bool {
        refresh()
        return pid > 0 && owner == client && paths.count == assets.count &&
            paths.compactMap(CorePreflight.Asset.init) == assets
    }

    func prepare(owner client: pid_t, assets paths: [String], write: () throws -> URL,
                 spawn: (URL) throws -> pid_t) throws {
        if reusable(client, paths) {
            expires = .now() + .seconds(90)
            return
        }
        stop()
        let path = try write()
        file = path
        defer { if pid == 0 { removeFile() } }
        // A terminated core can leave its socket behind. Do not mistake
        // that for startup of the new child and unlink its input too early.
        let control = path.deletingLastPathComponent().appendingPathComponent("controller.sock")
        if FileManager.default.fileExists(atPath: control.path) { try FileManager.default.removeItem(at: control) }
        assets = paths.compactMap(CorePreflight.Asset.init)
        guard client > 0, !assets.isEmpty, assets.count == paths.count else { return }
        owner = client
        started = .now()
        expires = started + .seconds(90)
        pid = try spawn(path)
        socket = control
    }

    // On a miss or failed reload the caller starts normally, after checking
    // for conflicting routes again. Never hand back a partially applied core.
    func activate(owner client: pid_t, assets paths: [String], cold: Bool = false,
                  load: () throws -> Void) -> pid_t? {
        defer { stop() }
        guard !cold, reusable(client, paths), let socket else { return nil }
        // Cold preflight and the click can overlap. Wait only for the unused
        // part of the startup allowance, never another full wait on a click.
        while !FileManager.default.fileExists(atPath: socket.path) {
            guard DispatchTime.now() < started + .milliseconds(250) else { return nil }
            Thread.sleep(forTimeInterval: 0.005)
        }
        do { try load() } catch { return nil }
        self.socket = nil
        let promoted = pid
        pid = 0
        return promoted
    }
}
