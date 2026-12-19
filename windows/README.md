# Seznam Aplikací — Windows

Launcher a seznam vlastních aplikací. macOS verze zůstává nativní Swift (`Sources/`, `./build.sh`). Windows je Electron v `windows/`, aby šel build v GitHub Actions na `windows-latest` a bezpečnostní logika updateru šla testovat i na Linuxu.

Sdílený katalog je `catalog/apps.json` (id musí sedět se `Sources/Catalog.swift`).

## Co umí

- Katalog, mřížka/seznam, pin, skrytí, vzhled, kontrola při startu
- Aktualizace z **anonymních** veřejných GitHub Releases (žádný `Authorization`, žádný ambient `GITHUB_TOKEN`)
- Při 401/403 jedna anonymní retry; 403/429 s vyčerpanou kvótou je rate limit, ne „auth“
- Fallback `https://github.com/<repo>/releases/latest` → redirect na tag (finální URL znovu na allowlistu)
- **Povinný SHA256SUMS** (nebo sidecar `*.sha256`) před instalací i self-update
- Bezpečné rozbalení ZIP (zip-slip / symlink zakázány)
- Katalogové app do `%ProgramFiles%\SeznamAplikaci\<id>\` a zápis do Windows Nastavení → Aplikace včetně velikosti
- Instalátor launcheru jednou povolí zápis jen aktuálnímu uživateli do `SeznamAplikaci`; další katalogové instalace už UAC u každé app nechtějí
- Staré kopie v `%LOCALAPPDATA%\Programs\SeznamAplikaci\` launcher pořád spustí; tlačítko PŘESUNOUT (i bez nové verze) je přesune do Program Files
- Nastavení v `%APPDATA%\SeznamAplikaci\`
- Self-update launcheru ze stejného repa (`shaman12345677/Launcher`)
- Cursor z oficiálního API (allowlist CDN; Cursor nepublikuje SHA256SUMS)

Aplikace, které mají jen macOS balíček, uvidíš jako **JEN MACOS**. iPhone/App Store položky se nestahují.

## SmartScreen (není podpis kódu)

Windows exe **nejsou Authenticode podepsané** — uživatel zatím nemá kódovací certifikát. Po stažení může Windows Defender SmartScreen ukázat:

> Windows ochránil váš počítač

Postup: **Další informace** → **Přesto spustit**. Hash z `SHA256SUMS` na GitHub Release ověřte před spuštěním:

```powershell
Get-FileHash .\SeznamAplikaci-1.0.19-win-x64-setup.exe -Algorithm SHA256
```

Až bude certifikát, doplní se `CSC_LINK` / `CSC_KEY_PASSWORD` do Actions secrets a `forceCodeSigning` se zapne. Do té doby workflow nastavuje `CSC_IDENTITY_AUTO_DISCOVERY=false`.

## Vývoj

```powershell
cd windows
npm ci
npm test          # Linux i Windows, bez Electron okna
npm start         # UI (vyžaduje Windows nebo xvfb+wine — na Macu to není Win build)
```

## Release

Tag spustí `.github/workflows/release-windows.yml` na **windows-latest** (Mac host Win artefakty nepostaví).

```bash
git checkout cursor/security-hardening-b410   # po mergi main
# sjednoť verzi v windows/package.json a Info.plist
git tag v1.0.19
git push origin v1.0.19
```

Nebo ručně: Actions → **Release Windows** → `workflow_dispatch` s tagem existujícího releasu (přihraje setup/portable a **sloučí** `SHA256SUMS` s Mac assety, nepřepíše je).

Artefakty:

- `SeznamAplikaci-<ver>-win-x64-setup.exe`
- `SeznamAplikaci-<ver>-win-arm64-setup.exe`
- `SeznamAplikaci-<ver>-win-x64-portable.zip`
- `SeznamAplikaci-<ver>-win-arm64-portable.zip`
- `SHA256SUMS`

Portable zip rozbal a spusť `Seznam Aplikací.exe`. Instalátor je NSIS **per-machine** (Program Files, UAC při instalaci launcheru).

Ikona zástupce na ploše bere resource z `.exe` — `win.signAndEditExecutable` musí zůstat zapnuté (rcedit zapíše `build/icon.ico` do exe; podpis kódu pořád není povinný).
