# Shared setup for the two one-shot e2es. Keep all SwiftPM outputs out of the source checkout.
set +x
set -euo pipefail
umask 077
unset DOCKER_HOST DOCKER_CONTEXT
repo="$(cd "${1:?expected a Vixentio checkout}" && pwd -P)"
lib="$(cd "$(dirname "$0")/lib" && pwd -P)"
work="$(mktemp -d)"
trap 'rm -r "$work"' EXIT
trap 'exit 130' INT TERM
if [[ -n "${2:-}" ]]; then
  bin="$(cd "$2" && pwd -P)"
else
  echo "Building the sidecar and its test dependencies"
  build=(swift build --package-path "$repo/Packages/VixentioHost" --scratch-path "$work/build")
  if command -v xcrun >/dev/null; then build=(xcrun "${build[@]}"); fi
  "${build[@]}" --build-tests
  bin="$("${build[@]}" --show-bin-path)"
fi
cd "$work"
mkdir bin data
for tool in vixentio-sidecar fake-claude vixentio-agent-guard; do cp "$bin/$tool" bin/; done
