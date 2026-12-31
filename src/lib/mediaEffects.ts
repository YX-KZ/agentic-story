/**
 * `# media_effect:` value grammar — shared by the player (mediaController) and
 * the checker (inkLint), so this module is dependency-free like mediaFormats.
 *
 * Grammar (Agentic Ink 1.9, additive over the 1.0 single-name form):
 *
 *   effects := effect ( (","|whitespace)+ effect )*
 *   effect  := name | name "(" strength ")"
 *   name    := one of MEDIA_EFFECT_PRESETS (case-insensitive)
 *   strength:= number, optionally with "%" — or "px" for blur
 *              (a unitless blur strength means pixels)
 *
 * `sepia` alone still maps to its 1.0 preset (`sepia(0.8)`), so every existing
 * story renders exactly as before. `grayscale blur(1px)` stacks a black-and-
 * white pass with a one-pixel softening — the "this is a flashback" look.
 * Each effect becomes one CSS filter function; the result is the space-joined
 * filter list in the author's order (CSS applies them left to right).
 */

/** Built-in presets: the CSS filter used when the effect carries no strength. */
export const MEDIA_EFFECT_PRESETS: Readonly<Record<string, string>> = {
  sepia: "sepia(0.8)",
  blur: "blur(3px)",
  grayscale: "grayscale(1)",
  brightness: "brightness(1.3)",
  contrast: "contrast(1.5)",
  invert: "invert(1)",
  saturate: "saturate(2)",
};

/** Effect names in documentation order. */
export const MEDIA_EFFECT_NAMES: readonly string[] = Object.keys(MEDIA_EFFECT_PRESETS);

export interface ParsedMediaEffects {
  /** The CSS `filter` value, or null when nothing valid was given. */
  filter: string | null;
  /** Effect names that are not presets (dropped). */
  unknown: string[];
  /** Tokens whose strength is malformed, e.g. `blur(soft)` (dropped). */
  badStrength: string[];
  /** Tokens that aren't `name` / `name(strength)` at all (dropped). */
  malformed: string[];
}

const TOKEN = /^([A-Za-z_-]+)(?:\((.*)\))?$/;
const STRENGTH = /^(\d+(?:\.\d+)?|\.\d+)(px|%)?$/;

/** Split on commas and whitespace that sit OUTSIDE parentheses. */
function tokenize(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === "," || /\s/.test(ch))) {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Parse a `# media_effect:` value into a CSS filter list plus what was dropped. */
export function parseMediaEffects(value: string | null | undefined): ParsedMediaEffects {
  const result: ParsedMediaEffects = { filter: null, unknown: [], badStrength: [], malformed: [] };
  if (!value) return result;
  const parts: string[] = [];
  for (const token of tokenize(value.trim())) {
    const m = TOKEN.exec(token);
    if (!m) {
      result.malformed.push(token);
      continue;
    }
    const name = m[1].toLowerCase();
    const preset = MEDIA_EFFECT_PRESETS[name];
    if (!preset) {
      result.unknown.push(m[1]);
      continue;
    }
    if (m[2] === undefined) {
      parts.push(preset);
      continue;
    }
    const s = STRENGTH.exec(m[2].trim());
    // blur is a length (px); every other preset is a number or percentage.
    const unitOk = s && (name === "blur" ? s[2] !== "%" : s[2] !== "px");
    if (!s || !unitOk) {
      result.badStrength.push(token);
      continue;
    }
    const unit = s[2] ?? (name === "blur" ? "px" : "");
    parts.push(`${name}(${s[1]}${unit})`);
  }
  result.filter = parts.length ? parts.join(" ") : null;
  return result;
}

/** Convenience: the CSS filter for a tag value, or null (unknown/empty). */
export function mediaEffectToCssFilter(value: string | null | undefined): string | null {
  return parseMediaEffects(value).filter;
}
