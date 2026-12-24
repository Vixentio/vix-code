#!/bin/sh
# Signs and publishes a release that `scripts/release-mac.sh --sign-later` built and notarized. It asks for the updater
# key's password at a hidden prompt, shows what will be public, and publishes only after a typed yes. Installed copies
# start updating as soon as it's published. docs/releasing.md has the whole procedure.
#
# Usage: scripts/publish-mac.sh [--notes <file>] <version>
#   TAURI_SIGNING_PRIVATE_KEY_PATH  the updater's private key; default ~/.tauri/vix-code-updater.key.
set -eu

usage() { echo "usage: scripts/publish-mac.sh [--notes <file>] <version>" >&2; exit 2; }
fail() { echo "error: $*" >&2; exit 1; }

notes=""
if [ "${1:-}" = --notes ]; then [ $# -ge 2 ] || usage; notes="$2"; shift 2; fi
[ $# = 1 ] || usage
version="$1"
if [ -n "$notes" ]; then
  [ -f "$notes" ] || fail "No notes file at $notes."
  notes="$(cd "$(dirname "$notes")" && pwd)/$(basename "$notes")"
fi
[ -t 0 ] || fail "Run this in a terminal: it asks for the key's password and for a yes."

cd "$(dirname "$0")/.."
feed_tool=scripts/lib/release-feed.mjs
key_file=src-tauri/updater.key.pub
repo=Vixentio/vix-code
out="$PWD/build/release/$version"
tarball="Vix-Code-$version-aarch64.app.tar.gz"
dmg="Vix-Code-macOS-arm64.dmg"
key="${TAURI_SIGNING_PRIVATE_KEY_PATH:-$HOME/.tauri/vix-code-updater.key}"

node "$feed_tool" check-version "$version" || exit 1
[ -f "$out/commit" ] && [ -f "$out/$tarball" ] || fail "$out isn't a release built with --sign-later."
[ -f "$key" ] || fail "No updater key at $key."
(cd "$out" && shasum -a 256 -c "$dmg.sha256" >/dev/null) || fail "The DMG isn't the one that was built."
xcrun stapler validate "$out/$dmg" >/dev/null || fail "The DMG isn't notarized."

work="$(mktemp -d)"
trap 'stty echo 2>/dev/null || true; rm -rf "$work"' EXIT
trap 'exit 1' INT TERM
tar -xzf "$out/$tarball" -C "$work"
xcrun stapler validate "$work/Vix Code.app" >/dev/null || fail "The app in the update isn't notarized."
codesign --verify --deep --strict "$work/Vix Code.app" || fail "The app in the update doesn't verify."

# A release must be newer than what the feed offers today; before the first release there is no feed (404).
code="$(curl -sS -L --proto '=https' --max-time 30 -o "$work/live.json" -w '%{http_code}' "$(node "$feed_tool" feed-url)")" || code=000
case "$code" in
  200) previous="$(node "$feed_tool" feed-version "$work/live.json")" || fail "The published feed doesn't parse." ;;
  404) previous="" ;;
  *) fail "Couldn't read the published feed (HTTP $code)." ;;
esac
node "$feed_tool" check-version "$version" "$previous" || exit 1

# The release's tag has to hold the source it was built from, so that source is public before the app is.
public="$(gh api "repos/$repo/commits/main" --jq '.sha + " " + .commit.tree.sha')" || fail "Couldn't read $repo's main branch."
[ "${public#* }" = "$(git rev-parse "$(cat "$out/commit")^{tree}")" ] \
  || fail "$repo's main branch doesn't hold the files this release was built from. Push them there first."

stty -echo # before the prompt, so nothing typed is ever shown
printf 'Updater key password (nothing shows as you type): '
IFS= read -r password; stty echo; echo
rm -f "$out/$tarball.sig"
# Bound to the version, which the app's requireSignedVersion checks against latest.json.
TAURI_SIGNING_PRIVATE_KEY_PATH="$key" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$password" \
  npx --no-install tauri signer sign --app-version "$version" "$out/$tarball" >/dev/null \
  || fail "Signing the update failed. Is the password right?"
unset password
node "$feed_tool" check-signature "$out/$tarball.sig" "$key_file" "$version" || exit 1
node "$feed_tool" write "$out/latest.json" "$version" "$notes" darwin-aarch64 \
  "$(node "$feed_tool" asset-url "$version" "$tarball")" "$out/$tarball.sig"

echo
echo "Vix Code $version is signed. Publishing puts it on github.com/$repo, where anyone can download it,"
echo "and copies that are installed update to it (they have ${previous:-no version to update from} now)."
printf 'Type yes to publish: '
IFS= read -r answer
[ "$answer" = yes ] || { echo "Not published. The signed files are in $out."; exit 0; }

# A draft first, so nobody gets a half uploaded release.
if [ -n "$notes" ]; then set -- --notes-file "$notes"; else set -- --notes "Vix Code $version"; fi
gh release create "v$version" --repo "$repo" --target "${public%% *}" --draft --title "Vix Code $version" "$@" \
  "$out/$dmg" "$out/$dmg.sha256" "$out/$tarball" "$out/latest.json" >/dev/null
gh release edit "v$version" --repo "$repo" --draft=false --latest >/dev/null
echo "Published: https://github.com/$repo/releases/tag/v$version"
echo "In Vix Code: Settings > General > Updates > Check now."
