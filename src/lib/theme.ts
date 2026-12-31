/**
 * Story theme system — types, defaults, validation, CSS-var mapping.
 *
 * Authors declare named themes in a `/* THEMES: *\/` header block (parsed by
 * inkPreprocessor, same pattern as `/* STYLES: *\/`) and apply one with the
 * `# theme: name` tag. A theme is STICKY GLOBAL: it applies from the tag
 * onward and survives knot changes until the next `# theme:` tag. Agentic Ink
 * 1.1 surface.
 *
 * Resolution order: user settings > story theme > app
 * default, expressed as CSS custom-property fallback chains — e.g.
 * `var(--user-text-box-alpha, var(--theme-text-box-alpha, 0.25))`. This module
 * only produces the `--theme-*` middle tier; it never touches user values.
 *
 * This module is PURE (no DOM, no Svelte, no Tauri) so it is unit-testable in
 * isolation. Asset-path → URL resolution is injected by the caller
 * (StoryPlayer confines paths to the story folder and uses convertFileSrc).
 */

import { FONT_STACKS, normalizeHex, type FontKeyword } from "./textMarkup";

/** `# theme_speaker_label_style:`-style enum. */
export const SPEAKER_LABEL_STYLES = ["inline", "banner", "floating", "none"] as const;
export type SpeakerLabelStyle = (typeof SPEAKER_LABEL_STYLES)[number];

/**
 * One validated theme. All fields optional — unset properties fall through to
 * the app default via the CSS var chain (a theme declaring nothing is a valid
 * way to "reset" to app defaults from the tag onward).
 */
export interface ThemeSpec {
  /** Text-box background color. Normalized 6-digit hex, NO leading '#'. */
  textBoxBackground?: string;
  /** 9-slice border image for the text box — story-relative path (fixed
   *  33.34% slice in v1). */
  textBoxBorder?: string;
  /** Rendered frame thickness in px (default THEME_BORDER_WIDTH_PX). Scale
   *  this up for large/ornate border art. */
  textBoxBorderWidth?: number;
  /** Text-box background alpha 0..1. The USER opacity slider overrides
   *  (replaces, not multiplies) this value. */
  textBoxOpacity?: number;
  /** Font keyword resolved through FONT_STACKS (web-safe allowlist — no
   *  external font loading). */
  fontFamily?: FontKeyword;
  /** Dialogue text color. Normalized 6-digit hex, NO leading '#'. */
  fontColor?: string;
  /** Speaker nameplate rendering. */
  speakerLabelStyle?: SpeakerLabelStyle;
  /** Tiled backdrop image behind/around the media — story-relative path. */
  backgroundPattern?: string;
  /** Solid backdrop color behind the media. Hex, no '#'. */
  backgroundColor?: string;
  /** 9-slice border image framing the whole backdrop — story-relative path. */
  backgroundBorder?: string;
  /** Backdrop frame thickness in px (default THEME_BORDER_WIDTH_PX). */
  backgroundBorderWidth?: number;
  /** Accent for scene-moving CHOICE segments on the dialogue wheel (kind
   *  coloring is always on — this only re-tints it). Hex, no '#'. */
  wheelChoiceAccent?: string;
  /** Accent for HUD-action segments on the dialogue wheel. Hex, no '#'. */
  wheelHudAccent?: string;
}

/** Raw (unvalidated) map as parsed from the THEMES block: name → key → value. */
export type RawThemeMap = Record<string, Record<string, string>>;

/** Validated map: name → ThemeSpec. */
export type ThemeMap = Record<string, ThemeSpec>;

/** Property keys accepted inside a THEMES block entry (authoring surface). */
export const THEME_PROPERTY_KEYS = [
  "text_box_background",
  "text_box_border",
  "text_box_border_width",
  "text_box_opacity",
  "font_family",
  "font_color",
  "speaker_label_style",
  "background_pattern",
  "background_color",
  "background_border",
  "background_border_width",
  "wheel_choice_accent",
  "wheel_hud_accent",
] as const;
export type ThemePropertyKey = (typeof THEME_PROPERTY_KEYS)[number];

/**
 * App default theme. These are the values the
 * CSS fallback chains bottom out at — kept here as the single named record so
 * code and docs agree. `themeToCssVars` emits null for properties a theme
 * doesn't set, which removes the `--theme-*` var and lets CSS fall through to
 * exactly these values.
 */
export const DEFAULT_THEME = {
  textBoxBackground: "000000",
  textBoxBorder: null,
  textBoxOpacity: 0.25,
  textBoxBlurPx: 1, // user/app only — themes have no blur property
  fontFamily: null, // inherit the app font (system-ui stack)
  fontColor: "ffffff",
  speakerLabelStyle: "inline" as SpeakerLabelStyle,
  backgroundPattern: null,
  backgroundColor: "000000",
  backgroundBorder: null,
} as const;

/** 9-slice geometry: the slice percentage is fixed in v1; the rendered
 *  border width is the DEFAULT, overridable per theme via
 *  `text_box_border_width` / `background_border_width` (px). */
export const THEME_BORDER_SLICE_PERCENT = 33.34;
export const THEME_BORDER_WIDTH_PX = 24;

const VALID_FONTS = new Set<string>(Object.keys(FONT_STACKS));
const VALID_LABEL_STYLES = new Set<string>(SPEAKER_LABEL_STYLES);

/**
 * True when a theme asset path is safe to resolve inside the story folder:
 * relative, no traversal, no absolute/drive-letter/URL forms. Theme assets
 * are confined to the story folder by design.
 */
export function isSafeThemeAssetPath(p: string): boolean {
  if (!p) return false;
  if (p.startsWith("/") || p.startsWith("\\")) return false;
  if (/^[A-Za-z]:[\\/]/.test(p)) return false; // Windows drive letter
  if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return false; // URL scheme
  const segments = p.split(/[\\/]/);
  return segments.every((s) => s !== ".." && s.length > 0);
}

export interface ThemeValidationIssue {
  theme: string;
  property: string;
  value: string;
  message: string;
}

/**
 * Validate one raw property value. Returns the normalized value to store on
 * the ThemeSpec, or an error string (starting with the reason) when invalid.
 * Shared between resolveThemeMap (warn + drop) and inkLint (warn, line-anchored).
 */
export function validateThemeProperty(
  key: string,
  value: string
): { ok: true; normalized: string | number } | { ok: false; message: string } {
  switch (key as ThemePropertyKey) {
    case "text_box_background":
    case "font_color":
    case "background_color":
    case "wheel_choice_accent":
    case "wheel_hud_accent": {
      const hex = normalizeHex(value);
      if (!hex) {
        return {
          ok: false,
          message: `expected a 3- or 6-digit hex color WITHOUT '#' (e.g. 3c2814) — '#' starts a comment inside the block`,
        };
      }
      return { ok: true, normalized: hex };
    }
    case "text_box_opacity": {
      const n = parseFloat(value);
      if (!/^\d*\.?\d+$/.test(value) || isNaN(n) || n < 0 || n > 1) {
        return { ok: false, message: "expected a number between 0 and 1" };
      }
      return { ok: true, normalized: n };
    }
    case "text_box_border_width":
    case "background_border_width": {
      const n = parseFloat(value);
      if (!/^\d+(\.\d+)?$/.test(value) || isNaN(n) || n < 1 || n > 200) {
        return {
          ok: false,
          message: "expected a frame thickness in px (plain number, 1–200)",
        };
      }
      return { ok: true, normalized: n };
    }
    case "font_family": {
      const v = value.toLowerCase();
      if (!VALID_FONTS.has(v)) {
        return {
          ok: false,
          message: `not a font keyword. Allowed: ${Object.keys(FONT_STACKS).join(", ")} (web-safe stacks only — no external fonts)`,
        };
      }
      return { ok: true, normalized: v };
    }
    case "speaker_label_style": {
      const v = value.toLowerCase();
      if (!VALID_LABEL_STYLES.has(v)) {
        return {
          ok: false,
          message: `not a recognized style. Allowed: ${SPEAKER_LABEL_STYLES.join(", ")}`,
        };
      }
      return { ok: true, normalized: v };
    }
    case "text_box_border":
    case "background_pattern":
    case "background_border": {
      if (!isSafeThemeAssetPath(value)) {
        return {
          ok: false,
          message:
            "expected a story-relative image path (no leading /, no .., no drive letters or URLs) — theme assets load from the story folder only",
        };
      }
      return { ok: true, normalized: value };
    }
    default:
      return {
        ok: false,
        message: `unknown theme property. Allowed: ${THEME_PROPERTY_KEYS.join(", ")}`,
      };
  }
}

const RAW_KEY_TO_SPEC: Record<ThemePropertyKey, keyof ThemeSpec> = {
  text_box_background: "textBoxBackground",
  text_box_border: "textBoxBorder",
  text_box_border_width: "textBoxBorderWidth",
  text_box_opacity: "textBoxOpacity",
  font_family: "fontFamily",
  font_color: "fontColor",
  speaker_label_style: "speakerLabelStyle",
  background_pattern: "backgroundPattern",
  background_color: "backgroundColor",
  background_border: "backgroundBorder",
  background_border_width: "backgroundBorderWidth",
  wheel_choice_accent: "wheelChoiceAccent",
  wheel_hud_accent: "wheelHudAccent",
};

/**
 * Validate a raw declared map into a ThemeMap. Invalid properties are dropped
 * (warn-and-play — the issue list is for the Transparency Pane); valid ones
 * are normalized. Unknown properties are dropped with an issue too.
 */
export function resolveThemeMap(declared: RawThemeMap | null | undefined): {
  themes: ThemeMap;
  issues: ThemeValidationIssue[];
} {
  const themes: ThemeMap = {};
  const issues: ThemeValidationIssue[] = [];
  if (!declared) return { themes, issues };

  for (const [name, props] of Object.entries(declared)) {
    const spec: ThemeSpec = {};
    for (const [key, value] of Object.entries(props)) {
      const result = validateThemeProperty(key, value);
      if (!result.ok) {
        issues.push({ theme: name, property: key, value, message: result.message });
        continue;
      }
      const specKey = RAW_KEY_TO_SPEC[key as ThemePropertyKey];
      // validateThemeProperty already rejected unknown keys, so specKey exists.
      (spec as Record<string, string | number>)[specKey] = result.normalized;
    }
    themes[name] = spec;
  }
  return { themes, issues };
}

/** "3c2814" → "60 40 20" (space-separated rgb triplet for `rgb(R G B / a)`). */
export function hexToRgbTriplet(hex: string): string {
  const h = normalizeHex(hex) ?? "000000";
  const n = parseInt(h, 16);
  return `${(n >> 16) & 0xff} ${(n >> 8) & 0xff} ${n & 0xff}`;
}

/**
 * The complete `--theme-*` tier for one theme. Every key is always present:
 * `null` means "unset" — the caller must REMOVE that var (Svelte's
 * `style:--x={null}` does) so the CSS chain falls through to the app default.
 * Asset paths go through `resolveAsset` (story-folder confinement +
 * convertFileSrc live in the caller); a resolver returning null drops the var.
 */
export function themeToCssVars(
  spec: ThemeSpec,
  resolveAsset: (storyRelativePath: string) => string | null
): Record<string, string | null> {
  const url = (p: string | undefined): string | null => {
    if (!p) return null;
    const resolved = resolveAsset(p);
    return resolved ? `url("${resolved}")` : null;
  };
  const border = url(spec.textBoxBorder);
  const bgBorder = url(spec.backgroundBorder);
  return {
    "--theme-text-box-bg-rgb": spec.textBoxBackground
      ? hexToRgbTriplet(spec.textBoxBackground)
      : null,
    "--theme-text-box-alpha":
      spec.textBoxOpacity !== undefined ? String(spec.textBoxOpacity) : null,
    "--theme-text-box-border": border,
    "--theme-text-box-border-width": border
      ? `${spec.textBoxBorderWidth ?? THEME_BORDER_WIDTH_PX}px`
      : null,
    "--theme-font-family": spec.fontFamily ? FONT_STACKS[spec.fontFamily] : null,
    "--theme-font-color": spec.fontColor ? `#${spec.fontColor}` : null,
    "--theme-bg-pattern": url(spec.backgroundPattern),
    "--theme-bg-color": spec.backgroundColor ? `#${spec.backgroundColor}` : null,
    "--theme-bg-border": bgBorder,
    "--theme-bg-border-width": bgBorder
      ? `${spec.backgroundBorderWidth ?? THEME_BORDER_WIDTH_PX}px`
      : null,
    "--theme-wheel-choice-accent": spec.wheelChoiceAccent
      ? `#${spec.wheelChoiceAccent}`
      : null,
    "--theme-wheel-hud-accent": spec.wheelHudAccent ? `#${spec.wheelHudAccent}` : null,
  };
}
