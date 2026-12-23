#!/bin/sh
# For CI jobs that compile and test the Rust core without the engine (it's built in the closed app repository):
# empty stand-ins with the sidecar names, so tauri-build finds them. The real engine is fetched for every installer
# people run (scripts/fetch-engine.sh).
# --windows-runtime also writes a stand-in runtime folder (one empty DLL and its manifest) for release-windows.yml's
# packaging check, which installs and uninstalls the result on the CI worker and never uploads it.
set -eu
triple="$(rustc -vV | sed -n 's/^host: //p')"
target="$(cd "$(dirname "$0")/../src-tauri/binaries" && pwd)"
suffix=""
case "$triple" in *windows*) suffix=".exe" ;; esac
for name in vixentio-sidecar vixentio-agent-guard; do
  [ -e "$target/$name-$triple$suffix" ] || : > "$target/$name-$triple$suffix"
done
if [ "${1:-}" = "--windows-runtime" ]; then
  mkdir -p "$target/windows-runtime"
  : > "$target/windows-runtime/vixentio-standin.dll"
  printf '%s\n' '{"engine":"stand-in","version":"0.0.0-standin","platform":"windows-x86_64","signed":false,"files":[]}' > "$target/windows-runtime/manifest.json"
fi
