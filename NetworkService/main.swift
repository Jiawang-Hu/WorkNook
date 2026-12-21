import Foundation
import CryptoKit
import Darwin

private typealias Service = NetworkInstallation

private enum Failure: Error { case invalid }
private func checked(_ condition: Bool) throws {
    if !condition { throw Failure.invalid }
}

private func command(_ path: String, _ arguments: [String]) throws {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: path)
    task.arguments = arguments
    task.environment = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "HOME":"/var/root", "LANG":"C"]
    task.standardInput = FileHandle.nullDevice
    task.standardOutput = FileHandle.nullDevice
    task.standardError = FileHandle.nullDevice
    try task.run()
    task.waitUntilExit()
    try checked(task.terminationStatus == 0)
}

private func trustedDirectory(_ path: String) throws {
    var info = stat()
    try checked(lstat(path, &info) == 0 && info.st_uid == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_mode & 0o022 == 0)
}

// Only the explicit installer runs from the bundle. launchd runs a verified,
// root-owned snapshot, never an executable path supplied over XPC.
private func install(uid: uid_t, bin: URL) throws {
    let files = FileManager.default
    let resources = bin.deletingLastPathComponent().appendingPathComponent("Resources")
    for folder in ["/Library", "/Library/PrivilegedHelperTools", "/Library/LaunchDaemons"] {
        try trustedDirectory(folder)
    }
    let staging = Service.root + "." + UUID().uuidString
    try checked(mkdir(staging, 0o700) == 0)
    defer { try? files.removeItem(atPath: staging) }
    try checked(mkdir(staging + "/geodata", 0o755) == 0)
    for (name,id) in [("WorkNookNetwork", Service.label), ("WorkNookStaticExit","WorkNookStaticExit")] {
        let dest = staging + "/" + name
        try command("/usr/bin/install", ["-o","root","-g","wheel","-m","755",bin.appendingPathComponent(name).path,dest])
        try command("/usr/bin/codesign", ["--verify","--strict","-R=" + NookSigning.requirement(id),dest])
    }
    for (name,hash) in networkAssets {
        let dest = staging + "/" + name
        try command("/usr/bin/install", ["-o","root","-g","wheel","-m",name == "mihomo" ? "755" : "644",resources.appendingPathComponent(name).path,dest])
        let data = try Data(contentsOf: URL(fileURLWithPath: dest), options: .mappedIfSafe)
        try checked(SHA256.hash(data: data).map { String(format:"%02x",$0) }.joined() == hash)
    }
    let config: [String:Any] = [
        "Label":Service.label, "ProgramArguments":[Service.helper, "serve", String(uid), Service.version],
        "MachServices":[Service.label:true], "ProcessType":"Background",
        "KeepAlive":true, "Umask":63, "ExitTimeOut":20, "AbandonProcessGroup":false
    ]
    let bytes = try PropertyListSerialization.data(fromPropertyList: config, format:.xml, options:0)
    let backup = staging + ".previous"
    let oldPlist = try? Data(contentsOf: URL(fileURLWithPath:Service.plist))
    let previous = files.fileExists(atPath:Service.root)
    if previous { try trustedDirectory(Service.root) }
    let job = "system/" + Service.label
    if (try? command("/bin/launchctl", ["print",job])) != nil {
        try command("/bin/launchctl",["bootout",job])
    }
    if previous { try files.moveItem(atPath:Service.root,toPath:backup) }
    do {
        try files.moveItem(atPath:staging,toPath:Service.root)
        try checked(chmod(Service.root,0o755) == 0)
        try bytes.write(to:URL(fileURLWithPath:Service.plist),options:.atomic)
        try checked(chmod(Service.plist,0o644) == 0)
        try command("/bin/launchctl",["bootstrap","system",Service.plist])
    } catch {
        try? files.removeItem(atPath:Service.root)
        if previous { try? files.moveItem(atPath:backup,toPath:Service.root) }
        if let oldPlist {
            try? oldPlist.write(to:URL(fileURLWithPath:Service.plist),options:.atomic)
            try? command("/bin/launchctl",["bootstrap","system",Service.plist])
        } else {
            try? files.removeItem(atPath:Service.plist)
        }
        throw error
    }
    if previous { try? files.removeItem(atPath:backup) }
}

final class NetworkListener: NSObject, NSXPCListenerDelegate, WorkNookNetworkProtocol {
    private let uid: uid_t
    private let queue = DispatchQueue(label:"network.operations")
    init(uid:uid_t) { self.uid = uid }

    func listener(_ listener:NSXPCListener, shouldAcceptNewConnection connection:NSXPCConnection) -> Bool {
        guard connection.effectiveUserIdentifier == uid else { return false }
        connection.setCodeSigningRequirement(NookSigning.requirement(NookSigning.client))
        connection.exportedInterface = NSXPCInterface(with:WorkNookNetworkProtocol.self)
        connection.exportedObject = self
        connection.resume()
        return true
    }

    func perform(_ request: Data, reply: @escaping (String) -> Void) {
        guard request.count <= 8192, let payload = try? JSONSerialization.jsonObject(with:request) as? [String:Any] else {
            reply("网络服务请求无效。"); return
        }
        queue.async {
            do {
                switch payload["operation"] as? String {
                case "status": break
                case "timezone":
                    guard let zone = payload["zone"] as? String, zone.utf8.count <= 100,
                          zone.range(of: #"^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,3}$"#, options:.regularExpression) != nil,
                          TimeZone(identifier:zone) != nil else { throw Failure.invalid }
                    try command("/usr/sbin/systemsetup",["-settimezone", zone])
                case "tunnel":
                    guard var session = payload["session"] as? [String:Any] else { throw Failure.invalid }
                    session["core"] = Service.root + "/mihomo"
                    let handoff = try JSONSerialization.data(withJSONObject:session)
                    let task = Process(), input = Pipe()
                    task.executableURL = URL(fileURLWithPath:Service.worker)
                    task.arguments = ["-system-worker","-"]
                    task.environment = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin","HOME":"/var/root"]
                    task.standardInput = input
                    task.standardOutput = FileHandle.nullDevice
                    task.standardError = FileHandle.nullDevice
                    try task.run()
                    try input.fileHandleForWriting.write(contentsOf:handoff)
                    try input.fileHandleForWriting.close()
                default: throw Failure.invalid
                }
                reply("")
            } catch { reply("网络服务无法完成操作，请检查系统设置或修复网络服务。") }
        }
    }
}

let arguments = CommandLine.arguments
guard geteuid() == 0, arguments.count >= 3, let uid = uid_t(arguments[2]), uid > 0 else { exit(64) }
#if !TESTING
if arguments[1] == "install", arguments.count == 4, arguments[3].hasPrefix("/") {
    do { try install(uid:uid,bin:URL(fileURLWithPath:arguments[3],isDirectory:true)); exit(0) } catch { exit(1) }
}
#endif
guard arguments[1] == "serve", arguments.last == NetworkInstallation.version else { exit(64) }
let delegate = NetworkListener(uid:uid)
let listener = NSXPCListener(machServiceName:NetworkInstallation.label)
listener.delegate = delegate
listener.resume()
dispatchMain()
