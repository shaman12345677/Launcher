import Foundation

enum DownloadSecurity {
    static let githubHosts: Set<String> = [
        "github.com",
        "api.github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
        "github-releases.githubusercontent.com",
        "codeload.github.com",
    ]

    static func isAllowedDownloadURL(_ url: URL, extraHosts: Set<String> = []) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "https" else { return false }
        guard let host = url.host?.lowercased(), !host.isEmpty else { return false }
        if githubHosts.contains(host) { return true }
        if host.hasSuffix(".githubusercontent.com") { return true }
        if host.hasSuffix(".github.com") { return true }
        if extraHosts.contains(host) { return true }
        return false
    }

    static func requireAllowedDownloadURL(_ url: URL, extraHosts: Set<String> = []) throws {
        guard isAllowedDownloadURL(url, extraHosts: extraHosts) else {
            throw InstallError.message("Odkaz ke stažení není z povoleného HTTPS zdroje.")
        }
    }

    /// Po `ditto -xk` ověří, že nic nevylezlo mimo `root` (zip slip / symlink ven).
    static func assertSafeExtraction(root: URL) throws {
        let rootPath = root.resolvingSymlinksInPath().standardizedFileURL.path
        guard let enumerator = FileManager.default.enumerator(
            at: root,
            includingPropertiesForKeys: [.isSymbolicLinkKey],
            options: []
        ) else {
            throw InstallError.message("Nepodařilo se zkontrolovat rozbalený balíček.")
        }

        for case let item as URL in enumerator {
            if item.pathComponents.contains("..") {
                throw InstallError.message("Balíček obsahuje nebezpečnou cestu.")
            }
            let resolved = item.resolvingSymlinksInPath().standardizedFileURL.path
            guard resolved == rootPath || resolved.hasPrefix(rootPath + "/") else {
                throw InstallError.message("Balíček se rozbalil mimo dočasný adresář.")
            }
        }
    }

    static func safePackageFileName(from url: URL) throws -> String {
        let name = url.lastPathComponent
        guard !name.isEmpty,
              name != "." && name != "..",
              !name.contains("/"),
              !name.contains("\0")
        else {
            throw InstallError.message("Neplatný název staženého souboru.")
        }
        return name
    }

    static func readBundleID(at app: URL) throws -> String {
        let plistURL = app.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plistURL),
              let dict = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let bundleID = dict["CFBundleIdentifier"] as? String,
              !bundleID.isEmpty
        else {
            throw InstallError.message("V aplikaci chybí platné CFBundleIdentifier.")
        }
        return bundleID
    }

    static func requireBundleID(_ app: URL, expected: String) throws {
        let found = try readBundleID(at: app)
        guard found == expected else {
            throw InstallError.message("Bundle ID neodpovídá katalogu (\(found) ≠ \(expected)).")
        }
    }

    /// Team ID z `codesign -dv` (řádek `TeamIdentifier=`).
    static func teamIdentifier(of app: URL) -> String? {
        let output = (try? runCapture("/usr/bin/codesign", ["-dv", "--verbose=2", app.path])) ?? ""
        for line in output.split(whereSeparator: \.isNewline) {
            let text = String(line)
            guard text.hasPrefix("TeamIdentifier=") else { continue }
            let value = String(text.dropFirst("TeamIdentifier=".count)).trimmingCharacters(in: .whitespaces)
            if value.isEmpty || value == "not set" { return nil }
            return value
        }
        return nil
    }

    static func requireCodeSignature(_ app: URL, expectedTeamID: String? = nil) throws {
        do {
            _ = try runCapture("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path])
        } catch {
            throw InstallError.message("Podpis aplikace je neplatný nebo chybí.")
        }
        if let expectedTeamID {
            guard let team = teamIdentifier(of: app), team == expectedTeamID else {
                throw InstallError.message("Team ID podpisu neodpovídá očekávanému vývojáři.")
            }
        }
    }

    /// SHA-512 z electron-builder `latest-mac.yml` (Base64) proti souboru na disku.
    static func requireSHA512(of file: URL, expectedBase64: String) throws {
        let digest = try runCapture("/usr/bin/shasum", ["-a", "512", file.path])
        let hex = digest.split(whereSeparator: \.isWhitespace).first.map(String.init)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        guard let hex, !hex.isEmpty else {
            throw InstallError.message("Nepodařilo se spočítat hash balíčku.")
        }
        guard let expectedData = Data(base64Encoded: expectedBase64) else {
            throw InstallError.message("Neplatný hash v manifestu.")
        }
        let expectedHex = expectedData.map { String(format: "%02x", $0) }.joined()
        guard hex == expectedHex else {
            throw InstallError.message("Hash staženého balíčku neodpovídá manifestu.")
        }
    }

    static func sha512Base64(fromYml text: String, assetName: String) -> String? {
        let lines = text.split(whereSeparator: \.isNewline).map(String.init)
        var index = 0
        while index < lines.count {
            let trimmed = lines[index].trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("- url:") {
                let urlValue = trimmed.dropFirst("- url:".count)
                    .trimmingCharacters(in: .whitespaces)
                    .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
                if urlValue == assetName || URL(string: urlValue)?.lastPathComponent == assetName {
                    var look = index + 1
                    while look < lines.count {
                        let next = lines[look].trimmingCharacters(in: .whitespaces)
                        if next.hasPrefix("- url:") || next.hasPrefix("path:") { break }
                        if next.hasPrefix("sha512:") {
                            return next.dropFirst("sha512:".count)
                                .trimmingCharacters(in: .whitespaces)
                                .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
                        }
                        look += 1
                    }
                }
            }
            index += 1
        }
        // Kořenový sha512 platí jen pro `path:`.
        var rootPath: String?
        var rootHash: String?
        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("path:") {
                rootPath = trimmed.dropFirst("path:".count)
                    .trimmingCharacters(in: .whitespaces)
                    .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            } else if trimmed.hasPrefix("sha512:"), !trimmed.hasPrefix("-") {
                rootHash = trimmed.dropFirst("sha512:".count)
                    .trimmingCharacters(in: .whitespaces)
                    .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            }
        }
        if rootPath == assetName { return rootHash }
        return nil
    }

    @discardableResult
    static func runCapture(_ launch: String, _ arguments: [String]) throws -> String {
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
            throw InstallError.message(output.isEmpty ? "Příkaz selhal (\(launch))." : output)
        }
        return output
    }
}
