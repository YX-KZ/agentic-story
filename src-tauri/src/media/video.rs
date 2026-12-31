//! Video frame extraction via FFmpeg.
//!
//! Frames are decoded and returned as RGB24 pixel buffers. The caller
//! can re-encode them as JPEG for VLM analysis or any other use.

use std::path::Path;

use ffmpeg_next as ffmpeg;
use ffmpeg_next::software::scaling::flag::Flags as ScaleFlags;
use serde::{Deserialize, Serialize};

use super::hwdecode;

/// A single decoded video frame in RGB24 format.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoFrame {
    /// RGB24 pixel data: width × height × 3 bytes, row-major.
    pub data: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// Position in the video in seconds.
    pub timestamp: f64,
}

/// Extract one frame as close as possible to `timestamp_secs`.
///
/// Seeks to the nearest keyframe before the target, then decodes forward
/// until the presentation timestamp reaches or passes the target. Decodes on
/// the GPU when available (see `hwdecode`); any hardware failure retries the
/// whole extraction in software.
pub fn extract_frame(path: &Path, timestamp_secs: f64) -> Result<VideoFrame, String> {
    match extract_frame_with(path, timestamp_secs, true) {
        Err(e) if e.starts_with(HW_ERROR_PREFIX) => {
            log::warn!("{e} — retrying {} in software", path.display());
            extract_frame_with(path, timestamp_secs, false)
        }
        result => result,
    }
}

/// Marks errors raised while a hardware decoder was attached, so
/// `extract_frame` knows a software retry might succeed.
const HW_ERROR_PREFIX: &str = "[hwdec] ";

fn extract_frame_with(path: &Path, timestamp_secs: f64, allow_hw: bool) -> Result<VideoFrame, String> {
    ffmpeg::init().map_err(|e| format!("FFmpeg init failed: {e}"))?;

    let mut ictx = ffmpeg::format::input(&path)
        .map_err(|e| format!("Cannot open {}: {e}", path.display()))?;

    let (stream_index, time_base, params) = {
        let s = ictx
            .streams()
            .best(ffmpeg::media::Type::Video)
            .ok_or("No video stream found")?;
        (s.index(), s.time_base(), s.parameters())
    };

    let codec_id = params.id();
    let mut ctx = ffmpeg::codec::context::Context::from_parameters(params)
        .map_err(|e| e.to_string())?;
    let hw = if allow_hw { hwdecode::attach(&mut ctx, codec_id) } else { None };
    let tag = |e: String| if hw.is_some() { format!("{HW_ERROR_PREFIX}{e}") } else { e };
    if let Some(hw) = hw {
        log::debug!("Decoding {} with {} hardware acceleration", path.display(), hw.name());
    }

    let mut decoder = ctx.decoder().video().map_err(|e| tag(e.to_string()))?;

    // Seek to a keyframe at or before the target timestamp.
    let avtime = (timestamp_secs * ffmpeg::ffi::AV_TIME_BASE as f64) as i64;
    ictx.seek(avtime, ..avtime).map_err(|e| e.to_string())?;

    let mut scaler: Option<ffmpeg::software::scaling::context::Context> = None;

    for (stream, packet) in ictx.packets() {
        if stream.index() != stream_index {
            continue;
        }

        decoder.send_packet(&packet).map_err(|e| tag(e.to_string()))?;

        let mut frame = ffmpeg::frame::Video::empty();
        while decoder.receive_frame(&mut frame).is_ok() {
            let pts = frame.pts().unwrap_or(0);
            let frame_ts = pts as f64 * f64::from(time_base);

            // Skip frames that are still before the target (after seek to keyframe).
            if frame_ts < timestamp_secs - 0.5 {
                continue;
            }

            // GPU surface → system memory (no-op for software frames).
            let frame = hwdecode::download(std::mem::replace(&mut frame, ffmpeg::frame::Video::empty()), hw)
                .map_err(tag)?;

            let s = match scaler {
                Some(ref mut s) => s,
                None => {
                    scaler = Some(
                        ffmpeg::software::scaling::context::Context::get(
                            frame.format(),
                            frame.width(),
                            frame.height(),
                            ffmpeg::format::Pixel::RGB24,
                            frame.width(),
                            frame.height(),
                            ScaleFlags::BILINEAR,
                        )
                        .map_err(|e| tag(e.to_string()))?,
                    );
                    scaler.as_mut().unwrap()
                }
            };

            let mut rgb = ffmpeg::frame::Video::empty();
            s.run(&frame, &mut rgb).map_err(|e| tag(e.to_string()))?;

            return Ok(VideoFrame {
                data: packed_rgb24(&rgb),
                width: rgb.width(),
                height: rgb.height(),
                timestamp: frame_ts,
            });
        }
    }

    // Tagged too: a hw decoder that silently yields nothing gets a software retry.
    Err(tag(format!(
        "No frame found near {timestamp_secs:.2}s in {}",
        path.display()
    )))
}

/// Copy an RGB24 frame into a tightly packed `width × height × 3` buffer.
///
/// FFmpeg pads each row to its SIMD alignment (`stride`), so `data(0)` is NOT
/// packed whenever `width × 3` isn't a multiple of it — e.g. a 720-wide frame
/// has 2160 bytes of pixels in a 2176-byte row. Copying it whole shears the
/// image diagonally.
fn packed_rgb24(rgb: &ffmpeg::frame::Video) -> Vec<u8> {
    let row = rgb.width() as usize * 3;
    let stride = rgb.stride(0);
    let src = rgb.data(0);
    let mut out = Vec::with_capacity(row * rgb.height() as usize);
    for y in 0..rgb.height() as usize {
        out.extend_from_slice(&src[y * stride..y * stride + row]);
    }
    out
}

/// Extract `count` evenly-spaced frames across the full duration.
///
/// Frames are distributed across the middle 90% of the video so the
/// first and last shots (usually fade-in / fade-out) are avoided.
pub fn extract_frames(path: &Path, count: usize) -> Result<Vec<VideoFrame>, String> {
    if count == 0 {
        return Ok(vec![]);
    }

    // Probe duration first so we can calculate timestamps without opening
    // the full decode context twice.
    let duration = {
        ffmpeg::init().map_err(|e| format!("FFmpeg init failed: {e}"))?;
        let ictx = ffmpeg::format::input(&path)
            .map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
        let raw = ictx.duration();
        if raw <= 0 {
            return Err(format!("Cannot determine duration of {}", path.display()));
        }
        raw as f64 / ffmpeg::ffi::AV_TIME_BASE as f64
    };

    // Spread evenly across the middle 90% to skip intro/outro.
    let margin = duration * 0.05;
    let span = duration - 2.0 * margin;
    let timestamps: Vec<f64> = (0..count)
        .map(|i| {
            if count == 1 {
                duration * 0.5
            } else {
                margin + span * (i as f64 / (count - 1) as f64)
            }
        })
        .collect();

    let mut frames = Vec::with_capacity(count);
    for ts in timestamps {
        match extract_frame(path, ts) {
            Ok(f) => frames.push(f),
            Err(e) => log::warn!("Skipping frame at {ts:.2}s: {e}"),
        }
    }

    if frames.is_empty() {
        return Err(format!(
            "Failed to extract any frames from {}",
            path.display()
        ));
    }

    Ok(frames)
}

/// Encode a `VideoFrame` as a JPEG byte buffer.
///
/// Quality 90 — visually lossless for VLM analysis, keeps payloads compact.
pub fn frame_to_jpeg(frame: &VideoFrame) -> Result<Vec<u8>, String> {
    use image::{ImageBuffer, ImageEncoder, Rgb};
    use image::codecs::jpeg::JpegEncoder;

    let img: ImageBuffer<Rgb<u8>, _> =
        ImageBuffer::from_raw(frame.width, frame.height, frame.data.clone())
            .ok_or("Invalid frame dimensions")?;

    let mut buf = Vec::new();
    let encoder = JpegEncoder::new_with_quality(&mut buf, 90);
    encoder
        .write_image(
            img.as_raw(),
            frame.width,
            frame.height,
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| format!("JPEG encode failed: {e}"))?;

    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_rgb24_strips_row_padding() {
        // 722 × 3 = 2166 bytes/row — not a multiple of FFmpeg's alignment,
        // so the allocated frame is guaranteed to carry per-row padding.
        let (w, h) = (722u32, 3u32);
        let mut frame = ffmpeg::frame::Video::new(ffmpeg::format::Pixel::RGB24, w, h);
        let stride = frame.stride(0);
        assert!(stride > w as usize * 3, "test needs a padded frame (stride {stride})");
        for y in 0..h as usize {
            let row = &mut frame.data_mut(0)[y * stride..(y + 1) * stride];
            row[..w as usize * 3].fill(y as u8 + 1);
            row[w as usize * 3..].fill(0xEE); // padding must never leak through
        }

        let packed = packed_rgb24(&frame);
        assert_eq!(packed.len(), (w * h * 3) as usize);
        for y in 0..h as usize {
            let row = &packed[y * w as usize * 3..(y + 1) * w as usize * 3];
            assert!(row.iter().all(|&b| b == y as u8 + 1), "row {y} sheared");
        }
    }

    /// Hardware and software decode must yield the same frame geometry and
    /// near-identical pixels. Needs a real clip and a GPU, so it's opt-in:
    /// AGENTIC_STORY_TEST_VIDEO=clip.mp4 cargo test hw_matches_sw -- --ignored --nocapture
    #[test]
    #[ignore]
    fn hw_matches_sw() {
        let path = std::path::PathBuf::from(
            std::env::var("AGENTIC_STORY_TEST_VIDEO").expect("set AGENTIC_STORY_TEST_VIDEO"),
        );
        // Prove the GPU path engages (a silent software fallback would also "match").
        ffmpeg::init().unwrap();
        let ictx = ffmpeg::format::input(&path).unwrap();
        let params = ictx.streams().best(ffmpeg::media::Type::Video).unwrap().parameters();
        let id = params.id();
        let mut ctx = ffmpeg::codec::context::Context::from_parameters(params).unwrap();
        let hw = hwdecode::attach(&mut ctx, id).expect("no hardware decoder attached");
        println!("hardware decoder: {}", hw.name());

        for ts in [0.5, 2.0, 4.0] {
            let t = std::time::Instant::now();
            let hw = extract_frame_with(&path, ts, true).expect("hw path");
            let hw_ms = t.elapsed().as_millis();
            let t = std::time::Instant::now();
            let sw = extract_frame_with(&path, ts, false).expect("sw path");
            let sw_ms = t.elapsed().as_millis();
            assert_eq!((hw.width, hw.height), (sw.width, sw.height));
            let mean_abs = hw.data.iter().zip(&sw.data)
                .map(|(a, b)| (*a as i32 - *b as i32).unsigned_abs() as u64)
                .sum::<u64>() as f64 / sw.data.len() as f64;
            println!("{ts}s: {}x{} hw {hw_ms}ms sw {sw_ms}ms mean|Δ| {mean_abs:.2}", sw.width, sw.height);
            assert!(mean_abs < 4.0, "hw/sw frames diverge (mean |Δ| {mean_abs:.2})");
        }
    }
}
