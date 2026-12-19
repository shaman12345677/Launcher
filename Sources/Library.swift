import AppKit
import Foundation

@MainActor
@Observable
final class Library {
    struct Row: Identifiable {
        let app: CatalogApp
        var installed: InstalledApp?
        var lookup: ReleaseLookup = .none
        var busy = false
        var message: String?
        var progress: Double?

        var id: String { app.id }

        var published: Date? {
            if case .release(let remote) = lookup { return remote.published }
            return nil
        }

        var versionText: String {
            installed?.version ?? "není nainstalováno"
        }

        var updateAvailable: Bool {
            guard let installed, case .release(let remote) = lookup, remote.assetURL != nil else {
                return false
            }
            return VersionCompare.compare(installed.version, remote.tag) == .orderedAscending
        }

        var canInstall: Bool {
            guard case .release(let remote) = lookup, remote.assetURL != nil else { return false }
            return installed == nil || updateAvailable
        }

        /// Na tomto Macu nejde nainstalovat (jen Windows / jen iPhone) — karta je zasedlá.
        var unavailableHere: Bool {
            if installed != nil { return false }
            if !app.supportsMac { return true }
            if case .release(let remote) = lookup, remote.windowsOnly { return true }
            return false
        }

        var remoteVersion: String? {
            if case .release(let remote) = lookup { return remote.tag }
            return nil
        }

        /// Text stavu release pro UI (nesmí lhát „bez release“, když GitHub release existuje).
        func releaseStatusText(trashed: Bool) -> String {
            if app.storeURL != nil { return "APP STORE" }
            if app.windowsOnly { return "JEN WINDOWS" }
            if case .release(let remote) = lookup, remote.windowsOnly {
                return "JEN WINDOWS"
            }
            if canInstall { return "K DISPOZICI K INSTALACI" }
            if installed != nil { return "NAINSTALOVÁNO" }
            if trashed { return "JE V KOŠI" }
            switch lookup {
            case .unavailable:
                return "GITHUB NEDOSTUPNÝ"
            case .none:
                return "NEZKONTROLOVÁNO"
            case .release(let remote):
                if remote.assetURL == nil { return "BEZ MACOS BALÍČKU" }
                return "BEZ VEŘEJNÉHO RELEASE"
            }
        }

        var lookupDetailMessage: String? {
            if case .unavailable(let reason) = lookup { return reason }
            return nil
        }

        func releaseStatusShort(trashed: Bool = false) -> String {
            if app.storeURL != nil, installed == nil { return "App Store" }
            if updateAvailable { return "je novější verze" }
            if installed != nil { return "nainstalováno" }
            if app.windowsOnly { return "jen Windows" }
            if case .release(let remote) = lookup, remote.windowsOnly { return "jen Windows" }
            if canInstall { return "k dispozici" }
            if trashed { return "je v Koši" }
            switch lookup {
            case .unavailable: return "GitHub nedostupný"
            case .none: return "nezkontrolováno"
            case .release(let remote):
                if remote.assetURL == nil { return "bez macOS balíčku" }
                return "bez release"
            }
        }
    }

    enum LayoutMode: String {
        case grid, table
    }

    enum SortMode: String, CaseIterable {
        case nameAsc, nameDesc, updated, frequent

        var title: String {
            switch self {
            case .nameAsc: "Název (A–Z)"
            case .nameDesc: "Název (Z–A)"
            case .updated: "Naposledy aktualizováno"
            case .frequent: "Nejčastěji používané"
            }
        }
    }

    var rows: [Row] = CatalogApp.all.map { Row(app: $0) }
    var checking = false
    var installingAll = false
    var cursor: CursorState = .idle
    var query = ""
    var layout: LayoutMode = .grid
    var sort: SortMode = .nameAsc
    var detailID: String?
    var confirmRemoveID: String?
    var showSettings = false
    var showNotices = false
    var lastChecked: Date?
    var hiddenIDs: Set<String> = []
    var pinnedIDs: Set<String> = []
    var checkOnLaunch = true
    var launcherOffer: (version: String, asset: URL, sha512: String?)?
    var launcherProgress: String?
    var appearance = "system"
    var systemIsDark = Library.systemIsDarkNow()
    private var opens: [String: Int] = [:]
    private var appearanceObserver: NSObjectProtocol?

    init() {
        let defaults = UserDefaults.standard
        hiddenIDs = Set(defaults.stringArray(forKey: "launcher.hidden") ?? [])
        pinnedIDs = Set(defaults.stringArray(forKey: "launcher.pinned") ?? [])
        if let raw = defaults.dictionary(forKey: "launcher.opens") as? [String: Int] {
            opens = raw
        }
        if let raw = defaults.string(forKey: "launcher.sort"), let mode = SortMode(rawValue: raw) {
            sort = mode
        }
        if let raw = defaults.string(forKey: "launcher.layout"), let mode = LayoutMode(rawValue: raw) {
            layout = mode
        }
        if defaults.object(forKey: "launcher.checkOnLaunch") != nil {
            checkOnLaunch = defaults.bool(forKey: "launcher.checkOnLaunch")
        }
        if let raw = defaults.string(forKey: "launcher.appearance"),
           ["system", "dark", "light"].contains(raw) {
            appearance = raw
        }
        appearanceObserver = DistributedNotificationCenter.default().addObserver(
            forName: Notification.Name("AppleInterfaceThemeChangedNotification"),
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.refreshSystemAppearance()
            }
        }
        applyAppearance()
    }

    var followsDark: Bool {
        switch appearance {
        case "light": false
        case "dark": true
        default: systemIsDark
        }
    }

    func checkLauncherUpdate(interactive: Bool) {
        SelfUpdate.lookForUpdate(interactive: interactive) { offer in
            self.launcherOffer = offer
        }
    }

    func installLauncherUpdate() {
        guard launcherProgress == nil, let offer = launcherOffer else { return }
        launcherProgress = "STAHUJI…"
        let asset = offer.asset
        let sha512 = offer.sha512
        Task {
            do {
                try await SelfUpdate.install(asset, sha512: sha512) { written, expected in
                    Task { @MainActor in
                        guard self.launcherProgress != nil else { return }
                        guard expected > 0 else {
                            self.launcherProgress = "STAHUJI…"
                            return
                        }
                        let percent = Int((Double(written) / Double(expected) * 100).rounded())
                        self.launcherProgress = "STAHUJI \(percent) %"
                    }
                }
            } catch {
                self.launcherProgress = nil
                SelfUpdate.reportFailure(error.localizedDescription)
            }
        }
    }

    func refreshSystemAppearance() {
        systemIsDark = Self.systemIsDarkNow()
        applyAppearance()
    }

    func applyAppearance() {
        let name: NSAppearance.Name = switch appearance {
        case "light": .aqua
        case "dark": .darkAqua
        default: systemIsDark ? .darkAqua : .aqua
        }
        NSApp.appearance = NSAppearance(named: name)
    }

    static func systemIsDarkNow() -> Bool {
        if UserDefaults.standard.string(forKey: "AppleInterfaceStyle") == "Dark" {
            return true
        }
        let global = UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain)
        return (global?["AppleInterfaceStyle"] as? String) == "Dark"
    }

    var updateCount: Int { rows.filter(\.updateAvailable).count }

    func visible() -> [Row] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return rows
            .filter { !hiddenIDs.contains($0.id) }
            .filter { row in
                guard !needle.isEmpty else { return true }
                let hay = "\(row.app.name) \(row.app.subtitle) \(row.app.summary)".lowercased()
                return hay.contains(needle)
            }
            .sorted { lhs, rhs in
                let leftPin = pinnedIDs.contains(lhs.id)
                let rightPin = pinnedIDs.contains(rhs.id)
                if leftPin != rightPin { return leftPin }
                switch sort {
                case .nameAsc:
                    return lhs.app.name.localizedCaseInsensitiveCompare(rhs.app.name) == .orderedAscending
                case .nameDesc:
                    return lhs.app.name.localizedCaseInsensitiveCompare(rhs.app.name) == .orderedDescending
                case .updated:
                    return (lhs.published ?? .distantPast) > (rhs.published ?? .distantPast)
                case .frequent:
                    return (opens[lhs.id] ?? 0) > (opens[rhs.id] ?? 0)
                }
            }
    }

    func isPinned(_ id: String) -> Bool { pinnedIDs.contains(id) }

    func togglePin(_ id: String) {
        if pinnedIDs.contains(id) { pinnedIDs.remove(id) } else { pinnedIDs.insert(id) }
        UserDefaults.standard.set(Array(pinnedIDs), forKey: "launcher.pinned")
    }

    func hide(_ id: String) {
        hiddenIDs.insert(id)
        if detailID == id { detailID = nil }
        UserDefaults.standard.set(Array(hiddenIDs), forKey: "launcher.hidden")
    }

    func unhide(_ id: String) {
        hiddenIDs.remove(id)
        UserDefaults.standard.set(Array(hiddenIDs), forKey: "launcher.hidden")
    }

    func setSort(_ mode: SortMode) {
        sort = mode
        UserDefaults.standard.set(mode.rawValue, forKey: "launcher.sort")
    }

    func setLayout(_ mode: LayoutMode) {
        layout = mode
        UserDefaults.standard.set(mode.rawValue, forKey: "launcher.layout")
    }

    func setCheckOnLaunch(_ value: Bool) {
        checkOnLaunch = value
        UserDefaults.standard.set(value, forKey: "launcher.checkOnLaunch")
    }

    func setAppearance(_ value: String) {
        guard ["system", "dark", "light"].contains(value) else { return }
        appearance = value
        UserDefaults.standard.set(value, forKey: "launcher.appearance")
        applyAppearance()
    }

    var hiddenRows: [Row] {
        rows.filter { hiddenIDs.contains($0.id) }
            .sorted { $0.app.name.localizedCaseInsensitiveCompare($1.app.name) == .orderedAscending }
    }

    var pinnedRows: [Row] {
        rows.filter { pinnedIDs.contains($0.id) }
            .sorted { $0.app.name.localizedCaseInsensitiveCompare($1.app.name) == .orderedAscending }
    }

    func reloadInstalled() {
        let found = Self.scanApplications()
        for index in rows.indices {
            rows[index].installed = found[rows[index].app.id]
            if let url = rows[index].installed?.url {
                AppIcons.store(from: url, id: rows[index].app.id)
                if !rows[index].busy {
                    rows[index].message = nil
                    rows[index].progress = nil
                }
                UserDefaults.standard.removeObject(forKey: Self.trashKey(rows[index].app.id))
            } else if let url = trashedCopy(of: rows[index].app.id) {
                AppIcons.store(from: url, id: rows[index].app.id)
            }
        }
    }

    func trashedCopy(of id: String) -> URL? {
        guard let path = UserDefaults.standard.string(forKey: Self.trashKey(id)) else { return nil }
        guard FileManager.default.fileExists(atPath: path) else { return nil }
        return URL(fileURLWithPath: path)
    }

    func restoreFromTrash(_ row: Row) async {
        guard let index = rows.firstIndex(where: { $0.id == row.id }),
              let source = trashedCopy(of: row.app.id)
        else { return }
        rows[index].busy = true
        rows[index].message = "Vracím z Koše…"
        let trashRoot = FileManager.default.urls(for: .trashDirectory, in: .userDomainMask).first?
            .resolvingSymlinksInPath().standardizedFileURL.path
        let sourcePath = source.resolvingSymlinksInPath().standardizedFileURL.path
        let destination = URL(fileURLWithPath: "/Applications", isDirectory: true)
            .appendingPathComponent(row.app.name + ".app")
        do {
            if let trashRoot {
                guard sourcePath == trashRoot || sourcePath.hasPrefix(trashRoot + "/") else {
                    throw InstallError.message("Cesta z Koše je mimo složku Koš.")
                }
            }
            try DownloadSecurity.requireBundleID(source, expected: row.app.id)
            if FileManager.default.fileExists(atPath: destination.path) {
                try FileManager.default.removeItem(at: destination)
            }
            try FileManager.default.moveItem(at: source, to: destination)
            UserDefaults.standard.removeObject(forKey: Self.trashKey(row.app.id))
            rows[index].message = nil
            reloadInstalled()
        } catch {
            rows[index].message = error.localizedDescription
        }
        rows[index].busy = false
    }

    private static func trashKey(_ id: String) -> String {
        "launcher.trash.\(id)"
    }

    /// Ukončí aplikaci i její rozšíření. Když balíček obsahuje `launcher-uninstall.sh`, spustí ho ještě před Košem.
    private static func stopForRemoval(bundleID: String, appURL: URL) async {
        let helper = appURL.appendingPathComponent("Contents/Resources/launcher-uninstall.sh")
        if FileManager.default.isExecutableFile(atPath: helper.path) {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/bin/bash")
            process.arguments = [helper.path, appURL.path]
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            do {
                try process.run()
                process.waitUntilExit()
            } catch {
                // I bez skriptu se aplikace ukončí a přesune do Koše.
            }
        }

        let matches = NSWorkspace.shared.runningApplications.filter { app in
            guard let id = app.bundleIdentifier else { return false }
            return id == bundleID || id.hasPrefix(bundleID + ".")
        }
        for running in matches {
            _ = running.terminate()
        }
        if !matches.isEmpty {
            try? await Task.sleep(for: .milliseconds(500))
            for running in matches where !running.isTerminated {
                running.forceTerminate()
            }
        }
    }

    func checkUpdates() async {
        checking = true
        defer { checking = false }
        reloadInstalled()
        // Postupně (ne paralelně) — jinak GitHub 60 req/h rychle vrátí 429
        // a po odinstalaci nejde znovu nabídnout INSTALOVAT.
        for row in rows {
            guard let repo = row.app.repo else { continue }
            guard let index = rows.firstIndex(where: { $0.app.id == row.app.id }) else { continue }
            let previous = rows[index].lookup
            let lookup = await GitHub.latest(repo: repo, previous: previous)
            rows[index].lookup = lookup
            if case .unavailable(let reason) = lookup, rows[index].installed == nil {
                rows[index].message = reason
            } else if case .release = lookup {
                if let message = rows[index].message,
                   message.contains("GitHub")
                    || message.contains("rate limit")
                    || message.contains("release")
                    || message.contains("aktualizace")
                    || message.contains("Síťová") {
                    rows[index].message = nil
                }
            }
        }
        lastChecked = Date()
    }

    func iconImage(for row: Row) -> NSImage? {
        if let image = AppIcons.bundled(row.id) {
            return image
        }
        if let url = row.installed?.url ?? trashedCopy(of: row.id) {
            return NSWorkspace.shared.icon(forFile: url.path)
        }
        return AppIcons.cached(row.id)
    }

    func open(_ row: Row) {
        guard let url = row.installed?.url else { return }
        opens[row.id, default: 0] += 1
        UserDefaults.standard.set(opens, forKey: "launcher.opens")
        let configuration = NSWorkspace.OpenConfiguration()
        // Launcher spuštěný z terminálu má Homebrew dřív než /usr/bin.
        // Odstranění pozadí pak vezme python3 bez Pillow. Finder má pořadí opačně.
        configuration.environment = ["PATH": Self.finderPath()]
        NSWorkspace.shared.openApplication(at: url, configuration: configuration) { _, _ in }
    }

    private static func finderPath() -> String {
        let files = ["/etc/paths"] + ((try? FileManager.default.contentsOfDirectory(atPath: "/etc/paths.d")) ?? [])
            .sorted()
            .map { "/etc/paths.d/\($0)" }
        let parts = files.flatMap { path -> [String] in
            guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { return [] }
            return text.split(whereSeparator: \.isNewline).map(String.init).filter { !$0.isEmpty }
        }
        if parts.isEmpty { return "/usr/bin:/bin:/usr/sbin:/sbin" }
        return parts.joined(separator: ":")
    }

    func uninstall(_ row: Row) async {
        guard let index = rows.firstIndex(where: { $0.id == row.id }),
              let url = rows[index].installed?.url
        else { return }
        AppIcons.store(from: url, id: row.app.id)
        rows[index].busy = true
        rows[index].message = "Ukončuji aplikaci…"
        await Self.stopForRemoval(bundleID: row.app.id, appURL: url)
        rows[index].message = "Přesouvám do Koše…"
        do {
            var trashed: NSURL?
            try FileManager.default.trashItem(at: url, resultingItemURL: &trashed)
            if let path = trashed?.path {
                UserDefaults.standard.set(path, forKey: Self.trashKey(row.app.id))
            }
            rows[index].message = "Je v Koši. Než Koš vysypeš, jde ji vrátit."
            reloadInstalled()
        } catch {
            rows[index].message = error.localizedDescription
        }
        rows[index].busy = false
    }

    func checkCursor() async {
        if case .working = cursor { return }
        do {
            let remote = try await CursorFeed.latest()
            if let installed = CursorFeed.installedVersion(),
               VersionCompare.compare(installed, remote.version) != .orderedAscending {
                cursor = .current(installed)
            } else {
                cursor = .offer(version: remote.version, url: remote.url, installed: CursorFeed.installedVersion() != nil)
            }
        } catch {
            cursor = .failed(error.localizedDescription)
        }
    }

    func installCursor() async {
        guard case .offer(let version, let url, let installed) = cursor else { return }
        if installed, CursorFeed.isRunning() {
            let alert = NSAlert()
            alert.messageText = "Aktualizovat Cursor"
            alert.informativeText = "Cursor se zavře, nainstaluje se verze \(version) a pak se znovu otevře."
            alert.addButton(withTitle: "Aktualizovat")
            alert.addButton(withTitle: "Později")
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        cursor = .working("STAHUJI…")
        do {
            let cursorHosts: Set<String> = [
                "downloads.cursor.com",
                "download.todesktop.com",
                "cdn.cursor.sh",
                "cursor.com",
            ]
            try await Installer.install(
                asset: url,
                destinationName: "Cursor.app",
                expectedBundleID: "com.todesktop.230313mzl4w4u92",
                expectedTeamID: nil,
                expectedSHA512: nil,
                extraHosts: cursorHosts,
                requireSignature: true
            ) { written, expected in
                Task { @MainActor in
                    guard case .working = self.cursor else { return }
                    guard expected > 0 else {
                        self.cursor = .working("STAHUJI…")
                        return
                    }
                    let percent = Int((Double(written) / Double(expected) * 100).rounded())
                    self.cursor = .working("STAHUJI \(percent) %")
                }
            }
            NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications/Cursor.app"))
            cursor = .current(version)
        } catch {
            cursor = .failed(error.localizedDescription)
        }
    }

    func installUpdates() async {
        let ids = rows.filter(\.updateAvailable).map(\.id)
        guard !ids.isEmpty, !installingAll else { return }
        installingAll = true
        defer { installingAll = false }
        for id in ids {
            guard let index = rows.firstIndex(where: { $0.id == id }) else { continue }
            rows[index].message = "Čeká na aktualizaci…"
        }
        for id in ids {
            guard let row = rows.first(where: { $0.id == id }) else { continue }
            await install(row)
        }
    }

    func install(_ row: Row) async {
        guard let index = rows.firstIndex(where: { $0.id == row.id }) else { return }
        guard case .release(let remote) = rows[index].lookup else {
            switch rows[index].lookup {
            case .unavailable(let reason):
                rows[index].message = reason
            case .none:
                rows[index].message = "Nejdřív zkontroluj aktualizace (ikonou obnovení)."
            case .release:
                break
            }
            return
        }
        guard let assetURL = remote.assetURL else {
            rows[index].message = remote.windowsOnly
                ? "Veřejný release je jen pro Windows."
                : "Veřejný release nemá macOS balíček (.dmg/.zip)."
            return
        }
        rows[index].busy = true
        rows[index].progress = 0
        rows[index].message = "Stahuji \(remote.assetName ?? "balíček")…"
        let rowID = row.id
        let expectedTeamID = rows[index].installed.flatMap { DownloadSecurity.teamIdentifier(of: $0.url) }
        do {
            try await Installer.install(
                asset: assetURL,
                expectedBundleID: row.app.id,
                expectedTeamID: expectedTeamID,
                expectedSHA512: remote.assetSHA512
            ) { written, expected in
                Task { @MainActor in
                    guard let current = self.rows.firstIndex(where: { $0.id == rowID }),
                          self.rows[current].busy,
                          self.rows[current].progress != nil
                    else { return }
                    self.rows[current].message = Self.downloadStatus(written: written, expected: expected)
                    if expected > 0 {
                        self.rows[current].progress = min(1, Double(written) / Double(expected))
                    }
                }
            }
            reloadInstalled()
            if let current = rows.firstIndex(where: { $0.id == rowID }) {
                rows[current].progress = nil
                rows[current].message = rows[current].updateAvailable ? "Nainstalováno, ale pořád je tu novější verze." : nil
            }
        } catch {
            if let current = rows.firstIndex(where: { $0.id == rowID }) {
                rows[current].message = error.localizedDescription
                rows[current].progress = nil
            }
        }
        if let current = rows.firstIndex(where: { $0.id == rowID }) {
            rows[current].busy = false
            rows[current].progress = nil
        }
    }

    private static func downloadStatus(written: Int64, expected: Int64) -> String {
        let done = ByteCountFormatter.string(fromByteCount: written, countStyle: .file)
        guard expected > 0 else { return "Stahuji \(done)" }
        let total = ByteCountFormatter.string(fromByteCount: expected, countStyle: .file)
        let percent = Int((Double(written) / Double(expected) * 100).rounded())
        return "Stahuji \(done) z \(total) · \(percent) %"
    }

    static func scanApplications() -> [String: InstalledApp] {
        let root = URL(fileURLWithPath: "/Applications", isDirectory: true)
        let urls = (try? FileManager.default.contentsOfDirectory(
            at: root,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )) ?? []
        var found: [String: InstalledApp] = [:]
        for url in urls where url.pathExtension == "app" {
            guard let info = Self.readAppInfo(at: url),
                  CatalogApp.all.contains(where: { $0.id == info.id })
            else { continue }
            found[info.id] = InstalledApp(bundleID: info.id, name: info.name, version: info.version, url: url)
        }
        return found
    }

    private static func readAppInfo(at app: URL) -> (id: String, name: String, version: String)? {
        let plistURL = app.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plistURL),
              let dict = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let bundleID = dict["CFBundleIdentifier"] as? String
        else { return nil }
        let version = dict["CFBundleShortVersionString"] as? String ?? "?"
        let name = (dict["CFBundleDisplayName"] as? String)
            ?? (dict["CFBundleName"] as? String)
            ?? app.deletingPathExtension().lastPathComponent
        return (bundleID, name, version)
    }
}

enum GitHub {
    struct Release: Decodable {
        let tagName: String
        let draft: Bool?
        let prerelease: Bool?
        let publishedAt: String?
        let assets: [Asset]

        enum CodingKeys: String, CodingKey {
            case tagName = "tag_name"
            case draft
            case prerelease
            case publishedAt = "published_at"
            case assets
        }

        var isPublicStable: Bool {
            draft != true && prerelease != true
        }
    }

    struct Asset: Decodable {
        let name: String
        let browserDownloadURL: String?

        enum CodingKeys: String, CodingKey {
            case name
            case browserDownloadURL = "browser_download_url"
        }
    }

    private struct CachedRelease: Codable {
        var tag: String
        var assetName: String?
        var assetURL: String?
        var assetSHA512: String?
        var windowsOnly: Bool
        var published: TimeInterval?
    }

    private static let cacheKey = "launcher.releaseCache"
    private static let gate = Gate()

    /// Jedno API volání najednou + pauza — šetří limit 60/h.
    private actor Gate {
        private var lastAt: ContinuousClock.Instant?
        func waitTurn() async {
            if let lastAt {
                let elapsed = ContinuousClock.now - lastAt
                let minGap: Duration = .milliseconds(400)
                if elapsed < minGap {
                    try? await Task.sleep(for: minGap - elapsed)
                }
            }
            lastAt = .now
        }
    }

    static func latest(repo: String, previous: ReleaseLookup = .none) async -> ReleaseLookup {
        let cached = loadCache(repo) ?? {
            if case .release(let remote) = previous { return remote }
            return nil
        }()

        let result = await fetchLatest(repo: repo)
        switch result {
        case .release(let remote):
            saveCache(repo, remote)
            return .release(remote)
        case .unavailable(let reason) where reason.contains("rate limit"):
            // Při 429 NESAHAT na /releases list (spálí další kvótu).
            if let cached, cached.assetURL != nil {
                return .release(cached)
            }
            return .unavailable(reason: reason)
        case .unavailable:
            // 404 / jiné: zkus list jednou, jinak cache.
            let listed = await fetchFromList(repo: repo)
            if case .release(let remote) = listed {
                saveCache(repo, remote)
                return .release(remote)
            }
            if let cached, cached.assetURL != nil {
                return .release(cached)
            }
            return listed
        case .none:
            if let cached, cached.assetURL != nil { return .release(cached) }
            return .unavailable(reason: "GitHub release se nepodařilo načíst.")
        }
    }

    private static func fetchLatest(repo: String) async -> ReleaseLookup {
        guard let url = URL(string: "https://api.github.com/repos/\(repo)/releases/latest") else {
            return .unavailable(reason: "Neplatná adresa repozitáře \(repo).")
        }
        do {
            let (data, http) = try await get(url)
            if http.statusCode == 404 {
                return .unavailable(reason: "Release 404 pro \(repo).")
            }
            if http.statusCode == 403 || http.statusCode == 429 {
                return .unavailable(reason: "GitHub rate limit (\(http.statusCode)). Zkus za chvíli znovu.")
            }
            guard http.statusCode == 200 else {
                return .unavailable(reason: "GitHub odpověděl \(http.statusCode) pro \(repo).")
            }
            let release = try JSONDecoder().decode(Release.self, from: data)
            return await remote(from: release)
        } catch let error as DecodingError {
            return .unavailable(reason: "Nepodařilo se přečíst release \(repo): \(error.brief).")
        } catch {
            return .unavailable(reason: "Síťová chyba u \(repo): \(error.localizedDescription)")
        }
    }

    private static func fetchFromList(repo: String) async -> ReleaseLookup {
        guard let url = URL(string: "https://api.github.com/repos/\(repo)/releases?per_page=5") else {
            return .unavailable(reason: "Neplatná adresa repozitáře \(repo).")
        }
        do {
            let (data, http) = try await get(url)
            if http.statusCode == 403 || http.statusCode == 429 {
                return .unavailable(reason: "GitHub rate limit (\(http.statusCode)). Zkus za chvíli znovu.")
            }
            guard http.statusCode == 200 else {
                return .unavailable(reason: "GitHub list \(http.statusCode) pro \(repo).")
            }
            let releases = try JSONDecoder().decode([Release].self, from: data)
            guard let release = releases.first(where: \.isPublicStable) ?? releases.first else {
                return .unavailable(reason: "V \(repo) není žádný veřejný release.")
            }
            return await remote(from: release)
        } catch {
            return .unavailable(reason: "Seznam releasů \(repo) selhal: \(error.localizedDescription)")
        }
    }

    private static func remote(from release: Release) async -> ReleaseLookup {
        let published = Self.date(from: release.publishedAt)
        let pairs = release.assets.compactMap { asset -> (name: String, url: String)? in
            guard let url = asset.browserDownloadURL else { return nil }
            return (asset.name, url)
        }
        if let picked = MacAsset.pick(from: pairs), let assetURL = URL(string: picked.url) {
            let meta = await packageMeta(assetName: picked.name, assets: release.assets, tagName: release.tagName)
            return .release(RemoteRelease(
                tag: meta.version,
                assetName: picked.name,
                assetURL: assetURL,
                assetSHA512: meta.sha512,
                windowsOnly: false,
                published: published
            ))
        }
        return .release(RemoteRelease(
            tag: release.tagName,
            assetName: nil,
            assetURL: nil,
            assetSHA512: nil,
            windowsOnly: MacAsset.windowsOnly(release.assets.map(\.name)),
            published: published
        ))
    }

    private static func get(_ url: URL) async throws -> (Data, HTTPURLResponse) {
        await gate.waitTurn()
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.setValue("samek-launcher", forHTTPHeaderField: "User-Agent")
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw URLError(.badServerResponse)
        }
        return (data, http)
    }

    private static func packageMeta(
        assetName: String,
        assets: [Asset],
        tagName: String
    ) async -> (version: String, sha512: String?) {
        // Nejdřív verze z názvu / tagu — bez dalšího downloadu (šetří síť i limity).
        let fallbackVersion = MacAsset.version(in: assetName) ?? tagName
        guard let yml = assets.first(where: { $0.name == "latest-mac.yml" }),
              let raw = yml.browserDownloadURL,
              let url = URL(string: raw),
              DownloadSecurity.isAllowedDownloadURL(url)
        else {
            return (fallbackVersion, nil)
        }
        do {
            // latest-mac.yml jde z github.com (ne api.github.com) — nebere API kvótu.
            var request = URLRequest(url: url, timeoutInterval: 20)
            request.setValue("samek-launcher", forHTTPHeaderField: "User-Agent")
            let (data, response) = try await URLSession.shared.data(for: request)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if code == 200, let text = String(data: data, encoding: .utf8) {
                let version = MacAsset.version(inYml: text) ?? fallbackVersion
                let sha = DownloadSecurity.sha512Base64(fromYml: text, assetName: assetName)
                return (version, sha)
            }
        } catch {
            // Manifest je volitelný.
        }
        return (fallbackVersion, nil)
    }

    private static func date(from raw: String?) -> Date? {
        guard let raw else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        if let date = formatter.date(from: raw) { return date }
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: raw)
    }

    private static func loadCache(_ repo: String) -> RemoteRelease? {
        guard let data = UserDefaults.standard.data(forKey: cacheKey),
              let all = try? JSONDecoder().decode([String: CachedRelease].self, from: data),
              let cached = all[repo]
        else { return nil }
        return RemoteRelease(
            tag: cached.tag,
            assetName: cached.assetName,
            assetURL: cached.assetURL.flatMap(URL.init(string:)),
            assetSHA512: cached.assetSHA512,
            windowsOnly: cached.windowsOnly,
            published: cached.published.map(Date.init(timeIntervalSince1970:))
        )
    }

    private static func saveCache(_ repo: String, _ remote: RemoteRelease) {
        var all: [String: CachedRelease] = [:]
        if let data = UserDefaults.standard.data(forKey: cacheKey),
           let decoded = try? JSONDecoder().decode([String: CachedRelease].self, from: data) {
            all = decoded
        }
        all[repo] = CachedRelease(
            tag: remote.tag,
            assetName: remote.assetName,
            assetURL: remote.assetURL?.absoluteString,
            assetSHA512: remote.assetSHA512,
            windowsOnly: remote.windowsOnly,
            published: remote.published?.timeIntervalSince1970
        )
        if let data = try? JSONEncoder().encode(all) {
            UserDefaults.standard.set(data, forKey: cacheKey)
        }
    }
}

private extension DecodingError {
    var brief: String {
        switch self {
        case .keyNotFound(let key, _): return "chybí \(key.stringValue)"
        case .typeMismatch(_, let ctx): return "špatný typ u \(ctx.codingPath.map(\.stringValue).joined(separator: "."))"
        case .valueNotFound(_, let ctx): return "null u \(ctx.codingPath.map(\.stringValue).joined(separator: "."))"
        case .dataCorrupted: return "poškozená data"
        @unknown default: return "decode"
        }
    }
}

enum Installer {
    static func install(
        asset: URL,
        destinationName: String? = nil,
        expectedBundleID: String,
        expectedTeamID: String? = nil,
        expectedSHA512: String? = nil,
        extraHosts: Set<String> = [],
        requireSignature: Bool = true,
        progress: @escaping @Sendable (Int64, Int64) -> Void
    ) async throws {
        try DownloadSecurity.requireAllowedDownloadURL(asset, extraHosts: extraHosts)
        let work = FileManager.default.temporaryDirectory.appendingPathComponent("launcher-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: work) }

        let package = work.appendingPathComponent(try DownloadSecurity.safePackageFileName(from: asset))
        try await DownloadProgress.save(asset, to: package, extraHosts: extraHosts, progress: progress)
        if let expectedSHA512 {
            try DownloadSecurity.requireSHA512(of: package, expectedBase64: expectedSHA512)
        }

        let appURL: URL
        if package.pathExtension.lowercased() == "dmg" {
            appURL = try mount(package, work: work, expectedBundleID: expectedBundleID)
        } else {
            let unpack = work.appendingPathComponent("unpack", isDirectory: true)
            try FileManager.default.createDirectory(at: unpack, withIntermediateDirectories: true)
            try run("/usr/bin/ditto", ["-xk", package.path, unpack.path])
            try DownloadSecurity.assertSafeExtraction(root: unpack)
            appURL = try findApp(in: unpack, expectedBundleID: expectedBundleID)
        }

        try DownloadSecurity.requireBundleID(appURL, expected: expectedBundleID)
        if requireSignature {
            try DownloadSecurity.requireCodeSignature(appURL, expectedTeamID: expectedTeamID)
        } else if let expectedTeamID {
            try DownloadSecurity.requireCodeSignature(appURL, expectedTeamID: expectedTeamID)
        }

        let destination = URL(fileURLWithPath: "/Applications", isDirectory: true)
            .appendingPathComponent(destinationName ?? appURL.lastPathComponent)
        await terminateRunning(bundleID: expectedBundleID, destination: destination)
        if FileManager.default.fileExists(atPath: destination.path) {
            try FileManager.default.removeItem(at: destination)
        }
        try run("/usr/bin/ditto", [appURL.path, destination.path])
        try DownloadSecurity.requireBundleID(destination, expected: expectedBundleID)
    }

    private static func terminateRunning(bundleID: String, destination: URL) async {
        let destinationPath = destination.resolvingSymlinksInPath().path
        let matches = NSWorkspace.shared.runningApplications.filter { app in
            if let id = app.bundleIdentifier, id == bundleID || id.hasPrefix(bundleID + ".") { return true }
            return app.bundleURL?.resolvingSymlinksInPath().path == destinationPath
        }
        for running in matches {
            _ = running.terminate()
        }
        if !matches.isEmpty {
            try? await Task.sleep(for: .milliseconds(700))
            for running in matches where !running.isTerminated {
                running.forceTerminate()
            }
        }
    }

    private static func mount(_ dmg: URL, work: URL, expectedBundleID: String) throws -> URL {
        let mount = work.appendingPathComponent("mnt", isDirectory: true)
        try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: true)
        try run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount.path, dmg.path])
        defer { _ = try? run("/usr/bin/hdiutil", ["detach", mount.path]) }
        let app = try findApp(in: mount, expectedBundleID: expectedBundleID)
        let copy = work.appendingPathComponent(app.lastPathComponent)
        try run("/usr/bin/ditto", [app.path, copy.path])
        return copy
    }

    private static func findApp(in root: URL, expectedBundleID: String) throws -> URL {
        guard let enumerator = FileManager.default.enumerator(
            at: root,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            throw InstallError.message("V balíčku není aplikace.")
        }
        var matches: [(url: URL, depth: Int)] = []
        for case let url as URL in enumerator {
            guard url.pathExtension == "app" else { continue }
            enumerator.skipDescendants()
            guard let bundleID = try? DownloadSecurity.readBundleID(at: url), bundleID == expectedBundleID else {
                continue
            }
            matches.append((url, url.pathComponents.count))
        }
        guard let best = matches.min(by: { $0.depth < $1.depth }) else {
            throw InstallError.message("V balíčku není aplikace s očekávaným Bundle ID.")
        }
        let sameDepth = matches.filter { $0.depth == best.depth }
        guard sameDepth.count == 1 else {
            throw InstallError.message("V balíčku je víc aplikací se stejným Bundle ID.")
        }
        return best.url
    }

    @discardableResult
    private static func run(_ launch: String, _ arguments: [String]) throws -> String {
        try DownloadSecurity.runCapture(launch, arguments)
    }
}

final class DownloadProgress: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let onProgress: @Sendable (Int64, Int64) -> Void
    private let destination: URL
    private let extraHosts: Set<String>
    private var continuation: CheckedContinuation<Void, Error>?
    private var failure: Error?
    private var session: URLSession?

    init(destination: URL, extraHosts: Set<String>, onProgress: @escaping @Sendable (Int64, Int64) -> Void) {
        self.destination = destination
        self.extraHosts = extraHosts
        self.onProgress = onProgress
    }

    static func save(
        _ url: URL,
        to destination: URL,
        extraHosts: Set<String> = [],
        progress: @escaping @Sendable (Int64, Int64) -> Void
    ) async throws {
        try DownloadSecurity.requireAllowedDownloadURL(url, extraHosts: extraHosts)
        let box = DownloadProgress(destination: destination, extraHosts: extraHosts, onProgress: progress)
        try await box.run(url)
    }

    private func run(_ url: URL) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            self.continuation = continuation
            let session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
            self.session = session
            session.downloadTask(with: url).resume()
        }
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64,
        totalBytesExpectedToWrite: Int64
    ) {
        onProgress(totalBytesWritten, totalBytesExpectedToWrite)
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        guard let redirect = request.url,
              DownloadSecurity.isAllowedDownloadURL(redirect, extraHosts: extraHosts)
        else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let code = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else {
            failure = InstallError.message("Stažení selhalo (\(code)).")
            return
        }
        if let finalURL = downloadTask.response?.url ?? downloadTask.currentRequest?.url {
            do {
                try DownloadSecurity.requireAllowedDownloadURL(finalURL, extraHosts: extraHosts)
            } catch {
                failure = error
                return
            }
        }
        do {
            if FileManager.default.fileExists(atPath: destination.path) {
                try FileManager.default.removeItem(at: destination)
            }
            try FileManager.default.moveItem(at: location, to: destination)
        } catch {
            failure = error
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error {
            continuation?.resume(throwing: error)
        } else if let failure {
            continuation?.resume(throwing: failure)
        } else {
            continuation?.resume()
        }
        continuation = nil
        session.finishTasksAndInvalidate()
    }
}

enum InstallError: LocalizedError {
    case message(String)
    var errorDescription: String? {
        switch self {
        case .message(let text): return text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }
}

enum AppIcons {
    private static var directory: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Aplikace/icons", isDirectory: true)
    }

    private static func file(for id: String) -> URL {
        directory.appendingPathComponent(id).appendingPathExtension("png")
    }

    static func store(from appURL: URL, id: String) {
        let image = NSWorkspace.shared.icon(forFile: appURL.path)
        let side = 256
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: side,
            pixelsHigh: side,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else { return }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: NSRect(x: 0, y: 0, width: side, height: side))
        NSGraphicsContext.restoreGraphicsState()
        guard let png = rep.representation(using: .png, properties: [:]) else { return }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? png.write(to: file(for: id))
    }

    static func cached(_ id: String) -> NSImage? {
        NSImage(contentsOf: file(for: id))
    }

    static func bundled(_ id: String) -> NSImage? {
        guard let url = Bundle.main.url(forResource: id, withExtension: "png", subdirectory: "icons") else {
            return nil
        }
        return NSImage(contentsOf: url)
    }
}
