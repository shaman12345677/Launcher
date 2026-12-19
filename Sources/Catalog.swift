import Foundation

struct CatalogApp: Identifiable, Sendable {
    let id: String
    let name: String
    let repo: String?
    let storeURL: URL?
    let appStore: Bool
    /// `macos` / `windows` / `ios`. Prázdné = bereme jako dostupné tady.
    let platforms: [String]
    let subtitle: String
    let summary: String
    let story: String
    let shots: [String]

    var githubURL: URL? {
        guard let repo else { return nil }
        return URL(string: "https://github.com/\(repo)")
    }

    var supportsMac: Bool {
        platforms.isEmpty || platforms.contains("macos")
    }

    var windowsOnly: Bool {
        !platforms.isEmpty && platforms.contains("windows") && !platforms.contains("macos")
    }

    static let all: [CatalogApp] = [
        CatalogApp(
            id: "cz.samekt.seznam",
            name: "Seznam",
            repo: "shaman12345677/Seznam",
            storeURL: nil,
            appStore: false,
            platforms: ["macos", "windows", "ios"],
            subtitle: "Šifrovaná evidence počítačů a uživatelů",
            summary: "Vault s hesly, licencemi a importem z Excelu. macOS, Windows a iOS.",
            story: "Evidence počítačů a lidí, která zůstává v jednom zašifrovaném souboru seznam.vault. Odemkne se hlavním heslem, na Macu a iPhonu i přes Touch ID nebo Face ID. Šifrování je Argon2id a AES-256-GCM.\n\nUvnitř je vyhledávání, detail s IP adresou, MAC, umístěním, hesly, čipy a licencemi. Data jdou naimportovat z Excelu, TXT a CSV a zase vyexportovat nebo zazálohovat. Soubor může ležet ve složce OneDrive nebo Google Drive, cloud ho synchronizuje sám. Stejný vault jde otevřít na macOS, Windows a iOS.",
            shots: ["seznam"]
        ),
        CatalogApp(
            id: "cz.samek.monitor",
            name: "Monitor",
            repo: "shaman12345677/plocha",
            storeURL: nil,
            appStore: false,
            platforms: ["macos", "windows"],
            subtitle: "Více počítačů na jednom monitoru",
            summary: "Přepínání vstupů, obraz v obraze přes RustDesk a synchronizace po síti.",
            story: "Úzký panel, který zůstane po ruce, když na jednom monitoru střídáš víc počítačů. Přepíná vstupy HDMI a DisplayPort a mezi počítači na stejné síti drží společné nastavení.\n\nObraz v obraze pouští vzdálenou plochu přes RustDesk. Na panelu jsou pojmenované počítače, třeba druhý PC, Mac mini a MacBook. Klepnutím se otevře jejich plocha, aniž bys musel sahat na tlačítka monitoru. RustDesk si počítače mezi sebou předají samy, stačí jednou společné heslo.",
            shots: ["monitor"]
        ),
        CatalogApp(
            id: "com.qrtext.github",
            name: "QR Text Generator",
            repo: "shaman12345677/qr-text-public",
            storeURL: nil,
            appStore: false,
            platforms: ["macos", "windows"],
            subtitle: "Text do QR kódu",
            summary: "Vygeneruje QR kód z textu a uloží ho jako obrázek.",
            story: "Z textu udělá QR kód a hned ukáže náhled. Kromě samotného textu má kód i název a může k němu být připojený obrázek.\n\nHotový kód jde nahrát na GitHub, takže odkaz nemusíš skládat ručně. Než se dá pracovat, aplikace si ověří, že je API připravené.",
            shots: ["qr"]
        ),
        CatalogApp(
            id: "cz.samek.scanerip",
            name: "Scaner IP",
            repo: "shaman12345677/Scanner",
            storeURL: nil,
            appStore: false,
            platforms: ["macos", "windows"],
            subtitle: "Zařízení v místní síti",
            summary: "Najde počítače a zařízení podle IP adresy.",
            story: "Přehled místní sítě na jedné obrazovce. Sken ukáže, co je online, jak rychle odpovídá a které služby na zařízení běží. Jde filtrovat počítače, telefony, routery, přepínače, tiskárny i neznámá zařízení.\n\nK tomu je živý ping, traceroute, test rychlosti a historie předchozích skenů. Adresu jde zkopírovat nebo celou tabulku uložit do CSV.",
            shots: ["scaner"]
        ),
        CatalogApp(
            id: "com.samek.znaky",
            name: "Znaky",
            repo: "shaman12345677/Znaky",
            storeURL: nil,
            appStore: false,
            platforms: ["macos", "windows"],
            subtitle: "Speciální znaky",
            summary: "Prohlížení a kopírování speciálních znaků.",
            story: "Tabulka znaků, které na klávesnici nejsou po ruce. Právo, symboly, emoji, šipky, měny, matematika, jednotky, technické značky, tvary, rámečky a přehlásky. Hledá se podle znaku i podle názvu.\n\nKlepnutím se znak zkopíruje. Dá se přepnout světlý a tmavý režim a přepnout do správy, když chceš sadu upravit.",
            shots: ["znaky"]
        ),
        CatalogApp(
            id: "cz.samekt.keo",
            name: "Keo4 inventura",
            repo: nil,
            storeURL: nil,
            appStore: true,
            platforms: ["macos", "ios"],
            subtitle: "Inventura majetku",
            summary: "Evidence inventury. Do App Storu ještě nevyšla.",
            story: "Inventura majetku nad souborem Inventura.zip z programu KEO4. Není to oficiální software společnosti ALIS, jen vlastní čtečka, která umí stejný výměnný soubor.\n\nVlevo jsou místnosti a počty nalezených kusů, uprostřed seznam předmětů, vpravo karta s cenou, umístěním a fotkou. Skenuje QR a čárové kódy, na Macu i čtečkou, která se tváří jako klávesnice. Majetek se označí jako nalezený, nenalezený, nebo s návrhem přemístění. Fotka může přijít z alba, na Macu i z iPhonu přes Continuity.\n\nAž vyjde v App Storu, odkaz na ni bude tady. Launcher ji sám nestahuje.",
            shots: ["keo-prehled", "keo-hledani", "keo-mistnost", "keo-sken"]
        ),
        CatalogApp(
            id: "com.shaman12345677.jizdne",
            name: "Jízdné",
            repo: nil,
            storeURL: URL(string: "https://apps.apple.com/cz/app/jizdne/id6739074111"),
            appStore: true,
            platforms: ["ios"],
            subtitle: "Sdílené jízdy a vyúčtování",
            summary: "Jen pro iPhone. Kalendář jízd a dluhy mezi řidičem a pasažéry.",
            story: "Jízdné je aplikace pro iPhone. Eviduje sdílené jízdy a spočítá, kdo komu dluží za svezení.\n\nV kalendáři se u dne vybere dopoledne nebo odpoledne, řidič a pasažéři. Měsíční přehled ukáže bilanci každé osoby. Měsíc jde uzavřít, uložit do archivu a vyexportovat do PDF.\n\nMěna může být koruna, euro nebo dolar. Jazyk je čeština, angličtina nebo němčina. Osoby, jízdy a výše jízdného se synchronizují přes iCloud a dají se sdílet s jiným Apple ID. Na Macu se nespouští.",
            shots: []
        ),
        CatalogApp(
            id: "cz.samekt.pozadi",
            name: "Odstranění pozadí",
            repo: "shaman12345677/Pozadi",
            storeURL: nil,
            appStore: false,
            platforms: ["macos", "windows"],
            subtitle: "Pozadí pryč z fotky",
            summary: "Odstraní pozadí z obrázku a nechá samotný objekt.",
            story: "Vezme fotografii a oddělí objekt od pozadí. Obrázek se přetáhne doleva, vpravo se ukáže výsledek s průhledným okolím.\n\nModel u2net je nastavený na obecné fotky. Volba Alpha Matting dorovná jemné okraje, třeba vlasy. Zpracování běží v aplikaci, snímek se nikam neodesílá.",
            shots: ["pozadi"]
        ),
        CatalogApp(
            id: "cz.samek.tiskarny",
            name: "Tiskárny",
            repo: "shaman12345677/Tiskarny",
            storeURL: nil,
            appStore: false,
            platforms: ["windows"],
            subtitle: "Stav síťových tiskáren",
            summary: "Jen pro Windows. Služba hlídá, jestli tiskárna tiskne, jakou hlásí chybu a kolik zbývá toneru.",
            story: "Běží jako služba na Windows Serveru a v prohlížeči ukáže síťové tiskárny. Stav bere přes SNMP, takže vidí tisk, chybu i toner u běžných strojů, když mají SNMP zapnuté.\n\nKdyž se stav zhorší, zapíše událost a může poslat e-mail. Měsíční report spočítá vytištěné strany. Služba si sama hlídá novou verzi na GitHubu.\n\nNa tomto Macu se nenainstaluje. K serveru se dá připojit i z iPhonu, ta aplikace v App Storu není.",
            shots: []
        ),
        CatalogApp(
            id: "com.mp3joiner.app",
            name: "MP3Joiner",
            repo: "shaman12345677/MP3Joiner",
            storeURL: nil,
            appStore: false,
            platforms: ["macos", "windows"],
            subtitle: "Spojení zvukových souborů",
            summary: "Spojí víc MP3 do jednoho souboru.",
            story: "Spojí několik MP3 do jedné stopy. Soubory se přetáhnou do okna a vybere se, jak se mají slepit.\n\nSpojit kopírováním jen naváže data za sebe, bez přepracování zvuku. Spojit a překódovat je složí znovu přes ffmpeg do jedné stopy v 128 kb/s, když původní soubory nemají stejný formát.",
            shots: ["mp3"]
        ),
        CatalogApp(
            id: "cz.samekt.mail-barvy-radku",
            name: "Mail barvy řádku",
            repo: "shaman12345677/mail-barvy-radku",
            storeURL: nil,
            appStore: false,
            platforms: ["macos"],
            subtitle: "Barva řádku podle vlajky v Mailu",
            summary: "V řádku nabídek podbarví zprávu v Mailu podle barvy vlajky.",
            story: "Sedí v řádku nabídek a obarví vybranou zprávu v Mailu podle barvy vlajky. Když vlajku sundáš, barvu smaže.\n\nVybranou zprávu kontroluje každé 2 sekundy, celou příchozí poštu jednou za minutu. Mail kvůli tomu nespouští. Sama se spustí, když Mail otevřeš, a skončí, když ho zavřeš.\n\nV nabídce vlajky jde ikonu v horní liště schovat, hlídání pozastavit a aplikaci ukončit. Novou verzi si bere z veřejného vydání na GitHubu.",
            shots: []
        ),
        CatalogApp(
            id: "cz.samekt.newfilemenu",
            name: "Nový soubor ve Finderu",
            repo: "shaman12345677/Finder-novy-soubor",
            storeURL: nil,
            appStore: false,
            platforms: ["macos"],
            subtitle: "Prázdný textový soubor ve Finderu",
            summary: "Ve Finderu vytvoří prázdný soubor Nový soubor.txt.",
            story: "Ve Finderu klikni pravým tlačítkem na složku a zvol Nový soubor. Stejnou akci spustí zkratka Control-Option-Command-N. Vytvoří se prázdný textový soubor a když název existuje, přidá se číslo.\n\nPo instalaci aplikaci jednou spusť a zapni rozšíření Finderu. Na Ploše, v Dokumentech a v iCloud Drive použij zkratku, Služby, nebo tlačítko Nový soubor na panelu Finderu.\n\nNovou verzi bere z veřejného vydání na GitHubu. Při odinstalaci launcher ukončí aplikaci i rozšíření, smaže zkratku a aplikaci přesune do Koše.",
            shots: []
        ),
    ]
}

struct InstalledApp: Sendable {
    let bundleID: String
    let name: String
    let version: String
    let url: URL
}

struct RemoteRelease: Sendable {
    let tag: String
    let assetName: String?
    let assetURL: URL?
    let assetSHA512: String?
    let windowsOnly: Bool
    let published: Date?
}

enum ReleaseLookup: Sendable {
    case none
    /// GitHub API selhalo / rate limit / decode — `reason` pro UI.
    case unavailable(reason: String)
    case release(RemoteRelease)
}

enum VersionCompare {
    static func parts(_ raw: String) -> [Int] {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.first?.lowercased() == "v" {
            text.removeFirst()
        }
        let head = text.split(separator: "-").first.map(String.init) ?? text
        return head.split(separator: ".").map { piece in
            Int(piece.prefix { $0.isNumber }) ?? 0
        }
    }

    static func compare(_ lhs: String, _ rhs: String) -> ComparisonResult {
        let a = parts(lhs)
        let b = parts(rhs)
        let count = max(a.count, b.count)
        for index in 0..<count {
            let left = index < a.count ? a[index] : 0
            let right = index < b.count ? b[index] : 0
            if left < right { return .orderedAscending }
            if left > right { return .orderedDescending }
        }
        return .orderedSame
    }
}

enum MacAsset {
    static func pick(from assets: [(name: String, url: String)]) -> (name: String, url: String)? {
        let usable = assets.filter { item in
            let name = item.name.lowercased()
            if name.hasSuffix(".blockmap") || name.hasSuffix(".yml") || name.hasSuffix(".yaml") {
                return false
            }
            if name.contains("win") || name.hasSuffix(".exe") || name.hasSuffix(".msi") {
                return false
            }
            return name.hasSuffix(".dmg") || name.hasSuffix(".zip")
        }
        return usable.max { rank($0.name) < rank($1.name) }
    }

    static func windowsOnly(_ names: [String]) -> Bool {
        let packages = names.filter { name in
            let lower = name.lowercased()
            if lower.hasSuffix(".blockmap") || lower.hasSuffix(".yml") || lower.hasSuffix(".yaml") {
                return false
            }
            return lower.hasSuffix(".exe") || lower.hasSuffix(".msi") || lower.hasSuffix(".dmg") || lower.hasSuffix(".zip")
        }
        guard !packages.isEmpty else { return false }
        return packages.allSatisfy { name in
            let lower = name.lowercased()
            return lower.hasSuffix(".exe") || lower.hasSuffix(".msi") || lower.contains("win")
        }
    }

    private static func rank(_ name: String) -> Int {
        let lower = name.lowercased()
        var score = 0
        if lower.hasSuffix(".dmg") { score += 20 }
        if lower.hasSuffix(".zip") { score += 10 }
        if lower.contains("macos") || lower.contains("mac") || lower.contains("darwin") { score += 8 }
        #if arch(arm64)
        if lower.contains("arm64") || lower.contains("aarch64") { score += 6 }
        if lower.contains("x64") || lower.contains("x86_64") || lower.contains("intel") { score -= 6 }
        #else
        if lower.contains("x64") || lower.contains("x86_64") || lower.contains("intel") { score += 6 }
        if lower.contains("arm64") || lower.contains("aarch64") { score -= 6 }
        #endif
        if lower.contains("notarized") { score += 3 }
        if lower.contains("universal") { score += 2 }
        if lower.contains("professional") { score -= 5 }
        if lower.contains("win") { score -= 50 }
        return score
    }

    static func version(in name: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: #"\d+\.\d+(?:\.\d+)?"#) else { return nil }
        let range = NSRange(name.startIndex..., in: name)
        guard let match = regex.firstMatch(in: name, range: range),
              let found = Range(match.range, in: name) else { return nil }
        return String(name[found])
    }

    static func version(inYml text: String) -> String? {
        for line in text.split(whereSeparator: \.isNewline) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard trimmed.hasPrefix("version:") else { continue }
            let value = trimmed.dropFirst("version:".count)
                .trimmingCharacters(in: .whitespaces)
                .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            return value.isEmpty ? nil : value
        }
        return nil
    }
}
