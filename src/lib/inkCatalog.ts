/**
 * Ink documentation catalog — the normalized, machine-checked surface behind
 * the authoring-kit docs (`authoring-kit/docs/`).
 *
 * DERIVATION, NEVER A FORK: names, grammars, lifecycle, status, and signatures
 * all come from the live registry (`inkTagRegistry.ts`) and preprocessor
 * (`inkPreprocessor.ts`). The ONLY hand-maintained metadata (keywords, related
 * links, pitfalls, examples, prose) lives in `inkCatalogNotes.ts`, keyed by
 * catalog id; `inkCatalog.test.ts` fails the build when the two drift
 * (missing notes, orphan notes, dead links, dead evidence paths).
 *
 * Only `status: "implemented"` entries get reference pages — the docs cover
 * shipping features only. Reserved surface is summarized on ONE compact
 * do-not-use page (`reference/reserved.md`) and never documented as working.
 */

import {
  TAG_REGISTRY,
  TAG_FAMILIES,
  RESERVED_FUTURE_EXTERNALS,
  RESERVED_EXTERNAL_PREFIXES,
  RESERVED_EXTERNAL_FAMILY_PREFIXES,
  RESERVED_TAG_PREFIXES,
  RESERVED_TAG_NAMES,
  BLOCK_NAMES,
  AUTHOR_BLOCK_NAMES,
  RESERVED_VAR_PREFIXES,
  STORY_METADATA_VARS,
  AUTHOR_TAG_PREFIX,
  PLAYER_IDENTITY_VARS,
  RESERVED_IDENTIFIERS,
  RESERVED_KEYWORDS,
  type TagEntry,
  type TagLifecycle,
  type TagClearedBy,
  type ValueGrammar,
} from "./inkTagRegistry";
import { FRAMEWORK_EXTERNALS, FRAMEWORK_RESULT_VARS } from "./inkPreprocessor";
import { LINT_RULES } from "./inkLint";
import {
  CATALOG_NOTES,
  CONCEPT_ENTRIES,
  BLOCK_ENTRIES,
  RECIPES,
  type CatalogNote,
  type SnippetRef,
} from "./inkCatalogNotes";

/**
 * Public API label rendered into every generated doc: the Agentic Ink
 * version this build implements. Bump it with each additive 2.x minor and
 * regenerate the docs.
 */
export const PUBLIC_API_LABEL = "2.0";

export type CatalogKind =
  | "tag"
  | "tag-family"
  | "function"
  | "var"
  | "block"
  | "concept"
  | "diagnostic"
  | "recipe";

export interface CatalogEntry {
  /** Stable id: "tag:input_var", "fn:media", "var:_player_name", … */
  readonly id: string;
  readonly kind: CatalogKind;
  /** Authored spelling: "# input_var:", "media(source)", "_player_name". */
  readonly name: string;
  readonly status: "implemented" | "reserved";
  /** Bundle-relative doc page that documents this entry. */
  readonly docPath: string;
  /** One-line summary (registry `doc` verbatim where derived). */
  readonly summary: string;
  readonly lifecycle?: TagLifecycle;
  readonly clearedBy?: TagClearedBy;
  readonly grammar?: ValueGrammar;
  readonly signature?: string;
  readonly defaultValue?: string;
  readonly expandable?: boolean;
  /** Hand-authored augmentation (undefined only for reserved surface). */
  readonly note?: CatalogNote;
}

/** A natural-language task pointing at a recipe page (index.json `tasks[]`). */
export interface RecipeEntry {
  readonly id: string;
  /** The task phrased the way a user would ask for it. */
  readonly task: string;
  readonly docPath: string;
  readonly keywords: readonly string[];
  /** Fixture directory the recipe's snippets are extracted from. */
  readonly fixture: string;
  /** Catalog ids this recipe teaches (rendered as related links). */
  readonly teaches: readonly string[];
}

// ── Page grouping ───────────────────────────────────────────────────────────
// Default: every implemented tag gets its own page reference/tags/<key>.md
// (filename == symbol — a model can construct the path from the tag it is
// looking at). Tags that only make sense as options of one feature share
// that feature's page so the full picture fits one small read.

const TAG_PAGE_GROUPS: Readonly<Record<string, string>> = {
  // Word-wheel family — one feature, one page.
  wheel: "wheel", wheel_slot: "wheel", wheel_x: "wheel", wheel_y: "wheel",
  wheel_up: "wheel", wheel_up_right: "wheel", wheel_right: "wheel",
  wheel_down_right: "wheel", wheel_down: "wheel", wheel_down_left: "wheel",
  wheel_left: "wheel", wheel_up_left: "wheel", wheel_mood: "wheel",
  wheel_mode: "wheel", wheel_options: "wheel", wheel_static: "wheel",
  wheel_show_axes: "wheel", wheel_color_code: "wheel", wheel_enabled: "wheel",
  wheel_topics: "wheel",
  // Options consumed by the media() handler alongside # media:.
  media_transition: "media-options", media_effect: "media-options",
  media_loop: "media-options", media_start: "media-options",
  media_end: "media-options", media_persistent: "media-options",
  media_threshold: "media-options", media_not: "media-options",
  media_from: "media-options", media_type: "media-options",
  media_fit: "media-options",
  // Playlist cycling (tag and function forms share the feature page).
  media_next: "media-cycle", media_prev: "media-cycle",
  media_random: "media-cycle",
  // Timer appearance/behavior options riding a # timer:.
  timer_scope: "timer-options", timer_duration: "timer-options",
  timer_fail: "timer-options", timer_stop: "timer-options",
  timer_style: "timer-options", timer_visible: "timer-options",
  timer_warning: "timer-options", timer_urgency: "timer-options",
  timer_position: "timer-options",
  // Rhythm, QTE, HUD, scoring, decide, outfits — one page per feature.
  metronome_bpm: "metronome", metronome_sound: "metronome",
  metronome_beats: "metronome", metronome_duration: "metronome",
  metronome_stop: "metronome",
  qte_attempts: "qte", qte_time_penalty: "qte", qte_fail_effect: "qte",
  hud_action: "hud", hud_disable: "hud", hud_enable: "hud",
  hud_clear: "hud", hud_uses: "hud", hud_output: "hud", hud_cooldown: "hud",
  llm_scoring: "scoring", score_hints: "scoring", score_var: "scoring",
  score_range: "scoring", standing_target: "scoring",
  trait_observer: "scoring", score_hidden: "scoring", score_label: "scoring",
  decide: "decide", decide_var: "decide", option: "decide",
  outfit: "outfit", outfit_for: "outfit", outfit_not: "outfit",
  outfit_series: "outfit", outfit_transition: "outfit",
  outfit_request: "outfit-request", outfit_request_for: "outfit-request",
  on_unresolved: "outfit-request",
  outfit_menu: "outfit-menu", outfit_menu_for: "outfit-menu",
  // Death screen — message + hint are one feature, one page.
  death: "death", death_hint: "death",
  // Memory scope/storage switches — one page; event/recall are big enough
  // to stand alone.
  no_memory: "memory-scope", memory_scope: "memory-scope",
  memory_store: "memory-scope", memory_horizon: "memory-scope",
};

const FN_PAGE_GROUPS: Readonly<Record<string, string>> = {
  qte_prompt: "qte", qte_sequence: "qte", qte_mash: "qte", qte_choice: "qte",
  timer_cancel: "timer-control", timer_pause: "timer-control",
  timer_resume: "timer-control", timer_stop: "timer-control",
  metronome_set_bpm: "metronome", metronome_stop: "metronome",
  media_next: "media-cycle", media_prev: "media-cycle",
  media_random: "media-cycle",
  pacing_pause: "pacing", pacing_speed: "pacing",
  screen_shake: "screen-effects", screen_flash: "screen-effects",
};

export function tagDocPath(key: string): string {
  return `reference/tags/${TAG_PAGE_GROUPS[key] ?? key}.md`;
}

export function functionDocPath(name: string): string {
  return `reference/functions/${FN_PAGE_GROUPS[name] ?? name}.md`;
}

export const RESERVED_DOC_PATH = "reference/reserved.md";
export const RESULT_VARS_DOC_PATH = "reference/variables/result-vars.md";
export const FAMILIES_DOC_PATH = "reference/tags/families.md";

// ── Catalog assembly ────────────────────────────────────────────────────────

function grammarSummary(v: ValueGrammar): string {
  switch (v.kind) {
    case "enum":
      return v.values.join(" | ");
    case "compound":
      return v.pattern;
    case "flag":
      return "(valueless)";
    default:
      return v.kind;
  }
}

export function buildCatalog(): CatalogEntry[] {
  const entries: CatalogEntry[] = [];

  // Tags (skip parser-internal accumulator keys — never authored).
  for (const [key, raw] of Object.entries(
    TAG_REGISTRY as Record<string, TagEntry>,
  )) {
    if (raw.internal) continue;
    if (raw.status === "deprecated-alias") continue;
    const id = `tag:${key}`;
    entries.push({
      id,
      kind: "tag",
      name: `# ${key}:`,
      status: raw.status === "implemented" ? "implemented" : "reserved",
      docPath: raw.status === "implemented" ? tagDocPath(key) : RESERVED_DOC_PATH,
      summary: raw.doc,
      lifecycle: raw.lifecycle,
      clearedBy: raw.clearedBy,
      grammar: raw.value,
      expandable: raw.expandable === true,
      note: CATALOG_NOTES[id],
    });
  }

  for (const family of TAG_FAMILIES) {
    const id = `family:${family.prefix}`;
    entries.push({
      id,
      kind: "tag-family",
      name: `# ${family.prefix}<slot>:`,
      status: family.status === "implemented" ? "implemented" : "reserved",
      docPath: FAMILIES_DOC_PATH,
      summary: family.doc,
      lifecycle: family.lifecycle,
      clearedBy: family.clearedBy,
      grammar: family.value,
      expandable: family.expandable === true,
      note: CATALOG_NOTES[id],
    });
  }

  for (const ext of FRAMEWORK_EXTERNALS) {
    const id = `fn:${ext.name}`;
    entries.push({
      id,
      kind: "function",
      name: ext.signature,
      status: "implemented",
      docPath: functionDocPath(ext.name),
      summary: CATALOG_NOTES[id]?.summary ?? "",
      signature: ext.signature,
      note: CATALOG_NOTES[id],
    });
  }

  for (const rv of FRAMEWORK_RESULT_VARS) {
    const id = `var:${rv.name}`;
    entries.push({
      id,
      kind: "var",
      name: rv.name,
      status: "implemented",
      docPath: RESULT_VARS_DOC_PATH,
      summary: CATALOG_NOTES[id]?.summary ?? "",
      defaultValue: rv.default,
      note: CATALOG_NOTES[id],
    });
  }

  for (const name of PLAYER_IDENTITY_VARS) {
    const id = `var:${name}`;
    entries.push({
      id,
      kind: "var",
      name,
      status: "implemented",
      docPath: `reference/variables/${name}.md`,
      summary: CATALOG_NOTES[id]?.summary ?? "",
      note: CATALOG_NOTES[id],
    });
  }

  for (const block of BLOCK_ENTRIES) {
    entries.push({
      id: block.id,
      kind: "block",
      name: block.name,
      status: "implemented",
      docPath: block.docPath,
      summary: block.summary,
      note: CATALOG_NOTES[block.id],
    });
  }

  for (const concept of CONCEPT_ENTRIES) {
    entries.push({
      id: concept.id,
      kind: "concept",
      name: concept.name,
      status: "implemented",
      docPath: concept.docPath,
      summary: concept.summary,
      note: CATALOG_NOTES[concept.id],
    });
  }

  // Reserved surface — one compact appendix entry per name so the index can
  // answer "is X a thing?" with "reserved, do not use".
  for (const ext of RESERVED_FUTURE_EXTERNALS) {
    entries.push({
      id: `fn:${ext.name}`,
      kind: "function",
      name: ext.signature,
      status: "reserved",
      docPath: RESERVED_DOC_PATH,
      summary: "Reserved for a future release — do not use.",
      signature: ext.signature,
    });
  }

  for (const rule of LINT_RULES) {
    const id = `diag:${rule}`;
    entries.push({
      id,
      kind: "diagnostic",
      name: rule,
      status: "implemented",
      docPath: `diagnostics/${rule}.md`,
      summary: CATALOG_NOTES[id]?.summary ?? "",
      note: CATALOG_NOTES[id],
    });
  }

  for (const recipe of RECIPES) {
    entries.push({
      id: `recipe:${recipe.id}`,
      kind: "recipe",
      name: recipe.task,
      status: "implemented",
      docPath: recipe.docPath,
      summary: recipe.task,
      note: {
        summary: recipe.task,
        keywords: recipe.keywords,
        related: recipe.teaches,
        evidence: [`stories/${recipe.fixture}/${recipe.fixture}.ink`],
      },
    });
  }

  return entries;
}

/** Reserved-name data for the reserved.md appendix renderer. */
export function reservedSurface() {
  return {
    tags: Object.entries(TAG_REGISTRY as Record<string, TagEntry>)
      .filter(([, v]) => v.status === "reserved")
      .map(([k, v]) => ({ name: `# ${k}:`, doc: v.doc })),
    externals: RESERVED_FUTURE_EXTERNALS.map((e) => e.signature),
    tagNames: RESERVED_TAG_NAMES.map((n) => `# ${n}:`),
    tagPrefixes: RESERVED_TAG_PREFIXES,
    blockNames: BLOCK_NAMES,
    authorBlockNames: AUTHOR_BLOCK_NAMES,
    varPrefixes: RESERVED_VAR_PREFIXES,
    externalPrefixes: RESERVED_EXTERNAL_PREFIXES,
    externalFamilyPrefixes: RESERVED_EXTERNAL_FAMILY_PREFIXES,
    metadataVars: STORY_METADATA_VARS.map((v) => v.name),
    authorTagPrefix: AUTHOR_TAG_PREFIX,
    identifiers: RESERVED_IDENTIFIERS,
    keywords: RESERVED_KEYWORDS,
  };
}

export { RECIPES };
export type { CatalogNote, SnippetRef };

/** Convenience: grammar rendered for tables. */
export { grammarSummary };
