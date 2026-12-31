#!/bin/bash
# Build a local macOS release of Agentic Story (Apple Silicon).
#
# Usage:
#   ./scripts/build-mac.sh          # build for this machine
#   ./scripts/build-mac.sh --clean  # re-download llama-server and rebuild FFmpeg first
#   ./scripts/build-mac.sh --stage-only  # stage llama-server + its libraries and
#                                        # write the Tauri config for them, then stop
#                                        # (the release workflow builds from there)
#
# llama-server links a set of llama.cpp dylibs through @rpath. The libraries it
# needs are worked out from its load commands (otool), not listed by hand, and
# written to src-tauri/target/tauri.macos-runtime.conf.json as
# bundle.macOS.frameworks: Tauri copies them into Contents/Frameworks BEFORE it
# seals the app and makes the DMG. Never copy code into the .app afterwards: it
# breaks the seal, and clean Macs report the app as damaged.
#
# Output:
#   src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Agentic Story.app
#   src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/Agentic Story_*.dmg
#
# This is a local build for testing a release on your own machine. It can
# contain paths from this machine (compilers record source locations), so
# don't distribute it: published releases are built by the release workflow
# (.github/workflows/release.yml).

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

# ── Colours ──────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BOLD='\033[1m'; NC='\033[0m'
info()    { echo -e "${BOLD}▶ $*${NC}"; }
success() { echo -e "${GREEN}✓ $*${NC}"; }
warn()    { echo -e "${YELLOW}⚠ $*${NC}"; }
die()     { echo -e "${RED}✗ $*${NC}" >&2; exit 1; }

# ── Scratch space for downloads ──────────────────────────────────────────────
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# ── Arguments ─────────────────────────────────────────────────────────────────
CLEAN=false
STAGE_ONLY=false
for arg in "$@"; do
  case $arg in
    --clean) CLEAN=true ;;
    --stage-only) STAGE_ONLY=true ;;
    *) die "Unknown argument: $arg" ;;
  esac
done

# ── Detect architecture ───────────────────────────────────────────────────────
# Agentic Story is Apple-Silicon-only. Intel Macs are not supported (few can run
# the AI models, and the ONNX Runtime is statically linked from an arm64-only
# prebuilt).
ARCH=$(uname -m)
case "$ARCH" in
  arm64)
    TRIPLE="aarch64-apple-darwin"
    # Upstream disabled the separate KleidiAI archive as of b10173. The
    # standard arm64 package is the supported Metal build for M-series Macs.
    LLAMA_ASSET_SUFFIX="macos-arm64"
    ;;
  *)
    die "Intel Macs are not supported — Agentic Story is Apple-Silicon-only (detected: $ARCH)."
    ;;
esac

info "Building for $TRIPLE"

# ── Check dependencies ────────────────────────────────────────────────────────
command -v pnpm  >/dev/null 2>&1 || die "pnpm not found. Install via: npm install -g pnpm"
command -v cargo >/dev/null 2>&1 || die "cargo not found. Install Rust via: https://rustup.rs"
command -v curl  >/dev/null 2>&1 || die "curl not found"
command -v otool >/dev/null 2>&1 || die "otool not found. Install the Xcode Command Line Tools."
command -v install_name_tool >/dev/null 2>&1 || die "install_name_tool not found. Install the Xcode Command Line Tools."
command -v codesign >/dev/null 2>&1 || die "codesign not found. Install the Xcode Command Line Tools."
command -v hdiutil >/dev/null 2>&1 || die "hdiutil not found"

# ── Read pinned llama.cpp version ─────────────────────────────────────────────
VERSION_FILE="src-tauri/LLAMA_VERSION"
[[ -f "$VERSION_FILE" ]] || die "Missing $VERSION_FILE"
LLAMA_VERSION=$(tr -d '[:space:]' < "$VERSION_FILE")
info "llama.cpp pinned version: $LLAMA_VERSION"

# ── Download llama-server + dylibs if needed ──────────────────────────────────
BINARY_DEST="src-tauri/binaries/llama-server-${TRIPLE}"
DYLIB_DIR="src-tauri/binaries/dylibs-${TRIPLE}"

# Two spellings of the --version line, because the binary on disk may predate
# llama.cpp's move to semantic versioning:
#   version: 0.4.0-dev (build 10948, commit 5f436dddb)   <- current
#   version: 10173 (e9fa0781f)                           <- older
# Match the `build N` form first: on a current binary the older pattern would
# otherwise latch onto the leading 0 of the semantic version and report "b0",
# which never equals the pin and so re-downloads on every single build.
CURRENT_LLAMA_BUILD=""
if [[ -f "$BINARY_DEST" && -d "$DYLIB_DIR" ]]; then
  LLAMA_VERSION_LINE=$(DYLD_LIBRARY_PATH="$DYLIB_DIR" "$BINARY_DEST" --version 2>&1 \
    | grep -m1 '^version:' || true)
  CURRENT_LLAMA_BUILD=$(sed -n 's/.*(build \([0-9][0-9]*\).*/b\1/p' <<<"$LLAMA_VERSION_LINE")
  [[ -n "$CURRENT_LLAMA_BUILD" ]] || CURRENT_LLAMA_BUILD=$(
    sed -n 's/^version: \([0-9][0-9]*\).*/b\1/p' <<<"$LLAMA_VERSION_LINE")
fi

if [[ "$CLEAN" == true || "$CURRENT_LLAMA_BUILD" != "$LLAMA_VERSION" ]]; then
  if [[ -n "$CURRENT_LLAMA_BUILD" ]]; then
    info "Refreshing llama-server ${CURRENT_LLAMA_BUILD} → ${LLAMA_VERSION}"
  elif [[ -f "$BINARY_DEST" ]]; then
    info "Refreshing unversioned llama-server → ${LLAMA_VERSION}"
  fi
  rm -f "$BINARY_DEST"
  rm -rf "$DYLIB_DIR"
fi

if [[ ! -f "$BINARY_DEST" ]]; then
  info "Downloading llama-server ${LLAMA_VERSION} (${LLAMA_ASSET_SUFFIX})..."
  URL="https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_VERSION}/llama-${LLAMA_VERSION}-bin-${LLAMA_ASSET_SUFFIX}.tar.gz"
  DL="$WORK/llama"
  mkdir -p "$DL" src-tauri/binaries

  curl -fL --progress-bar "$URL" -o "$DL/llama.tar.gz" \
    || die "Download failed. Check that ${LLAMA_VERSION} exists at:\n  https://github.com/ggml-org/llama.cpp/releases"

  tar xf "$DL/llama.tar.gz" -C "$DL"
  cp "$DL/llama-${LLAMA_VERSION}/llama-server" "$BINARY_DEST"
  chmod +x "$BINARY_DEST"

  # Stage the official dylibs; the ones llama-server needs are picked below.
  mkdir -p "$DYLIB_DIR"
  find "$DL/llama-${LLAMA_VERSION}" -maxdepth 1 -name "*.dylib" -exec cp {} "$DYLIB_DIR/" \;
  DYLIB_COUNT=$(ls "$DYLIB_DIR" | wc -l | tr -d ' ')
  success "llama-server + ${DYLIB_COUNT} dylibs installed → $BINARY_DEST"
else
  success "llama-server already present (pass --clean to re-download)"
fi

# Official llama-server only searches @loader_path. In a normal macOS app,
# Tauri places dynamic libraries in Contents/Frameworks, so add that standard
# app-bundle search path before Tauri signs the sidecar. Keep @loader_path for
# user overrides that place the server and libraries together in models/.
FRAMEWORKS_RPATH="@executable_path/../Frameworks"
if ! otool -l "$BINARY_DEST" | grep -Fq "$FRAMEWORKS_RPATH"; then
  info "Adding Contents/Frameworks loader path to llama-server..."
  install_name_tool -add_rpath "$FRAMEWORKS_RPATH" "$BINARY_DEST"
fi

# ── The libraries Tauri bundles into Contents/Frameworks ─────────────────────
# Follow llama-server's @rpath dependencies, and theirs, through the staged
# archive. A library it needs that the archive lacks stops the build here
# instead of crashing on a clean Mac. (Homebrew's llama.cpp uses the same
# library names, so a build machine that has it can hide a missing one;
# scripts/verify-mac-bundle.sh runs the bundled server with every DYLD_*
# override cleared to rule that out.)
rpath_deps() { otool -L "$1" | tail -n +2 | awk '{print $1}' | sed -n 's|^@rpath/||p'; }
NEEDED=""
QUEUE=$(rpath_deps "$BINARY_DEST")
while [[ -n "$QUEUE" ]]; do
  NEXT=""
  while IFS= read -r lib; do
    [[ -n "$lib" ]] || continue
    grep -qxF "$lib" <<<"$NEEDED" && continue
    [[ -f "$DYLIB_DIR/$lib" ]] \
      || die "llama-server needs $lib, which the llama.cpp ${LLAMA_VERSION} archive doesn't contain"
    NEEDED+="$lib"$'\n'
    NEXT+="$(rpath_deps "$DYLIB_DIR/$lib")"$'\n'
  done <<<"$QUEUE"
  QUEUE=$(grep -v '^$' <<<"$NEXT" || true)
done
GEN_CONFIG="src-tauri/target/tauri.macos-runtime.conf.json"
mkdir -p "$(dirname "$GEN_CONFIG")"
# Paths in a Tauri config are relative to src-tauri/.
# shellcheck disable=SC2046
node - "$GEN_CONFIG" "binaries/dylibs-${TRIPLE}" $(grep -v '^$' <<<"$NEEDED" | sort) <<'NODE'
const fs = require("fs");
const [out, dir, ...libs] = process.argv.slice(2);
const frameworks = libs.map((lib) => `${dir}/${lib}`);
fs.writeFileSync(out, JSON.stringify({ bundle: { macOS: { frameworks } } }, null, 2) + "\n");
console.log(`wrote ${out} (${frameworks.length} libraries)`);
NODE

if [[ "$STAGE_ONLY" == true ]]; then
  success "Staged for $TRIPLE. Build with: --config src-tauri/tauri.release.conf.json --config $GEN_CONFIG --features static-media"
  exit 0
fi

# ── Vendored FFmpeg (our own minimal decode-only LGPL static build) ────────────
# FFmpeg is statically linked into the binary, so the .app has no Homebrew
# runtime dependency. build-ffmpeg.sh skips the build when it is already done;
# --clean forces a rebuild.
if [[ "$CLEAN" == true ]]; then
  ./scripts/build-ffmpeg.sh --clean
else
  ./scripts/build-ffmpeg.sh
fi
FFMPEG_PREFIX="$REPO_ROOT/src-tauri/vendor/ffmpeg-${TRIPLE}"

# ── Dictation helper (optional) ───────────────────────────────────────────────
# The on-device dictation helper needs full Xcode with the macOS 26 SDK. The
# script skips cleanly without it; the app is then built without the helper and
# dictation reports itself unavailable.
bash ./scripts/build-speech-bridge.sh
TAURI_EXTRA_CONFIG=()
if [[ -f "src-tauri/binaries/speech-bridge-${TRIPLE}" ]]; then
  TAURI_EXTRA_CONFIG=(--config src-tauri/tauri.dictation.conf.json)
  DICTATION="included"
else
  DICTATION="not included (needs full Xcode with the macOS 26 SDK)"
fi
info "Dictation helper: $DICTATION"

# ── Install JS dependencies ───────────────────────────────────────────────────
info "Installing pnpm dependencies..."
pnpm install --frozen-lockfile

# ── Build the authoring-kit site ──────────────────────────────────────────────
# authoring-kit/book is a bundled resource (tauri.release.conf.json); the raw
# docs are committed but the site is built here. mdbook is a cargo tool.
command -v mdbook >/dev/null 2>&1 || cargo install mdbook --locked
info "Building authoring-kit documentation site..."
pnpm docs:build

# ── Bundled content must be readable by every account ────────────────────────
# The app copies these resources into each user's Documents on launch. A file
# only the builder can read (mode 600 — some editors save that way) ships
# as-is, and on any OTHER macOS account the copy fails silently: the sample
# story just never appears. Git tracks only the exec bit, so a fresh checkout
# is fine but a working tree may not be. Normalize every resource source
# listed in tauri.release.conf.json (keys are relative to src-tauri/). A key
# may be a wildcard (characters/aria_vale_base/*.jpeg): it is expanded here, and a
# pattern that matches nothing stops the build, as it would stop Tauri's.
info "Normalizing bundled resource permissions..."
RESOURCE_SOURCES=()
while IFS= read -r rel; do
  if [[ "$rel" == *[*?]* ]]; then
    MATCHES=()
    while IFS= read -r m; do MATCHES+=("$m"); done < <(compgen -G "src-tauri/$rel" || true)
    [[ ${#MATCHES[@]} -gt 0 ]] || die "Bundled resource pattern matches nothing: src-tauri/$rel"
  else
    [[ -e "src-tauri/$rel" ]] || die "Bundled resource missing: src-tauri/$rel"
    MATCHES=("src-tauri/$rel")
  fi
  for m in "${MATCHES[@]}"; do
    chmod -R a+rX "$m"
    RESOURCE_SOURCES+=("$m")
  done
done < <(node -e 'for (const k of Object.keys(require("./src-tauri/tauri.release.conf.json").bundle.resources)) console.log(k)')

# ── Bundled content must not carry player data or derived caches ─────────────
# Tauri copies each resource directory as-is from the working tree, so whatever
# the dev app wrote there would ship too. Derived caches are rebuilt by the app
# on demand and are removed here. Player data is never deleted by a script: the
# build stops and names it.
DERIVED_CACHE_NAMES=( -name .clip_index.bin -o -name .vlm_failed -o -name .DS_Store )
PLAYER_DATA_NAMES=( -name '*.mv2' -o -name '*.mv2.idx' -o -name '*.embeddings.bin'
                    -o -name '*_state.yml' -o -name stats.yaml
                    -o -path '*/memories/*'
                    -o -name '*.unreadable-*' -o -name '*.pre-*' )
PLAYER_FILES=$(find "${RESOURCE_SOURCES[@]}" \( "${PLAYER_DATA_NAMES[@]}" \) 2>/dev/null || true)
[[ -z "$PLAYER_FILES" ]] \
  || die "Player data inside a bundled resource — move it out before building:
$PLAYER_FILES"
find "${RESOURCE_SOURCES[@]}" \( "${DERIVED_CACHE_NAMES[@]}" \) -print -delete 2>/dev/null \
  | sed 's/^/  removed derived cache: /'

# ── Build ─────────────────────────────────────────────────────────────────────
# ONNX Runtime is statically linked via ort's `download-binaries` feature. Clear
# any stale system-lib override (e.g. an ORT_LIB_PATH exported in ~/.zshrc) so the
# build doesn't fall back to dynamic linking against a Homebrew dylib.
unset ORT_LIB_PATH ORT_LIB_LOCATION ORT_PREFER_DYNAMIC_LINK

# Point pkg-config at our vendored FFmpeg so `--features static-media` links the
# .a archives (and resolves system -lz via pkg-config --static). Use
# PKG_CONFIG_PATH, NOT FFMPEG_DIR — the latter bypasses pkg-config in
# ffmpeg-sys-next and would drop -lz. See src-tauri/Cargo.toml.
export PKG_CONFIG_PATH="$FFMPEG_PREFIX/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"

info "Building Agentic Story (this takes a few minutes)..."
# The ${arr[@]+...} form keeps an empty array legal under `set -u` in the
# bash 3.2 that macOS ships.
pnpm tauri build \
  --target "$TRIPLE" \
  --config src-tauri/tauri.release.conf.json \
  --config "$GEN_CONFIG" \
  ${TAURI_EXTRA_CONFIG[@]+"${TAURI_EXTRA_CONFIG[@]}"} \
  --features static-media

# ── Verify the finished Tauri bundle ──────────────────────────────────────────
BUNDLE_DIR="src-tauri/target/${TRIPLE}/release/bundle"
APP_PATH="$BUNDLE_DIR/macos/Agentic Story.app"
DMG_PATH=$(find "$BUNDLE_DIR/dmg" -name "*.dmg" 2>/dev/null | head -1)

[[ -d "$APP_PATH" ]] || die "Tauri did not produce the expected app bundle: $APP_PATH"
[[ -n "$DMG_PATH" ]] || die "Tauri did not produce a DMG"

UNREADABLE=$(find "$APP_PATH/Contents/Resources" ! -perm -004 2>/dev/null | head -5)
[[ -z "$UNREADABLE" ]] \
  || die "Bundled resources other accounts cannot read (seeding would skip them):
$UNREADABLE"

STRAY_FILES=$(find "$APP_PATH" \( "${DERIVED_CACHE_NAMES[@]}" -o "${PLAYER_DATA_NAMES[@]}" \) 2>/dev/null || true)
[[ -z "$STRAY_FILES" ]] \
  || die "Cache or player-data files inside the app bundle:
$STRAY_FILES"

# Seal, DMG checksum, no outside library references, and the bundled
# llama-server starting on the app's own libraries (shared with CI).
./scripts/verify-mac-bundle.sh "$TRIPLE"

# ── Results ───────────────────────────────────────────────────────────────────

echo ""
success "Build complete!"
echo ""
echo -e "  ${BOLD}App bundle:${NC} $APP_PATH"
echo -e "  ${BOLD}DMG:${NC}        $DMG_PATH"
echo -e "  ${BOLD}Dictation:${NC}  $DICTATION"
echo ""
warn "Local build: it may contain paths from this machine. Test with it; don't distribute it."
echo "  It is not notarized: on another Mac, drag it to Applications, then"
echo "  right-click → Open once."
echo ""
echo "  Local smoke test:"
echo -e "  ${BOLD}open \"$APP_PATH\"${NC}"
