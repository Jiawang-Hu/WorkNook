import Foundation
import Darwin

// Run only against the private socket created by static_exit_macos.py.
// Never initialize a network service, install a helper or apply a TUN configuration.
@main
struct ControllerChecks {
    // Pass the same serialized request that the bundled worker sent to the
    // service through the real policy, without registering an XPC listener.
    static func validateDelayRequest() throws {
        let input = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! [String: Any]
        let request = input["request"] as! [String: Any]
        let active = try restrictedConfiguration(input["config"] as! [String: Any])
        do {
            let names = try validatedNodeDelayNames(request, active: active)
            FileHandle.standardOutput.write(jsonData(["ok": true, "names": names]))
        } catch {
            FileHandle.standardOutput.write(jsonData(["ok": false, "error": error.localizedDescription]))
        }
    }

    static func testPreparation() throws {
        precondition(CoreRoute.interface(to: 0x7f000001) == "lo0")
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("asset")
        try Data([1]).write(to: file)
        let preflight = CorePreflight()
        var checks = 0
        func run(_ config: [String: Any], owner: pid_t = 1, reject: Bool = false) throws {
            try preflight.validate(config, owner: owner, assets: [file.path]) {
                checks += 1
                if reject { throw NetworkFailure.message("fixture") }
            }
        }
        let route: [String: Any] = ["rules": ["A", "B"], "password": "fixture"]
        try run(route)
        try run(["password": "fixture", "rules": ["A", "B"]])
        precondition(checks == 1)
        try run(route, owner: 2)
        try run(["rules": ["A", "B"], "password": "changed"], owner: 2)
        try run(["rules": ["B", "A"], "password": "changed"], owner: 2)
        precondition(checks == 4)
        do {
            try run(route, reject: true)
            preconditionFailure("invalid candidate reused")
        } catch NetworkFailure.message("fixture") {}
        try run(route)
        precondition(checks == 6)
        try Data([2]).write(to: file, options: .atomic)
        try run(route)
        try FileManager.default.removeItem(at: file)
        try run(route)
        try run(route)
        precondition(checks == 9)
    }

    // Use the real packaged core with a private socket. Both the cold and
    // promoted configurations keep TUN, DNS and all inbound ports disabled.
    static func testStandby(_ resources: URL) throws {
        let manager = FileManager.default
        let dir = URL(fileURLWithPath: "/tmp/wn-" + UUID().uuidString)
        try manager.copyItem(at: resources.appendingPathComponent("geodata"), to: dir)
        try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: dir.path)
        defer { try? manager.removeItem(at: dir) }
        let core = resources.appendingPathComponent("mihomo").path
        let assets = [core, dir.appendingPathComponent("Country.mmdb").path, dir.appendingPathComponent("geosite.dat").path]
        let socket = dir.appendingPathComponent("controller.sock").path
        let secret = UUID().uuidString
        let controller = CoreController(socket: socket, secret: secret)!
        let idle = CoreStandby.configuration(socket: socket, secret: secret)
        precondition((idle["dns"] as? [String: Bool])?["enable"] == false)
        precondition((idle["proxies"] as? [Any])?.isEmpty == true)
        let path = dir.appendingPathComponent("standby.json")
        func write() throws -> URL {
            try jsonData(idle).write(to: path)
            return path
        }
        func spawn(_ config: URL) -> pid_t {
            var pid: pid_t = 0
            var args: [UnsafeMutablePointer<CChar>?] = [core, "-d", dir.path, "-f", config.path].map { value in value.withCString { strdup($0) } }
            args.append(nil)
            defer { for arg in args { free(arg) } }
            var actions: posix_spawn_file_actions_t?
            posix_spawn_file_actions_init(&actions)
            defer { posix_spawn_file_actions_destroy(&actions) }
            posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, "/dev/null", O_WRONLY, 0)
            guard posix_spawn(&pid, core, &actions, nil, args, environ) == 0 else { preconditionFailure() }
            return pid
        }
        func read(_ route: String) throws -> [String: Any] {
            try JSONSerialization.jsonObject(with: controller.request(route, timeout: 1)) as! [String: Any]
        }
        func ready() throws {
            let deadline = DispatchTime.now() + .seconds(3)
            while DispatchTime.now() < deadline {
                if let cfg = try? read("/configs") {
                    for port in ["port", "mixed-port", "socks-port", "redir-port", "tproxy-port"] {
                        precondition(cfg[port] as? Int == 0)
                    }
                    precondition((cfg["tun"] as? [String: Any])?["enable"] as? Bool == false)
                    return
                }
                Thread.sleep(forTimeInterval: 0.002)
            }
            throw NetworkFailure.message("模拟内核未启动。")
        }
        let names = ["中转 A", "中转 / B"]
        let relay = "静态IP机场中转"
        var config = idle
        config["proxies"] = names.map { ["type": "socks5", "name": $0, "server": "127.0.0.1", "port": 1080] as [String: Any] }
        func selected(_ name: String) -> [String: Any] {
            var candidate = config
            candidate["proxy-groups"] = [["name": relay, "type": "select", "proxies": [name]]]
            return candidate
        }
        let initial = CoreRelays.expanded(selected(names[1]))
        let preflight = CorePreflight()
        try preflight.validate(initial, owner: getpid(), assets: assets) {}
        let switched = CoreRelays.expanded(selected(names[0]), first: names[1])
        precondition(preflight.matches(switched, owner: getpid(), assets: assets))
        var changed = switched
        changed["rules"] = ["MATCH,REJECT"]
        precondition(!preflight.matches(changed, owner: getpid(), assets: assets))
        let candidate = dir.appendingPathComponent("candidate.json")
        try jsonData(initial).write(to: candidate)
        let body = String(decoding: jsonData(["path": candidate.path]), as: UTF8.self)
        func verify(_ name: String) throws {
            let proxies = try read("/proxies")["proxies"] as! [String: Any]
            precondition((proxies[relay] as? [String: Any])?["now"] as? String == name)
        }
        let standby = CoreStandby()
        defer { standby.stop() }
        for failure in ["owner", "asset", "reload", "stop", "exit", "expiry", "cold"] {
            var pid: pid_t = 0
            try standby.prepare(owner: getpid(), assets: assets, write: write) { url in
                pid = spawn(url)
                return pid
            }
            try ready()
            if failure == "stop" { standby.stop() }
            if failure == "expiry" { standby.refresh(now: .now() + .seconds(91)) }
            if failure == "exit" {
                kill(pid, SIGTERM)
                var status: Int32 = 0
                precondition(waitpid(pid, &status, 0) == pid)
                standby.refresh()
            }
            let result = standby.activate(owner: failure == "owner" ? 1 : getpid(),
                                          assets: failure == "asset" ? [core] : assets, cold: failure == "cold") {
                precondition(failure == "reload")
                throw NetworkFailure.message("fixture")
            }
            precondition(result == nil && !manager.fileExists(atPath: path.path) && !manager.fileExists(atPath: socket))
            precondition(waitpid(pid, nil, WNOHANG) == -1 && errno == ECHILD)
        }
        func elapsed(_ start: DispatchTime) -> Double {
            Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1e6
        }
        var cold = [Double](), warm = [Double](), switches = [Double]()
        for _ in 0..<5 {
            let start = DispatchTime.now()
            let fresh = spawn(candidate)
            do {
                defer { NetworkService.stopCore(fresh) }
                try ready()
                try verify(names[1])
                cold.append(elapsed(start))
            }
            try standby.prepare(owner: getpid(), assets: assets, write: write, spawn: spawn)
            try standby.prepare(owner: getpid(), assets: assets, write: write, spawn: { _ in preconditionFailure() })
            try ready()
            let empty = try read("/proxies")["proxies"] as! [String: Any]
            precondition(empty[relay] == nil && empty[names[0]] == nil)
            let promotion = DispatchTime.now()
            let promoted = standby.activate(owner: getpid(), assets: assets) {
                _ = try controller.request("/configs?force=true", method: "PUT", body: body, timeout: 2)
            }
            guard let promoted else { throw NetworkFailure.message("未复用待机内核。") }
            defer { NetworkService.stopCore(promoted) }
            try ready()
            try verify(names[1])
            warm.append(elapsed(promotion))
            let selection = DispatchTime.now()
            try controller.selectRelay(names[0])
            try verify(names[0])
            switches.append(elapsed(selection))
            try controller.selectRelay(names[1])
            try verify(names[1])
        }
        print(String(format: "Local core, TUN off, 5 medians (ms): cold %.2f, warm %.2f, selector %.2f",
                     cold.sorted()[2], warm.sorted()[2], switches.sorted()[2]))
    }

    static func main() throws {
        if CommandLine.arguments[1] == "--idle-fixture" {
            let idle = CoreStandby.configuration(socket: CommandLine.arguments[2], secret: "fixture")
            FileHandle.standardOutput.write(jsonData(idle))
            return
        }
        if CommandLine.arguments[1] == "--standby" {
            try testStandby(URL(fileURLWithPath: CommandLine.arguments[2]))
            return
        }
        if CommandLine.arguments[1] == "--delay-policy" {
            try validateDelayRequest()
            return
        }
        try testPreparation()
        let relay = "静态IP机场中转", exit = "静态IP出口"
        let route: [String: Any] = ["rules": ["MATCH," + relay], "proxy-groups": [["proxies": ["A"]]]]
        precondition(NetworkService.matchesSelection(route, [relay: ["now": "A"]]))
        precondition(!NetworkService.matchesSelection(route, [relay: ["now": "B"]]))
        let direct: [String: Any] = ["rules": ["MATCH," + exit], "proxy-groups": []]
        precondition(NetworkService.matchesSelection(direct, [exit: [:] as [String: Any]]))
        precondition(!NetworkService.matchesSelection(direct, [:]))

        var pid: pid_t = 0
        let args = [strdup("/bin/sleep"), strdup("10"), nil]
        defer { args.forEach { free($0) } }
        precondition(posix_spawn(&pid, "/bin/sleep", nil, nil, args, environ) == 0)
        NetworkService.stopCore(pid)
        precondition(waitpid(pid, nil, WNOHANG) == -1 && errno == ECHILD)

        let controller = CoreController(socket: CommandLine.arguments[1], secret: "fixture")!
        let config = try controller.request("/configs", timeout: 1)
        precondition(String(decoding: config, as: UTF8.self) == "{}")
        _ = try controller.request("/configs?force=true", method: "PUT", body: #"{"path":"fixture"}"#, timeout: 1)
        _ = try controller.request("/connections", method: "DELETE", timeout: 1)
        let names = try JSONDecoder().decode([String].self, from: FileHandle.standardInput.readDataToEndOfFile())
        let batch = NodeDelayBatch(count: names.count)
        let start = DispatchTime.now()
        let rows = controller.delays(names, batch: batch)
        let elapsed = Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1e6
        let cancelled = NodeDelayBatch(count: 2)
        DispatchQueue.global().async {
            let deadline = DispatchTime.now() + .seconds(2)
            while DispatchTime.now() < deadline {
                let preview = cancelled.snapshot()
                if let rows = preview["results"] as? [[String: Any]], !rows.isEmpty {
                    precondition(preview["pending"] as? Bool == true && rows.count == 1)
                    precondition(rows.first?["name"] as? String == "fast" && rows.first?["delay_ms"] as? Int == 41)
                    cancelled.progress.cancel()
                    return
                }
                Thread.sleep(forTimeInterval: 0.01)
            }
            preconditionFailure("Online probe did not publish the fast node while the other node was pending")
        }
        let stopped = controller.delays(["fast", "cancel"], batch: cancelled)
        precondition(stopped.last?["status"] as? String == "error")
        FileHandle.standardOutput.write(jsonData(["rows": rows, "elapsed": elapsed]))
    }
}
