#!/bin/sh
# Copies a build of the engine (`vixentio-sidecar`) and the guard (`vixentio-agent-guard`) into src-tauri/binaries
# with the names Tauri's sidecars need (`<name>-<target triple>`). Built in the Vixentio app repo:
#   (cd Packages/VixentioHost && xcrun swift build -c release --product vixentio-sidecar)
#   (cd Packages/VixentioDeveloper && xcrun swift build -c release --product vixentio-agent-guard)
# A Windows engine is the folder the app repo's CI stages (scripts/vix-code-engine-windows.ps1 there): the two .exe
# files, the Swift and C++ runtime DLLs they load, and manifest.json. Every file is checked against the manifest's
# SHA-256 first; the DLLs and the manifest go to src-tauri/binaries/windows-runtime, which the Windows bundle
# (src-tauri/tauri.windows-internal.conf.json) puts beside the app's executable.
# Usage: scripts/link-engine.sh <folder with the built executables> [target triple; default: this computer's]
set -eu
source_dir="${1:?usage: scripts/link-engine.sh <folder with vixentio-sidecar and vixentio-agent-guard> [triple]}"
triple="${2:-$(rustc -vV | sed -n 's/^host: //p')}"
target="$(cd "$(dirname "$0")/../src-tauri/binaries" && pwd)"
case "$triple" in
  *windows*)
    [ -f "$source_dir/manifest.json" ] || { echo "missing $source_dir/manifest.json (a Windows engine comes with one)" >&2; exit 1; }
    # Every file the manifest names matches its SHA-256, nothing else is in the folder, and both executables are there.
    node -e '
      const fs = require("fs"), path = require("path"), crypto = require("crypto");
      const dir = process.argv[1];
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
      const named = new Set(manifest.files.map((f) => f.name));
      for (const f of manifest.files) {
        if (!/^[A-Za-z0-9._+-]+$/.test(f.name)) throw new Error("bad file name " + f.name);
        const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f.name))).digest("hex");
        if (hash !== f.sha256) throw new Error(f.name + ": SHA-256 does not match the manifest");
      }
      for (const name of fs.readdirSync(dir)) if (name !== "manifest.json" && !named.has(name)) throw new Error("not in the manifest: " + name);
      for (const name of ["vixentio-sidecar.exe", "vixentio-agent-guard.exe"]) if (!named.has(name)) throw new Error("missing " + name);
      console.log("Engine " + manifest.version + ": " + manifest.files.length + " files match the manifest.");
    ' "$source_dir"
    for name in vixentio-sidecar vixentio-agent-guard; do
      cp "$source_dir/$name.exe" "$target/$name-$triple.exe"
    done
    rm -rf "$target/windows-runtime"
    mkdir -p "$target/windows-runtime"
    cp "$source_dir"/*.dll "$source_dir/manifest.json" "$target/windows-runtime/"
    ;;
  *)
    for name in vixentio-sidecar vixentio-agent-guard; do
      [ -x "$source_dir/$name" ] || { echo "missing $source_dir/$name" >&2; exit 1; }
      cp "$source_dir/$name" "$target/$name-$triple"
    done
    ;;
esac
echo "Linked the engine for $triple."
