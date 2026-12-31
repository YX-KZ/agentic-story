//! Verifies the linked FFmpeg can probe + decode H.264 end-to-end.
//!
//! Anchors the custom decode-only build: run it against the vendored static
//! FFmpeg to confirm that build actually decodes (and, via `otool -L`, that the
//! resulting binary has no Homebrew dependency):
//!
//!   PKG_CONFIG_PATH=src-tauri/vendor/ffmpeg-aarch64-apple-darwin/lib/pkgconfig \
//!     cargo test --manifest-path src-tauri/Cargo.toml \
//!     --features static-media --test media_decode
//!
//! The fixture is a tiny synthetic clip (lavfi testsrc → H.264), so it carries
//! no third-party content.

use std::path::PathBuf;

use agentic_story_lib::media::{extract_frame, probe::probe};

fn fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests-fixtures/h264_sample.mp4")
}

#[test]
fn probe_reports_h264_video_stream() {
    let info = probe(&fixture()).expect("probe should succeed");
    let v = info.video.expect("fixture should have a video stream");
    assert_eq!(v.width, 320);
    assert_eq!(v.height, 240);
    assert!(v.codec_name.contains("h264"), "unexpected codec: {}", v.codec_name);
}

#[test]
fn extract_frame_decodes_rgb24() {
    let frame = extract_frame(&fixture(), 0.5).expect("frame extraction should succeed");
    assert_eq!(frame.width, 320);
    assert_eq!(frame.height, 240);
    // RGB24 → 3 bytes per pixel.
    assert_eq!(frame.data.len(), 320 * 240 * 3, "expected a full RGB24 buffer");
}
