#!/bin/bash
# Verify a finished macOS bundle. Run by scripts/build-mac.sh after a local
# build and by the release workflow after a published one, so both check the
# same things.
#
# Usage: scripts/verify-mac-bundle.sh [<target triple>]   (default aarch64-apple-darwin)
#
# 1. The app's ad-hoc code seal and the DMG checksum are valid.
# 2. No bundled executable or library refers to a library outside the app or
#    the OS (Homebrew, /usr/local), by load command or by rpath.
# 3. The bundled llama-server starts (`--version`), and every library it loads
#    comes from inside the app. A missing runtime library aborts it (dyld).
#    Homebrew's llama.cpp ships the same library names, so the run clears
#    every DYLD_* override; otherwise a build machine with Homebrew could pass
#    a bundle that crashes on a clean Mac.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

RED='\033[0;31m'; GREEN='\033[0;32m'; BOLD='\033[1m'; NC='\033[0m'
info()    { echo -e "${BOLD}▶ $*${NC}"; }
success() { echo -e "${GREEN}✓ $*${NC}"; }
die()     { echo -e "${RED}✗ $*${NC}" >&2; exit 1; }

TRIPLE="${1:-aarch64-apple-darwin}"
BUNDLE_DIR="src-tauri/target/${TRIPLE}/release/bundle"
APP_PATH="$BUNDLE_DIR/macos/Agentic Story.app"
DMG_PATH=$(find "$BUNDLE_DIR/dmg" -type f -name '*.dmg' -print -quit 2>/dev/null || true)

[[ -d "$APP_PATH" ]] || die "No app bundle at $APP_PATH"
[[ -n "$DMG_PATH" ]] || die "No DMG in $BUNDLE_DIR/dmg"
APP_ABS="$(cd "$APP_PATH" && pwd)"

# ── 1. Seal and checksum ──────────────────────────────────────────────────────
info "Verifying the app's ad-hoc code seal and the DMG checksum..."
codesign --verify --deep --strict --verbose=2 "$APP_PATH" || die "App code signature is invalid"
hdiutil verify "$DMG_PATH" >/dev/null || die "DMG checksum is invalid"
success "Code seal and DMG checksum verified"

# ── 2. Load commands and rpaths ───────────────────────────────────────────────
info "Checking that bundled code refers only to the app and the OS..."
PROBLEMS=""
while IFS= read -r -d '' file; do
  file -b "$file" | grep -q 'Mach-O' || continue
  rel="${file#"$APP_PATH"/}"
  # Every dependency is @rpath/@executable_path/@loader_path or an OS path.
  while IFS= read -r dep; do
    case "$dep" in
      @rpath/*|@executable_path/*|@loader_path/*|/usr/lib/*|/System/*) ;;
      *) PROBLEMS+="  $rel links $dep"$'\n' ;;
    esac
  done < <(otool -L "$file" | tail -n +2 | awk '{print $1}')
  # Every rpath is relative to the app (an absolute one could reach Homebrew).
  while IFS= read -r rpath; do
    case "$rpath" in
      @executable_path/*|@loader_path|@loader_path/*) ;;
      *) PROBLEMS+="  $rel has rpath $rpath"$'\n' ;;
    esac
  done < <(otool -l "$file" | awk '/cmd LC_RPATH/{getline; getline; print $2}')
done < <(find "$APP_PATH/Contents/MacOS" "$APP_PATH/Contents/Frameworks" -type f -print0 2>/dev/null)
[[ -z "$PROBLEMS" ]] || die "Bundled code refers to libraries outside the app:
$PROBLEMS"
success "Load commands and rpaths stay inside the app"

# FFmpeg is our own static build: the app binary links no libav* at all.
if otool -L "$APP_PATH/Contents/MacOS/agentic-story" | grep -E 'libav|libsw(scale|resample)'; then
  die "The app binary links FFmpeg dynamically"
fi

# ── 3. The bundled llama-server starts on the bundle's own libraries ─────────
info "Starting the bundled llama-server..."
SERVER="$APP_PATH/Contents/MacOS/llama-server"
[[ -x "$SERVER" ]] || die "No llama-server in the app"
set +e
OUTPUT=$(env -u DYLD_LIBRARY_PATH -u DYLD_FRAMEWORK_PATH -u DYLD_INSERT_LIBRARIES \
           -u DYLD_FALLBACK_FRAMEWORK_PATH \
           DYLD_FALLBACK_LIBRARY_PATH=/usr/lib DYLD_PRINT_LIBRARIES=1 \
           "$SERVER" --version 2>&1)
STATUS=$?
set -e
if [[ $STATUS -ne 0 ]] || ! grep -q '^version:' <<<"$OUTPUT"; then
  echo "$OUTPUT" | grep -v '^dyld\[' | tail -20 >&2
  die "The bundled llama-server doesn't start (exit $STATUS). A 'Library not loaded' line above names the library missing from Contents/Frameworks."
fi
# dyld prints one "dyld[pid]: <uuid> /path" line per loaded image.
OUTSIDE=$(sed -n 's/^dyld\[[0-9]*\]: <[^>]*> //p' <<<"$OUTPUT" \
  | grep -v -e '^/usr/lib/' -e '^/System/' -e "^$APP_ABS/" || true)
[[ -z "$OUTSIDE" ]] || die "The bundled llama-server loaded libraries from outside the app:
$OUTSIDE"
LOADED=$(sed -n 's/^dyld\[[0-9]*\]: <[^>]*> //p' <<<"$OUTPUT" | grep -c "^$APP_ABS/Contents/Frameworks/" || true)
success "llama-server starts: $(grep -m1 '^version:' <<<"$OUTPUT"), ${LOADED} libraries from Contents/Frameworks"
