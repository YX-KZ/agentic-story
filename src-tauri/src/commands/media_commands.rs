//! Tauri commands for FFmpeg media operations.
//!
//! These commands expose frame extraction and media probing to the frontend.
//! They are the integration point between the Ink/story pipeline and FFmpeg:
//! video files can be probed for metadata and sampled for VLM analysis
//! using the same base64-JPEG path as still images.

use std::path::PathBuf;

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::fs::get_paths;
use crate::media::probe::{self, MediaInfo};
use crate::media::video;

// ── Request / response types ────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeRequest {
    pub path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractFrameRequest {
    /// Absolute or content-root-relative path to the video file.
    pub path: String,
    /// Target position in seconds. Nearest decoded frame is returned.
    pub timestamp_secs: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractFramesRequest {
    pub path: String,
    /// Number of evenly-spaced frames to extract across the video.
    pub count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameResult {
    /// Base64-encoded JPEG suitable for VLM analysis or `<img src="data:…">`.
    pub jpeg_base64: String,
    pub width: u32,
    pub height: u32,
    pub timestamp: f64,
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/// Resolve a path that may be absolute or relative to the content root.
fn resolve_path(raw: &str) -> PathBuf {
    let p = PathBuf::from(raw);
    if p.is_absolute() {
        p
    } else {
        get_paths().content_root.join(p)
    }
}

fn frame_to_result(frame: crate::media::VideoFrame) -> Result<FrameResult, String> {
    let jpeg = video::frame_to_jpeg(&frame)?;
    let jpeg_base64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
    Ok(FrameResult {
        jpeg_base64,
        width: frame.width,
        height: frame.height,
        timestamp: frame.timestamp,
    })
}

// ── Commands ─────────────────────────────────────────────────────────────────

/// Return metadata (dimensions, duration, codecs) for any media file.
///
/// Works for video, audio, and image containers that FFmpeg can open.
/// Does not decode any frames — fast enough to call on every file in a scan.
#[tauri::command]
pub async fn probe_media(request: ProbeRequest) -> Result<MediaInfo, String> {
    let path = resolve_path(&request.path);
    tokio::task::spawn_blocking(move || {
        let _crumb = crate::fs::breadcrumb::begin("probe", &path);
        probe::probe(&path)
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Extract one video frame near `timestamp_secs` and return it as a JPEG.
///
/// The returned JPEG can be passed directly to `analyze_image` / the VLM
/// pipeline for description generation.
#[tauri::command]
pub async fn extract_video_frame(request: ExtractFrameRequest) -> Result<FrameResult, String> {
    let path = resolve_path(&request.path);
    let ts = request.timestamp_secs;
    tokio::task::spawn_blocking(move || {
        let _crumb = crate::fs::breadcrumb::begin("video", &path);
        let frame = video::extract_frame(&path, ts)?;
        frame_to_result(frame)
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Extract multiple evenly-spaced frames from a video, each as a JPEG.
///
/// Useful for building a visual summary of a video file or feeding several
/// frames to the VLM for richer scene descriptions.
#[tauri::command]
pub async fn extract_video_frames(
    request: ExtractFramesRequest,
) -> Result<Vec<FrameResult>, String> {
    let path = resolve_path(&request.path);
    let count = request.count.min(32); // cap to avoid accidental huge batches
    tokio::task::spawn_blocking(move || {
        let _crumb = crate::fs::breadcrumb::begin("video", &path);
        let frames = video::extract_frames(&path, count)?;
        frames.into_iter().map(frame_to_result).collect()
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}
