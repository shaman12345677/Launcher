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
APP="Aplikace.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/shots" "$APP/Contents/Resources/icons"
cp Info.plist "$APP/Contents/Info.plist"
cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
cp Resources/shots/*.png "$APP/Contents/Resources/shots/"
cp Resources/icons/*.png "$APP/Contents/Resources/icons/"
xcrun swiftc -parse-as-library -O -target "$TARGET" -sdk "$SDK" \
  -framework SwiftUI -framework AppKit \
  -o "$APP/Contents/MacOS/Launcher" \
  Sources/Catalog.swift Sources/Library.swift Sources/LauncherApp.swift Sources/SelfUpdate.swift Sources/CursorFeed.swift
echo "hotovo: $APP"
