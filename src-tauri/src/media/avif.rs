//! AVIF stills for the analysis paths (CLIP indexing, VLM descriptions).
//!
//! The `image` crate only decodes AVIF through `avif-native`, which links a
//! native libdav1d — a C library none of our three app builds ship. Instead:
//! `avif-parse` (pure Rust) pulls the primary AV1 item out of the HEIF
//! container, and `rav1d` (the pure-Rust port of dav1d, same C ABI) decodes
//! it. The YUV → RGB step follows the sequence header's matrix and range.
//!
//! Scope: single-image AVIF (what cameras, phones and converters write) and
//! the still item of an animated AVIF (first-frame semantics, like GIF).
//! Grid collages and AVIF's own rotate/mirror properties are not handled —
//! `avif-parse` rejects grids with a clear error, which the callers log and
//! skip. Alpha is ignored (the models take RGB). Output is always 8-bit RGB.
//!
//! Cost: rav1d is built without assembly (see Cargo.toml), single-threaded
//! per file — ≈2.4 s for a 12 MP still on Apple M-series (measured
//! 2026-10-04), vs well under 1 s for a JPEG of the same size. Fine for
//! background indexing, which already decodes files in parallel.

use std::io::Cursor;
use std::mem::MaybeUninit;
use std::ptr::NonNull;

use image::{DynamicImage, RgbImage};
use rav1d::include::dav1d::data::Dav1dData;
use rav1d::include::dav1d::dav1d::{Dav1dContext, Dav1dSettings};
use rav1d::include::dav1d::headers::{
    DAV1D_MC_BT2020_CL, DAV1D_MC_BT2020_NCL, DAV1D_MC_BT709,
    DAV1D_MC_FCC, DAV1D_MC_IDENTITY, DAV1D_MC_SMPTE240, DAV1D_PIXEL_LAYOUT_I400,
    DAV1D_PIXEL_LAYOUT_I420, DAV1D_PIXEL_LAYOUT_I422,
};
use rav1d::include::dav1d::picture::Dav1dPicture;
use rav1d::src::lib::{
    dav1d_close, dav1d_data_create, dav1d_data_unref, dav1d_default_settings, dav1d_get_picture,
    dav1d_open, dav1d_picture_unref, dav1d_send_data,
};

/// True when `bytes` is an ISO-BMFF file whose `ftyp` names an AVIF brand
/// (`avif` still or `avis` sequence) as major or compatible brand.
pub fn is_avif(bytes: &[u8]) -> bool {
    ftyp_brands(bytes).is_some_and(|brands| brands.iter().any(|b| b == b"avif" || b == b"avis"))
}

/// The `ftyp` box's major + compatible brands, or `None` if there is no
/// leading `ftyp` box.
fn ftyp_brands(bytes: &[u8]) -> Option<Vec<[u8; 4]>> {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return None;
    }
    let size = u32::from_be_bytes(bytes[0..4].try_into().ok()?) as usize;
    if size < 16 || size > bytes.len() {
        return None;
    }
    let mut brands = vec![bytes[8..12].try_into().ok()?];
    brands.extend(bytes[16..size].chunks_exact(4).filter_map(|c| <[u8; 4]>::try_from(c).ok()));
    Some(brands)
}

/// Decode an AVIF file's primary image to 8-bit RGB. Refuses images wider or
/// taller than `max_side` before decoding any pixels.
pub fn decode_avif(bytes: &[u8], max_side: u32) -> Result<DynamicImage, String> {
    // avif-parse only accepts major brand `avif`. An animated file (`avis`)
    // or one that lists `avif` as a compatible brand still carries a primary
    // still item — rewrite the brand on a copy so the parser reads it.
    let patched;
    let input = if bytes.get(8..12) == Some(b"avif".as_slice()) {
        bytes
    } else {
        let mut copy = bytes.to_vec();
        copy[8..12].copy_from_slice(b"avif");
        patched = copy;
        &patched[..]
    };
    let data = avif_parse::read_avif(&mut Cursor::new(input)).map_err(|e| format!("AVIF container: {e}"))?;
    let meta = data.primary_item_metadata().map_err(|e| format!("AVIF AV1 header: {e}"))?;
    let (w, h) = (meta.max_frame_width.get(), meta.max_frame_height.get());
    if w > max_side || h > max_side {
        return Err(format!("AVIF {w}x{h} exceeds the {max_side}px limit"));
    }
    decode_av1_still(&data.primary_item, max_side)
}

/// Owns a rav1d context; closes it on drop.
struct Decoder(Option<Dav1dContext>);
impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: the context came from `dav1d_open` and is closed exactly once
        // (`dav1d_close` takes it out of the Option).
        unsafe { dav1d_close(Some(NonNull::from(&mut self.0))) };
    }
}

/// Owns an input buffer; releases whatever the decoder hasn't consumed.
struct Data(Dav1dData);
impl Drop for Data {
    fn drop(&mut self) {
        // SAFETY: `self.0` is either empty (default) or from `dav1d_data_create`.
        unsafe { dav1d_data_unref(Some(NonNull::from(&mut self.0))) };
    }
}

/// Owns an output picture; releases it on drop.
struct Picture(Dav1dPicture);
impl Drop for Picture {
    fn drop(&mut self) {
        // SAFETY: `self.0` is either empty (default) or filled by `dav1d_get_picture`.
        unsafe { dav1d_picture_unref(Some(NonNull::from(&mut self.0))) };
    }
}

fn decode_av1_still(obu: &[u8], max_side: u32) -> Result<DynamicImage, String> {
    let eagain = -libc::EAGAIN;

    let mut settings = MaybeUninit::<Dav1dSettings>::uninit();
    // SAFETY: `dav1d_default_settings` writes every field of the struct.
    let mut settings = unsafe {
        dav1d_default_settings(NonNull::new_unchecked(settings.as_mut_ptr()));
        settings.assume_init()
    };
    // One thread: callers already decode many files in parallel (rayon).
    settings.n_threads = 1;
    settings.max_frame_delay = 1;
    settings.frame_size_limit = max_side.saturating_mul(max_side);

    let mut decoder = Decoder(None);
    // SAFETY: both pointers are valid for the duration of the call.
    let r = unsafe { dav1d_open(Some(NonNull::from(&mut decoder.0)), Some(NonNull::from(&mut settings))) };
    let ctx = match (r.0, decoder.0) {
        (0, Some(ctx)) => ctx,
        _ => return Err(format!("AV1 decoder open failed ({})", r.0)),
    };

    let mut data = Data(Dav1dData::default());
    // SAFETY: `data.0` is writable; the returned buffer is `obu.len()` bytes.
    let buf = unsafe { dav1d_data_create(Some(NonNull::from(&mut data.0)), obu.len()) };
    if buf.is_null() {
        return Err("AV1 decoder could not allocate input".into());
    }
    // SAFETY: `buf` points at `obu.len()` writable bytes that don't overlap `obu`.
    unsafe { std::ptr::copy_nonoverlapping(obu.as_ptr(), buf, obu.len()) };

    let mut pic = Picture(Dav1dPicture::default());
    // A still is one temporal unit: feed it, then collect the frame. EAGAIN
    // from send means "fetch a picture first"; from get it means "send more".
    for _ in 0..16 {
        if data.0.sz > 0 {
            // SAFETY: `ctx` is open; `data.0` is a valid input buffer.
            let r = unsafe { dav1d_send_data(Some(ctx), Some(NonNull::from(&mut data.0))) };
            if r.0 < 0 && r.0 != eagain {
                return Err(format!("AV1 decode failed ({})", r.0));
            }
        }
        // SAFETY: `ctx` is open; `pic.0` is writable.
        let r = unsafe { dav1d_get_picture(Some(ctx), Some(NonNull::from(&mut pic.0))) };
        if r.0 == 0 {
            return picture_to_rgb(&pic.0);
        }
        if r.0 != eagain {
            return Err(format!("AV1 decode failed ({})", r.0));
        }
    }
    Err("AV1 decoder produced no picture".into())
}

/// YUV → RGB coefficients (Kr, Kb) for a matrix, `None` for identity (GBR).
fn matrix_coefficients(mtrx: u32) -> Option<(f32, f32)> {
    match mtrx {
        DAV1D_MC_IDENTITY => None,
        DAV1D_MC_BT709 => Some((0.2126, 0.0722)),
        DAV1D_MC_FCC => Some((0.30, 0.11)),
        DAV1D_MC_SMPTE240 => Some((0.212, 0.087)),
        DAV1D_MC_BT2020_NCL | DAV1D_MC_BT2020_CL => Some((0.2627, 0.0593)),
        // BT.601 / BT.470BG, also the default for "unspecified" (as libavif).
        _ => Some((0.299, 0.114)),
    }
}

fn picture_to_rgb(pic: &Dav1dPicture) -> Result<DynamicImage, String> {
    let (w, h) = (pic.p.w as usize, pic.p.h as usize);
    let bpc = pic.p.bpc as u32;
    let layout = pic.p.layout;
    if w == 0 || h == 0 || !(8..=12).contains(&bpc) {
        return Err(format!("AV1 picture {w}x{h} at {bpc} bits is not decodable"));
    }
    let y_plane = pic.data[0].ok_or("AV1 picture has no luma plane")?.as_ptr() as *const u8;
    let mono = layout == DAV1D_PIXEL_LAYOUT_I400;
    let (u_plane, v_plane) = if mono {
        (y_plane, y_plane)
    } else {
        (
            pic.data[1].ok_or("AV1 picture has no chroma plane")?.as_ptr() as *const u8,
            pic.data[2].ok_or("AV1 picture has no chroma plane")?.as_ptr() as *const u8,
        )
    };
    let (y_stride, uv_stride) = (pic.stride[0], pic.stride[1]);
    let ss_x = layout == DAV1D_PIXEL_LAYOUT_I420 || layout == DAV1D_PIXEL_LAYOUT_I422;
    let ss_y = layout == DAV1D_PIXEL_LAYOUT_I420;

    // SAFETY: the picture's ref keeps the planes alive for this function;
    // (x, y) stay inside each plane's w×h (chroma: subsampled) at its stride.
    let read = |plane: *const u8, stride: isize, x: usize, y: usize| -> f32 {
        unsafe {
            let row = plane.offset(stride * y as isize);
            if bpc > 8 {
                (row as *const u16).add(x).read_unaligned() as f32
            } else {
                *row.add(x) as f32
            }
        }
    };

    // SAFETY: `seq_hdr` (when set) lives as long as the picture.
    let seq = pic.seq_hdr.map(|s| unsafe { s.as_ref() });
    let mtrx = seq.map_or(2, |s| s.mtrx);
    let full_range = seq.is_some_and(|s| s.color_range != 0);

    let max = ((1u32 << bpc) - 1) as f32;
    let scale = (1u32 << (bpc - 8)) as f32;
    let mid = (1u32 << (bpc - 1)) as f32;
    let luma = |v: f32| if full_range { v / max } else { (v - 16.0 * scale) / (219.0 * scale) };
    let chroma = |v: f32| if full_range { (v - mid) / max } else { (v - 128.0 * scale) / (224.0 * scale) };
    let to_u8 = |v: f32| (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
    let coeffs = matrix_coefficients(mtrx);

    let mut out = RgbImage::new(w as u32, h as u32);
    for (y, row) in out.rows_mut().enumerate() {
        let cy = if ss_y { y / 2 } else { y };
        for (x, px) in row.enumerate() {
            let yv = read(y_plane, y_stride, x, y);
            if mono {
                let l = to_u8(luma(yv));
                px.0 = [l, l, l];
                continue;
            }
            let cx = if ss_x { x / 2 } else { x };
            let (u, v) = (read(u_plane, uv_stride, cx, cy), read(v_plane, uv_stride, cx, cy));
            px.0 = match coeffs {
                // Identity: the planes are G, B, R.
                None => [to_u8(luma(v)), to_u8(luma(yv)), to_u8(luma(u))],
                Some((kr, kb)) => {
                    let (l, cb, cr) = (luma(yv), chroma(u), chroma(v));
                    let r = l + 2.0 * (1.0 - kr) * cr;
                    let b = l + 2.0 * (1.0 - kb) * cb;
                    let g = (l - kr * r - kb * b) / (1.0 - kr - kb);
                    [to_u8(r), to_u8(g), to_u8(b)]
                }
            };
        }
    }
    Ok(DynamicImage::ImageRgb8(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests-fixtures/avif");

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{FIXTURES}/{name}")).unwrap()
    }

    /// Fixtures are a solid #C03020 frame (see tests-fixtures/avif/README.md);
    /// lossy AV1 lands within a few code values of it.
    fn assert_solid_c03020(img: &DynamicImage, w: u32, h: u32) {
        assert_eq!((img.width(), img.height()), (w, h));
        let px = img.to_rgb8().get_pixel(w / 2, h / 2).0;
        for (got, want) in px.iter().zip([0xC0u8, 0x30, 0x20]) {
            assert!(got.abs_diff(want) <= 6, "pixel {px:?} vs #C03020");
        }
    }

    #[test]
    fn sniffs_avif_brands_only() {
        assert!(is_avif(&fixture("yuv420_8bit.avif")));
        assert!(!is_avif(b"\x89PNG\r\n\x1a\n0000000000"));
        assert!(!is_avif(&[0u8; 8]));
        // HEIC is the same container with a different brand.
        let mut heic = fixture("yuv420_8bit.avif");
        let size = u32::from_be_bytes(heic[0..4].try_into().unwrap()) as usize;
        for chunk in heic[8..size].chunks_exact_mut(4) {
            if chunk == b"avif" || chunk == b"avis" {
                chunk.copy_from_slice(b"heic");
            }
        }
        assert!(!is_avif(&heic));
    }

    #[test]
    fn decodes_8bit_420() {
        assert_solid_c03020(&decode_avif(&fixture("yuv420_8bit.avif"), 12_000).unwrap(), 64, 48);
    }

    #[test]
    fn decodes_10bit_444() {
        assert_solid_c03020(&decode_avif(&fixture("yuv444_10bit.avif"), 12_000).unwrap(), 64, 48);
    }

    #[test]
    fn decodes_still_of_animated_avif() {
        assert_solid_c03020(&decode_avif(&fixture("animated.avif"), 12_000).unwrap(), 64, 48);
    }

    #[test]
    fn refuses_oversized_before_decoding() {
        let err = decode_avif(&fixture("yuv420_8bit.avif"), 32).unwrap_err();
        assert!(err.contains("exceeds"), "{err}");
    }

    #[test]
    fn garbage_is_an_error_not_a_panic() {
        let mut bytes = fixture("yuv420_8bit.avif");
        let n = bytes.len();
        bytes.truncate(n / 2);
        assert!(decode_avif(&bytes, 12_000).is_err());
    }
}
