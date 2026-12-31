// Planned monologues (Agentic Ink 1.8) — the PURE half of the monologue
// subsystem: the statement plan assembled from # mark: lines, the Delivery
// rubric the LLM follows, the interjection prompts, and the incremental
// numbered-list parser that lets statement 1 play while 2…N still decode.
// No Svelte, no bridge: everything here is unit-tested in isolation
// (monologuePlan.test.ts); player/monologue.ts wires it to the UI.

import { GOAL_EVAL_RULES } from "$lib/dialoguePrompt";
import {
  DEFAULT_MAX_STATEMENTS,
  MAX_STATEMENTS_CAP,
  type GapSpec,
  type ParsedMark,
} from "$lib/monologueTags";

// ── Plan ────────────────────────────────────────────────────────────────────

export interface PlanStatement {
  /** 0-based statement index. */
  index: number;
  /** Index into plan.marks, or -1 for a mark-less (legacy) monologue. */
  markIndex: number;
  /** True for the first statement of its mark (where a [hold:] applies). */
  firstOfMark: boolean;
  /** Authored text printed exactly (verbatim marks) — never generated. */
  verbatim?: string;
  /** Soft word target (mark override → # words: → undefined). */
  targetWords?: number;
  /** Delay BEFORE this statement plays once it is ready (hold or gap; 0 = tap / immediate). */
  preDelayMs: number;
  /** Set when the delay is a PRESET # gap: — drawn fresh from the player's
   *  range at each wait (preDelayMs is 0 then). A mark's [hold:] wins. */
  preDelayPreset?: string;
}

export interface MonologuePlan {
  statements: PlanStatement[];
  marks: ParsedMark[];
  /** Author-facing warnings (also surfaced by the linter statically). */
  warnings: string[];
  /** True when at least one statement auto-plays on a timer. */
  timed: boolean;
  /** The # gap: in ms (0 = none) — also the delay before the monologue ENDS after its last statement, unless it rode a `...` (then the end waits for a tap). */
  gapMs: number;
  /** A preset # gap: (e.g. "very_short") — gapMs is 0 and each wait draws from the player's range. */
  gapPreset?: string;
}

export interface BuildPlanInput {
  marks?: ParsedMark[];
  /** The authored # max_statements: (undefined = not authored). */
  maxStatements?: number;
  defaultWords?: number;
  gap?: GapSpec;
}

/**
 * Deterministically assign statements to marks.
 *   - a verbatim mark is exactly 1 statement
 *   - a `[statements: N]` pin is honored
 *   - with an explicit count, the remainder is spread evenly over the
 *     unpinned marks, extras going to EARLIER marks
 *   - without an explicit count, every unpinned mark gets 1
 *   - if pins + verbatims leave fewer than one statement per unpinned mark,
 *     every unpinned mark still gets 1 and a warning is recorded (the count
 *     grows past the authored number — the outline always plays in full)
 */
export function buildMonologuePlan(input: BuildPlanInput): MonologuePlan {
  const marks = input.marks ?? [];
  const warnings: string[] = [];
  const gapMs = input.gap?.seconds !== undefined ? Math.round(input.gap.seconds * 1000) : 0;
  const gapPreset = input.gap?.preset;

  let explicit = input.maxStatements;
  if (explicit !== undefined && explicit > MAX_STATEMENTS_CAP) {
    warnings.push(`max_statements ${explicit} exceeds the cap of ${MAX_STATEMENTS_CAP}; using ${MAX_STATEMENTS_CAP}`);
    explicit = MAX_STATEMENTS_CAP;
  }

  const statements: PlanStatement[] = [];
  const push = (markIndex: number, firstOfMark: boolean, mark?: ParsedMark) => {
    const index = statements.length;
    const hold = firstOfMark && mark?.hold !== undefined ? Math.round(mark.hold * 1000) : undefined;
    const usesGap = hold === undefined && index > 0;
    statements.push({
      index,
      markIndex,
      firstOfMark,
      verbatim: mark?.verbatim ? mark.text : undefined,
      targetWords: mark?.verbatim ? undefined : (mark?.words ?? input.defaultWords),
      preDelayMs: hold !== undefined ? hold : usesGap ? gapMs : 0,
      ...(usesGap && gapPreset ? { preDelayPreset: gapPreset } : {}),
    });
  };

  if (marks.length === 0) {
    const total = explicit ?? DEFAULT_MAX_STATEMENTS;
    for (let i = 0; i < total; i++) push(-1, i === 0);
  } else {
    // Fixed shares first.
    const share: number[] = marks.map((m) => (m.verbatim ? 1 : m.statements !== undefined ? Math.max(1, m.statements) : 0));
    const unpinned = marks.map((m, i) => (share[i] === 0 ? i : -1)).filter((i) => i >= 0);
    const fixed = share.reduce((a, b) => a + b, 0);

    if (explicit === undefined) {
      for (const i of unpinned) share[i] = 1;
    } else {
      const remainder = explicit - fixed;
      if (unpinned.length > 0 && remainder < unpinned.length) {
        warnings.push(
          `max_statements ${explicit} is too small for the outline (${fixed} pinned/verbatim + ${unpinned.length} other marks); every mark gets at least one statement`
        );
        for (const i of unpinned) share[i] = 1;
      } else if (unpinned.length > 0) {
        const base = Math.floor(remainder / unpinned.length);
        let extra = remainder % unpinned.length;
        for (const i of unpinned) {
          share[i] = base + (extra > 0 ? 1 : 0);
          if (extra > 0) extra--;
        }
      } else if (remainder > 0) {
        warnings.push(`max_statements ${explicit} is larger than the pinned outline (${fixed}); the extra ${remainder} statements are not generated`);
      } else if (remainder < 0) {
        warnings.push(`max_statements ${explicit} is smaller than the pinned outline (${fixed}); the outline wins`);
      }
    }

    marks.forEach((mark, mi) => {
      for (let s = 0; s < share[mi]; s++) push(mi, s === 0, mark);
    });

    if (statements.length > MAX_STATEMENTS_CAP) {
      warnings.push(`the outline needs ${statements.length} statements, above the cap of ${MAX_STATEMENTS_CAP}; the last marks are dropped`);
      statements.length = MAX_STATEMENTS_CAP;
    }
  }

  const timed = gapMs > 0 || gapPreset !== undefined || statements.some((s) => s.preDelayMs > 0);
  return { statements, marks, warnings, timed, gapMs, ...(gapPreset ? { gapPreset } : {}) };
}

// ── Prompt pieces ───────────────────────────────────────────────────────────

/** `1-3` / `7` range label for a contiguous run of statement indices (1-based). */
function rangeLabel(first: number, last: number): string {
  return first === last ? `${first}` : `${first}-${last}`;
}

/**
 * The Delivery rubric: one token per fact, one line per mark, legend once,
 * one worked example. Deliberately NOT prose — small models drift on
 * "about 10 words each" sprinkled through sentences; they hold a fixed
 * `📍range 🔤words: text` pattern much better.
 */
export function buildMonologueRubric(
  plan: MonologuePlan,
  opts: { pronouns?: string; hasBeat: boolean } = { hasBeat: true }
): string {
  const n = plan.statements.length;
  const anyWords = plan.statements.some((s) => s.targetWords !== undefined);
  const anyVerbatim = plan.statements.some((s) => s.verbatim !== undefined);

  const legend: string[] = [`🗣 MONOLOGUE · ${n} statement${n === 1 ? "" : "s"} · hit every 📍 in order`];
  if (anyWords) legend.push("🔤N = about N words");
  if (anyVerbatim) legend.push("💬 = say exactly this");
  if (opts.pronouns) legend.push(`pronouns=${opts.pronouns}`);

  const lines: string[] = [legend.join(" · ")];

  if (plan.marks.length === 0) {
    const words = plan.statements[0]?.targetWords;
    const target = opts.hasBeat ? "follow the 🎬 Scene Direction" : "speak in character";
    lines.push(`📍${rangeLabel(1, n)}${words ? ` 🔤${words}` : ""}: ${target}`);
  } else {
    // Group contiguous statements by mark.
    let i = 0;
    while (i < n) {
      const s = plan.statements[i];
      let j = i;
      while (j + 1 < n && plan.statements[j + 1].markIndex === s.markIndex) j++;
      const mark = plan.marks[s.markIndex];
      const range = rangeLabel(i + 1, j + 1);
      if (s.verbatim !== undefined) {
        lines.push(`📍${range} 💬 "${s.verbatim}"`);
      } else {
        lines.push(`📍${range}${s.targetWords ? ` 🔤${s.targetWords}` : ""}: ${mark.text}`);
      }
      i = j + 1;
    }
  }

  // The example's line is exactly its 🔤 count: small models copy the example's
  // length more than the number ("Shorter beats longer" + a 6-word sample had
  // every model landing at ~7 words whatever 🔤 said; measured 2026-11-03).
  lines.push(`e.g. 📍1 🔤10: Greet them coldly → 1. Evening. I honestly didn't think you'd ever come back here.`);
  lines.push(
    `"dialogue" = the ${n} statement${n === 1 ? "" : "s"} as a numbered list, one per line. ` +
      `Spoken words only — no stage directions, no labels. ` +
      `Each 📍 is a cue, not the line: say it in your own words, within ±3 words of its 🔤, never under half.`
  );
  // Without this line models read "spoken words only" as "plain text only"
  // and drop the delivery markup they use freely in conversation.
  lines.push(`Delivery markup works here exactly as in conversation: !!yell!!, ((whisper)), [[key name]].`);
  return lines.join("\n") + "\n\n";
}

/** Token budget from the plan's own targets: Σ(words×1.7 + 10), clamped. */
export function estimatePlanMaxTokens(plan: MonologuePlan): number {
  const sum = plan.statements.reduce((acc, s) => {
    if (s.verbatim !== undefined) return acc + Math.ceil(s.verbatim.split(/\s+/).length * 1.7) + 10;
    return acc + (s.targetWords ?? 25) * 1.7 + 10;
  }, 0);
  return Math.round(Math.min(1500, Math.max(120, sum)));
}

export interface AckPromptInput {
  standingDirection: string;
  beat: string;
  /** Statements already spoken (displayed). */
  said: string[];
  /** Marks still to come (text + verbatim flag), in order. */
  remaining: { text: string; verbatim: boolean }[];
  playerText: string;
  /** # on_interrupt: direction text, or undefined for the default. */
  direction?: string;
  jsonReminder: string;
}

export const DEFAULT_ACK_DIRECTION =
  "Acknowledge in 1–2 sentences, stay in character, make clear you will continue.";

/** The interjection acknowledgment — short, volatile, NOT run through the gradient. */
export function buildAckPrompt(input: AckPromptInput): string {
  const said = input.said.map((s, i) => `📍${i + 1} "${s}"`).join(" ");
  const remaining = input.remaining
    .map((m, i) => `📍${input.said.length + i + 1} ${m.verbatim ? `💬 "${m.text}"` : m.text}`)
    .join(" ");
  const parts: string[] = [];
  if (input.standingDirection) parts.push(input.standingDirection.trimEnd());
  if (input.beat) parts.push(`🎬 Scene Direction: ${input.beat}`);
  parts.push(
    `🎤 Mid-monologue. Said: ${said || "(nothing yet)"}` +
      (remaining ? `  · Still to say (do not contradict or pre-empt it): ${remaining}` : "")
  );
  parts.push(`🧑 Player interjected: "${input.playerText}"`);
  parts.push(`🗣 ${input.direction?.trim() || DEFAULT_ACK_DIRECTION}`);
  return parts.join("\n") + input.jsonReminder;
}

export const GOAL_JUDGE_SYSTEM_PROMPT =
  "You judge whether a player's line meets a scene goal. Answer with JSON only.";

/** The slot-1 goal judge for an interjection (same rubric as typed replies). */
export function buildGoalJudgePrompt(input: { goal: string; lastStatement: string; playerText: string }): string {
  return (
    `Scene goal: "${input.goal}"\n` +
    `Speaker's last statement: "${input.lastStatement}"\n` +
    `Player's line: "${input.playerText}"\n` +
    GOAL_EVAL_RULES +
    `\n\nRespond with JSON only: {"goal_achieved": true/false}`
  );
}

/** Parse the judge's reply; anything unparseable is `false` (never a guessed yes). */
export function parseGoalJudgeReply(raw: string): boolean {
  const content = raw.replace(/```(?:json)?/gi, "").trim();
  try {
    const parsed = JSON.parse(content);
    return parsed?.goal_achieved === true;
  } catch {
    const m = content.match(/"goal_achieved"\s*:\s*(true|false)/i);
    return m ? m[1].toLowerCase() === "true" : false;
  }
}

// ── Incremental numbered-list parser ────────────────────────────────────────

export interface NumberedListParser {
  /** Feed decoded dialogue text; returns the statements completed by this chunk. */
  feed(text: string): string[];
  /** Statement 1 as far as it has streamed (the textReveal.startLiveReveal contract). */
  getAccumulatedDialogue(): string;
  /** Finalize: returns ALL statements (completed + the reconciled tail). */
  end(opts?: { truncated?: boolean }): string[];
  completedCount(): number;
  getStatements(): string[];
  /** True once end() ran. */
  isEnded(): boolean;
}

export interface NumberedListParserOptions {
  /** Strip a leading `<speaker>:` label from each statement. */
  speakerName?: string;
  /** Per-statement word targets, used to re-chunk raw (unnumbered) output. */
  targetWords?: (number | undefined)[];
}

const MARKER_RE = /(?:^|\n)[ \t]*\d{1,2}[.)][ \t]+/g;
/** Chars of marker-less output after which statement 1 is treated as "everything so far". */
const RAW_MODE_AFTER = 80;
const SENTENCE_SPLIT_RE = /(?<=[.!?…]["”')\]]?)\s+/;

function wordCount(s: string): number {
  return s.trim() ? s.trim().split(/\s+/).length : 0;
}

export function createNumberedListParser(
  expected: number,
  opts: NumberedListParserOptions = {}
): NumberedListParser {
  let buffer = "";
  const completed: string[] = [];
  let consumedMarkers = 0;
  let ended = false;

  const speakerRe = opts.speakerName
    ? new RegExp(`^\\s*${opts.speakerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:\\s*`, "i")
    : null;

  function clean(s: string): string {
    let out = s.replace(/\s*\n\s*/g, " ").trim();
    if (speakerRe) out = out.replace(speakerRe, "");
    const quoted = out.match(/^["“](.*)["”]$/s);
    if (quoted) out = quoted[1].trim();
    return out;
  }

  function markers(): { start: number; textStart: number }[] {
    const found: { start: number; textStart: number }[] = [];
    MARKER_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MARKER_RE.exec(buffer))) {
      found.push({ start: m.index, textStart: m.index + m[0].length });
    }
    return found;
  }

  function splitToCount(text: string): string[] {
    const paragraphs = text
      .split(/\n\s*\n/)
      .map((p) => clean(p))
      .filter((p) => p.length > 0);
    if (paragraphs.length === expected) return paragraphs;

    const sentences = clean(text)
      .split(SENTENCE_SPLIT_RE)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (sentences.length <= expected) return sentences;

    // Greedy re-chunk by target-word proportions.
    const targets = Array.from({ length: expected }, (_, i) => opts.targetWords?.[i]);
    const known = targets.filter((t): t is number => typeof t === "number");
    const mean = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 1;
    const weights = targets.map((t) => t ?? mean);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const totalWords = sentences.reduce((a, s) => a + wordCount(s), 0);

    const chunks: string[] = [];
    let si = 0;
    for (let c = 0; c < expected; c++) {
      const budget = (weights[c] / totalWeight) * totalWords;
      const remainingChunks = expected - c - 1;
      const parts: string[] = [];
      let words = 0;
      while (si < sentences.length) {
        const sentencesLeft = sentences.length - si;
        if (parts.length > 0 && (words >= budget || sentencesLeft <= remainingChunks)) break;
        parts.push(sentences[si]);
        words += wordCount(sentences[si]);
        si++;
      }
      if (parts.length > 0) chunks.push(parts.join(" "));
    }
    while (si < sentences.length) {
      chunks[chunks.length - 1] += " " + sentences[si++];
    }
    return chunks;
  }

  return {
    feed(text) {
      if (ended || !text) return [];
      buffer += text;
      const ms = markers();
      const newly: string[] = [];
      while (consumedMarkers < ms.length - 1) {
        const k = consumedMarkers;
        const s = clean(buffer.slice(ms[k].textStart, ms[k + 1].start));
        consumedMarkers++;
        if (s.length > 0) {
          completed.push(s);
          newly.push(s);
        }
      }
      return newly;
    },

    getAccumulatedDialogue() {
      if (completed.length > 0) return completed[0];
      const ms = markers();
      if (ms.length > 0) return buffer.slice(ms[ms.length - 1].textStart).replace(/^\s+/, "");
      // No marker yet — a raw (unnumbered) answer shows as it streams once
      // it's clearly not going to start with "1.".
      return buffer.length > RAW_MODE_AFTER ? buffer.replace(/^\s+/, "") : "";
    },

    end(endOpts = {}) {
      if (ended) return [...completed];
      ended = true;
      const ms = markers();
      if (ms.length === 0) {
        const split = splitToCount(buffer);
        completed.push(...split);
      } else {
        const tail = clean(buffer.slice(ms[ms.length - 1].textStart));
        const drop = endOpts.truncated && wordCount(tail) < 3;
        if (tail.length > 0 && !drop) completed.push(tail);
      }
      if (completed.length > expected) {
        const extras = completed.splice(expected);
        completed[expected - 1] += " " + extras.join(" ");
      }
      return [...completed];
    },

    completedCount: () => completed.length,
    getStatements: () => [...completed],
    isEnded: () => ended,
  };
}
