#!/bin/sh
# Downloads the engine release named in engine.json, checks its SHA-256 and puts the executables where Tauri's
# sidecars go (and, for Windows, the runtime DLLs beside them: scripts/link-engine.sh).
#   scripts/fetch-engine.sh macos-universal
#   scripts/fetch-engine.sh windows-x86_64
#   scripts/fetch-engine.sh windows-x86_64 --run <id>   the unsigned Windows engine a "Vix Code engine" CI run built,
#                                                       checked against the SHA-256 that run wrote (internal builds)
# Needs GH_TOKEN with read access to the app repository's releases (and, with --run, its Actions artifacts).
set -eu
platform="${1:?usage: scripts/fetch-engine.sh <platform from engine.json> [--run <engine CI run id>]}"
run=""
if [ "${2:-}" = "--run" ]; then run="${3:?--run needs a run id}"; fi
root="$(cd "$(dirname "$0")/.." && pwd)"
read_field() { node -e "const e=require('$root/engine.json'); const a=e.assets[process.argv[1]]; if(!a) process.exit(2); console.log(process.argv[2]==='version'?e.version:process.argv[2]==='repository'?e.repository:a[process.argv[2]] ?? '')" "$platform" "$1"; }
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
repository="$(read_field repository)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if [ -n "$run" ]; then
  case "$run" in *[!0-9]*) echo "--run takes a numeric run id" >&2; exit 1 ;; esac
  [ "$platform" = "windows-x86_64" ] || { echo "--run is for windows-x86_64 only" >&2; exit 1; }
  workflow="$(gh run view "$run" --repo "$repository" --json workflowName,conclusion --jq '.workflowName + " " + .conclusion')"
  [ "$workflow" = "Vix Code engine success" ] || { echo "run $run is \"$workflow\", not a successful Vix Code engine run" >&2; exit 1; }
  gh run download "$run" --repo "$repository" --name vixentio-engine-windows-x86_64-unsigned --dir "$work"
  set -- "$work"/vixentio-engine-*-windows-x86_64.zip
  [ "$#" -eq 1 ] && [ -f "$1" ] || { echo "run $run has no single Windows engine zip" >&2; exit 1; }
  name="$(basename "$1")"
  sha="$(cut -d' ' -f1 < "$work/$name.sha256")"
  version="$(printf '%s' "$name" | sed 's/^vixentio-engine-//; s/-windows-x86_64\.zip$//')"
else
  version="$(read_field version)"; name="$(read_field name)"; sha="$(read_field sha256)"
  [ -n "$sha" ] && [ "$sha" != "null" ] || { echo "engine.json has no released engine for $platform yet" >&2; exit 1; }
  gh release download "engine-v$version" --repo "$repository" --pattern "$name" --dir "$work"
fi
[ "$(sha256 "$work/$name")" = "$sha" ] || { echo "$name: SHA-256 does not match" >&2; exit 1; }
mkdir "$work/engine"
case "$platform" in
  macos-universal)
    tar -xzf "$work/$name" -C "$work/engine"
    triple="universal-apple-darwin"
    for executable in vixentio-sidecar vixentio-agent-guard; do
      cp "$work/engine/$executable" "$root/src-tauri/binaries/$executable-$triple"
      chmod +x "$root/src-tauri/binaries/$executable-$triple"
    done
    ;;
  windows-x86_64)
    # Windows' own tar (bsdtar) reads zip; Git Bash's GNU tar doesn't.
    if command -v unzip >/dev/null 2>&1; then unzip -q "$work/$name" -d "$work/engine"
    elif [ -x /c/Windows/System32/tar.exe ]; then /c/Windows/System32/tar.exe -xf "$(cygpath -w "$work/$name")" -C "$(cygpath -w "$work/engine")"
    else tar -xf "$work/$name" -C "$work/engine"; fi
    "$root/scripts/link-engine.sh" "$work/engine" x86_64-pc-windows-msvc
    ;;
  *) echo "unknown platform $platform" >&2; exit 1 ;;
esac
echo "Engine $version for $platform is in place."
