#!/usr/bin/env bash
# Build the on-device dictation sidecar (macOS 26+ only).
#
# Produces src-tauri/binaries/speech-bridge-<triple>. scripts/build-mac.sh (and
# the release workflow) run this, and when the binary exists they add
# src-tauri/tauri.dictation.conf.json, whose `externalBin` puts it next to the
# app binary in Contents/MacOS/.
#
# Skips cleanly (exit 0) on non-macOS hosts and on Macs without the macOS 26
# SDK: the app is then built without the helper, and dictation reports itself
# unavailable at runtime.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$REPO_ROOT/src-tauri/speech-bridge/main.swift"
OUT_DIR="$REPO_ROOT/src-tauri/binaries"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[speech-bridge] Not macOS — skipping (dictation is macOS-only)."
  exit 0
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "[speech-bridge] swiftc not found — skipping."
  echo "[speech-bridge] Install Xcode to build dictation support."
  exit 0
fi

SDK_VERSION="$(xcrun --show-sdk-version 2>/dev/null || echo 0)"
SDK_MAJOR="${SDK_VERSION%%.*}"
if (( SDK_MAJOR < 26 )); then
  echo "[speech-bridge] macOS SDK $SDK_VERSION < 26 — skipping."
  echo "[speech-bridge] SpeechAnalyzer requires the macOS 26 SDK."
  exit 0
fi

# Tauri resolves externalBin by appending the Rust target triple.
ARCH="$(uname -m)"
case "$ARCH" in
  arm64) TRIPLE="aarch64-apple-darwin"; SWIFT_TARGET="arm64-apple-macos26.0" ;;
  x86_64) TRIPLE="x86_64-apple-darwin"; SWIFT_TARGET="x86_64-apple-macos26.0" ;;
  *) echo "[speech-bridge] Unknown architecture $ARCH — skipping."; exit 0 ;;
esac

OUT="$OUT_DIR/speech-bridge-$TRIPLE"
mkdir -p "$OUT_DIR"

echo "[speech-bridge] Building for $SWIFT_TARGET (SDK $SDK_VERSION)"

# Embed Info.plist into __TEXT,__info_plist. A bare Mach-O helper has no
# Info.plist, and macOS TERMINATES a process that touches the microphone
# without a usage-description string — it does not fall back to a dialog. TCC
# should attribute to the parent app, but if it ever attributes here instead,
# this is what keeps dictation from dying silently. See the plist's comment.
PLIST="$REPO_ROOT/src-tauri/speech-bridge/Info.plist"

swiftc -O \
  -target "$SWIFT_TARGET" \
  -sdk "$(xcrun --show-sdk-path)" \
  -framework Speech \
  -framework AVFoundation \
  -Xlinker -sectcreate \
  -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$PLIST" \
  -o "$OUT" \
  "$SRC"

echo "[speech-bridge] Built $OUT"

# Verify the plist actually landed — a silent miss here becomes a mysterious
# "dictation does nothing" report months later.
if otool -s __TEXT __info_plist "$OUT" >/dev/null 2>&1 &&
   [[ -n "$(otool -s __TEXT __info_plist "$OUT" | tail -n +3)" ]]; then
  echo "[speech-bridge] Embedded Info.plist verified"
else
  echo "[speech-bridge] WARNING: Info.plist section missing from binary" >&2
fi

# Smoke test: proves the binary links against Speech.framework, the model asset
# is resolvable, and the locale is supported — without needing a microphone or
# a TCC grant, so this is safe in CI.
# Refresh any copies `tauri build` left in the Cargo target dirs. Those sit
# right next to the app binary, so a stale one can shadow this fresh build in
# `pnpm tauri dev` — the app keeps running an old sidecar that still speaks the
# protocol perfectly while producing wrong results. (The Rust side also prefers
# the newest candidate, but keeping these in sync means it never comes up.)
for stale in "$REPO_ROOT"/src-tauri/target/*/speech-bridge; do
  if [[ -f "$stale" ]]; then
    cp -f "$OUT" "$stale"
    echo "[speech-bridge] Refreshed stale copy at $stale"
  fi
done

echo "[speech-bridge] Self-test:"
if ! "$OUT" --selftest; then
  echo "[speech-bridge] WARNING: self-test failed. Dictation may not work." >&2
fi
