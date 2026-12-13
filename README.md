# Seznam Aplikací

Launcher vlastních aplikací. Katalog a aktualizace z anonymních veřejných GitHub Releases.

| Platforma | Složka | Build |
|-----------|--------|--------|
| macOS | `Sources/`, `./build.sh` | na Macu (SwiftUI). Aktuálně 1.0.5. |
| Windows | `windows/` | GitHub Actions `windows-latest` (installer + portable zip, x64 i arm64). |

Sdílený katalog: `catalog/apps.json`.

- macOS: viz `build.sh`, notarizace volitelně přes `CODESIGN_IDENTITY` / `NOTARY_PROFILE`.
- Windows: `windows/README.md` — **SmartScreen** (zatím bez podpisu kódu), cesty `%APPDATA%\SeznamAplikaci` a `%LOCALAPPDATA%\Programs\SeznamAplikaci`, release tagem `v*`.
