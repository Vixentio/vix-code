#!/bin/sh
# Builds "Vix Code Demo.app" (demo/README.md): the web app's demo build in a small Swift window. It has no Rust part,
# never signs in, never calls a server and never starts the engine or an agent. Prints the app's path.
#   scripts/demo-build-mac.sh
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/build/demo"
app="$out/Vix Code Demo.app"

(cd "$root" && npm run build:demo -w app >/dev/null)
[ -f "$root/app/dist-demo/index.html" ] || { echo "The demo build didn't write app/dist-demo." >&2; exit 1; }

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
xcrun swiftc -O -target arm64-apple-macos14 -framework AppKit -framework WebKit \
  "$root/demo/mac/main.swift" -o "$app/Contents/MacOS/Vix Code Demo"
cp -R "$root/app/dist-demo" "$app/Contents/Resources/web"
cp "$root/demo/mac/DemoIcon.icns" "$app/Contents/Resources/AppIcon.icns"
version=$(node -p "require('$root/app/package.json').version")

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Vix Code Demo</string>
  <key>CFBundleDisplayName</key><string>Vix Code Demo</string>
  <key>CFBundleIdentifier</key><string>ai.vixentio.code.demo</string>
  <key>CFBundleExecutable</key><string>Vix Code Demo</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSHumanReadableCopyright</key><string>Sample data only. AGPL-3.0 licence.</string>
</dict>
</plist>
PLIST

codesign --force --sign - "$app" >/dev/null 2>&1
codesign --verify "$app"
echo "$app"
