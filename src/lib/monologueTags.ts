/**
 * Monologue outline tag grammar (Agentic Ink 1.8) — pure parsers shared by
 * the engine (parseDialogueSettings / parseDialogueBeat), the linter, and the
 * runtime plan builder. ZERO imports: this module ships inside the QuickJS
 * checker bundle, so it must stay dependency-free.
 *
 *   # mark: direction [words: N, statements: N, hold: N]
 *   # mark: "verbatim line" [hold: N]
 *   # gap: N | preset  (optionally followed by locked)
 *   # on_interrupt: decide | -> knot | "verbatim reply" | direction
 */

/** The override keys a trailing `[…]` on a # mark: may carry. */
export const MARK_OVERRIDE_KEYS = ["words", "statements", "hold"] as const;
export type MarkOverrideKey = (typeof MARK_OVERRIDE_KEYS)[number];

export interface ParsedMark {
  /** The direction text, or the verbatim line with its quotes stripped. */
  text: string;
  /** True when the value was wrapped in double quotes — printed exactly, one statement. */
  verbatim: boolean;
  /** Soft target words per statement for this mark (overrides # words:). */
  words?: number;
  /** Pin this mark's share of the statement count. */
  statements?: number;
  /** Seconds to hold before this mark's first statement (replaces the gap). */
  hold?: number;
  /**
   * Diagnostic for the linter: a trailing bracket that LOOKED like an
   * override block but did not parse (unknown key, non-number, empty). The
   * bracket text is kept in `text` in that case — nothing is silently dropped.
   */
  bracketError?: string;
}

const TRAILING_BRACKET_RE = /\s*\[([^\[\]]*)\]\s*$/;
const PAIR_RE = /^\s*([A-Za-z_]+)\s*:\s*(.+?)\s*$/;
const NUMBER_RE = /^\d+(?:\.\d+)?$/;
const INT_RE = /^\d+$/;
/** Straight or curly double quotes around the whole value. */
const QUOTED_RE = /^["“](.*)["”]$/s;

/**
 * Parse one # mark: value. Only a TRAILING `[key: value, …]` whose every key
 * is a known override is treated as overrides; any other bracket text (e.g.
 * `[[emphasis]]`, or a typo'd key) stays part of the mark — and sets
 * `bracketError` so the linter can warn.
 */
export function parseMarkTag(raw: string): ParsedMark {
  let text = raw.trim();
  const result: ParsedMark = { text, verbatim: false };

  const bracket = text.match(TRAILING_BRACKET_RE);
  if (bracket) {
    const inner = bracket[1].trim();
    // `[[term]]` emphasis ends with `]]`; the trailing regex would capture the
    // inner `]`-less run only when the whole tail is a single bracket — a
    // double bracket is never an override block.
    const looksLikeOverride = inner.length > 0 && /^[A-Za-z_]+\s*:/.test(inner) && !/\[/.test(inner);
    if (looksLikeOverride) {
      const overrides: Partial<Record<MarkOverrideKey, number>> = {};
      let error: string | null = null;
      for (const piece of inner.split(",")) {
        const pair = piece.match(PAIR_RE);
        if (!pair) {
          error = `"${piece.trim()}" is not key: value`;
          break;
        }
        const key = pair[1].toLowerCase();
        const value = pair[2];
        if (!(MARK_OVERRIDE_KEYS as readonly string[]).includes(key)) {
          error = `unknown key "${pair[1]}" (allowed: ${MARK_OVERRIDE_KEYS.join(", ")})`;
          break;
        }
        if (key === "hold") {
          if (!NUMBER_RE.test(value)) {
            error = `hold: ${value} — expected seconds as a plain number`;
            break;
          }
          overrides.hold = parseFloat(value);
        } else {
          if (!INT_RE.test(value) || parseInt(value, 10) < 1) {
            error = `${key}: ${value} — expected a whole number ≥ 1`;
            break;
          }
          overrides[key as "words" | "statements"] = parseInt(value, 10);
        }
      }
      if (error) {
        result.bracketError = error;
      } else {
        text = text.slice(0, bracket.index).trim();
        Object.assign(result, overrides);
      }
    }
  }

  const quoted = text.match(QUOTED_RE);
  if (quoted) {
    result.verbatim = true;
    text = quoted[1].trim();
  }
  result.text = text;
  return result;
}

/** A parsed # gap:. Exactly one of `seconds` / `preset` is set. */
export interface GapSpec {
  /** Fixed seconds (plain number). */
  seconds?: number;
  /** A duration preset name (lowercased) — the player's range; a fresh draw per wait. */
  preset?: string;
  /** `locked` — accepted, no extra effect (a timed gap is never tap-hurried). */
  locked: boolean;
}

/** Duration presets a # gap: may name (mirror of TIMER_DURATION_PRESETS in
 *  inkTagRegistry — kept local because this module must stay import-free). */
export const GAP_PRESETS: readonly string[] = ["very_short", "short", "medium", "long", "very_long", "marathon"];

/**
 * Parse a # gap: value: `N`, `<preset>`, optionally followed by `locked`.
 * Seconds are a plain number; a preset is resolved per wait against the
 * player's Settings → You → Timers range. (No gap at all = tap to continue.)
 */
export function parseGapTag(raw: string): GapSpec | null {
  const m = raw.trim().match(/^(\S+)(?:\s+(locked))?$/i);
  if (!m) return null;
  const locked = Boolean(m[2]);
  if (/^\d+(?:\.\d+)?$/.test(m[1])) return { seconds: parseFloat(m[1]), locked };
  const preset = m[1].toLowerCase();
  if (!GAP_PRESETS.includes(preset)) return null;
  return { preset, locked };
}

export type OnInterruptSpec =
  | { kind: "decide" }
  | { kind: "divert"; knot: string }
  | { kind: "quote"; text: string }
  | { kind: "direction"; text: string };

/** Classify a # on_interrupt: value. Empty → null (treated as absent). */
export function classifyOnInterrupt(raw: string): OnInterruptSpec | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^decide$/i.test(value)) return { kind: "decide" };
  const divert = value.match(/^->\s*([A-Za-z_][\w.]*)\s*$/);
  if (divert) return { kind: "divert", knot: divert[1] };
  const quoted = value.match(QUOTED_RE);
  if (quoted) return { kind: "quote", text: quoted[1].trim() };
  return { kind: "direction", text: value };
}

/** Hard cap on # max_statements: (keeps prompts and playout bounded). */
export const MAX_STATEMENTS_CAP = 30;
/** Default statement count for a monologue without # mark: lines. */
export const DEFAULT_MAX_STATEMENTS = 5;
