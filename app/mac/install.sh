#!/bin/bash
# Installs Second Brain for Mac: a menu bar app with its own copy of your brain, synced from your PC over
# Tailscale, that starts when you log in and updates itself from the PC. Safe to run again.
#   curl -fsS http://<your PC's Tailscale address>:8767/install | bash
set -euo pipefail
# all in one function, so bash has read the whole script before anything runs (it arrives through a pipe)
main() {
SERVER="@@SERVER@@"
SUPPORT="$HOME/Library/Application Support/SecondBrain"
APP="$HOME/Applications/Second Brain.app"
LABEL="com.example.secondbrain"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Installing Second Brain from $SERVER"
if ! xcrun --find swiftc >/dev/null 2>&1; then
  echo "This needs Apple's command line tools. An installer opens now; run this command again when it finishes."
  xcode-select --install >/dev/null 2>&1 || true
  exit 1
fi
mkdir -p "$SUPPORT/src" "$HOME/Applications" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
for f in SecondBrain.swift build.sh icon.png; do curl -fsS "$SERVER/app/$f" -o "$SUPPORT/src/$f"; done
HASH="$(curl -fsS "$SERVER/app/hash")"
echo "Building the app (about a minute)..."
bash "$SUPPORT/src/build.sh" "$SUPPORT/src" "$APP" "$HASH"
printf '{"server": "%s"}\n' "$SERVER" > "$SUPPORT/config.json"
cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$APP/Contents/MacOS/SecondBrain</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
PLISTEOF
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
for i in 1 2 3 4 5; do launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && break; sleep 1; done
sleep 2
open "$APP"
echo
echo "Done. Second Brain is in your menu bar (the black hole) and in ~/Applications, and starts when you log in."
echo "Your notes are copied to ~/Second Brain. The PC stays the original: edit notes there, or in Apple Notes."
echo "To remove it: launchctl bootout gui/\$(id -u)/$LABEL; rm -rf \"$APP\" \"$PLIST\" \"$SUPPORT\""
}
main "$@"
