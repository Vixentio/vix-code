#!/bin/sh
# Voice input's helper, built and signed as a release has it, inside a stand-in for Vix Code: the core's test program
# in the app executable's place. Checks the entitlements, and that the core can start the real helper and nobody else
# can. It opens no microphone and macOS asks nothing (it asks for a language macOS doesn't have). No full app build.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
identity="${APPLE_SIGNING_IDENTITY:--}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM
sh "$root/scripts/build-voice-helper.sh"
tests="$(cd "$root/src-tauri" && cargo test --offline --lib --no-run --message-format=json 2>/dev/null \
  | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{for(const l of t.split("\n")){try{const m=JSON.parse(l);if(m.executable&&m.profile.test&&m.target.name==="vix_code_lib")console.log(m.executable)}catch{}}})')"
[ -x "$tests" ] || { echo "error: the core's tests didn't build." >&2; exit 1; }
app="$work/Vix Code.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Helpers"
cp "$tests" "$app/Contents/MacOS/vix-code"
cp -R "$root/build/voice/Vix Code Voice.app" "$app/Contents/Helpers/"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>ai.vixentio.code</string><key>CFBundleExecutable</key><string>vix-code</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>
PLIST
codesign --force --options runtime --sign "$identity" "$app"
codesign --verify --deep --strict "$app"
sh "$root/scripts/check-entitlements.sh" "$app"
"$app/Contents/MacOS/vix-code" --ignored --exact voice::macos::tests::the_real_helper_answers_the_app_around_it --nocapture
answer="$("$app/Contents/Helpers/Vix Code Voice.app/Contents/MacOS/vix-code-voice" listen tlh < /dev/null)" && { echo "error: the helper ran for this script." >&2; exit 1; }
[ "$answer" = '{"event":"refused"}' ] || { echo "error: the helper answered $answer" >&2; exit 1; }
echo "Started from anywhere else, the helper refuses."
