/**
 * Media file extensions (lowercase, no leading dot).
 *
 * Lives in its own dependency-free module so headless consumers (ink lint,
 * the standalone checker bundle) can import it without pulling the Tauri
 * runtime that mediaService needs.
 *
 * IMAGE_EXTENSIONS mirrors the canonical Rust list in
 * `src-tauri/src/fs/walk.rs` (`IMAGE_EXTENSIONS`) — mediaService.test.ts pins
 * the two lists together so they can't drift. VIDEO_EXTENSIONS matches
 * `classify_media` in `src-tauri/src/modules/story.rs`.
 */
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif"] as const;
export const VIDEO_EXTENSIONS = ["mp4", "webm", "mov"] as const;

/**
 * Media formats authors reach for that the player never shows — not on the
 * lists above because at least one OS's web view can't display them (TIFF,
 * HEIC, JPEG XL), they aren't raster media (SVG), or they're containers we
 * don't recognize (mkv, avi, m4v, wmv). A `# media:` file reference with one
 * of these is linted (`unsupported-media-format`) and shows a "Can't decode"
 * notice in the player instead of falling through to semantic search.
 */
export const UNSUPPORTED_MEDIA_EXTENSIONS = [
  "tif", "tiff", "heic", "heif", "jxl", "svg", "mkv", "avi", "m4v", "wmv",
] as const;

const UNSUPPORTED_RE = new RegExp(`\\.(${UNSUPPORTED_MEDIA_EXTENSIONS.join("|")})$`, "i");

/** The unsupported extension (lowercase) a source ends in, or null. */
export function unsupportedMediaExtension(source: string): string | null {
  const m = UNSUPPORTED_RE.exec(source.trim());
  return m ? m[1].toLowerCase() : null;
}
