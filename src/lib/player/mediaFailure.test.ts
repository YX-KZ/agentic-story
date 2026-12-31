import { describe, it, expect } from "vitest";
import {
  decodeFailure,
  isLinuxWebView,
  mediaFileName,
  mediaFilePath,
  notFoundFailure,
  unsupportedFormatFailure,
} from "./mediaFailure";

describe("mediaFileName", () => {
  it("decodes asset-protocol URLs on every OS", () => {
    // macOS / Linux: asset://localhost/<percent-encoded absolute path>
    expect(mediaFileName("asset://localhost/%2FUsers%2Fme%2Fstories%2Fx%2Fmedia%2Fclip%20one.mov")).toBe("clip one.mov");
    // Windows: http://asset.localhost/<percent-encoded drive path>
    expect(mediaFileName("http://asset.localhost/C%3A%5Cstories%5Cx%5Cmedia%5Cphoto.webp")).toBe("photo.webp");
  });

  it("takes the base name of plain paths", () => {
    expect(mediaFileName("workout/01.jpg")).toBe("01.jpg");
    expect(mediaFileName("scan.tiff")).toBe("scan.tiff");
  });

  it("survives a malformed escape", () => {
    expect(mediaFileName("asset://localhost/%E0%A4%A.png")).toContain(".png");
  });
});

describe("mediaFilePath", () => {
  it("gives the real path behind a display URL, in the OS's own form", () => {
    expect(mediaFilePath("asset://localhost/%2FUsers%2Fme%2Fstories%2Fx%2Fmedia%2Fclip%20one.mov")).toBe(
      "/Users/me/stories/x/media/clip one.mov",
    );
    // Windows, with the mixed separators and the cache-busting query the app adds.
    expect(mediaFilePath("http://asset.localhost/C%3A%5Cstories%5Cx%5Cmedia%2Fphoto.webp?v=1")).toBe(
      "C:\\stories\\x\\media\\photo.webp",
    );
  });

  it("passes a plain path through and refuses a web address", () => {
    expect(mediaFilePath("C:\\stories\\x\\media/photo.webp")).toBe("C:\\stories\\x\\media\\photo.webp");
    expect(mediaFilePath("/home/me/stories/x/a.png")).toBe("/home/me/stories/x/a.png");
    expect(mediaFilePath("https://example.com/a.png")).toBeNull();
    expect(mediaFilePath("")).toBeNull();
  });
});

describe("decodeFailure", () => {
  const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";

  it("headlines the file name", () => {
    const f = decodeFailure("asset://localhost/%2Fa%2Fb%2Fpic.avif", "image");
    expect(f.title).toBe("Can't decode pic.avif");
    expect(f.file).toBe("pic.avif");
  });

  it("uses the web view's error message for video when there is one", () => {
    const f = decodeFailure("x/clip.mp4", "video", { error: { code: 4, message: "MEDIA_ERR_SRC_NOT_SUPPORTED: codec" } });
    expect(f.detail).toBe("MEDIA_ERR_SRC_NOT_SUPPORTED: codec");
  });

  it("falls back to a code-based explanation", () => {
    expect(decodeFailure("clip.mp4", "video", { error: { code: 4, message: "" } }).detail).toContain("doesn't support");
    expect(decodeFailure("clip.mp4", "video", { noVideoTrack: true }).detail).toContain("no video track");
  });

  it("adds the GStreamer hint for video on Linux only", () => {
    expect(decodeFailure("clip.mp4", "video", { userAgent: LINUX }).detail).toContain("gstreamer1.0-libav");
    expect(decodeFailure("clip.mp4", "video", { userAgent: MAC }).detail).not.toContain("GStreamer");
    expect(decodeFailure("pic.png", "image", { userAgent: LINUX }).detail).not.toContain("GStreamer");
  });

  it("recognizes desktop Linux, not Android", () => {
    expect(isLinuxWebView(LINUX)).toBe(true);
    expect(isLinuxWebView("Mozilla/5.0 (Linux; Android 14)")).toBe(false);
    expect(isLinuxWebView(MAC)).toBe(false);
  });
});

describe("authoring failures", () => {
  it("unsupported format lists what is supported", () => {
    const f = unsupportedFormatFailure("phone/IMG_0001.HEIC", "heic");
    expect(f.title).toBe("Can't decode IMG_0001.HEIC");
    expect(f.detail).toContain(".heic isn't a supported format");
    expect(f.detail).toContain("avif");
    expect(f.detail).not.toContain("tiff");
  });

  it("missing file says Can't find", () => {
    expect(notFoundFailure("gallery/beach.jpg").title).toBe("Can't find beach.jpg");
  });
});
