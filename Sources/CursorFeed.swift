import AppKit
import Foundation

enum CursorState: Equatable {
    case idle
    case current(String)
    case offer(version: String, url: URL, installed: Bool)
    case working(String)
    case failed(String)
}

enum CursorFeed {
    struct Remote: Sendable {
        let version: String
        let url: URL
    }

    private struct Payload: Decodable {
        let downloadUrl: String
        let version: String
    }

    static func latest() async throws -> Remote {
        let platform = currentPlatform()
        guard let url = URL(string: "https://cursor.com/api/download?platform=\(platform)&releaseTrack=stable") else {
            throw InstallError.message("Neplatná adresa Cursoru.")
        }
        var request = URLRequest(url: url)
        request.setValue("samek-launcher", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await URLSession.shared.data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else { throw InstallError.message("Cursor odpověděl \(code).") }
        let payload = try JSONDecoder().decode(Payload.self, from: data)
        guard let file = URL(string: payload.downloadUrl),
              file.pathExtension.lowercased() == "dmg"
        else {
            throw InstallError.message("Cursor nevrátil macOS balíček.")
        }
        let allowedHosts: Set<String> = [
            "downloads.cursor.com",
            "download.todesktop.com",
            "cdn.cursor.sh",
            "cursor.com",
        ]
        try DownloadSecurity.requireAllowedDownloadURL(file, extraHosts: allowedHosts)
        return Remote(version: payload.version, url: file)
    }

    static func installedVersion() -> String? {
        let app = URL(fileURLWithPath: "/Applications/Cursor.app")
        let plist = app.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plist),
              let dict = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        else { return nil }
        return dict["CFBundleShortVersionString"] as? String
    }

    static func isRunning() -> Bool {
        NSWorkspace.shared.runningApplications.contains {
            $0.bundleIdentifier == "com.todesktop.230313mzl4w4u92"
        }
    }

    private static func currentPlatform() -> String {
        #if arch(arm64)
        return "darwin-arm64"
        #else
        return "darwin-x64"
        #endif
    }
}
