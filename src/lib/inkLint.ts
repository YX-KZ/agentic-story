/**
 * Load-time Ink tag lint — the authoring safety net for the frozen 1.0 API.
 *
 * Policy: unknown or misused
 * tags WARN LOUDLY but the story still plays. The runtime never blocks on a
 * lint finding — only a newer `_agentic_ink_schema` than the engine supports
 * blocks a story. The authoring gate (`pnpm test:stories` via
 * storyLint.test.ts) treats every finding as an error for this repo's own
 * stories.
 *
 * Runs on the RAW story source (before preprocessing) so line numbers match
 * the author's file, not the injected one.
 *
 * Severity is advisory grading, not behavior: 'error' marks grammar that is
 * frozen-illegal (duration suffixes, unparseable durations — the `10s`→10ms
 * class of authoring bugs), 'warning' marks everything else. Both play.
 */

import {
  TAG_REGISTRY,
  getTagEntry,
  isKnownTag,
  type KnownTagKey,
  type TagEntry,
  RESERVED_IDENTIFIERS,
  RESERVED_EXTERNAL_PREFIXES,
  RESERVED_EXTERNAL_FAMILY_PREFIXES,
  RESERVED_TAG_PREFIXES,
  RESERVED_TAG_NAMES,
  BLOCK_NAMES,
  AUTHOR_BLOCK_NAMES,
  RESERVED_FUTURE_EXTERNALS,
  AUTHOR_TAG_PREFIX,
  TIMER_DURATION_PRESETS,
  FRAMEWORK_EXTERNALS,
  FRAMEWORK_RESULT_VARS,
  reservedVarPrefixFor,
} from "./inkTagRegistry";
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, unsupportedMediaExtension } from "./mediaFormats";
import { MEDIA_EFFECT_NAMES, parseMediaEffects } from "./mediaEffects";
import { classifyOnInterrupt, parseGapTag, parseMarkTag } from "./monologueTags";
import {
  SLOT_EXTERNALS,
  STORY_STAT_EXTERNALS,
  CHARACTER_SLOT_KEYS,
  SLOT_REQUIREMENT_LEVELS,
  characterSlotIssues,
  parseCharacterSlots,
  parseThemes,
  parseWheels,
} from "./inkPreprocessor";
import { validateThemeProperty } from "./theme";
import { PLAYER_OWNER, parseSlotWordKey } from "./pronounForms";
import {
  WHEEL_POSITION_KEYS,
  parseWheelPositionValue,
  validateWheelProperty,
} from "./wheel";

/**
 * Every lint rule code, as a runtime list so the documentation catalog can
 * derive one diagnostics page per rule (helpId targets for the checker CLI).
 * The `LintRule` type is derived from this array — adding a rule here is the
 * only step; the docs coverage gate then requires an explanation for it.
 */
export const LINT_RULES = [
  "unknown-tag",
  "reserved-tag",
  "reserved-block-name",
  "reserved-enum-value",
  "bad-enum-value",
  "duration-suffix",
  "bad-number",
  "bad-boolean",
  "bad-divert",
  "delta-expr-reserved",
  "reserved-var-prefix",
  "reserved-identifier",
  "reserved-external",
  "reserved-function-prefix",
  "bad-path",
  "unsupported-media-format",
  "bad-media-effect",
  "media-video-not-video",
  "pause-looks-like-ms",
  "once-only-choice-loop",
  "transition-knot-exit",
  "transition-knot-logic",
  "transition-knot-empty",
  "undeclared-theme",
  "bad-theme-value",
  "undeclared-wheel",
  "bad-wheel-value",
  "wheel-slot-misplaced",
  "timer-settings-without-timer",
  "bad-timer-idle-value",
  "bad-knot-name",
  "decide-without-options",
  "decide-var-same-knot",
  "mark-without-monologue",
  "mark-bracket-syntax",
  "monologue-plan-overflow",
  "bad-gap-value",
  "on-goal-without-goal",
  "monologue-divert-unknown-knot",
  "interrupt-handler-without-budget",
  "interrupt-decide-without-options",
  "outfit-request-without-unresolved",
  "outfit-menu-var-same-knot",
  "story-stat-bad-default",
  "story-stat-text-arith",
  "story-stat-hardcoded-text",
  "checkpoint-empty-label",
  "checkpoint-duplicate-label",
  "checkpoint-in-death-knot",
  "death-missing-end",
  "death-hint-orphan",
  "bad-character-slot",
  "slot-requirement-undeclared",
  "outfit-hardcoded",
  // 1.14: {guard.she} names a slot the story never declared.
  "slot-word-unknown-owner",
  // 1.14: {vendor.She} raises → "They raises" for a they/them cast.
  "slot-word-verb-after-pronoun",
  // 1.13: a `...` after a conversation beat runs the conversation first.
  "conversation-pause-before-choices",
  "pause-beat-default-exchanges",
  "infinite-conversation-no-exit",
  // 1.15: conversation goals (# on_reply: decide).
  "reply-decide-without-options",
  "reply-goal-unknown-target",
  "reply-decide-without-conversation",
  // 1.16: # media_count: is a search option — without a search it does nothing.
  "media-count-orphan",
  // 1.17: HUD cooldowns + multi-id enable/disable.
  "hud-cooldown-bad-value",
  "hud-unknown-id",
  // Multi-file stories (INCLUDE). Reported by the loader (inkInclude.ts), not
  // by lintInkSource: they need the files, and all but the last stop the load.
  "include-path",
  "include-placement",
  "include-not-found",
  "include-outside-story",
  "include-limits",
  "include-file-content",
  "include-not-loaded",
  "ink-file-not-included",
] as const;

export type LintRule = (typeof LINT_RULES)[number];

export interface LintFinding {
  /** 1-based line number in the author's original source. */
  line: number;
  /**
   * The included file the line is in, relative to the story folder. Absent
   * for the main file (every finding of a single-file story).
   */
  file?: string;
  severity: "warning" | "error";
  rule: LintRule;
  /** The tag key involved, when the finding is about a tag. */
  tag?: string;
  message: string;
}

const DURATION_SUFFIX_RE = /^\d+(?:\.\d+)?\s*(ms|s|m|sec|secs|min|mins)$/i;
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const DIVERT_RE = /^->\s*[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
/**
 * Dice (NdM) / ran(a,b) delta forms. Fully implemented for # stat: (see
 * parseDelta in StoryPlayer); NOT supported by # outfit_series:, which takes
 * only +N / -N / absolute N.
 */
const DICE_RAN_DELTA_RE = /(\d+\s*d\s*\d+|\bran\s*\()/i;

/** Small edit distance for "did you mean" hints on unknown tags. */
function editDistance(a: string, b: string): number {
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = dp[j];
      dp[j] = Math.min(
        dp[j] + 1,
        dp[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      prev = cur;
    }
  }
  return dp[b.length];
}

function nearestKnownTag(key: string): string | null {
  let best: string | null = null;
  let bestDist = Infinity;
  for (const known of Object.keys(TAG_REGISTRY)) {
    if ((TAG_REGISTRY[known as KnownTagKey] as TagEntry).internal) continue;
    const dist = editDistance(key, known);
    if (dist < bestDist) {
      bestDist = dist;
      best = known;
    }
  }
  // Only suggest close matches; a distance beyond 1/3 of the key reads as noise.
  return best !== null && bestDist <= Math.max(2, Math.floor(key.length / 3)) ? best : null;
}

/**
 * Strip block comments while preserving line structure (so line numbers hold),
 * and strip `//` line comments. CHARACTERS:/STYLES: blocks live inside block
 * comments, so this also keeps their contents (hex colors etc.) out of the
 * tag scan.
 */
function stripComments(source: string): string[] {
  const lines = source.split("\n");
  const out: string[] = [];
  let inBlock = false;
  for (const raw of lines) {
    let line = "";
    let i = 0;
    while (i < raw.length) {
      if (inBlock) {
        const end = raw.indexOf("*/", i);
        if (end === -1) {
          i = raw.length;
        } else {
          inBlock = false;
          i = end + 2;
        }
      } else {
        const block = raw.indexOf("/*", i);
        const lineComment = raw.indexOf("//", i);
        if (lineComment !== -1 && (block === -1 || lineComment < block)) {
          line += raw.slice(i, lineComment);
          i = raw.length;
        } else if (block !== -1) {
          line += raw.slice(i, block);
          inBlock = true;
          i = block + 2;
        } else {
          line += raw.slice(i);
          i = raw.length;
        }
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * Extract tag segments from a content line: everything after each unescaped
 * `#`, split on subsequent unescaped `#`s — mirroring how inkjs separates
 * multiple tags on one line (`text # a: 1 # b: 2`). `\#` is a literal.
 */
function extractTagSegments(line: string): string[] {
  const segments: string[] = [];
  let current: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && line[i + 1] === "#") {
      if (current !== null) current += "#";
      i++;
      continue;
    }
    if (ch === "#") {
      if (current !== null) segments.push(current);
      current = "";
      continue;
    }
    if (current !== null) current += ch;
  }
  if (current !== null) segments.push(current);
  return segments;
}

/** True when a value contains a $var$ pattern — expanded at runtime, so its grammar can't be checked statically. */
function hasVarExpansion(value: string): boolean {
  return /\$[A-Za-z_]\w*\$/.test(value);
}

function checkTagValue(
  key: string,
  value: string,
  entry: TagEntry,
  line: number,
  findings: LintFinding[]
): void {
  const grammar = entry.value;
  // A valueless tag parses as "true" (flag semantics) — nothing to check.
  if (value === "") return;
  if (hasVarExpansion(value)) return;

  // # media_from: accepts `story`, a story-relative subfolder, or a slot name.
  // A leading "/" is in-grammar (story-relative: "/forest" ≡ "forest/"); only
  // Windows drive-letter paths are flagged — they can never match the search
  // library (story + loaded character folders only).
  if (key === "media_from" && /^[A-Za-z]:[\\/]/.test(value)) {
    findings.push({
      line,
      severity: "warning",
      rule: "bad-path",
      tag: key,
      message: `# ${key}: ${value} — drive-letter paths are not supported. Use "story", a story-relative subfolder (leading "/" is story-relative), or a character slot name.`,
    });
    return;
  }

  // # media: with a known-unsupported file (svg, tiff, heic, mkv, …) never
  // shows — those aren't in the media pipeline (walker/indexer skip them), and
  // the player draws a "Can't decode" notice in place of the media.
  const unsupportedExt = key === "media" ? unsupportedMediaExtension(value) : null;
  if (unsupportedExt) {
    findings.push({
      line,
      severity: "warning",
      rule: "unsupported-media-format",
      tag: key,
      message: `# ${key}: ${value} — .${unsupportedExt} is not a supported media format (images: ${IMAGE_EXTENSIONS.join(", ")}; video: ${VIDEO_EXTENSIONS.join(", ")}). The player shows a "Can't decode" notice instead of the file.`,
    });
    return;
  }

  // # media_effect: is a list of presets, each with an optional strength —
  // `grayscale blur(1px)`. The player drops what it can't parse (and says so
  // in the Transparency Pane); warn here so the author sees it at check time.
  if (key === "media_effect") {
    const parsed = parseMediaEffects(value);
    const dropped = [...parsed.unknown, ...parsed.badStrength, ...parsed.malformed];
    if (dropped.length) {
      findings.push({
        line,
        severity: "warning",
        rule: "bad-media-effect",
        tag: key,
        message: `# ${key}: ${value} — ${dropped.map((d) => `"${d}"`).join(", ")} ignored. Known effects: ${MEDIA_EFFECT_NAMES.join(", ")}; optional strength in parentheses — blur(1px), sepia(0.5), contrast(120%).`,
      });
    }
    return;
  }

  switch (grammar.kind) {
    case "enum": {
      const v = value.toLowerCase();
      if (grammar.reservedValues?.includes(v)) {
        findings.push({
          line,
          severity: "warning",
          rule: "reserved-enum-value",
          tag: key,
          message: `# ${key}: ${value} — "${value}" is a reserved value: the name is frozen but the behavior is not built in this version. Allowed today: ${grammar.values.join(", ")}.`,
        });
      } else if (!grammar.values.includes(v)) {
        findings.push({
          line,
          severity: "warning",
          rule: "bad-enum-value",
          tag: key,
          message: `# ${key}: ${value} — not a recognized value. Allowed: ${grammar.values.join(", ")}.`,
        });
      }
      break;
    }
    case "boolean": {
      const v = value.toLowerCase();
      if (v !== "true" && v !== "false") {
        findings.push({
          line,
          severity: "warning",
          rule: "bad-boolean",
          tag: key,
          message: `# ${key}: ${value} — expected true or false (or the bare tag, which means true).`,
        });
      }
      break;
    }
    case "flag": {
      const v = value.toLowerCase();
      if (v !== "true" && v !== "false") {
        findings.push({
          line,
          severity: "warning",
          rule: "bad-boolean",
          tag: key,
          message: `# ${key}: ${value} — this tag takes no value (bare tag, or true/false).`,
        });
      }
      break;
    }
    case "number": {
      if (DURATION_SUFFIX_RE.test(value)) {
        findings.push({
          line,
          severity: "error",
          rule: "duration-suffix",
          tag: key,
          message: `# ${key}: ${value} — unit suffixes are not allowed; tag values are plain numbers.`,
        });
      } else if (!NUMBER_RE.test(value)) {
        findings.push({
          line,
          severity: "error",
          rule: "bad-number",
          tag: key,
          message: `# ${key}: ${value} — expected a number.`,
        });
      } else {
        const num = parseFloat(value);
        if (
          (grammar.min !== undefined && num < grammar.min) ||
          (grammar.max !== undefined && num > grammar.max)
        ) {
          findings.push({
            line,
            severity: "warning",
            rule: "bad-number",
            tag: key,
            message: `# ${key}: ${value} — out of range (${grammar.min ?? "-∞"}–${grammar.max ?? "∞"}).`,
          });
        }
      }
      break;
    }
    case "seconds": {
      if (DURATION_SUFFIX_RE.test(value)) {
        findings.push({
          line,
          severity: "error",
          rule: "duration-suffix",
          tag: key,
          message: `# ${key}: ${value} — unit suffixes are not allowed. Tag durations are SECONDS (plain number) or a preset: ${TIMER_DURATION_PRESETS.join(", ")}.`,
        });
      } else if (!NUMBER_RE.test(value) && !TIMER_DURATION_PRESETS.includes(value.toLowerCase())) {
        findings.push({
          line,
          severity: "error",
          rule: "bad-number",
          tag: key,
          message: `# ${key}: ${value} — expected seconds (plain number) or a preset (${TIMER_DURATION_PRESETS.join(", ")}).`,
        });
      }
      break;
    }
    case "divert": {
      if (!DIVERT_RE.test(value)) {
        findings.push({
          line,
          severity: "warning",
          rule: "bad-divert",
          tag: key,
          message: `# ${key}: ${value} — expected a divert like "-> knot_name".`,
        });
      }
      break;
    }
    case "delta-expr": {
      // Only # outfit_series: uses this grammar kind, and it supports plain
      // forms only (# stat: deltas are 'compound' and take the full grammar).
      if (DICE_RAN_DELTA_RE.test(value)) {
        findings.push({
          line,
          severity: "warning",
          rule: "delta-expr-reserved",
          tag: key,
          message: `# ${key}: ${value} — dice (NdM) and ran(a,b) forms are not supported here; use +N, -N, or an absolute index.`,
        });
      }
      break;
    }
    // prose / comma-list / compound: nothing statically checkable.
  }
}

/**
 * Lint raw Ink source against the central tag registry and reserved
 * namespaces. Pure function — surfacing (Transparency Pane, toast) is the
 * caller's job.
 */
/**
 * Flag revisitable knots whose only exits are once-only `*` choices.
 *
 * The failure this catches: a knot in a divert CYCLE (reachable from itself)
 * whose `*` choices are consumed on the first visit — the second visit plays
 * any content, finds no choices and no fallback, runs out of content, and the
 * story ends silently in a null knot. (`+` for
 * revisitable choices.)
 *
 * Deliberately conservative — a knot is only flagged when ALL hold:
 *  - it has at least one `*` choice and NO `+` choices;
 *  - it has no gather line (`- …`) that could catch the fallthrough
 *    (any leading `-` that isn't a divert counts, so knots using
 *    conditional blocks are never flagged);
 *  - it can reach itself through the knot-level divert graph.
 */
function checkOnceOnlyChoiceLoops(lines: string[]): LintFinding[] {
  interface KnotInfo {
    line: number;
    starChoices: number;
    plusChoices: number;
    hasGather: boolean;
    targets: Set<string>;
  }
  const knots = new Map<string, KnotInfo>();
  let current: KnotInfo | null = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;
    const knotDecl = trimmed.match(/^===\s*([A-Za-z_]\w*)/);
    if (knotDecl) {
      current = { line: idx + 1, starChoices: 0, plusChoices: 0, hasGather: false, targets: new Set() };
      knots.set(knotDecl[1], current);
      continue;
    }
    if (!current) continue;
    if (/^\*/.test(trimmed)) current.starChoices++;
    else if (/^\+/.test(trimmed)) current.plusChoices++;
    else if (/^-(?!>)/.test(trimmed)) current.hasGather = true;
    // Divert targets anywhere in the line (choice lines included). The knot
    // part is the first path component; DONE/END are not edges.
    for (const m of trimmed.matchAll(/->\s*([A-Za-z_]\w*)/g)) {
      const target = m[1];
      if (target !== "DONE" && target !== "END") current.targets.add(target);
    }
  }

  const findings: LintFinding[] = [];
  for (const [name, info] of knots) {
    if (info.starChoices === 0 || info.plusChoices > 0 || info.hasGather) continue;
    // Is `name` reachable from its own targets (knot-level cycle)?
    const seen = new Set<string>();
    const stack = [...info.targets];
    let cyclic = false;
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (next === name) { cyclic = true; break; }
      if (seen.has(next)) continue;
      seen.add(next);
      const nextInfo = knots.get(next);
      if (nextInfo) stack.push(...nextInfo.targets);
    }
    if (!cyclic) continue;
    findings.push({
      line: info.line,
      severity: "warning",
      rule: "once-only-choice-loop",
      message: `Knot "${name}" can be revisited (it is in a divert cycle) but every choice in it is once-only "*" — a return visit finds them consumed, runs out of content, and ends the story. Use "+" for choices that should reappear.`,
    });
  }
  return findings;
}

/**
 * Knot/stitch names should start with a letter or underscore.
 *
 * Ink's compiler is LENIENT: an identifier may start with a digit as long as it
 * isn't *purely* numeric (InkParser `Identifier`), so `= 4a` compiles fine. But
 * our runtime path-parser (`namedPathPrefix`, inkEngine.ts) only treats a path
 * segment as an author-named location when it starts with a letter/underscore —
 * that letter-first rule is exactly how it separates your knots/stitches from
 * Ink's internal path segments (numeric container indices like `stage_4.0`,
 * weave/choice containers like `c-0`/`g-0`). So a digit-leading name compiles
 * but is INVISIBLE to name-based features: it folds into its parent knot in the
 * Transparency flow log, and cross-stitch behaviours (e.g. the divert-into-beat
 * append) can't recognise it as its own location. A purely-numeric name (`= 4`)
 * doesn't compile at all.
 *
 * Possible later change: instead of warning, teach
 * `namedPathPrefix` the compiler's full rule so digit-leading names just work.
 * Safe for the ASCII-digit case (internal segments are numeric or hyphenated,
 * never digit-leading identifiers), BUT the regex is shared with
 * `getCurrentKnotName`, so it needs a regression pass across the knot-change /
 * sticky-tag / timer-scope / memory consumers, and it stays only *partial*
 * parity while non-ASCII identifiers remain unsupported. Until then, warn.
 */
function checkFlowNameConventions(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed.startsWith("=")) continue;
    // Knot: two-or-more leading `=`; stitch: a single leading `=`. Skip the
    // optional `function` keyword; capture the name up to whitespace / `(` / `=`.
    // (Assignments start with `~` and gathers with `-`, so a `=`-led line is a
    // declaration.)
    const decl = trimmed.match(/^(={2,}|=)(?!=)\s*(?:function\s+)?([^\s=(]+)/);
    if (!decl) continue;
    const name = decl[2];
    // Only the compiles-but-degrades case: a digit-leading identifier-shaped
    // name. (A purely-numeric name matches too — it won't compile, and the
    // message says so, which beats a cryptic parser error.)
    if (!/^[0-9][A-Za-z0-9_]*$/.test(name)) continue;
    const kind = decl[1].length >= 2 ? "Knot" : "Stitch";
    findings.push({
      line: idx + 1,
      severity: "warning",
      rule: "bad-knot-name",
      message: `${kind} name "${name}" starts with a digit. Ink compiles digit-leading names, but the runtime flow-tracker only recognises names beginning with a letter or "_" — so this scene folds into its parent in the flow log and is invisible to name-based features (e.g. the divert-into-beat append). Rename to start with a letter/underscore (e.g. "s${name}" or "stage_${name}"). A purely-numeric name does not compile at all.`,
    });
  }
  return findings;
}

/**
 * `# timer_duration:` / `# timer_fail:` are SETTINGS for a timer — only the
 * `# timer:` tag (name or passive-gate form) actually creates one. Authoring
 * the settings alone is a silent no-op: no countdown ever arms, the expected
 * divert never fires, and if the segment has no other exit the story runs dry
 * ("null end-story"). Warn per knot: settings tags in a knot that never has a
 * `# timer:` tag can't be configuring anything.
 */
function checkTimerSettingsWithoutTimer(lines: string[]): LintFinding[] {
  interface KnotTimerInfo {
    hasTimerTag: boolean;
    settingLines: { line: number; key: string }[];
  }
  const knots: KnotTimerInfo[] = [{ hasTimerTag: false, settingLines: [] }];

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    // Knot headers are `==` or more; a single `=` is a stitch (same knot).
    if (/^==/.test(trimmed)) {
      knots.push({ hasTimerTag: false, settingLines: [] });
      continue;
    }
    const current = knots[knots.length - 1];
    const tag = trimmed.match(/^#\s*(timer_idle|timer_duration|timer_fail|timer)\s*:/);
    if (!tag) continue;
    // Both creation tags satisfy the settings: # timer: and # timer_idle:.
    if (tag[1] === "timer" || tag[1] === "timer_idle") current.hasTimerTag = true;
    else current.settingLines.push({ line: idx + 1, key: tag[1] });
  }

  const findings: LintFinding[] = [];
  for (const knot of knots) {
    if (knot.hasTimerTag) continue;
    for (const { line, key } of knot.settingLines) {
      findings.push({
        line,
        severity: "warning",
        rule: "timer-settings-without-timer",
        tag: key,
        message: `# ${key}: configures a timer, but no # timer: tag ever creates one in this knot — no countdown arms and nothing will fire. Add "# timer: <name>" (or the gate form "# timer: N -> target") to the segment that should start it.`,
      });
    }
  }
  return findings;
}

/**
 * Conversation beats and the `...` pause (Agentic Ink 1.13). A `...` after a
 * conversation beat no longer cancels the conversation: the player talks (up
 * to # max_exchanges:), Continue moves on any time, and the pause waits for a
 * tap once the replies run out. Three shapes still deserve a word:
 *
 * 1. `conversation-pause-before-choices` — beat, `...`, then choices: the
 *    buttons are only built past the pause, so they stay hidden for the whole
 *    conversation. The buttons are the way forward; drop the `...`.
 * 2. `pause-beat-default-exchanges` — beat + `...` with NO # max_exchanges:
 *    in scope: the default makes it a 3-exchange conversation. Before 1.13
 *    this shape spoke once, so an author who meant one line says so with
 *    `# max_exchanges: 0`.
 * 3. `infinite-conversation-no-exit` — `# max_exchanges: infinite` with no
 *    `...` after it, no choice in the knot, no # after_exchanges:, and no
 *    timer: the player can never leave.
 *
 * Model: per knot (`==`), # max_exchanges: / # type: are sticky (a stitch
 * keeps them); a beat's OWN tag group is the run of tag lines before the next
 * content line. Monologues are exempt (their `...` rides the speech).
 */
function checkConversationPauses(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const CONVERSATION_KEYS = new Set([
    "llm_scoring", "goal", "goal_choice", "after_exchanges", "input_var", "exchanges_aware", "on_reply",
  ]);
  /** Parse "# key: value" (key lowercased) or null. */
  const tagOf = (trimmed: string): { key: string; value: string } | null => {
    const m = trimmed.match(/^#\s*([A-Za-z_]\w*)\s*(?::\s*(.*))?$/);
    return m ? { key: m[1].toLowerCase(), value: (m[2] ?? "").trim() } : null;
  };
  /** -1 = infinite, a number, or undefined when unparseable. */
  const exchangesOf = (value: string): number | undefined => {
    if (value.toLowerCase() === "infinite") return -1;
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? n : undefined;
  };
  /** First line index of the knot after `from` (or lines.length). */
  const knotEnd = (from: number): number => {
    for (let j = from + 1; j < lines.length; j++) if (/^\s*==/.test(lines[j])) return j;
    return lines.length;
  };
  /** Next non-blank, non-tag line index after `from` (or -1). */
  const nextContent = (from: number): number => {
    for (let j = from + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (!t || t.startsWith("#")) continue;
      if (/^\s*==/.test(lines[j])) return -1;
      return j;
    }
    return -1;
  };

  let stickyMax: number | undefined;
  let stickyType: string | undefined;
  let knotStart = 0;
  // The current tag group (tag lines since the last content line).
  let beatLine = -1;
  let groupMax: number | undefined;
  let groupType: string | undefined;
  let groupConversation = false;
  const resetGroup = () => {
    beatLine = -1;
    groupMax = undefined;
    groupType = undefined;
    groupConversation = false;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;
    if (/^==/.test(trimmed)) {
      stickyMax = undefined;
      stickyType = undefined;
      knotStart = idx;
      resetGroup();
      continue;
    }
    if (/^=\s*\w/.test(trimmed)) {
      resetGroup(); // a stitch: sticky settings ride on, the tag group doesn't
      continue;
    }
    if (trimmed.startsWith("#")) {
      const tag = tagOf(trimmed);
      if (!tag) continue;
      if (tag.key === "beat") beatLine = idx;
      if (tag.key === "max_exchanges") {
        groupMax = exchangesOf(tag.value);
        stickyMax = groupMax;
      }
      if (tag.key === "type") {
        groupType = tag.value.toLowerCase();
        stickyType = groupType;
      }
      if (CONVERSATION_KEYS.has(tag.key) && !(tag.key === "llm_scoring" && tag.value === "false")) {
        groupConversation = true;
      }
      continue;
    }

    // A content line: does it close a beat's tag group?
    if (beatLine >= 0) {
      const type = groupType ?? stickyType;
      const max = groupMax ?? stickyMax;
      const isConversation = type !== "monologue" && (max === undefined || max === -1 || max > 0);
      if (isConversation && trimmed === "...") {
        if (max === undefined && !groupConversation) {
          findings.push({
            line: idx + 1,
            severity: "warning",
            rule: "pause-beat-default-exchanges",
            message:
              "This beat has no # max_exchanges:, so it is a 3-exchange conversation — the `...` waits until the player has talked or pressed Continue. For one line and a tap, add `# max_exchanges: 0`; otherwise set the count you mean.",
          });
        }
        const after = nextContent(idx);
        if (after >= 0 && /^[*+]/.test(lines[after].trim())) {
          findings.push({
            line: idx + 1,
            severity: "warning",
            rule: "conversation-pause-before-choices",
            message:
              "A `...` between a conversation beat and its choices hides the buttons until the conversation ends (Ink builds them only past the pause). The buttons are the way forward — remove the `...`.",
          });
        }
      }
      if (type !== "monologue" && max === -1 && trimmed !== "...") {
        const end = knotEnd(idx);
        const knotLines = lines.slice(knotStart, end).map((l) => l.trim());
        const hasExit = knotLines.some(
          (l) =>
            /^[*+]/.test(l) ||
            /^#\s*(after_exchanges|timer|timer_idle)\s*:/i.test(l),
        );
        if (!hasExit) {
          findings.push({
            line: beatLine + 1,
            severity: "warning",
            rule: "infinite-conversation-no-exit",
            message:
              "`# max_exchanges: infinite` with no way out: no `...` after the beat (Continue), no choice in this knot, no # after_exchanges:, no timer. The player can talk forever and never leave — add one of them.",
          });
        }
      }
    }
    resetGroup();
  }
  return findings;
}

/**
 * `# decide:` / `# outfit_request:` structure checks.
 *
 * 1. A `# decide:` with no `# option:` lines in its knot (or options with no
 *    decide) is inert — the classifier has nothing to pick from / no trigger.
 * 2. The stale-read trap: `# decide_var:` is written by an ASYNC handler
 *    after the step's tags are emitted, but a `{var …}` conditional in the
 *    SAME knot is evaluated inside the same Continue() — before the write
 *    lands — so it reads the previous value. Safe patterns: give each
 *    `# option:` a `-> knot` divert (the handler jumps for you), or branch on
 *    the var in a knot the decide knot diverts to.
 * 3. Every `# outfit_request:` needs an `# on_unresolved:` companion route.
 *    The selector deliberately refuses to guess when clarification is needed;
 *    falling through would send empty result VARs into the success beat.
 */
function checkDecideUsage(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];

  // Partition into knots (a `==` header starts a new knot; `=` stitches stay).
  const knotStarts: number[] = [0];
  for (let i = 0; i < lines.length; i++) {
    if (/^==/.test(lines[i].trim())) knotStarts.push(i);
  }
  knotStarts.push(lines.length);

  for (let k = 0; k < knotStarts.length - 1; k++) {
    const start = knotStarts[k];
    const end = knotStarts[k + 1];
    let decideLine: number | null = null;
    const optionLines: number[] = [];
    let decideVar: { name: string; line: number } | null = null;
    const outfitRequestLines: number[] = [];
    const onUnresolvedLines: number[] = [];
    let outfitMenuLine: number | null = null;
    // A monologue's `# on_interrupt: decide` owns the knot's # option: lines
    // just like # decide: does (Agentic Ink 1.8) — no orphan finding then.
    let interruptDecide = false;

    for (let i = start; i < end; i++) {
      const requestMatch = lines[i]
        .trim()
        .match(/^#\s*(outfit_request|on_unresolved)\s*:\s*(.*)$/);
      if (requestMatch?.[1] === "outfit_request") outfitRequestLines.push(i);
      else if (requestMatch?.[1] === "on_unresolved") onUnresolvedLines.push(i);

      if (outfitMenuLine === null && /^#\s*outfit_menu\s*:/.test(lines[i].trim())) {
        outfitMenuLine = i;
      }
      // (A conversation's `# on_reply: decide` owns them the same way — 1.15.)
      if (/^#\s*on_(?:interrupt|reply)\s*:\s*decide\s*$/i.test(lines[i].trim())) {
        interruptDecide = true;
      }

      const m = lines[i].trim().match(/^#\s*(decide|option|decide_var)\s*:\s*(.*)$/);
      if (!m) continue;
      if (m[1] === "decide") decideLine = i;
      else if (m[1] === "option") optionLines.push(i);
      else decideVar = { name: m[2].trim(), line: i };
    }

    if (decideLine !== null && optionLines.length === 0) {
      findings.push({
        line: decideLine + 1,
        severity: "warning",
        rule: "decide-without-options",
        tag: "decide",
        message:
          "# decide: has no # option: lines in this knot — the classifier has nothing to pick from and the tag is ignored. Add one # option: label, description [-> knot] per branch.",
      });
    }
    if (decideLine === null && optionLines.length > 0 && !interruptDecide) {
      findings.push({
        line: optionLines[0] + 1,
        severity: "warning",
        rule: "decide-without-options",
        tag: "option",
        message:
          "# option: lines have no # decide: in this knot — nothing triggers the classification and they are ignored. Add # decide: <input> to the same beat.",
      });
    }
    if (outfitRequestLines.length > 0 && onUnresolvedLines.length === 0) {
      findings.push({
        line: outfitRequestLines[0] + 1,
        severity: "warning",
        rule: "outfit-request-without-unresolved",
        tag: "outfit_request",
        message:
          "# outfit_request: has no # on_unresolved: clarification divert in this knot — an ambiguous request or selector failure would fall through with empty result VARs. Add # on_unresolved: -> knot and ask the player one focused follow-up there.",
      });
    }
    if (outfitRequestLines.length === 0 && onUnresolvedLines.length > 0) {
      findings.push({
        line: onUnresolvedLines[0] + 1,
        severity: "warning",
        rule: "outfit-request-without-unresolved",
        tag: "on_unresolved",
        message:
          "# on_unresolved: has no # outfit_request: in this knot, so no selector can take this clarification divert.",
      });
    }

    // The # outfit_menu: stale-read trap (same shape as decide-var-same-knot):
    // any <slot>_request_* read after the tag in this knot — `{var}` in text
    // or `$var$` in a tag — is evaluated on the SAME Continue, before the
    // menu handler writes the pick. Read the VARs in the destination knot.
    if (outfitMenuLine !== null) {
      const requestVarRe = /[{$]\s*\w+_request_(?:outcome|outfit|label|reason|desc)\b/;
      for (let i = outfitMenuLine + 1; i < end; i++) {
        if (requestVarRe.test(lines[i])) {
          findings.push({
            line: i + 1,
            severity: "warning",
            rule: "outfit-menu-var-same-knot",
            tag: "outfit_menu",
            message:
              "This <slot>_request_* read is evaluated BEFORE the # outfit_menu: handler writes the pick (same Continue), so it sees the previous value. Read the request VARs in the knot this one diverts to.",
          });
          break;
        }
      }
    }

    // The stale-read trap: a `{var …}` reference AFTER the decide in the same
    // knot is evaluated before the async handler writes the var.
    if (decideLine !== null && decideVar && /^\w+$/.test(decideVar.name)) {
      const varRe = new RegExp(`\\{\\s*${decideVar.name}\\b`);
      for (let i = decideLine + 1; i < end; i++) {
        if (varRe.test(lines[i])) {
          findings.push({
            line: i + 1,
            severity: "warning",
            rule: "decide-var-same-knot",
            tag: "decide_var",
            message: `This {${decideVar.name} …} is evaluated BEFORE the # decide: handler writes ${decideVar.name} (same Continue), so it reads the previous value. Route with per-option "-> knot" diverts instead, or branch on ${decideVar.name} in a knot this one diverts to.`,
          });
          break;
        }
      }
    }
  }
  return findings;
}

/**
 * `# checkpoint:` / `# death:` / `# death_hint:` usage (1.7).
 *
 * - checkpoint-empty-label: an empty label falls back to the knot name at
 *   runtime — works, but the Continue dialog then shows an internal id.
 * - checkpoint-duplicate-label: two labels slugging to the same slot silently
 *   overwrite each other (labels are per-story chapter identities).
 * - checkpoint-in-death-knot: the checkpoint would capture the fatal beat
 *   (the runtime skips the write, so the tag is dead).
 * - death-missing-end: the death knot must divert to END for the death
 *   screen to show at the settle. Heuristic line-scan (a death knot routing
 *   through a second knot that ENDs would false-positive) — warn only; the
 *   runtime warns-and-plays as the real guard.
 * - death-hint-orphan: a hint with no # death: in the knot is ignored.
 */
function checkCheckpointDeathUsage(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];

  /** Mirror of checkpointSlotName's slug (saveTypes.ts) — what decides
   *  whether two labels land in the same slot. */
  const slugLabel = (label: string): string =>
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40)
      .replace(/_+$/, "");

  const knotStarts: number[] = [0];
  for (let i = 0; i < lines.length; i++) {
    if (/^==/.test(lines[i].trim())) knotStarts.push(i);
  }
  knotStarts.push(lines.length);

  const seenSlugs = new Map<string, number>(); // slug -> first line (file-wide)

  for (let k = 0; k < knotStarts.length - 1; k++) {
    const start = knotStarts[k];
    const end = knotStarts[k + 1];
    let deathLine: number | null = null;
    let hintLine: number | null = null;
    const checkpointLines: Array<{ line: number; label: string }> = [];

    for (let i = start; i < end; i++) {
      const m = lines[i].trim().match(/^#\s*(checkpoint|death|death_hint)\s*:\s*(.*)$/);
      if (!m) continue;
      if (m[1] === "checkpoint") checkpointLines.push({ line: i, label: m[2].trim() });
      else if (m[1] === "death" && deathLine === null) deathLine = i;
      else if (m[1] === "death_hint" && hintLine === null) hintLine = i;
    }

    for (const cp of checkpointLines) {
      if (cp.label === "") {
        findings.push({
          line: cp.line + 1,
          severity: "warning",
          rule: "checkpoint-empty-label",
          tag: "checkpoint",
          message:
            "# checkpoint: has no label — the slot falls back to the knot name, and the Continue dialog shows that internal id. Give the checkpoint a player-facing chapter name.",
        });
        continue;
      }
      const slug = slugLabel(cp.label);
      if (slug === "") continue; // empty after slugging: covered above in spirit
      const first = seenSlugs.get(slug);
      if (first !== undefined) {
        findings.push({
          line: cp.line + 1,
          severity: "warning",
          rule: "checkpoint-duplicate-label",
          tag: "checkpoint",
          message: `This checkpoint label lands in the same slot as the one on line ${first + 1} (labels are slugged to "checkpoint_${slug}") — reaching either overwrites the other. Checkpoint labels are per-story chapter identities; make them unique.`,
        });
      } else {
        seenSlugs.set(slug, cp.line);
      }
    }

    if (deathLine !== null && checkpointLines.length > 0) {
      findings.push({
        line: checkpointLines[0].line + 1,
        severity: "warning",
        rule: "checkpoint-in-death-knot",
        tag: "checkpoint",
        message:
          "# checkpoint: in a knot that also has # death: — the checkpoint would capture the fatal beat, so the runtime skips the write and this tag does nothing. Put the checkpoint in the knot BEFORE the danger.",
      });
    }

    if (deathLine !== null) {
      let endsStory = false;
      for (let i = deathLine; i < end; i++) {
        if (/->\s*END\b/.test(lines[i])) {
          endsStory = true;
          break;
        }
      }
      if (!endsStory) {
        findings.push({
          line: deathLine + 1,
          severity: "warning",
          rule: "death-missing-end",
          tag: "death",
          message:
            "# death: in a knot with no -> END after it — the death screen shows at the END settle, so the death knot should play its prose and divert to END. (The runtime warns and shows the screen at the next settle anyway.)",
        });
      }
    }

    if (hintLine !== null && deathLine === null) {
      findings.push({
        line: hintLine + 1,
        severity: "warning",
        rule: "death-hint-orphan",
        tag: "death_hint",
        message:
          "# death_hint: has no # death: in this knot — the hint only renders on the death screen and is ignored here. Put both tags in the same segment.",
      });
    }
  }
  return findings;
}

/**
 * `# media_count:` sizes a description search's playlist, so it needs a search
 * in the same knot: a `# media:` tag or a `~ media(...)` / `~ media_video(...)`
 * call. Alone it is consumed by nothing and silently does nothing. (Knot
 * scan, not stitch: the function door may sit in a later stitch.)
 */
function checkMediaCountUsage(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const knotStarts: number[] = [0];
  for (let i = 0; i < lines.length; i++) {
    if (/^==/.test(lines[i].trim())) knotStarts.push(i);
  }
  knotStarts.push(lines.length);

  for (let k = 0; k < knotStarts.length - 1; k++) {
    const start = knotStarts[k];
    const end = knotStarts[k + 1];
    const countLines: number[] = [];
    let hasSearch = false;
    for (let i = start; i < end; i++) {
      const t = lines[i].trim();
      if (/^#\s*media_count\s*:/.test(t)) countLines.push(i);
      if (/^#\s*media\s*:/.test(t) || /\bmedia(_video)?\s*\(/.test(t)) hasSearch = true;
    }
    if (hasSearch) continue;
    for (const line of countLines) {
      findings.push({
        line: line + 1,
        severity: "warning",
        rule: "media-count-orphan",
        tag: "media_count",
        message:
          "# media_count: has no # media: search (or ~ media() call) in this knot — it sizes a description search's playlist and does nothing on its own. Put it on the beat that searches.",
      });
    }
  }
  return findings;
}

/**
 * `# timer_idle:` (the silence clock) is gate-form ONLY: `N -> target`.
 * Unlike `# timer:` there is no named form — an idle timer without a divert
 * destination has nothing to do when the conversation lulls, so the runtime
 * skips it (warn-and-play). Validate the grammar at load: the `->` must be
 * present, the duration half (optional — falls back to # timer_duration:)
 * must be plain seconds or a preset, and the target must be a knot/stitch
 * identifier.
 */
function checkTimerIdleValues(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const m = lines[idx].trim().match(/^#\s*timer_idle\s*:\s*(.*)$/);
    if (!m) continue;
    const line = idx + 1;
    const value = m[1].trim();
    const arrow = value.indexOf("->");
    if (arrow < 0) {
      findings.push({
        line, severity: "error", rule: "bad-timer-idle-value", tag: "timer_idle",
        message: `# timer_idle: needs the gate form "N -> target" (got "${value}") — the silence clock must know where to divert. No idle timer will be created.`,
      });
      continue;
    }
    const durationPart = value.slice(0, arrow).trim();
    const target = value.slice(arrow + 2).trim();
    // A $var$ duration (1.11) is computed at runtime — its value can't be
    // checked here. The target half is still literal and still checked.
    if (durationPart && !hasVarExpansion(durationPart)) {
      if (DURATION_SUFFIX_RE.test(durationPart)) {
        findings.push({
          line, severity: "error", rule: "bad-timer-idle-value", tag: "timer_idle",
          message: `# timer_idle: "${durationPart}" — unit suffixes are not allowed. Tag durations are SECONDS (plain number) or a preset (${TIMER_DURATION_PRESETS.join(", ")}).`,
        });
      } else if (!NUMBER_RE.test(durationPart) && !TIMER_DURATION_PRESETS.includes(durationPart.toLowerCase())) {
        findings.push({
          line, severity: "error", rule: "bad-timer-idle-value", tag: "timer_idle",
          message: `# timer_idle: "${durationPart}" is not a number of seconds or a preset (${TIMER_DURATION_PRESETS.join(", ")}).`,
        });
      }
    }
    if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(target)) {
      findings.push({
        line, severity: "error", rule: "bad-timer-idle-value", tag: "timer_idle",
        message: `# timer_idle: divert target "${target}" is not a knot or stitch name.`,
      });
    }
  }
  return findings;
}

/**
 * Rules for `# outfit_transition` knots. A transition knot's LAST content line
 * is its "canonical exit": when the character has no transition media the
 * runtime jumps straight there without executing anything inside the knot, so:
 *  - `transition-knot-exit`: the last line must be a plain unconditional
 *    `-> knot[.stitch]` (not DONE/END, not conditional, not on a choice) — or
 *    skip fails open and the knot plays even without media;
 *  - `transition-knot-logic`: `~` logic diverges between play and skip (lines
 *    above the first content line even run when skipped) — keep transition
 *    knots presentation-only;
 *  - `transition-knot-empty`: a contentless knot (tags + divert only) has
 *    nothing to play and hits the contentless-knot tag flush (DOS_AND_DONTS
 *    1.8) — the transition image would blink and clear.
 * Choices/branches are deliberately ALLOWED (branching narrative inside a
 * played transition); skip always uses the canonical exit regardless.
 */
function checkOutfitTransitionKnots(lines: string[]): LintFinding[] {
  interface KnotInfo {
    name: string;
    line: number;          // 1-based knot header line
    tagged: boolean;
    logicLines: number[];  // 1-based `~` lines
    lastContent: string;   // trimmed last non-blank line
    lastContentLine: number;
    contentLines: number;  // non-tag, non-divert-only, non-choice-marker lines
  }
  const knots: KnotInfo[] = [];
  let current: KnotInfo | null = null;

  const exitRe = /^->\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)$/;

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    const knotDecl = trimmed.match(/^===\s*([A-Za-z_]\w*)/);
    if (knotDecl) {
      current = {
        name: knotDecl[1],
        line: idx + 1,
        tagged: false,
        logicLines: [],
        lastContent: "",
        lastContentLine: idx + 1,
        contentLines: 0,
      };
      knots.push(current);
      continue;
    }
    if (!current || !trimmed) continue;
    if (/#\s*outfit_transition\b/.test(trimmed)) current.tagged = true;
    if (/^~/.test(trimmed)) current.logicLines.push(idx + 1);
    current.lastContent = trimmed;
    current.lastContentLine = idx + 1;
    // Playable content: prose lines, or a # beat: / # beat_<slot>: tag (a beat
    // generates dialogue — it plays). Pure option tags, bare diverts, stitch
    // headers, `...` pause markers, and `~` logic don't count.
    const isBeatTag = /#\s*beat(_[A-Za-z_]\w*)?\s*:/.test(trimmed);
    const isPlainProse =
      !trimmed.startsWith("#") &&
      !exitRe.test(trimmed) &&
      !/^->\s*(DONE|END)$/.test(trimmed) &&
      !/^=/.test(trimmed) &&
      trimmed !== "..." &&
      !/^~/.test(trimmed);
    if (isBeatTag || isPlainProse) {
      current.contentLines++;
    }
  }

  const findings: LintFinding[] = [];
  for (const knot of knots) {
    if (!knot.tagged) continue;

    const exit = knot.lastContent.match(exitRe);
    if (!exit || exit[1] === "DONE" || exit[1] === "END") {
      findings.push({
        line: knot.lastContentLine,
        severity: "warning",
        rule: "transition-knot-exit",
        tag: "outfit_transition",
        message: `Transition knot "${knot.name}" must end with a plain unconditional "-> knot" line — that divert is the SKIP exit (a character with no transition media jumps straight there). Without it, skip fails open and the knot plays anyway.`,
      });
    }
    for (const logicLine of knot.logicLines) {
      findings.push({
        line: logicLine,
        severity: "warning",
        rule: "transition-knot-logic",
        tag: "outfit_transition",
        message: `Logic inside transition knot "${knot.name}" diverges between play and skip (skipped knots execute nothing, but lines above the first content line run either way). Keep transition knots presentation-only; do state changes before or after the knot.`,
      });
    }
    if (knot.contentLines === 0) {
      findings.push({
        line: knot.line,
        severity: "warning",
        rule: "transition-knot-empty",
        tag: "outfit_transition",
        message: `Transition knot "${knot.name}" has no playable content — the transition image would flash on the contentless-knot tag flush and clear immediately. Give it at least a beat or a prose line.`,
      });
    }
  }
  return findings;
}

/**
 * Warn on a block comment whose header is an ALL-CAPS `NAME:` the framework
 * does not read. The header shape is the one the preprocessor matches for
 * CHARACTERS / STYLES / THEMES / WHEELS, so a later version can add a block
 * (game modules are the planned one) without changing what a clean story
 * does. Ordinary note words (TODO, NOTE, …) stay the author's.
 */
function checkBlockNames(source: string): LintFinding[] {
  const findings: LintFinding[] = [];
  const re = /\/\*\s*\n([A-Z][A-Z0-9_]*):\s*\n/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    const name = match[1];
    if (BLOCK_NAMES.includes(name) || AUTHOR_BLOCK_NAMES.includes(name)) continue;
    const headerOffset = match.index + match[0].lastIndexOf(`${name}:`);
    findings.push({
      line: source.slice(0, headerOffset).split("\n").length,
      severity: "warning",
      rule: "reserved-block-name",
      message: `/* ${name}: */ — block names in capitals are reserved for the framework (built: ${BLOCK_NAMES.join(", ")}). This block is a plain comment today and does nothing; a later version may give the name a meaning. For a note of your own, write the header in lower case or use // lines.`,
    });
  }
  return findings;
}

/**
 * Validate the THEMES block property values (Agentic Ink 1.1). The block
 * lives inside a comment, so stripComments hides it from the tag scan — this
 * check re-locates it in the RAW source for author-file line numbers.
 * Property grammar lives in theme.ts (validateThemeProperty), the same
 * validator the runtime uses, so lint and play never disagree.
 */
function checkThemesBlock(source: string): LintFinding[] {
  const findings: LintFinding[] = [];
  const match = source.match(/\/\*\s*\nTHEMES:\s*\n([\s\S]*?)\*\//);
  if (!match || match.index === undefined) return findings;

  // 1-based line of the block body's first line.
  const headerLines = match[0].slice(0, match[0].indexOf(match[1])).split("\n").length - 1;
  const bodyStartLine = source.slice(0, match.index).split("\n").length + headerLines;

  const bodyLines = match[1].split("\n");
  let currentTheme: string | null = null;
  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i].replace(/#.*$/, ""); // inline `# comments`
    if (!line.trim()) continue;
    const lineNo = bodyStartLine + i;

    const nameMatch = line.match(/^  (\w+):\s*$/);
    if (nameMatch) {
      currentTheme = nameMatch[1];
      continue;
    }
    const propMatch = line.match(/^    (\w+):\s*(.+?)\s*$/);
    if (propMatch && currentTheme) {
      const [, key, value] = propMatch;
      const result = validateThemeProperty(key, value);
      if (!result.ok) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "bad-theme-value",
          message: `THEMES block, theme "${currentTheme}": ${key}: ${value} — ${result.message}. The property is ignored (the theme still applies).`,
        });
      }
      continue;
    }
    // Anything else in the block is a formatting mistake (wrong indent, etc.)
    findings.push({
      line: lineNo,
      severity: "warning",
      rule: "bad-theme-value",
      message: `THEMES block: unrecognized line "${line.trim()}" — expected a theme name at 2-space indent ("  name:") or a property at 4-space indent ("    key: value").`,
    });
  }
  return findings;
}

/**
 * Validate the WHEELS block property values (Agentic Ink 1.2) — the
 * checkThemesBlock pattern. Property grammar lives in wheel.ts
 * (validateWheelProperty), the same validator the runtime uses. Also flags
 * hint (unquoted) positions on a `static: true` preset — with no LLM fill
 * they can never be realized.
 */
function checkWheelsBlock(source: string): LintFinding[] {
  const findings: LintFinding[] = [];
  const match = source.match(/\/\*\s*\nWHEELS:\s*\n([\s\S]*?)\*\//);
  if (!match || match.index === undefined) return findings;

  // 1-based line of the block body's first line.
  const headerLines = match[0].slice(0, match[0].indexOf(match[1])).split("\n").length - 1;
  const bodyStartLine = source.slice(0, match.index).split("\n").length + headerLines;

  const positionKeySet = new Set<string>(WHEEL_POSITION_KEYS);
  const bodyLines = match[1].split("\n");
  let currentWheel: string | null = null;
  let currentIsStatic = false;
  // Hint positions seen for the current preset, for the static-conflict check
  // (property order in the block is free, so collect first, flag at flush).
  let hintPositions: Array<{ key: string; line: number }> = [];

  const flushStaticConflicts = () => {
    if (currentWheel && currentIsStatic) {
      for (const hint of hintPositions) {
        findings.push({
          line: hint.line,
          severity: "warning",
          rule: "bad-wheel-value",
          message: `WHEELS block, wheel "${currentWheel}": position "${hint.key}" is an unquoted LLM hint, but the wheel is static (no LLM fill) — the hint can never be realized. Quote the value to make it verbatim, or drop static.`,
        });
      }
    }
    hintPositions = [];
    currentIsStatic = false;
  };

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i].replace(/#.*$/, ""); // inline `# comments`
    if (!line.trim()) continue;
    const lineNo = bodyStartLine + i;

    const nameMatch = line.match(/^  (\w+):\s*$/);
    if (nameMatch) {
      flushStaticConflicts();
      currentWheel = nameMatch[1];
      continue;
    }
    const propMatch = line.match(/^    (\w+):\s*(.+?)\s*$/);
    if (propMatch && currentWheel) {
      const [, key, value] = propMatch;
      const result = validateWheelProperty(key, value);
      if (!result.ok) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "bad-wheel-value",
          message: `WHEELS block, wheel "${currentWheel}": ${key}: ${value} — ${result.message}. The property is ignored (the preset still applies).`,
        });
        continue;
      }
      if (key === "static" && value.trim().toLowerCase() === "true") {
        currentIsStatic = true;
      } else if (positionKeySet.has(key) && !parseWheelPositionValue(value).verbatim) {
        hintPositions.push({ key, line: lineNo });
      }
      continue;
    }
    // Anything else in the block is a formatting mistake (wrong indent, etc.)
    findings.push({
      line: lineNo,
      severity: "warning",
      rule: "bad-wheel-value",
      message: `WHEELS block: unrecognized line "${line.trim()}" — expected a wheel name at 2-space indent ("  name:") or a property at 4-space indent ("    key: value").`,
    });
  }
  flushStaticConflicts();
  return findings;
}

/**
 * Names and pronouns in story text (1.14):
 *
 * - slot-word-unknown-owner: `{guard.she}` / `{guard.first_name}` where
 *   `guard` is not a CHARACTERS slot (and not `player`). Without the slot the
 *   form reaches Ink as a path read and fails with an opaque compile error.
 *   A knot named `guard` is skipped — `{guard.she}` may be a stitch read.
 * - slot-word-verb-after-pronoun: a subject key right before a verb form
 *   that only agrees with she/he (`{vendor.She} is`, `{vendor.she}'s`,
 *   `{vendor.She} raises`). Keys swap pronouns, never verbs.
 */
function checkSlotWordOwners(source: string, lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const slots = new Set(parseCharacterSlots(source).map((s) => s.name));
  const knots = new Set<string>();
  for (const l of lines) {
    const m = l.match(/^[ \t]*={2,}[ \t]*(?:function[ \t]+)?([A-Za-z_]\w*)/);
    if (m) knots.add(m[1]);
  }
  const re = /\{\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\}/g;
  // A subject key straight before a singular verb: `'s`, is/was/has/does
  // (and their n't forms), or a word ending in -s (not -ss/-us: "pass",
  // "thus"). Heuristic — a they/them cast turns each into "they is",
  // "they's", "they raises".
  const notVerbs = new Set(["always", "sometimes", "perhaps", "afterwards", "towards", "besides", "nevertheless", "this", "yes"]);
  const verbAfter = (rest: string): boolean => {
    if (/^'s\b/.test(rest)) return true;
    const word = rest.match(/^\s+([A-Za-z']+)/)?.[1]?.toLowerCase();
    if (!word || notVerbs.has(word)) return false;
    if (["is", "was", "has", "does", "isn't", "wasn't", "hasn't", "doesn't"].includes(word)) return true;
    return /^[a-z]+[^su']s$/.test(word);
  };
  lines.forEach((l, idx) => {
    for (const m of l.matchAll(re)) {
      const [form, owner, key] = m;
      const parsed = parseSlotWordKey(key);
      if (
        parsed?.role === "subject" &&
        (owner === PLAYER_OWNER || slots.has(owner)) &&
        verbAfter(l.slice((m.index ?? 0) + form.length))
      ) {
        findings.push({
          line: idx + 1,
          severity: "warning",
          rule: "slot-word-verb-after-pronoun",
          message:
            `${form} is followed by a verb that only fits she/he — a they/them character ` +
            `reads "they is" / "they raises". Use {${owner === PLAYER_OWNER ? "_player_name" : `${owner}.first_name`}} ` +
            `before a present-tense verb, or a past-tense or modal verb ("${form} looked", "${form}'ll").`,
        });
      }
      if (owner === PLAYER_OWNER || slots.has(owner) || knots.has(owner)) continue;
      if (!parsed) continue;
      const known = [...slots].map((s) => `{${s}.${key}}`).join(", ");
      findings.push({
        line: idx + 1,
        severity: "warning",
        rule: "slot-word-unknown-owner",
        message:
          `${form}: there is no CHARACTERS slot named "${owner}".` +
          (known ? ` Did you mean ${known}?` : ` Declare the slot in the CHARACTERS block.`) +
          ` ({${PLAYER_OWNER}.${key}} prints the player's word.)`,
      });
    }
  });
  return findings;
}

/**
 * CHARACTERS block (launcher casting keys):
 *
 * - bad-character-slot: an unknown key (typo → "did you mean") or an unusable
 *   value (`cast: villain`, `requires: wings`). The line is ignored.
 * - slot-requirement-undeclared: a slot is driven by outfit tags/VARs that
 *   need more than its `requires:` declares, so the launcher can't sort the
 *   characters that fit to the top. Opt-in: only checked once the block uses
 *   any casting key (cast / secret / requires / min_stages) — stories that
 *   never adopted the vocabulary see no new findings. Target resolution is a
 *   per-knot heuristic: an explicit `_for` / `# outfit_transition: <slot>`,
 *   else the knot's last `# speaker:`, else the only slot. Unresolvable
 *   targets are skipped, never guessed.
 */
function checkCharactersBlock(source: string, lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];

  for (const issue of characterSlotIssues(source)) {
    let message = `CHARACTERS block, slot "${issue.slot}": ${issue.message}. The line is ignored.`;
    if (issue.kind === "unknown-key") {
      let best: string | null = null;
      let bestDist = Infinity;
      for (const known of CHARACTER_SLOT_KEYS) {
        const dist = editDistance(issue.key, known);
        if (dist < bestDist) {
          bestDist = dist;
          best = known;
        }
      }
      if (best && bestDist <= Math.max(2, Math.floor(issue.key.length / 3))) {
        message += ` Did you mean "${best}"?`;
      }
    }
    findings.push({ line: issue.line, severity: "warning", rule: "bad-character-slot", message });
  }

  const slots = parseCharacterSlots(source);
  const optedIn = slots.some(
    (s) => s.cast !== undefined || s.secret !== undefined || s.requires !== undefined || s.minStages !== undefined
  );
  if (!optedIn) return findings;

  const slotNames = new Set(slots.map((s) => s.name));
  const onlySlot = slots.length === 1 ? slots[0].name : null;
  const declared = new Map(slots.map((s) => [s.name, (s.requires?.length ?? 0) - 1]));
  // slot → first line needing more than declared, with the level and cause.
  const needs = new Map<string, { level: number; line: number; cause: string }>();
  const need = (slot: string | null, level: number, line: number, cause: string) => {
    if (!slot || !slotNames.has(slot)) return;
    if (level <= (declared.get(slot) ?? -1)) return;
    const prev = needs.get(slot);
    if (!prev || level > prev.level) needs.set(slot, { level, line, cause });
  };

  const outfitVarRe = /\b(\w+?)_outfit_(index|count|at_start|at_end|has_transition)\b/g;
  const tagOnlyRe = /^\s*#/;
  let speaker: string | null = null; // sticky within a knot
  for (let i = 0; i < lines.length; ) {
    if (/^\s*==/.test(lines[i])) speaker = null;
    // One segment = a run of consecutive tag-only lines (or a single other
    // line). `_for` companions and `# speaker:` apply to the whole segment,
    // whichever order its tags come in.
    let end = i + 1;
    if (tagOnlyRe.test(lines[i])) {
      while (end < lines.length && tagOnlyRe.test(lines[end])) end++;
    }
    const tags: Array<{ key: string; value: string; line: number }> = [];
    for (let j = i; j < end; j++) {
      for (const seg of extractTagSegments(lines[j])) {
        const m = seg.trim().match(/^(\w+)\s*(?::\s*(.*))?$/);
        if (m) tags.push({ key: m[1], value: (m[2] ?? "").trim(), line: j + 1 });
      }
    }
    let explicitTarget: string | null = null;
    for (const tag of tags) {
      if (tag.key === "speaker") speaker = tag.value || null;
      else if (/^outfit(_request|_menu)?_for$/.test(tag.key)) explicitTarget = tag.value || null;
    }
    const target = explicitTarget ?? speaker ?? onlySlot;
    for (const { key, value, line } of tags) {
      if (key === "outfit_transition") {
        need(value || target, 2, line, "# outfit_transition");
      } else if (key === "outfit_series") {
        need(target, 1, line, "# outfit_series:");
      } else if (key === "outfit" && value.toLowerCase() !== "none") {
        need(target, 0, line, "# outfit:");
      } else if (key === "outfit_not" || key === "outfit_menu" || key === "outfit_request") {
        need(target, 0, line, `# ${key}:`);
      }
    }
    for (let j = i; j < end; j++) {
      for (const match of lines[j].matchAll(outfitVarRe)) {
        need(match[1], match[2] === "has_transition" ? 2 : 1, j + 1, match[0]);
      }
    }
    i = end;
  }

  for (const [slot, { level, line, cause }] of needs) {
    const requirement = SLOT_REQUIREMENT_LEVELS[level];
    findings.push({
      line,
      severity: "warning",
      rule: "slot-requirement-undeclared",
      message: `Slot "${slot}" relies on ${cause} here, but its CHARACTERS entry doesn't declare "requires: ${requirement}" — the launcher can't sort the characters that support it to the top. Add "requires: ${requirement}" to the slot.`,
    });
  }
  return findings;
}

/**
 * outfit-hardcoded: a player-cast slot's outfit VAR compared to a string
 * literal (`{ host_request_label == "dress": … }`). That literal is one
 * character's TOML data copied into the story — the player's own character
 * has different outfit ids, labels and stages, so the branch never fires.
 * Outfits and series stages are data-driven: commit the menu/request pick
 * with `# outfit: $<slot>_request_outfit$`, step stages with
 * `# outfit_series: +1` / transition knots, and branch on the numeric
 * <slot>_outfit_* VARs. Comparing against "" (nothing picked) is fine, and a
 * `cast: story` slot is the story's own character, so it may name its looks.
 */
function checkHardcodedOutfitData(source: string, lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const playerSlots = new Set(
    parseCharacterSlots(source)
      .filter((s) => s.cast !== "story")
      .map((s) => s.name)
  );
  if (playerSlots.size === 0) return findings;

  const compareRe =
    /\b([A-Za-z_]\w*?)_(request_label|request_outfit|outfit_label|outfit)\s*(?:==|!=)\s*"([^"]*\S[^"]*)"/g;
  for (let i = 0; i < lines.length; i++) {
    for (const m of lines[i].matchAll(compareRe)) {
      const [, slot, field, literal] = m;
      if (!playerSlots.has(slot)) continue;
      findings.push({
        line: i + 1,
        severity: "warning",
        rule: "outfit-hardcoded",
        message:
          `${slot}_${field} is compared to "${literal}" — that is one character's outfit data written into the story. ` +
          `Slot "${slot}" is cast by the player, so their character's outfits and series stages have different names and this branch won't match. ` +
          `Commit a pick with # outfit: $${slot}_request_outfit$, advance stages with # outfit_series: +1 or a transition knot, ` +
          `and branch on ${slot}_outfit_index / ${slot}_outfit_count / ${slot}_outfit_at_end.`,
      });
    }
  }
  return findings;
}

/**
 * Planned-monologue rules (Agentic Ink 1.8). All knot-scoped, like
 * checkDecideUsage: `# type: monologue` and the sticky pacing tags live on
 * the knot, the outline and exit lanes on its beat.
 *
 * 1. `# mark:` outside a `# type: monologue` knot is ignored by the runtime.
 * 2. A trailing `[...]` on a mark that looks like an override block but does
 *    not parse stays in the text — tell the author.
 * 3. The outline cannot fit `# max_statements:` (pins + verbatims + one per
 *    other mark exceed it): the runtime grows the count; say so.
 * 4. `# gap:` must be `N` or a duration preset, optionally followed by `locked`.
 * 5. `# on_goal:` without `# goal:` can never fire.
 * 6. `# on_goal:` / `# on_interrupt: -> knot` must name a knot/stitch that
 *    exists (a typo here is a dead exit at runtime).
 * 7. `# on_interrupt:` without a `# max_interrupts:` budget can never fire
 *    (the box is hidden by default).
 * 8. `# on_interrupt: decide` needs `# option:` lines to classify against.
 */
function checkMonologuePlanUsage(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];

  const declared = new Set<string>(["END", "DONE"]);
  for (const line of lines) {
    const decl = line.trim().match(/^(={2,}|=)(?!=)\s*(?:function\s+)?([^\s=(]+)/);
    if (decl) declared.add(decl[2]);
  }
  const knownTarget = (target: string) => declared.has(target) || declared.has(target.split(".")[0]);

  const knotStarts: number[] = [0];
  for (let i = 0; i < lines.length; i++) {
    if (/^==/.test(lines[i].trim())) knotStarts.push(i);
  }
  knotStarts.push(lines.length);

  // Per-beat tags (marks, exits, options) are grouped per SEGMENT — the
  // run of lines up to the next `= stitch` header — while the sticky
  // settings (type, counts, gap, budget) carry across the knot in document
  // order, exactly as the runtime's parseDialogueSettings accumulates them.
  // Two monologue stitches in one knot are two outlines, not one.
  interface Segment {
    marks: { line: number; raw: string }[];
    goalLine: number | null;
    onGoal: { line: number; raw: string } | null;
    onInterrupt: { line: number; raw: string } | null;
    optionCount: number;
    // Sticky state as of the END of this segment.
    isMonologue: boolean;
    maxStatements: number | undefined;
    maxInterrupts: number | undefined;
  }

  for (let k = 0; k < knotStarts.length - 1; k++) {
    const start = knotStarts[k];
    const end = knotStarts[k + 1];
    let isMonologue = false;
    let maxStatements: number | undefined;
    let maxInterrupts: number | undefined;
    const segments: Segment[] = [];
    const newSegment = (): Segment => ({
      marks: [],
      goalLine: null,
      onGoal: null,
      onInterrupt: null,
      optionCount: 0,
      isMonologue,
      maxStatements,
      maxInterrupts,
    });
    let seg = newSegment();

    for (let i = start; i < end; i++) {
      const trimmed = lines[i].trim();
      if (i > start && /^=(?!=)/.test(trimmed)) {
        segments.push(seg);
        seg = newSegment();
      }
      const m = trimmed.match(/^#\s*([A-Za-z_]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const value = m[2].trim();
      switch (key) {
        case "type":
          if (value.toLowerCase() === "monologue") isMonologue = true;
          else if (value.toLowerCase() === "conversation") isMonologue = false;
          break;
        case "mark":
          seg.marks.push({ line: i, raw: value });
          break;
        case "max_statements": {
          const n = parseInt(value, 10);
          if (!isNaN(n)) maxStatements = n;
          break;
        }
        case "max_interrupts": {
          const n = parseInt(value, 10);
          if (!isNaN(n)) maxInterrupts = n;
          break;
        }
        case "gap":
          if (!parseGapTag(value)) {
            findings.push({
              line: i + 1,
              severity: "warning",
              rule: "bad-gap-value",
              tag: "gap",
              message: `# gap: ${value} — expected a duration preset (very_short, short, medium, …) or seconds as a plain number (e.g. 2.5), optionally followed by "locked". No unit suffixes.`,
            });
          }
          break;
        case "goal":
          seg.goalLine = i;
          break;
        case "on_goal":
          seg.onGoal = { line: i, raw: value };
          break;
        case "on_interrupt":
          seg.onInterrupt = { line: i, raw: value };
          break;
        case "option":
          seg.optionCount++;
          break;
      }
      seg.isMonologue = isMonologue;
      seg.maxStatements = maxStatements;
      seg.maxInterrupts = maxInterrupts;
    }
    segments.push(seg);

    for (const s of segments) {
      findings.push(...checkMonologueSegment(s, knownTarget));
    }
  }
  return findings;
}

function checkMonologueSegment(
  seg: {
    marks: { line: number; raw: string }[];
    goalLine: number | null;
    onGoal: { line: number; raw: string } | null;
    onInterrupt: { line: number; raw: string } | null;
    optionCount: number;
    isMonologue: boolean;
    maxStatements: number | undefined;
    maxInterrupts: number | undefined;
  },
  knownTarget: (target: string) => boolean
): LintFinding[] {
  const findings: LintFinding[] = [];
  const { marks, goalLine, onGoal, onInterrupt, optionCount, isMonologue, maxStatements, maxInterrupts } = seg;

  {
    if (marks.length > 0 && !isMonologue) {
      findings.push({
        line: marks[0].line + 1,
        severity: "warning",
        rule: "mark-without-monologue",
        tag: "mark",
        message:
          "# mark: lines are a monologue outline, but this knot has no # type: monologue — the runtime ignores them. Add # type: monologue to the knot (it must be declared in every knot that monologues).",
      });
    }

    let fixed = 0;
    let unpinned = 0;
    for (const mark of marks) {
      const parsed = parseMarkTag(mark.raw);
      if (parsed.bracketError) {
        findings.push({
          line: mark.line + 1,
          severity: "warning",
          rule: "mark-bracket-syntax",
          tag: "mark",
          message: `# mark: trailing [...] does not parse as overrides (${parsed.bracketError}) — it stays part of the mark text. Use [words: N, statements: N, hold: N].`,
        });
      }
      if (parsed.verbatim) fixed += 1;
      else if (parsed.statements !== undefined) fixed += parsed.statements;
      else unpinned += 1;
    }
    if (marks.length > 0 && maxStatements !== undefined && fixed + unpinned > maxStatements) {
      findings.push({
        line: marks[0].line + 1,
        severity: "warning",
        rule: "monologue-plan-overflow",
        tag: "mark",
        message:
          `the outline needs at least ${fixed + unpinned} statements (${fixed} pinned/verbatim + ${unpinned} other marks) but # max_statements: is ${maxStatements} — ` +
          "the runtime grows the count so every mark plays. Raise # max_statements: or drop a mark.",
      });
    }

    if (onGoal && goalLine === null) {
      findings.push({
        line: onGoal.line + 1,
        severity: "warning",
        rule: "on-goal-without-goal",
        tag: "on_goal",
        message: "# on_goal: has no # goal: in this knot — nothing is judged, so the divert can never fire. Add # goal: <what the player must express>.",
      });
    }

    const divertTargets: { line: number; tag: string; target: string }[] = [];
    if (onGoal) {
      const d = onGoal.raw.match(/^->\s*([A-Za-z_][\w.]*)\s*$/);
      if (d) divertTargets.push({ line: onGoal.line, tag: "on_goal", target: d[1] });
    }
    if (onInterrupt) {
      const spec = classifyOnInterrupt(onInterrupt.raw);
      if (spec?.kind === "divert") divertTargets.push({ line: onInterrupt.line, tag: "on_interrupt", target: spec.knot });
      if (spec?.kind === "decide" && optionCount === 0) {
        findings.push({
          line: onInterrupt.line + 1,
          severity: "warning",
          rule: "interrupt-decide-without-options",
          tag: "on_interrupt",
          message:
            "# on_interrupt: decide has no # option: lines in this knot — every interjection falls to the acknowledge-and-resume lane. Add one # option: label, description -> knot per branch.",
        });
      }
      if (isMonologue && (maxInterrupts === undefined || maxInterrupts <= 0)) {
        findings.push({
          line: onInterrupt.line + 1,
          severity: "warning",
          rule: "interrupt-handler-without-budget",
          tag: "on_interrupt",
          message:
            "# on_interrupt: can never fire — the Interject box is hidden unless # max_interrupts: N (N > 0) is set in this knot.",
        });
      }
    }
    for (const d of divertTargets) {
      if (!knownTarget(d.target)) {
        findings.push({
          line: d.line + 1,
          severity: "warning",
          rule: "monologue-divert-unknown-knot",
          tag: d.tag,
          message: `# ${d.tag}: -> ${d.target} — no knot or stitch with that name is declared in this file; the exit would be dead at runtime.`,
        });
      }
    }
  }
  return findings;
}

/**
 * Conversation goals (Agentic Ink 1.15): `# on_reply: decide` on a
 * conversation beat judges every line the player sends against the beat's
 * `# option:` goals. Checked per SEGMENT (the lines up to the next knot or
 * stitch header) — the tag is per-beat and rides with its own beat.
 *
 * 1. No `# option:` lines beside it: nothing to listen for.
 * 2. A goal's `-> target` must name a knot/stitch that exists — it is a tag
 *    value, so Ink never checks it; a typo silently gives the ordinary reply.
 * 3. The beat is speak-once (`# max_exchanges: 0`) or a monologue: the
 *    player never sends a line there, so the goals can never be met.
 */
function checkReplyGoals(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];

  const declared = new Set<string>(["END", "DONE"]);
  for (const line of lines) {
    const decl = line.trim().match(/^(={2,}|=)(?!=)\s*(?:function\s+)?([^\s=(]+)/);
    if (decl) declared.add(decl[2]);
  }
  const knownTarget = (target: string) => target.split(".").every((part) => declared.has(part));

  interface Segment {
    onReply: number | null;
    options: { line: number; value: string }[];
    speakOnce: boolean;
    monologue: boolean;
  }
  const fresh = (): Segment => ({ onReply: null, options: [], speakOnce: false, monologue: false });
  const close = (seg: Segment) => {
    if (seg.onReply === null) return;
    if (seg.options.length === 0) {
      findings.push({
        line: seg.onReply + 1,
        severity: "warning",
        rule: "reply-decide-without-options",
        tag: "on_reply",
        message:
          "# on_reply: decide has no # option: lines beside it — there is no goal to listen for, so every line gets the ordinary reply. Add one # option: label, what the player does -> stitch per goal, on the same beat.",
      });
    }
    if (seg.speakOnce || seg.monologue) {
      findings.push({
        line: seg.onReply + 1,
        severity: "warning",
        rule: "reply-decide-without-conversation",
        tag: "on_reply",
        message: seg.monologue
          ? "# on_reply: decide is on a monologue beat — goals are judged on the lines a player sends in a conversation. For a monologue use # max_interrupts: with # on_interrupt: decide."
          : "# on_reply: decide is on a speak-once beat (# max_exchanges: 0) — the player never sends a line here, so no goal can be met. Give the beat a reply budget (# max_exchanges: 5) or move the tag to the conversation beat.",
      });
    }
    for (const opt of seg.options) {
      const target = opt.value.match(/->\s*([A-Za-z_][\w.]*)\s*$/)?.[1];
      if (target && !knownTarget(target)) {
        findings.push({
          line: opt.line + 1,
          severity: "warning",
          rule: "reply-goal-unknown-target",
          tag: "option",
          message: `# option: … -> ${target} — no knot or stitch with that name is declared in this file. The goal would be met and nothing would play; the line gets the ordinary reply instead.`,
        });
      }
    }
  };

  let seg = fresh();
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^=/.test(trimmed)) {
      close(seg);
      seg = fresh();
      continue;
    }
    const m = trimmed.match(/^#\s*([A-Za-z_]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "on_reply" && value.toLowerCase() === "decide") seg.onReply = i;
    else if (key === "option") seg.options.push({ line: i, value });
    else if (key === "max_exchanges") seg.speakOnce = value === "0";
    else if (key === "type") seg.monologue = value.toLowerCase() === "monologue";
  }
  close(seg);
  return findings;
}

/**
 * HUD tags (1.17). `# hud_cooldown: id, seconds [, message]` needs a positive
 * number of seconds and a message free of `{`, `}` and `|` (Ink tags can't
 * carry them — write the time as `[time]`). And a `# hud_cooldown:` /
 * `# hud_enable:` / `# hud_disable:` that names a button no `# hud_action:`
 * in the story ever declares can never match one — a typo that otherwise
 * only shows up as a console warning at play time.
 */
function checkHudUsage(lines: string[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const declared = new Set<string>();
  for (const raw of lines) {
    const m = /^#\s*hud_action\s*:\s*([^,]+),/.exec(raw.trim());
    if (m) declared.add(m[1].trim());
  }
  // A story that builds ids with $var$ can't be checked statically.
  const dynamic = [...declared].some((id) => id.includes("$"));

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const m = /^#\s*(hud_cooldown|hud_enable|hud_disable)\s*:\s*(.*)$/.exec(t);
    if (!m) continue;
    const tag = m[1];
    const value = m[2];

    let ids: string[];
    if (tag === "hud_cooldown") {
      const first = value.indexOf(",");
      const id = (first < 0 ? value : value.slice(0, first)).trim();
      const rest = first < 0 ? "" : value.slice(first + 1);
      const second = rest.indexOf(",");
      const seconds = (second < 0 ? rest : rest.slice(0, second)).trim();
      const message = second < 0 ? "" : rest.slice(second + 1);
      const secondsOk = /^\d+(\.\d+)?$/.test(seconds) && Number(seconds) > 0;
      if (!id || !secondsOk) {
        findings.push({
          line: i + 1,
          severity: "warning",
          rule: "hud-cooldown-bad-value",
          tag,
          message: `# hud_cooldown: needs "id, seconds" or "id, seconds, message" with seconds above zero (got "${value}"). The tag is ignored at play time.`,
        });
      } else if (/[{}|]/.test(message)) {
        findings.push({
          line: i + 1,
          severity: "warning",
          rule: "hud-cooldown-bad-value",
          tag,
          message:
            "# hud_cooldown: message can't contain `{`, `}` or `|` — Ink tags don't take them. Write the seconds left as [time], e.g. \"Back in [time]s\".",
        });
      }
      ids = id ? [id] : [];
    } else {
      ids = parseHudIdListForLint(value);
    }

    if (dynamic) continue;
    for (const id of ids) {
      if (id.includes("$") || declared.has(id)) continue;
      findings.push({
        line: i + 1,
        severity: "warning",
        rule: "hud-unknown-id",
        tag,
        message: `# ${tag}: names "${id}", but no # hud_action: in this story declares a button with that id.`,
      });
    }
  }
  return findings;
}

function parseHudIdListForLint(value: string): string[] {
  return value.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}

export function lintInkSource(source: string): LintFinding[] {
  const findings: LintFinding[] = [];
  const lines = stripComments(source);
  findings.push(...checkCharactersBlock(source, lines));
  findings.push(...checkSlotWordOwners(source, lines));
  findings.push(...checkHardcodedOutfitData(source, lines));
  findings.push(...checkOnceOnlyChoiceLoops(lines));
  findings.push(...checkFlowNameConventions(lines));
  findings.push(...checkTimerSettingsWithoutTimer(lines));
  findings.push(...checkConversationPauses(lines));
  findings.push(...checkDecideUsage(lines));
  findings.push(...checkMonologuePlanUsage(lines));
  findings.push(...checkReplyGoals(lines));
  findings.push(...checkCheckpointDeathUsage(lines));
  findings.push(...checkMediaCountUsage(lines));
  findings.push(...checkHudUsage(lines));
  findings.push(...checkTimerIdleValues(lines));
  findings.push(...checkOutfitTransitionKnots(lines));
  findings.push(...checkBlockNames(source));
  findings.push(...checkThemesBlock(source));
  findings.push(...checkWheelsBlock(source));
  const declaredThemes = new Set(Object.keys(parseThemes(source)));
  const declaredWheels = new Set(Object.keys(parseWheels(source)));

  // STORY_STAT declarations: name → kind (quoted default = text, Agentic Ink
  // 1.4). Collected up front so the arithmetic check below can see stats
  // declared after their first use. Same grammar as the preprocessor; lines
  // arrive comment-stripped.
  const storyStatDeclRe =
    /^[ \t]*STORY_STAT[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*=[ \t]*(.+?)[ \t]*$/;
  const storyStatKinds = new Map<string, "number" | "text">();
  for (const l of lines) {
    const m = l.match(storyStatDeclRe);
    if (m) storyStatKinds.set(m[1], m[2].startsWith('"') ? "text" : "number");
  }

  const reservedExternalNames = new Set([
    ...FRAMEWORK_EXTERNALS.map((e) => e.name),
    ...RESERVED_FUTURE_EXTERNALS.map((e) => e.name),
  ]);
  // Every framework-owned function name (exact collisions are preprocessor
  // hard errors — checkReservedFlowNames / checkReservedExternals — so the
  // family-prefix warning below skips them).
  const allFrameworkFunctionNames = new Set([
    ...reservedExternalNames,
    ...SLOT_EXTERNALS.map((e) => e.name),
    ...STORY_STAT_EXTERNALS.map((e) => e.name),
  ]);
  const familyPrefixFor = (name: string): string | undefined =>
    allFrameworkFunctionNames.has(name)
      ? undefined
      : RESERVED_EXTERNAL_FAMILY_PREFIXES.find((p) => name.startsWith(p));
  const frameworkResultVarNames = new Set(FRAMEWORK_RESULT_VARS.map((v) => v.name));

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineNo = idx + 1;
    if (!line.trim()) continue;

    // --- STORY_STAT declaration lines (value grammar, Agentic Ink 1.4) ---
    const statDecl = line.match(storyStatDeclRe);
    if (statDecl) {
      const [, statName, statDefault] = statDecl;
      const isText = /^"([^"]*)"$/.test(statDefault);
      const isNumber = /^-?\d+(?:\.\d+)?$/.test(statDefault);
      if (!isText && !isNumber) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "story-stat-bad-default",
          message: `STORY_STAT ${statName} = ${statDefault} — the default must be a number (counter) or one complete quoted string (persistent text, 1.4).`,
        });
      }
      if (isText && ["times_played", "times_died", "times_completed"].includes(statName)) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "story-stat-hardcoded-text",
          message: `STORY_STAT ${statName} — this is a built-in numeric counter; declaring it with a string default shadows it confusingly. Pick another name for the text stat.`,
        });
      }
      continue;
    }

    // --- ~ media_video(...) asked for something that can't be a video ---
    // The function always restricts the result to videos (1.10): an image
    // filename, or a # media_type: other than video set just before it, is a
    // contradiction the author should resolve (use media() for images).
    const videoCall = line.match(/~\s*media_video\(\s*(?:"([^"]*)")?/);
    if (videoCall) {
      const file = videoCall[1];
      const ext = file ? /\.([A-Za-z0-9]+)$/.exec(file.trim())?.[1].toLowerCase() : undefined;
      if (ext && (IMAGE_EXTENSIONS as readonly string[]).includes(ext)) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "media-video-not-video",
          message: `media_video("${file}") — .${ext} is an image, and media_video() only plays videos (${VIDEO_EXTENSIONS.join(", ")}). Use ~ media("${file}") for images, animated GIF/WebP included.`,
        });
      }
      for (let back = idx - 1; back >= 0; back--) {
        const prev = lines[back].trim();
        if (!prev.startsWith("#") && !prev.startsWith("//")) break;
        const typeTag = prev.match(/^#\s*media_type:\s*(\S+)/);
        if (typeTag && typeTag[1].toLowerCase() !== "video") {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "media-video-not-video",
            message: `# media_type: ${typeTag[1]} before ~ media_video() — media_video() always searches videos and ignores # media_type:. Drop the tag, or use ~ media() to search ${typeTag[1] === "photo" ? "photos" : "photos (and cycle both kinds)"}.`,
          });
          break;
        }
      }
    }

    // --- ~ pacing_pause(N) with N written as milliseconds ---
    // Ink time is seconds (decimals allowed). pacing_pause took milliseconds
    // before 2026-11-13, so a leftover pacing_pause(2000) now waits 33
    // minutes. No dramatic pause runs past a minute — flag it.
    for (const m of line.matchAll(/~\s*pacing_pause\(\s*(-?\d+(?:\.\d+)?)\s*\)/g)) {
      const seconds = parseFloat(m[1]);
      if (seconds > 60) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "pause-looks-like-ms",
          message: `pacing_pause(${m[1]}) waits ${m[1]} SECONDS — Ink time is seconds (decimals allowed). For ${seconds / 1000} seconds write pacing_pause(${seconds / 1000}).`,
        });
      }
    }

    // --- Arithmetic on a text STORY_STAT (would string-concatenate) ---
    const statArith = line.match(/STORY_STAT\.(increment|add)\(\s*"([^"]+)"/);
    if (statArith && storyStatKinds.get(statArith[2]) === "text") {
      findings.push({
        line: lineNo,
        severity: "warning",
        rule: "story-stat-text-arith",
        message: `STORY_STAT.${statArith[1]}("${statArith[2]}") — "${statArith[2]}" is a text stat (quoted default) and cannot be incremented. Use ~ STORY_STAT.set("${statArith[2]}", ...).`,
      });
    }

    // --- Declaration lines (VAR / CONST / LIST / EXTERNAL) ---
    const varDecl = line.match(/^[ \t]*(VAR|CONST|LIST)[ \t]+([A-Za-z_]\w*)/);
    if (varDecl) {
      const name = varDecl[2];
      const reservedPrefix =
        varDecl[1] === "VAR" ? reservedVarPrefixFor(name, frameworkResultVarNames) : undefined;
      if (reservedPrefix === "_") {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "reserved-var-prefix",
          message: `VAR ${name} — leading-underscore VARs belong to the framework (story metadata like _title, the _player_* identity VARs, _direction_<slot>); "${name}" is not one of them and a future release may define it. Drop the leading "_" to keep it yours.`,
        });
      } else if (reservedPrefix) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "reserved-var-prefix",
          message: `VAR ${name} — the "${reservedPrefix}" prefix is reserved for framework variables; a future release may define it. Rename to avoid collisions.`,
        });
      }
      if (RESERVED_IDENTIFIERS.some((id) => id.toLowerCase() === name.toLowerCase())) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "reserved-identifier",
          message: `${varDecl[1]} ${name} — "${name}" is a reserved identifier (future game primitives). Rename to avoid collisions.`,
        });
      }
      continue;
    }

    const externalDecl = line.match(/^[ \t]*EXTERNAL[ \t]+([A-Za-z_]\w*)[ \t]*\(/);
    if (externalDecl) {
      const name = externalDecl[1];
      if (
        reservedExternalNames.has(name) ||
        RESERVED_EXTERNAL_PREFIXES.some((p) => name.startsWith(p))
      ) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "reserved-external",
          message: `EXTERNAL ${name} — this name is reserved by the framework (built-in or future feature). Rename your function.`,
        });
      } else {
        const family = familyPrefixFor(name);
        if (family) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-function-prefix",
            message: `EXTERNAL ${name} — "${family}" is a framework function family: future Agentic Story functions are only ever added under these prefixes, and one named "${name}" would take over this name. Rename it (e.g. "my_${name}").`,
          });
        }
      }
      continue;
    }

    // --- Ink function definitions under a framework family prefix ---
    // (Exact framework/reserved names and the game_ prefix are hard errors
    // in the preprocessor — checkReservedFlowNames.)
    const fnDecl = line.match(/^[ \t]*={2,}[ \t]*function[ \t]+([A-Za-z_]\w*)/);
    if (fnDecl) {
      const family = familyPrefixFor(fnDecl[1]);
      if (family) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "reserved-function-prefix",
          message: `function ${fnDecl[1]} — "${family}" is a framework function family: future Agentic Story functions are only ever added under these prefixes, and a built-in named "${fnDecl[1]}" would silently replace your function (Ink treats a same-named function as the built-in's fallback). Rename it (e.g. "my_${fnDecl[1]}").`,
        });
      }
    }

    // --- Tag segments ---
    for (const segment of extractTagSegments(line)) {
      const trimmed = segment.trim();
      if (!trimmed) continue;
      const colonIndex = trimmed.indexOf(":");
      const key = (colonIndex === -1 ? trimmed : trimmed.slice(0, colonIndex))
        .trim()
        .toLowerCase();
      let value = colonIndex === -1 ? "" : trimmed.slice(colonIndex + 1).trim();
      // On a choice line, a tag inside the bracket (`* [Go # wheel_slot: right]`)
      // carries the closing `]` (and any suffix text) into this raw segment;
      // inkjs excludes it from the choice tag, so the lint must too.
      if (/^\s*[*+]/.test(line) && value.includes("]")) {
        value = value.slice(0, value.indexOf("]")).trim();
      }
      if (!key || !/^[a-z_]\w*$/.test(key)) continue; // not tag-shaped (e.g. prose after an escaped #)
      // Author-private namespace: `# x_<anything>:` never becomes a framework
      // tag, so it is never "unknown" — the runtime ignores it.
      if (key.startsWith(AUTHOR_TAG_PREFIX)) continue;

      const entry = getTagEntry(key);
      if (!entry) {
        if (RESERVED_TAG_NAMES.includes(key)) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-tag",
            tag: key,
            message: `# ${key}: — this tag name is reserved for a future feature; it does nothing today. For a note of your own, start the tag with ${AUTHOR_TAG_PREFIX} (# ${AUTHOR_TAG_PREFIX}${key}:).`,
          });
        } else if (RESERVED_TAG_PREFIXES.some((p) => key.startsWith(p))) {
          // A typo of a built tag also lands here (# media_tranistion:), so
          // keep the nearest-name hint.
          const hint = nearestKnownTag(key);
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-tag",
            tag: key,
            message: `# ${key}: — the "${RESERVED_TAG_PREFIXES.find((p) => key.startsWith(p))}" tag namespace is reserved for a future feature; this tag does nothing today.${hint ? ` Did you mean # ${hint}:?` : ""}`,
          });
        } else if (!isKnownTag(key)) {
          const hint = nearestKnownTag(key);
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "unknown-tag",
            tag: key,
            message: `# ${key}: — not a recognized tag; it will be ignored.${hint ? ` Did you mean # ${hint}:?` : ""}`,
          });
        }
        continue;
      }
      if (entry.internal) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "unknown-tag",
          tag: key,
          message: `# ${key}: — internal accumulator key; authors write the non-underscore form.`,
        });
        continue;
      }
      if (entry.status === "reserved") {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "reserved-tag",
          tag: key,
          message: `# ${key}: — recognized but not built in this version; it does nothing today. The name and grammar are reserved for a future release.`,
        });
        continue;
      }
      // # theme: names must match a THEMES block declaration. The value is a
      // literal name — # theme: is NOT $var$-expandable, so anything not
      // declared (including a $var$) warns. Runtime keeps the current theme.
      if (key === "theme" && !declaredThemes.has(value)) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "undeclared-theme",
          tag: key,
          message:
            declaredThemes.size === 0
              ? `# theme: ${value} — no /* THEMES: */ block declares any themes in this story. The tag is ignored.`
              : `# theme: ${value} — not a declared theme. Declared: ${[...declaredThemes].join(", ")}. The tag is ignored (the current theme keeps).`,
        });
        continue;
      }
      // # wheel: names must match a WHEELS block declaration — same literal-
      // name rule as # theme:. An EMPTY value is exempt: it is the documented
      // reset to the zero-effort auto default.
      if (key === "wheel" && value !== "" && !declaredWheels.has(value)) {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "undeclared-wheel",
          tag: key,
          message:
            declaredWheels.size === 0
              ? `# wheel: ${value} — no /* WHEELS: */ block declares any wheel presets in this story. The tag is ignored (bare # wheel: resets to the auto default).`
              : `# wheel: ${value} — not a declared wheel preset. Declared: ${[...declaredWheels].join(", ")}. The tag is ignored (the current preset keeps).`,
        });
        continue;
      }
      // # wheel_slot: only attaches on a choice line, and only from INSIDE
      // the bracket or on bare choice text — a tag after `]` silently fails
      // to attach in inkjs (verified against the vendored engine).
      if (key === "wheel_slot") {
        const isChoiceLine = /^\s*[*+]/.test(line);
        if (!isChoiceLine) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "wheel-slot-misplaced",
            tag: key,
            message: `# wheel_slot: ${value} — this tag pins an Ink CHOICE to a wheel position and does nothing on a content line. Put it on a choice line: \`* [Get in # wheel_slot: right]\`.`,
          });
          continue;
        }
        const bracketClose = line.lastIndexOf("]");
        const tagIndex = line.indexOf("wheel_slot");
        if (bracketClose !== -1 && tagIndex > bracketClose) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "wheel-slot-misplaced",
            tag: key,
            message: `# wheel_slot: ${value} — a tag AFTER the choice bracket \`]\` does not attach to the choice (it lands in the chosen branch's content instead). Move it inside the bracket: \`* [Get in # wheel_slot: right]\`.`,
          });
          continue;
        }
      }
      checkTagValue(key, value, entry, lineNo, findings);
    }
  }

  return findings;
}
