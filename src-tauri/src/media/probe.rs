//! Media metadata probing — fast file inspection without full decode.

use std::path::Path;

use ffmpeg_next as ffmpeg;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaInfo {
    pub duration_secs: f64,
    pub format_name: String,
    pub bit_rate: i64,
    pub video: Option<VideoStreamInfo>,
    pub audio: Option<AudioStreamInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoStreamInfo {
    pub width: u32,
    pub height: u32,
    pub codec_name: String,
    pub frame_rate: f64,
    pub duration_secs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioStreamInfo {
    pub codec_name: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub duration_secs: f64,
}

/// Open a media file and return its metadata without decoding any frames.
pub fn probe(path: &Path) -> Result<MediaInfo, String> {
    ffmpeg::init().map_err(|e| format!("FFmpeg init failed: {e}"))?;

    let ictx = ffmpeg::format::input(&path)
        .map_err(|e| format!("Cannot open {}: {e}", path.display()))?;

    let format_name = ictx.format().name().to_string();
    let bit_rate = ictx.bit_rate();

    // Duration from the container; individual streams may differ.
    let container_duration = duration_from_avtime(ictx.duration());

    let video = ictx.streams().best(ffmpeg::media::Type::Video).map(|s| {
        let tb = s.time_base();
        let stream_duration = if s.duration() != ffmpeg::ffi::AV_NOPTS_VALUE as i64 {
            s.duration() as f64 * f64::from(tb)
        } else {
            container_duration
        };

        let frame_rate = {
            let r = s.rate();
            if r.denominator() != 0 {
                r.numerator() as f64 / r.denominator() as f64
            } else {
                0.0
            }
        };

        let codec_name = codec_name_for(s.parameters().id());

        // width/height from stream parameters via the codec context
        let (width, height) = {
            use ffmpeg::codec::context::Context;
            Context::from_parameters(s.parameters())
                .ok()
                .and_then(|ctx| ctx.decoder().video().ok())
                .map(|v| (v.width(), v.height()))
                .unwrap_or((0, 0))
        };

        VideoStreamInfo {
            width,
            height,
            codec_name,
            frame_rate,
            duration_secs: stream_duration,
        }
    });

    let audio = ictx.streams().best(ffmpeg::media::Type::Audio).map(|s| {
        let tb = s.time_base();
        let stream_duration = if s.duration() != ffmpeg::ffi::AV_NOPTS_VALUE as i64 {
            s.duration() as f64 * f64::from(tb)
        } else {
            container_duration
        };

        let codec_name = codec_name_for(s.parameters().id());

        let (sample_rate, channels) = {
            use ffmpeg::codec::context::Context;
            Context::from_parameters(s.parameters())
                .ok()
                .and_then(|ctx| ctx.decoder().audio().ok())
                .map(|a| (a.rate(), a.channel_layout().channels() as u16))
                .unwrap_or((0, 0))
        };

        AudioStreamInfo {
            codec_name,
            sample_rate,
            channels,
            duration_secs: stream_duration,
        }
    });

    Ok(MediaInfo {
        duration_secs: container_duration,
        format_name,
        bit_rate,
        video,
        audio,
    })
}

fn duration_from_avtime(avtime: i64) -> f64 {
    if avtime == ffmpeg::ffi::AV_NOPTS_VALUE as i64 || avtime <= 0 {
        return 0.0;
    }
    avtime as f64 / ffmpeg::ffi::AV_TIME_BASE as f64
}

fn codec_name_for(id: ffmpeg::codec::Id) -> String {
    ffmpeg::codec::decoder::find(id)
        .map(|c| c.name().to_string())
        .unwrap_or_else(|| format!("{id:?}"))
}

#[cfg(test)]
mod decoder_availability {
    use super::ffmpeg;

    /// The decode-only FFmpeg (scripts/build-ffmpeg.sh) must actually REGISTER
    /// these decoders at runtime. Symbol-table checks on the linked binary are
    /// unreliable (the linker coalesces names while keeping code reachable via
    /// FFmpeg's internal codec_list), so we ask avcodec_find_decoder directly.
    ///
    /// This list mirrors the `--enable-decoder` contract in
    /// scripts/build-ffmpeg.sh (DECODERS) — the two must change together.
    #[test]
    fn required_decoders_are_registered() {
        use ffmpeg::codec::Id;
        let _ = ffmpeg::init();
        let required = [
            // Video
            ("h264", Id::H264),
            ("hevc", Id::HEVC),
            ("prores", Id::PRORES),
            ("mpeg2video", Id::MPEG2VIDEO),
            ("mpeg4", Id::MPEG4),
            ("msmpeg4v1", Id::MSMPEG4V1),
            ("msmpeg4v2", Id::MSMPEG4V2),
            ("msmpeg4v3", Id::MSMPEG4V3),
            ("vp8", Id::VP8),
            ("vp9", Id::VP9),
            ("mjpeg", Id::MJPEG),
            ("gif", Id::GIF),
            // Images
            ("png", Id::PNG),
            ("webp", Id::WEBP),
            ("bmp", Id::BMP),
            ("tiff", Id::TIFF),
            // Audio
            ("aac", Id::AAC),
            ("mp3", Id::MP3),
            ("ac3", Id::AC3),
            ("eac3", Id::EAC3),
            ("opus", Id::OPUS),
            ("vorbis", Id::VORBIS),
            ("flac", Id::FLAC),
            ("alac", Id::ALAC),
            ("pcm_s16le", Id::PCM_S16LE),
        ];
        let missing: Vec<&str> = required
            .iter()
            .filter(|(_, id)| ffmpeg::codec::decoder::find(*id).is_none())
            .map(|(name, _)| *name)
            .collect();
        assert!(missing.is_empty(), "decoders not registered at runtime: {missing:?}");
    }
}
