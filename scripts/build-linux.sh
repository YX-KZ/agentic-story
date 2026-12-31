#!/bin/bash
# Build a local Linux x64 release of Agentic Story (deb, rpm and AppImage).
#
# Usage:
#   ./scripts/build-linux.sh               # stage the runtime, then build
#   ./scripts/build-linux.sh --clean       # re-download llama.cpp, rebuild FFmpeg
#   ./scripts/build-linux.sh --stage-only  # stage llama-server + its libraries and
#                                          # write the Tauri config, then stop
#                                          # (the release workflow builds itself)
#
# llama.cpp's Linux release is a llama-server binary plus the shared libraries
# it links and the ggml backends it loads (libggml-*.so, found by scanning the
# executable's own folder). Tauri installs the sidecar in /usr/bin, so the
# generated config (src-tauri/target/tauri.linux-runtime.conf.json) installs
# every library next to it, in the deb, the rpm and the AppImage alike, and the
# binaries get an $ORIGIN rpath.
#
# A local build is for testing a release on your own machine. It can contain
# paths from this machine (compilers record source locations), so don't
# distribute it: published releases are built by .github/workflows/release.yml.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BOLD='\033[1m'; NC='\033[0m'
info()    { echo -e "${BOLD}▶ $*${NC}"; }
success() { echo -e "${GREEN}✓ $*${NC}"; }
warn()    { echo -e "${YELLOW}⚠ $*${NC}"; }
die()     { echo -e "${RED}✗ $*${NC}" >&2; exit 1; }

CLEAN=false
STAGE_ONLY=false
for arg in "$@"; do
  case $arg in
    --clean) CLEAN=true ;;
    --stage-only) STAGE_ONLY=true ;;
    *) die "Unknown argument: $arg" ;;
  esac
done

[[ "$(uname -s)" == "Linux" ]] || die "This script builds on Linux (use build-mac.sh or build-windows.ps1 elsewhere)."
[[ "$(uname -m)" == "x86_64" ]] || die "Only Linux x64 is supported (detected: $(uname -m))."
TRIPLE="x86_64-unknown-linux-gnu"
LLAMA_ASSET_SUFFIX="ubuntu-vulkan-x64"

command -v curl >/dev/null 2>&1 || die "curl not found"
command -v node >/dev/null 2>&1 || die "node not found (Node 20 or newer)"
if [[ "$STAGE_ONLY" == false ]]; then
  command -v pnpm  >/dev/null 2>&1 || die "pnpm not found. Install via: npm install -g pnpm"
  command -v cargo >/dev/null 2>&1 || die "cargo not found. Install Rust via: https://rustup.rs"
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

LLAMA_VERSION=$(tr -d '[:space:]' < src-tauri/LLAMA_VERSION)
info "llama.cpp pinned version: $LLAMA_VERSION ($LLAMA_ASSET_SUFFIX)"

BINARY_DEST="src-tauri/binaries/llama-server-${TRIPLE}"
LIB_DIR="src-tauri/binaries/linux-runtime"
STAMP="$LIB_DIR/.llama-version"
GEN_CONFIG="src-tauri/target/tauri.linux-runtime.conf.json"

if [[ "$CLEAN" == true || ! -f "$STAMP" || "$(cat "$STAMP" 2>/dev/null)" != "$LLAMA_VERSION" || ! -f "$BINARY_DEST" ]]; then
  rm -f "$BINARY_DEST"
  rm -rf "$LIB_DIR"
  mkdir -p "$LIB_DIR" src-tauri/binaries
  info "Downloading llama.cpp ${LLAMA_VERSION}..."
  curl -fL --progress-bar \
    "https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_VERSION}/llama-${LLAMA_VERSION}-bin-${LLAMA_ASSET_SUFFIX}.tar.gz" \
    -o "$WORK/llama.tar.gz" || die "Download failed. Check that ${LLAMA_VERSION} exists at https://github.com/ggml-org/llama.cpp/releases"
  tar xf "$WORK/llama.tar.gz" -C "$WORK"
  SRC=$(dirname "$(find "$WORK" -type f -name llama-server -print -quit)")
  [[ -f "$SRC/llama-server" ]] || die "llama-server not found in the archive"
  cp "$SRC/llama-server" "$BINARY_DEST"
  chmod +x "$BINARY_DEST"
  # Every shared library in the archive, copied as plain files (a symlink would
  # not survive the package mapping). Only names that are not a symlink to
  # another copied name are kept, so libfoo.so -> libfoo.so.0 -> libfoo.so.0.1
  # ships once, under the SONAME the binaries ask for when readelf can tell.
  while IFS= read -r lib; do
    name=$(basename "$lib")
    soname=""
    if command -v readelf >/dev/null 2>&1; then
      soname=$(readelf -d "$lib" 2>/dev/null | sed -n 's/.*(SONAME).*\[\(.*\)\].*/\1/p' | head -1)
    fi
    cp -L "$lib" "$LIB_DIR/${soname:-$name}"
  done < <(find "$SRC" -maxdepth 1 -name '*.so*' ! -type l)
  # ggml finds its backends by the plain name libggml-<name>.so, so keep such a
  # name as a copy too when the archive only has it as a symlink.
  while IFS= read -r link; do
    name=$(basename "$link")
    [[ -e "$LIB_DIR/$name" ]] || cp -L "$link" "$LIB_DIR/$name"
  done < <(find "$SRC" -maxdepth 1 -name 'libggml-*.so' -type l)
  echo "$LLAMA_VERSION" > "$STAMP"
  success "llama-server + $(find "$LIB_DIR" -name '*.so*' | wc -l | tr -d ' ') libraries staged"
else
  success "llama.cpp $LLAMA_VERSION already staged (pass --clean to re-download)"
fi

# The sidecar and its libraries look for each other in their own folder.
if command -v patchelf >/dev/null 2>&1; then
  patchelf --set-rpath '$ORIGIN' "$BINARY_DEST"
  for lib in "$LIB_DIR"/*.so*; do patchelf --set-rpath '$ORIGIN' "$lib"; done
else
  warn "patchelf not found: keeping llama.cpp's own rpath (install patchelf to set \$ORIGIN)"
fi

# Map every staged library beside /usr/bin/llama-server in all three formats.
mkdir -p "$(dirname "$GEN_CONFIG")"
node - "$LIB_DIR" "$GEN_CONFIG" <<'NODE'
const fs = require("fs");
const path = require("path");
const [libDir, out] = process.argv.slice(2);
const files = {};
for (const name of fs.readdirSync(libDir).filter((n) => n.includes(".so")).sort()) {
  // Keys are install paths; values are relative to src-tauri/.
  files[`/usr/bin/${name}`] = path.relative("src-tauri", path.join(libDir, name));
}
// The Vulkan backend needs the system's Vulkan loader.
const linux = {
  deb: { files, depends: ["libvulkan1"] },
  rpm: { files, depends: ["vulkan-loader"] },
  appimage: { files },
};
fs.writeFileSync(out, JSON.stringify({ bundle: { linux } }, null, 2) + "\n");
console.log(`wrote ${out} (${Object.keys(files).length} libraries)`);
NODE

if [[ "$STAGE_ONLY" == true ]]; then
  success "Staged for $TRIPLE. Build with: --config src-tauri/tauri.release.conf.json --config $GEN_CONFIG --features static-media"
  exit 0
fi

# ── Vendored FFmpeg (decode-only LGPL static build) ───────────────────────────
if [[ "$CLEAN" == true ]]; then ./scripts/build-ffmpeg.sh --clean; else ./scripts/build-ffmpeg.sh; fi
export PKG_CONFIG_PATH="$REPO_ROOT/src-tauri/vendor/ffmpeg-${TRIPLE}/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
unset ORT_LIB_PATH ORT_LIB_LOCATION ORT_PREFER_DYNAMIC_LINK FFMPEG_DIR

info "Installing pnpm dependencies..."
pnpm install --frozen-lockfile

command -v mdbook >/dev/null 2>&1 || cargo install mdbook --locked
info "Building authoring-kit documentation site..."
pnpm docs:build

# ── Bundled content must not carry player data ────────────────────────────────
PLAYER_FILES=$(node -e 'for (const k of Object.keys(require("./src-tauri/tauri.release.conf.json").bundle.resources)) console.log(k)' \
  | while IFS= read -r rel; do compgen -G "src-tauri/$rel" || true; done \
  | xargs -r -I{} find {} \( -name '*.mv2' -o -name '*.mv2.idx' -o -name '*.embeddings.bin' \
      -o -name '*_state.yml' -o -name stats.yaml -o -path '*/memories/*' \
      -o -name '*.unreadable-*' -o -name '*.pre-*' \) 2>/dev/null || true)
[[ -z "$PLAYER_FILES" ]] || die "Player data inside a bundled resource — move it out before building:
$PLAYER_FILES"

info "Building Agentic Story (this takes a few minutes)..."
pnpm tauri build \
  --target "$TRIPLE" \
  --config src-tauri/tauri.release.conf.json \
  --config "$GEN_CONFIG" \
  --features static-media

BUNDLE_DIR="src-tauri/target/${TRIPLE}/release/bundle"
echo ""
success "Build complete!"
find "$BUNDLE_DIR" -maxdepth 2 -type f \( -name '*.deb' -o -name '*.rpm' -o -name '*.AppImage' \) -printf '  %p\n'
echo ""
warn "Local build: it may contain paths from this machine. Test with it; don't distribute it."
