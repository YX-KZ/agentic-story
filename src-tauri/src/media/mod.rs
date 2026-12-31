//! FFmpeg-backed media decoding: video frame extraction, audio, and metadata probing.
//!
//! # Licensing
//! We statically link our OWN minimal, decode-only, **LGPL** FFmpeg build — no
//! `--enable-gpl`/`--enable-nonfree`, no external libs (AVC/HEVC are FFmpeg's
//! native LGPL decoders). Built by `scripts/build-ffmpeg.sh` into
//! `src-tauri/vendor/ffmpeg-<triple>` and pinned via `src-tauri/FFMPEG_VERSION`.
//!
//! # Build setup (clean-system, no Homebrew)
//! 1. `scripts/build-ffmpeg.sh` — builds + vendors the static libs (idempotent).
//! 2. Point `PKG_CONFIG_PATH` at `…/vendor/ffmpeg-<triple>/lib/pkgconfig`.
//! 3. Build with `--features static-media` (statically links the .a archives).
//!
//! `scripts/build-mac.sh` and CI do all three automatically. Without
//! `static-media`, the build falls back to a system/Homebrew FFmpeg (dev only).
//!
//! Video decode asks for a GPU decoder first (`hwdecode`) and falls back to
//! software. The vendored build is configured with `--disable-autodetect`, so
//! no hwaccel is compiled in yet and every platform currently decodes in
//! software; enabling D3D11VA / VideoToolbox in `build-ffmpeg.sh` is what
//! would make the hardware path engage.

pub mod avif;
pub mod decode;
pub mod exif;
pub mod hwdecode;
pub mod probe;
pub mod video;

pub use probe::{AudioStreamInfo, MediaInfo, VideoStreamInfo};
pub use video::{VideoFrame, extract_frame, extract_frames, frame_to_jpeg};
