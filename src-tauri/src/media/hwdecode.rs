//! Best-effort hardware video decode with transparent software fallback.
//!
//! [`attach`] binds a platform hardware device to a codec context BEFORE it is
//! opened. Decoded frames then arrive as GPU surfaces, and [`download`] copies
//! them to a system-memory frame (NV12 / P010) that swscale converts as usual.
//!
//! Every failure path degrades to plain software decode — no device, a codec
//! or profile the GPU can't do, or an FFmpeg built without the hwaccel (our
//! minimal macOS build uses `--disable-autodetect`). Set
//! `AGENTIC_STORY_HWDEC=0` to force software decode (benchmarks, driver bugs).
//!
//! Windows prefers D3D11VA: it is vendor-neutral and, on NVIDIA (including
//! RTX Spark / Windows on Arm, where FFmpeg ships without NVDEC), it drives the
//! same NVDEC hardware through the driver's DXVA layer.

use std::collections::HashMap;
use std::os::raw::c_void;
use std::ptr;
use std::sync::{Mutex, OnceLock};

use ffmpeg_next as ffmpeg;
use ffmpeg::ffi;

/// A process-wide device context. Creating a D3D11 device costs ~100 ms —
/// more than decoding a 1080p H.264 frame in software — and frame extraction
/// opens a fresh decoder per timestamp, so devices are created once and shared
/// by reference (AVBufferRef refcounting is atomic; FFmpeg's D3D11 device
/// context serializes its own access).
struct SharedDevice(*mut ffi::AVBufferRef);
// SAFETY: the pointer is only ever av_buffer_ref'd (thread-safe) and never freed.
unsafe impl Send for SharedDevice {}

/// Per device type: `Some` = live device, `None` = creation failed (cached so
/// machines without the hardware don't retry on every frame).
fn devices() -> &'static Mutex<HashMap<i32, Option<SharedDevice>>> {
    static DEVICES: OnceLock<Mutex<HashMap<i32, Option<SharedDevice>>>> = OnceLock::new();
    DEVICES.get_or_init(Default::default)
}

/// A new reference to the shared device of `device_type`, creating it on first use.
unsafe fn device_ref(device_type: ffi::AVHWDeviceType) -> Option<*mut ffi::AVBufferRef> {
    let mut map = devices().lock().ok()?;
    let entry = map.entry(device_type as i32).or_insert_with(|| {
        let mut device: *mut ffi::AVBufferRef = ptr::null_mut();
        let ok = ffi::av_hwdevice_ctx_create(&mut device, device_type, ptr::null(), ptr::null_mut(), 0) >= 0;
        ok.then(|| SharedDevice(device))
    });
    let shared = entry.as_ref()?;
    let r = ffi::av_buffer_ref(shared.0);
    (!r.is_null()).then_some(r)
}

/// A hardware device successfully attached to a decoder context.
#[derive(Debug, Clone, Copy)]
pub struct HwDecode {
    /// The GPU-surface pixel format decoded frames will carry.
    pix_fmt: ffi::AVPixelFormat,
    device_type: ffi::AVHWDeviceType,
}

impl HwDecode {
    pub fn name(&self) -> String {
        unsafe {
            let p = ffi::av_hwdevice_get_type_name(self.device_type);
            if p.is_null() {
                "unknown".to_string()
            } else {
                std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned()
            }
        }
    }
}

/// Device types to try, best first.
fn preferred_device_types() -> &'static [ffi::AVHWDeviceType] {
    use ffi::AVHWDeviceType::*;
    if cfg!(windows) {
        &[AV_HWDEVICE_TYPE_D3D11VA, AV_HWDEVICE_TYPE_D3D12VA]
    } else if cfg!(target_os = "macos") {
        &[AV_HWDEVICE_TYPE_VIDEOTOOLBOX]
    } else {
        &[AV_HWDEVICE_TYPE_VAAPI, AV_HWDEVICE_TYPE_CUDA]
    }
}

fn disabled_by_env() -> bool {
    matches!(
        std::env::var("AGENTIC_STORY_HWDEC").as_deref(),
        Ok("0") | Ok("off") | Ok("false")
    )
}

/// `AGENTIC_STORY_HWDEC=force` skips the size gate (benchmarks, small clips).
fn forced_by_env() -> bool {
    matches!(std::env::var("AGENTIC_STORY_HWDEC").as_deref(), Ok("force"))
}

/// Frames at or below 720p decode faster in software: each hardware decoder
/// pays ~10 ms of surface-pool setup, and frame extraction opens a fresh
/// decoder per timestamp. Measured on RTX Spark (D3D11VA vs software):
/// 720×1280 H.264 ~14 ms vs ~6 ms, 1080p H.264 49 vs 85 ms, 4K HEVC 258 vs 1390 ms.
const HW_MIN_PIXELS: i64 = 1280 * 720 + 1;

fn large_enough(width: i32, height: i32) -> bool {
    width as i64 * height as i64 >= HW_MIN_PIXELS
}

/// The hw surface format `codec` produces for `device_type`, if it supports
/// decoding through a device context of that type.
unsafe fn hw_pix_fmt(
    codec: *const ffi::AVCodec,
    device_type: ffi::AVHWDeviceType,
) -> Option<ffi::AVPixelFormat> {
    let method = ffi::AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX as i32;
    for i in 0.. {
        let cfg = ffi::avcodec_get_hw_config(codec, i);
        if cfg.is_null() {
            return None;
        }
        if (*cfg).methods & method != 0 && (*cfg).device_type == device_type {
            return Some((*cfg).pix_fmt);
        }
    }
    None
}

/// `get_format` callback: pick the hw surface format stashed in `opaque` when
/// the decoder offers it, otherwise FFmpeg's default (first software format).
/// The decoder only offers the hw format when the GPU accepts this stream's
/// profile, so e.g. an unsupported 4:4:4 HEVC silently decodes in software.
unsafe extern "C" fn get_hw_format(
    ctx: *mut ffi::AVCodecContext,
    fmts: *const ffi::AVPixelFormat,
) -> ffi::AVPixelFormat {
    let wanted = (*ctx).opaque as isize as i32;
    let mut p = fmts;
    while *p != ffi::AVPixelFormat::AV_PIX_FMT_NONE {
        if *p as i32 == wanted {
            return *p;
        }
        p = p.add(1);
    }
    ffi::avcodec_default_get_format(ctx, fmts)
}

/// Attach the first working hardware device to an UNOPENED decoder context.
/// Returns `None` (context untouched → software decode) when nothing fits,
/// including frames too small for the GPU to win (see [`HW_MIN_PIXELS`]).
pub fn attach(
    ctx: &mut ffmpeg::codec::context::Context,
    codec_id: ffmpeg::codec::Id,
) -> Option<HwDecode> {
    if disabled_by_env() {
        return None;
    }
    let (width, height) = unsafe { ((*ctx.as_ptr()).width, (*ctx.as_ptr()).height) };
    if !forced_by_env() && !large_enough(width, height) {
        return None;
    }
    let codec = ffmpeg::decoder::find(codec_id)?;
    unsafe {
        for &device_type in preferred_device_types() {
            let Some(pix_fmt) = hw_pix_fmt(codec.as_ptr(), device_type) else {
                continue;
            };
            let Some(device) = device_ref(device_type) else {
                continue;
            };
            let raw = ctx.as_mut_ptr();
            // Our reference moves to the context; avcodec_free_context unrefs it.
            (*raw).hw_device_ctx = device;
            (*raw).opaque = pix_fmt as i32 as isize as *mut c_void;
            (*raw).get_format = Some(get_hw_format);
            return Some(HwDecode { pix_fmt, device_type });
        }
    }
    None
}

/// If `frame` is a GPU surface from `hw`, copy it to system memory; software
/// frames pass through untouched.
pub fn download(
    frame: ffmpeg::frame::Video,
    hw: Option<HwDecode>,
) -> Result<ffmpeg::frame::Video, String> {
    let Some(hw) = hw else { return Ok(frame) };
    unsafe {
        if (*frame.as_ptr()).format != hw.pix_fmt as i32 {
            return Ok(frame); // decoder fell back to software for this stream
        }
        let mut sw = ffmpeg::frame::Video::empty();
        let ret = ffi::av_hwframe_transfer_data(sw.as_mut_ptr(), frame.as_ptr(), 0);
        if ret < 0 {
            return Err(format!(
                "{} frame download failed: {}",
                hw.name(),
                ffmpeg::Error::from(ret)
            ));
        }
        Ok(sw)
    }
}

#[cfg(test)]
mod tests {
    use super::large_enough;

    #[test]
    fn size_gate_keeps_720p_and_below_in_software() {
        assert!(!large_enough(720, 1280));
        assert!(!large_enough(1280, 720));
        assert!(!large_enough(0, 0)); // unknown size → software
        assert!(large_enough(1920, 1080));
        assert!(large_enough(1080, 1920));
        assert!(large_enough(3840, 2160));
    }
}
