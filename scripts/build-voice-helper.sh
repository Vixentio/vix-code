#!/bin/sh
# Builds and signs "Vix Code Voice.app", the small helper voice input runs in (voice/, docs/architecture.md › Voice
# input), at build/voice/. It has the one entitlement in Vix Code, the microphone (voice/voice.entitlements), so it is
# signed here: Tauri's own `entitlements` setting would give it to the app, the engine and the agents' guard as well.
# The Mac build scripts call this, then put it in the app with src-tauri/tauri.voice.conf.json.
#
# Signing: APPLE_SIGNING_IDENTITY, as for the app; ad hoc without it. Needs the macOS 26 SDK (Xcode 26) or later.
set -eu
[ "$(uname -s)" = Darwin ] || { echo "This script builds on a Mac." >&2; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"
identity="${APPLE_SIGNING_IDENTITY:--}"
case "$(xcrun --sdk macosx --show-sdk-version)" in
  1?|1?.*|2[0-5]|2[0-5].*) echo "Voice input needs the macOS 26 SDK (Xcode 26) or later." >&2; exit 1 ;;
esac
helper="$root/build/voice/Vix Code Voice.app"
rm -rf "$root/build/voice"
mkdir -p "$helper/Contents/MacOS"
cp "$root/voice/Info.plist" "$helper/Contents/Info.plist"
xcrun swiftc -O -swift-version 6 -target "$(uname -m)-apple-macos26.0" "$root"/voice/Sources/*.swift -o "$helper/Contents/MacOS/vix-code-voice"
set -- --force --options runtime --entitlements "$root/voice/voice.entitlements" --sign "$identity"
[ "$identity" = - ] || set -- "$@" --timestamp
codesign "$@" "$helper"
codesign --verify --strict "$helper"
echo "Built the voice helper: $helper"
