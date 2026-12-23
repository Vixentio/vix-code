# Releasing Vix Code for macOS

A public macOS release is made on the owner's Mac with `scripts/release-mac.sh`. It builds the production app, signs it
with Developer ID, notarizes it, and writes the files the updater and the download page need. It uploads nothing; the
last step, publishing on GitHub, is yours.

Where releases live: the public repository **Vixentio/vix-code-releases**, apart from the code's own repository. Every release build checks one feed:

```
https://github.com/Vixentio/vix-code-releases/releases/latest/download/latest.json
```

GitHub serves `releases/latest/download/<file>` from the newest published release that isn't a draft or a pre-release,
so publishing a release is what updates everyone. The download link for the website is always the same:

```
https://github.com/Vixentio/vix-code-releases/releases/latest/download/Vix-Code-macOS-arm64.dmg
```

## How updates are trusted

- Each release's update archive (`Vix-Code-<version>-aarch64.app.tar.gz`) is signed with the **updater key**, a
  minisign key pair that is not Apple's. Installed copies carry its public half, baked in at build time, and refuse
  any update not signed with the private half. The signature also names the version it was made for, and the app
  refuses a feed that announces a different one (`requireSignedVersion`).
- The public key is committed: `src-tauri/updater.key.pub` (key id `C872CADA449CB509`, made 2026-12-19). The private
  key is the file `~/.tauri/vix-code-updater.key` on the owner's Mac, protected by its password. Neither the private key
  nor the password is ever in the repository, a script, a log or CI.
- **If the private key or its password is lost, installed copies can never update again.** They only accept that key.
  The only way out is a new key in a new build, which every person has to download and install by hand. So keep the
  backups below.
- Apple's side is separate: Developer ID signing and notarization make macOS open the app at all. The updater key
  decides which updates an installed copy accepts.

## One-time setup

1. **The updater key** (done on 2026-12-19). For the record, it was made from the vix-code folder with

   ```sh
   npx tauri signer generate -w ~/.tauri/vix-code-updater.key
   ```

   which asks for the password at a hidden prompt (leave out `-p`, so the password never lands in the shell
   history) and writes `~/.tauri/vix-code-updater.key` and `~/.tauri/vix-code-updater.key.pub`. Don't run it again: it
   would make a different key, and installed copies would refuse everything signed with it (`-f` would even overwrite
   the current one).
2. **Back up the private key and its password**, in two places that don't depend on each other.

   Check a backup once: point `TAURI_SIGNING_PRIVATE_KEY_PATH` at the backed-up file, type the saved password, and
   run a dry run (below). It ends with "Signed with key C872CADA449CB509" only when both are right.
3. **Developer ID.** The login Keychain already has "Developer ID Application: Saygin Saman (W49S3K9V48)". To see it:
   `security find-identity -v -p codesigning | grep "Developer ID Application"`. The first time the script signs,
   macOS may ask whether `codesign` may use the key: choose Always Allow.
4. **Notarization.** The script uses the notarytool Keychain profile `VixentioNotary`, the one Vixentio's Mac app
   already notarizes with (same team). Nothing new is needed. To check it works:
   `xcrun notarytool history --keychain-profile VixentioNotary`.
5. **GitHub.** `gh auth status` should show an account that can write to Vixentio/vix-code-releases.

## Every release

1. **Pick the version.** It must be greater than the one the feed offers now (the script checks the live feed and
   refuses otherwise; before the first release there is no feed and anything goes). Use semver: `0.2.0`, or
   `0.2.0-beta.1` for a test build. A release can't reuse or go below a published version, because installed copies
   only move to a greater one.
2. **Write the notes** in a file outside the repository, for example `~/Desktop/vix-code-0.2.0.md`. They go into
   `latest.json` and onto the GitHub release page.
3. **Be on the commit you're releasing**, with a clean tree (the script refuses uncommitted changes), and have a
   checkout of Vixentio's app repository for the engine.

   Two ways from here. **In two steps**, the build never sees the updater key, and someone without it can make the
   release ready:

   ```sh
   scripts/release-mac.sh --sign-later --notes ~/Desktop/vix-code-0.2.0.md <app repository checkout> 0.2.0
   scripts/publish-mac.sh --notes ~/Desktop/vix-code-0.2.0.md 0.2.0
   ```

   The first builds, notarizes and checks everything. The second is the owner's: it checks both files are the notarized
   ones, asks for the key's password at a hidden prompt, signs the update, and publishes it after a typed yes. Then go to
   step 8. Or **in one step**, as below.
4. **Give the script the updater key**, in the terminal you'll run it from:

   ```sh
   export TAURI_SIGNING_PRIVATE_KEY_PATH=~/.tauri/vix-code-updater.key
   read -rs "TAURI_SIGNING_PRIVATE_KEY_PASSWORD?Updater key password: "; echo
   export TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   ```

   (`read -rs` is zsh's hidden prompt: the password isn't shown or saved in the history.)
5. **Optionally, a dry run first.** Everything except notarizing, a few minutes; it signs the update when the two
   variables are set, so it also proves the password:

   ```sh
   scripts/release-mac.sh --dry-run --notes ~/Desktop/vix-code-0.2.0.md <app repository checkout> 0.2.0
   ```

6. **The release:**

   ```sh
   scripts/release-mac.sh --notes ~/Desktop/vix-code-0.2.0.md <app repository checkout> 0.2.0
   unset TAURI_SIGNING_PRIVATE_KEY_PASSWORD TAURI_SIGNING_PRIVATE_KEY_PATH
   ```

   Notarization is two submissions to Apple (the app, then the DMG) and usually takes a few minutes each. The script
   stops on the first problem and says what it was.
7. **Upload**, exactly as the script prints at the end. In short: create the release as a **draft** with the four
   files, then publish it:

   ```sh
   gh release create v0.2.0 --repo Vixentio/vix-code-releases --draft --title "Vix Code 0.2.0" \
     --notes-file ~/Desktop/vix-code-0.2.0.md \
     build/release/0.2.0/Vix-Code-macOS-arm64.dmg build/release/0.2.0/Vix-Code-macOS-arm64.dmg.sha256 \
     build/release/0.2.0/Vix-Code-0.2.0-aarch64.app.tar.gz build/release/0.2.0/latest.json
   gh release edit v0.2.0 --repo Vixentio/vix-code-releases --draft=false --latest
   ```

   Not a pre-release: `latest/download` skips pre-releases, so a pre-release never reaches anyone through the feed.
8. **Check:** `curl -fsSL https://github.com/Vixentio/vix-code-releases/releases/latest/download/latest.json` shows the
   new version; the DMG link above downloads it and it opens without a warning; an installed older copy shows the
   update in Settings within a few hours (or at once with Check now).

To take a bad release back: edit the release on GitHub and mark the previous one as latest (or delete the bad one).
Copies that already installed it stay on it until a newer version is published; the fix is always a new, greater
version.

## What the script does

`scripts/release-mac.sh [--dry-run] [--notes <file>] <app repository checkout> <version>`:

1. Checks the version (semver, and greater than the live feed's), the committed public key, the updater key variables
   (only that they're set; it never prints them), the signing identity and a clean tree.
2. Builds the voice helper (`scripts/build-voice-helper.sh`, which needs the macOS 26 SDK, Xcode 26 or later), the
   engine from the checkout (as `scripts/internal-build-mac.sh` does) and the production Release app: the
   backend and publishable key from the app repository's `Config/Release.xcconfig`, Google sign-in on, the feed and the
   public key baked in (`VIXCODE_UPDATE_FEED`, `VIXCODE_UPDATE_PUBKEY`), the version given.
3. The voice helper is signed as it is built, because it alone has an entitlement. Tauri signs the rest inside out with
   `APPLE_SIGNING_IDENTITY` and the hardened runtime: the engine (`vixentio-sidecar`), the agent guard, then the app.
   The script then checks every executable in the bundle: signature, hardened runtime,
   the Developer ID authority, a secure timestamp, and the entitlements (`scripts/check-entitlements.sh`): the voice
   helper has the microphone's and no other, and nothing else has any. It also checks that the feed,
   the key and the backend are baked in and that no secret key is in the bundle.
4. Notarizes the app (`xcrun notarytool submit --keychain-profile VixentioNotary --wait`), staples it and checks it
   with `spctl -a -vv` and `codesign --verify --deep --strict`.
5. Packs the stapled app as the update archive, unpacks it again to check it still verifies and kept its ticket, signs
   it (`tauri signer sign --app-version <version>`, which reads the two variables), checks the `.sig` names the
   committed key and the version, and writes `latest.json`.
6. Builds the DMG (the app and an Applications link), signs, notarizes and staples it, and writes its SHA-256.
7. Prints what to upload. Everything is in `build/release/<version>/`.

`--dry-run` does all of it except notarizing and stapling, signs ad hoc unless `APPLE_SIGNING_IDENTITY` is set, and
writes an unsigned `latest.json` when the updater key variables aren't set. Never upload a dry run's files.

Defaults you can change through the environment: `APPLE_SIGNING_IDENTITY`, `VIXCODE_NOTARY_PROFILE`,
`VIXCODE_UPDATE_PUBKEY` (instead of the committed key), `CARGO_TARGET_DIR`.

## Intel Macs

Releases are Apple silicon only (`darwin-aarch64`) for now. The release is built on the owner's Apple-silicon Mac,
which has only the `aarch64-apple-darwin` Rust target; a universal build needs the x86_64 Rust
target, a universal engine and about twice the build. Intel Macs that run macOS 14 or later can be added later:
install the target (`rustup target add x86_64-apple-darwin`), build the engine for both architectures, build with
`--target universal-apple-darwin`, and list the same archive under both `darwin-aarch64` and `darwin-x86_64` in
`latest.json` (`scripts/lib/release-feed.mjs` already accepts both). Copies installed from an Apple-silicon build never
need to change for that.

`.github/workflows/release-macos.yml` builds a universal DMG in CI with Apple ID secrets, but it makes no update files
and it isn't the release path until the engine is published as a release (`engine.json`). It also doesn't build the
voice helper, so an app from it has no voice input. `scripts/build-voice-helper.sh` builds for this Mac's processor
only; a universal app would need it for both.

## The first release

Builds made before this pipeline (internal builds, the demo) have no updater: they never check a feed. Everyone moves
to the first public release by downloading the DMG once; from then on updates arrive by themselves.
