#!/bin/sh
# The voice helper's own checks (voice/Tests/main.swift), on a Mac with macOS 26 or later. The microphone is a stand-in,
# so nothing is recorded and macOS asks nothing; macOS's recogniser hears a recording made with `say`, deleted after.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM
set -- "$root"/voice/Sources/[!m]*.swift "$root/voice/Tests/main.swift"
xcrun swiftc -swift-version 6 -parse-as-library -target "$(uname -m)-apple-macos26.0" "$@" -o "$work/checks"
say -v Samantha -o "$work/said.aiff" "Fix the login page. The button does nothing when the password is empty." \
  || say -o "$work/said.aiff" "Fix the login page. The button does nothing when the password is empty."
"$work/checks" "$work/said.aiff"
