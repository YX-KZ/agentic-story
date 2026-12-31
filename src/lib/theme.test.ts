/**
 * Unit tests for the theme module (Agentic Ink 1.1) — validation, resolution,
 * and CSS-var emission. The border-var block exists because the 9-slice frame
 * failed silently in the first live test (a WebKit border-shorthand clobber):
 * these pin that the DATA side always emits what the CSS consumes.
 */
import { describe, expect, it } from "vitest";
import {
  resolveThemeMap,
  themeToCssVars,
  validateThemeProperty,
  isSafeThemeAssetPath,
  hexToRgbTriplet,
  THEME_BORDER_WIDTH_PX,
  type RawThemeMap,
} from "./theme";

const resolver = (p: string) => `asset://localhost/FAKE/${p}`;

describe("validateThemeProperty", () => {
  it("normalizes hex colors (3- and 6-digit, no '#')", () => {
    expect(validateThemeProperty("font_color", "F4E4C1")).toEqual({ ok: true, normalized: "f4e4c1" });
    expect(validateThemeProperty("text_box_background", "abc")).toEqual({ ok: true, normalized: "aabbcc" });
    // A '#' never reaches the validator from a THEMES block (comment-stripped
    // there), but the validator itself is lenient and normalizes it away.
    expect(validateThemeProperty("font_color", "#ffffff")).toEqual({ ok: true, normalized: "ffffff" });
    expect(validateThemeProperty("background_color", "not-a-color").ok).toBe(false);
  });

  it("bounds opacity and border widths", () => {
    expect(validateThemeProperty("text_box_opacity", "0.85")).toEqual({ ok: true, normalized: 0.85 });
    expect(validateThemeProperty("text_box_opacity", "1.5").ok).toBe(false);
    expect(validateThemeProperty("text_box_border_width", "40")).toEqual({ ok: true, normalized: 40 });
    expect(validateThemeProperty("text_box_border_width", "0").ok).toBe(false);
    expect(validateThemeProperty("text_box_border_width", "40px").ok).toBe(false); // plain number, no unit
    expect(validateThemeProperty("background_border_width", "300").ok).toBe(false);
  });

  it("rejects unsafe asset paths and unknown properties", () => {
    expect(validateThemeProperty("text_box_border", "media/frame.png").ok).toBe(true);
    expect(validateThemeProperty("text_box_border", "../secrets.png").ok).toBe(false);
    expect(validateThemeProperty("text_box_border", "/etc/passwd").ok).toBe(false);
    expect(validateThemeProperty("text_box_border", "https://x.test/f.png").ok).toBe(false);
    expect(validateThemeProperty("totally_made_up", "x").ok).toBe(false);
  });
});

describe("isSafeThemeAssetPath", () => {
  it("accepts story-relative, rejects traversal/absolute/URL/drive forms", () => {
    expect(isSafeThemeAssetPath("media/borders/frame.png")).toBe(true);
    expect(isSafeThemeAssetPath("..\\up.png")).toBe(false);
    expect(isSafeThemeAssetPath("C:\\evil.png")).toBe(false);
    expect(isSafeThemeAssetPath("asset://x")).toBe(false);
    expect(isSafeThemeAssetPath("")).toBe(false);
  });
});

describe("resolveThemeMap + themeToCssVars", () => {
  const raw: RawThemeMap = {
    saloon: {
      text_box_background: "3c2814",
      text_box_opacity: "0.9",
      text_box_border: "media/border_gold.png",
      text_box_border_width: "40",
      font_family: "display",
      font_color: "f4e4c1",
      background_pattern: "media/pattern_wood.png",
      background_color: "1a0f08",
      background_border: "media/poster.png",
    },
  };

  it("emits the full --theme-* tier, border vars included", () => {
    const { themes, issues } = resolveThemeMap(raw);
    expect(issues).toEqual([]);
    const vars = themeToCssVars(themes.saloon, resolver);
    expect(vars["--theme-text-box-bg-rgb"]).toBe("60 40 20");
    expect(vars["--theme-text-box-alpha"]).toBe("0.9");
    expect(vars["--theme-text-box-border"]).toBe('url("asset://localhost/FAKE/media/border_gold.png")');
    expect(vars["--theme-text-box-border-width"]).toBe("40px");
    expect(vars["--theme-bg-pattern"]).toBe('url("asset://localhost/FAKE/media/pattern_wood.png")');
    expect(vars["--theme-bg-color"]).toBe("#1a0f08");
    expect(vars["--theme-bg-border"]).toBe('url("asset://localhost/FAKE/media/poster.png")');
    expect(vars["--theme-bg-border-width"]).toBe(`${THEME_BORDER_WIDTH_PX}px`); // default when unset
  });

  it("border width defaults to THEME_BORDER_WIDTH_PX and disappears with the border", () => {
    const { themes } = resolveThemeMap({
      framed: { text_box_border: "media/f.png" },
      plain: { text_box_background: "000000" },
    });
    const framed = themeToCssVars(themes.framed, resolver);
    expect(framed["--theme-text-box-border-width"]).toBe(`${THEME_BORDER_WIDTH_PX}px`);
    const plain = themeToCssVars(themes.plain, resolver);
    expect(plain["--theme-text-box-border"]).toBeNull();
    expect(plain["--theme-text-box-border-width"]).toBeNull();
  });

  it("drops the border var (and its width) when the asset resolver refuses the path", () => {
    const { themes, issues } = resolveThemeMap({ bad: { text_box_border: "media/f.png" } });
    expect(issues).toEqual([]);
    const vars = themeToCssVars(themes.bad, () => null);
    expect(vars["--theme-text-box-border"]).toBeNull();
    expect(vars["--theme-text-box-border-width"]).toBeNull();
  });

  it("collects issues for invalid properties but keeps the valid rest (warn-and-play)", () => {
    const { themes, issues } = resolveThemeMap({
      messy: {
        font_family: "papyrus", // not a keyword
        font_color: "f4e4c1",
        text_box_border_width: "9999", // out of range
      },
    });
    expect(issues.map((i) => i.property).sort()).toEqual(["font_family", "text_box_border_width"]);
    expect(themes.messy.fontColor).toBe("f4e4c1");
    expect(themes.messy.fontFamily).toBeUndefined();
    expect(themes.messy.textBoxBorderWidth).toBeUndefined();
  });
});

describe("hexToRgbTriplet", () => {
  it("converts and tolerates shorthand", () => {
    expect(hexToRgbTriplet("3c2814")).toBe("60 40 20");
    expect(hexToRgbTriplet("fff")).toBe("255 255 255");
  });
});
