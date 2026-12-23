#!/bin/sh
# Every executable in a built Vix Code has exactly the entitlements it should: the voice helper the microphone, and
# nothing else any. The microphone was the owner's decision (21 December 2026); a release adds none without one.
# Usage: scripts/check-entitlements.sh <Vix Code.app>
set -eu
app="${1:?usage: scripts/check-entitlements.sh <Vix Code.app>}"
voice="Contents/Helpers/Vix Code Voice.app/Contents/MacOS/vix-code-voice"
only_microphone='{"com.apple.security.device.audio-input":true}'
fail() { echo "error: $*" >&2; exit 1; }
list="$(mktemp)"
trap 'rm -f "$list"' EXIT INT TERM
find "$app" -type f -print > "$list"
found=0
while IFS= read -r file; do
  case "$(file -b "$file")" in *Mach-O*) ;; *) continue ;; esac
  name="${file#"$app"/}"
  has="$(codesign -d --entitlements - --xml "$file" 2>/dev/null)" || fail "$name: its signature can't be read."
  if [ -n "$has" ]; then has="$(printf '%s' "$has" | plutil -convert json -o - -)" || fail "$name: its entitlements can't be read."; fi
  if [ "$name" = "$voice" ]; then
    [ "$has" = "$only_microphone" ] || fail "The voice helper's entitlements are ${has:-none}; it has the microphone and nothing else."
    found=1
  elif [ -n "$has" ] && [ "$has" != "{}" ]; then
    fail "$name has entitlements ($has); a release adds none without a decision."
  fi
done < "$list"
[ "$found" = 1 ] || fail "The voice helper isn't in the app."
echo "Entitlements: the microphone for the voice helper, none for anything else."
