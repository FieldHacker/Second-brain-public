#!/bin/bash
# Builds "Second Brain.app" from SecondBrain.swift with Apple's command line tools, and swaps it into place.
# Used by the installer and by the app itself when the PC has a newer version.
#   bash build.sh <folder with SecondBrain.swift and icon.png> <path of the .app> [source hash]
set -euo pipefail
SRC="$1"; OUT="$2"; HASH="${3:-}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
APP="$TMP/Second Brain.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
xcrun swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos12.0" -o "$APP/Contents/MacOS/SecondBrain" \
  "$SRC/SecondBrain.swift" -framework AppKit -framework WebKit
if [ -f "$SRC/icon.png" ]; then   # every size macOS asks for, from the 1024 px picture
  SET="$TMP/AppIcon.iconset"; mkdir -p "$SET"
  for s in 16 32 128 256 512; do
    sips -z "$s" "$s" "$SRC/icon.png" --out "$SET/icon_${s}x${s}.png" >/dev/null
    sips -z "$((s * 2))" "$((s * 2))" "$SRC/icon.png" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$SET" -o "$APP/Contents/Resources/AppIcon.icns" || echo "couldn't make the icon; the app works without it"
fi
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.example.secondbrain</string>
  <key>CFBundleName</key><string>Second Brain</string>
  <key>CFBundleDisplayName</key><string>Second Brain</string>
  <key>CFBundleExecutable</key><string>SecondBrain</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>${HASH:-dev}</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSLocalNetworkUsageDescription</key><string>Second Brain copies your notes from your PC over Tailscale.</string>
  <key>SBSourceHash</key><string>${HASH}</string>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist" >/dev/null
codesign --force --sign - "$APP" >/dev/null 2>&1 || echo "couldn't sign the app; it still runs on this Mac"
# into place: the running app keeps working from the old copy until it restarts
mkdir -p "$(dirname "$OUT")"
rm -rf "$OUT.new" "$OUT.old"
ditto "$APP" "$OUT.new"
if [ -d "$OUT" ]; then mv "$OUT" "$OUT.old"; fi
mv "$OUT.new" "$OUT"
rm -rf "$OUT.old"
echo "built $OUT ${HASH:+($HASH)}"
