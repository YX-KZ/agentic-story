/**
 * Pure helpers extracted from StoryPlayer.svelte (P3.2a) so the real logic is
 * unit-testable. StoryPlayer imports these back — the component keeps every
 * side effect (engine variable writes, Transparency logging, Svelte state);
 * only the decision/parsing cores live here. Behavior must match the
 * pre-extraction component code exactly.
 */

import type {
  Character,
  CompactedMemories,
  OutfitItem,
  RawMoment,
  StoryMedia,
} from "$lib/bridge";
import type { MediaOptionField, StoryTags } from "$lib/inkTagRegistry";
import type { CharacterSlotDefinition } from "$lib/inkEngine";
import type { InlineSlotInput } from "$lib/bridge";
import { compressForPrompt, stripCodeFence } from "$lib/dialoguePrompt";
import {
  findOutfitItem,
  findTransitionInto,
  outfitCount,
  resolveOutfitFolder,
  resolveOutfitLabel,
  resolveOutfitRequestDesc,
  resolveOutfitRequestLabel,
  resolveTransitionFolder,
  seriesStates,
} from "$lib/outfitSelector";
import {
  isPathUnderFolder,
  isReservedThumbnail,
  normalizeMediaPath,
  pathInAllowedFolders,
} from "$lib/mediaService";
import type { SelectionOption } from "$lib/selectionList";

// ── Stat deltas ─────────────────────────────────────────────────────────────

/**
 * Parse delta notation for stat changes.
 * Handles: +10, -5, =50, +2d6, -1d4, +ran(5,15)
 *
 * `rng` defaults to Math.random; tests inject a stub for deterministic
 * dice/ran results.
 */
export function parseDelta(
  deltaStr: string,
  rng: () => number = Math.random
): { value: number; isAbsolute: boolean } {
  const trimmed = deltaStr.trim();

  // Absolute set
  if (trimmed.startsWith("=")) {
    const value = parseInt(trimmed.slice(1), 10);
    return { value: isNaN(value) ? 0 : value, isAbsolute: true };
  }

  const sign = trimmed.startsWith("-") ? -1 : 1;
  const valueStr = trimmed.replace(/^[+\-]/, "");

  // Dice notation: NdM
  const diceMatch = valueStr.match(/^(\d+)d(\d+)$/);
  if (diceMatch) {
    const count = parseInt(diceMatch[1], 10);
    const sides = parseInt(diceMatch[2], 10);
    let total = 0;
    for (let i = 0; i < count; i++) {
      total += Math.floor(rng() * sides) + 1;
    }
    return { value: sign * total, isAbsolute: false };
  }

  // Random range: ran(min,max)
  const ranMatch = valueStr.match(/^ran\((\d+),(\d+)\)$/);
  if (ranMatch) {
    const min = parseInt(ranMatch[1], 10);
    const max = parseInt(ranMatch[2], 10);
    const result = Math.floor(rng() * (max - min + 1)) + min;
    return { value: sign * result, isAbsolute: false };
  }

  // Fixed number
  const fixedValue = parseInt(valueStr, 10);
  return { value: sign * (isNaN(fixedValue) ? 0 : fixedValue), isAbsolute: false };
}

// ── Outfit series ───────────────────────────────────────────────────────────

/**
 * The parsing/clamp core of # outfit_series: — `+N` / `-N` delta or absolute
 * 1-based index, clamped to [1, count]. Returns null on an unparseable value
 * (the caller warns and ignores the tag). Note this deliberately accepts only
 * the plain forms; dice/ran deltas are `# stat:`-only per the frozen grammar.
 */
export function computeOutfitSeriesStep(
  raw: string,
  currentIndex: number,
  count: number
): { next: number; wasClamped: boolean } | null {
  const trimmed = (raw ?? "").trim();

  let nextIndex: number;
  if (/^[+-]\d+$/.test(trimmed)) {
    // Delta form (+N / -N).
    nextIndex = currentIndex + parseInt(trimmed, 10);
  } else if (/^\d+$/.test(trimmed)) {
    // Absolute 1-based index.
    nextIndex = parseInt(trimmed, 10);
  } else {
    return null;
  }

  const clamped = Math.max(1, Math.min(count, nextIndex));
  return { next: clamped, wasClamped: clamped !== nextIndex };
}

/** The full set of auto-injected outfit VAR writes for one slot. */
export interface OutfitVarWrites {
  /** `${slot}_outfit`, `${slot}_outfit_label`, … → value to set. */
  vars: Record<string, string | number | boolean>;
  /** Absolute layer folder ("" for inline characters). */
  folderAbs: string;
  /**
   * True when the layer FOLDER changed (P2A.4): the caller must drop the
   * media playlist + sticky-# media: marker so the next # media_next /
   * re-declared # media: rebuilds scoped to the new tier.
   */
  resetPlaylist: boolean;
}

/**
 * Pure core of writeOutfitVars: resolve the outfit item and produce the VAR
 * writes + the P2A.4 playlist-reset decision. Returns null for an unknown
 * outfit id (caller warns). `prevFolder` is the current value of
 * `${slot}_outfit_folder` before the change.
 */
export function computeOutfitVarWrites(
  slotName: string,
  character: Character,
  outfitId: string,
  index1Based: number,
  prevFolder: unknown,
  hasAssets: (folderAbs: string) => boolean = () => false
): OutfitVarWrites | null {
  const outfit = character.definition.outfit;
  const item = findOutfitItem(outfit, outfitId);
  if (!item) return null;

  const count = outfitCount(item);
  const clamped = Math.max(1, Math.min(count, index1Based));
  const label = resolveOutfitLabel(item, clamped);
  const folderRel = resolveOutfitFolder(item, clamped);
  const folderAbs = `${character.path}/${folderRel}`;

  // `_outfit_has_transition`: a transition into the NEXT state exists in the
  // character definition *and* has indexed images. Purely advisory for writer
  // logic — the
  // # outfit_transition tag re-checks assets itself at fire time.
  const edgeFolderAbs = transitionEdgeFolderAbs(character, item, clamped + 1);
  const hasTransition =
    clamped < count &&
    findTransitionInto(item, clamped + 1) !== null &&
    edgeFolderAbs !== "" &&
    hasAssets(edgeFolderAbs);

  return {
    vars: {
      [`${slotName}_outfit`]: item.id,
      [`${slotName}_outfit_label`]: label,
      [`${slotName}_outfit_folder`]: folderAbs,
      [`${slotName}_outfit_index`]: clamped,
      [`${slotName}_outfit_count`]: count,
      [`${slotName}_outfit_at_start`]: clamped === 1,
      [`${slotName}_outfit_at_end`]: clamped === count,
      [`${slotName}_outfit_has_transition`]: hasTransition,
    },
    folderAbs,
    resetPlaylist: Boolean(folderAbs) && folderAbs !== prevFolder,
  };
}

/**
 * The VAR writes that UN-WEAR a slot's outfit — the state a slot is in before
 * any `# outfit:` fires and after `# outfit: none`. Mirrors the preprocessor's
 * injected defaults (empty id/label/folder, index=count=1, at_start=at_end=
 * true, no transition), so media search falls back to the bare character-root
 * scope. `prevFolder` is the current `${slot}_outfit_folder`; the playlist is
 * reset when it was non-empty (the layer folder is changing away).
 */
export function computeOutfitClearVars(
  slotName: string,
  prevFolder: unknown
): OutfitVarWrites {
  return {
    vars: {
      [`${slotName}_outfit`]: "",
      [`${slotName}_outfit_label`]: "",
      [`${slotName}_outfit_folder`]: "",
      [`${slotName}_outfit_index`]: 1,
      [`${slotName}_outfit_count`]: 1,
      [`${slotName}_outfit_at_start`]: true,
      [`${slotName}_outfit_at_end`]: true,
      [`${slotName}_outfit_has_transition`]: false,
    },
    folderAbs: "",
    resetPlaylist: typeof prevFolder === "string" && prevFolder.length > 0,
  };
}

/**
 * Build the SelectionList rows for a character's outfit table (`# outfit_menu:`).
 *
 * Row contract:
 * - label:       resolveOutfitRequestLabel (authored `label:`, humanized id
 *                fallback) — same speakable identity `# outfit_request:` uses.
 * - description: `fits` (falling back to `prompt`) — the same text the
 *                request-matcher searches, so what the menu shows and what
 *                free-text matches against never disagree.
 * - thumbnail (square, lookup order):
 *     1. a reserved `thumbnail.<ext>` file directly in the outfit's state-1
 *        folder (authored override, always wins);
 *     2. else the alphabetically-first image in that folder (full-path sort);
 *     3. else null (inline character / empty folder) → placeholder row.
 *   Series outfits thumbnail their state-1 folder.
 *
 * Pure: `images` is the RAW media index (mediaService.getAllMediaFiles() —
 * getImages() has the reserved thumbnails already filtered out) and
 * `toDisplayUrl` wraps mediaService.getDisplayUrl, both injected so tests
 * stay Tauri-free.
 */
export function buildOutfitMenuOptions(
  character: Character,
  images: Pick<StoryMedia, "path">[],
  toDisplayUrl: (path: string) => string
): SelectionOption[] {
  const items = character.definition.outfit?.items ?? [];

  return items.map((item) => {
    const folderAbs = `${character.path}/${resolveOutfitFolder(item, 1)}`;
    // Direct children only — a subfolder's thumbnail.* (e.g. a series
    // state's own) must not win for the parent, and state-1 of a series IS
    // the direct folder here.
    const inFolder = images.filter((m) => isPathUnderFolder(m.path, folderAbs));
    const authored = inFolder.find(
      (m) =>
        isReservedThumbnail(m.path) &&
        !normalizeMediaPath(m.path)
          .slice(normalizeMediaPath(folderAbs).length + 1)
          .includes("/")
    );
    const first =
      authored ??
      inFolder
        .filter((m) => !isReservedThumbnail(m.path))
        .sort((a, b) => normalizeMediaPath(a.path).localeCompare(normalizeMediaPath(b.path)))[0];
    const thumbnailUrl = first ? toDisplayUrl(first.path) : null;

    return {
      id: item.id,
      label: resolveOutfitRequestLabel(item),
      description: resolveOutfitRequestDesc(item),
      thumbnailUrl,
    };
  });
}

/** Absolute transition-edge folder for `intoState`. */
function transitionEdgeFolderAbs(
  character: Character,
  item: OutfitItem,
  intoState: number
): string {
  return `${character.path}/${resolveTransitionFolder(item, intoState)}`;
}

// ── Outfit transitions ──────────────────────────────────────────────────────

/** Decision produced by computeOutfitTransitionPlan for a # outfit_transition knot. */
export type OutfitTransitionPlan =
  | {
      kind: "skip";
      reason: "not_series" | "at_end" | "no_assets";
      /** Index to advance to (unchanged for not_series / at_end). */
      nextIndex: number;
      /** Destination state's label (fallback: its prompt) for pane messages. */
      destLabel: string;
    }
  | {
      kind: "show";
      nextIndex: number;
      edgeFolderAbs: string;
      /** Transition label (fallback: destination label) for pane messages. */
      transitionLabel: string;
      /** Dialogue direction while the transition plays (undefined = none). */
      transitionBeatHint: string | undefined;
      destLabel: string;
    };

/**
 * Pure core of the # outfit_transition handler: given the slot's active
 * outfit + index, decide play vs skip and the auto-advance target. The
 * `hasAssets` probe answers "does this absolute folder hold indexed images?"
 * so the decision stays unit-testable.
 */
export function computeOutfitTransitionPlan(
  character: Character,
  outfitId: string,
  currentIndex: number,
  hasAssets: (folderAbs: string) => boolean
): OutfitTransitionPlan {
  const item = findOutfitItem(character.definition.outfit, outfitId);
  if (!item || seriesStates(item).length === 0) {
    return { kind: "skip", reason: "not_series", nextIndex: currentIndex, destLabel: outfitId };
  }

  const count = outfitCount(item);
  if (currentIndex >= count) {
    return {
      kind: "skip",
      reason: "at_end",
      nextIndex: currentIndex,
      destLabel: stateDisplayLabel(item, currentIndex),
    };
  }

  const nextIndex = currentIndex + 1;
  const destLabel = stateDisplayLabel(item, nextIndex);
  const transition = findTransitionInto(item, nextIndex);
  const edgeFolderAbs = transitionEdgeFolderAbs(character, item, nextIndex);

  if (!transition || edgeFolderAbs === "" || !hasAssets(edgeFolderAbs)) {
    return { kind: "skip", reason: "no_assets", nextIndex, destLabel };
  }

  return {
    kind: "show",
    nextIndex,
    edgeFolderAbs,
    transitionLabel: transition.label ?? destLabel,
    transitionBeatHint: transition.beat_hint,
    destLabel,
  };
}

/** Human label for a state in pane messages: `label:` falling back to prompt. */
function stateDisplayLabel(item: OutfitItem, stateNumber: number): string {
  const state = seriesStates(item).find((s) => s.state === stateNumber);
  return state?.label ?? state?.prompt ?? item.prompt;
}

/**
 * Pick ONE image at random from the indexed files under the transition-edge
 * folder. Same folder-scoping predicate as buildDefaultPlaylist, so "has
 * assets" and "pick from assets" can never disagree. Returns null on an
 * empty pool.
 */
export function pickTransitionImage(
  files: StoryMedia[],
  edgeFolderAbs: string,
  rng: () => number = Math.random
): StoryMedia | null {
  const pool = files.filter((m) => isPathUnderFolder(m.path, edgeFolderAbs));
  if (pool.length === 0) return null;
  return pool[Math.floor(rng() * pool.length) % pool.length];
}

// ── HUD actions ─────────────────────────────────────────────────────────────

export interface ParsedHudAction {
  id: string;
  label: string;
  /** Bare knot name — the sandboxed action knot, or the direct route target. */
  targetKnot: string;
  /** True for the `id, Label, -> knot` form: jump the real story straight to
   *  targetKnot (normal pipeline), no sandboxed action knot involved. */
  direct: boolean;
}

/**
 * Parse a `# hud_action:` value. Two forms:
 *   `id, Label, action_knot`  — sandboxed action knot (logic + ~ hud_route())
 *   `id, Label, -> knot`      — DIRECT route: the button just jumps there
 */
export function parseHudActionValue(value: string): ParsedHudAction | null {
  const parts = value.split(",").map((s) => s.trim());
  if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const [id, label, target] = parts;
  const direct = target.startsWith("->");
  const targetKnot = direct ? target.replace(/^->\s*/, "") : target;
  if (!targetKnot) return null;
  return { id, label, targetKnot, direct };
}

// ── Decide options ──────────────────────────────────────────────────────────

export interface ParsedDecideOption {
  /** The label the LLM returns and the author branches on / routes by. */
  label: string;
  /** Guidance describing when this option should win (fed to the classifier). */
  description: string;
  /** Bare knot name to jump to when this option wins (from a trailing `-> knot`). */
  divert?: string;
}

/**
 * Parse a `# option:` value for `# decide:`. Grammar:
 *   `label, description`            — label + guidance, no routing
 *   `label, description -> knot`    — plus the divert taken when this option wins
 * The FIRST comma splits label from description; a trailing `-> knot` (matched
 * at the end) is peeled off first so a comma inside the description is safe.
 * A value with no comma is treated as a label with the label reused as its
 * description. Returns null when no label survives.
 */
export function parseOptionValue(value: string): ParsedDecideOption | null {
  const raw = value.trim();
  if (!raw) return null;

  // Peel a trailing "-> knot" off the end (knot/stitch identifier).
  let divert: string | undefined;
  let body = raw;
  const divertMatch = raw.match(/->\s*([A-Za-z_][A-Za-z0-9_.]*)\s*$/);
  if (divertMatch && divertMatch.index !== undefined) {
    divert = divertMatch[1];
    body = raw.slice(0, divertMatch.index).replace(/,\s*$/, "").trim();
  }

  const comma = body.indexOf(",");
  const label = (comma === -1 ? body : body.slice(0, comma)).trim();
  const description = (comma === -1 ? "" : body.slice(comma + 1)).trim();
  if (!label) return null;

  return { label, description: description || label, divert };
}

// ── Outfit slot targeting ───────────────────────────────────────────────────

/**
 * Resolve which character slot an outfit tag targets:
 * `# outfit_for:` wins, else the current `# speaker:`, else — when the story
 * has exactly ONE slot — that slot (a logic-only knot with no speaker in a
 * single-character story has an unambiguous target). Returns null when no
 * target can be resolved (multi-character story with no speaker in scope).
 */
export function resolveOutfitSlotName(
  outfitFor: string | undefined,
  speaker: string | undefined,
  slotNames: ReadonlyArray<string>
): string | null {
  const explicit = (outfitFor ?? speaker ?? "").trim();
  if (explicit) return explicit;
  if (slotNames.length === 1) return slotNames[0];
  return null;
}

// ── Media options ───────────────────────────────────────────────────────────

/** Per-beat # media_* options, shared by both media front doors. */
export interface MediaOptions {
  transition?: string | null;
  effect?: string | null;
  loop?: string | null;
  start?: string | null;
  end?: string | null;
  /** Tri-state: undefined = tag absent (leave the persistence mode alone). */
  persistent?: boolean;
  threshold?: number;
  not?: string | null;
  from?: string | null;
  type?: string | null;
  fit?: string | null;
  /** `# media_count:` — hits to keep as the playlist; set = pool mode (no ranker). */
  count?: number;
}

// Compile-time drift guard: MediaOptions must cover exactly the fields the
// tag registry declares via `mediaOption` (both directions). If either
// constant fails to type-check, update the registry and this interface
// together — they are one API surface.
const _mediaOptionsCovers: MediaOptionField extends keyof MediaOptions ? true : never = true;
const _mediaOptionsExact: Exclude<keyof MediaOptions, MediaOptionField> extends never ? true : never = true;
void _mediaOptionsCovers;
void _mediaOptionsExact;

/** Parse the # media_* sibling tags into MediaOptions. */
export function parseMediaOptions(tags: StoryTags): MediaOptions {
  const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
  return {
    transition: str(tags.media_transition),
    effect: str(tags.media_effect),
    loop: str(tags.media_loop),
    start: str(tags.media_start),
    end: str(tags.media_end),
    persistent: tags.media_persistent === undefined ? undefined : tags.media_persistent === "true",
    threshold: tags.media_threshold ? parseFloat(String(tags.media_threshold)) : undefined,
    not: str(tags.media_not),
    from: str(tags.media_from),
    type: str(tags.media_type),
    fit: str(tags.media_fit),
    count: parseMediaCount(tags.media_count),
  };
}

/** `# media_count:` value → a positive integer, or undefined when absent/unusable. */
function parseMediaCount(raw: unknown): number | undefined {
  if (typeof raw !== "string") return undefined;
  const n = parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n >= 1 ? n : undefined;
}

// ── Folder-default playlist ─────────────────────────────────────────────────

/** One folder-default playlist tier: a folder set to scope to (null = all indexed media). */
export type PlaylistTier = string[] | null;

/** Stable cursor key for a tier — the normalized folder set, or "__all__". */
export function playlistTierKey(tier: PlaylistTier): string {
  if (!tier || tier.length === 0) return "__all__";
  return tier.map((f) => f.replace(/\\/g, "/").replace(/\/+$/, "")).join(";");
}

/**
 * Build the folder-default playlist from ordered fallback tiers: the first
 * tier that holds any indexed files wins (filename-sorted), mirroring the
 * semantic-search door's "outfit layer empty — broadened" behavior so an
 * empty outfit layer folder is never a dead end. Returns the winning tier's
 * key so the caller can persist the cursor per actual folder set used.
 */
export function buildDefaultPlaylist(
  files: StoryMedia[],
  tiers: ReadonlyArray<PlaylistTier>,
  /** Story root: when a tier names it, the story's `characters/` cast stays out (story media only). */
  storyPath?: string | null
): { files: StoryMedia[]; key: string } {
  for (const tier of tiers) {
    const scoped = tier ? files.filter((m) => pathInAllowedFolders(m.path, tier, storyPath)) : files;
    if (scoped.length > 0) {
      return {
        files: [...scoped].sort((a, b) => a.filename.localeCompare(b.filename)),
        key: playlistTierKey(tier),
      };
    }
  }
  return { files: [], key: playlistTierKey(tiers[tiers.length - 1] ?? null) };
}

/**
 * Decide where the folder-default playlist cursor starts: resume the saved
 * per-folder cursor when the playlist is for the SAME folder key and the
 * cursor is still in range (so # media_next keeps advancing across knot
 * changes), else restart at 0 for the new key. `fresh` is true on a restart —
 * the caller shows the FIRST image instead of advancing past it.
 */
export function resolveFolderPlaylistCursor(
  key: string,
  prevKey: string | null,
  prevCursor: number,
  length: number
): { index: number; key: string; cursor: number; fresh: boolean } {
  if (key === prevKey && prevCursor < length) {
    return { index: prevCursor, key, cursor: prevCursor, fresh: false };
  }
  return { index: 0, key, cursor: 0, fresh: true };
}

// ── Salient memories ────────────────────────────────────────────────────────

/** One authored memory event extracted for the Director's-recall lane. */
export interface RecalledEvent {
  text: string;
  timestamp: number;
}

/**
 * Split authored `# memory_recall:` moments into (a) the memory-event frames
 * — author-voiced notes that inject VERBATIM via the Director's-recall lane —
 * and (b) everything else (dialogue windows, outcome/summary anchors), which
 * flows into the normal compaction pipeline. Events are deduped
 * (timestamp+text), newest-first, capped at `maxEvents`, each truncated to
 * `maxChars`. Moments that lose every frame are dropped.
 */
export function splitEventFramesFromMoments(
  moments: RawMoment[],
  maxEvents = 3,
  maxChars = 300
): { moments: RawMoment[]; events: RecalledEvent[] } {
  const events: RecalledEvent[] = [];
  const seen = new Set<string>();
  const rest: RawMoment[] = [];
  for (const moment of moments) {
    const kept = moment.frames.filter((f) => {
      if (f.kind !== "event") return true;
      const key = `${f.timestamp}|${f.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        events.push({ text: f.text, timestamp: f.timestamp });
      }
      return false;
    });
    if (kept.length > 0) rest.push({ ...moment, frames: kept });
  }
  events.sort((a, b) => b.timestamp - a.timestamp);
  const capped = events.slice(0, maxEvents).map((e) => ({
    timestamp: e.timestamp,
    text: e.text.length > maxChars ? e.text.slice(0, maxChars - 1) + "…" : e.text,
  }));
  return { moments: rest, events: capped };
}

/**
 * Format the Director's-recall prompt section for authored memory events.
 * This section renders NEXT TO the 🎬 Scene Direction with director-level
 * authority — deliberately NOT inside the 🧠 background-memories section,
 * whose framing ("background only, do not dump") would suppress it.
 * Returns "" when there is nothing to pin.
 */
export function formatDirectorsRecall(
  events: RecalledEvent[],
  timeAgo: (timestampSecs: number) => string = formatTimeAgo
): string {
  if (events.length === 0) return "";
  const lines = events.map((e) => `- [${timeAgo(e.timestamp)}] ${e.text}`);
  return (
    "📌 Director's recall — the story has pulled this specific memory to the " +
    "front of your mind for THIS line. You remember it vividly, word for word. " +
    "It is the most important memory right now: address it directly in what " +
    "you say next.\n" +
    lines.join("\n") +
    "\n\n"
  );
}

/**
 * Deduplicate memory moments across recall channels (authored # memory_recall
 * + automatic search) by frame identity, so the same frame is never injected
 * into the compaction prompt twice. Earlier moments win — pass the authored
 * channel first so its anchors survive. Frames are keyed by timestamp+text
 * (MomentFrames carry no frame id; same-second distinct lines stay distinct
 * via the text half). Moments that lose every frame are dropped.
 */
export function dedupeMomentsByFrame(moments: RawMoment[]): RawMoment[] {
  const seen = new Set<string>();
  const out: RawMoment[] = [];
  for (const moment of moments) {
    const frames = moment.frames.filter((f) => !seen.has(`${f.timestamp}|${f.text}`));
    if (frames.length === 0) continue;
    for (const f of frames) seen.add(`${f.timestamp}|${f.text}`);
    out.push({ ...moment, frames });
  }
  return out;
}

// ── Text-box pagination ───────────────────────────────────────────────────────

/**
 * A final tail this many rendered lines or shorter grows the box instead of
 * costing the player a "▼ More" tap. Also the floor for
 * the last page when the box cannot grow: never a one-line stub page.
 */
export const TEXT_BOX_TAIL_LINES = 2;
/** A sentence-ended page break must leave the page at least this full. */
export const SENTENCE_BREAK_MIN_FILL = 2 / 3;

export type TextBoxOverflowMode = "fit" | "grow" | "paginate" | "scroll";

export interface TextBoxCapacityInput {
  /** Existing user/placement/default cap, including box chrome. */
  preferredCapPx: number;
  /**
   * The placement's dead-space ceiling (side column, letterbox band),
   * including chrome. A smaller user preference never caps the box below it:
   * a drag only limits how much of the PICTURE the box covers. 0 / omitted =
   * no free room (bottom overlay).
   */
  freeCapPx?: number;
  /** Maximum height this placement can safely give the box. */
  safeCapPx: number;
  /** Handle, padding, nameplate, timer, and other non-dialogue height. */
  chromePx: number;
  /** Measured height of one rendered dialogue line. */
  lineHeightPx: number;
  /** Height of the complete current utterance, excluding chrome (classification only). */
  contentHeightPx?: number;
  /** Minimum readable page size. Defaults to three dialogue lines. */
  minimumLines?: number;
  /** Final-tail allowance absorbed by growing. Defaults to TEXT_BOX_TAIL_LINES. */
  tailLines?: number;
  /** Growth currently granted to the utterance on screen (px past the resting cap). */
  tailGrowPx?: number;
}

export interface TextBoxCapacity {
  mode: TextBoxOverflowMode;
  /** The box's max height right now: resting cap plus any granted tail growth. */
  effectiveCapPx: number;
  /** Height one page may fill before a break (the resting cap minus chrome). */
  pageBudgetPx: number;
  /** The tallest a FINAL page may grow to (page + tail lines, within the safe cap). */
  absorbBudgetPx: number;
  minimumPagePx: number;
}

const finitePx = (v: number | undefined): number =>
  v !== undefined && Number.isFinite(v) ? Math.max(0, v) : 0;

/**
 * Resolve the adaptive text-box policy independently of DOM measurement.
 *
 * The resting cap is the larger of the user/placement preference and the
 * placement's free room, floored at a readable number of complete lines and
 * clamped to the safe cap. A page fills the resting cap; only a FINAL tail of
 * up to `tailLines` lines may grow past it (`absorbBudgetPx`), and only while
 * the utterance holding it is on screen (`tailGrowPx`). If the placement is
 * too short to provide even one line, the caller must keep the utterance
 * whole and use the box's native scrollbar instead of producing word-sized
 * pages.
 */
export function resolveTextBoxCapacity(input: TextBoxCapacityInput): TextBoxCapacity {
  const lineHeight = finitePx(input.lineHeightPx);
  const chrome = finitePx(input.chromePx);
  const preferred = finitePx(input.preferredCapPx);
  const free = finitePx(input.freeCapPx);
  const safe = finitePx(input.safeCapPx);
  const content = finitePx(input.contentHeightPx);
  const minimumLines = Math.max(1, Math.floor(input.minimumLines ?? 3));
  const tailLines = Math.max(0, input.tailLines ?? TEXT_BOX_TAIL_LINES);
  const tailGrow = finitePx(input.tailGrowPx);
  const minimumPagePx = lineHeight;

  if (lineHeight <= 0 || safe <= chrome || safe - chrome < minimumPagePx) {
    const budget = Math.max(0, safe - chrome);
    return {
      mode: "scroll",
      effectiveCapPx: safe,
      pageBudgetPx: budget,
      absorbBudgetPx: budget,
      minimumPagePx,
    };
  }

  const readableCap = chrome + lineHeight * minimumLines;
  const softCap = Math.min(safe, Math.max(preferred, free, readableCap));
  const absorbCap = Math.min(safe, softCap + lineHeight * tailLines);
  const effectiveCapPx = Math.min(absorbCap, softCap + tailGrow);
  const pageBudgetPx = Math.max(0, softCap - chrome);
  const absorbBudgetPx = Math.max(pageBudgetPx, absorbCap - chrome);

  let mode: TextBoxOverflowMode;
  if (content <= pageBudgetPx) mode = "fit";
  else if (content <= absorbBudgetPx) mode = "grow";
  else mode = "paginate";

  return { mode, effectiveCapPx, pageBudgetPx, absorbBudgetPx, minimumPagePx };
}

/** Page geometry the planner needs (all px, dialogue area only — no chrome). */
export interface PageCapacity {
  pageBudgetPx: number;
  absorbBudgetPx: number;
  lineHeightPx: number;
}

export interface PagePlan {
  /** Chars of `text` this page shows (the rest waits behind "▼ More"). */
  end: number;
  /** Px the box grows past its resting cap to hold a short final tail. */
  growPx: number;
}

// Sentence end: terminal punctuation plus any closing quotes / brackets /
// style delimiters, followed by whitespace or the end of the text.
const SENTENCE_END_RE = /[.!?…]+["'”’»)\]*_~]*(?=\s|$)/g;

/** Offsets just past each non-whitespace run (the only legal word breaks). */
function wordEnds(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\S+/g)) out.push((m.index ?? 0) + m[0].length);
  return out;
}

/** Sentence ends and line breaks (`strong`), and paragraph ends (blank line). */
function breakCandidates(text: string): { strong: number[]; paragraph: number[] } {
  const strong: number[] = [];
  const paragraph: number[] = [];
  for (const m of text.matchAll(SENTENCE_END_RE)) strong.push((m.index ?? 0) + m[0].length);
  for (const m of text.matchAll(/\n+/g)) {
    const at = m.index ?? 0;
    if (at === 0) continue;
    strong.push(at);
    if (m[0].length >= 2) paragraph.push(at);
  }
  strong.sort((a, b) => a - b);
  return { strong, paragraph };
}

/** `minEnd` pulled back over trailing whitespace (whitespace is never content). */
function shownContentEnd(text: string, minEnd: number): number {
  let end = Math.min(Math.max(0, minEnd), text.length);
  while (end > 0 && /\s/.test(text[end - 1])) end--;
  return end;
}

/** Latest entry in [min, max]. */
function latestWithin(list: number[], min: number, max: number): number | undefined {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] <= max && list[i] >= min) return list[i];
  }
  return undefined;
}

/**
 * Where a page that cannot hold all of `text` ends. Prefers the latest
 * sentence end (or line break) that still leaves the page at least
 * SENTENCE_BREAK_MIN_FILL full; else the latest paragraph end; else the
 * latest word break that fits. Never below `minEnd` (text already on screen
 * is never retracted), never mid-word, and an atom taller than the whole
 * budget gets a page of its own rather than being dropped.
 */
export function choosePageBreak(
  text: string,
  measure: (candidate: string) => number,
  budgetPx: number,
  minEnd = 0
): number {
  const ends = wordEnds(text);
  if (ends.length === 0) return text.length;
  // Prefix height is monotonic in length, so binary-search the word ends.
  let lo = 0;
  let hi = ends.length - 1;
  let fit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (measure(text.slice(0, ends[mid])) <= budgetPx) {
      fit = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const fitEnd = fit >= 0 ? ends[fit] : ends[0];
  // What is on screen, minus any whitespace typed after it: a break there is
  // legal (the typewriter re-plans after typing up to — and past the space
  // after — a sentence end), a break before it would retract text, and a
  // break at 0 is no page at all.
  const shown = shownContentEnd(text, minEnd);
  if (fitEnd < shown) return ends.find((e) => e >= shown) ?? text.length;
  const floor = Math.max(shown, 1);
  const { strong, paragraph } = breakCandidates(text);
  const sentence = latestWithin(strong, floor, fitEnd);
  if (
    sentence !== undefined &&
    measure(text.slice(0, sentence)) >= budgetPx * SENTENCE_BREAK_MIN_FILL
  ) {
    return sentence;
  }
  return latestWithin(paragraph, floor, fitEnd) ?? fitEnd;
}

/**
 * Plan ONE page of fully known text (authored prose, or a reply whose
 * generation has finished):
 *  - it fits the page budget → show it all;
 *  - it spills by no more than the tail allowance → show it all and grow;
 *  - otherwise break (choosePageBreak), then balance: a one-line final page is
 *    avoided by moving the break earlier so the last page has
 *    TEXT_BOX_TAIL_LINES lines (only reachable when the box is already at its
 *    safe ceiling and cannot grow).
 * A zero budget or a measurer that reports 0 (not laid out) shows it all.
 */
export function planPage(
  text: string,
  measure: (candidate: string) => number,
  cap: PageCapacity,
  minEnd = 0
): PagePlan {
  const whole: PagePlan = { end: text.length, growPx: 0 };
  const budget = cap.pageBudgetPx;
  if (!text || budget <= 0) return whole;
  const line = cap.lineHeightPx > 0 ? cap.lineHeightPx : measure("M");
  if (line > 0 && budget < line) return whole;
  const height = measure(text);
  if (height <= budget) return whole;
  if (height <= Math.max(budget, cap.absorbBudgetPx)) {
    return { end: text.length, growPx: height - budget };
  }

  let end = choosePageBreak(text, measure, budget, minEnd);
  if (line > 0) {
    const rest = text.slice(end).replace(/^\s+/, "");
    const floor = line * TEXT_BOX_TAIL_LINES;
    const restHeight = rest ? measure(rest) : floor;
    const balancedBudget = budget - (floor - restHeight);
    if (restHeight < floor && balancedBudget >= line) {
      const balanced = choosePageBreak(text, measure, balancedBudget, minEnd);
      if (balanced >= Math.max(shownContentEnd(text, minEnd), 1) && balanced < end) end = balanced;
    }
  }
  return { end, growPx: 0 };
}

/**
 * Live typewriter hold while a reply is still streaming into a page that is
 * already SENTENCE_BREAK_MIN_FILL full: type only up to the latest sentence
 * end until the sentence after it completes, overflows the page, or the reply
 * ends — so a page that does have to break later breaks on that sentence
 * instead of mid-sentence. Returns the offset to type up to (`text.length` =
 * type freely).
 */
export function liveTypingLimit(
  text: string,
  measure: (candidate: string) => number,
  budgetPx: number
): number {
  if (budgetPx <= 0) return text.length;
  const { strong } = breakCandidates(text);
  const at = strong[strong.length - 1];
  // No sentence end yet, or the text so far ends on one: nothing is pending.
  if (at === undefined || !text.slice(at).trim()) return text.length;
  return measure(text.slice(0, at)) >= budgetPx * SENTENCE_BREAK_MIN_FILL
    ? at
    : text.length;
}

/**
 * Split `text` into height-bounded pages (each `budgetPx` tall at most) with
 * the same break rules as the live box: sentence-ended where the page stays
 * SENTENCE_BREAK_MIN_FILL full, never mid-word, last page balanced to at
 * least TEXT_BOX_TAIL_LINES lines. No tail growth here — the caller decides
 * growth per page with planPage. `measure(candidate)` returns the rendered
 * height in px of a candidate string in the target box (DOM probe in the app,
 * a fake in tests).
 *
 * Guarantees: never loses text (a single atom taller than the budget gets its
 * own page); a page break consumes the whitespace run at the seam (no page
 * starts with blank lines); `budgetPx <= 0`, a budget under one line, or a
 * measurer that returns 0 (jsdom / not yet laid out) yields a single page.
 */
export function paginateText(
  text: string,
  measure: (candidate: string) => number,
  budgetPx: number
): string[] {
  if (!text) return [""];
  if (budgetPx <= 0) return [text];
  // A budget shorter than one ordinary rendered line is not a usable page.
  // Keep the utterance whole and let the caller's scroll container handle the
  // truly cramped layout. This is the final defense against one-word pages.
  const oneLinePx = measure("M");
  if (oneLinePx > 0 && budgetPx < oneLinePx) return [text];
  if (measure(text) <= budgetPx) return [text];

  const cap: PageCapacity = {
    pageBudgetPx: budgetPx,
    absorbBudgetPx: budgetPx,
    lineHeightPx: oneLinePx,
  };
  const pages: string[] = [];
  let rest = text;
  while (rest) {
    const { end } = planPage(rest, measure, cap);
    if (end <= 0 || end >= rest.length) {
      pages.push(rest);
      break;
    }
    pages.push(rest.slice(0, end));
    rest = rest.slice(end).replace(/^\s+/, "");
  }
  return pages.length > 0 ? pages : [text];
}

// ── Text-box placement (P3) ──────────────────────────────────────────────────

/**
 * Where the text layer sits relative to the media.
 *
 *  - 'overlay'          — bottom overlay on the media (the classic default)
 *  - 'side-right'       — a full-height column in the right pillarbox band
 *  - 'letterbox-bottom' — bottom-anchored, box capped to the letterbox band
 *
 * There is deliberately no 'side-left': object-fit contain centers the media,
 * so left/right pillars are always equal and right wins the priority.
 * Reintroduce it if object-position support ever lands.
 */
export type TextPlacement = 'overlay' | 'side-right' | 'letterbox-bottom';

// Gates from the UI buildout plan: a side column is worth entering at
// ≥ 320px, a letterbox band at ≥ 160px. Hysteresis (enter = gate + 20,
// exit = gate − 20) keeps a window resize hovering at the gate from
// flapping between placements.
export const SIDE_ENTER_PX = 340;
export const SIDE_EXIT_PX = 300;
export const LETTERBOX_ENTER_PX = 180;
export const LETTERBOX_EXIT_PX = 140;

export interface DeadSpace {
  /** Width of EACH pillar band (contain centers, so they're symmetric). */
  pillarPerSidePx: number;
  /** Height of EACH letterbox band (top and bottom are symmetric). */
  letterboxPerBandPx: number;
}

/**
 * Dead space around media rendered with object-fit: contain in a
 * containerW×containerH box. At most one of the two is nonzero (both zero on
 * an exact aspect match). Degenerate dimensions yield zeros.
 */
export function computeContainDeadSpace(
  containerW: number,
  containerH: number,
  mediaW: number,
  mediaH: number
): DeadSpace {
  if (containerW <= 0 || containerH <= 0 || mediaW <= 0 || mediaH <= 0) {
    return { pillarPerSidePx: 0, letterboxPerBandPx: 0 };
  }
  const scale = Math.min(containerW / mediaW, containerH / mediaH);
  return {
    pillarPerSidePx: Math.max(0, (containerW - mediaW * scale) / 2),
    letterboxPerBandPx: Math.max(0, (containerH - mediaH * scale) / 2),
  };
}

export interface PlacementInput {
  containerW: number;
  containerH: number;
  /** Natural media size; null = no media, not yet loaded, or load error. */
  mediaW: number | null;
  mediaH: number | null;
  /** currentFit — only 'contain' produces dead space. */
  fit: string;
  /** Current placement, for hysteresis. */
  current: TextPlacement;
  /**
   * Forced placement (user pinning / author override — no UI yet). When set,
   * the auto machine is bypassed: the pin IS the placement, and the geometry
   * is the measured dead space floored to the entry gate so a pin without
   * real dead space still gets a usable column/band (over the media).
   */
  pin?: TextPlacement | null;
}

export interface PlacementResult {
  placement: TextPlacement;
  /** Column width; set iff placement === 'side-right'. */
  sideColumnPx: number | null;
  /** Band height; set iff placement === 'letterbox-bottom'. */
  letterboxBandPx: number | null;
}

/**
 * The placement state machine: side-right when the
 * pillar band is wide enough, letterbox-bottom when the letterbox band is
 * tall enough, overlay otherwise. Only the CURRENTLY-HELD placement gets the
 * lower exit threshold; every other candidate must clear the higher enter
 * threshold. Media-less / cover-fit / unmeasured states drop straight to
 * overlay with no hysteresis — there is no dead space to be sticky about.
 *
 * Pure decision core; the component owns capture (natural sizes, container
 * observation) and application (classes + CSS vars on .text-layer).
 */
export function resolveTextPlacement(input: PlacementInput): PlacementResult {
  const overlay: PlacementResult = {
    placement: 'overlay',
    sideColumnPx: null,
    letterboxBandPx: null,
  };
  const { containerW, containerH, mediaW, mediaH, fit, current, pin } = input;

  const measurable =
    mediaW != null && mediaH != null && mediaW > 0 && mediaH > 0 &&
    containerW > 0 && containerH > 0 && fit === 'contain';
  const dead = measurable
    ? computeContainDeadSpace(containerW, containerH, mediaW, mediaH)
    : { pillarPerSidePx: 0, letterboxPerBandPx: 0 };

  if (pin) {
    if (pin === 'side-right') {
      return {
        placement: 'side-right',
        sideColumnPx: Math.floor(Math.max(dead.pillarPerSidePx, SIDE_ENTER_PX)),
        letterboxBandPx: null,
      };
    }
    if (pin === 'letterbox-bottom') {
      return {
        placement: 'letterbox-bottom',
        sideColumnPx: null,
        letterboxBandPx: Math.floor(Math.max(dead.letterboxPerBandPx, LETTERBOX_ENTER_PX)),
      };
    }
    return overlay;
  }

  if (!measurable) return overlay;

  const sideThreshold = current === 'side-right' ? SIDE_EXIT_PX : SIDE_ENTER_PX;
  if (dead.pillarPerSidePx >= sideThreshold) {
    return {
      placement: 'side-right',
      sideColumnPx: Math.floor(dead.pillarPerSidePx),
      letterboxBandPx: null,
    };
  }

  const letterboxThreshold =
    current === 'letterbox-bottom' ? LETTERBOX_EXIT_PX : LETTERBOX_ENTER_PX;
  if (dead.letterboxPerBandPx >= letterboxThreshold) {
    return {
      placement: 'letterbox-bottom',
      sideColumnPx: null,
      letterboxBandPx: Math.floor(dead.letterboxPerBandPx),
    };
  }

  return overlay;
}

// ── SPLIT-P1 extractions ────────────────────────────────────────────────────
// Pure functions moved out of StoryPlayer.svelte in the P1 split pass.
// Same contract as the P3.2a batch above: decision/parsing/formatting cores
// only, behavior identical to the pre-extraction component code.

/**
 * Format a unix timestamp as a human-readable time-ago string.
 */
export function formatTimeAgo(timestamp: number): string {
  const now = Math.floor(Date.now() / 1000);
  const diff = Math.max(0, now - timestamp);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)} minutes ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} hours ago`;
  if (diff < 172800) return "yesterday";
  return `${Math.floor(diff / 86400)} days ago`;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "this", "that", "from", "have", "your", "you", "just",
  "what", "when", "where", "which", "about", "would", "could", "should", "there", "their",
  "they", "them", "been", "were", "into", "over", "under", "then", "than", "also", "very",
  "really", "like", "want", "need", "know", "dont", "can't", "cant", "it's", "its", "i'm",
  "im", "i've", "ive", "i'd", "id", "you're", "youre", "we're", "were", "we've", "weve"
]);

/**
 * Split free text into its most substantial clauses (up to 3, most content
 * words first) for keyword-style memory search seeding.
 */
export function splitIntoClauses(text: string): string[] {
  if (!text?.trim()) return [];

  // Step 1: Split on sentence boundaries (. ! ?)
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 0);

  // Step 2: Split sentences at clause boundaries
  // Conjunctions after commas, semicolons
  const CLAUSE_SPLITTERS = /,\s*(?:and|but|or|so|because|since|then|though)\s+|;\s*/i;
  const clauses: string[] = [];
  for (const sentence of sentences) {
    const parts = sentence.split(CLAUSE_SPLITTERS).map(p => p.trim()).filter(p => p.length > 0);
    clauses.push(...parts);
  }

  // Step 3: Score each clause by content word count (non-stop-words)
  // Filter out clauses that are all filler ("haha yeah cool")
  const scored = clauses
    .map(clause => {
      const contentWords = clause.toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
      return { clause, contentWordCount: contentWords.length };
    })
    .filter(s => s.contentWordCount >= 2)  // At least 2 content words
    .sort((a, b) => b.contentWordCount - a.contentWordCount);  // Most substantial first

  // Step 4: Return top 3 clauses, truncated to 200 chars each
  return scored.slice(0, 3).map(s => s.clause.slice(0, 200));
}

/** Distinct non-stop-word recall terms (≥3 chars, max 8) from free text. */
export function extractRecallTerms(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) return [];

  const unique = new Set<string>();
  for (const word of normalized.split(" ")) {
    if (word.length < 3) continue;
    if (STOP_WORDS.has(word)) continue;
    unique.add(word);
    if (unique.size >= 8) break;
  }
  return Array.from(unique);
}

/** First paragraph of a VLM sidecar description (before the first blank line). */
export function extractSidecarDescription(raw: string): string {
  const blankLine = raw.indexOf("\n\n");
  return (blankLine === -1 ? raw : raw.slice(0, blankLine)).trim();
}

/**
 * Format compacted memory statements into prompt section #5.
 * Returns empty string if no statements (section omitted entirely).
 *
 * Two channels, because character stores are witness-scoped: `said` is what
 * the character lived, `heard` is what other people said in front of them.
 * The overheard list gets its own header and its own prohibition — a
 * statement that merely *names* its speaker is a soft constraint the
 * compaction model drops often enough to matter, while a header the statement
 * physically sits under holds regardless of how it was worded.
 *
 * When nothing was overheard (every single-party story), the output is
 * byte-identical to the pre-split block, so those prompts keep their exact
 * shape and their KV-cache prefix.
 */
export function formatCompactedMemories(memories: CompactedMemories): string {
  const said = memories.said ?? [];
  const heard = memories.heard ?? [];
  const unattributed = memories.unattributed ?? [];
  if (said.length === 0 && heard.length === 0 && unattributed.length === 0) return "";

  let block = "🧠 Your memories (background from past sessions):\n";

  if (unattributed.length > 0) {
    // The model ignored the said/heard schema (or the JSON was salvaged), so
    // nobody vouched for who these belong to. List them plainly and claim
    // nothing — never under the "Things YOU said" header.
    for (const s of unattributed) block += `- ${s}\n`;
  } else {
    if (said.length > 0) {
      if (heard.length > 0) block += "Things YOU said or did:\n";
      for (const s of said) block += `- ${s}\n`;
    }
    if (heard.length > 0) {
      block += "Things you OVERHEARD — other people said these, NOT you:\n";
      for (const s of heard) block += `- ${s}\n`;
    }
  }

  block += "IMPORTANT: These are BACKGROUND CONTEXT only. Do NOT dump or list them.\n";
  if (heard.length > 0) {
    block += "If you use anything from the overheard list, say who said it — ";
    block += "never as your own words or your own experience.\n";
  }
  block += "For greetings: Say their name if you know it. Pick ONE memory to reference naturally — ";
  block += "like reminding them of something that happened. Let your current read on the player set the tone ";
  block += "(warm if they stand well with you, cold/hostile if not).\n";
  return block;
}

/**
 * Format raw moments directly into a prompt section for greeting fallback.
 * Used when compaction returns empty but we have real moments — bypasses
 * the LLM compaction step entirely to guarantee memories in the greeting.
 *
 * Attribution matters as much here as in compaction: this store is
 * witness-scoped, so a frame with a speaker is only the character's own line
 * when that speaker IS them. Everything else is a line they overheard.
 */
export function formatRawMomentsForGreeting(
  moments: RawMoment[],
  speakerName: string,
  memoryStat: number,
  /** The story being played now — moments stamped elsewhere are labeled
   *  "another adventure" (omitted → labeling disabled, all same-story). */
  currentStoryId?: string
): string {
  if (moments.length === 0) return "";

  const MAX_FRAMES = 8;
  let block = "🧠 Your memories from past conversations:\n";

  if (memoryStat <= 4) {
    block += "(Your memory is hazy — only strong feelings and major facts survive.)\n";
  }

  const isSelf = (speaker: string) =>
    speaker.trim().toLowerCase() === speakerName.trim().toLowerCase();

  // Mirrors the compaction renderer: label derived at render time from the
  // frame stamps, failing toward same-story (this is the compaction-empty
  // fallback — it must not leak unlabeled cross-story text either).
  const isElsewhere = (moment: RawMoment): boolean => {
    if (!currentStoryId) return false;
    const stamp =
      moment.frames.find((f) => f.timestamp === moment.center_timestamp)?.story_id ??
      moment.frames.find((f) => f.story_id)?.story_id;
    return !!stamp && stamp !== currentStoryId;
  };

  let frameCount = 0;
  let sawOther = false;
  let sawElsewhere = false;
  for (const moment of moments.slice(0, 3)) {
    const timeAgo = formatTimeAgo(moment.center_timestamp);
    const elsewhere = isElsewhere(moment);
    sawElsewhere ||= elsewhere;
    block += elsewhere ? `[${timeAgo}, another adventure]\n` : `[${timeAgo}]\n`;
    for (const frame of moment.frames) {
      if (frameCount >= MAX_FRAMES) break;
      const text = compressForPrompt(frame.text, 200);
      if (!text) continue;
      // A story button the player clicked is not something they said: this
      // block quotes every line as speech, so a menu label ("Return to hub")
      // stays out of it entirely (and out of the 8-frame budget). The
      // compaction path keeps choices, labeled as actions.
      if (!frame.speaker && frame.input_mode === "choice") continue;
      if (frame.kind === "event" || frame.kind === "outcome" || frame.kind === "summary") {
        // Salient frames are third-person prose with bracketed labels
        // ("[Memory event]") — never attribute them as the character's speech.
        block += `  ${frame.speaker ?? "[Memory event]"} ${text}\n`;
      } else if (frame.speaker && isSelf(frame.speaker)) {
        block += `  You (${speakerName}): "${text}"\n`;
      } else if (frame.speaker) {
        block += `  ${frame.speaker}: "${text}"\n`;
        sawOther = true;
      } else {
        block += `  Player: "${text}"\n`;
      }
      frameCount++;
    }
    if (frameCount >= MAX_FRAMES) break;
  }

  if (sawOther) {
    block += `Lines labeled with someone else's name are things you OVERHEARD — you were there, `;
    block += `but they are not your words and not your experience.\n`;
  }
  if (sawElsewhere) {
    block += `Memories marked "another adventure" happened in a different story world with this `;
    block += `same player — they shape how you feel about them, not what is happening here.\n`;
  }
  block += "Use these naturally — use the name the player gave you (never one you merely used), bring up past topics if relevant.\n";
  return block;
}

/**
 * Extract dialogue from LLM response (handles JSON or plain text)
 * Robust to: code fences, truncated responses, incomplete JSON, prompt leakage
 */
export function extractDialogue(response: string): string {
  // Strip markdown code fences (complete or incomplete)
  const content = stripCodeFence(response);

  // Try to parse as complete JSON
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed.dialogue === "string") {
      return parsed.dialogue;
    }
    // "dialogue" as an ARRAY of lines: models under a repeat penalty drift
    // into this shape (a monologue's numbered list as one item per line).
    // Join the lines so the caller sees the same text as the string form.
    // With the JSON grammar on this cannot happen; it is the flag-off fallback.
    if (parsed && Array.isArray(parsed.dialogue)) {
      const lines = parsed.dialogue.filter((line: unknown) => typeof line === "string");
      if (lines.length > 0) return lines.join("\n");
    }
  } catch {
    // JSON parsing failed, try to extract dialogue field directly
  }

  const unescape = (s: string) =>
    s.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");

  // Try to extract dialogue value from potentially truncated JSON
  // Matches: "dialogue": "some text here..." (handles truncation)
  const dialogueMatch = content.match(/"dialogue"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/);
  if (dialogueMatch) {
    // Unescape JSON string escapes
    return unescape(dialogueMatch[1]);
  }

  // The same for a truncated array form: every complete string element so far.
  const arrayMatch = content.match(/"dialogue"\s*:\s*\[([\s\S]*)$/);
  if (arrayMatch) {
    const items = [...arrayMatch[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => unescape(m[1]));
    if (items.length > 0) return items.join("\n");
  }

  // If still looks like JSON structure, don't return raw - return empty
  if (content.startsWith("{")) {
    return "[Response was truncated]";
  }

  // Filter out prompt artifacts that should never be shown to the player
  // These indicate the LLM echoed part of its system prompt
  const promptArtifacts = [
    "## OUTPUT FORMAT",
    "Respond with a JSON object",
    '"dialogue":',
    '"internal":',
    '"expression":',
    "Only output valid JSON",
    "## IMPORTANT CONSTRAINTS",
    "## WHO YOU ARE",
    "## YOUR VOICE",
  ];

  for (const artifact of promptArtifacts) {
    if (content.includes(artifact)) {
      console.warn("[extractDialogue] Detected prompt leakage in response:", content.substring(0, 100));
      return "[The character pauses thoughtfully...]";
    }
  }

  // Detect context echoing - LLM repeated the conversation context back
  // This happens when the model gets confused and echoes the prompt structure
  if (content.includes("Player says:") || content.includes("[RESPOND TO THIS:]") || content.includes("[CONTEXT -")) {
    console.warn("[extractDialogue] Detected context echoing in response:", content.substring(0, 100));
    return "[The character pauses thoughtfully...]";
  }

  // Detect repeated character name pattern (e.g., "Esmeralda: ... Esmeralda: ...")
  // This indicates the model echoed conversation history
  const nameColonPattern = /^[A-Z][a-z]+(?: [A-Z][a-z]+)*:/;
  if (nameColonPattern.test(content)) {
    console.warn("[extractDialogue] Detected conversation format echoing:", content.substring(0, 100));
    return "[The character pauses thoughtfully...]";
  }

  // Return as plain text (for non-JSON responses)
  return content;
}

/** Extract one string field from an LLM JSON response (tolerates truncation). */
export function extractJsonStringField(response: string, field: string): string | null {
  const content = stripCodeFence(response);
  const escapedField = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`"${escapedField}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, "i");
  const match = content.match(regex);
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`);
  } catch {
    return match[1];
  }
}

/** internal/expression metadata riding on a dialogue JSON response. */
export function extractResponseMemoryMetadata(response: string): {
  internal?: string;
  expression?: string;
} {
  const internal = extractJsonStringField(response, "internal");
  const expression = extractJsonStringField(response, "expression");
  return {
    ...(internal ? { internal } : {}),
    ...(expression ? { expression } : {}),
  };
}

/**
 * Clamp a locally-applied stat value, mirroring the backend's
 * update_character_stat ranges: relationship stats are bounded,
 * custom stats are floored at 0 (so decay deltas can't go negative).
 */
export function clampLocalStat(statName: string, value: number): number {
  switch (statName) {
    case "standing":
    case "willing":
      return Math.max(-100, Math.min(100, value));
    default:
      return Math.max(0, value);
  }
}

/**
 * The CHARACTERS-block slots the app renders into story-owned folders
 * (`ensureStoryCast`): no `default:` and an inline personality/description.
 * That is the exact condition the old in-memory inline character used, so a
 * `default:` slot is never touched. After materialization the slot resolves
 * like any story-owned character — own `.mv2`, state, media, prompt builder.
 */
export function slotsToMaterialize(defs: CharacterSlotDefinition[]): InlineSlotInput[] {
  return defs
    .filter((def) => !def.default && Boolean(def.personality || def.description))
    .map((def) => ({
      slot: def.name,
      displayName: def.displayName,
      description: def.description,
      personality: def.personality,
      tags: def.tags,
      temperature: def.temperature,
      pronouns: def.pronouns,
      firstName: def.firstName,
      lastName: def.lastName,
    }));
}

/** Clamp helper for effect args (NaN → fallback). */
export function clampEffectNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Accept hex (with or without '#') or a simple CSS color keyword. */
export function sanitizeFlashColor(raw: unknown): string {
  const v = String(raw ?? '').trim();
  if (/^#?[0-9a-fA-F]{3}$/.test(v) || /^#?[0-9a-fA-F]{6}$/.test(v)) {
    return v.startsWith('#') ? v : `#${v}`;
  }
  if (/^[a-zA-Z]+$/.test(v)) return v;
  return 'white';
}

/** Parse "HH:MM:SS" / "MM:SS" / "SS" into seconds. */
export function parseTimeString(time: string): number {
  const parts = time.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0];
}

/**
 * Document-order prose/beat playout decision.
 *
 * When authored prose and a beat share a segment, decide how they play out:
 *  - `holdBackLastLine`: the last accumulated line is the beat's own tag-line
 *    prose (written AFTER the tags) — hold it back until the beat's dialogue
 *    has played (one line per tap).
 *  - `order`:
 *    - 'none'   — no earlier prose remains; just generate the beat.
 *    - 'append' — the prose finished in an EARLIER stitch of the SAME knot and
 *      diverted into the beat (stage_N -> = beat_stitch). Show the prose,
 *      stack it, and generate the beat in the same walk — no tap.
 *    - 'defer'  — prose was written before the beat in the same segment (or
 *      jumped across knots): show the prose and park the beat; a tap
 *      generates it.
 */
export interface ProseBeatDecision {
  holdBackLastLine: boolean;
  order: 'none' | 'append' | 'defer';
}

export function resolveProseBeatOrder(input: {
  /** The current content step's text (may be null/empty). */
  contentText: string | null | undefined;
  /** Prose lines accumulated so far in this walk. */
  accumulatedText: readonly string[];
  /** Flow label (knot.stitch) the accumulated prose came from, if known. */
  accumulatedTextStitch: string | null;
  /** Flow label (knot.stitch) of the beat's segment, if known. */
  beatStitch: string | null;
}): ProseBeatDecision {
  const { contentText, accumulatedText, accumulatedTextStitch, beatStitch } = input;

  const holdBackLastLine = Boolean(
    contentText && contentText !== "..." &&
    accumulatedText.length > 0 &&
    accumulatedText[accumulatedText.length - 1] === contentText
  );

  const remaining = accumulatedText.length - (holdBackLastLine ? 1 : 0);
  if (remaining <= 0) {
    return { holdBackLastLine, order: 'none' };
  }

  const proseDivertedIntoBeat =
    accumulatedTextStitch !== null && beatStitch !== null &&
    accumulatedTextStitch !== beatStitch &&
    accumulatedTextStitch.split('.')[0] === beatStitch.split('.')[0];

  return { holdBackLastLine, order: proseDivertedIntoBeat ? 'append' : 'defer' };
}

/**
 * What an authored prose line SAYS out loud, or null when it is narration.
 *
 * The authoring convention: a line that starts with a double quote (straight
 * or curly) is spoken by the scene's speaker; anything else is narration.
 * A spoken line is recorded like a generated one — so this returns the words
 * only, without the quote marks:
 *
 *   "Sit down."                               → Sit down.
 *   "Stop." She raises a hand. "Not here."    → Stop. Not here.
 *   She raises a hand.                        → null (narration)
 *
 * A line whose opening quote never closes is taken whole (minus the mark).
 */
export function spokenProseText(line: string): string | null {
  const trimmed = line.trim();
  if (!/^["“]/.test(trimmed)) return null;
  const whole = trimmed.match(/^"([^"]*)"$/) ?? trimmed.match(/^“([^“”]*)”$/);
  if (whole) return whole[1].trim() || null;
  // Quote + narration (+ more quotes): keep the spoken spans, in order.
  const spans = [...trimmed.matchAll(/"([^"]+)"|“([^“”]+)”/g)]
    .map((m) => (m[1] ?? m[2]).trim())
    .filter(Boolean);
  if (spans.length > 0) return spans.join(" ");
  return trimmed.replace(/^["“]/, "").trim() || null;
}
