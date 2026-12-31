//! The one image decoder every analysis path uses (CLIP indexing and VLM
//! description generation): decode with memory limits, apply the EXIF
//! orientation, return the upright image. Each consumer then resizes
//! **once** to its own target (384×384 for CLIP, fit-within-1024 for the
//! VLM) — there is no shared pre-shrink step, because the `image` crate's
//! JPEG decoder (zune-jpeg) cannot decode at reduced size, so the full
//! decode is the unavoidable cost and a second resize would only add work.
//!
//! Without the orientation step, portrait phone photos (stored sideways with
//! an EXIF flag saying which way is up) reach the model sideways; the VLM
//! path had this since 2026-09, the CLIP path gets it here. The limits turn
//! a pathological file (a 50,000×50,000 PNG, a decompression bomb) into an
//! error instead of an out-of-memory.
//!
//! AVIF is sniffed by its `ftyp` brand and routed to [`super::avif`] (the
//! `image` crate can't decode it without a native libdav1d).

use std::io::Cursor;
use std::path::Path;

use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageReader, Limits};

/// Largest side accepted. 12k covers every camera; a 100 MP medium-format
/// still fits (11,664 wide).
pub const MAX_SIDE: u32 = 12_000;
/// Decoder allocation budget. A 12k × 12k RGB8 image is 432 MB.
pub const MAX_ALLOC: u64 = 768 * 1024 * 1024;

fn limits() -> Limits {
    let mut l = Limits::default();
    l.max_image_width = Some(MAX_SIDE);
    l.max_image_height = Some(MAX_SIDE);
    l.max_alloc = Some(MAX_ALLOC);
    l
}

/// Decode `bytes` (any format the `image` crate is built with, plus AVIF)
/// under the limits and apply the EXIF orientation.
pub fn decode_oriented_bytes(bytes: &[u8]) -> Result<DynamicImage, image::ImageError> {
    if super::avif::is_avif(bytes) {
        return super::avif::decode_avif(bytes, MAX_SIDE).map_err(|e| {
            image::ImageError::Decoding(image::error::DecodingError::new(
                image::error::ImageFormatHint::Exact(image::ImageFormat::Avif),
                e,
            ))
        });
    }
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    reader.limits(limits());
    let mut decoder = reader.into_decoder()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder)?;
    if orientation != Orientation::NoTransforms {
        img.apply_orientation(orientation);
    }
    Ok(img)
}

/// Read and decode the file at `path` upright, under the limits.
pub fn decode_oriented(path: &Path) -> Result<DynamicImage, String> {
    // Crash breadcrumb: if the decoder takes the process down, the next
    // launch knows which file it was (fs/breadcrumb.rs).
    let _crumb = crate::fs::breadcrumb::begin("decode", path);
    let bytes = std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    decode_oriented_bytes(&bytes).map_err(|e| format!("decode {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageEncoder, RgbImage};

    #[test]
    fn plain_png_decodes_unchanged() {
        let img = RgbImage::from_fn(40, 20, |x, _| image::Rgb([x as u8, 0, 0]));
        let mut buf = Vec::new();
        image::codecs::png::PngEncoder::new(&mut buf)
            .write_image(img.as_raw(), 40, 20, image::ExtendedColorType::Rgb8)
            .unwrap();
        let out = decode_oriented_bytes(&buf).unwrap();
        assert_eq!((out.width(), out.height()), (40, 20));
        assert_eq!(out.to_rgb8().get_pixel(39, 0).0, [39, 0, 0]);
    }

    /// A PNG cut in half is an error, not a partial image — the analysis paths rely on that to skip it.
    #[test]
    fn truncated_png_is_an_error() {
        let img = RgbImage::from_fn(64, 64, |x, y| image::Rgb([x as u8, y as u8, 7]));
        let mut buf = Vec::new();
        image::codecs::png::PngEncoder::new(&mut buf)
            .write_image(img.as_raw(), 64, 64, image::ExtendedColorType::Rgb8)
            .unwrap();
        assert!(decode_oriented_bytes(&buf[..buf.len() / 2]).is_err());
    }

    /// Insert an APP1 Exif segment carrying `Orientation = 6` (rotate 90° CW)
    /// right after the JPEG SOI marker — no encoder in the crate writes one.
    fn with_exif_orientation_6(jpeg: &[u8]) -> Vec<u8> {
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
        let tiff: [u8; 26] = [
            b'I', b'I', 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, // little-endian TIFF, IFD0 at 8
            0x01, 0x00, // one entry
            0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, // Orientation SHORT 6
            0x00, 0x00, 0x00, 0x00, // no next IFD
        ];
        let mut out = vec![0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x22];
        out.extend_from_slice(b"Exif\0\0");
        out.extend_from_slice(&tiff);
        out.extend_from_slice(&jpeg[2..]);
        out
    }

    #[test]
    fn exif_rotated_jpeg_comes_back_upright() {
        // 40×20 landscape pixels tagged "rotate 90° clockwise" ⇒ 20×40 upright.
        let img = RgbImage::from_fn(40, 20, |x, _| image::Rgb([x as u8 * 6, 0, 0]));
        let mut plain = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut plain, 100)
            .write_image(img.as_raw(), 40, 20, image::ExtendedColorType::Rgb8)
            .unwrap();
        assert_eq!(decode_oriented_bytes(&plain).unwrap().width(), 40);
        let tagged = with_exif_orientation_6(&plain);
        let out = decode_oriented_bytes(&tagged).unwrap();
        assert_eq!((out.width(), out.height()), (20, 40));
    }

    #[test]
    fn oversized_image_is_refused_not_decoded() {
        // A PNG header claiming 20,000 × 20,000 is rejected by the width limit
        // before any pixel memory is touched.
        let mut buf = Vec::new();
        image::codecs::png::PngEncoder::new(&mut buf)
            .write_image(&[0u8; 3], 1, 1, image::ExtendedColorType::Rgb8)
            .unwrap();
        // Patch the IHDR width/height (bytes 16..24, big-endian).
        buf[16..20].copy_from_slice(&20_000u32.to_be_bytes());
        buf[20..24].copy_from_slice(&20_000u32.to_be_bytes());
        assert!(decode_oriented_bytes(&buf).is_err());
    }
}
