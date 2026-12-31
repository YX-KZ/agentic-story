// Visible media failures — no silent black screens.
//
// When the web view can't show a story's image or video (unsupported codec,
// corrupt file, a format only some OSes decode), the media layer draws a
// notice where the media would be: "Can't decode <file>" plus one line of
// detail. The file name is the point — it's what the player searches for.
// The same text goes to the Transparency Pane (media category).

import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "../mediaFormats";
import { nativePath } from "../osPath";

export interface MediaFailure {
  /** Base file name as authored/on disk, e.g. "clip.mov". */
  file: string;
  /** Headline, e.g. "Can't decode clip.mov". */
  title: string;
  /** One line of explanation, or null. */
  detail: string | null;
}

/** Base file name from a display URL (asset protocol, percent-encoded full
 *  path) or a plain path. */
export function mediaFileName(urlOrPath: string): string {
  let path = urlOrPath;
  try {
    path = decodeURIComponent(new URL(urlOrPath).pathname);
  } catch {
    // Not a URL (or a malformed escape) — treat it as a path.
  }
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? urlOrPath;
}

/** The file's real path on disk, in the OS's own form, from a display URL
 *  (asset protocol: the whole path, percent-encoded, is the URL's one path
 *  segment) or a plain path. Null for a web address. This is what the
 *  Transparency Pane records: the display URL opens nowhere outside the app. */
export function mediaFilePath(urlOrPath: string): string | null {
  try {
    const url = new URL(urlOrPath);
    if (url.protocol === "asset:" || url.hostname === "asset.localhost") {
      return nativePath(decodeURIComponent(url.pathname.slice(1)));
    }
    if (/^(https?|blob|data):$/.test(url.protocol)) return null;
  } catch {
    // Not a URL (or a malformed escape) — treat it as a path.
  }
  return urlOrPath ? nativePath(urlOrPath) : null;
}

/** True on desktop Linux (WebKitGTK), where video codecs come from the
 *  system's GStreamer plugins. */
export function isLinuxWebView(userAgent: string): boolean {
  return /Linux/.test(userAgent) && !/Android/.test(userAgent);
}

const LINUX_VIDEO_HINT =
  "On Linux, video codecs come from GStreamer — installing gstreamer1.0-libav " +
  "and gstreamer1.0-plugins-good/-bad (names vary by distro) usually fixes this.";

/** What the web view says about a failed <video> (MediaError), condensed. */
function videoErrorDetail(error: { code: number; message?: string } | null): string {
  const message = error?.message?.trim();
  if (message) return message;
  switch (error?.code) {
    case 2: return "The file couldn't be read.";
    case 3: return "The video data is corrupt or uses an unsupported codec variant.";
    case 4: return "This system's player doesn't support this video's format or codec.";
    default: return "This system's player couldn't play this video.";
  }
}

/** A file the web view failed to decode. */
export function decodeFailure(
  src: string,
  kind: "image" | "video",
  opts: { error?: { code: number; message?: string } | null; userAgent?: string; noVideoTrack?: boolean } = {},
): MediaFailure {
  const file = mediaFileName(src);
  let detail: string;
  if (kind === "image") {
    detail = "This system's web view can't display this image (unsupported variant or corrupt file).";
  } else {
    detail = opts.noVideoTrack
      ? "The file has no video track this system can decode."
      : videoErrorDetail(opts.error ?? null);
    if (isLinuxWebView(opts.userAgent ?? "")) detail += ` ${LINUX_VIDEO_HINT}`;
  }
  return { file, title: `Can't decode ${file}`, detail };
}

/** An explicit file reference with an extension the player never shows. */
export function unsupportedFormatFailure(source: string, ext: string): MediaFailure {
  const file = mediaFileName(source);
  return {
    file,
    title: `Can't decode ${file}`,
    detail:
      `.${ext} isn't a supported format. Images: ${IMAGE_EXTENSIONS.join(", ")}; ` +
      `video: ${VIDEO_EXTENSIONS.join(", ")}.`,
  };
}

/** An explicit file reference that isn't in the story's media library. */
export function notFoundFailure(source: string): MediaFailure {
  const file = mediaFileName(source);
  return {
    file,
    title: `Can't find ${file}`,
    detail:
      "Files resolve from the story folder (a path is literal from its root) or a character this story loads.",
  };
}
