/**
 * Ink Preprocessor
 *
 * Transforms Agentic Story Ink extensions into standard Ink syntax
 * before compilation.
 *
 * Features:
 * - Character slot system: CHARACTERS block parsing (block comment format)
 * - External function injection: standing(), willing(), stat(), etc.
 * - character.property expansion: sarah.standing -> sarah_standing
 */

import type { StyleMap, SizeKeyword, SpeedKeyword, FontKeyword } from "./textMarkup";
import type { RawThemeMap } from "./theme";
import type { RawWheelMap } from "./wheel";
import {
  PLAYER_OWNER,
  SLOT_WORD_EXTERNAL,
  parseSlotWordKey,
  suggestSlotWordKey,
} from "./pronounForms";
// NOTE: inkTagRegistry re-exports this module's FRAMEWORK_EXTERNALS /
// FRAMEWORK_RESULT_VARS, so this import is circular. It is safe because both
// modules only READ the other's bindings inside function bodies, never during
// module evaluation (see the module-rules note in inkTagRegistry.ts).
import {
  RESERVED_FUTURE_EXTERNALS,
  RESERVED_EXTERNAL_PREFIXES,
  SLOT_VARS,
} from "./inkTagRegistry";

/**
 * Character slot definition from CHARACTERS block
 */
export interface CharacterSlotDefinition {
  /** The slot id (`guide:`) — what every tag refers to, and the folder name
   *  of the character the app generates from the block. */
  name: string;
  /** The block's `name:` key — the display name of the generated character
   *  (slot id when absent). Named `displayName` here because `name` is the
   *  slot id. */
  displayName?: string;
  description?: string;
  default?: string;
  tags?: string[];
  /** Personality of the character the app generates from this slot into
   *  `stories/{story}/characters/{slot}/` (`description` is the fallback). */
  personality?: string;
  /** LLM temperature for the generated character */
  temperature?: number;
  /** Pronouns for LLM guidance AND story text (e.g., "she/her", "he/him",
   *  "they/them", or five forms "xe/xem/xyr/xyrs/xemself") — pronounForms.ts */
  pronouns?: string;
  /** `{slot.first_name}` of the generated character (1.14). */
  firstName?: string;
  /** `{slot.last_name}` of the generated character (1.14). */
  lastName?: string;
  /**
   * Casting intent (launcher only): "story" = the story's recommended cast
   * (its own well-defined character), "player" = meant for the player's own
   * characters. Absent means "player".
   */
  cast?: SlotCastIntent;
  /** Hide this slot behind the launcher's spoiler gate. */
  secret?: boolean;
  /**
   * What a character needs to fit this slot, normalized so every implied
   * lower level is present (transitions ⇒ staged_outfit ⇒ outfit), in
   * SLOT_REQUIREMENT_LEVELS order. Steers the launcher picker only — play
   * still degrades gracefully for a character that lacks them.
   */
  requires?: SlotRequirement[];
  /** Minimum series length a character's staged outfit needs. */
  minStages?: number;
}

export type SlotCastIntent = "story" | "player";

/** Slot requirement levels, lowest first; each implies the ones before it. */
export const SLOT_REQUIREMENT_LEVELS = ["outfit", "staged_outfit", "transitions"] as const;
export type SlotRequirement = (typeof SLOT_REQUIREMENT_LEVELS)[number];

/** Every key the CHARACTERS block understands (lint flags anything else). */
export const CHARACTER_SLOT_KEYS = [
  "description",
  "default",
  "name",
  "tags",
  "personality",
  "temperature",
  "pronouns",
  "first_name",
  "last_name",
  "cast",
  "secret",
  "requires",
  "min_stages",
] as const;

/** A CHARACTERS-block line the parser ignored or couldn't use. */
export interface CharacterSlotIssue {
  /** 1-based line in the author's source. */
  line: number;
  slot: string;
  key: string;
  kind: "unknown-key" | "bad-value";
  message: string;
}

/**
 * A block of lines the preprocessor inserted into the source. `start` is the
 * 0-based line index of the block's first line IN THE FINAL (preprocessed)
 * source; `count` is how many lines it spans. Everything else the
 * preprocessor does is line-count-preserving (extracted blocks are blanked,
 * not removed), so these regions are the complete compiled→author line map.
 */
export interface InjectedRegion {
  start: number;
  count: number;
  /**
   * The block is generated code that belongs to the author line directly
   * above it (the second statement of a `~ STORY_STAT.set(...)` rewrite). A
   * message on such a line maps to that author line instead of to "inside
   * the framework preamble".
   */
  continuesAuthorLine?: boolean;
}

export interface PreprocessResult {
  /** Transformed Ink source */
  source: string;
  /** Variables that were auto-generated */
  injectedVariables: string[];
  /** Characters detected in the story */
  characters: string[];
  /** Character slot definitions from CHARACTERS block */
  characterSlots: CharacterSlotDefinition[];
  /** Custom text styles declared in the STYLES block (unresolved — call
   *  resolveStyleMap() before use; built-ins are added there). */
  textStyles: StyleMap;
  /** Named themes declared in the THEMES block (raw — call resolveThemeMap()
   *  from theme.ts before use; values are validated there). */
  themes: RawThemeMap;
  /** Named wheel presets declared in the WHEELS block (raw — call
   *  resolveWheelMap() from wheel.ts before use; values are validated there). */
  wheels: RawWheelMap;
  /** Names of STORY_STAT declarations found (Phase A persistence) */
  storyStats: string[];
  /** Declared kind per STORY_STAT (Agentic Ink 1.4: quoted default = "text") */
  storyStatKinds: Record<string, "number" | "text">;
  /** Any preprocessing warnings */
  warnings: string[];
  /** Hard preprocessing errors that must abort compilation (e.g. a story
   *  declaring a reserved framework EXTERNAL). */
  errors: string[];
  /** Injected line blocks, for mapping compile-error line numbers back to the
   *  author's file (see mapCompiledLineToAuthor). */
  injectedRegions: InjectedRegion[];
  /** Framework functions added after 2.0 that stand down in this story
   *  because it defines a function, knot or stitch of the same name. The
   *  engine must not bind a handler to these names. */
  yieldedExternals: string[];
}

/**
 * Map a 1-based line number in the preprocessed source back to the author's
 * file. Returns the author line, or null when the line falls INSIDE an
 * injected block (the error is about framework-injected code, not a line the
 * author can look up).
 */
export function mapCompiledLineToAuthor(
  compiledLine: number,
  regions: InjectedRegion[]
): number | null {
  let offset = 0;
  // The compiled line just above a block that continues an author line.
  let continuedFrom: number | null = null;
  for (const r of regions) {
    const firstLine = r.start + 1; // 1-based
    const lastLine = r.start + r.count;
    if (compiledLine > lastLine) {
      offset += r.count;
    } else if (compiledLine >= firstLine) {
      if (!r.continuesAuthorLine) return null; // inside an injected block
      continuedFrom = r.start; // 1-based number of the line above the block
    }
  }
  return (continuedFrom ?? compiledLine) - offset;
}

/**
 * Character properties accessible via dot notation.
 * Maps to flat variable names: character.property -> character_property
 */
const CHARACTER_PROPERTIES = [
  // Relationship axes (Know / Feel / Do)
  "standing", // how they FEEL about you (-100..100)
  "willing", // how much they'll DO for you (-100..100)
  // Meta
  "familiar", // interaction count (KNOW)
];

/**
 * External functions injected for the character slot system (when the story
 * has a CHARACTERS block). Framework-owned like FRAMEWORK_EXTERNALS.
 */
export const SLOT_EXTERNALS: ReadonlyArray<{ name: string; signature: string }> = [
  { name: "standing", signature: "standing(character)" },
  { name: "willing", signature: "willing(character)" },
  { name: "familiar", signature: "familiar(character)" },
  { name: "stat", signature: "stat(character, stat_name)" },
];

const SLOT_EXTERNAL_DECLARATIONS =
  "\n// === Character slot external functions (auto-injected) ===\n" +
  SLOT_EXTERNALS.map((e) => `EXTERNAL ${e.signature}`).join("\n") +
  "\n// === End character slot externals ===\n";

/**
 * External functions injected for the STORY_STAT (Phase A) system (the
 * `STORY_STAT.x(...)` dotted forms compile to these).
 */
export const STORY_STAT_EXTERNALS: ReadonlyArray<{ name: string; signature: string }> = [
  { name: "story_stat_set", signature: "story_stat_set(name, value)" },
  { name: "story_stat_increment", signature: "story_stat_increment(name, by)" },
  { name: "story_stat_unlock", signature: "story_stat_unlock(name)" },
  { name: "story_stat_has", signature: "story_stat_has(name)" },
];

const STORY_STAT_EXTERNAL_DECLARATIONS =
  "\n// === Story stat external functions (auto-injected) ===\n" +
  STORY_STAT_EXTERNALS.map((e) => `EXTERNAL ${e.signature}`).join("\n") +
  "\n// === End story stat externals ===\n";

/**
 * Framework external functions bound by the engine at runtime (see the
 * registerAsyncHandler / bindExternalFunction calls in StoryPlayer.svelte).
 * These are auto-injected so stories don't need a boilerplate EXTERNAL block to
 * use the ~ media()/~ timer_*()/~ qte_*() etc. function forms.
 *
 * These names are RESERVED. A story must NOT declare them itself — the engine
 * owns the binding. If an author writes `EXTERNAL media(source)`, the
 * preprocessor reports a clear error (see checkReservedExternals) rather than
 * silently dropping their declaration, which would otherwise bind their call to
 * the framework handler and produce behaviour they didn't intend.
 */
export interface FrameworkExternal {
  name: string;
  signature: string;
  /**
   * The Agentic Ink version that ADDED this function after the 2.0 baseline
   * ("2.1", …). REQUIRED on every function that was neither built nor
   * reserved at 2.0, and absent on all others.
   *
   * A function with `since` stands down in any story that defines a function,
   * knot or stitch of the same name (see `yieldedExternalNames`): that story
   * was written before the function existed and cannot be calling it, so the
   * story's own name wins and nothing is injected or bound. This is what lets
   * the function list grow without breaking a story that already used the
   * name. A 2.0 name (no `since`) is a hard error to reuse instead.
   */
  since?: string;
}

export const FRAMEWORK_EXTERNALS: ReadonlyArray<FrameworkExternal> = [
  { name: "media", signature: "media(source)" },
  // Agentic Ink 1.10: media() restricted to videos (= # media_type: video).
  { name: "media_video", signature: "media_video(source)" },
  { name: "clear_media", signature: "clear_media()" },
  { name: "hud_route", signature: "hud_route(target)" },
  { name: "timer_cancel", signature: "timer_cancel()" },
  { name: "timer_pause", signature: "timer_pause()" },
  { name: "timer_resume", signature: "timer_resume()" },
  { name: "timer_stop", signature: "timer_stop()" },
  { name: "metronome_set_bpm", signature: "metronome_set_bpm(bpm)" },
  { name: "metronome_stop", signature: "metronome_stop()" },
  { name: "pacing_pause", signature: "pacing_pause(seconds)" },
  { name: "pacing_speed", signature: "pacing_speed(speed)" },
  { name: "qte_prompt", signature: "qte_prompt(action, duration, fail)" },
  { name: "qte_sequence", signature: "qte_sequence(buttons, duration, fail)" },
  { name: "qte_mash", signature: "qte_mash(button, target, duration, fail)" },
  { name: "qte_choice", signature: "qte_choice(options, duration, fail)" },
  { name: "dialogue_text", signature: "dialogue_text(prompt)" },
  { name: "media_next", signature: "media_next()" },
  { name: "media_prev", signature: "media_prev()" },
  { name: "media_random", signature: "media_random()" },
  // Screen effects (Agentic Ink 1.1). One-shot, fire-and-forget: they resolve
  // immediately, they do not hold the story for the effect's duration.
  // Durations are MILLISECONDS (function-arg grammar rule).
  { name: "screen_shake", signature: "screen_shake(intensity, duration_ms)" },
  { name: "screen_flash", signature: "screen_flash(color, duration_ms)" },
];

/**
 * Framework RESULT variables the engine writes at runtime (media resolution, QTE
 * outcomes, the media playlist cursor, scoring). Auto-declared so a story can
 * read e.g. `{last_media_description}` or `$last_media_filename$` without a
 * boilerplate VAR block.
 *
 * Unlike reserved EXTERNALs, redeclaring one of these is NOT an error: the
 * injector skips any name the author already declared, so existing stories that
 * still carry a manual `VAR last_media_path = ""` block keep compiling. `default`
 * is the literal Ink initializer (string, number, or boolean).
 */
export const FRAMEWORK_RESULT_VARS: ReadonlyArray<{ name: string; default: string }> = [
  // Media resolution results (set by resolveAndApplyMedia)
  { name: "last_media_path", default: '""' },
  { name: "last_media_filename", default: '""' },
  { name: "last_media_description", default: '""' },
  { name: "last_media_confidence", default: "0" },
  { name: "last_media_was_generated", default: "false" },
  { name: "last_media_candidates", default: '""' },
  { name: "last_media_reasoning", default: '""' },
  { name: "last_media_source", default: '"none"' },
  { name: "last_media_score_source", default: '"none"' },
  // Media playlist cursor (set by media_next/media_prev and each search)
  { name: "media_playlist_index", default: "0" },
  { name: "media_playlist_count", default: "0" },
  // QTE outcomes
  { name: "qte_success", default: "false" },
  { name: "qte_result", default: '""' },
  { name: "qte_attempts_used", default: "0" },
  { name: "qte_presses", default: "0" },
  // Scoring
  { name: "last_score_change", default: "0" },
  { name: "total_score", default: "0" },
];

interface StoryStatDeclaration {
  name: string;
  default: string;
  /** Quoted default = "text" (Agentic Ink 1.4); anything else = "number". */
  kind: "number" | "text";
}

/**
 * Extract STORY_STAT declarations from the source, strip those lines, and
 * return both the parsed list and the cleaned source.
 *
 * Authors write:
 *   STORY_STAT times_completed = 0
 *   STORY_STAT greatest_fear = ""     (quoted default = persistent text, 1.4)
 *
 * The mirror VAR `_story_stat_<name>` is what the engine actually compiles
 * against; the STORY_STAT line itself is removed.
 */
function extractStoryStatDeclarations(
  source: string,
  warnings: string[]
): {
  declarations: StoryStatDeclaration[];
  source: string;
} {
  const declRe = /^[ \t]*STORY_STAT[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*=[ \t]*(.+?)[ \t]*$/gm;
  const declarations: StoryStatDeclaration[] = [];
  let match: RegExpExecArray | null;
  while ((match = declRe.exec(source)) !== null) {
    const def = match[2];
    const kind = def.startsWith('"') ? "text" : "number";
    // Extraction runs before comment masking, so the captured default may
    // carry a trailing `// note` — a text default must be one complete string
    // literal, optionally followed by a comment (Ink strips it at compile).
    if (kind === "text" && !/^"([^"]*)"[ \t]*(\/\/.*)?$/.test(def)) {
      warnings.push(
        `STORY_STAT ${match[1]} has a malformed string default (${def}). ` +
          `Use one complete quoted string, e.g. STORY_STAT ${match[1]} = ""`
      );
    }
    declarations.push({ name: match[1], default: def, kind });
  }
  const cleaned = source.replace(declRe, "");
  return { declarations, source: cleaned };
}

/**
 * Render the mirror-VAR block for STORY_STAT declarations.
 *
 * Each declaration becomes `VAR _story_stat_<name> = <default>`. The mirror is
 * what every conditional in the Ink reads (so it has to exist at compile time);
 * StoryPlayer syncs the live value from disk at session start.
 */
function generateStoryStatMirrorVars(decls: StoryStatDeclaration[]): string {
  if (decls.length === 0) return "";
  const lines = decls.map((d) => `VAR _story_stat_${d.name} = ${d.default}`).join("\n");
  return `\n// === Story stat mirror variables (auto-injected) ===\n${lines}\n// === End story stat mirror variables ===\n`;
}

/**
 * Rewrite all STORY_STAT.<x> call/access syntax in the source.
 *
 * Order matters: call forms (.set/.increment/.add/.unlock/.has/.get) must run
 * before the bare-access fallback, otherwise the bare-access regex would
 * consume the method names.
 *
 * (c)/(d)/(e) only fire on `~` lines because the rewrite produces multiple
 * statements; a non-`~` context (e.g. inside `{...}`) couldn't accept that
 * shape. Such usages are flagged as warnings.
 */
function rewriteStoryStatCalls(
  source: string,
  declaredKinds: Map<string, "number" | "text">,
  warnings: string[],
  /**
   * Receives the 0-based index, in the RETURNED source, of every line this
   * rewrite added (the second statement of a `~ STORY_STAT.set/increment/add`
   * pair), in ascending order. The caller records them in the line map;
   * without that every later compile message is one line off per rewrite.
   */
  addedLines?: number[]
): string {
  // `//` comment text must neither be rewritten nor produce undeclared-stat
  // warnings — doc comments legitimately mention STORY_STAT.<name> (e.g. the
  // _showcase feature notes write "STORY_STAT.x"). Mask each line's comment
  // tail before the regex passes and restore it afterwards. Masking is
  // per-line, so line counts (and the injected-region line mapping) are
  // untouched. Known limits: a `//` inside quoted prose masks the rest of
  // that line (STORY_STAT after a URL on the same line won't rewrite), and
  // `/* */` block comments are not masked — the CHARACTERS/STYLES blocks are
  // extracted before this runs, and stray block comments are rare enough
  // that the (harmless) rewrite inside them is acceptable.
  const maskedComments: string[] = [];
  let out = source
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("//");
      if (idx === -1) return line;
      const slot = maskedComments.push(line.slice(idx)) - 1;
      return `${line.slice(0, idx)}\u0000C${slot}\u0000`;
    })
    .join("\n");
  const restoreComments = (text: string): string =>
    text.replace(/\u0000C(\d+)\u0000/g, (_m, i) => maskedComments[Number(i)]);

  // (a) STORY_STAT.unlock("X")
  out = out.replace(
    /STORY_STAT\.unlock\(\s*("([^"]+)")\s*\)/g,
    (_m, quoted) => `story_stat_unlock(${quoted})`
  );

  // (b) STORY_STAT.has("X")
  out = out.replace(
    /STORY_STAT\.has\(\s*("([^"]+)")\s*\)/g,
    (_m, quoted) => `story_stat_has(${quoted})`
  );

  const validateName = (kind: string, name: string) => {
    if (!declaredKinds.has(name)) {
      warnings.push(
        `STORY_STAT.${kind}("${name}") references undeclared stat. ` +
          `Add 'STORY_STAT ${name} = 0' (or appropriate default) at the top of the file.`
      );
    }
  };

  // (c) ~ STORY_STAT.set("X", expr) — line-based rewrite to two statements.
  // (d) ~ STORY_STAT.increment("X")
  // (e) ~ STORY_STAT.add("X", expr)
  // A masked trailing comment may follow the call — carry it onto the second
  // generated line so `~ STORY_STAT.increment("x") // note` works.
  const tildeLineRe = /^([ \t]*)~([ \t]*)STORY_STAT\.(set|increment|add)\(\s*"([^"]+)"\s*(?:,\s*(.+?)\s*)?\)\s*(\u0000C\d+\u0000)?\s*$/gm;
  out = out.replace(tildeLineRe, (_m, indent, gap, method, name, expr, maskedTrail, offset: number, whole: string) => {
    validateName(method, name);
    if (addedLines) {
      // Matches arrive in source order, so each earlier one has already
      // pushed the lines below it down by one.
      let originalLine = 0;
      for (let i = 0; i < offset; i++) if (whole.charCodeAt(i) === 10) originalLine++;
      addedLines.push(originalLine + 1 + addedLines.length);
    }
    const mirror = `_story_stat_${name}`;
    const trail = maskedTrail ? ` ${maskedTrail}` : "";
    if (method === "set") {
      const value = expr ?? "0";
      return (
        `${indent}~${gap}${mirror} = ${value}\n` +
        `${indent}~${gap}story_stat_set("${name}", ${mirror})${trail}`
      );
    }
    // Arithmetic on a text stat would string-concatenate the mirror ("fear"+1
    // → "fear1" in Ink). Warn, keep the 2-line shape for line accounting, and
    // leave the mirror untouched; the runtime handler no-ops the call too.
    if ((method === "increment" || method === "add") && declaredKinds.get(name) === "text") {
      warnings.push(
        `STORY_STAT.${method}("${name}") — this stat was declared with a string ` +
          `default and cannot be incremented. Use ~ STORY_STAT.set("${name}", ...).`
      );
      return (
        `${indent}~${gap}${mirror} = ${mirror}\n` +
        `${indent}~${gap}story_stat_increment("${name}", 1)${trail}`
      );
    }
    if (method === "increment") {
      return (
        `${indent}~${gap}${mirror} = ${mirror} + 1\n` +
        `${indent}~${gap}story_stat_increment("${name}", 1)${trail}`
      );
    }
    // method === "add"
    const value = expr ?? "1";
    // Ink parses a parenthesized lone identifier `(item_price)` as a LIST
    // literal ("Could not find list definition that contains item…"), so a
    // bare variable (or STORY_STAT.x, rewritten to one below) goes unwrapped.
    // Anything else keeps the parens for precedence.
    const operand = /^[A-Za-z_][\w.]*$/.test(value) ? value : `(${value})`;
    return (
      `${indent}~${gap}${mirror} = ${mirror} + ${operand}\n` +
      `${indent}~${gap}story_stat_increment("${name}", ${value})${trail}`
    );
  });

  // Warn on .set/.increment/.add appearing outside a `~` line — anything
  // left over after the line-based pass.
  const stragglerRe = /STORY_STAT\.(set|increment|add)\(/g;
  let stragglerMatch: RegExpExecArray | null;
  while ((stragglerMatch = stragglerRe.exec(out)) !== null) {
    warnings.push(
      `STORY_STAT.${stragglerMatch[1]}(...) must appear on its own '~' line. ` +
        `It has side effects and cannot be used inside an expression.`
    );
  }

  // (f) STORY_STAT.get("X")
  out = out.replace(/STORY_STAT\.get\(\s*"([^"]+)"\s*\)/g, (_m, name) => {
    validateName("get", name);
    return `_story_stat_${name}`;
  });

  // (g) Bare property access: STORY_STAT.<name> — must run last.
  // Reserved method names are excluded so a leftover method call (already
  // warned on by the straggler pass) isn't rewritten into a stale-looking
  // `_story_stat_unlock` VAR reference. Comment mentions never reach here —
  // they were masked at the top of this function.
  const reservedMethods = new Set(["set", "increment", "add", "unlock", "has", "get"]);
  out = out.replace(/STORY_STAT\.([a-zA-Z_][a-zA-Z0-9_]*)/g, (full, name) => {
    if (reservedMethods.has(name)) return full;
    validateName("<access>", name);
    return `_story_stat_${name}`;
  });

  return restoreComments(out);
}

/**
 * Extract CHARACTERS block from Ink source
 *
 * Format:
 * /*
 * CHARACTERS:
 *   vendor:
 *     description: A street vendor
 *     default: sarah
 *     tags: urban, merchant
 * * /
 *
 * Returns the slot definitions and the source with the block removed.
 */
/**
 * Replacement callback that swaps a matched multi-line block for the same
 * number of empty lines, so removals never shift author line numbers.
 */
function blankLines(match: string): string {
  return match.replace(/[^\n]+/g, "");
}

function extractCharactersBlock(source: string): {
  slots: CharacterSlotDefinition[];
  issues: CharacterSlotIssue[];
  source: string;
  found: boolean;
} {
  // Match CHARACTERS block comment (multiline)
  const blockRegex = /\/\*\s*\nCHARACTERS:\s*\n([\s\S]*?)\*\//;
  const match = source.match(blockRegex);

  if (!match) {
    return { slots: [], issues: [], source, found: false };
  }

  const yamlContent = match[1];
  const slots: CharacterSlotDefinition[] = [];
  const issues: CharacterSlotIssue[] = [];
  // 1-based source line of the block body's first line.
  const bodyStartLine =
    source.slice(0, (match.index ?? 0) + match[0].indexOf(yamlContent)).split("\n").length;

  // Simple YAML-like parsing (indent-based)
  // This is intentionally simple - not a full YAML parser
  const lines = yamlContent.split("\n");
  let currentSlot: CharacterSlotDefinition | null = null;

  for (const [index, line] of lines.entries()) {
    // Skip empty lines
    if (!line.trim()) continue;
    const lineNo = bodyStartLine + index;

    // Slot name (2 spaces indent): "  vendor:"
    const slotMatch = line.match(/^  (\w+):\s*$/);
    if (slotMatch) {
      if (currentSlot) {
        slots.push(currentSlot);
      }
      currentSlot = { name: slotMatch[1] };
      continue;
    }

    // Property (4 spaces indent): "    description: A street vendor"
    const propMatch = line.match(/^    (\w+):\s*(.+)$/);
    if (propMatch && currentSlot) {
      const [, key, value] = propMatch;
      if (key === "description") {
        currentSlot.description = value.trim();
      } else if (key === "default") {
        currentSlot.default = value.trim();
      } else if (key === "name") {
        currentSlot.displayName = value.trim();
      } else if (key === "tags") {
        currentSlot.tags = value.split(",").map((t) => t.trim());
      } else if (key === "personality") {
        currentSlot.personality = value.trim();
      } else if (key === "temperature") {
        const temp = parseFloat(value.trim());
        if (!isNaN(temp)) {
          currentSlot.temperature = temp;
        }
      } else if (key === "pronouns") {
        currentSlot.pronouns = value.trim();
      } else if (key === "first_name") {
        currentSlot.firstName = value.trim();
      } else if (key === "last_name") {
        currentSlot.lastName = value.trim();
      } else {
        const problem = applySlotCastingKey(currentSlot, key, value.trim());
        if (problem) {
          issues.push({ line: lineNo, slot: currentSlot.name, key, ...problem });
        }
      }
    }
  }

  // Don't forget the last slot
  if (currentSlot) {
    slots.push(currentSlot);
  }

  // Remove the CHARACTERS block from source
  // Blank the block instead of removing it so line numbers are preserved
  // (compile-error mapping relies on injections being the only line shifts).
  const cleanedSource = source.replace(blockRegex, blankLines);

  return { slots, issues, source: cleanedSource, found: true };
}

/**
 * Apply one of the launcher casting keys (cast / secret / requires /
 * min_stages) to a slot. Returns the problem when the key is unknown or its
 * value unusable — the key is then ignored (warn-and-play).
 */
function applySlotCastingKey(
  slot: CharacterSlotDefinition,
  key: string,
  value: string
): Pick<CharacterSlotIssue, "kind" | "message"> | null {
  switch (key) {
    case "cast": {
      const intent = value.toLowerCase();
      if (intent !== "story" && intent !== "player") {
        return { kind: "bad-value", message: `cast: expects story or player, got "${value}"` };
      }
      slot.cast = intent;
      return null;
    }
    case "secret": {
      const flag = value.toLowerCase();
      if (flag !== "true" && flag !== "false") {
        return { kind: "bad-value", message: `secret: expects true or false, got "${value}"` };
      }
      slot.secret = flag === "true";
      return null;
    }
    case "requires": {
      const wanted = value.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
      const unknown = wanted.filter(
        (part) => !(SLOT_REQUIREMENT_LEVELS as readonly string[]).includes(part)
      );
      const highest = Math.max(
        -1,
        ...wanted.map((part) => (SLOT_REQUIREMENT_LEVELS as readonly string[]).indexOf(part))
      );
      raiseSlotRequirement(slot, highest);
      return unknown.length > 0
        ? {
            kind: "bad-value",
            message: `requires: unknown requirement ${unknown.map((u) => `"${u}"`).join(", ")} (expected ${SLOT_REQUIREMENT_LEVELS.join(", ")})`,
          }
        : null;
    }
    case "min_stages": {
      const stages = Number(value);
      if (!Number.isInteger(stages) || stages < 1) {
        return { kind: "bad-value", message: `min_stages: expects a whole number ≥ 1, got "${value}"` };
      }
      slot.minStages = stages;
      // A single stage is just "has an outfit"; two or more means a series.
      raiseSlotRequirement(slot, stages >= 2 ? 1 : 0);
      return null;
    }
    default:
      return { kind: "unknown-key", message: `unknown CHARACTERS key "${key}" on slot "${slot.name}"` };
  }
}

/** Raise a slot's requirements to at least `level` (index into SLOT_REQUIREMENT_LEVELS). */
function raiseSlotRequirement(slot: CharacterSlotDefinition, level: number): void {
  const current = slot.requires ? slot.requires.length - 1 : -1;
  const top = Math.max(current, level);
  if (top >= 0) slot.requires = SLOT_REQUIREMENT_LEVELS.slice(0, top + 1);
}

/**
 * Parse the character slot definitions from raw Ink source without
 * preprocessing the rest of the file. Used by the launcher to render
 * a per-slot character picker before the story is compiled.
 */
export function parseCharacterSlots(source: string): CharacterSlotDefinition[] {
  return extractCharactersBlock(source).slots;
}

/** CHARACTERS-block lines the parser ignored (unknown keys, bad values) — for lint. */
export function characterSlotIssues(source: string): CharacterSlotIssue[] {
  return extractCharactersBlock(source).issues;
}

/**
 * Extract the STYLES block from Ink source (declared custom text styles).
 *
 * Format (a block comment — Ink ignores it; we strip it for tidiness):
 * /*
 * STYLES:
 *   ghost:
 *     color: 88ccff      # hex without '#'
 *     italic: true
 *     float: true
 * * /
 *
 * Built-in voices (yell/whisper/key) are NOT declared here — they ship in
 * textMarkup.ts. Declaring a reserved name re-skins it (handled by
 * resolveStyleMap). Values are stored raw; resolveStyleMap validates them.
 */
function extractStylesBlock(source: string): {
  styles: StyleMap;
  source: string;
  found: boolean;
} {
  const blockRegex = /\/\*\s*\nSTYLES:\s*\n([\s\S]*?)\*\//;
  const match = source.match(blockRegex);

  if (!match) {
    return { styles: {}, source, found: false };
  }

  const styles: StyleMap = {};
  const lines = match[1].split("\n");
  let currentName: string | null = null;

  for (const raw of lines) {
    // Strip inline `# comments` (no style value contains '#' — hex omits it).
    const line = raw.replace(/#.*$/, "");
    if (!line.trim()) continue;

    // Style name (2-space indent): "  ghost:"
    const nameMatch = line.match(/^  (\w+):\s*$/);
    if (nameMatch) {
      currentName = nameMatch[1];
      styles[currentName] = {};
      continue;
    }

    // Property (4-space indent): "    color: 88ccff"
    const propMatch = line.match(/^    (\w+):\s*(.+)$/);
    if (propMatch && currentName) {
      const [, key, valueRaw] = propMatch;
      const value = valueRaw.trim();
      const st = styles[currentName];
      switch (key) {
        case "color": st.color = value; break;
        case "size": st.size = value as SizeKeyword; break;
        case "speed": st.speed = value as SpeedKeyword; break;
        case "font": st.font = value as FontKeyword; break;
        case "bold": st.bold = value === "true"; break;
        case "italic": st.italic = value === "true"; break;
        case "strikethrough": st.strikethrough = value === "true"; break;
        case "float": st.float = value === "true"; break;
      }
    }
  }

  // Blanked (not removed) to preserve line numbers — see extractCharactersBlock.
  return { styles, source: source.replace(blockRegex, blankLines), found: true };
}

/**
 * Parse declared custom styles from raw Ink source without full preprocessing.
 * (Built-ins are added at use time via resolveStyleMap.)
 */
export function parseTextStyles(source: string): StyleMap {
  return extractStylesBlock(source).styles;
}

/**
 * Extract the THEMES block from Ink source (named story themes, Agentic Ink
 * 1.1 — applied with the `# theme: name` tag).
 *
 * Format (a block comment, same pattern as STYLES:):
 * /*
 * THEMES:
 *   saloon:
 *     text_box_background: 3c2814   # hex without '#'
 *     text_box_opacity: 0.85
 *     text_box_border: borders/western_frame.png
 *     font_family: serif
 *     font_color: f4e4c1
 *     speaker_label_style: banner
 *     background_pattern: textures/saloon_wood.jpg
 *     background_color: 1a0f08
 *     background_border: borders/wanted_poster.png
 * * /
 *
 * Values are stored raw; theme.ts resolveThemeMap() validates them
 * (warn-and-play — invalid properties drop, the theme still applies).
 */
function extractThemesBlock(source: string): {
  themes: RawThemeMap;
  source: string;
  found: boolean;
} {
  const blockRegex = /\/\*\s*\nTHEMES:\s*\n([\s\S]*?)\*\//;
  const match = source.match(blockRegex);

  if (!match) {
    return { themes: {}, source, found: false };
  }

  const themes: RawThemeMap = {};
  const lines = match[1].split("\n");
  let currentName: string | null = null;

  for (const raw of lines) {
    // Strip inline `# comments` (no theme value contains '#' — hex omits it).
    const line = raw.replace(/#.*$/, "");
    if (!line.trim()) continue;

    // Theme name (2-space indent): "  saloon:"
    const nameMatch = line.match(/^  (\w+):\s*$/);
    if (nameMatch) {
      currentName = nameMatch[1];
      themes[currentName] = {};
      continue;
    }

    // Property (4-space indent): "    font_family: serif"
    const propMatch = line.match(/^    (\w+):\s*(.+)$/);
    if (propMatch && currentName) {
      themes[currentName][propMatch[1]] = propMatch[2].trim();
    }
  }

  // Blanked (not removed) to preserve line numbers — see extractCharactersBlock.
  return { themes, source: source.replace(blockRegex, blankLines), found: true };
}

/**
 * Parse declared themes from raw Ink source without full preprocessing.
 * (Validation happens at use time via theme.ts resolveThemeMap.)
 */
export function parseThemes(source: string): RawThemeMap {
  return extractThemesBlock(source).themes;
}

/**
 * Extract the WHEELS block from Ink source (named dialogue-wheel presets,
 * Agentic Ink 1.2 — applied with the `# wheel: name` tag; overridable
 * per-beat with inline `wheel_*` tags).
 *
 * Format (a block comment, same pattern as THEMES:):
 * /*
 * WHEELS:
 *   interrogate:
 *     x: Back off, Press           # x-axis poles: LEFT pole, RIGHT pole
 *     y: Hostile, Sympathetic      # y-axis poles: BOTTOM pole, TOP pole
 *     up: "Take your time."        # quoted → said verbatim
 *     down: press them harder      # unquoted → LLM hint, player's voice
 *     mood: tense
 *     topics: the alibi, the missing knife
 *     options: 6
 * * /
 *
 * Values are stored raw; wheel.ts resolveWheelMap() validates them
 * (warn-and-play — invalid properties drop, the preset still applies).
 * NOTE: inline `#` starts a comment inside the block, so position lines
 * cannot contain `#` (same restriction as THEMES/STYLES).
 */
function extractWheelsBlock(source: string): {
  wheels: RawWheelMap;
  source: string;
  found: boolean;
} {
  const blockRegex = /\/\*\s*\nWHEELS:\s*\n([\s\S]*?)\*\//;
  const match = source.match(blockRegex);

  if (!match) {
    return { wheels: {}, source, found: false };
  }

  const wheels: RawWheelMap = {};
  const lines = match[1].split("\n");
  let currentName: string | null = null;

  for (const raw of lines) {
    // Strip inline `# comments` (documented: wheel values cannot contain '#').
    const line = raw.replace(/#.*$/, "");
    if (!line.trim()) continue;

    // Preset name (2-space indent): "  interrogate:"
    const nameMatch = line.match(/^  (\w+):\s*$/);
    if (nameMatch) {
      currentName = nameMatch[1];
      wheels[currentName] = {};
      continue;
    }

    // Property (4-space indent): "    x: Back off, Press"
    const propMatch = line.match(/^    (\w+):\s*(.+?)\s*$/);
    if (propMatch && currentName) {
      wheels[currentName][propMatch[1]] = propMatch[2];
    }
  }

  // Blanked (not removed) to preserve line numbers — see extractCharactersBlock.
  return { wheels, source: source.replace(blockRegex, blankLines), found: true };
}

/**
 * Parse declared wheel presets from raw Ink source without full
 * preprocessing. (Validation happens at use time via wheel.ts resolveWheelMap.)
 */
export function parseWheels(source: string): RawWheelMap {
  return extractWheelsBlock(source).wheels;
}

/**
 * The framework VAR that persists the active theme name inside the Ink state
 * (injected only when a THEMES block exists). StoryPlayer writes it when a
 * `# theme:` tag applies, so the sticky-global theme rides every engine state
 * snapshot — a restored session reapplies it instead of replaying the tag.
 * Lives under the reserved `_agentic_` VAR prefix (never author-declared).
 */
export const THEME_STATE_VAR = "_agentic_theme";

/**
 * The framework VAR that persists the active wheel-preset name inside the Ink
 * state (injected only when a WHEELS block exists). StoryPlayer writes it
 * when a `# wheel:` tag applies, so the sticky-global preset rides every
 * engine state snapshot — a restored session reapplies it instead of
 * replaying the tag. Empty string = the zero-effort auto default.
 * Lives under the reserved `_agentic_` VAR prefix (never author-declared).
 */
export const WHEEL_STATE_VAR = "_agentic_wheel";

/**
 * Generate slot variable declarations
 *
 * For each slot, creates:
 *   VAR vendor                = "vendor"   (slot identity, used by externals)
 *   VAR vendor_name           = ""         (display name, set when bound)
 *   VAR vendor_outfit         = ""         (current outfit id)
 *   VAR vendor_outfit_label   = ""         (current outfit/index prompt)
 *   VAR vendor_outfit_folder  = ""         (resolved folder path)
 *   VAR vendor_outfit_index   = 1          (1-based; 1 for plain or first tier)
 *   VAR vendor_outfit_count   = 1          (1 for plain, N for series)
 *   VAR vendor_outfit_at_start = true
 *   VAR vendor_outfit_at_end   = true      (true for plain; index === count)
 *   VAR vendor_outfit_has_transition = false  (a transition into the NEXT
 *                                     state exists in the YAML AND has images)
 *   VAR vendor_request_outcome = ""    (# outfit_request: verdict — exact|substitute|unresolved; # outfit_menu: always writes exact)
 *   VAR vendor_request_outfit  = ""    (chosen outfit id, "" on none)
 *   VAR vendor_request_label   = ""    (chosen outfit's short human-facing label)
 *   VAR vendor_request_reason  = ""    (one-line rationale, voiced on a substitute)
 *   VAR vendor_request_desc    = ""    (chosen outfit's `fits` text, falling back
 *                                     to its prompt — 1.6, for confirmation beats)
 *
 * StoryPlayer fills in real values once the character is bound to the slot.
 * Indexes are 1-based everywhere; there is no _max variable because it would
 * always equal _count.
 */
function generateSlotVariables(slots: CharacterSlotDefinition[]): string {
  if (slots.length === 0) return "";

  // Derived from the frozen SLOT_VARS registry list (injected rows only —
  // the opt-in rows are write-if-declared and never injected).
  const injected = SLOT_VARS.filter((v) => v.kind === "injected");
  const declarations = slots
    .flatMap((slot) =>
      injected.map(
        (v) =>
          `VAR ${slot.name}${v.suffix} = ${v.default === "slot-name" ? `"${slot.name}"` : v.default}`,
      ),
    )
    .join("\n");

  return `\n// === Character slot variables (auto-injected) ===\n${declarations}\n// === End slot variables ===\n`;
}

/**
 * Extract character names from the first # characters: tag, plus the
 * _compatible_characters VAR. Any further # characters: tags are not read.
 */
function extractCharacters(source: string): string[] {
  const characters: string[] = [];

  // Match # characters: tag
  // Format: # characters: detective, suspect, witness
  const charTagMatch = source.match(/#\s*characters:\s*([^\n]+)/i);
  if (charTagMatch) {
    const charList = charTagMatch[1];
    characters.push(
      ...charList
        .split(",")
        .map((c) => c.trim().toLowerCase())
        .filter((c) => c.length > 0)
    );
  }

  // Also check _compatible_characters VAR for story-level hints
  const compatMatch = source.match(
    /VAR\s+_compatible_characters\s*=\s*"([^"]+)"/
  );
  if (compatMatch) {
    const compatList = compatMatch[1];
    for (const char of compatList.split(",").map((c) => c.trim().toLowerCase())) {
      if (char && !characters.includes(char)) {
        characters.push(char);
      }
    }
  }

  return characters;
}

/**
 * Preprocess Ink source for Agentic Story extensions
 *
 * Features:
 * 1. Extract CHARACTERS block comment and parse slot definitions
 * 2. Inject EXTERNAL declarations for standing(), willing(), stat(), etc.
 * 3. Inject slot variables (VAR vendor = "vendor")
 * 4. Expand character.property -> character_property syntax
 *
 * @param source Raw Ink source code
 * @param explicitCharacters Optional list of character IDs (overrides detection)
 */
export function preprocessInk(
  source: string,
  explicitCharacters?: string[]
): PreprocessResult {
  const warnings: string[] = [];
  const errors: string[] = [];
  let processed = source;
  const injectedVars: string[] = [];
  // Every line block the preprocessor inserts, in final-source coordinates —
  // the compiled→author line map for compile-error rewriting.
  const injectedRegions: InjectedRegion[] = [];

  // Step 0: Check author EXTERNAL declarations (identical framework signature
  // → dedup warning; arity mismatch or reserved future/prefix name → hard
  // error) and the reserved PERSIST keyword, then auto-inject the framework
  // declarations the story doesn't already have. Done before any other
  // injection so the scan only sees author declarations. (Reserved VAR
  // prefixes and identifiers WARN instead — that lives in inkLint.ts, which
  // runs on every load.)
  const externalCheck = checkReservedExternals(processed);
  errors.push(...externalCheck.errors);
  warnings.push(...externalCheck.warnings);
  errors.push(...checkReservedFlowNames(processed));
  errors.push(...checkPersistKeyword(processed));
  errors.push(...checkCharacterKeyword(processed));
  // Functions added after 2.0 stand down where the story owns the name.
  const yielded = yieldedExternalNames(processed);
  for (const [name, { line, kind }] of yielded) {
    warnings.push(
      `line ${line}: your ${kind} "${name}" has the same name as the built-in ` +
        `function ${name}(), which was added in a later version. Your ${kind} is ` +
        `used and the built-in is not available in this story. Rename the ` +
        `${kind} if you want to call the built-in.`
    );
  }
  const yieldedExternals = [...yielded.keys()];
  processed = injectFrameworkExternals(processed, injectedRegions);

  // Step 1: Extract CHARACTERS block
  const { slots, source: sourceWithoutBlock, found: hasCharactersBlock } =
    extractCharactersBlock(processed);

  if (hasCharactersBlock) {
    processed = sourceWithoutBlock;
    console.log(
      `[inkPreprocessor] Found CHARACTERS block with ${slots.length} slots:`,
      slots.map((s) => s.name)
    );
  }

  // Step 1f: Names and pronouns in story text (1.14). `player` is the
  // player's owner name, so no slot may take it. Unknown keys are hard errors
  // (author coordinates — checked on the raw source); printable forms are
  // rewritten into the internal SLOT_WORD_EXTERNAL call.
  const slotNames = slots.map((s) => s.name);
  if (slotNames.includes(PLAYER_OWNER)) {
    errors.push(
      `CHARACTERS block: a slot can't be named "${PLAYER_OWNER}" — {${PLAYER_OWNER}.she}-style ` +
        `keys print the player's pronouns. Rename the slot (e.g. "hero").`
    );
  }
  errors.push(...checkSlotWordKeys(source, slotNames));
  const slotWords = rewriteSlotWords(processed, slotNames);
  processed = slotWords.source;
  if (slotWords.count > 0) {
    processed = injectAtTop(processed, SLOT_WORD_EXTERNAL_DECLARATION, injectedRegions);
  }

  // Step 1c: Extract STYLES block (declared custom text styles). Stripped so
  // the comment never reaches Ink; built-ins are added later by resolveStyleMap.
  const { styles: textStyles, source: sourceWithoutStyles, found: hasStylesBlock } =
    extractStylesBlock(processed);
  if (hasStylesBlock) {
    processed = sourceWithoutStyles;
    console.log(
      `[inkPreprocessor] Found STYLES block with ${Object.keys(textStyles).length} custom styles:`,
      Object.keys(textStyles)
    );
  }

  // Step 1d: Extract THEMES block (named story themes, Agentic Ink 1.1).
  // Stripped so the comment never reaches Ink; theme.ts validates at use time.
  const { themes, source: sourceWithoutThemes, found: hasThemesBlock } =
    extractThemesBlock(processed);
  if (hasThemesBlock) {
    processed = sourceWithoutThemes;
    console.log(
      `[inkPreprocessor] Found THEMES block with ${Object.keys(themes).length} themes:`,
      Object.keys(themes)
    );
  }

  // Step 1e: Extract WHEELS block (named wheel presets, Agentic Ink 1.2).
  // Stripped so the comment never reaches Ink; wheel.ts validates at use time.
  const { wheels, source: sourceWithoutWheels, found: hasWheelsBlock } =
    extractWheelsBlock(processed);
  if (hasWheelsBlock) {
    processed = sourceWithoutWheels;
    console.log(
      `[inkPreprocessor] Found WHEELS block with ${Object.keys(wheels).length} presets:`,
      Object.keys(wheels)
    );
  }

  // Step 1b: Extract STORY_STAT declarations (Phase A persistence).
  // Done early so the STORY_STAT lines never reach the Ink compiler.
  const { declarations: storyStatDecls, source: sourceWithoutStoryStats } =
    extractStoryStatDeclarations(processed, warnings);
  processed = sourceWithoutStoryStats;
  const storyStatNames = storyStatDecls.map((d) => d.name);
  const storyStatKinds: Record<string, "number" | "text"> = {};
  for (const d of storyStatDecls) storyStatKinds[d.name] = d.kind;
  if (storyStatDecls.length > 0) {
    console.log(
      `[inkPreprocessor] Found ${storyStatDecls.length} STORY_STAT declarations:`,
      storyStatNames
    );
  }

  // Step 2: Inject external function declarations (if we have slots)
  if (slots.length > 0) {
    processed = injectAtTop(processed, SLOT_EXTERNAL_DECLARATIONS, injectedRegions);
  }

  // Step 2b: Inject STORY_STAT externals (only if any STORY_STAT was declared)
  if (storyStatDecls.length > 0) {
    processed = injectAtTop(processed, STORY_STAT_EXTERNAL_DECLARATIONS, injectedRegions);
  }

  // Step 3: Inject slot variables
  if (slots.length > 0) {
    const slotVars = generateSlotVariables(slots);
    processed = injectAfterExternals(processed, slotVars, injectedRegions);
  }

  // Step 3b: Inject STORY_STAT mirror VARs and rewrite STORY_STAT.<x> syntax.
  if (storyStatDecls.length > 0) {
    processed = injectAfterExternals(
      processed,
      generateStoryStatMirrorVars(storyStatDecls),
      injectedRegions
    );
    const statCallLines: number[] = [];
    processed = rewriteStoryStatCalls(
      processed,
      new Map(Object.entries(storyStatKinds)),
      warnings,
      statCallLines
    );
    // Each `~ STORY_STAT.set/increment/add` became two statements. Record the
    // added line so compile messages below it keep the author's line number;
    // a message ON it points at the author's own line.
    for (const index of statCallLines) {
      recordInsertion(injectedRegions, index, 1, true);
    }
  }

  // Step 3e: Inject the theme-persistence VAR when themes are declared, so
  // the active theme name rides the Ink state across save/restore. Skip when
  // (illegally) author-declared — the reserved-prefix lint already warns.
  if (hasThemesBlock && !declaredVarNames(processed).has(THEME_STATE_VAR)) {
    processed = injectAfterExternals(
      processed,
      `\n// === Theme persistence variable (auto-injected) ===\nVAR ${THEME_STATE_VAR} = ""\n// === End theme persistence variable ===\n`,
      injectedRegions
    );
  }

  // Step 3f: Same for the wheel-preset persistence VAR (Agentic Ink 1.2).
  if (hasWheelsBlock && !declaredVarNames(processed).has(WHEEL_STATE_VAR)) {
    processed = injectAfterExternals(
      processed,
      `\n// === Wheel persistence variable (auto-injected) ===\nVAR ${WHEEL_STATE_VAR} = ""\n// === End wheel persistence variable ===\n`,
      injectedRegions
    );
  }

  // Step 3c: Auto-declare framework result variables (last_media_*, qte_*,
  // media playlist cursor, score) so stories read them without boilerplate.
  // Skip-if-declared keeps existing manual VAR blocks compiling.
  processed = injectFrameworkResultVars(processed, injectedRegions);

  // Step 3d: Stamp each # outfit_transition knot with its skip target — the
  // knot's final unconditional divert — as an internal # _transition_exit: tag.
  // Baked into the compiled story (unlike preprocessor metadata), so the skip
  // works across save/load and JSON export. Append-only: line counts and the
  // compile-error map are untouched.
  processed = injectTransitionExits(processed, warnings);

  // Get characters from source or explicit list (legacy character.property support)
  const detectedChars = extractCharacters(source);
  const characters = explicitCharacters ?? detectedChars;

  // Also add slot names to characters list (for property expansion)
  for (const slot of slots) {
    if (!characters.includes(slot.name)) {
      characters.push(slot.name);
    }
  }

  if (characters.length === 0 && slots.length === 0) {
    // Nothing declared: infer the cast from *.property patterns
    const inferredChars = inferCharactersFromUsage(source);
    if (inferredChars.length > 0) {
      characters.push(...inferredChars);
      warnings.push(
        `Inferred characters from usage: ${inferredChars.join(", ")}. ` +
          `Consider adding '# characters: ${inferredChars.join(", ")}' to your story.`
      );
    }
  }

  // Step 4: Expand character.property -> character_property (legacy support)
  for (const char of characters) {
    for (const prop of CHARACTER_PROPERTIES) {
      // Match word boundary + character.property + word boundary
      // Handles: { char.prop, char.prop>, char.prop<, char.prop==, etc.
      const dotPattern = new RegExp(`\\b${char}\\.${prop}\\b`, "g");
      const varName = `${char}_${prop}`;

      if (dotPattern.test(processed)) {
        processed = processed.replace(dotPattern, varName);

        if (!injectedVars.includes(varName)) {
          injectedVars.push(varName);
        }
      }
    }
  }

  // Inject VAR declarations for expanded properties
  if (injectedVars.length > 0) {
    processed = injectVariableDeclarations(processed, injectedVars, injectedRegions);
  }

  injectedRegions.sort((a, b) => a.start - b.start);

  return {
    source: processed,
    injectedVariables: injectedVars,
    characters,
    characterSlots: slots,
    textStyles,
    themes,
    wheels,
    storyStats: storyStatNames,
    storyStatKinds,
    warnings,
    errors,
    injectedRegions,
    yieldedExternals,
  };
}

/**
 * Collect the names of every EXTERNAL function declared in the source.
 * Matches lines like `EXTERNAL media(source)` (leading whitespace allowed).
 */
function declaredExternalNames(source: string): Set<string> {
  const names = new Set<string>();
  const re = /^[ \t]*EXTERNAL[ \t]+([A-Za-z_]\w*)[ \t]*\(/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    names.add(match[1]);
  }
  return names;
}

/** Argument count of an `EXTERNAL name(a, b)` / `name(a, b)` signature string. */
function signatureArity(argList: string): number {
  const inner = argList.trim();
  if (inner === "") return 0;
  return inner.split(",").length;
}

/** Collect declared EXTERNALs with their arity (first declaration wins). */
function declaredExternalsWithArity(source: string): Map<string, number> {
  const out = new Map<string, number>();
  const re = /^[ \t]*EXTERNAL[ \t]+([A-Za-z_]\w*)[ \t]*\(([^)]*)\)/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    if (!out.has(match[1])) out.set(match[1], signatureArity(match[2]));
  }
  return out;
}

/**
 * Check author-declared EXTERNALs against reserved names.
 *
 * Framework functions get TOLERANT DEDUP: a manual declaration with the
 * identical arity is redundant but harmless — the injector already skips
 * declared names — so it warns and plays (stories written against a plain
 * Ink toolchain keep working when opened here). An arity mismatch stays a
 * hard error: the binding would misfire at runtime. RESERVED_FUTURE_EXTERNALS
 * and reserved prefixes (`game_*`) are always hard errors — nothing exists to
 * dedup against, and the names are frozen 1.0 public API.
 */
function checkReservedExternals(source: string): {
  errors: string[];
  warnings: string[];
} {
  const declared = declaredExternalsWithArity(source);
  const errors: string[] = [];
  const warnings: string[] = [];
  const futureNames = new Set(RESERVED_FUTURE_EXTERNALS.map((e) => e.name));
  for (const [name, arity] of declared) {
    const framework = FRAMEWORK_EXTERNALS.find((e) => e.name === name);
    if (framework) {
      const expectedArity = signatureArity(
        framework.signature.replace(/^[^(]*\(/, "").replace(/\)\s*$/, "")
      );
      if (arity === expectedArity) {
        warnings.push(
          `"EXTERNAL ${name}(...)" is unnecessary — ${name} is a built-in ` +
            `Agentic Story function and is provided automatically. The ` +
            `declaration matches the built-in signature, so it is accepted; ` +
            `you can delete the line.`
        );
      } else {
        errors.push(
          `"EXTERNAL ${name}(...)" declares ${arity} argument${arity === 1 ? "" : "s"}, ` +
            `but the built-in Agentic Story function is "${framework.signature}". ` +
            `Remove the declaration (it is provided automatically), or rename ` +
            `your function to something else.`
        );
      }
    } else if (name === SLOT_WORD_EXTERNAL) {
      errors.push(
        `You cannot declare "${name}" as an external function — it is internal ` +
          `to Agentic Story (it prints {slot.she}-style names and pronouns). ` +
          `Rename your function to something else.`
      );
    } else if (futureNames.has(name)) {
      errors.push(
        `You cannot declare "${name}" as an external function — the name is ` +
          `reserved for a future version of Agentic Story. Rename your ` +
          `function to something else.`
      );
    } else {
      const prefix = RESERVED_EXTERNAL_PREFIXES.find((p) => name.startsWith(p));
      if (prefix) {
        errors.push(
          `You cannot declare "${name}" as an external function — the ` +
            `"${prefix}*" name prefix is reserved for future Agentic Story ` +
            `features. Rename your function to something else.`
        );
      }
    }
  }
  return { errors, warnings };
}

// ---------------------------------------------------------------------------
// Names and pronouns in story text (Agentic Ink 1.14) — `{vendor.she}`,
// `{vendor.first_name}`, `{player.them}`. The key list and resolution live in
// pronounForms.ts; here we only recognize the brace form and rewrite it into
// a call of the internal SLOT_WORD_EXTERNAL, which InkEngine binds.
// ---------------------------------------------------------------------------

const SLOT_WORD_BRACE_RE = /\{\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\}/g;

const SLOT_WORD_EXTERNAL_DECLARATION =
  "\n// === Names and pronouns in story text (auto-injected) ===\n" +
  `EXTERNAL ${SLOT_WORD_EXTERNAL}(owner, key)\n` +
  "// === End names and pronouns ===\n";

const NAMES_AND_PRONOUNS_DOC = "authoring-kit/docs/reference/concepts/names-and-pronouns.md";

/** Is `{owner.key}` a name/pronoun key this story can print? */
function isSlotWord(owner: string, key: string, slotNames: ReadonlySet<string>): boolean {
  const parsed = parseSlotWordKey(key);
  if (!parsed) return false;
  if (owner === PLAYER_OWNER) return parsed.kind === "pronoun";
  return slotNames.has(owner);
}

/**
 * Author-coordinate errors for `{slot.key}` forms that can't print:
 * an unknown key on a cast slot (`{vendor.shee}`, `{vendor.name}`), or a
 * name key on the player (`{player.first_name}` — use `{_player_name}`).
 * `{slot.standing}` / `willing` / `familiar` are the stat dot form, not
 * errors. An unknown key on `player` is left to Ink (it may be a
 * `player.stitch` read count in a story with a `player` knot).
 */
export function checkSlotWordKeys(source: string, slotNames: readonly string[]): string[] {
  const errors: string[] = [];
  const slots = new Set(slotNames);
  const lines = commentBlankedLines(source);
  for (let idx = 0; idx < lines.length; idx++) {
    for (const m of lines[idx].matchAll(SLOT_WORD_BRACE_RE)) {
      const [form, owner, key] = m;
      const lineNo = idx + 1;
      const parsed = parseSlotWordKey(key);
      if (owner === PLAYER_OWNER) {
        if (parsed?.kind === "name") {
          errors.push(
            `line ${lineNo}: ${form} — the player has no ${key}. Print the ` +
              `player's name with {_player_name}; {player.<pronoun>} keys work ` +
              `(${NAMES_AND_PRONOUNS_DOC}).`
          );
        }
        continue;
      }
      if (!slots.has(owner) || parsed) continue;
      if ((CHARACTER_PROPERTIES as readonly string[]).includes(key)) continue;
      const suggestion = suggestSlotWordKey(key);
      errors.push(
        `line ${lineNo}: ${form} — "${key}" is not a name or pronoun key.` +
          (suggestion ? ` Did you mean {${owner}.${suggestion}}?` : "") +
          ` Keys: first_name, last_name, or any pronoun (she, he, they, her, him, ` +
          `them, his, hers, their, theirs, herself, …), Capitalized at a sentence ` +
          `start. {${owner}} prints the full name. (${NAMES_AND_PRONOUNS_DOC})`
      );
    }
  }
  return errors;
}

/**
 * Rewrite every printable `{owner.key}` into
 * `{_agentic_slot_word("owner", "key")}`. Line comments are left alone (the
 * code part of each line is rewritten). Line counts never change.
 */
export function rewriteSlotWords(
  source: string,
  slotNames: readonly string[]
): { source: string; count: number } {
  const slots = new Set(slotNames);
  let count = 0;
  const out = source.split("\n").map((line) => {
    const cut = line.indexOf("//");
    const code = cut === -1 ? line : line.slice(0, cut);
    const rest = cut === -1 ? "" : line.slice(cut);
    const rewritten = code.replace(SLOT_WORD_BRACE_RE, (form, owner: string, key: string) => {
      if (!isSlotWord(owner, key, slots)) return form;
      count++;
      return `{${SLOT_WORD_EXTERNAL}("${owner}", "${key}")}`;
    });
    return rewritten + rest;
  });
  return { source: out.join("\n"), count };
}

/** Does the source use `{player.<pronoun>}` (a story may have no other extension)? */
function usesPlayerSlotWords(source: string): boolean {
  for (const m of source.matchAll(SLOT_WORD_BRACE_RE)) {
    if (m[1] === PLAYER_OWNER && parseSlotWordKey(m[2])?.kind === "pronoun") return true;
  }
  return false;
}

/**
 * Every framework-owned function name an author flow (function, knot,
 * stitch) must not reuse: the always-injected FRAMEWORK_EXTERNALS, the
 * conditionally injected slot + STORY_STAT externals, and the
 * RESERVED_FUTURE_EXTERNALS.
 */
function frameworkFunctionNames(): Map<string, "builtin" | "reserved"> {
  const names = new Map<string, "builtin" | "reserved">();
  for (const e of FRAMEWORK_EXTERNALS) {
    // A function added after 2.0 yields to the story's own name instead.
    if (!e.since) names.set(e.name, "builtin");
  }
  for (const e of SLOT_EXTERNALS) names.set(e.name, "builtin");
  for (const e of STORY_STAT_EXTERNALS) names.set(e.name, "builtin");
  for (const e of RESERVED_FUTURE_EXTERNALS) names.set(e.name, "reserved");
  names.set(SLOT_WORD_EXTERNAL, "builtin");
  return names;
}

/** The name a `=== knot ===`, `= stitch` or `=== function f ===` line defines. */
function flowNameOnLine(line: string): { name: string; kind: "function" | "knot" | "stitch" } | null {
  const fn = line.match(/^[ \t]*={2,}[ \t]*function[ \t]+([A-Za-z_]\w*)/);
  if (fn) return { name: fn[1], kind: "function" };
  const flow =
    line.match(/^[ \t]*(={2,})[ \t]*([A-Za-z_]\w*)/) ??
    line.match(/^[ \t]*(=)(?!=)[ \t]*([A-Za-z_]\w*)/);
  if (!flow || flow[2] === "function") return null;
  return { name: flow[2], kind: flow[1].length >= 2 ? "knot" : "stitch" };
}

/**
 * The framework functions that stand down in this story: every function
 * added after 2.0 (`since` set) whose name the story itself defines as a
 * function, knot or stitch. They are not injected and not bound, so the
 * story keeps working exactly as it did before the function existed.
 * Returned with the line of the story's own definition, for the warning.
 */
export function yieldedExternalNames(
  source: string,
  externals: ReadonlyArray<FrameworkExternal> = FRAMEWORK_EXTERNALS
): Map<string, { line: number; kind: "function" | "knot" | "stitch" }> {
  const out = new Map<string, { line: number; kind: "function" | "knot" | "stitch" }>();
  const added = new Set(externals.filter((e) => e.since).map((e) => e.name));
  if (added.size === 0) return out;
  const lines = commentBlankedLines(source);
  for (let idx = 0; idx < lines.length; idx++) {
    const flow = flowNameOnLine(lines[idx]);
    if (flow && added.has(flow.name) && !out.has(flow.name)) {
      out.set(flow.name, { line: idx + 1, kind: flow.kind });
    }
  }
  return out;
}

/**
 * The EXTERNAL declarations to inject: every framework function the author
 * has not declared and that does not stand down in this story.
 */
export function frameworkExternalsToInject(
  source: string,
  externals: ReadonlyArray<FrameworkExternal> = FRAMEWORK_EXTERNALS
): FrameworkExternal[] {
  const declared = declaredExternalNames(source);
  const yielded = yieldedExternalNames(source, externals);
  return externals.filter((e) => !declared.has(e.name) && !yielded.has(e.name));
}

/**
 * Author flows (`=== function f ===`, knots, stitches) whose NAME collides
 * with a framework function (2026-10-11, pre-2.0 namespace pass). Hard
 * errors, same severity as a reserved EXTERNAL declaration:
 *
 * - a FUNCTION with a framework/reserved name: Ink treats `EXTERNAL f` +
 *   `function f` as "external with an Ink fallback", so the moment the
 *   framework binds f (today for built-ins, at implementation time for
 *   reserved names) the author's function is silently replaced. Same for
 *   any function under the reserved `game_` external prefix.
 * - a KNOT or STITCH with a framework/reserved name: once the EXTERNAL is
 *   injected, Ink resolves diverts and calls to the wrong target and fails
 *   with an opaque compile error ("media must be called as a function").
 *
 * Author functions under the framework FAMILY prefixes (`media_`, `audio_`,
 * …) only warn — that is the lint rule `reserved-function-prefix`.
 *
 * Only 2.0 names are errors. A function added later (`since` set) is never
 * an error to reuse: it stands down in that story (`yieldedExternalNames`).
 * Line numbers are author coordinates (this runs on the raw source).
 */
export function checkReservedFlowNames(source: string): string[] {
  const errors: string[] = [];
  const reserved = frameworkFunctionNames();
  const lines = commentBlankedLines(source);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineNo = idx + 1;
    const fn = line.match(/^[ \t]*={2,}[ \t]*function[ \t]+([A-Za-z_]\w*)/);
    if (fn) {
      const name = fn[1];
      const kind = reserved.get(name);
      if (kind === "builtin") {
        errors.push(
          `line ${lineNo}: "function ${name}" — ${name} is a built-in Agentic Story ` +
            `function. Ink treats a function with a built-in's name as a fallback, ` +
            `so the built-in would silently replace yours at runtime. Rename your function.`
        );
      } else if (kind === "reserved") {
        errors.push(
          `line ${lineNo}: "function ${name}" — ${name} is reserved for a future ` +
            `version of Agentic Story; once it ships, the built-in would silently ` +
            `replace your function. Rename your function.`
        );
      } else {
        const prefix = RESERVED_EXTERNAL_PREFIXES.find((p) => name.startsWith(p));
        if (prefix) {
          errors.push(
            `line ${lineNo}: "function ${name}" — the "${prefix}*" function name ` +
              `prefix is reserved for future Agentic Story features. Rename your function.`
          );
        }
      }
      continue;
    }
    const flow =
      line.match(/^[ \t]*(={2,})[ \t]*([A-Za-z_]\w*)/) ??
      line.match(/^[ \t]*(=)(?!=)[ \t]*([A-Za-z_]\w*)/);
    if (!flow || flow[2] === "function") continue;
    const name = flow[2];
    const kind = reserved.get(name);
    if (!kind) continue;
    const what = flow[1].length >= 2 ? "Knot" : "Stitch";
    errors.push(
      kind === "builtin"
        ? `line ${lineNo}: ${what} "${name}" has the same name as the built-in ` +
            `Agentic Story function ${name}() — Ink can't tell them apart, so diverts ` +
            `and calls resolve to the wrong one. Rename the ${what.toLowerCase()}.`
        : `line ${lineNo}: ${what} "${name}" has the same name as the reserved ` +
            `Agentic Story function ${name}() — once it ships, this story would stop ` +
            `compiling. Rename the ${what.toLowerCase()}.`
    );
  }
  return errors;
}

/**
 * Reject the PERSIST line-keyword. `PERSIST VAR` was dropped (2026-09-23) and
 * will never be implemented; the keyword stays reserved so it is always a
 * hard error. A clear error here beats the opaque Ink compile error the raw
 * line would produce, and points at what covers the need.
 */
function checkPersistKeyword(source: string): string[] {
  const errors: string[] = [];
  const re = /^[ \t]*PERSIST\b.*$/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    errors.push(
      `"${match[0].trim()}" — PERSIST is not supported. Remove it; for state ` +
        `that must survive sessions, use character stats (custom stats in the ` +
        `character TOML), STORY_STAT (numbers, or quoted text), or a ` +
        `story-owned character.`
    );
  }
  return errors;
}

/**
 * Reject `CHARACTER name = "Display Name"` declaration lines.
 *
 * Only the `/* CHARACTERS: * /` block declares slots. The keyword form is not
 * Ink syntax and is not preprocessor syntax, so it silently falls through to
 * the compiler as PLAIN PROSE — it prints verbatim at story start, and the
 * name it "declares" never becomes a slot. Every downstream resolver then
 * degrades quietly: `# speaker: <name>` finds no slot and falls back to the
 * prop character, `resolveSlotSpeakerName` hands the raw name to memory
 * compaction (so the character's own past lines read as a THIRD PARTY, and
 * the character starts addressing the player by that name), and
 * `getCharacterStoreId` returns null so memory writes land in the story store
 * instead of the character's. Erroring here is the only cheap signal.
 *
 * Matches the assignment form only, so the `CHARACTERS:` block header (no
 * word boundary after `CHARACTER`) and prose starting with the word can't
 * false-positive.
 */
function checkCharacterKeyword(source: string): string[] {
  const errors: string[] = [];
  const re = /^[ \t]*CHARACTER[ \t]+(\w+)[ \t]*=.*$/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    errors.push(
      `"${match[0].trim()}" — \`CHARACTER x = "..."\` is not supported and ` +
        `would print as prose at story start. Declare the slot in the ` +
        `/* CHARACTERS: */ block instead:\n` +
        `  /*\n  CHARACTERS:\n    ${match[1]}:\n      description: ...\n` +
        `      default: <character_id>\n  */\n` +
        `The block auto-injects VAR ${match[1]} (the display name, rebound to ` +
        `whoever the player casts), so {${match[1]}} in prose follows the swap.`
    );
  }
  return errors;
}

/**
 * Reject `//` inside a double-quoted string literal.
 *
 * Ink's lexer treats `//` as the start of a line comment EVERYWHERE, including
 * inside a string. So `VAR _llm_url = "https://huggingface.co/..."` loses its
 * closing quote and the compiler reports the opaque
 * `Expected close quote for string expression but saw end of line` — pointing
 * at a line the author sees nothing wrong with. Catching it here turns that
 * into a message that names the actual fix (drop the scheme).
 *
 * The scan mirrors Ink's own precedence: block comments are skipped, and the
 * FIRST `//` on a line ends it. Only an odd number of quotes before that `//`
 * (i.e. we are inside a string) is an error — a normal trailing
 * `VAR x = "y" // note` is fine.
 */
export function checkStringLiteralComments(source: string): string[] {
  const errors: string[] = [];
  const lines = source.split("\n");
  let inBlock = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    let i = 0;
    let inString = false;
    let commentedString = false;

    while (i < raw.length) {
      if (inBlock) {
        const end = raw.indexOf("*/", i);
        if (end === -1) {
          i = raw.length;
        } else {
          inBlock = false;
          i = end + 2;
        }
        continue;
      }
      const ch = raw[i];
      if (ch === '"') {
        inString = !inString;
        i++;
        continue;
      }
      if (!inString && ch === "/" && raw[i + 1] === "*") {
        inBlock = true;
        i += 2;
        continue;
      }
      if (ch === "/" && raw[i + 1] === "/") {
        // Comment start — the rest of the line is gone either way. Inside a
        // string it takes the closing quote with it.
        commentedString = inString;
        break;
      }
      i++;
    }

    if (commentedString) {
      errors.push(describeStringLiteralComment(raw, idx + 1));
    }
  }

  return errors;
}

/** The author-facing message for one `//`-inside-a-string line. */
function describeStringLiteralComment(raw: string, lineNo: number): string {
  const trimmed = raw.trim();
  const metadataVar = trimmed.match(/^VAR[ \t]+(_\w+)[ \t]*=[ \t]*"(.*)$/);
  const head =
    `line ${lineNo}: "${trimmed}" — Ink treats "//" as the start of a comment ` +
    `even inside a quoted string, so this line loses its closing quote and the ` +
    `story cannot compile.`;

  if (metadataVar) {
    const [, name, rest] = metadataVar;
    const bare = rest.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/"[^"]*$/, "");
    return (
      `${head}\n` +
      `Remove the scheme (https://) from VAR ${name} — write the bare host and path:\n` +
      `  VAR ${name} = "${bare}"\n` +
      `The app re-attaches https:// when it resolves the URL.`
    );
  }

  return (
    `${head}\n` +
    `Remove the "//". If this is a URL, drop the "https://" scheme and write ` +
    `the bare host and path — the app re-attaches https:// when it resolves it.`
  );
}

/**
 * Inject EXTERNAL declarations for the reserved framework functions so stories
 * can call ~ media()/~ timer_*()/~ qte_*() etc. without a boilerplate block.
 * Names the author already declared are skipped here (identical-signature
 * declarations were dedup-warned and stand as-is; arity mismatches were hard
 * errors), so we never emit a duplicate EXTERNAL that inkjs would reject with
 * a second, confusing message.
 */
function injectFrameworkExternals(
  source: string,
  regions?: InjectedRegion[]
): string {
  const missing = frameworkExternalsToInject(source);
  if (missing.length === 0) return source;
  const block =
    "// === Framework external functions (auto-injected) ===\n" +
    missing.map((e) => `EXTERNAL ${e.signature}`).join("\n") +
    "\n// === End framework externals ===\n";
  return injectAtTop(source, block, regions);
}

/**
 * Collect the names of every VAR declared in the source.
 * Matches lines like `VAR last_media_path = ""` (leading whitespace allowed).
 */
function declaredVarNames(source: string): Set<string> {
  const names = new Set<string>();
  const re = /^[ \t]*VAR[ \t]+([A-Za-z_]\w*)[ \t]*=/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    names.add(match[1]);
  }
  return names;
}

/**
 * Inject VAR declarations for the framework result variables a story doesn't
 * already declare, so authors can read them without boilerplate. Skip-if-declared
 * (NOT a hard error like reserved EXTERNALs) so existing stories that still carry
 * a manual `VAR last_media_*` block keep compiling with no duplicate-VAR error.
 */
function injectFrameworkResultVars(
  source: string,
  regions?: InjectedRegion[]
): string {
  const declared = declaredVarNames(source);
  const missing = FRAMEWORK_RESULT_VARS.filter((v) => !declared.has(v.name));
  if (missing.length === 0) return source;
  const block =
    "// === Framework result variables (auto-injected) ===\n" +
    missing.map((v) => `VAR ${v.name} = ${v.default}`).join("\n") +
    "\n// === End framework result variables ===\n";
  return injectAfterExternals(source, block, regions);
}

/**
 * Comment-blanked view of the source lines: block comments and `//` line
 * comments are removed while line count/positions hold, so tag and divert
 * scans can't be fooled by commented-out Ink. (Local copy of the inkLint
 * scanner — importing inkLint here would close a module cycle through the
 * tag registry.)
 */
function commentBlankedLines(source: string): string[] {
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
 * Step 3d: stamp each `# outfit_transition` knot with an internal
 * `# _transition_exit: <target>` companion tag naming the knot's final
 * unconditional divert — the target the runtime jumps to when the character
 * has no transition media (skip = never entered; nothing inside runs).
 *
 * Conservative by design: the exit must be the knot's LAST non-blank content
 * line in the exact form `-> knot[.stitch]` (not DONE/END, not conditional,
 * not a choice line). Anything else warns and injects nothing — the runtime
 * then fails open (plays the knot) rather than jumping somewhere guessed.
 * Append-only, so line counts and the compile-error map are untouched.
 */
function injectTransitionExits(source: string, warnings: string[]): string {
  const raw = source.split("\n");
  const clean = commentBlankedLines(source);

  // Knot boundaries: [startLine, endLine) per knot, in document order.
  const knots: { name: string; start: number; end: number }[] = [];
  for (let i = 0; i < clean.length; i++) {
    const m = clean[i].trim().match(/^===\s*([A-Za-z_]\w*)/);
    if (m) {
      if (knots.length > 0) knots[knots.length - 1].end = i;
      knots.push({ name: m[1], start: i, end: clean.length });
    }
  }

  const exitRe = /^\s*->\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*$/;

  for (const knot of knots) {
    // First line inside the knot carrying the # outfit_transition tag.
    let tagLine = -1;
    for (let i = knot.start; i < knot.end; i++) {
      if (/#\s*outfit_transition\b/.test(clean[i])) {
        tagLine = i;
        break;
      }
    }
    if (tagLine === -1) continue;
    if (/#\s*_transition_exit\b/.test(clean[tagLine])) continue; // already stamped

    // Last non-blank content line of the knot.
    let lastLine = -1;
    for (let i = knot.end - 1; i >= knot.start; i--) {
      if (clean[i].trim().length > 0) {
        lastLine = i;
        break;
      }
    }

    const exitMatch = lastLine >= 0 ? clean[lastLine].match(exitRe) : null;
    const target = exitMatch?.[1];
    if (!target || target === "DONE" || target === "END") {
      warnings.push(
        `Transition knot '${knot.name}' has no unconditional final '-> target' divert — ` +
          `skip will fail open and play the knot even without transition media. ` +
          `End the knot with a plain '-> knot_name' line.`
      );
      continue;
    }

    // Insert BEFORE any trailing comment on the tag line, or the new tag
    // would land inside the comment and never parse.
    const line = raw[tagLine];
    const commentIdxs = [line.indexOf("//"), line.indexOf("/*")].filter((i) => i >= 0);
    const insertAt = commentIdxs.length > 0 ? Math.min(...commentIdxs) : line.length;
    raw[tagLine] =
      `${line.slice(0, insertAt).trimEnd()} # _transition_exit: ${target}` +
      (insertAt < line.length ? ` ${line.slice(insertAt)}` : "");
  }

  return raw.join("\n");
}

/**
 * Record a block of `count` lines inserted at line index `start` (both in the
 * coordinates of the source AS IT IS after the insertion). Earlier-recorded
 * regions at or below the insertion point shift down by the new block.
 */
function recordInsertion(
  regions: InjectedRegion[],
  start: number,
  count: number,
  continuesAuthorLine = false
): void {
  if (count <= 0) return;
  for (const r of regions) {
    if (r.start >= start) r.start += count;
  }
  regions.push(continuesAuthorLine ? { start, count, continuesAuthorLine } : { start, count });
}

/**
 * Inject content at the very top of the Ink source
 */
function injectAtTop(
  source: string,
  content: string,
  regions?: InjectedRegion[]
): string {
  if (!content.endsWith("\n")) content += "\n";
  if (regions) recordInsertion(regions, 0, content.split("\n").length - 1);
  return content + source;
}

/**
 * Inject content after the FIRST contiguous block of EXTERNAL declarations.
 *
 * The first block is (almost always) the framework-injected preamble at the
 * top of the file. Splicing after the LAST external anywhere — the pre-1.0
 * behavior — dumped VAR declarations mid-story when an author declared an
 * EXTERNAL of their own below the first knot.
 */
function injectAfterExternals(
  source: string,
  content: string,
  regions?: InjectedRegion[]
): string {
  const lines = source.split("\n");
  let insertAt = -1;

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith("EXTERNAL ")) {
      let j = i;
      while (j + 1 < lines.length && lines[j + 1].trim().startsWith("EXTERNAL ")) {
        j++;
      }
      insertAt = j + 1;
      break;
    }
  }

  if (insertAt >= 0) {
    // Spliced in as one element, the block contributes exactly
    // content.split("\n").length lines once joined.
    if (regions) recordInsertion(regions, insertAt, content.split("\n").length);
    lines.splice(insertAt, 0, content);
    return lines.join("\n");
  }

  // No EXTERNALs found, inject at top after any comments
  return injectAtTop(source, content, regions);
}

/**
 * Infer character names from character.property usage patterns
 *
 * Fallback for a story that declares no characters.
 */
function inferCharactersFromUsage(source: string): string[] {
  const inferred = new Set<string>();

  // Match patterns like: word.property where property is known
  for (const prop of CHARACTER_PROPERTIES) {
    const pattern = new RegExp(`\\b(\\w+)\\.${prop}\\b`, "g");
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const potentialChar = match[1].toLowerCase();
      // Filter out common false positives + identifiers reserved for future
      // game primitives (DICE/DECK/CARD/BOARD/GAME/DISPLAY).
      if (
        ![
          "this", "self", "story", "game", "player",
          "dice", "deck", "card", "board", "display",
        ].includes(potentialChar)
      ) {
        inferred.add(potentialChar);
      }
    }
  }

  return Array.from(inferred);
}

/**
 * Inject VAR declarations into Ink source
 *
 * Places declarations after the last VAR or CONST line; with none, before the
 * first knot; with no knot either, at the top. The inserted lines are recorded
 * in `regions` so errors still map to the author's own line numbers.
 */
function injectVariableDeclarations(
  source: string,
  variables: string[],
  regions?: InjectedRegion[]
): string {
  if (variables.length === 0) return source;

  const declarations = variables.map((v) => `VAR ${v} = 0`).join("\n");

  const header = `\n// === Auto-generated character state variables ===\n// Declared automatically because the story uses them\n${declarations}\n// === End auto-generated ===\n`;

  // Find insertion point: after last VAR, before first === knot
  const lines = source.split("\n");
  let lastVarLine = -1;
  let firstKnotLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("VAR ") || trimmed.startsWith("CONST ")) {
      lastVarLine = i;
    }
    if (trimmed.startsWith("===") && firstKnotLine === -1) {
      firstKnotLine = i;
    }
  }

  // Determine insertion point
  let insertAt: number;
  if (lastVarLine >= 0) {
    // Insert after last VAR
    insertAt = lastVarLine + 1;
  } else if (firstKnotLine >= 0) {
    // Insert before first knot
    insertAt = firstKnotLine;
  } else {
    // Insert at beginning
    insertAt = 0;
  }

  if (regions) recordInsertion(regions, insertAt, header.split("\n").length);
  lines.splice(insertAt, 0, header);
  return lines.join("\n");
}

/**
 * Check if source uses any Agentic Story extensions
 *
 * Useful for determining if preprocessing is needed.
 */
export function usesExtensions(source: string): boolean {
  // Check for CHARACTERS block
  if (/\/\*\s*\nCHARACTERS:/.test(source)) {
    return true;
  }

  // Check for STYLES block (declared custom text styles)
  if (/\/\*\s*\nSTYLES:/.test(source)) {
    return true;
  }

  // Check for THEMES block (named story themes — needs stripping + the
  // theme-persistence VAR injection)
  if (/\/\*\s*\nTHEMES:/.test(source)) {
    return true;
  }

  // Check for WHEELS block (named wheel presets — needs stripping + the
  // wheel-persistence VAR injection)
  if (/\/\*\s*\nWHEELS:/.test(source)) {
    return true;
  }

  // Check for STORY_STAT declaration or usage (Phase A persistence)
  if (/\bSTORY_STAT\b/.test(source)) {
    return true;
  }

  // Reserved PERSIST line-keyword (not implemented) — route through the
  // preprocessor so checkPersistKeyword can produce a clear error instead of
  // an opaque Ink compile failure.
  if (/^[ \t]*PERSIST\b/m.test(source)) {
    return true;
  }

  // A function/knot/stitch reusing a framework function name (incl. reserved
  // future names like haptic) — route through the preprocessor so
  // checkReservedFlowNames raises its hard error even in a story that
  // otherwise uses no extensions.
  if (/^[ \t]*=/m.test(source) && checkReservedFlowNames(source).length > 0) {
    return true;
  }

  // Check for character.property patterns
  for (const prop of CHARACTER_PROPERTIES) {
    if (new RegExp(`\\b\\w+\\.${prop}\\b`).test(source)) {
      return true;
    }
  }

  // Check for dialogue functions
  if (/dialogue_text\s*\(/.test(source)) {
    return true;
  }

  // {player.she}-style pronoun keys (1.14) — a story may use nothing else
  if (usesPlayerSlotWords(source)) {
    return true;
  }

  // Check for slot external function usage
  if (/\bstanding\s*\(/.test(source)) {
    return true;
  }
  if (/\bwilling\s*\(/.test(source)) {
    return true;
  }
  if (/\bfamiliar\s*\(/.test(source)) {
    return true;
  }
  if (/\bstat\s*\(/.test(source)) {
    return true;
  }

  // Framework function usage (~ media(), ~ timer_*(), ~ qte_*(), ...) or a
  // disallowed attempt to declare one — both contain `name(` and both need
  // preprocessing (to inject the EXTERNAL, or to raise the reserved-name error).
  for (const { name } of FRAMEWORK_EXTERNALS) {
    if (new RegExp(`\\b${name}\\s*\\(`).test(source)) {
      return true;
    }
  }

  // Media tags (# media:, # media_from:, # media_next, ...) — these set the
  // last_media_* result vars at runtime, so the story needs those VARs
  // auto-declared even when it never calls the ~ media() function form. The
  // \b (no required colon) also catches the bare # media_next / # media_prev.
  if (/#\s*media(_\w+)?\b/.test(source)) {
    return true;
  }

  // LLM scoring (# llm_scoring: on a conversation) writes the total_score /
  // last_score_change result vars, so a scoring-only story — no externals, no
  // framework vars of its own — still needs preprocessing to inject them.
  // llm_scoring is the enabler tag; companion tags (score_hints, score_var,
  // standing_target, ...) never appear without it.
  if (/#\s*llm_scoring\b/i.test(source)) {
    return true;
  }

  return false;
}
