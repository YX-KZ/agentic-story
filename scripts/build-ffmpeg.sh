#!/bin/bash
# Build a minimal, decode-only, LGPL FFmpeg and vendor it for static linking.
#
# Why this exists:
#   The app links FFmpeg via the `ffmpeg-next` crate. Distro/Homebrew/BtbN
#   builds are GPL "kitchen-sink" builds with dozens of transitive shared libs
#   (x264, x265, X11, …) that never get bundled — a binary linked against them
#   will NOT launch on a clean machine, and --enable-gpl contaminates the
#   license story. This script produces our OWN minimal FFmpeg: decode-only,
#   no external libraries (zlib aside), LGPL-2.1+ enforced by a hard guard,
#   statically linked as a single blob.
#
# Supported hosts (one build per host, native only):
#   macOS arm64   → aarch64-apple-darwin        (clang)
#   Linux x64     → x86_64-unknown-linux-gnu    (gcc + nasm + zlib1g-dev)
#   Windows x64   → x86_64-pc-windows-msvc      (MSVC via an MSYS2 shell)
#   Windows arm64 → aarch64-pc-windows-msvc     (MSVC arm64 via an MSYS2 shell)
#
# Windows invocation: run from an MSYS2 shell that inherits an MSVC dev
#   environment (vcvars64 / vcvarsall arm64 / ilammy/msvc-dev-cmd + msys2
#   path-type:inherit) so `cl` and `nmake` are on PATH — or let
#   scripts/build-windows.ps1 do all of that for you. The MSVC env's target
#   arch must match the host (checked). If GNU coreutils' /usr/bin/link.exe
#   shadows MSVC's link.exe, cl's directory is moved to the front of PATH.
#   The script builds a static MSVC zlib first (PNG decode needs it), then
#   FFmpeg with --toolchain=msvc (arm64: armasm64 via a pinned
#   gas-preprocessor.pl, so the NEON decode paths stay in), renames lib*.a →
#   *.lib, and rewrites the pkg-config files into -L/-l form that Rust's
#   pkg-config crate parses. Windows builds also compile in the D3D11VA and
#   D3D12VA hwaccels (vendor-neutral GPU decode — NVIDIA, Qualcomm Adreno,
#   AMD, Intel; no external libraries) that src-tauri/src/media/hwdecode.rs uses.
#
# Usage:
#   ./scripts/build-ffmpeg.sh           # build for this machine if absent
#   ./scripts/build-ffmpeg.sh --clean   # force a rebuild
#   KEEP_FFMPEG_BUILD=1 ./scripts/build-ffmpeg.sh   # keep the tmp build dir (debug configure)
#
# Output:
#   src-tauri/vendor/ffmpeg-<triple>/{lib,include,lib/pkgconfig}
#
# The app's build (scripts/build-mac.sh + CI) points PKG_CONFIG_PATH at the
# generated lib/pkgconfig and builds with `--features static-media`, which
# makes ffmpeg-sys-next static-link these archives (pulling -lz automatically
# via pkg-config --static). Never use FFMPEG_DIR — it bypasses pkg-config and
# drops the -lz that zlib-backed decoders (e.g. PNG) need.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BOLD='\033[1m'; NC='\033[0m'
info()    { echo -e "${BOLD}▶ $*${NC}"; }
success() { echo -e "${GREEN}✓ $*${NC}"; }
warn()    { echo -e "${YELLOW}⚠ $*${NC}"; }
die()     { echo -e "${RED}✗ $*${NC}" >&2; exit 1; }

CLEAN=false
for arg in "$@"; do
  case $arg in
    --clean) CLEAN=true ;;
    *) die "Unknown argument: $arg" ;;
  esac
done

# ── Target triple ─────────────────────────────────────────────────────────────
OS="$(uname -s)"
ARCH="$(uname -m)"
# On Windows on Arm the MSYS2 runtime itself is x64 (emulated), so `uname -m`
# says x86_64 — the OS name's -ARM64 suffix is the reliable host signal.
case "$OS/$ARCH" in
  Darwin/arm64)                TRIPLE="aarch64-apple-darwin";     PLATFORM="macos" ;;
  Linux/x86_64)                TRIPLE="x86_64-unknown-linux-gnu"; PLATFORM="linux" ;;
  MINGW*-ARM64/*|MSYS*-ARM64/*) TRIPLE="aarch64-pc-windows-msvc"; PLATFORM="windows"; WIN_ARCH="aarch64"; CL_ARCH="ARM64" ;;
  MINGW*/x86_64|MSYS*/x86_64)  TRIPLE="x86_64-pc-windows-msvc";   PLATFORM="windows"; WIN_ARCH="x86_64";  CL_ARCH="x64" ;;
  *) die "Unsupported host $OS/$ARCH (supported: macOS arm64, Linux x64, Windows x64/arm64 MSVC)" ;;
esac

jobs_count() {
  if command -v nproc >/dev/null 2>&1; then nproc
  elif command -v sysctl >/dev/null 2>&1; then sysctl -n hw.ncpu
  else getconf _NPROCESSORS_ONLN
  fi
}

# ── Read the pinned versions ──────────────────────────────────────────────────
VERSION_FILE="src-tauri/FFMPEG_VERSION"
[[ -f "$VERSION_FILE" ]] || die "Missing $VERSION_FILE"
FFMPEG_VERSION="$(tr -d '[:space:]' < "$VERSION_FILE")"
# zlib is only built on Windows (macOS/Linux link the system libz). Pinned here
# so the CI cache key (which hashes this script) invalidates on bump.
ZLIB_VERSION="v1.3.1"
# gas-preprocessor.pl (Windows arm64 only): translates FFmpeg's GNU-syntax
# aarch64 asm for MSVC's armasm64. Pinned by commit; same cache-key reasoning.
GASPP_COMMIT="ac1836309c2e77023c228b7184485597286289d3"

PREFIX="$REPO_ROOT/src-tauri/vendor/ffmpeg-${TRIPLE}"

# ── Skip if already built ─────────────────────────────────────────────────────
if [[ "$CLEAN" == true ]]; then
  info "Removing existing vendored FFmpeg (--clean)"
  rm -rf "$PREFIX"
fi
if [[ "$PLATFORM" == "windows" ]]; then SENTINEL="$PREFIX/lib/avcodec.lib"; else SENTINEL="$PREFIX/lib/libavcodec.a"; fi
# A shared FFmpeg (DLLs + import libs, e.g. a BtbN download) has the same
# avcodec.lib sentinel but is dynamic — never accept it as ours.
if compgen -G "$PREFIX/bin/avcodec*.dll" >/dev/null || compgen -G "$PREFIX/lib/*.dll.a" >/dev/null; then
  die "$PREFIX holds a SHARED FFmpeg build (DLLs/import libs), not ours — move it aside and re-run"
fi
if [[ -f "$SENTINEL" ]]; then
  success "Vendored FFmpeg already present → $PREFIX (pass --clean to rebuild)"
  exit 0
fi

# ── Prerequisites ─────────────────────────────────────────────────────────────
command -v make >/dev/null 2>&1 || die "make not found"
command -v git  >/dev/null 2>&1 || die "git not found"
case "$PLATFORM" in
  macos)
    command -v clang      >/dev/null 2>&1 || die "clang not found (install Xcode CLT)"
    command -v pkg-config >/dev/null 2>&1 || die "pkg-config not found (brew install pkg-config)"
    ;;
  linux)
    command -v cc         >/dev/null 2>&1 || die "cc not found (apt install build-essential)"
    command -v nasm       >/dev/null 2>&1 || die "nasm not found (apt install nasm) — required for x86 asm decode paths"
    command -v pkg-config >/dev/null 2>&1 || die "pkg-config not found (apt install pkg-config)"
    echo '#include <zlib.h>' | cc -E - >/dev/null 2>&1 \
      || die "zlib headers not found (apt install zlib1g-dev) — required for PNG decode"
    ;;
  windows)
    command -v cl      >/dev/null 2>&1 || die "cl not found — run from an MSVC-enabled MSYS2 shell, or scripts/build-windows.ps1 (see guides/BUILDING.md)"
    command -v nmake   >/dev/null 2>&1 || die "nmake not found — run from an MSVC-enabled MSYS2 shell"
    command -v cygpath >/dev/null 2>&1 || die "cygpath not found — this branch must run under MSYS2"
    # The MSVC env must target this host (vcvars64 on x64, vcvarsall arm64 on arm64).
    cl 2>&1 | head -1 | grep -q "for $CL_ARCH" \
      || die "cl does not target $CL_ARCH ($(cl 2>&1 | head -1)) — enter the matching MSVC dev env"
    if [[ "$WIN_ARCH" == "x86_64" ]]; then
      command -v nasm >/dev/null 2>&1 || die "nasm not found (pacman -S nasm, or the MSVC one on PATH)"
    else
      command -v perl >/dev/null 2>&1 || die "perl not found (pacman -S perl) — gas-preprocessor.pl needs it"
    fi
    # GNU coreutils' link.exe shadowing MSVC's linker breaks the zlib/FFmpeg
    # links. MSVC's link.exe sits beside cl.exe, so put that directory first.
    if link --version 2>/dev/null | grep -qi coreutils; then
      MSVC_BIN="$(dirname "$(command -v cl)")"
      export PATH="$MSVC_BIN:$PATH"
      link --version 2>/dev/null | grep -qi coreutils \
        && die "GNU coreutils 'link' still shadows MSVC link.exe — remove /usr/bin/link.exe"
      warn "GNU coreutils 'link' shadowed MSVC link.exe — moved $MSVC_BIN to the front of PATH"
    fi
    ;;
esac

info "Building decode-only LGPL FFmpeg ${FFMPEG_VERSION} for ${TRIPLE}"

BUILD_DIR="$(mktemp -d)"
trap '[[ -n "${KEEP_FFMPEG_BUILD:-}" ]] && echo "kept $BUILD_DIR" || rm -rf "$BUILD_DIR"' EXIT

# ── The codec contract (single source of truth) ───────────────────────────────
# Mirrored by the `required_decoders_are_registered` test in
# src-tauri/src/media/probe.rs — the two must change together. Everything below is an FFmpeg-NATIVE decoder (LGPL/BSD;
# no external codec libraries), so the LGPL license guard stays satisfiable.
DECODERS="h264,hevc,prores,vp8,vp9,mpeg2video,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,mjpeg,gif,png,webp,bmp,tiff"
DECODERS+=",aac,mp3,ac3,eac3,opus,vorbis,flac,alac"
DECODERS+=",pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_f32le,pcm_alaw,pcm_mulaw,pcm_u8"
PARSERS="h264,hevc,vp8,vp9,mpegvideo,mpeg4video,mjpeg,png,gif,aac,mpegaudio,ac3,opus,vorbis,flac"
DEMUXERS="mov,matroska,avi,image2,gif,aac,mp3,mpegts,mpegps,mpegvideo,m4v,ac3,eac3,ogg,wav,aiff,flac"
BSFS="h264_mp4toannexb,hevc_mp4toannexb"
# Windows GPU decode for the contract's codecs that DXVA can do. d3d11va2 is
# the AVHWDeviceContext form hwdecode.rs uses; d3d11va is the legacy surface
# form, kept so both API styles work. AV1 is deliberately absent: FFmpeg's av1
# decoder is hwaccel-only, so enabling it would add a codec to the contract.
HWACCELS_WINDOWS="h264_d3d11va,h264_d3d11va2,h264_d3d12va"
HWACCELS_WINDOWS+=",hevc_d3d11va,hevc_d3d11va2,hevc_d3d12va"
HWACCELS_WINDOWS+=",vp9_d3d11va,vp9_d3d11va2,vp9_d3d12va"
HWACCELS_WINDOWS+=",mpeg2_d3d11va,mpeg2_d3d11va2,mpeg2_d3d12va"

# ── Windows only: static MSVC zlib into the same prefix ───────────────────────
# The PNG decoder requires zlib and Windows has no system libz. Built with the
# MSVC runtime so it links cleanly into the msvc-target app. Installed as
# zlib.lib: with --toolchain=msvc FFmpeg's configure translates -lz to
# zlib.lib (both in its link probe and in the generated .pc files, which the
# fixup below rewrites to -lzlib). A z.lib makes configure report "zlib
# requested but not found".
if [[ "$PLATFORM" == "windows" ]]; then
  info "Cloning zlib ${ZLIB_VERSION} (shallow)…"
  git clone --depth 1 --branch "$ZLIB_VERSION" \
    https://github.com/madler/zlib.git "$BUILD_DIR/zlib" \
    || die "zlib clone failed — does tag ${ZLIB_VERSION} exist?"
  info "Building static zlib (MSVC)…"
  (cd "$BUILD_DIR/zlib" && nmake -f win32/Makefile.msc zlib.lib) || die "zlib build failed"
  mkdir -p "$PREFIX/include" "$PREFIX/lib"
  cp "$BUILD_DIR/zlib/zlib.h" "$BUILD_DIR/zlib/zconf.h" "$PREFIX/include/"
  # zconf.h tests `#ifdef HAVE_UNISTD_H`, but FFmpeg's config.h (included
  # first) defines it as 0 — so zlib.h would #include <unistd.h>, which MSVC
  # lacks. Test the value instead (what zlib's own configure would emit).
  sed -i 's|^#ifdef HAVE_UNISTD_H\b.*$|#if defined(HAVE_UNISTD_H) \&\& (HAVE_UNISTD_H - 0)|' "$PREFIX/include/zconf.h"
  grep -q '^#if defined(HAVE_UNISTD_H) && (HAVE_UNISTD_H - 0)$' "$PREFIX/include/zconf.h" \
    || die "zconf.h HAVE_UNISTD_H patch did not apply (zlib ${ZLIB_VERSION} layout changed?)"
  cp "$BUILD_DIR/zlib/zlib.lib" "$PREFIX/lib/zlib.lib"
  success "zlib ${ZLIB_VERSION} → $PREFIX/lib/zlib.lib"
fi

# ── Windows arm64 only: gas-preprocessor.pl for armasm64 ──────────────────────
# FFmpeg's configure finds it on PATH and wraps armasm64 with it; without it
# configure dies ("GNU assembler not found"). --disable-asm would also work but
# drops the NEON paths that make software H.264/HEVC decode tolerable.
if [[ "$PLATFORM" == "windows" && "$WIN_ARCH" == "aarch64" ]]; then
  info "Fetching gas-preprocessor.pl @ ${GASPP_COMMIT:0:12}…"
  mkdir -p "$BUILD_DIR/bin"
  curl -fsSL "https://raw.githubusercontent.com/FFmpeg/gas-preprocessor/${GASPP_COMMIT}/gas-preprocessor.pl" \
    -o "$BUILD_DIR/bin/gas-preprocessor.pl" || die "gas-preprocessor.pl download failed"
  chmod +x "$BUILD_DIR/bin/gas-preprocessor.pl"
  export PATH="$BUILD_DIR/bin:$PATH"
fi

info "Cloning FFmpeg ${FFMPEG_VERSION} (shallow)…"
git clone --depth 1 --branch "$FFMPEG_VERSION" \
  https://github.com/FFmpeg/FFmpeg.git "$BUILD_DIR/ffmpeg" \
  || die "Clone failed — does tag ${FFMPEG_VERSION} exist?"

cd "$BUILD_DIR/ffmpeg"

# ── Decode-only, LGPL, native-only, static configure ──────────────────────────
# Licensing: NO --enable-gpl / --enable-nonfree / --enable-version3 → stays
#   LGPL-2.1+ (enforced by the guard below). AVC/HEVC/ProRes are FFmpeg-native
#   LGPL decoders (only the x264/x265 *encoders* are GPL).
# Native-only: no external libs → zero transitive deps → clean static link.
# Libraries: avdevice/avfilter disabled to match the app's ffmpeg-next features
#   (codec, format, software-scaling, software-resampling only). postproc is a
#   GPL lib and stays off by default (no --enable-gpl).
COMMON_FLAGS=(
  --enable-static --disable-shared
  --enable-small --disable-debug
  --disable-programs --disable-doc --disable-network --disable-autodetect
  --disable-avdevice --disable-avfilter
  --disable-everything
  --enable-zlib
  --enable-protocol=file
  --enable-decoder="$DECODERS"
  --enable-parser="$PARSERS"
  --enable-demuxer="$DEMUXERS"
  --enable-bsf="$BSFS"
)
case "$PLATFORM" in
  macos)
    PLATFORM_FLAGS=( --prefix="$PREFIX" --arch=arm64 --cc=clang --enable-pic )
    ;;
  linux)
    PLATFORM_FLAGS=( --prefix="$PREFIX" --enable-pic )
    ;;
  windows)
    # Mixed-form (C:/…) prefix so the generated .pc files and `make install`
    # work from both the MSYS shell and Windows-native pkg-config/cargo.
    PREFIX_WIN="$(cygpath -m "$PREFIX")"
    PLATFORM_FLAGS=(
      --prefix="$PREFIX_WIN"
      --toolchain=msvc --target-os=win64 --arch="$WIN_ARCH"
      --enable-w32threads
      --enable-d3d11va --enable-d3d12va
      --enable-hwaccel="$HWACCELS_WINDOWS"
      --extra-cflags="-I$PREFIX_WIN/include"
      --extra-ldflags="-libpath:$PREFIX_WIN/lib"
    )
    ;;
esac

info "Configuring…"
./configure "${COMMON_FLAGS[@]}" "${PLATFORM_FLAGS[@]}" 2>&1 | tee configure.log \
  || { tail -n 40 ffbuild/config.log >&2 || true; die "configure failed (ffbuild/config.log tail above)"; }

# ── License guard: the whole point of this build ──────────────────────────────
grep -q "License: LGPL version 2.1 or later" configure.log \
  || die "configure did not report 'LGPL version 2.1 or later' — a GPL/version3/nonfree component crept in"
if grep -Eq "^CONFIG_(GPL|NONFREE|VERSION3)=yes" ffbuild/config.mak; then
  die "ffbuild/config.mak enables GPL/NONFREE/VERSION3 — refusing to build"
fi
# Windows: the D3D hwaccels must really be in — configure silently drops an
# --enable-hwaccel whose deps (SDK headers) it can't find.
if [[ "$PLATFORM" == "windows" ]]; then
  for hw in H264_D3D11VA2 HEVC_D3D11VA2 H264_D3D12VA HEVC_D3D12VA; do
    grep -q "^CONFIG_${hw}_HWACCEL=yes" ffbuild/config.mak \
      || die "configure dropped the ${hw,,} hwaccel — Windows SDK d3d11/d3d12 video headers missing?"
  done
fi

info "Compiling (this is fast — decode-only)…"
make -j"$(jobs_count)"
make install

# ── Windows only: MSVC naming + pkg-config fixups ─────────────────────────────
if [[ "$PLATFORM" == "windows" ]]; then
  # --toolchain=msvc emits COFF archives named lib*.a; MSVC's linker (and the
  # -l flags we rewrite below) expect *.lib. Rename and drop the .a originals.
  for a in "$PREFIX"/lib/lib*.a; do
    [[ -e "$a" ]] || continue
    base="$(basename "$a")"          # libavcodec.a
    lib="${base#lib}"                # avcodec.a
    mv "$a" "$PREFIX/lib/${lib%.a}.lib"
  done
  # FFmpeg writes MSVC-style flags (-libpath:…, foo.lib) into the .pc files.
  # Rust's pkg-config crate (and pkgconfiglite) only parse -L/-l form.
  for pc in "$PREFIX"/lib/pkgconfig/*.pc; do
    sed -i \
      -e 's|-libpath:|-L|g' \
      -e 's|\([A-Za-z0-9_][A-Za-z0-9_-]*\)\.lib\b|-l\1|g' \
      "$pc"
  done
  success "Renamed archives to *.lib and rewrote pkg-config files to -L/-l form"
fi

# ── Report ────────────────────────────────────────────────────────────────────
[[ -f "$PREFIX/lib/pkgconfig/libavcodec.pc" ]] || die "pkgconfig missing after install"
LICENSE_LINE="$(grep -m1 '^License:' configure.log || true)"
TOTAL=$(du -sh "$PREFIX/lib" | cut -f1)
echo ""
success "Vendored FFmpeg installed → $PREFIX"
echo -e "  ${BOLD}license:${NC}     ${LICENSE_LINE:-License: LGPL version 2.1 or later}"
echo -e "  ${BOLD}static libs:${NC} $(ls "$PREFIX"/lib/*.a "$PREFIX"/lib/*.lib 2>/dev/null | xargs -n1 basename | tr '\n' ' ')"
echo -e "  ${BOLD}lib size:${NC}    $TOTAL"
echo -e "  ${BOLD}pkgconfig:${NC}   $PREFIX/lib/pkgconfig"
