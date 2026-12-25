#!/bin/sh
# A public macOS release of Vix Code: the production Release app (backend from the app repository's Release
# configuration, Google sign-in on, the engine built from the given checkout), signed with Developer ID and the
# hardened runtime, notarized and stapled, with the updater's files (the .app.tar.gz, its .sig, latest.json) and a
# DMG. It uploads nothing: it ends by printing what to upload, and where. docs/releasing.md has the whole procedure.
#
# Usage: scripts/release-mac.sh [--dry-run | --sign-later] [--notes <file>] <checkout of Vixentio's app repository> <version>
#   --dry-run       everything except notarizing; needs no keys. Signs ad hoc unless APPLE_SIGNING_IDENTITY is set,
#                   and signs the update only if the updater key variables below are set. Never for upload.
#   --sign-later    a real release, notarized, that needs no updater key: scripts/publish-mac.sh signs the update and
#                   publishes it, so the key and its password are never in the environment of a build.
#   --notes <file>  the release notes latest.json carries (plain text or Markdown); default "Vix Code <version>".
#
# From the environment (nothing else is read, and none of it is printed):
#   TAURI_SIGNING_PRIVATE_KEY_PATH and TAURI_SIGNING_PRIVATE_KEY_PASSWORD
#                           the updater's private key and its password, for `tauri signer sign` (a release needs them).
#   APPLE_SIGNING_IDENTITY  default "Developer ID Application: Saygin Saman (W49S3K9V48)" (ad hoc in a dry run).
#   VIXCODE_NOTARY_PROFILE  the notarytool Keychain profile; default VixentioNotary (the Mac app's).
#   VIXCODE_UPDATE_PUBKEY   the updater's public key; default the committed src-tauri/updater.key.pub.
#   CARGO_TARGET_DIR        default build/cargo-target.
#
# Apple silicon only (darwin-aarch64): it builds on this Mac's architecture. See docs/releasing.md, "Intel Macs".
set -eu

usage() { echo "usage: scripts/release-mac.sh [--dry-run | --sign-later] [--notes <file>] <app repository checkout> <version>" >&2; exit 2; }
fail() { echo "error: $*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

dry_run=0
sign_later=0
notes=""
app_repo=""
version=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1 ;;
    --sign-later) sign_later=1 ;;
    --notes) [ $# -ge 2 ] || usage; notes="$2"; shift ;;
    -*) usage ;;
    *) if [ -z "$app_repo" ]; then app_repo="$1"; elif [ -z "$version" ]; then version="$1"; else usage; fi ;;
  esac
  shift
done
[ -n "$app_repo" ] && [ -n "$version" ] || usage

[ "$(uname -s)" = Darwin ] || fail "This script builds on a Mac."
[ "$(uname -m)" = arm64 ] || fail "This script builds the Apple silicon release on an Apple silicon Mac."
[ "$(rustc -vV | sed -n 's/^host: //p')" = aarch64-apple-darwin ] || fail "Rust's host isn't aarch64-apple-darwin."
[ -f "$app_repo/Packages/VixentioHost/Package.swift" ] || fail "$app_repo isn't a checkout of the app repository."
root="$(cd "$(dirname "$0")/.." && pwd)"
app_repo="$(cd "$app_repo" && pwd)"
feed_tool="$root/scripts/lib/release-feed.mjs"
if [ -n "$notes" ]; then
  [ -f "$notes" ] || fail "No notes file at $notes."
  notes="$(cd "$(dirname "$notes")" && pwd)/$(basename "$notes")"
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM

# MARK: What this release is

step "Checking the version, the keys and the tree"
node "$feed_tool" check-version "$version" || exit 1
feed_url="$(node "$feed_tool" feed-url)"
platform=darwin-aarch64
triple=aarch64-apple-darwin
tarball="Vix-Code-$version-aarch64.app.tar.gz"
dmg="Vix-Code-macOS-arm64.dmg" # one stable name, so .../releases/latest/download/<dmg> is always the newest

# The updater's public key: baked into the build, and every update must be signed with its private half.
key_file="$work/updater.key.pub"
if [ -n "${VIXCODE_UPDATE_PUBKEY:-}" ]; then
  printf '%s\n' "$VIXCODE_UPDATE_PUBKEY" > "$key_file"
elif [ -f "$root/src-tauri/updater.key.pub" ]; then
  cp "$root/src-tauri/updater.key.pub" "$key_file"
else
  fail "No updater public key: commit src-tauri/updater.key.pub or set VIXCODE_UPDATE_PUBKEY (docs/releasing.md)."
fi
key_id="$(node "$feed_tool" key-id "$key_file")" || fail "The updater public key doesn't parse."
VIXCODE_UPDATE_PUBKEY="$(tr -d '[:space:]' < "$key_file")"
VIXCODE_UPDATE_FEED="$feed_url"
export VIXCODE_UPDATE_PUBKEY VIXCODE_UPDATE_FEED
echo "Updater key $key_id, feed $feed_url"

# The updater's private key is only ever named to `tauri signer sign`, through the environment.
sign_update=1
[ "$dry_run" = 0 ] || [ "$sign_later" = 0 ] || usage
if [ "$sign_later" = 1 ]; then
  sign_update=0
  unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH TAURI_SIGNING_PRIVATE_KEY_PASSWORD
elif [ -z "${TAURI_SIGNING_PRIVATE_KEY_PATH:-}${TAURI_SIGNING_PRIVATE_KEY:-}" ] || [ -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD+set}" ]; then
  if [ "$dry_run" = 1 ]; then
    sign_update=0
    echo "Dry run without the updater key: the update won't be signed (its latest.json can't be published)."
  else
    fail "Export TAURI_SIGNING_PRIVATE_KEY_PATH and TAURI_SIGNING_PRIVATE_KEY_PASSWORD first (docs/releasing.md)."
  fi
fi
if [ -n "${TAURI_SIGNING_PRIVATE_KEY_PATH:-}" ] && [ ! -f "$TAURI_SIGNING_PRIVATE_KEY_PATH" ]; then
  fail "TAURI_SIGNING_PRIVATE_KEY_PATH doesn't name a file."
fi

if [ "$dry_run" = 1 ]; then
  identity="${APPLE_SIGNING_IDENTITY:--}"
else
  identity="${APPLE_SIGNING_IDENTITY:-Developer ID Application: Saygin Saman (W49S3K9V48)}"
  case "$identity" in "Developer ID Application: "*) ;; *) fail "A release is signed with a Developer ID Application identity." ;; esac
  profile="${VIXCODE_NOTARY_PROFILE:-VixentioNotary}"
  [ -z "$(git -C "$root" status --porcelain)" ] || fail "The tree has uncommitted changes; release from a commit."
fi
echo "Signing as: $( [ "$identity" = - ] && echo "ad hoc (dry run)" || echo "$identity")"

# A release must be newer than what the feed offers today; before the first release there is no feed (404).
code="$(curl -sS -L --proto '=https' --max-time 30 -o "$work/live.json" -w '%{http_code}' "$feed_url" 2>/dev/null)" || code=000
case "$code" in
  200) previous="$(node "$feed_tool" feed-version "$work/live.json")" || fail "The published feed doesn't parse." ;;
  404) previous="" ;;
  *)
    [ "$dry_run" = 1 ] || fail "Couldn't read the published feed (HTTP $code); can't check the version is newer."
    echo "Couldn't read the published feed (HTTP $code); a dry run goes on without the check."
    previous=""
    ;;
esac
node "$feed_tool" check-version "$version" "$previous" || exit 1
echo "Version $version (the feed offers ${previous:-nothing yet})"

# MARK: Build

# The project address and the publishable key the Mac app ships with (src-tauri/src/config.rs refuses any other key).
config="$app_repo/Config/Release.xcconfig"
value() { sed -n "s/^$1[[:space:]]*=[[:space:]]*//p" "$config" | sed 's/\$()//g' | head -1; }
VIXCODE_BACKEND_URL="$(value VIXENTIO_BACKEND_URL)"
VIXCODE_BACKEND_KEY="$(value VIXENTIO_BACKEND_PUBLISHABLE_KEY)"
[ -n "$VIXCODE_BACKEND_URL" ] && [ -n "$VIXCODE_BACKEND_KEY" ] || fail "Couldn't read the backend from $config."
case "$VIXCODE_BACKEND_KEY" in sb_publishable_*) ;; *) fail "The key isn't a publishable key." ;; esac
VIXCODE_GOOGLE_SIGN_IN=on
export VIXCODE_BACKEND_URL VIXCODE_BACKEND_KEY VIXCODE_GOOGLE_SIGN_IN

(cd "$root" && npm run notices:check)

step "Building the engine from $app_repo ($(git -C "$app_repo" rev-parse --short HEAD))"
engine="$work/engine"
mkdir -p "$engine"
scratch="$app_repo/build/spm-internal"
(cd "$app_repo/Packages/VixentioHost" && xcrun swift build -c release --scratch-path "$scratch/host" --product vixentio-sidecar)
(cd "$app_repo/Packages/VixentioDeveloper" && xcrun swift build -c release --scratch-path "$scratch/developer" --product vixentio-agent-guard)
cp "$scratch/host/release/vixentio-sidecar" "$scratch/developer/release/vixentio-agent-guard" "$engine/"
sh "$root/scripts/link-engine.sh" "$engine" "$triple"

step "Building Vix Code $version for $VIXCODE_BACKEND_URL"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/build/cargo-target}"
# Tauri signs inside out (each sidecar, then the app) with the hardened runtime and, for a real identity, a secure
# timestamp. Its own notarizing and certificate import stay off: notarization is below, with the Keychain profile.
(
  unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH \
    APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
  export APPLE_SIGNING_IDENTITY="$identity"
  # Voice input's helper is signed on its own, with the one entitlement there is; Tauri copies it in as it is.
  sh "$root/scripts/build-voice-helper.sh"
  cd "$root" && npm run tauri -- build --bundles app --config src-tauri/tauri.voice.conf.json --config "{\"version\":\"$version\"}"
)
built="$CARGO_TARGET_DIR/release/bundle/macos/Vix Code.app"
[ -d "$built" ] || fail "The build finished without $built."
app="$work/Vix Code.app"
ditto "$built" "$app"

step "Checking the app"
plist="$app/Contents/Info.plist"
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")" = "$version" ] || fail "The app's version isn't $version."
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")" = ai.vixentio.code ] || fail "The bundle id changed."
main="$app/Contents/MacOS/vix-code"
grep -aqF "$VIXCODE_UPDATE_FEED" "$main" || fail "The feed address isn't baked into the app."
grep -aqF "$VIXCODE_UPDATE_PUBKEY" "$main" || fail "The updater key isn't baked into the app."
grep -aqF "$VIXCODE_BACKEND_URL" "$main" || fail "The backend address isn't baked into the app."
if grep -rqaF "service_role" "$app"; then fail "Found 'service_role' in the app."; fi
# The engine and the page carry the prefix itself (their secret scanners); a real key is the prefix and a long value.
if grep -rqaE "sb_secret_[A-Za-z0-9_-]{16,}" "$app"; then fail "Found a secret key in the app."; fi
[ -x "$app/Contents/MacOS/vixentio-sidecar" ] && [ -x "$app/Contents/MacOS/vixentio-agent-guard" ] || fail "The engine isn't in the app."

# Every piece of code: signed, hardened runtime, the identity, a secure timestamp (not for ad hoc).
find "$app" -type f -print > "$work/files"
count=0
while IFS= read -r file; do
  case "$(file -b "$file")" in *Mach-O*) ;; *) continue ;; esac
  count=$((count + 1))
  name="${file#"$app"/}"
  codesign --verify --strict "$file" || fail "$name: the signature doesn't verify."
  info="$(codesign -d --verbose=2 "$file" 2>&1)"
  case "$info" in *"flags="*"runtime"*) ;; *) fail "$name isn't signed with the hardened runtime." ;; esac
  if [ "$identity" != - ]; then
    case "$info" in *"Authority=$identity"*) ;; *) fail "$name isn't signed as $identity." ;; esac
    case "$info" in *"Timestamp="*) ;; *) fail "$name has no secure timestamp." ;; esac
  fi
done < "$work/files"
[ "$count" -ge 4 ] || fail "Found $count executables in the app; expected the app, the two engine executables and the voice helper."
# The microphone for the voice helper (the owner's decision, 21 December 2026), and nothing for anything else.
sh "$root/scripts/check-entitlements.sh" "$app" || exit 1
codesign --verify --deep --strict "$app" || fail "The app's signature doesn't verify."
echo "$count executables signed with the hardened runtime; the feed, key and backend are baked in."

# MARK: Notarize

# Right after stapling, Gatekeeper can still answer from before the ticket: ask again for up to a minute.
accepted() {
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if spctl -a -vv "$@" 2>&1 | grep -q "source=Notarized Developer ID"; then return 0; fi
    sleep 5
  done
  return 1
}
notarize() { # <file> <log>
  xcrun notarytool submit "$1" --keychain-profile "$profile" --wait --timeout 30m | tee "$2"
  grep -q "status: Accepted" "$2" || fail "Notarization of $(basename "$1") wasn't accepted (details: xcrun notarytool log <id> --keychain-profile $profile)."
}

if [ "$dry_run" = 0 ]; then
  step "Notarizing the app"
  ditto -c -k --keepParent "$app" "$work/Vix-Code.zip"
  notarize "$work/Vix-Code.zip" "$work/app-notary.txt"
  rm -f "$work/Vix-Code.zip"
  xcrun stapler staple "$app"
  accepted --type execute "$app" || fail "Gatekeeper doesn't accept the stapled app."
  codesign --verify --deep --strict "$app" || fail "The stapled app's signature doesn't verify."
fi

# MARK: The update and the download

out="$root/build/release/$version"
rm -rf "$out"
mkdir -p "$out"

step "Packing the update"
# The updater unpacks the archive's one top folder as the new app. No AppleDouble files or extended attributes.
COPYFILE_DISABLE=1 tar --no-mac-metadata -czf "$out/$tarball" -C "$work" "Vix Code.app"
mkdir "$work/unpacked"
tar -xzf "$out/$tarball" -C "$work/unpacked"
[ "$(ls "$work/unpacked")" = "Vix Code.app" ] || fail "The update archive's top folder isn't the app."
codesign --verify --deep --strict "$work/unpacked/Vix Code.app" || fail "The app in the update archive doesn't verify."
if [ "$dry_run" = 0 ]; then
  xcrun stapler validate "$work/unpacked/Vix Code.app" >/dev/null || fail "The app in the update archive lost its ticket."
fi
rm -rf "$work/unpacked"

if [ "$sign_update" = 1 ]; then
  # Bound to the version, which the app's requireSignedVersion checks against latest.json.
  (cd "$root" && npx --no-install tauri signer sign --app-version "$version" "$out/$tarball" >/dev/null) \
    || fail "Signing the update failed (the key or its password?)."
  [ -f "$out/$tarball.sig" ] || fail "The signer wrote no $tarball.sig."
  node "$feed_tool" check-signature "$out/$tarball.sig" "$key_file" "$version" || exit 1
  node "$feed_tool" write "$out/latest.json" "$version" "$notes" "$platform" \
    "$(node "$feed_tool" asset-url "$version" "$tarball")" "$out/$tarball.sig"
  echo "Signed with key $key_id for version $version."
else
  node "$feed_tool" write "$out/latest.json" "$version" "$notes" "$platform" \
    "$(node "$feed_tool" asset-url "$version" "$tarball")" --unsigned
fi

step "Building the DMG"
mkdir "$work/dmg"
ditto "$app" "$work/dmg/Vix Code.app"
ln -s /Applications "$work/dmg/Applications"
# The picture behind the two icons, and the window's size and places.
mkdir "$work/dmg/.background"
cp "$root/scripts/dmg/background.tiff" "$work/dmg/.background/background.tiff"
python3 -I "$root/scripts/dmg/layout.py" "Vix Code $version" "$work/dmg/.DS_Store" || fail "The disk image's layout couldn't be written."
hdiutil create -volname "Vix Code $version" -srcfolder "$work/dmg" -ov -format UDZO "$out/$dmg" >/dev/null
rm -rf "$work/dmg"
if [ "$identity" = - ]; then
  codesign --sign - "$out/$dmg"
else
  codesign --sign "$identity" --timestamp "$out/$dmg"
fi
if [ "$dry_run" = 0 ]; then
  notarize "$out/$dmg" "$work/dmg-notary.txt"
  xcrun stapler staple "$out/$dmg"
  accepted --type open --context context:primary-signature "$out/$dmg" || fail "Gatekeeper doesn't accept the DMG."
fi
(cd "$out" && shasum -a 256 "$dmg" > "$dmg.sha256" && shasum -a 256 -c "$dmg.sha256" >/dev/null) || fail "The DMG's checksum couldn't be written."

# MARK: What to upload

if [ "$dry_run" = 1 ]; then
  step "Dry run finished: $out"
  echo "Not notarized$( [ "$sign_update" = 1 ] || echo ", and the update isn't signed"). Don't upload any of it."
  ls -l "$out"
  exit 0
fi

if [ "$sign_later" = 1 ]; then
  git -C "$root" rev-parse HEAD > "$out/commit"
  step "Notarized: $out"
  ls -l "$out"
  echo "The update isn't signed yet. Next: scripts/publish-mac.sh${notes:+ --notes \"$notes\"} $version"
  exit 0
fi

step "Ready: $out"
ls -l "$out"
cat <<EOF

Upload to a new release of Vixentio/vix-code, tag v$version. Make it a draft first: while it's a draft,
.../releases/latest/download/ (the feed and the DMG link) keeps serving the previous release, so nobody gets a half
uploaded one.

  gh release create "v$version" --repo Vixentio/vix-code --draft --title "Vix Code $version" \\
    --notes-file "${notes:-<your notes file>}" \\
    "$out/$dmg" "$out/$dmg.sha256" "$out/$tarball" "$out/latest.json"

Then publish it as the latest release (not a pre-release: latest/download only follows the latest full release).
Installed copies start updating as soon as this runs:

  gh release edit "v$version" --repo Vixentio/vix-code --draft=false --latest

The .sig stays here: latest.json already carries it. Then check:
  curl -fsSL $feed_url
  https://github.com/Vixentio/vix-code/releases/latest/download/$dmg
EOF
