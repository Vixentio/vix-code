#!/bin/sh
# An internal build of Vix Code for this Mac: a Release app with the engine built from Vixentio's app repository,
# pointed at the backend the Mac app's own Release configuration names. For use inside the team, on the Mac that
# built it. It is not a release: nothing is notarized, and nothing is uploaded or installed.
#
# Usage: scripts/internal-build-mac.sh <checkout of Vixentio's app repository> [--local]
#   --local   point the build at the local stack named by VIXCODE_BACKEND_URL / VIXCODE_BACKEND_KEY instead, to
#             check a Release build without a production account.
# Google sign-in: on for the production build (production Auth lists the three loopback redirect addresses since
# 2026-12-19); VIXCODE_GOOGLE_SIGN_IN=off builds without it. A --local build has it only when the variable says on.
# Signing: ad hoc by default. Set APPLE_SIGNING_IDENTITY to a Developer ID Application identity in your login
# Keychain to sign with it; macOS then keeps treating later builds as the same app (a saved session is read
# without a Keychain prompt after each new build).
set -eu
app_repo="${1:?usage: scripts/internal-build-mac.sh <checkout of the app repository> [--local]}"
mode="${2:-}"
[ "$(uname -s)" = Darwin ] || { echo "This script builds on a Mac." >&2; exit 1; }
[ -f "$app_repo/Packages/VixentioHost/Package.swift" ] || { echo "$app_repo isn't a checkout of the app repository." >&2; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"
app_repo="$(cd "$app_repo" && pwd)"

(cd "$root" && npm run notices:check)

if [ "$mode" = "--local" ]; then
  : "${VIXCODE_BACKEND_URL:?--local needs VIXCODE_BACKEND_URL (scripts/real-check-stack.sh up prints it)}"
  : "${VIXCODE_BACKEND_KEY:?--local needs VIXCODE_BACKEND_KEY}"
else
  # The project address and the publishable key the Mac app ships with. Neither is a secret; the app refuses any
  # other kind of key (src-tauri/src/config.rs).
  config="$app_repo/Config/Release.xcconfig"
  value() { sed -n "s/^$1[[:space:]]*=[[:space:]]*//p" "$config" | sed 's/\$()//g' | head -1; }
  VIXCODE_BACKEND_URL="$(value VIXENTIO_BACKEND_URL)"
  VIXCODE_BACKEND_KEY="$(value VIXENTIO_BACKEND_PUBLISHABLE_KEY)"
  [ -n "$VIXCODE_BACKEND_URL" ] && [ -n "$VIXCODE_BACKEND_KEY" ] || { echo "Couldn't read the backend from $config." >&2; exit 1; }
  VIXCODE_GOOGLE_SIGN_IN="${VIXCODE_GOOGLE_SIGN_IN:-on}"
fi
VIXCODE_GOOGLE_SIGN_IN="${VIXCODE_GOOGLE_SIGN_IN:-off}"
case "$VIXCODE_GOOGLE_SIGN_IN" in on|off) ;; *) echo "VIXCODE_GOOGLE_SIGN_IN is on or off." >&2; exit 1 ;; esac
export VIXCODE_BACKEND_URL VIXCODE_BACKEND_KEY VIXCODE_GOOGLE_SIGN_IN
case "$VIXCODE_BACKEND_KEY" in sb_publishable_*) ;; *) echo "The key isn't a publishable key." >&2; exit 1 ;; esac

echo "Building the engine from $app_repo ($(git -C "$app_repo" rev-parse --short HEAD))"
engine="$root/build/internal/engine"
rm -rf "$engine" && mkdir -p "$engine"
scratch="$app_repo/build/spm-internal"
(cd "$app_repo/Packages/VixentioHost" && xcrun swift build -c release --scratch-path "$scratch/host" --product vixentio-sidecar)
(cd "$app_repo/Packages/VixentioDeveloper" && xcrun swift build -c release --scratch-path "$scratch/developer" --product vixentio-agent-guard)
cp "$scratch/host/release/vixentio-sidecar" "$scratch/developer/release/vixentio-agent-guard" "$engine/"
sh "$root/scripts/link-engine.sh" "$engine"

echo "Building Vix Code for $VIXCODE_BACKEND_URL (Google sign-in $VIXCODE_GOOGLE_SIGN_IN)"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/build/cargo-target}"
export APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}"
# Voice input's helper is signed on its own, with the microphone; Tauri copies it in as it is.
sh "$root/scripts/build-voice-helper.sh"
(cd "$root" && npm run tauri -- build --bundles app --config src-tauri/tauri.voice.conf.json)
built="$CARGO_TARGET_DIR/release/bundle/macos/Vix Code.app"
[ -d "$built" ] || { echo "The build finished without $built." >&2; exit 1; }
out="$root/build/internal/Vix Code.app"
rm -rf "$out" && cp -R "$built" "$out"
codesign --verify --deep --strict "$out"
sh "$root/scripts/check-entitlements.sh" "$out"
echo "Built: $out"
if [ "$APPLE_SIGNING_IDENTITY" = - ]; then
  echo "Signed ad hoc: macOS will ask about the Keychain, and voice input about the microphone, once after each new build."
else
  echo "Signed as: $(codesign -dv "$out" 2>&1 | sed -n 's/^Authority=//p' | head -1)"
fi
echo "To use it: quit any running Vix Code, then drag it to /Applications yourself."
