import AppKit
import Foundation

@MainActor
enum SelfUpdate {
    static let repo = "shaman12345677/Launcher"
    static let bundleID = "cz.samekt.launcher"
    private static var busy = false

    static func currentVersion() -> String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    static func lookForUpdate(
        interactive: Bool,
        offer: @escaping @MainActor ((version: String, asset: URL, sha512: String?)?) -> Void
    ) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            let lookup = await GitHub.latest(repo: repo)
            switch lookup {
            case .release(let release):
                guard let assetURL = release.assetURL,
                      DownloadSecurity.isAllowedDownloadURL(assetURL),
                      VersionCompare.compare(currentVersion(), release.tag) == .orderedAscending
                else {
                    offer(nil)
                    if interactive {
                        alert(title: "Aktualizace", text: "Máš nejnovější verzi \(currentVersion()).")
                    }
                    return
                }
                offer((pretty(release.tag), assetURL, release.assetSHA512))
            case .none:
                if interactive {
                    alert(title: "Aktualizace", text: "Aktualizaci se nepodařilo zkontrolovat.")
                }
            case .unavailable(let reason):
                if interactive {
                    alert(title: "Aktualizace", text: reason)
                }
            }
        }
    }

    static func install(
        _ asset: URL,
        sha512: String? = nil,
        progress: @escaping @Sendable (Int64, Int64) -> Void
    ) async throws {
        try DownloadSecurity.requireAllowedDownloadURL(asset)
        let work = FileManager.default.temporaryDirectory
            .appendingPathComponent("seznam-aplikaci-update-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        let package = work.appendingPathComponent(try DownloadSecurity.safePackageFileName(from: asset))
        try await DownloadProgress.save(asset, to: package, progress: progress)
        if let sha512 {
            try DownloadSecurity.requireSHA512(of: package, expectedBase64: sha512)
        }

        let source = try unpackedApp(package, work: work)
        try DownloadSecurity.requireBundleID(source, expected: bundleID)
        let currentTeam = DownloadSecurity.teamIdentifier(of: Bundle.main.bundleURL)
        try DownloadSecurity.requireCodeSignature(source, expectedTeamID: currentTeam)

        let target = Bundle.main.bundleURL.resolvingSymlinksInPath()
        guard target.pathExtension == "app" else {
            throw UpdateFailure.message("Cíl aktualizace není aplikace.")
        }
        try launchReplacer(source: source, target: target)
        NSApp.terminate(nil)
    }

    static func reportFailure(_ text: String) {
        alert(title: "Chyba aktualizace", text: text)
    }

    private static func pretty(_ tag: String) -> String {
        var text = tag
        if text.first?.lowercased() == "v" { text.removeFirst() }
        return text
    }

    private static func unpackedApp(_ package: URL, work: URL) throws -> URL {
        if package.pathExtension.lowercased() == "zip" {
            let dest = work.appendingPathComponent("unzipped", isDirectory: true)
            try FileManager.default.createDirectory(at: dest, withIntermediateDirectories: true)
            try run("/usr/bin/ditto", ["-xk", package.path, dest.path])
            try DownloadSecurity.assertSafeExtraction(root: dest)
            return try findApp(in: dest, expectedBundleID: bundleID)
        }
        let mount = work.appendingPathComponent("mnt", isDirectory: true)
        try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: true)
        try run("/usr/bin/hdiutil", ["attach", package.path, "-nobrowse", "-readonly", "-mountpoint", mount.path])
        defer { _ = try? run("/usr/bin/hdiutil", ["detach", mount.path]) }
        let app = try findApp(in: mount, expectedBundleID: bundleID)
        let copy = work.appendingPathComponent(app.lastPathComponent)
        try run("/usr/bin/ditto", [app.path, copy.path])
        return copy
    }

    private static func findApp(in directory: URL, expectedBundleID: String) throws -> URL {
        guard let enumerator = FileManager.default.enumerator(
            at: directory,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            throw UpdateFailure.message("V balíčku není aplikace.")
        }
        var matches: [(url: URL, depth: Int)] = []
        for case let url as URL in enumerator {
            guard url.pathExtension == "app" else { continue }
            enumerator.skipDescendants()
            guard let id = try? DownloadSecurity.readBundleID(at: url), id == expectedBundleID else { continue }
            matches.append((url, url.pathComponents.count))
        }
        guard let best = matches.min(by: { $0.depth < $1.depth }) else {
            throw UpdateFailure.message("V balíčku není launcher s očekávaným Bundle ID.")
        }
        let sameDepth = matches.filter { $0.depth == best.depth }
        guard sameDepth.count == 1 else {
            throw UpdateFailure.message("V balíčku je víc kopií launcheru.")
        }
        return best.url
    }

    private static func launchReplacer(source: URL, target: URL) throws {
        let script = FileManager.default.temporaryDirectory
            .appendingPathComponent("seznam-aplikaci-update-\(UUID().uuidString).sh")
        let body = """
        #!/bin/bash
        set -euo pipefail
        PID="$1"
        SRC="$2"
        DST="$3"
        while kill -0 "$PID" 2>/dev/null; do
          sleep 0.4
        done
        sleep 0.8
        rm -rf -- "$DST"
        /usr/bin/ditto "$SRC" "$DST"
        /usr/bin/open "$DST"
        """
        try body.write(to: script, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)

        let logURL = URL(fileURLWithPath: "/tmp/seznam-aplikaci-update.log")
        FileManager.default.createFile(atPath: logURL.path, contents: nil)
        let log = try FileHandle(forWritingTo: logURL)

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/nohup")
        process.arguments = [
            "/bin/bash",
            script.path,
            String(ProcessInfo.processInfo.processIdentifier),
            source.path,
            target.path,
        ]
        process.standardOutput = log
        process.standardError = log
        try process.run()
    }

    @discardableResult
    private static func run(_ launch: String, _ arguments: [String]) throws -> String {
        try DownloadSecurity.runCapture(launch, arguments)
    }

    private static func alert(title: String, text: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }

}

private enum UpdateFailure: LocalizedError {
    case message(String)
    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        }
    }
}
