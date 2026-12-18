#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
ARCH="$(uname -m)"
case "$ARCH" in
  arm64) TARGET=arm64-apple-macos15.0 ;;
  x86_64) TARGET=x86_64-apple-macos15.0 ;;
  *) echo "neznámá architektura $ARCH" >&2; exit 1 ;;
esac
SDK="$(xcrun --show-sdk-path)"
APP="Seznam Aplikací.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/shots" "$APP/Contents/Resources/icons"
cp Info.plist "$APP/Contents/Info.plist"
cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
cp Resources/shots/*.png "$APP/Contents/Resources/shots/"
cp Resources/icons/*.png "$APP/Contents/Resources/icons/"
xcrun swiftc -parse-as-library -O -target "$TARGET" -sdk "$SDK" \
  -framework SwiftUI -framework AppKit \
  -o "$APP/Contents/MacOS/Launcher" \
  Sources/Catalog.swift \
  Sources/Library.swift \
  Sources/LauncherApp.swift \
  Sources/SelfUpdate.swift \
  Sources/CursorFeed.swift \
  Sources/DownloadSecurity.swift

# Hardened runtime + entitlements: nastav CODESIGN_IDENTITY (Developer ID Application: …).
# Notarizace: NOTARY_PROFILE = jméno profilu z `xcrun notarytool store-credentials`.
if [[ -n "${CODESIGN_IDENTITY:-}" ]]; then
  codesign --force --options runtime --timestamp \
    --entitlements Launcher.entitlements \
    --sign "$CODESIGN_IDENTITY" \
    "$APP"
  codesign --verify --deep --strict "$APP"
  echo "podepsáno: $CODESIGN_IDENTITY (hardened runtime)"
  if [[ -n "${NOTARY_PROFILE:-}" ]]; then
    ZIP="${APP%.app}-submit.zip"
    /usr/bin/ditto -c -k --keepParent "$APP" "$ZIP"
    xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY_PROFILE" --wait
    xcrun stapler staple "$APP"
    rm -f "$ZIP"
    echo "notarizováno"
  fi
else
  echo "varování: CODESIGN_IDENTITY není nastavené — app není podepsaná (hardened runtime se neaplikuje)" >&2
fi
echo "hotovo: $APP"
