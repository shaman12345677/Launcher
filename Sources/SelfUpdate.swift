import AppKit
import Foundation

@MainActor
enum SelfUpdate {
    static let repo = "shaman12345677/Launcher"
    private static var busy = false

    static func currentVersion() -> String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    static func check(interactive: Bool) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            let lookup = await GitHub.latest(repo: repo)
            switch lookup {
            case .release(let release):
                guard let assetURL = release.assetURL,
                      VersionCompare.compare(currentVersion(), release.tag) == .orderedAscending
                else {
                    if interactive {
                        alert(title: "Aktualizace", text: "Máš nejnovější verzi \(currentVersion()).")
                    }
                    return
                }
                let install = confirm(
                    title: "Dostupná aktualizace",
                    text: "Je dostupná verze \(release.tag). Stáhnout a nainstalovat?"
                )
                if install {
                    do {
                        try await apply(assetURL)
                    } catch {
                        alert(title: "Chyba aktualizace", text: error.localizedDescription)
                    }
                }
            case .none, .unavailable:
                if interactive {
                    alert(title: "Aktualizace", text: "Aktualizaci se nepodařilo zkontrolovat.")
                }
            }
        }
    }

    private static func apply(_ asset: URL) async throws {
        var request = URLRequest(url: asset)
        request.setValue("samek-launcher", forHTTPHeaderField: "User-Agent")
        let (file, response) = try await URLSession.shared.download(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else { throw UpdateFailure.message("Stažení selhalo (\(code)).") }

        let work = FileManager.default.temporaryDirectory
            .appendingPathComponent("seznam-aplikaci-update-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        let package = work.appendingPathComponent(asset.lastPathComponent)
        try FileManager.default.moveItem(at: file, to: package)
        let source = try unpackedApp(package, work: work)
        try launchReplacer(source: source, target: Bundle.main.bundleURL)
        NSApp.terminate(nil)
    }

    private static func unpackedApp(_ package: URL, work: URL) throws -> URL {
        if package.pathExtension.lowercased() == "zip" {
            let dest = work.appendingPathComponent("unzipped", isDirectory: true)
            try FileManager.default.createDirectory(at: dest, withIntermediateDirectories: true)
            try run("/usr/bin/ditto", ["-xk", package.path, dest.path])
            guard let app = findApp(in: dest) else { throw UpdateFailure.message("V zipu není aplikace.") }
            return app
        }
        let mount = work.appendingPathComponent("mnt", isDirectory: true)
        try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: true)
        try run("/usr/bin/hdiutil", ["attach", package.path, "-nobrowse", "-readonly", "-mountpoint", mount.path])
        guard let app = findApp(in: mount) else { throw UpdateFailure.message("V balíčku není aplikace.") }
        let copy = work.appendingPathComponent(app.lastPathComponent)
        try run("/usr/bin/ditto", [app.path, copy.path])
        _ = try? run("/usr/bin/hdiutil", ["detach", mount.path])
        return copy
    }

    private static func findApp(in directory: URL) -> URL? {
        guard let items = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: nil
        ) else { return nil }
        if let app = items.first(where: { $0.pathExtension == "app" }) { return app }
        for item in items {
            if let nested = findApp(in: item) { return nested }
        }
        return nil
    }

    private static func launchReplacer(source: URL, target: URL) throws {
        let script = FileManager.default.temporaryDirectory
            .appendingPathComponent("seznam-aplikaci-update-\(UUID().uuidString).sh")
        let body = """
        #!/bin/bash
        PID="$1"
        SRC="$2"
        DST="$3"
        while kill -0 "$PID" 2>/dev/null; do
          sleep 0.4
        done
        sleep 0.8
        rm -rf "$DST"
        ditto "$SRC" "$DST"
        open "$DST"
        """
        try body.write(to: script, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
        let shell = Process()
        shell.executableURL = URL(fileURLWithPath: "/bin/bash")
        shell.arguments = [
            "-c",
            "nohup /bin/bash \"\(script.path)\" \(ProcessInfo.processInfo.processIdentifier) \"\(source.path)\" \"\(target.path)\" >/tmp/seznam-aplikaci-update.log 2>&1 &",
        ]
        try shell.run()
        shell.waitUntilExit()
    }

    @discardableResult
    private static func run(_ launch: String, _ arguments: [String]) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: launch)
        process.arguments = arguments
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        try process.run()
        process.waitUntilExit()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        let output = String(data: data, encoding: .utf8) ?? ""
        guard process.terminationStatus == 0 else {
            throw UpdateFailure.message(output.isEmpty ? "Příkaz selhal." : output)
        }
        return output
    }

    private static func alert(title: String, text: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }

    private static func confirm(title: String, text: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: "Stáhnout")
        alert.addButton(withTitle: "Později")
        return alert.runModal() == .alertFirstButtonReturn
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
