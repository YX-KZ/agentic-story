/**
 * Ink Story Engine
 *
 * Simplified wrapper around inkjs. This engine is PASSIVE - it just executes
 * Ink and returns content. All flow control decisions (when to generate
 * dialogue, when to wait for input, when to show choices) happen in StoryPlayer.
 *
 * Runs inkPreprocessor on the source first (character.property expansion).
 */

import { Story, Compiler, type InkList } from "./ink";
import {
  preprocessInk,
  usesExtensions,
  checkStringLiteralComments,
  mapCompiledLineToAuthor,
  FRAMEWORK_EXTERNALS,
  type InjectedRegion,
  type PreprocessResult,
  type CharacterSlotDefinition,
} from "./inkPreprocessor";
import {
  mergeIncludes,
  formatIncludeProblem,
  describeIncludeProblem,
  includeRuleFor,
  locateMergedLine,
  relocateMessageLines,
  type MergeSegment,
  type StoryIncludes,
  type StoryIncludeProblem,
} from "./inkInclude";
import type { StyleMap } from "./textMarkup";
import {
  PLAYER_OWNER,
  SLOT_WORD_EXTERNAL,
  parseSlotWordKey,
  resolveSlotWord,
  type SlotWordIdentity,
} from "./pronounForms";
import type { RawThemeMap } from "./theme";
import type { RawWheelMap } from "./wheel";
import {
  PER_BEAT_TAGS,
  EXPANDABLE_TAG_KEYS,
  STORY_METADATA_VARS,
  type StoryTags,
} from "./inkTagRegistry";
import { lintInkSource, type LintFinding } from "./inkLint";
import {
  DEFAULT_MAX_STATEMENTS,
  MAX_STATEMENTS_CAP,
  classifyOnInterrupt,
  parseGapTag,
  parseMarkTag,
  type GapSpec,
  type OnInterruptSpec,
  type ParsedMark,
} from "./monologueTags";

// Re-export for convenience
export type { CharacterSlotDefinition } from "./inkPreprocessor";

// StoryTags (and the PER_BEAT_TAGS / EXPANDABLE_TAG_KEYS sets used below) are
// derived from the central registry — see src/lib/inkTagRegistry.ts, the
// single source of truth for the Agentic Ink 1.0 tag surface, lifecycles
// (sticky vs per-beat), and value grammars.
export type { StoryTags } from "./inkTagRegistry";

// Handler type for async external functions
export type AsyncExternalHandler = (...args: unknown[]) => Promise<unknown>;

// Map of async function handlers
export type AsyncHandlers = Record<string, AsyncExternalHandler | undefined>;

export interface StoryChoice {
  index: number;
  text: string;
  tags: string[];
}

/** What to peek: a jump destination (timer diverts) or one of the current
 *  choices (the shadow picks it and follows wherever its content leads —
 *  including inline content and multi-hop diverts). */
export type PeekTarget = { dest: string } | { choiceIndex: number };

/** Result of a side-effect-free destination peek (see peekDestinationSegment). */
export interface PeekedSegment {
  /** Non-empty text lines collected in order (VAR-expanded). */
  text: string[];
  /** Accumulated tags visible at the stop point (expandable values expanded
   *  against the shadow's variable state). */
  tags: StoryTags;
  /** Why collection stopped: a # beat: line, a "..." pause, an async external
   *  (framework call the shadow can't run), choices/end, or the step cap. */
  stoppedOn: 'beat' | 'pause' | 'async' | 'choices' | 'end' | 'cap';
  /** Shadow story variables at the stop point — what the live variables will
   *  be once the story actually runs the destination's logic (same filter as
   *  getStoryVariables: no _meta, no dotted, primitives only). */
  vars: Record<string, string | number | boolean>;
  /** First knot(.stitch) the shadow landed in after the jump/choice — the
   *  real destination, resolved by execution rather than static analysis. */
  arrivedPath: string | null;
}

/**
 * Raw content returned from inkjs - no flow control decisions
 */
export interface StoryContent {
  text: string;
  tags: StoryTags;
  lineTags: StoryTags;
  choices: StoryChoice[];
  canContinue: boolean;
  isEnd: boolean;
  /** Current knot name (for detecting scene changes) */
  currentKnot: string | null;
  /**
   * Author-named locations ("knot" / "knot.stitch") execution moved through
   * while producing this segment, in order, consecutive duplicates dropped.
   * Includes places a Continue() rides through without resting in — a
   * logic-only routing stitch (tags + divert) never surfaces in any pointer
   * sample, so this is the only record that the flow passed it.
   */
  namedPathsTraversed: string[];
}

export interface StoryVariable {
  name: string;
  value: string | number | boolean | InkList;
}

/**
 * Parse Ink tags into structured format
 * Exported for use by StoryPlayer
 */
export function parseTags(tags: string[]): StoryTags {
  const result: StoryTags = {};

  for (const tag of tags) {
    const colonIndex = tag.indexOf(":");
    if (colonIndex === -1) {
      // Tag without value (like a flag)
      result[tag.trim()] = "true";
      continue;
    }

    const key = tag.slice(0, colonIndex).trim().toLowerCase();
    const value = tag.slice(colonIndex + 1).trim();

    // Handle special cases
    if (key === "room") {
      // Room can have multiple characters: # room: detective, suspect
      // Empty tokens contribute nothing (e.g. `# room: guard, $wire$` with
      // an empty wire VAR, or a trailing comma).
      result.room = value
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    } else if (key === "hud_action") {
      // Multiple hud_action tags accumulate into an array
      if (!result._hud_actions) {
        result._hud_actions = [];
      }
      (result._hud_actions as string[]).push(value);
    } else if (key === "hud_disable" || key === "hud_enable" || key === "hud_cooldown") {
      // Several in one beat accumulate (a disable/enable value may itself be
      // a comma list: `# hud_disable: fire, scan`); the plain key keeps the
      // last value so the single-tag shape is unchanged.
      const acc =
        key === "hud_disable" ? "_hud_disables" : key === "hud_enable" ? "_hud_enables" : "_hud_cooldowns";
      if (!result[acc]) {
        result[acc] = [];
      }
      (result[acc] as string[]).push(value);
      result[key] = value;
    } else if (key === "stat") {
      // Multiple stat tags accumulate into an array; `stat` keeps the last
      // value for backward compatibility.
      if (!result._stats) {
        result._stats = [];
      }
      (result._stats as string[]).push(value);
      result.stat = value;
    } else if (key === "option") {
      // Multiple # option: tags accumulate into an array for the beat's
      // # decide:. Each raw value is "label, description [-> knot]"; the
      // decide handler splits it. `option` keeps the last for type parity.
      if (!result._options) {
        result._options = [];
      }
      (result._options as string[]).push(value);
      result.option = value;
    } else if (key === "mark") {
      // Multiple # mark: tags accumulate into the beat's monologue outline,
      // in document order. Raw values keep their trailing [overrides]; the
      // plan builder parses them. `mark` keeps the last for type parity.
      if (!result._marks) {
        result._marks = [];
      }
      (result._marks as string[]).push(value);
      result.mark = value;
    } else {
      result[key] = value;
    }
  }

  return result;
}

export interface CompileResult {
  success: boolean;
  story: Story | null;
  errors: string[];
  warnings: string[];
}

/**
 * Rewrite `line N` occurrences in an inkjs compile message from
 * preprocessed-source coordinates back to the author's file, using the
 * preprocessor's injected-region map. A line inside an injected block is
 * labeled as such rather than mapped to a meaningless author line.
 */
function rewriteCompileMessageLines(
  message: string,
  regions: InjectedRegion[]
): string {
  if (regions.length === 0) return message;
  return message.replace(/\bline (\d+)\b/g, (whole, num: string) => {
    const authorLine = mapCompiledLineToAuthor(parseInt(num, 10), regions);
    return authorLine === null
      ? `${whole} (in framework-injected preamble)`
      : `line ${authorLine}`;
  });
}

/**
 * Turn a compiler exception that left `compiler.errors` empty into one
 * "ERROR: line N: …" message. An `INCLUDE` line is the known case: included
 * files are merged into the source before the compiler runs (inkInclude.ts),
 * so the compiler has no file handler and throws if it ever meets one. That
 * would mean the merge missed a line the compiler reads as an INCLUDE; the
 * story is refused rather than half-loaded.
 */
function describeUnlistedCompileFailure(thrown: unknown, inkSource: string): string {
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  if (/FileHandler/i.test(message)) {
    const index = inkSource.split(/\r?\n/).findIndex((l) => /^\s*INCLUDE/.test(l));
    const where = index >= 0 ? `line ${index + 1}: ` : "";
    return `ERROR: ${where}INCLUDE: the loader and the compiler disagree about this story's files (internal error). Not loaded.`;
  }
  return `ERROR: ${message}`;
}

/**
 * Compile Ink source to Story
 */
function compileInk(inkSource: string): CompileResult {
  const compiler = new Compiler(inkSource);
  let story: Story | null = null;
  let thrown: unknown = null;

  try {
    story = compiler.Compile();
  } catch (e) {
    // inkjs throws on compile errors after filling compiler.errors. A few
    // failures throw WITHOUT filling it (INCLUDE is one), and those must
    // not fail with an empty error list.
    thrown = e;
  }

  // compiler.errors contains detailed messages with line numbers
  // Format: "ERROR: line X: description"
  const errors: string[] = [...compiler.errors];
  const warnings: string[] = [...compiler.warnings];
  if (thrown !== null && errors.length === 0) {
    errors.push(describeUnlistedCompileFailure(thrown, inkSource));
  }

  return {
    success: story !== null && errors.length === 0,
    story,
    errors,
    warnings,
  };
}

/**
 * A timer that will divert intentionally leaves its knot with no content,
 * choice, or divert — the framework holds the scene open and diverts when the
 * timer fires (the runtime "ran out of
 * content" error is likewise swallowed while the keyed scene hold is live).
 * That covers all three arming shapes: the passive gate `# timer: N -> dest`,
 * the silence clock `# timer_idle: N -> dest`, and a named `# timer:` paired
 * with `# timer_fail: -> dest`. The Ink COMPILER cannot know any of that, so
 * it emits "Apparent loose end" for exactly the patterns we teach. Detect
 * those cases so the warning can be dropped at load: true when the warning is
 * a loose-end complaint AND the knot/stitch section enclosing its
 * (author-coordinate) line arms a diverting timer. Every other loose-end
 * warning still surfaces — including `# timer_fail:` with no `# timer:` at
 * all, which arms nothing and really is a dead end.
 */
export function isPassiveGateLooseEnd(warning: string, authorSource: string): boolean {
  if (!/loose end/i.test(warning)) return false;
  const lineMatch = warning.match(/line (\d+)/);
  if (!lineMatch) return false;
  const flagged = parseInt(lineMatch[1], 10) - 1;
  const lines = authorSource.split("\n");
  if (flagged < 0 || flagged >= lines.length) return false;

  const isHeader = (line: string) => /^\s*={1,}\s*\w/.test(line);
  // Scan the enclosing section: from the flagged line up to (not including)
  // the previous knot/stitch header, and down to the next one.
  let start = flagged;
  while (start > 0 && !isHeader(lines[start])) start--;
  let end = flagged;
  while (end < lines.length - 1 && !isHeader(lines[end + 1])) end++;

  const divertingGateTag = /#\s*timer(_idle)?:[^#\n]*->/;
  const namedTimerTag = /#\s*timer:/;
  const timerFailTag = /#\s*timer_fail:[^#\n]*->/;
  let hasTimer = false;
  let hasFailDivert = false;
  for (let i = start; i <= end; i++) {
    if (divertingGateTag.test(lines[i])) return true;
    if (namedTimerTag.test(lines[i])) hasTimer = true;
    if (timerFailTag.test(lines[i])) hasFailDivert = true;
  }
  return hasTimer && hasFailDivert;
}

/**
 * InkEngine - Simplified wrapper around inkjs
 *
 * This engine is PASSIVE. It only:
 * - Loads and compiles Ink stories
 * - Executes Continue() and returns content
 * - Handles async external functions (dialogue_text, etc)
 * - Provides variable access
 *
 * It does NOT:
 * - Track dialogue state (maxExchanges, exchangeCount, etc)
 * - Decide when to generate dialogue
 * - Control flow or pacing
 *
 * All flow control happens in StoryPlayer.
 */
export class InkEngine {
  private story: Story | null = null;
  private currentTags: StoryTags = {};
  private lastKnot: string | null = null;  // Track knot for tag clearing on divert
  private lastNamedPath: string | null = null;  // Last non-null knot(.stitch) location seen — survives ink's null-at-choice-points
  private compileErrors: string[] = [];
  private compileWarnings: string[] = [];
  private preprocessResult: PreprocessResult | null = null;
  private lintFindings: LintFinding[] = [];
  // Multi-file stories (inkInclude.ts): the line map of the merged source
  // (null = single file), every INCLUDE problem from the last load, and the
  // text that was linted and preprocessed (the merged source).
  private mergeSegments: MergeSegment[] | null = null;
  private includeProblems: StoryIncludeProblem[] = [];
  private sourceText = "";
  private asyncHandlers: AsyncHandlers = {};
  // Keyed scene holds: while non-empty, the story is NOT "at end" even if the
  // flow ran out of content — some pending autonomous exit (a timer with a
  // divert destination) will resume it. Keyed per holder (e.g. `timer:<name>`)
  // so concurrent holds are independent: releasing one timer's hold can never
  // drop a hold another live timer still needs (the old single-boolean bug).
  // See acquireSceneHold()/releaseSceneHold() and isAtEnd().
  private sceneHolds = new Map<string, string>();
  // Compiled story JSON, cached so peekDestinationSegment can build a shadow
  // Story instance without touching the live one. Null when unavailable
  // (ToJson failure) — peeking is then simply disabled.
  private compiledJson: string | null = null;

  /**
   * Load a story from compiled JSON content
   */
  loadFromJson(jsonContent: string): void {
    this.story = new Story(jsonContent);
    this.attachStoryErrorHandler();
    this.bindSlotWordExternal(this.story);
    this.currentTags = {};
    this.compileErrors = [];
    this.compileWarnings = [];
    this.lintFindings = [];
    this.mergeSegments = null;
    this.includeProblems = [];
    this.sourceText = "";
    this.compiledJson = jsonContent;
  }

  /**
   * Names and pronouns in story text (1.14): `{vendor.she}` compiles to a
   * call of the internal SLOT_WORD_EXTERNAL. The engine binds it itself on
   * every load (and on the peek shadow), so every host — StoryPlayer, the
   * conformance walker, playthrough tests, the checker — prints the same
   * words. Who fills a slot comes from `slotWordSource` (StoryPlayer sets it
   * from the cast characters and the player's identity); without one, the
   * default reads the CHARACTERS block and `_player_pronouns`.
   */
  private slotWordSource: ((owner: string) => SlotWordIdentity | null) | null = null;

  /** Supply the identity behind each slot (and `player`) for `{slot.key}`. */
  setSlotWordSource(source: ((owner: string) => SlotWordIdentity | null) | null): void {
    this.slotWordSource = source;
  }

  /** The word `{owner.key}` prints right now. Also used by `$owner.key$` in tags. */
  resolveSlotWordFor(owner: string, key: string): string {
    const identity = this.slotWordSource?.(owner) ?? this.defaultSlotWordIdentity(owner);
    return resolveSlotWord(identity, key);
  }

  private defaultSlotWordIdentity(owner: string): SlotWordIdentity {
    const vars = this.story?.variablesState;
    if (owner === PLAYER_OWNER) {
      const pronouns = vars?.["_player_pronouns"];
      return { displayName: "", pronouns: typeof pronouns === "string" ? pronouns : null };
    }
    const slot = this.preprocessResult?.characterSlots.find((s) => s.name === owner);
    // The slot VAR holds the slot id until a host writes the display name.
    const display = vars?.[owner];
    const written = typeof display === "string" && display && display !== owner ? display : null;
    return {
      displayName: written ?? slot?.displayName ?? owner,
      firstName: slot?.firstName ?? null,
      lastName: slot?.lastName ?? null,
      pronouns: slot?.pronouns ?? null,
    };
  }

  private bindSlotWordExternal(story: Story): void {
    // Lookahead-safe: a pure read, no state change.
    story.BindExternalFunction(
      SLOT_WORD_EXTERNAL,
      (owner: unknown, key: unknown) => this.resolveSlotWordFor(String(owner), String(key)),
      true
    );
  }

  /**
   * Register a runtime error handler on the inkjs Story.
   *
   * Without a handler, inkjs THROWS a StoryException on any runtime error.
   * We register one so that the benign "ran out of content" case does not
   * crash the player: passive timer gates (`# timer: N -> knot`) and other
   * framework-level diverts intentionally leave a knot without `-> DONE`.
   * Such a knot simply ends/holds gracefully instead of throwing. Genuine
   * structural problems are still caught at compile time via compiler.errors.
   *
   * All other runtime errors preserve the prior throw-loudly behavior;
   * warnings/author notes are logged, not thrown. (inkjs ErrorType: 0=Author,
   * 1=Warning, 2=Error — passed as the numeric `type` argument.)
   */
  private attachStoryErrorHandler(): void {
    if (!this.story) return;
    this.story.onError = (message: string, type?: number) => {
      if (/ran out of content/i.test(message)) {
        // Benign while a passive timer gate holds the scene open. Otherwise
        // record WHERE the story died so StoryPlayer can warn the author —
        // the classic cause is a revisited knot whose once-only `*` choices
        // were all consumed, which would otherwise end the story silently.
        if (this.sceneHolds.size === 0) {
          this.runDryEvent = { knot: this.getCurrentKnotName() ?? this.lastKnot };
        }
        return;
      }
      if (type === undefined || type === 2) {
        throw new Error(`[Ink runtime] ${message}`);
      }
      console.warn(`[Ink ${type === 1 ? 'warning' : 'note'}] ${message}`);
    };
  }

  /**
   * Load a story from Ink source code (compiles at runtime)
   *
   * Preprocesses the source to expand character.property syntax before
   * compilation.
   *
   * @param inkSource Raw Ink source code (the story's main file)
   * @param characters Optional list of character IDs (if known from story metadata)
   * @param includes The files the main file INCLUDEs, as the host resolved
   *   and read them (Rust `get_story`; `readStory` under vitest). Omit for a
   *   single-file story. A source with an INCLUDE line and no `includes`
   *   fails with a named error: this method never reads a file.
   */
  loadFromSource(
    inkSource: string,
    characters?: string[],
    includes?: StoryIncludes | null,
  ): boolean {
    // Normalize Windows line endings once, at the single entry point. The
    // preprocessor and linter split on "\n", so a CRLF file (Notepad, or a
    // git checkout with core.autocrlf) would leave a trailing "\r" on every
    // block line and silently drop CHARACTERS/STYLES/THEMES entries. Line
    // count is preserved, so author line numbers stay correct.
    inkSource = inkSource.replace(/\r\n?/g, "\n");

    // Multi-file stories: merge the included files into ONE source before
    // anything else looks at it. From here on every step (lint, preprocessor,
    // compiler) sees a single string, exactly as for a single-file story;
    // `segments` maps its lines back to the files. Any INCLUDE error stops
    // the load here, before the compiler runs.
    const merge = mergeIncludes(inkSource, includes);
    this.includeProblems = merge.problems;
    this.mergeSegments = merge.segments;
    const segments = merge.segments;
    const includeErrors = merge.problems.filter((p) => p.severity === "error");
    const includeWarnings: LintFinding[] = merge.problems
      .filter((p) => p.severity === "warning")
      .map((p) => ({
        line: p.line ?? 1,
        ...(p.file !== null ? { file: p.file } : {}),
        severity: "warning" as const,
        rule: includeRuleFor(p.code),
        message: describeIncludeProblem(p),
      }));
    if (includeErrors.length > 0) {
      this.compileErrors = includeErrors.map(formatIncludeProblem);
      this.compileWarnings = [];
      this.lintFindings = includeWarnings;
      this.preprocessResult = null;
      this.sourceText = inkSource;
      this.story = null;
      this.compiledJson = null;
      this.currentTags = {};
      return false;
    }
    inkSource = merge.source;
    this.sourceText = inkSource;

    // Keep the author's source (the merged one, for a multi-file story):
    // compile-warning line numbers are rewritten to its coordinates, so gate
    // detection below must look at the text the author wrote, not the
    // preprocessed one.
    const authorSource = inkSource;

    // Lint the RAW source first (line numbers match the author's files).
    // Findings never block playback (warn-and-play policy) — StoryPlayer
    // surfaces them via the Transparency Pane; the authoring gate
    // (storyLint.test.ts) treats them as errors for this repo's stories.
    this.lintFindings = [
      ...includeWarnings,
      ...lintInkSource(inkSource).map((finding) => this.relocateFinding(finding)),
    ];

    // `//` inside a string literal (the classic `VAR _llm_url = "https://..."`)
    // is checked BEFORE the usesExtensions gate: a metadata-only story never
    // reaches the preprocessor, and inkjs would report only its opaque
    // "Expected close quote" error. Author coordinates already.
    const stringCommentErrors = checkStringLiteralComments(inkSource);
    if (stringCommentErrors.length > 0) {
      this.compileErrors = stringCommentErrors.map((e) => relocateMessageLines(e, segments));
      this.story = null;
      this.currentTags = {};
      return false;
    }

    // Preprocess to expand Agentic Story extensions
    if (usesExtensions(inkSource)) {
      this.preprocessResult = preprocessInk(inkSource, characters);
      // Add preprocessing warnings to compile warnings
      this.compileWarnings = this.preprocessResult.warnings.map((w) =>
        relocateMessageLines(w, segments)
      );

      // Hard preprocessing errors (e.g. a story declaring a reserved framework
      // EXTERNAL like `media`) abort before the Ink compiler runs, so the author
      // sees our specific message rather than an opaque duplicate-EXTERNAL error.
      if (this.preprocessResult.errors.length > 0) {
        this.compileErrors = this.preprocessResult.errors.map((e) =>
          relocateMessageLines(e, segments)
        );
        this.story = null;
        this.currentTags = {};
        return false;
      }

      inkSource = this.preprocessResult.source;
    } else {
      this.preprocessResult = null;
    }

    const result = compileInk(inkSource);
    this.story = result.story;
    this.attachStoryErrorHandler();
    if (this.story) this.bindSlotWordExternal(this.story);
    // Cache the compiled JSON for shadow-instance peeking. Non-fatal on
    // failure — peeking degrades to unavailable.
    this.compiledJson = null;
    if (result.success && this.story) {
      try {
        this.compiledJson = (this.story as unknown as { ToJson(): string }).ToJson() ?? null;
      } catch (e) {
        console.warn('[InkEngine] ToJson failed - destination peeking disabled:', e);
      }
    }
    // inkjs reports line numbers against the PREPROCESSED source. Rewrite them
    // to the author's source using the injected-region map, drop the timer
    // loose-end warnings (which read that source), and only then turn each
    // line into "file + line" for a multi-file story, so "line 52" points at
    // a line the author can actually open.
    const regions = this.preprocessResult?.injectedRegions ?? [];
    this.compileErrors = result.errors
      .map((e) => rewriteCompileMessageLines(e, regions))
      .map((e) => relocateMessageLines(e, segments));
    this.compileWarnings = [
      ...this.compileWarnings,
      ...result.warnings
        .map((w) => rewriteCompileMessageLines(w, regions))
        .filter((w) => !isPassiveGateLooseEnd(w, authorSource))
        .map((w) => relocateMessageLines(w, segments)),
    ];
    this.currentTags = {};
    return result.success;
  }

  /** Point a finding at the file its line came from (multi-file stories). */
  private relocateFinding(finding: LintFinding): LintFinding {
    if (this.mergeSegments === null) return finding;
    const where = locateMergedLine(this.mergeSegments, finding.line);
    return where.file === null
      ? { ...finding, line: where.line }
      : { ...finding, line: where.line, file: where.file };
  }

  /**
   * Where a 1-based line of `getSourceText()` came from. For a single-file
   * story that is the same line of the main file (`file: null`).
   */
  locateSourceLine(line: number): { file: string | null; line: number } {
    return locateMergedLine(this.mergeSegments, line);
  }

  /**
   * The text the last loadFromSource() linted and preprocessed: the main
   * file, or the merged source of a multi-file story. Whole-story scans (the
   * beat/prose audit, the STUB count) read this and map their lines with
   * `locateSourceLine`.
   */
  getSourceText(): string {
    return this.sourceText;
  }

  /** Every INCLUDE problem from the last loadFromSource() (errors and warnings). */
  getIncludeProblems(): StoryIncludeProblem[] {
    return this.includeProblems;
  }

  /**
   * Lint findings from the last loadFromSource() call (empty for
   * loadFromJson). Advisory only — see the warn-and-play policy note there.
   */
  getLintFindings(): LintFinding[] {
    return this.lintFindings;
  }

  /**
   * Get the characters the preprocessor detected in the story
   */
  getDetectedCharacters(): string[] {
    return this.preprocessResult?.characters ?? [];
  }

  /**
   * Get the variables the preprocessor declared for the story
   */
  getInjectedVariables(): string[] {
    return this.preprocessResult?.injectedVariables ?? [];
  }

  /**
   * Get character slot definitions from CHARACTERS block
   *
   * Returns slot definitions with name, description, default, and tags.
   * Empty array if no CHARACTERS block was found.
   */
  getCharacterSlots(): CharacterSlotDefinition[] {
    return this.preprocessResult?.characterSlots ?? [];
  }

  /**
   * Get the custom text styles declared in the STYLES block.
   *
   * Returns the raw (unresolved) declared map — callers should pass it through
   * resolveStyleMap() (textMarkup.ts) to merge built-in voices and validate.
   * Empty object when no STYLES block was found.
   */
  getTextStyles(): StyleMap {
    return this.preprocessResult?.textStyles ?? {};
  }

  /**
   * Get the named themes declared in the THEMES block (Agentic Ink 1.1).
   *
   * Returns the raw (unvalidated) declared map — callers should pass it
   * through resolveThemeMap() (theme.ts) to validate property values.
   * Empty object when no THEMES block was found.
   */
  getThemes(): RawThemeMap {
    return this.preprocessResult?.themes ?? {};
  }

  /**
   * Get the named wheel presets declared in the WHEELS block (Agentic Ink
   * 1.2).
   *
   * Returns the raw (unvalidated) declared map — callers should pass it
   * through resolveWheelMap() (wheel.ts) to validate property values.
   * Empty object when no WHEELS block was found.
   */
  getWheels(): RawWheelMap {
    return this.preprocessResult?.wheels ?? {};
  }

  /**
   * Get STORY_STAT declarations found by the preprocessor.
   *
   * StoryPlayer uses this list to sync mirror VARs from disk at session start.
   * Empty array when no STORY_STAT declarations exist.
   */
  getStoryStats(): string[] {
    return this.preprocessResult?.storyStats ?? [];
  }

  /**
   * Declared kind per STORY_STAT (Agentic Ink 1.4: quoted default = "text",
   * anything else = "number"). Empty object when none are declared.
   */
  getStoryStatKinds(): Record<string, "number" | "text"> {
    return this.preprocessResult?.storyStatKinds ?? {};
  }

  /**
   * Bind a synchronous external function to the story
   *
   * Used for stat-reading functions like standing(), willing(), stat()
   * These are synchronous because they just read from in-memory state.
   */
  bindExternalFunction(
    funcName: string,
    handler: (...args: unknown[]) => unknown
  ): void {
    if (!this.story) {
      throw new Error("No story loaded");
    }
    if (this.standsDown(funcName)) return;
    this.story.BindExternalFunction(funcName, handler, false);
  }

  /**
   * True for a framework function added after 2.0 whose name this story
   * defines itself (a function, knot or stitch). The story's own name wins,
   * so no handler may be bound to it.
   */
  private standsDown(funcName: string): boolean {
    return this.preprocessResult?.yieldedExternals.includes(funcName) ?? false;
  }

  /**
   * Get compilation errors (if any)
   */
  getCompileErrors(): string[] {
    return this.compileErrors;
  }

  /**
   * Get compilation warnings (if any)
   */
  getCompileWarnings(): string[] {
    return this.compileWarnings;
  }

  /**
   * Check if a story is loaded
   */
  isLoaded(): boolean {
    return this.story !== null;
  }

  /**
   * Get the current story state as JSON (for saving)
   */
  getState(): string | null {
    if (!this.story) return null;
    return this.story.state.toJson();
  }

  /**
   * Load story state from JSON (for loading saves)
   */
  loadState(stateJson: string): void {
    if (!this.story) {
      throw new Error("No story loaded");
    }
    this.story.state.LoadJson(stateJson);
  }

  /**
   * Reset the story to the beginning
   */
  reset(): void {
    if (!this.story) {
      throw new Error("No story loaded");
    }
    this.story.ResetState();
    this.currentTags = {};
    this.lastKnot = null;
    this.lastNamedPath = null;
  }

  /**
   * Get current knot name from path — author-named knots only.
   *
   * Ink's current/previous path can point at internal containers (the root
   * container "0" during the opening divert, weave containers like "g-0"),
   * and both go null when flow runs dry (loose end under a timer-gate hold).
   * Treating "0" as a knot name poisoned lastKnot and made the next same-knot
   * jump look like a knot change (wiping sticky tags). Named-prefix parsing
   * plus the fork's lastContentPathString (survives dry-outs) fix both.
   */
  getCurrentKnotName(): string | null {
    const named = this.currentNamedPath();
    return named ? named.split('.')[0] : null;
  }

  /**
   * Current author-named location "knot[.stitch]" — from the live pointer if
   * it's inside named content, else from the last container content actually
   * executed in (fork addition: survives dry-outs and choice rests).
   */
  private currentNamedPath(): string | null {
    return (
      this.namedPathPrefix(this.getCurrentPath()) ??
      this.namedPathPrefix(this.story?.lastContentPathString ?? null)
    );
  }

  /**
   * Leading run of author-named path segments — "knot", "knot.stitch", or null.
   * Ink internal paths look like "knot.stitch.0.c-0"; named knots/stitches are
   * valid identifiers while gathers/weaves/choices are numeric or "c-0"/"g-0".
   * We keep the leading identifiers and stop at the first non-identifier, so a
   * named stitch surfaces (unlike getCurrentKnotName, which drops it).
   *
   * NOTE — this letter-first rule is STRICTER than Ink's compiler, which also
   * accepts digit-leading names (e.g. `4a`) as long as they aren't purely
   * numeric. Such names compile but fold into their parent here, so they are
   * invisible to name-based features. Authoring-time guard: the `bad-knot-name`
   * lint (inkLint.ts) warns on them.
   *
   * Possible later change: relax to the compiler's rule
   * (`[A-Za-z0-9_]+` that isn't all-digits) so digit-leading names just work.
   * It's safe against the internal segments (indices are all-digit, weave/choice
   * are hyphenated — neither is a digit-leading identifier), but this regex is
   * SHARED with getCurrentKnotName, which gates knot-change detection, sticky-
   * tag wipes, exchange resets, timer ownerPath/scope, memory keys and
   * addressing — so it needs a regression pass across all of those, and it is
   * only partial parity until non-ASCII identifiers are handled too.
   */
  private namedPathPrefix(path: string | null): string | null {
    if (!path) return null;
    const named: string[] = [];
    for (const seg of path.split('.')) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(seg)) break;
      named.push(seg);
    }
    return named.length > 0 ? named.join('.') : null;
  }

  /**
   * Current knot(.stitch) location for Flow logging. Unlike getCurrentKnotName
   * this includes the stitch and never returns null while a story is running:
   * ink nulls currentPathString at choice points, so we fall back to the last
   * named location captured during continue()/continueAsync().
   */
  getCurrentStitchPath(): string | null {
    return this.currentNamedPath() ?? this.lastNamedPath;
  }

  /**
   * Get current tags (parsed from most recent Continue)
   */
  getCurrentTags(): StoryTags {
    return { ...this.currentTags };
  }

  /**
   * Check if the story can continue
   */
  canContinue(): boolean {
    return this.story?.canContinue ?? false;
  }

  /**
   * Check if the story has reached an end
   */
  isAtEnd(): boolean {
    if (!this.story) return true;
    // Not at end if we're just paused waiting for async function input
    if (this.story.isPausedOnAsyncFunction) return false;
    // A scene hold means some pending autonomous exit (a timer with a divert
    // destination) will resume flow: the knot may have run out of content,
    // but the story is NOT over. Report "not ended" so StoryPlayer's
    // story-end shutdown ($effect on isEnd) never fires and the memory
    // session stays open until the pending exit resumes flow.
    if (this.sceneHolds.size > 0) return false;
    return !this.story.canContinue && this.story.currentChoices.length === 0;
  }

  /**
   * Hold the scene open under `key` until the matching pending autonomous
   * exit (a timer that will divert) resumes flow. While ANY hold is active,
   * isAtEnd() reports false. Keys are per-holder (`timer:<name>`) so
   * concurrent holds release independently.
   */
  acquireSceneHold(key: string, reason: string): void {
    this.sceneHolds.set(key, reason);
    // The holder's segment runs dry BEFORE StoryPlayer reaches the # timer:
    // tag that creates the hold (Continue() fires the runtime error first),
    // so the event is already recorded by then. Acquiring the hold proves
    // that dry-out was intentional — drop it or every gate scene ends the
    // story with a bogus "ran out of content" author warning.
    this.runDryEvent = null;
  }

  /** Release one holder's scene hold. Other live holds keep the scene open. */
  releaseSceneHold(key: string): void {
    this.sceneHolds.delete(key);
  }

  /** Release every scene hold (all timers stopped / story shutdown). */
  clearSceneHolds(): void {
    this.sceneHolds.clear();
  }

  /** Active scene holds (key → reason), for logging/diagnostics. */
  getSceneHolds(): ReadonlyMap<string, string> {
    return this.sceneHolds;
  }

  /**
   * One-shot: the "ran out of content" event recorded by the runtime error
   * handler (null if the story didn't run dry, or a timer gate made the
   * dry-out intentional). StoryPlayer consumes this at story end to surface
   * an author-facing warning naming the knot that died.
   */
  consumeRunDryEvent(): { knot: string | null } | null {
    const event = this.runDryEvent;
    this.runDryEvent = null;
    return event;
  }
  private runDryEvent: { knot: string | null } | null = null;

  /**
   * Get current choices
   */
  getChoices(): StoryChoice[] {
    if (!this.story) return [];
    return this.story.currentChoices.map((choice) => ({
      index: choice.index,
      text: choice.text,
      tags: choice.tags || [],
    }));
  }

  /**
   * Continue the story and get the next content
   * Returns raw content - caller decides what to do with it
   */
  continue(): StoryContent {
    if (!this.story) {
      throw new Error("No story loaded");
    }

    if (!this.story.canContinue) {
      return this.buildStoryContent("");
    }

    // Capture knot/stitch context before Continue() as a fallback for lines
    // that end with a divert or END and leave no current pointer afterwards.
    const lineKnot = this.getCurrentKnotName();
    const lineNamedPath = this.namedPathPrefix(this.getCurrentPath());

    // Get the next line of text
    const text = this.story.Continue() || "";

    // Clear accumulated tags on knot change (prevents tag leakage across diverts)
    // Tags within a knot (stitches, multi-line) still accumulate normally.
    // Only clears when the KNOT changes, matching choose() and jumpToKnot() behavior.
    const currentKnot = this.getCurrentKnotName() ?? lineKnot;
    if (currentKnot !== this.lastKnot) {
      this.currentTags = {};
      this.lastKnot = currentKnot;
    }

    // Track the stitch-level location for Flow logging. Prefer the post-step
    // pointer; fall back to the pre-step one for lines that ended on a divert
    // (both null at choice points — keep the last known location).
    this.lastNamedPath =
      this.namedPathPrefix(this.getCurrentPath()) ?? lineNamedPath ?? this.lastNamedPath;

    // Parse tags from this line, then expand $var$ patterns in prose values.
    const lineTags = this.story.currentTags || [];
    const parsedTags = this.expandTagValues(parseTags(lineTags));

    // Merge with current tags (line tags override)
    this.currentTags = { ...this.currentTags, ...parsedTags };

    const result = this.buildStoryContent(text.trim(), parsedTags);
    this.clearPerBeatTags();
    return result;
  }

  /**
   * Clear per-beat tags after each continue() call.
   * Sticky tags (speaker, media, room, etc.) are preserved.
   */
  private clearPerBeatTags(): void {
    for (const tag of PER_BEAT_TAGS) {
      delete this.currentTags[tag];
    }
    // beat_<slot> per-slot turn-to directions are per-beat like # beat:.
    // (direction_<slot> and interjection_topics_<slot> are sticky — not cleared.)
    for (const key of Object.keys(this.currentTags)) {
      if (key.startsWith('beat_')) {
        delete this.currentTags[key];
      }
    }
  }

  /**
   * Clear tags matching a prefix. Used by media() handler to consume
   * media_* tags after reading them (since they're not in PER_BEAT_TAGS).
   */
  clearTagsByPrefix(prefix: string): void {
    for (const key of Object.keys(this.currentTags)) {
      if (key.startsWith(prefix)) {
        delete this.currentTags[key];
      }
    }
  }

  /**
   * Build StoryContent (minimal - no flow state)
   */
  private buildStoryContent(text: string, lineTags: StoryTags = {}): StoryContent {
    return {
      text,
      tags: { ...this.currentTags },
      lineTags: { ...lineTags },
      choices: this.getChoices(),
      canContinue: this.canContinue(),
      isEnd: this.isAtEnd(),
      currentKnot: this.getCurrentKnotName(),
      namedPathsTraversed: this.drainNamedPathsTraversed(),
    };
  }

  /**
   * Drain the fork's per-Continue container-visit record into author-named
   * locations (consecutive duplicates dropped). Draining here — once per
   * built segment — keeps each StoryContent's traversal list scoped to the
   * step(s) that produced it, including the steps a paused async segment ran
   * before its pause.
   */
  private drainNamedPathsTraversed(): string[] {
    const raw = this.story?.visitedContentPathsThisContinue;
    if (!raw || raw.length === 0) return [];
    const named: string[] = [];
    for (const path of raw.splice(0)) {
      const prefix = this.namedPathPrefix(path);
      if (prefix && named[named.length - 1] !== prefix) named.push(prefix);
    }
    return named;
  }

  /**
   * Register an async external function handler
   *
   * These handlers are called when the story invokes the corresponding
   * external function. The story execution pauses until the handler resolves.
   *
   * @param funcName Name of the external function (e.g., "dialogue_text")
   * @param handler Async function to handle the call
   */
  registerAsyncHandler(funcName: string, handler: AsyncExternalHandler): void {
    this.asyncHandlers[funcName] = handler;
  }

  /**
   * Bind all registered async handlers to the story
   *
   * Call this after loading the story but before continuing.
   */
  bindAsyncHandlers(): void {
    if (!this.story) {
      throw new Error("No story loaded");
    }

    for (const [funcName, handler] of Object.entries(this.asyncHandlers)) {
      if (handler && !this.standsDown(funcName)) {
        // Bind as async external - the actual handler is called in continueAsync
        this.story.BindExternalFunctionAsync(funcName, handler, false);
      }
    }
  }

  /**
   * Check if story is paused waiting for async function
   */
  isPausedOnAsync(): boolean {
    return this.story?.isPausedOnAsyncFunction ?? false;
  }

  /**
   * Get the name of the async function we're waiting on
   */
  getPendingAsyncFunction(): string | null {
    return this.story?.pendingAsyncFunctionName ?? null;
  }

  /**
   * Get the arguments for the pending async function
   */
  getPendingAsyncArgs(): unknown[] | null {
    return this.story?.pendingAsyncFunctionArgs ?? null;
  }

  /**
   * Continue the story with async external function support
   *
   * This handles async functions (dialogue_text, media, hud_route, …) by:
   * 1. Detecting when story is paused on async
   * 2. Calling the registered handler
   * 3. Resuming with the result
   *
   * Returns after each Continue() - caller loops until stable point.
   */
  async continueAsync(): Promise<StoryContent> {
    if (!this.story) {
      throw new Error("No story loaded");
    }

    // Handle any pending async function first
    while (this.story.isPausedOnAsyncFunction) {
      const funcName = this.story.pendingAsyncFunctionName!;
      const args = this.story.pendingAsyncFunctionArgs!;

      const handler = this.asyncHandlers[funcName];
      if (!handler) {
        throw new Error(`No handler registered for async function: ${funcName}`);
      }

      // Call the handler and resume with its result
      const result = await handler(...args);
      this.story.ResumeFromAsyncFunction(result);
    }

    // Now continue for one step
    if (!this.story.canContinue) {
      return this.buildStoryContent("", {});
    }

    // Same rationale as continue(): keep the pre-step knot/stitch as a fallback
    // for lines that divert or end and leave no current pointer afterwards.
    const lineKnot = this.getCurrentKnotName();
    const lineNamedPath = this.namedPathPrefix(this.getCurrentPath());
    const text = this.story.Continue() || "";

    // Clear accumulated tags on knot change (same as in continue())
    const currentKnot = this.getCurrentKnotName() ?? lineKnot;
    if (currentKnot !== this.lastKnot) {
      this.currentTags = {};
      this.lastKnot = currentKnot;
    }

    // Track the stitch-level location for Flow logging (see continue()).
    this.lastNamedPath =
      this.namedPathPrefix(this.getCurrentPath()) ?? lineNamedPath ?? this.lastNamedPath;

    const lineTags = this.story.currentTags || [];
    const parsedTags = this.expandTagValues(parseTags(lineTags));
    this.currentTags = { ...this.currentTags, ...parsedTags };

    const result = this.buildStoryContent(text.trim(), parsedTags);
    this.clearPerBeatTags();
    return result;
  }

  /**
   * Force jump to a knot (used for after_exchanges hard cut)
   */
  jumpToKnot(knotName: string, opts?: { ownStep?: boolean }): void {
    if (!this.story) {
      throw new Error("No story loaded");
    }
    const resolvedTarget = this.resolveJumpTarget(knotName);
    this.story.ChoosePathString(resolvedTarget);
    // ownStep: the destination is a detour stitch that must play as its own
    // step even when it is tags-only and diverts to a sibling stitch (a
    // conversation-goal detour returning to its conversation). Arms the
    // fork's one-shot stitch-exit tag flush for the next Continue().
    if (opts?.ownStep) this.story.ArmStitchExitTagFlush();
    // Clear sticky tags only when the KNOT actually changes — same contract
    // as choose()/continue(). A same-knot jump (timer divert or hud_route to
    // a sibling stitch) keeps the knot's sticky tags (# speaker:,
    // # max_exchanges:, ...); wiping them made a timer-reached stitch behave
    // differently from the identical stitch reached via a choice.
    const newKnot = this.getCurrentKnotName() ?? this.lastKnot;
    if (newKnot !== this.lastKnot) {
      this.currentTags = {};
      this.lastKnot = newKnot;
    }
    this.lastNamedPath = this.namedPathPrefix(this.getCurrentPath()) ?? this.lastNamedPath;
  }

  /**
   * Side-effect-free peek at a destination: build a SHADOW Story from the
   * cached compiled JSON + the live state snapshot, jump it to `destPath`,
   * and collect the destination's first segment (text + tags) without
   * touching the live story, its observers, or its error handlers.
   *
   * Used by deterministic speculation (pre-generating the next beat while
   * the player idles). Sync externals (read-only stat getters) come from the
   * caller; every registered async external is bound as a no-op whose PAUSE
   * is itself the stop signal — the shadow never resumes past a framework
   * call, so nothing framework-visible can happen.
   *
   * Returns null when peeking is unavailable (no compiled JSON, bad dest,
   * shadow error). Destination logic that draws randomness (RANDOM(),
   * shuffles) may diverge from the real playthrough — callers must treat the
   * result as a HINT and re-validate at consumption time (the speculation
   * cache key does this by construction).
   */
  peekDestinationSegment(
    target: PeekTarget,
    syncExternals: Record<string, (...args: unknown[]) => unknown> = {},
  ): PeekedSegment | null {
    if (!this.story || !this.compiledJson) return null;
    const label = 'dest' in target ? target.dest : `choice #${target.choiceIndex}`;

    let shadow: Story;
    try {
      shadow = new Story(this.compiledJson);
      // Swallow everything: a shadow failure must never surface as a real
      // story error (and must not populate runDryEvent — this handler is
      // shadow-local, the live handler is untouched).
      shadow.onError = () => {};
      // Bind the FULL framework surface so ValidateExternalBindings passes
      // regardless of what the caller provides: slot getters default to
      // neutral zeros (overridable via syncExternals), every framework/async
      // external becomes a pausing no-op (the pause is the stop signal).
      const slotGetterDefaults: Record<string, (...args: unknown[]) => unknown> = {
        standing: () => 0, willing: () => 0, familiar: () => 0, stat: () => 0,
      };
      for (const [name, handler] of Object.entries({ ...slotGetterDefaults, ...syncExternals })) {
        shadow.BindExternalFunction(name, handler, false);
      }
      if (!(SLOT_WORD_EXTERNAL in syncExternals)) this.bindSlotWordExternal(shadow);
      const asyncNames = new Set<string>([
        ...FRAMEWORK_EXTERNALS.map((e) => e.name),
        ...Object.keys(this.asyncHandlers),
      ]);
      for (const name of asyncNames) {
        if (name in slotGetterDefaults || name in syncExternals) continue;
        if (this.standsDown(name)) continue;
        shadow.BindExternalFunctionAsync(name, async () => "", false);
      }
      shadow.state.LoadJson(this.story.state.toJson());
      if ('dest' in target) {
        shadow.ChoosePathString(this.resolveJumpTarget(target.dest));
      } else {
        if (target.choiceIndex < 0 || target.choiceIndex >= shadow.currentChoices.length) {
          return null;
        }
        // Following the choice by EXECUTION resolves the true destination —
        // Choice.targetPath only names the choice's own branch container.
        shadow.ChooseChoiceIndex(target.choiceIndex);
      }
    } catch (e) {
      console.warn(`[InkEngine] peekDestinationSegment(${label}) failed:`, e);
      return null;
    }

    const text: string[] = [];
    let tags: StoryTags = {};
    const expand = (value: string): string =>
      value.replace(/\$(\w+)\$/g, (match, varName) => {
        const v = shadow.variablesState[varName];
        return v !== undefined && v !== null ? String(v) : match;
      });
    const snapshotVars = (): Record<string, string | number | boolean> => {
      const vars: Record<string, string | number | boolean> = {};
      for (const name of Object.keys(shadow.variablesState)) {
        if (name.startsWith('_') || name.includes('.')) continue;
        const value = shadow.variablesState[name];
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          vars[name] = value;
        }
      }
      return vars;
    };
    const expandTags = (parsed: StoryTags): StoryTags => {
      const out: StoryTags = { ...parsed };
      for (const key of Object.keys(out)) {
        const isExpandable =
          EXPANDABLE_TAG_KEYS.has(key) ||
          key.startsWith('beat_') || key.startsWith('direction_');
        const val = out[key];
        if (isExpandable && typeof val === 'string') {
          out[key] = expand(val);
        }
      }
      if (Array.isArray(out._marks)) {
        out._marks = out._marks.map((m) => expand(m));
      }
      return out;
    };

    // Track the LATEST named location — where the collected segment actually
    // lives. (For a choice peek the first named path is still the SOURCE
    // knot: the choice's branch container.)
    let arrivedPath: string | null = null;
    const noteArrival = (): void => {
      const named = this.namedPathPrefix(
        shadow.state.currentPathString ?? shadow.state.previousPathString ?? null,
      );
      if (named) arrivedPath = named;
    };
    noteArrival();

    const MAX_PEEK_STEPS = 20;
    try {
      for (let step = 0; step < MAX_PEEK_STEPS; step++) {
        if (shadow.isPausedOnAsyncFunction) {
          return { text, tags, stoppedOn: 'async', vars: snapshotVars(), arrivedPath };
        }
        if (!shadow.canContinue) {
          return { text, tags, stoppedOn: shadow.currentChoices.length > 0 ? 'choices' : 'end', vars: snapshotVars(), arrivedPath };
        }
        const line = (shadow.Continue() || '').trim();
        noteArrival();
        const parsed = expandTags(parseTags(shadow.currentTags || []));
        tags = { ...tags, ...parsed };
        if (line === '...') {
          return { text, tags, stoppedOn: 'pause', vars: snapshotVars(), arrivedPath };
        }
        if (line.length > 0) text.push(expand(line));
        if (parsed.beat !== undefined) {
          return { text, tags, stoppedOn: 'beat', vars: snapshotVars(), arrivedPath };
        }
      }
    } catch (e) {
      console.warn(`[InkEngine] peekDestinationSegment(${label}) errored mid-walk:`, e);
      return null;
    }
    return { text, tags, stoppedOn: 'cap', vars: snapshotVars(), arrivedPath };
  }

  private resolveJumpTarget(target: string): string {
    const trimmedTarget = target.trim();
    if (!trimmedTarget || !this.story) return trimmedTarget;

    const candidates = new Set<string>();
    const currentPath = this.getCurrentPath();
    const currentKnot = this.getCurrentKnotName();

    if (!trimmedTarget.includes(".")) {
      const namedPaths = this.findNamedPaths(trimmedTarget);

      for (const namedPath of namedPaths) {
        if (currentPath && (namedPath === currentPath || namedPath.startsWith(`${currentPath}.`))) {
          candidates.add(namedPath);
        }
      }

      for (const namedPath of namedPaths) {
        if (currentKnot && (namedPath === currentKnot || namedPath.startsWith(`${currentKnot}.`))) {
          candidates.add(namedPath);
        }
      }

      for (const namedPath of namedPaths) {
        candidates.add(namedPath);
      }
    }

    candidates.add(trimmedTarget);

    for (const candidate of candidates) {
      return candidate;
    }

    return trimmedTarget;
  }

  private findNamedPaths(targetName: string): string[] {
    if (!this.story) return [];

    type InkContainerLike = {
      name: string | null;
      path: { toString(): string };
      namedContent: Map<string, unknown>;
      content: unknown[];
    };

    const isInkContainer = (value: unknown): value is InkContainerLike => {
      return !!value &&
        typeof value === "object" &&
        "namedContent" in value &&
        "content" in value &&
        "path" in value;
    };

    const visited = new Set<InkContainerLike>();
    const matches = new Set<string>();

    const walk = (container: InkContainerLike): void => {
      if (visited.has(container)) return;
      visited.add(container);

      if (container.name === targetName) {
        matches.add(container.path.toString());
      }

      for (const value of container.namedContent.values()) {
        if (isInkContainer(value)) {
          walk(value);
        }
      }

      for (const child of container.content) {
        if (isInkContainer(child)) {
          walk(child);
        }
      }
    };

    walk(this.story.mainContentContainer as InkContainerLike);
    return Array.from(matches);
  }

  /**
   * Make a choice by index
   */
  choose(index: number): void {
    if (!this.story) {
      throw new Error("No story loaded");
    }

    if (index < 0 || index >= this.story.currentChoices.length) {
      throw new Error(`Invalid choice index: ${index}`);
    }

    // Preserve knot context across choice boundaries so sticky tags survive
    // when the choice leads to another stitch inside the same knot.
    this.lastKnot = this.getCurrentKnotName() ?? this.lastKnot;
    this.story.ChooseChoiceIndex(index);
  }

  /**
   * Get a story variable value
   */
  getVariable(name: string): string | number | boolean | InkList | null {
    if (!this.story) return null;
    const value = this.story.variablesState[name];
    return value ?? null;
  }

  /**
   * Set a story variable value
   */
  setVariable(
    name: string,
    value: string | number | boolean | InkList
  ): void {
    if (!this.story) {
      throw new Error("No story loaded");
    }
    this.story.variablesState[name] = value;
  }

  /**
   * Get all story variables (non-metadata, non-internal)
   * Returns variables like player_name, story_location, etc.
   */
  getStoryVariables(): Record<string, string | number | boolean> {
    if (!this.story) return {};

    const variables: Record<string, string | number | boolean> = {};
    const allVars = Object.keys(this.story.variablesState);

    for (const name of allVars) {
      // Skip metadata variables (start with _)
      if (name.startsWith("_")) continue;
      // Skip character property variables (contain .)
      if (name.includes(".")) continue;

      const value = this.story.variablesState[name];
      if (value !== undefined && value !== null) {
        // Only include primitive types (string, number, boolean)
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
          variables[name] = value;
        }
      }
    }

    return variables;
  }

  /**
   * Expand variable references in text using current story variables.
   * Replaces $variable_name$ patterns with their actual values.
   *
   * Note: We use $var$ syntax instead of {var} because Ink's {var} syntax
   * doesn't work inside tags (# beat:, etc). The Ink parser treats {var}
   * as expressions in tags, causing truncation or parse errors.
   */
  expandVariables(text: string): string {
    if (!this.story) return text;

    return text.replace(/\$(\w+)(?:\.(\w+))?\$/g, (match, varName: string, key?: string) => {
      // `$vendor.she$` / `$player.them$` — names and pronouns (1.14).
      if (key !== undefined) {
        const known =
          varName === PLAYER_OWNER ||
          this.preprocessResult?.characterSlots.some((s) => s.name === varName);
        const parsed = parseSlotWordKey(key);
        if (!known || !parsed || (varName === PLAYER_OWNER && parsed.kind !== "pronoun")) return match;
        return this.resolveSlotWordFor(varName, key);
      }
      const value = this.story!.variablesState[varName];
      if (value !== undefined && value !== null) {
        return String(value);
      }
      return match; // Keep original if variable not found
    });
  }

  /**
   * Expand $var$ patterns in prose tag values (media, beat, scene, sfx, etc.).
   * Called immediately after parseTags() so all downstream tag readers see
   * expanded values. Structural tags (max_exchanges, timer_style, etc.) are
   * left untouched — see EXPANDABLE_TAG_KEYS.
   */
  expandTagValues(tags: StoryTags): StoryTags {
    if (!this.story) return tags;
    const out: StoryTags = { ...tags };
    for (const key of EXPANDABLE_TAG_KEYS) {
      const val = out[key];
      if (typeof val === 'string') {
        out[key] = this.expandVariables(val);
      }
    }
    // room is string[] by the time expansion runs (parseTags splits it).
    // Expand each token, re-split (a VAR may hold "a, b"), drop empties so
    // `# room: guard, $wire$` with an empty wire contributes nothing.
    if (Array.isArray(out.room)) {
      out.room = out.room
        .map((token) => this.expandVariables(token))
        .flatMap((token) => token.split(','))
        .map((token) => token.trim())
        .filter((token) => token.length > 0);
    }
    // The # mark: outline is prose per line (a $var$ may name the sister).
    if (Array.isArray(out._marks)) {
      out._marks = out._marks.map((m) => this.expandVariables(m));
    }
    // Per-slot prose tag families: beat_<slot> (turn-to direction) and
    // direction_<slot> (standing direction) are prose by definition.
    for (const key of Object.keys(out)) {
      if (key.startsWith('beat_') || key.startsWith('direction_')) {
        const val = out[key];
        if (typeof val === 'string') {
          out[key] = this.expandVariables(val);
        }
      }
    }
    return out;
  }

  /**
   * Story metadata VARs (`_title`, `_memory_scope`, …) keyed WITHOUT the
   * leading underscore. The key list is the registry's STORY_METADATA_VARS —
   * the same list the Rust launcher parser is pinned to.
   */
  getMetadata(): Record<string, string> {
    if (!this.story) return {};

    const metadata: Record<string, string> = {};
    for (const { name } of STORY_METADATA_VARS) {
      const value = this.story.variablesState[name];
      if (value !== undefined && value !== null) {
        metadata[name.slice(1)] = String(value);
      }
    }

    return metadata;
  }

  /**
   * Observe a variable for changes
   */
  observeVariable(
    name: string,
    callback: (varName: string, newValue: unknown) => void
  ): void {
    if (!this.story) {
      throw new Error("No story loaded");
    }
    this.story.ObserveVariable(name, callback);
  }

  /**
   * Get current path in the story (for debugging)
   */
  getCurrentPath(): string | null {
    if (!this.story) return null;
    // At choice points, ink sets currentPathString to null (pointer is "no further content").
    // previousPathString still points at the last executed instruction, which preserves
    // knot context for scene-change detection and tag reset logic.
    return this.story.state.currentPathString ?? this.story.state.previousPathString ?? null;
  }
}

// Singleton instance for the current story
let currentEngine: InkEngine | null = null;

/**
 * Get or create the current InkEngine instance
 */
export function getInkEngine(): InkEngine {
  if (!currentEngine) {
    currentEngine = new InkEngine();
  }
  return currentEngine;
}

/**
 * Reset the engine instance (for testing or switching stories)
 */
export function resetInkEngine(): void {
  currentEngine = null;
}

// ============================================================
// Types that StoryPlayer will use for flow control
// Exported here for convenience, but managed by StoryPlayer
// ============================================================

/**
 * Dialogue settings that persist (sticky) until changed
 */
export interface DialogueSettings {
  type: "conversation" | "monologue";
  maxExchanges: number;  // -1 = infinite, 0 = "speak once, show choices"
  showChoices: "always" | "after_max" | "never";
  maxStatements?: number;  // Monologue: total statements (default 5 without marks; capped at 30)
  /** True when # max_statements: was authored (vs the type default) — with
   *  # mark: lines and no explicit count, the plan uses one per mark. */
  maxStatementsExplicit?: boolean;
  maxInterrupts?: number;  // Monologue: player interjections allowed (runtime default 0 = no box)
  words?: number;          // Monologue: soft target words per statement
  gap?: GapSpec;           // Monologue: auto-play gate between statements
}

/**
 * Per-beat dialogue info (non-sticky)
 */
export interface DialogueBeatInfo {
  beat?: string;  // The beat instruction
  goal?: string;
  goalChoice?: string;  // The choice text to auto-select
  afterExchanges?: { count: number; knot: string };  // Hard cut config
  /** # input_var: — Ink VAR that receives the next typed input / interjection. */
  inputVar?: string;
  /** Monologue outline (# mark: lines, document order, $var$-expanded, raw overrides kept). */
  marks?: ParsedMark[];
  /** # on_goal: bare knot name (divert taken when an interjection meets # goal:). */
  onGoal?: string;
  /** # on_interrupt: classified lane. */
  onInterrupt?: OnInterruptSpec;
  /** Raw # option: values (for # on_reply: decide / # on_interrupt: decide); the runtime parses them. */
  options?: string[];
  /** # on_reply: decide — every typed line is classified against `options`
   *  before the character answers (conversation goals; 1.15). */
  onReplyDecide?: boolean;
  /** # exchanges_aware: true — the character is told how many tries the
   *  player has left in this conversation (private pacing; 1.13). */
  exchangesAware?: boolean;
}

/**
 * Info about a pending LLM generation point
 */
export interface LLMGenerationInfo {
  speaker: string;        // From # speaker: tag
  beat: string;           // From # beat: tag ("" for a marks-only monologue)
  goal?: string;          // From # goal: tag (optional)
  maxStatements?: number; // From # max_statements: tag (monologue default 5)
  type?: string;          // From # type: tag (monologue, conversation, etc.)
  marks?: string[];       // From # mark: tags (raw, expanded) — monologue outline
  exchangesAware?: boolean; // From # exchanges_aware: true (1.13)
}

/**
 * Default dialogue settings
 */
export const DEFAULT_DIALOGUE_SETTINGS: DialogueSettings = {
  type: "conversation",
  maxExchanges: 3,
  showChoices: "always",
};

/**
 * Parse dialogue settings from tags
 * Utility function for StoryPlayer to use
 */
export function parseDialogueSettings(
  tags: StoryTags,
  current: DialogueSettings
): DialogueSettings {
  const result = { ...current };

  if (tags.type) {
    const type = tags.type.toLowerCase();
    if (type === "monologue" || type === "conversation") {
      result.type = type;
    }
  }

  if (tags.max_exchanges) {
    const val = tags.max_exchanges.toLowerCase();
    if (val === "infinite" || val === "-1") {
      result.maxExchanges = -1;
    } else {
      const num = parseInt(val, 10);
      if (!isNaN(num)) {
        result.maxExchanges = num;  // 0 means "speak once, show choices"
      }
    }
  }

  if (tags.show_choices) {
    const val = tags.show_choices.toLowerCase();
    if (val === "always" || val === "after_max" || val === "never") {
      result.showChoices = val;
    }
  }

  // Parse max_statements for monologue mode (clamped to the 1..30 cap).
  if (tags.max_statements !== undefined) {
    const parsed = parseInt(String(tags.max_statements), 10);
    if (!isNaN(parsed) && parsed > 0) {
      result.maxStatements = Math.min(parsed, MAX_STATEMENTS_CAP);
      result.maxStatementsExplicit = true;
    }
  }

  // Default maxStatements for monologue type
  if (result.type === "monologue" && result.maxStatements === undefined) {
    result.maxStatements = DEFAULT_MAX_STATEMENTS;
  }

  if (tags.max_interrupts !== undefined) {
    const parsed = parseInt(String(tags.max_interrupts), 10);
    if (!isNaN(parsed) && parsed >= 0) {
      result.maxInterrupts = parsed;
    }
  }

  if (tags.words !== undefined) {
    const parsed = parseInt(String(tags.words), 10);
    if (!isNaN(parsed) && parsed > 0) {
      result.words = parsed;
    }
  }

  if (typeof tags.gap === "string") {
    const gap = parseGapTag(tags.gap);
    if (gap) result.gap = gap;
  }

  return result;
}

/**
 * Parse dialogue beat info from tags
 * Utility function for StoryPlayer to use
 */
export function parseDialogueBeat(tags: StoryTags): DialogueBeatInfo {
  const result: DialogueBeatInfo = {};

  if (tags.beat) {
    result.beat = tags.beat;
  }

  if (tags.goal) {
    result.goal = tags.goal;
  }

  if (tags.goal_choice) {
    // Extract choice text from [Choice Text] format
    const match = tags.goal_choice.match(/^\[(.+)\]$/);
    if (match) {
      result.goalChoice = match[1];
    } else {
      result.goalChoice = tags.goal_choice;
    }
  }

  if (tags.after_exchanges) {
    // Parse "N -> knot_name" format
    const match = tags.after_exchanges.match(/^(\d+)\s*->\s*(.+)$/);
    if (match) {
      const target = match[2].trim();
      if (!target) return result;
      result.afterExchanges = {
        count: parseInt(match[1], 10),
        knot: target,
      };
    }
  }

  if (typeof tags.input_var === "string" && tags.input_var.trim()) {
    result.inputVar = tags.input_var.trim();
  }

  if (Array.isArray(tags._marks) && tags._marks.length > 0) {
    result.marks = tags._marks.map(parseMarkTag);
  }

  if (typeof tags.on_goal === "string") {
    const m = tags.on_goal.match(/^->\s*([A-Za-z_][\w.]*)\s*$/);
    if (m) result.onGoal = m[1];
  }

  if (typeof tags.on_interrupt === "string") {
    const spec = classifyOnInterrupt(tags.on_interrupt);
    if (spec) result.onInterrupt = spec;
  }

  if (Array.isArray(tags._options) && tags._options.length > 0) {
    result.options = [...tags._options];
  }

  if (typeof tags.on_reply === "string" && tags.on_reply.trim().toLowerCase() === "decide") {
    result.onReplyDecide = true;
  }

  if (tags.exchanges_aware === "true") {
    result.exchangesAware = true;
  }

  return result;
}

/**
 * Parse the combined passive-timer-gate form of the `# timer:` tag value,
 * e.g. `10 -> next_scene`. The presence of `->` is what switches `# timer:`
 * from named-timer mode into passive-gate mode.
 *
 * Returns null when the value has no `->` (named-timer mode — unchanged).
 * Otherwise returns the duration string (left of the arrow; may be empty, in
 * which case the caller falls back to `# timer_duration:` / the default) and
 * the destination knot name (right of the arrow). The `->` survives tag
 * parsing as plain text: `$var$` expansion (timer tags are expandable since
 * 1.11) only rewrites `$name$` patterns, so `$secs$ -> next` becomes
 * `12 -> next` and the arrow is untouched.
 */
export function parseTimerGate(value?: string): { duration: string; destination: string } | null {
  if (!value || !value.includes('->')) return null;
  const arrowIndex = value.indexOf('->');
  const duration = value.slice(0, arrowIndex).trim();
  const destination = value.slice(arrowIndex + 2).trim();
  if (!destination) return null;
  return { duration, destination };
}

/**
 * Ink timer_duration numeric values are authored in seconds.
 * Preset names (short, medium, etc.) pass through unchanged.
 */
export function parseInkTimerDuration(duration?: string): number | string {
  if (!duration) return "medium";

  const trimmed = duration.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return parseFloat(trimmed) * 1000;
  }

  return trimmed;
}

/**
 * Convert an Ink function's duration argument (SECONDS — decimals allowed,
 * e.g. `pacing_pause(1.5)`) to milliseconds. Every time value an author writes
 * in Ink is seconds; milliseconds exist only behind this boundary. Accepts an
 * Ink int/float or a numeric string (a `$var$`-expanded value); anything else
 * returns NaN so the caller falls back to its default.
 */
export function inkSecondsToMs(value: unknown): number {
  const n = typeof value === "number"
    ? value
    : typeof value === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value)
      ? parseFloat(value)
      : NaN;
  return Number.isFinite(n) ? n * 1000 : NaN;
}

/**
 * Parse an Ink-authored duration into milliseconds.
 * Accepts preset names or numeric seconds. Always returns ms.
 * Used by QTE functions where we need a concrete number, not a preset string.
 */
export function parseInkDurationMs(value?: string): number {
  if (!value) return 3000;

  const presets: Record<string, number> = {
    very_short: 1500,
    short: 3000,
    medium: 5000,
    long: 8000,
    very_long: 12000,
  };

  const trimmed = value.trim();
  if (trimmed in presets) return presets[trimmed];

  const num = parseFloat(trimmed);
  if (!isNaN(num)) return num * 1000; // seconds → ms

  return 3000; // default
}

/**
 * Extract LLM generation info from tags
 * Returns null if not a generation point (no beat tag)
 */
export function extractGenerationInfo(tags: StoryTags): LLMGenerationInfo | null {
  // A monologue outline (# mark: lines) is a generation point even without a
  // # beat: — the marks ARE the direction. Conversation beats still need # beat:.
  const marks = Array.isArray(tags._marks) && tags._marks.length > 0 ? [...tags._marks] : undefined;
  if (!tags.beat && !marks) return null;

  const maxStatementsStr = typeof tags.max_statements === 'string' ? tags.max_statements : undefined;

  return {
    speaker: typeof tags.speaker === 'string' ? tags.speaker : "",
    beat: typeof tags.beat === 'string' ? tags.beat : "",
    goal: typeof tags.goal === 'string' ? tags.goal : undefined,
    type: typeof tags.type === 'string' ? tags.type : undefined,
    maxStatements: maxStatementsStr ? parseInt(maxStatementsStr, 10) : undefined,
    marks,
    ...(tags.exchanges_aware === "true" ? { exchangesAware: true } : {}),
  };
}
