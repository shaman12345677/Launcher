import AppKit
import SwiftUI

enum Theme {
    static let label = Font.system(size: 11, weight: .medium, design: .monospaced)
    static let pink = Color(red: 1.0, green: 0.32, blue: 0.48)

    static let bg = adaptive(
        NSColor(srgbRed: 0.07, green: 0.07, blue: 0.075, alpha: 1),
        NSColor(srgbRed: 0.96, green: 0.96, blue: 0.97, alpha: 1)
    )
    static let card = adaptive(
        NSColor(srgbRed: 0.09, green: 0.09, blue: 0.095, alpha: 1),
        NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
    )
    static let field = adaptive(
        NSColor(srgbRed: 0, green: 0, blue: 0, alpha: 1),
        NSColor(srgbRed: 0.93, green: 0.93, blue: 0.94, alpha: 1)
    )
    static let text = adaptive(.white, .black)
    static let ink = adaptive(.white, NSColor(srgbRed: 0.1, green: 0.1, blue: 0.11, alpha: 1))
    static let paper = adaptive(.black, .white)
    static let line = adaptive(NSColor.white.withAlphaComponent(0.14), NSColor.black.withAlphaComponent(0.12))
    static let muted = adaptive(NSColor.white.withAlphaComponent(0.62), NSColor.black.withAlphaComponent(0.62))
    static let faint = adaptive(NSColor.white.withAlphaComponent(0.42), NSColor.black.withAlphaComponent(0.45))

    private static func adaptive(_ dark: NSColor, _ light: NSColor) -> Color {
        Color(nsColor: NSColor(name: nil, dynamicProvider: { appearance in
            appearance.bestMatch(from: [.darkAqua, .aqua]) == .aqua ? light : dark
        }))
    }
}

@main
struct LauncherApp: App {
    @State private var library = Library()

    var body: some Scene {
        WindowGroup("Seznam Aplikací") {
            ContentView(library: library)
                .frame(minWidth: 980, minHeight: 640)
                .preferredColorScheme(library.followsDark ? .dark : .light)
                .background(Theme.bg)
                .containerBackground(Theme.bg, for: .window)
                .task {
                    try? await Task.sleep(for: .seconds(4))
                    library.checkLauncherUpdate(interactive: false)
                }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1180, height: 780)
        .commands {
            CommandGroup(after: .appInfo) {
                Button("Zkontrolovat aktualizace...") {
                    library.checkLauncherUpdate(interactive: true)
                }
                .keyboardShortcut("u", modifiers: .command)
            }
        }
    }
}

struct ContentView: View {
    @Bindable var library: Library

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            VStack(spacing: 0) {
                header
                Rectangle().fill(Theme.line).frame(height: 1)
                toolbar
                Rectangle().fill(Theme.line).frame(height: 1)
                board
                footer
            }
            if library.detailID != nil {
                DetailOverlay(library: library)
            }
            if library.showNotices {
                NoticesOverlay(library: library)
            }
            if library.showSettings {
                SettingsOverlay(library: library)
            }
        }
        .id(library.followsDark)
        .preferredColorScheme(library.followsDark ? .dark : .light)
        .onAppear { library.applyAppearance() }
        .task {
            library.reloadInstalled()
            guard library.checkOnLaunch else { return }
            await library.checkUpdates()
            await library.checkCursor()
        }
    }

    private var header: some View {
        HStack(spacing: 16) {
            Text("SEZNAM APLIKACÍ")
                .font(.system(size: 20, weight: .black))
                .tracking(1.4)
            launcherUpdateControl
            Spacer()
            Button {
                library.showSettings = false
                library.showNotices = true
            } label: {
                Image(systemName: library.updateCount > 0 ? "bell.badge" : "bell")
                    .font(.system(size: 15))
                    .frame(width: 36, height: 32)
            }
            .buttonStyle(PressButtonStyle())
            .help(library.updateCount > 0 ? "\(library.updateCount) aktualizací" : "Oznámení")
            cursorControl
            Button {
                library.showNotices = false
                library.showSettings = true
            } label: {
                Image(systemName: "gearshape")
                    .font(.system(size: 15))
                    .frame(width: 36, height: 32)
            }
            .buttonStyle(PressButtonStyle())
            .help("Nastavení")
        }
        .padding(.leading, 78)
        .padding(.trailing, 8)
        .padding(.top, 8)
        .padding(.bottom, 6)
        .foregroundStyle(Theme.text)
    }

    @ViewBuilder
    private var launcherUpdateControl: some View {
        if let progress = library.launcherProgress {
            Button(progress) {}
                .buttonStyle(CompactOutlineStyle())
                .fixedSize()
                .disabled(true)
        } else if let offer = library.launcherOffer {
            Button("STÁHNOUT \(offer.version)") {
                library.installLauncherUpdate()
            }
            .buttonStyle(CompactOutlineStyle())
            .fixedSize()
            .help("Verze \(offer.version)")
        }
    }

    @ViewBuilder
    private var cursorControl: some View {
        switch library.cursor {
        case .offer(let version, _, let installed):
            Button(installed ? "AKTUALIZOVAT CURSOR" : "INSTALOVAT CURSOR") {
                Task { await library.installCursor() }
            }
            .buttonStyle(CompactOutlineStyle())
            .fixedSize()
            .help(installed ? "Nová verze \(version)" : "Verze \(version)")
        case .working(let label):
            Button(label) {}
                .buttonStyle(CompactOutlineStyle())
                .fixedSize()
                .disabled(true)
        case .current(let version):
            Text("CURSOR \(version)")
                .font(Theme.label)
                .foregroundStyle(Theme.muted)
                .help("Cursor je aktuální")
        case .failed(let message):
            Button("CURSOR ZNOVU") {
                Task { await library.checkCursor() }
            }
            .buttonStyle(CompactOutlineStyle())
            .fixedSize()
            .help(message)
        case .idle:
            EmptyView()
        }
    }

    private var toolbar: some View {
        HStack(spacing: 8) {
            tab("APLIKACE", selected: true) {}
            if !library.hiddenRows.isEmpty {
                tab("SKRYTÉ", selected: false) {
                    library.showNotices = false
                    library.showSettings = true
                }
            }
            iconButton("arrow.clockwise") {
                Task {
                    await library.checkUpdates()
                    await library.checkCursor()
                }
            }
            .disabled(library.checking)
            .opacity(library.checking ? 0.4 : 1)
            Spacer()
            if library.installingAll || library.updateCount > 0 {
                Button(library.installingAll ? "AKTUALIZUJI…" : "AKTUALIZOVAT VŠE (\(library.updateCount))") {
                    Task { await library.installUpdates() }
                }
                .buttonStyle(FillButtonStyle())
                .disabled(library.installingAll)
                .opacity(library.installingAll ? 0.72 : 1)
            }
            Text("SEŘADIT")
                .font(Theme.label)
                .tracking(1.2)
                .foregroundStyle(Theme.muted)
            Menu {
                ForEach(Library.SortMode.allCases, id: \.self) { mode in
                    Button(mode.title) { library.setSort(mode) }
                }
            } label: {
                HStack(spacing: 8) {
                    Text(library.sort.title)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 10, weight: .bold))
                }
                .font(.system(size: 13))
                .padding(.horizontal, 12)
                .frame(height: 34)
                .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
                .contentShape(Rectangle())
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(Theme.faint)
                TextField("Hledat aplikace", text: $library.query)
                    .textFieldStyle(.plain)
            }
            .padding(.horizontal, 10)
            .frame(width: 220, height: 34)
            .background(Theme.field)
            .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
            viewSwitch
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 12)
        .foregroundStyle(Theme.text)
    }

    private var viewSwitch: some View {
        HStack(spacing: 0) {
            viewButton("square.grid.2x2", mode: .grid)
            viewButton("list.bullet", mode: .table)
        }
        .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
    }

    private func viewButton(_ symbol: String, mode: Library.LayoutMode) -> some View {
        let on = library.layout == mode
        return Button {
            library.setLayout(mode)
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .semibold))
                .frame(width: 36, height: 34)
                .background(on ? Theme.ink : Color.clear)
                .foregroundStyle(on ? Theme.paper : Theme.text)
        }
        .buttonStyle(PressButtonStyle())
    }

    private func tab(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 12, weight: .bold))
                .tracking(1.1)
                .padding(.horizontal, 14)
                .frame(height: 34)
                .background(selected ? Theme.ink : Color.clear)
                .foregroundStyle(selected ? Theme.paper : Theme.text)
                .overlay(Rectangle().stroke(selected ? Theme.ink : Theme.line, lineWidth: 1))
        }
        .buttonStyle(PressButtonStyle())
    }

    private func iconButton(_ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .semibold))
                .frame(width: 36, height: 34)
                .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
        }
        .buttonStyle(PressButtonStyle())
    }

    private var board: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                let shown = library.visible()
                let direct = shown.filter { !$0.app.appStore }
                let store = shown.filter(\.app.appStore)
                if shown.isEmpty {
                    Text("Nic neodpovídá hledání.")
                        .foregroundStyle(Theme.muted)
                        .padding(.top, 24)
                } else if library.layout == .grid {
                    if !direct.isEmpty { cardGrid(direct) }
                    if !store.isEmpty {
                        sectionTitle("App Store")
                        cardGrid(store)
                    }
                } else {
                    if !direct.isEmpty { table(direct) }
                    if !store.isEmpty {
                        sectionTitle("App Store")
                        table(store)
                    }
                }
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title.uppercased())
            .font(Theme.label)
            .tracking(1.4)
            .foregroundStyle(Theme.faint)
            .padding(.top, 10)
    }

    private func cardGrid(_ rows: [Library.Row]) -> some View {
        LazyVGrid(
            columns: [GridItem(.flexible(), spacing: 0), GridItem(.flexible(), spacing: 0), GridItem(.flexible(), spacing: 0)],
            spacing: 0
        ) {
            ForEach(rows) { row in
                AppCard(row: row, library: library)
            }
        }
    }

    private func table(_ rows: [Library.Row]) -> some View {
        VStack(spacing: 0) {
            ForEach(rows) { row in
                TableLine(row: row, library: library)
                Rectangle().fill(Theme.line).frame(height: 1)
            }
        }
        .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
    }

    private var footer: some View {
        HStack(spacing: 18) {
            Text(footerText)
                .font(Theme.label)
                .tracking(1.1)
                .foregroundStyle(Theme.faint)
            Spacer(minLength: 12)
            Text("© 2026 SAMEK TOMÁŠ")
                .font(Theme.label)
                .tracking(1.1)
                .foregroundStyle(Theme.faint)
            Text("VERZE \(SelfUpdate.currentVersion())")
                .font(Theme.label)
                .tracking(1.1)
                .foregroundStyle(Theme.faint)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 10)
        .background(Theme.bg)
        .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
    }

    private var footerText: String {
        guard let last = library.lastChecked else {
            return library.checking ? "KONTROLUJI GITHUB…" : "ZDROJE: GITHUB"
        }
        let seconds = Int(Date().timeIntervalSince(last))
        let when: String
        if seconds < 45 {
            when = "TEĎ"
        } else if seconds < 3600 {
            when = "PŘED \(max(seconds / 60, 1)) MIN"
        } else if seconds < 86_400 {
            when = "PŘED \(seconds / 3600) H"
        } else {
            when = "PŘED \(seconds / 86_400) DNY"
        }
        return "ZKONTROLOVÁNO \(when)  ·  ZDROJE: GITHUB"
    }
}

struct AppCard: View {
    let row: Library.Row
    let library: Library

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(versionLabel)
                    .font(Theme.label)
                    .foregroundStyle(Theme.pink)
                Spacer()
                if let url = row.app.storeURL {
                    storeLink("APP STORE", url: url)
                } else if row.app.appStore {
                    Text("JEŠTĚ NENÍ VYDÁNO")
                        .font(Theme.label)
                        .foregroundStyle(Theme.muted)
                } else if let url = row.app.githubURL {
                    storeLink("GITHUB", url: url)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            Rectangle().fill(Theme.line).frame(height: 1)
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .center, spacing: 12) {
                    icon
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.app.name)
                            .font(.system(size: 22, weight: .bold))
                        Text(row.app.subtitle)
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.muted)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
                .onTapGesture { library.detailID = row.id }
                if row.installed == nil {
                    statusPill
                }
                Text(row.app.summary)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.text.opacity(0.78))
                    .fixedSize(horizontal: false, vertical: true)
                if let date = row.published {
                    Text("Naposledy aktualizováno: \(Stamp.day.string(from: date))")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.faint)
                }
                if let message = row.message, !message.isEmpty {
                    Text(message)
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.muted)
                        .lineLimit(2)
                }
                if let progress = row.progress {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Rectangle().fill(Theme.text.opacity(0.12))
                            Rectangle().fill(Theme.pink).frame(width: max(0, geo.size.width * progress))
                        }
                    }
                    .frame(height: 3)
                }
                Spacer(minLength: 8)
                if library.confirmRemoveID == row.id {
                    Text(removeHint(row))
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                    HStack(spacing: 8) {
                        Button("ZRUŠIT") { library.confirmRemoveID = nil }
                            .buttonStyle(OutlineButtonStyle())
                        Button(row.busy ? "MAŽU…" : "DO KOŠE") {
                            Task {
                                await library.uninstall(row)
                                library.confirmRemoveID = nil
                            }
                        }
                        .buttonStyle(DangerButtonStyle())
                        .disabled(row.busy)
                    }
                }
                HStack(spacing: 8) {
                    if row.installed != nil && library.confirmRemoveID != row.id {
                        Button(row.busy ? "PRACUJI…" : "OTEVŘÍT") { library.open(row) }
                            .buttonStyle(OutlineButtonStyle())
                            .disabled(row.busy)
                    }
                    if row.canInstall && library.confirmRemoveID != row.id {
                        installButton(row)
                    } else if row.installed == nil, library.confirmRemoveID != row.id, library.trashedCopy(of: row.app.id) != nil {
                        Button(row.busy ? "VRACÍM…" : "VRÁTIT Z KOŠE") {
                            Task { await library.restoreFromTrash(row) }
                        }
                        .buttonStyle(FillButtonStyle())
                        .fixedSize(horizontal: true, vertical: false)
                        .disabled(row.busy)
                    } else if let url = row.app.storeURL, library.confirmRemoveID != row.id, row.installed == nil {
                        Button("APP STORE") { NSWorkspace.shared.open(url) }
                            .buttonStyle(OutlineButtonStyle())
                    }
                    if let url = row.app.storeURL, library.confirmRemoveID != row.id, row.installed != nil {
                        Button("APP STORE") { NSWorkspace.shared.open(url) }
                            .buttonStyle(FillButtonStyle())
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    squareIcon(library.isPinned(row.id) ? "bookmark.fill" : "bookmark") {
                        library.togglePin(row.id)
                    }
                    Menu {
                        Button("Podrobnosti") { library.detailID = row.id }
                        Button(library.isPinned(row.id) ? "Odepnout" : "Připnout") { library.togglePin(row.id) }
                        Button("Skrýt") { library.hide(row.id) }
                        if row.installed != nil {
                            Button("Odinstalovat…") { library.confirmRemoveID = row.id }
                        }
                        if let url = row.installed?.url {
                            Button("Zobrazit ve Finderu") {
                                NSWorkspace.shared.activateFileViewerSelecting([url])
                            }
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 13, weight: .bold))
                            .frame(width: 36, height: 36)
                            .overlay(Rectangle().stroke(Theme.text.opacity(0.75), lineWidth: 1))
                            .contentShape(Rectangle())
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .frame(width: 36, height: 36)
                }
            }
            .padding(14)
        }
        .frame(maxWidth: .infinity, minHeight: 280, alignment: .topLeading)
        .background(Theme.card)
        .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
        .foregroundStyle(Theme.text)
        .saturation(row.unavailableHere ? 0.35 : 1)
        .opacity(row.unavailableHere ? 0.52 : 1)
    }

    private var versionLabel: String {
        if let installed = row.installed { return "V\(installed.version)" }
        if case .release(let remote) = row.lookup { return "V\(pretty(remote.tag))" }
        if row.app.appStore { return "iOS" }
        return "—"
    }

    @ViewBuilder
    private var statusPill: some View {
        let title = row.releaseStatusText(trashed: library.trashedCopy(of: row.app.id) != nil)
        Text(title)
            .font(.system(size: 10, weight: .bold, design: .monospaced))
            .tracking(0.6)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(Theme.field)
            .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
    }

    private func storeLink(_ title: String, url: URL) -> some View {
        Link(destination: url) {
            HStack(spacing: 4) {
                Text(title)
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 9, weight: .bold))
            }
            .font(Theme.label)
            .foregroundStyle(Theme.muted)
        }
    }

    private func removeHint(_ row: Library.Row) -> String {
        if row.app.appStore, row.app.storeURL == nil {
            return "Přesunout do Koše? V App Storu ještě není, launcher ji znovu nestáhne."
        }
        if row.app.storeURL != nil {
            return "Přesunout do Koše? Znovu ji vezmeš z App Storu."
        }
        if row.canInstall {
            return "Přesunout do Koše? Než ho vysypeš, jde ji vrátit."
        }
        if case .release(let remote) = row.lookup, remote.assetURL != nil {
            return "Přesunout do Koše? Než ho vysypeš, jde ji vrátit. Nový macOS balíček jde zase stáhnout z GitHubu."
        }
        return "Veřejný balíček pro macOS teď není k dispozici. Po vysypání Koše ji launcher znovu nestáhne."
    }

    private var icon: some View {
        AppGlyph(image: library.iconImage(for: row), side: 54)
    }

    @ViewBuilder
    private func installButton(_ row: Library.Row) -> some View {
        let title = row.busy ? "STAHUJI…" : (library.installingAll && row.updateAvailable ? "ČEKÁ…" : (row.installed == nil ? "INSTALOVAT" : "AKTUALIZOVAT"))
        if row.installed == nil {
            Button(title) { Task { await library.install(row) } }
                .buttonStyle(OutlineButtonStyle())
                .disabled(row.busy)
        } else {
            Button(title) { Task { await library.install(row) } }
                .buttonStyle(FillButtonStyle())
                .fixedSize(horizontal: true, vertical: false)
                .disabled(row.busy)
        }
    }

    private func squareIcon(_ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .semibold))
                .frame(width: 36, height: 36)
                .overlay(Rectangle().stroke(Theme.text.opacity(0.75), lineWidth: 1))
        }
        .buttonStyle(PressButtonStyle())
    }

    private func pretty(_ tag: String) -> String {
        var text = tag
        if text.first?.lowercased() == "v" { text.removeFirst() }
        return text
    }
}

struct TableLine: View {
    let row: Library.Row
    let library: Library

    var body: some View {
        HStack(spacing: 14) {
            icon
            VStack(alignment: .leading, spacing: 2) {
                Text(row.app.name).font(.system(size: 15, weight: .semibold))
                Text(row.app.subtitle).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { library.detailID = row.id }
            Text(versionLabel)
                .font(Theme.label)
                .foregroundStyle(Theme.pink)
                .frame(width: 72, alignment: .leading)
            Text(row.message ?? row.releaseStatusShort(trashed: library.trashedCopy(of: row.app.id) != nil))
                .font(.system(size: 12))
                .foregroundStyle(Theme.muted)
                .lineLimit(2)
                .frame(width: 180, alignment: .leading)
            Text(row.published.map { Stamp.day.string(from: $0) } ?? "—")
                .font(.system(size: 12))
                .foregroundStyle(Theme.faint)
                .frame(width: 110, alignment: .leading)
            if row.installed != nil {
                Button("OTEVŘÍT") { library.open(row) }
                    .buttonStyle(CompactOutlineStyle())
            }
            if row.canInstall {
                Button(row.busy ? "STAHUJI…" : (library.installingAll ? "ČEKÁ…" : (row.installed == nil ? "INSTALOVAT" : "AKTUALIZOVAT"))) {
                    Task { await library.install(row) }
                }
                .buttonStyle(CompactOutlineStyle())
                .disabled(row.busy || library.installingAll)
            } else if let url = row.app.storeURL {
                Button("APP STORE") { NSWorkspace.shared.open(url) }
                    .buttonStyle(CompactOutlineStyle())
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .foregroundStyle(Theme.text)
        .saturation(row.unavailableHere ? 0.35 : 1)
        .opacity(row.unavailableHere ? 0.52 : 1)
    }

    private var icon: some View {
        AppGlyph(image: library.iconImage(for: row), side: 28)
    }

    private var versionLabel: String {
        if let installed = row.installed { return installed.version }
        if row.app.appStore { return "iOS" }
        if case .release(let remote) = row.lookup {
            var text = remote.tag
            if text.first?.lowercased() == "v" { text.removeFirst() }
            return text
        }
        return "—"
    }

}

struct DetailOverlay: View {
    @Bindable var library: Library
    @State private var shot = 0
    @State private var confirmRemove = false

    private var row: Library.Row? {
        library.rows.first { $0.id == library.detailID }
    }

    var body: some View {
        ZStack {
            Color.black.opacity(0.62).ignoresSafeArea()
                .onTapGesture { library.detailID = nil }
            if let row {
                detail(row)
            }
        }
        .onChange(of: library.detailID) {
            shot = 0
            confirmRemove = false
        }
    }

    private func detail(_ row: Library.Row) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.app.name).font(.system(size: 26, weight: .bold))
                    Text(row.app.subtitle).font(.system(size: 13)).foregroundStyle(Theme.muted)
                }
                Spacer()
                Button {
                    library.detailID = neighbor(of: row.id, step: -1)
                } label: {
                    Image(systemName: "chevron.left").frame(width: 32, height: 32)
                }
                .buttonStyle(PressButtonStyle())
                Button {
                    library.detailID = neighbor(of: row.id, step: 1)
                } label: {
                    Image(systemName: "chevron.right").frame(width: 32, height: 32)
                }
                .buttonStyle(PressButtonStyle())
                Button {
                    library.detailID = nil
                } label: {
                    Image(systemName: "xmark").frame(width: 32, height: 32)
                }
                .buttonStyle(PressButtonStyle())
            }
            .padding(.horizontal, 22)
            .padding(.top, 18)
            .padding(.bottom, 12)

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    screenshot(row)
                    Text(row.app.story)
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.text.opacity(0.86))
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                    VStack(alignment: .leading, spacing: 6) {
                        fact("Verze", row.installed?.version ?? (row.app.appStore ? "jen iPhone" : "není nainstalováno"))
                        fact("Umístění", row.installed?.url.path ?? "—")
                        if case .release(let remote) = row.lookup {
                            fact("Release", remote.tag)
                            if let date = remote.published { fact("Vydáno", Stamp.day.string(from: date)) }
                            if let name = remote.assetName { fact("Balíček", name) }
                        }
                    }
                }
                .padding(.horizontal, 22)
                .padding(.bottom, 8)
            }
            .frame(maxHeight: 520)

            VStack(alignment: .leading, spacing: 10) {
                if confirmRemove {
                    Text(removeWarning(row))
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.muted)
                    HStack(spacing: 8) {
                        Button("ZRUŠIT") { confirmRemove = false }
                            .buttonStyle(OutlineButtonStyle())
                        Button(row.busy ? "MAŽU…" : "DO KOŠE") {
                            Task {
                                await library.uninstall(row)
                                confirmRemove = false
                            }
                        }
                        .buttonStyle(DangerButtonStyle())
                        .disabled(row.busy)
                    }
                } else {
                    HStack(spacing: 8) {
                        if row.installed != nil {
                            Button("OTEVŘÍT") { library.open(row) }
                                .buttonStyle(OutlineButtonStyle())
                            Button("ODINSTALOVAT") { confirmRemove = true }
                                .buttonStyle(OutlineButtonStyle())
                        }
                        if row.canInstall {
                            Button(row.busy ? "STAHUJI…" : (library.installingAll ? "ČEKÁ…" : (row.installed == nil ? "INSTALOVAT" : "AKTUALIZOVAT"))) {
                                Task { await library.install(row) }
                            }
                            .buttonStyle(FillButtonStyle())
                            .fixedSize(horizontal: true, vertical: false)
                            .disabled(row.busy || library.installingAll)
                        } else if let url = row.app.storeURL {
                            Button("APP STORE") { NSWorkspace.shared.open(url) }
                                .buttonStyle(FillButtonStyle())
                                .fixedSize(horizontal: true, vertical: false)
                        } else if row.installed == nil, library.trashedCopy(of: row.app.id) != nil {
                            Button(row.busy ? "VRACÍM…" : "VRÁTIT Z KOŠE") {
                                Task { await library.restoreFromTrash(row) }
                            }
                            .buttonStyle(FillButtonStyle())
                            .fixedSize(horizontal: true, vertical: false)
                            .disabled(row.busy)
                        }
                    }
                }
                if let message = row.message {
                    Text(message).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(2)
                }
            }
            .padding(22)
        }
        .frame(width: 760)
        .background(Theme.card)
        .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
        .foregroundStyle(Theme.text)
    }

    @ViewBuilder
    private func screenshot(_ row: Library.Row) -> some View {
        let names = row.app.shots
        let index = min(shot, max(names.count - 1, 0))
        if names.isEmpty {
            EmptyView()
        } else if let image = Shots.image(names[index]) {
            ZStack(alignment: .bottomTrailing) {
                Image(nsImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: 340)
                    .frame(maxWidth: .infinity)
                    .background(Theme.field)
                    .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
                if names.count > 1 {
                    HStack(spacing: 6) {
                        Button {
                            shot = (index - 1 + names.count) % names.count
                        } label: {
                            Image(systemName: "chevron.left").frame(width: 28, height: 28)
                        }
                        .buttonStyle(PressButtonStyle())
                        Text("\(index + 1) / \(names.count)")
                            .font(Theme.label)
                        Button {
                            shot = (index + 1) % names.count
                        } label: {
                            Image(systemName: "chevron.right").frame(width: 28, height: 28)
                        }
                        .buttonStyle(PressButtonStyle())
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color.black.opacity(0.72))
                    .padding(8)
                }
            }
        }
    }

    private func removeWarning(_ row: Library.Row) -> String {
        if row.app.appStore, row.app.storeURL == nil {
            return "Aplikace se přesune do Koše. Když právě běží, launcher ji předtím zavře. V App Storu ještě není, takže ji launcher znovu nestáhne."
        }
        if row.app.storeURL != nil {
            return "Aplikace se přesune do Koše. Když právě běží, launcher ji předtím zavře. Znovu ji vezmeš z App Storu."
        }
        if row.canInstall {
            return "Aplikace se přesune do Koše. Když právě běží, launcher ji předtím zavře. Než Koš vysypeš, jde ji vrátit."
        }
        if case .release(let remote) = row.lookup, remote.assetURL != nil {
            return "Aplikace se přesune do Koše. Když právě běží, launcher ji předtím zavře. Než Koš vysypeš, jde ji vrátit. Z GitHubu jde znovu stáhnout."
        }
        return "Veřejný instalační balíček pro macOS teď není k dispozici, launcher ji po smazání znovu nestáhne. Dokud je v Koši, jde ji vrátit. Když právě běží, launcher ji předtím zavře."
    }

    private func fact(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label.uppercased()).font(Theme.label).foregroundStyle(Theme.faint).frame(width: 80, alignment: .leading)
            Text(value).font(.system(size: 13)).lineLimit(2).truncationMode(.middle)
        }
    }

    private func neighbor(of id: String, step: Int) -> String? {
        let ids = library.rows.map(\.id)
        guard let index = ids.firstIndex(of: id) else { return id }
        let next = index + step
        if next < 0 || next >= ids.count { return id }
        return ids[next]
    }
}

struct NoticesOverlay: View {
    @Bindable var library: Library

    private var notices: [Library.Row] {
        library.rows.filter(\.updateAvailable)
    }

    var body: some View {
        ZStack {
            Color.black.opacity(0.62).ignoresSafeArea()
                .onTapGesture { library.showNotices = false }
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Text("Oznámení").font(.system(size: 26, weight: .bold))
                    Spacer()
                    Button { library.showNotices = false } label: {
                        Image(systemName: "xmark").frame(width: 32, height: 32)
                    }
                    .buttonStyle(PressButtonStyle())
                }
                if notices.isEmpty {
                    Text(library.checking ? "Kontroluji aktualizace…" : "Žádné nové aktualizace.")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.muted)
                } else {
                    ForEach(notices) { row in
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(row.app.name).font(.system(size: 15, weight: .semibold))
                                Text("\(row.versionText) → \(row.remoteVersion ?? "")")
                                    .font(.system(size: 12))
                                    .foregroundStyle(Theme.muted)
                                if let message = row.message {
                                    Text(message)
                                        .font(.system(size: 12))
                                        .foregroundStyle(Theme.faint)
                                }
                            }
                            Spacer(minLength: 8)
                            Button(row.busy ? "STAHUJI…" : "AKTUALIZOVAT") {
                                Task { await library.install(row) }
                            }
                            .buttonStyle(CompactOutlineStyle())
                            .disabled(row.busy || library.installingAll)
                        }
                    }
                    Button(library.installingAll ? "AKTUALIZUJI…" : "AKTUALIZOVAT VŠE") {
                        Task { await library.installUpdates() }
                    }
                    .buttonStyle(FillButtonStyle())
                    .disabled(library.installingAll)
                }
                Button(library.checking ? "KONTROLUJI…" : "ZKONTROLOVAT TEĎ") {
                    Task { await library.checkUpdates() }
                }
                .buttonStyle(OutlineButtonStyle())
                .disabled(library.checking)
            }
            .padding(24)
            .frame(width: 520)
            .background(Theme.card)
            .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
            .foregroundStyle(Theme.text)
        }
    }
}

struct SettingsOverlay: View {
    @Bindable var library: Library

    var body: some View {
        ZStack {
            Color.black.opacity(0.62).ignoresSafeArea()
                .onTapGesture { library.showSettings = false }
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Text("Nastavení").font(.system(size: 26, weight: .bold))
                    Spacer()
                    Button { library.showSettings = false } label: {
                        Image(systemName: "xmark").frame(width: 32, height: 32)
                    }
                    .buttonStyle(PressButtonStyle())
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        group("Vzhled") {
                            HStack(spacing: 8) {
                                choice("TMAVÝ", on: library.appearance == "dark") {
                                    library.setAppearance("dark")
                                }
                                choice("SVĚTLÝ", on: library.appearance == "light") {
                                    library.setAppearance("light")
                                }
                                choice("SYSTÉM", on: library.appearance == "system") {
                                    library.setAppearance("system")
                                }
                            }
                        }
                        group("Zobrazení") {
                            HStack(spacing: 8) {
                                choice("MŘÍŽKA", on: library.layout == .grid) {
                                    library.setLayout(.grid)
                                }
                                choice("SEZNAM", on: library.layout == .table) {
                                    library.setLayout(.table)
                                }
                            }
                            ForEach(Library.SortMode.allCases, id: \.self) { mode in
                                choice(mode.title, on: library.sort == mode) {
                                    library.setSort(mode)
                                }
                            }
                        }
                        group("Aktualizace") {
                            Toggle("Kontrolovat při spuštění", isOn: Binding(
                                get: { library.checkOnLaunch },
                                set: { library.setCheckOnLaunch($0) }
                            ))
                            .toggleStyle(.switch)
                            .tint(Theme.pink)
                            Text("Při startu se podívají verze aplikací a Cursoru. Aktualizace samotného launcheru se vypnout nedá.")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.muted)
                            Button("ZKONTROLOVAT AKTUALIZACI LAUNCHERU") {
                                library.checkLauncherUpdate(interactive: true)
                            }
                            .buttonStyle(OutlineButtonStyle())
                        }
                        group("Připnuté") {
                            if library.pinnedRows.isEmpty {
                                Text("Žádné připnuté aplikace.")
                                    .font(.system(size: 13))
                                    .foregroundStyle(Theme.muted)
                            } else {
                                ForEach(library.pinnedRows) { row in
                                    HStack {
                                        Text(row.app.name)
                                        Spacer()
                                        Button("Odepnout") { library.togglePin(row.id) }
                                            .buttonStyle(CompactOutlineStyle())
                                    }
                                }
                            }
                        }
                        group("Skryté aplikace") {
                            if library.hiddenRows.isEmpty {
                                Text("Žádné skryté aplikace.")
                                    .font(.system(size: 13))
                                    .foregroundStyle(Theme.muted)
                            } else {
                                ForEach(library.hiddenRows) { row in
                                    HStack {
                                        Text(row.app.name)
                                        Spacer()
                                        Button("Zobrazit") { library.unhide(row.id) }
                                            .buttonStyle(CompactOutlineStyle())
                                    }
                                }
                            }
                        }
                        group("O aplikaci") {
                            Text("Seznam Aplikací \(SelfUpdate.currentVersion())")
                                .font(.system(size: 13))
                            Text("© 2026 Samek Tomáš")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.muted)
                            Text("Jedno místo pro instalaci, aktualizaci a spuštění.")
                                .font(.system(size: 13))
                                .foregroundStyle(Theme.muted)
                        }
                    }
                }
                .frame(maxHeight: 520)
            }
            .padding(24)
            .frame(width: 520)
            .background(Theme.card)
            .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
            .foregroundStyle(Theme.text)
        }
    }

    private func choice(_ title: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 12, weight: .bold))
                .tracking(0.6)
                .frame(maxWidth: .infinity)
                .frame(height: 34)
                .background(on ? Theme.ink : Color.clear)
                .foregroundStyle(on ? Theme.paper : Theme.text)
                .overlay(Rectangle().stroke(on ? Theme.ink : Theme.line, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(PressButtonStyle())
    }

    private func group<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title.uppercased()).font(Theme.label).tracking(1.2).foregroundStyle(Theme.faint)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .overlay(Rectangle().stroke(Theme.line, lineWidth: 1))
    }
}

struct AppGlyph: View {
    let image: NSImage?
    var side: CGFloat

    var body: some View {
        Group {
            if let image {
                Image(nsImage: image).resizable()
            } else {
                Image(systemName: "app.dashed")
                    .font(.system(size: side * 0.48))
                    .foregroundStyle(Theme.muted)
            }
        }
        .frame(width: side, height: side)
    }
}

enum Shots {
    static func image(_ name: String) -> NSImage? {
        guard let url = Bundle.main.url(forResource: name, withExtension: "png", subdirectory: "shots") else {
            return nil
        }
        return NSImage(contentsOf: url)
    }
}

struct PressButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Theme.text.opacity(0.16) : Color.clear)
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

struct DangerButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .bold))
            .tracking(1.1)
            .frame(maxWidth: .infinity)
            .frame(height: 38)
            .background(configuration.isPressed ? Theme.paper : Theme.pink)
            .foregroundStyle(configuration.isPressed ? Theme.pink : Color.white)
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

struct OutlineButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .bold))
            .tracking(1.2)
            .frame(maxWidth: .infinity)
            .frame(height: 38)
            .background(configuration.isPressed ? Theme.ink : Color.clear)
            .overlay(Rectangle().stroke(Theme.text.opacity(0.85), lineWidth: 1))
            .foregroundStyle(configuration.isPressed ? Theme.paper : Theme.text)
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

struct FillButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .bold))
            .tracking(0.6)
            .lineLimit(1)
            .padding(.horizontal, 12)
            .frame(height: 38)
            .background(configuration.isPressed ? Theme.pink : Theme.ink)
            .foregroundStyle(configuration.isPressed ? Color.white : Theme.paper)
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

struct CompactOutlineStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 11, weight: .bold))
            .tracking(0.8)
            .padding(.horizontal, 10)
            .frame(height: 30)
            .background(configuration.isPressed ? Theme.ink : Color.clear)
            .overlay(Rectangle().stroke(Theme.text.opacity(0.8), lineWidth: 1))
            .foregroundStyle(configuration.isPressed ? Theme.paper : Theme.text)
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

enum Stamp {
    static let day: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "cs_CZ")
        formatter.dateFormat = "d. M. yyyy"
        return formatter
    }()
}
