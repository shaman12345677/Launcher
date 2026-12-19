# Seznam Aplikací

Launcher vlastních aplikací. Katalog a aktualizace z anonymních veřejných GitHub Releases.

| Platforma | Složka | Build |
|-----------|--------|--------|
| macOS | `Sources/`, `./build.sh` | na Macu (SwiftUI). Aktuálně 1.0.17. |
| Windows | `windows/` | GitHub Actions `windows-latest` (installer + portable zip, x64 i arm64). |

Sdílený katalog: `catalog/apps.json`.

- macOS: viz `build.sh`, notarizace volitelně přes `CODESIGN_IDENTITY` / `NOTARY_PROFILE`.
- Windows: `windows/README.md` — **SmartScreen** (zatím bez podpisu kódu), nastavení `%APPDATA%\SeznamAplikaci`, instalace app i NSIS do `%ProgramFiles%\SeznamAplikaci`, release tagem `v*`.
