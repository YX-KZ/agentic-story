/**
 * Declared text styles — tokenizer & constants.
 *
 * Authors declare custom styles in a `/* STYLES: *\/` block (parsed by
 * inkPreprocessor) and apply them by name with `@name@…@@`. Three built-in
 * "voices" have dedicated symbols and need no declaration:
 *
 *   yell      !!…!!    (size lg, bold)
 *   whisper   ((…))    (size sm, italic, floating letters)
 *   key       [[…]]    (theme highlight color + bold — proper nouns / key terms)
 *
 * Voices are appearance-only — reveal speed is the author's domain (pacing_speed).
 *
 * This module is PURE (no DOM, no Svelte) so it is unit-testable in isolation
 * (see textMarkup.test.ts). Rendering lives in components/StyledText.svelte.
 *
 * Why a display-layer parser (not Ink): Ink has no rich-text markup. All four
 * delimiters use only Ink-neutral characters and survive compilation; the
 * STYLES block is stripped by the preprocessor.
 */

export type SizeKeyword = "sm" | "lg" | "xl";
export type SpeedKeyword = "slow" | "normal" | "fast";
export type FontKeyword = "serif" | "sans" | "mono" | "display" | "handwriting";

export interface TextStyle {
  /** Normalized 6-digit hex, NO leading '#'. */
  color?: string;
  size?: SizeKeyword;
  bold?: boolean;
  italic?: boolean;
  strikethrough?: boolean;
  font?: FontKeyword;
  /** Author-declared per-span reveal rate. Deferred — parsed/validated but not
   *  yet applied; built-in voices never set this (speed is author-only). */
  speed?: SpeedKeyword;
  /** Per-letter floating motion (each letter on its own randomized sine). */
  float?: boolean;
}

export type StyleMap = Record<string, TextStyle>;

/** A run of text plus the stack of styles covering it (outer → inner). */
export interface Span {
  text: string;
  styles: TextStyle[];
}

/** Relative size keywords → `em` multipliers on the resolved base font size. */
export const SIZE_EM: Record<SizeKeyword, number> = {
  sm: 0.85,
  lg: 1.3,
  xl: 1.6,
};

/**
 * Web-safe font stacks. Keyword → cross-platform CSS stack. NO external font
 * loading — every face here ships on mainstream OSes (with a generic fallback).
 * Shared source of truth for per-style `font` and the (future) scene-level
 * `# theme_font_family:` tag.
 */
export const FONT_STACKS: Record<FontKeyword, string> = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", Times, serif',
  mono: 'ui-monospace, "Courier New", monospace',
  display: '"Trebuchet MS", "Gill Sans", Verdana, sans-serif',
  handwriting: '"Comic Sans MS", "Segoe Print", cursive',
};

/**
 * Built-in styles, always available. A `/* STYLES: *\/` declaration of a
 * reserved name (yell/whisper/key) re-skins these via resolveStyleMap.
 *
 * Appearance ONLY — built-in voices deliberately carry no `speed`. The LLM emits
 * yell/whisper per character, so letting them drive reveal speed would make
 * pacing jump around uncontrollably. Reveal speed is the author's domain
 * (`pacing_speed()`); the `speed` property stays for author-declared custom
 * styles and is applied if/when per-span reveal lands (deferred).
 */
export const BUILTIN_STYLES: StyleMap = {
  normal: {},
  yell: { size: "lg", bold: true },
  whisper: { size: "sm", italic: true, float: true },
  key: { color: "ffd700", bold: true },
};

/** Built-in symbol delimiters → style name. */
const BUILTIN_DELIMITERS: ReadonlyArray<{ open: string; close: string; style: string }> = [
  { open: "!!", close: "!!", style: "yell" },
  { open: "((", close: "))", style: "whisper" },
  { open: "[[", close: "]]", style: "key" },
];

const VALID_SIZES = new Set<string>(["sm", "lg", "xl"]);
const VALID_SPEEDS = new Set<string>(["slow", "normal", "fast"]);
const VALID_FONTS = new Set<string>(Object.keys(FONT_STACKS));

/** Accepts 3- or 6-digit hex, with or without a leading '#'. */
export function isValidHex(s: string): boolean {
  return /^#?[0-9a-fA-F]{3}$/.test(s) || /^#?[0-9a-fA-F]{6}$/.test(s);
}

/** Normalize to lowercase 6-digit hex without '#', or null if invalid. */
export function normalizeHex(s: string): string | null {
  if (!isValidHex(s)) return null;
  let h = s.replace(/^#/, "").toLowerCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return h;
}

/** Drop any property that fails validation; coerce booleans. */
function sanitizeStyle(s: TextStyle): TextStyle {
  const out: TextStyle = {};
  if (s.color != null) {
    const h = normalizeHex(String(s.color));
    if (h) out.color = h;
  }
  if (s.size && VALID_SIZES.has(s.size)) out.size = s.size;
  if (s.speed && VALID_SPEEDS.has(s.speed)) out.speed = s.speed;
  if (s.font && VALID_FONTS.has(s.font)) out.font = s.font;
  if (s.bold) out.bold = true;
  if (s.italic) out.italic = true;
  if (s.strikethrough) out.strikethrough = true;
  if (s.float) out.float = true;
  return out;
}

/**
 * Merge built-ins with declared customs. Declared properties override the
 * built-in defaults for reserved names (re-skin); custom names are added.
 * Every property is validated; invalid ones are dropped silently.
 */
export function resolveStyleMap(declared: StyleMap | null | undefined): StyleMap {
  const out: StyleMap = {};
  for (const [name, style] of Object.entries(BUILTIN_STYLES)) {
    out[name] = { ...style };
  }
  if (declared) {
    for (const [name, style] of Object.entries(declared)) {
      out[name] = { ...(out[name] ?? {}), ...sanitizeStyle(style) };
    }
  }
  return out;
}

/** Collapse a style stack into one effective style (inner overrides outer). */
export function foldStyles(stack: TextStyle[]): TextStyle {
  const e: TextStyle = {};
  for (const s of stack) {
    if (s.color) e.color = s.color;
    if (s.size) e.size = s.size;
    if (s.font) e.font = s.font;
    if (s.speed) e.speed = s.speed;
    if (s.bold) e.bold = true;
    if (s.italic) e.italic = true;
    if (s.strikethrough) e.strikethrough = true;
    if (s.float) e.float = true;
  }
  return e;
}

const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c);

/** Match a custom opener `@name@` at position i (name must be in styleMap). */
function matchCustomOpener(
  text: string,
  i: number,
  styleMap: StyleMap
): { style: TextStyle; close: string; consumed: number } | null {
  if (text[i] !== "@") return null; // fast path — parse/scan call this at every position
  const m = /^@([A-Za-z0-9_]+)@/.exec(text.slice(i));
  if (!m) return null;
  const name = m[1];
  if (!(name in styleMap)) return null;
  return { style: styleMap[name], close: "@@", consumed: m[0].length };
}

/** Detect a style opener at position i, honoring the flanking rule. */
function tryOpen(
  text: string,
  i: number,
  styleMap: StyleMap
): { style: TextStyle; close: string; consumed: number } | null {
  for (const d of BUILTIN_DELIMITERS) {
    if (text.startsWith(d.open, i)) {
      // Opener must hug its text: the char right after the delimiter is non-space.
      if (!isSpace(text[i + d.open.length])) {
        return { style: styleMap[d.style] ?? {}, close: d.close, consumed: d.open.length };
      }
    }
  }
  return matchCustomOpener(text, i, styleMap);
}

/**
 * Find the first valid closer for `closeTok` at/after `start`. A closer must
 * hug its text on the left (the char before it is non-space). Returns the index
 * of the closer, or -1 if none (→ the opener is rendered literally).
 */
function findCloser(text: string, start: number, closeTok: string): number {
  for (let j = start; j + closeTok.length <= text.length; j++) {
    if (text.startsWith(closeTok, j) && j > start && !isSpace(text[j - 1])) {
      return j;
    }
  }
  return -1;
}

/**
 * Parse styled text into spans. Unknown `@name@`, unmatched openers (e.g. a
 * mid-stream `!!GET ON` with no close yet), and ordinary punctuation that fails
 * the flanking rule all render literally. Different-delimiter spans nest;
 * same-delimiter nesting is not supported (first valid closer wins).
 */
export function tokenize(text: string, styleMap: StyleMap): Span[] {
  return parse(text, styleMap, []);
}

function parse(text: string, styleMap: StyleMap, parentStyles: TextStyle[]): Span[] {
  const spans: Span[] = [];
  let buf = "";
  const flush = () => {
    if (buf) {
      spans.push({ text: buf, styles: parentStyles });
      buf = "";
    }
  };

  let i = 0;
  while (i < text.length) {
    const open = tryOpen(text, i, styleMap);
    if (open) {
      const innerStart = i + open.consumed;
      const closeIdx = findCloser(text, innerStart, open.close);
      if (closeIdx !== -1) {
        flush();
        const inner = text.slice(innerStart, closeIdx);
        if (inner) {
          spans.push(...parse(inner, styleMap, [...parentStyles, open.style]));
        }
        i = closeIdx + open.close.length;
        continue;
      }
      // No closer (yet) → treat the opener as literal text.
    }
    buf += text[i];
    i++;
  }
  flush();
  return spans;
}

// ── Page-seam balancing ──────────────────────────────────────────────────────
//
// The text box shows long content one PAGE at a time (StoryPlayer's paginateText
// / paged live typewriter). Pages tokenize independently, so a span whose
// delimiters land on different pages would render its raw `!!` / `((` marks.
// These helpers scan the FULL text once (lookahead) and re-inject the cut-off
// delimiters at every seam — the earlier page gets the span's closer appended,
// the later page gets its opener prepended — so each page tokenizes to exactly
// the styles the unsplit text would have.

/** One resolved span occurrence: delimiter tokens + inner-text extent. */
interface SpanExtent {
  openTok: string;
  closeTok: string;
  /** Inner-text bounds (opener excluded / closer excluded) in the scanned string. */
  start: number;
  end: number;
}

/** Collect every resolved span, DFS pre-order (outer before inner) — the exact
 *  spans `parse` would style, so balancing agrees with rendering. */
function collectSpanExtents(
  text: string,
  styleMap: StyleMap,
  base: number,
  out: SpanExtent[]
): void {
  let i = 0;
  while (i < text.length) {
    const open = tryOpen(text, i, styleMap);
    if (open) {
      const innerStart = i + open.consumed;
      const closeIdx = findCloser(text, innerStart, open.close);
      if (closeIdx !== -1) {
        out.push({
          openTok: text.slice(i, innerStart),
          closeTok: open.close,
          start: base + innerStart,
          end: base + closeIdx,
        });
        collectSpanExtents(text.slice(innerStart, closeIdx), styleMap, base + innerStart, out);
        i = closeIdx + open.close.length;
        continue;
      }
    }
    i++;
  }
}

/**
 * Style-balance the window `[start, end)` of `full` for standalone rendering:
 * spans of the FULL text that straddle a window edge get their missing
 * delimiter re-injected (openers of spans entered before `start` prepended,
 * closers of spans still open at `end` appended), so `tokenize` on the result
 * styles the window exactly as the unsplit text would.
 *
 * Injected delimiters honor the flanking rules: they're placed inside any
 * whitespace at the window's edges. Spans whose closer isn't in `full` (e.g. a
 * still-streaming reply) aren't spans at all and stay literal — self-correcting
 * on the next call once the closer arrives.
 */
export function balanceStyledSlice(
  full: string,
  start: number,
  end: number,
  styleMap: StyleMap
): string {
  const slice = full.slice(start, end);
  if (!slice || (start <= 0 && end >= full.length)) return slice;
  const extents: SpanExtent[] = [];
  collectSpanExtents(full, styleMap, 0, extents);
  if (extents.length === 0) return slice;
  // Delimiters must hug text (flanking rules) — inject inside the edge whitespace.
  const leadWs = /^\s*/.exec(slice)![0].length;
  const trailWs = /\s*$/.exec(slice)![0].length;
  const startT = start + leadWs;
  const endT = Math.max(startT, end - trailWs);
  // Straddling spans are strictly nested, and pre-order lists them outer→inner:
  // openers re-open outermost first; closers close innermost first (reverse).
  const prefix = extents
    .filter((e) => e.start < startT && e.end > startT)
    .map((e) => e.openTok)
    .join("");
  const suffix = extents
    .filter((e) => e.start < endT && e.end > endT)
    .map((e) => e.closeTok)
    .reverse()
    .join("");
  if (!prefix && !suffix) return slice;
  return (
    slice.slice(0, leadWs) +
    prefix +
    slice.slice(leadWs, slice.length - trailWs) +
    suffix +
    slice.slice(slice.length - trailWs)
  );
}

/**
 * Style-balance a `paginateText` page list against the original `text`. Pages
 * are contiguous slices of `text` with the whitespace run at each seam dropped;
 * each is re-anchored and balanced via balanceStyledSlice. Rendered width is
 * unaffected for measurement purposes: the injected delimiters are stripped by
 * tokenize, so a balanced page renders no taller than its measured raw page.
 */
export function balanceStyledPages(text: string, pages: string[], styleMap: StyleMap): string[] {
  if (pages.length < 2) return pages;
  const out: string[] = [];
  let off = 0;
  for (const page of pages) {
    const at = indexOfPage(text, page, off);
    if (at === -1) {
      out.push(page); // can't re-anchor (shouldn't happen) — leave the page as-is
      continue;
    }
    out.push(balanceStyledSlice(text, at, at + page.length, styleMap));
    off = at + page.length;
  }
  return out;
}

/** indexOf guarded against the empty-page degenerate case. */
function indexOfPage(text: string, page: string, from: number): number {
  if (page.length === 0) return from <= text.length ? from : -1;
  return text.indexOf(page, from);
}

/**
 * Delimiters whose half-formed trailing form is held back during streaming, so a
 * span never flashes its raw brackets before it resolves (e.g. `take the [[Sunb`
 * shows "take the " until `]]` arrives, then the whole word appears styled).
 *
 * `!!` is intentionally excluded: it's common literal punctuation, and holding a
 * dangling `!!` would stall streaming on every exclamation. (A yelled span may
 * flash briefly mid-stream; acceptable.)
 */
const HOLDABLE: ReadonlyArray<{ open: string; close: string }> = [
  { open: "((", close: "))" },
  { open: "[[", close: "]]" },
];

/** A holdable opener (built-in bracket pair or a declared custom `@name@`). */
function matchHoldableOpener(
  text: string,
  i: number,
  styleMap: StyleMap
): { close: string; consumed: number } | null {
  for (const d of HOLDABLE) {
    if (text.startsWith(d.open, i) && !isSpace(text[i + d.open.length])) {
      return { close: d.close, consumed: d.open.length };
    }
  }
  const c = matchCustomOpener(text, i, styleMap);
  return c ? { close: c.close, consumed: c.consumed } : null;
}

/** Length of a trailing partial delimiter being typed (`[`, `[[`, `(`, `((`, `@`, `@name`). */
function trailingPartialLen(text: string): number {
  const custom = /@[A-Za-z0-9_]*$/.exec(text); // `@` or `@name` with no closing `@` yet
  if (custom) return custom[0].length;
  const bracket = /(\[\[?|\(\(?)$/.exec(text); // `[`, `[[`, `(`, or `((`
  return bracket ? bracket[0].length : 0;
}

/**
 * While `text` is still streaming in, the raw length that is SAFE to render now:
 * it excludes a trailing not-yet-closed holdable opener (or a partial delimiter
 * being typed). Fully-closed spans earlier in the text are skipped, so only a
 * dangling tail is held. Self-correcting — callers render the FULL text once
 * streaming ends, so genuine literals (`Wow!!`, a real `[x]`) still show.
 */
export function resolvedRawLength(text: string, styleMap: StyleMap): number {
  let i = 0;
  while (i < text.length) {
    const open = matchHoldableOpener(text, i, styleMap);
    if (open) {
      const closeIdx = findCloser(text, i + open.consumed, open.close);
      if (closeIdx === -1) return i; // dangling holdable opener → hold from here
      i = closeIdx + open.close.length; // skip the resolved span
      continue;
    }
    i++;
  }
  return text.length - trailingPartialLen(text);
}
