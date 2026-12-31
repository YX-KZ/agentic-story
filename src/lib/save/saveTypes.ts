/**
 * Save snapshot format (manual slots + autosave).
 *
 * A snapshot is TEXT-LEVEL and ENGINE-CONFIG-AGNOSTIC by design:
 * - The serialized Ink state is inkjs's own `state.toJson()` — the same
 *   round-trip the speculation shadow-Story does every session.
 * - LLM KV cache is NEVER saved; dialogue context
 *   rebuilds from `conversation_history` on the next generation.
 * - Model, quantization, slot count, and context size are NOT functional
 *   parts of the save — a save made on a 26B model resumes on a 4B.
 *   `engine_info` is informational only (resume shows a "played with X"
 *   note on mismatch; never blocks).
 * - STORY_STAT (stories/{id}/memories/stats.yaml), character stats
 *   (the character's memories/state.yml),
 *   and .mv2 memory live OUTSIDE the snapshot: they are persistent systems
 *   with their own lifecycles, and loading a save does not roll them back.
 *
 * Snapshots are captured ONLY at quiescent points (flow IDLE, no generation
 * or stream in flight) — never mid-generation. That is what keeps this
 * format small and the resume-equivalence property testable.
 */

import type { AttributedEntry } from "$lib/dialoguePrompt";
import type { DialogueBeatInfo, DialogueSettings, LLMGenerationInfo } from "$lib/inkEngine";
import type { SerializedInkTimer } from "$lib/player/inkTimerTag";
import type { SavedHudAction } from "$lib/player/hudRegistry";

/** Bump when the snapshot shape changes incompatibly. Loads of an unknown
 *  version fail with a clear error (no partial restores). */
export const SAVE_VERSION = "1";

export interface SaveEngineInfo {
  /** Informational: model file name active when the save was made. */
  model_name: string | null;
  n_parallel: number | null;
  per_slot_ctx: number | null;
}

/**
 * Save provenance — which versions produced this snapshot (2026-10-11), so a
 * save made against one story/engine can be recognized after the story or the
 * engine changes. Additive optional block:
 * `save_version` stays "1", saves without it load exactly as before.
 * Load policy lives in `saveVersions.ts` (`assessSaveCompatibility`).
 */
export interface SaveVersions {
  /** App version that wrote the save (Tauri package version); null when it
   *  could not be read. Informational. */
  app: string | null;
  /** inkjs upstream release the vendored fork tracks
   *  (`src/lib/ink/UPSTREAM_VERSION`). Informational. */
  inkjs: string;
  /** inkjs save-state format of `ink_state` (`inkSaveVersion`). A save newer
   *  than this build's format is refused before any load attempt. */
  ink_save_state: number;
  /** `VAR _agentic_ink_schema` as the story declared it; null if undeclared. */
  story_schema: string | null;
  /** The Agentic Ink schema this build interpreted the story under
   *  (`schema_compatibility.effective`). Newer than this build's max ⇒ the
   *  load is refused. */
  effective_schema: string | null;
  /** The highest Agentic Ink schema the writing build supported. */
  max_supported_schema: string | null;
  /** The author's `VAR _version`; null if undeclared. */
  story_version: string | null;
  /** `"blake3:<hex>"` of the story source as loaded (`Story.content_hash`).
   *  A different hash at load ⇒ "story changed since this save". */
  story_hash: string | null;
}

export interface SaveMediaState {
  /** Currently displayed media as the webview asset URL (it embeds the
   *  absolute path). Written for older builds; this build restores from
   *  `current_resolved` instead. */
  current_path: string | null;
  /** The same file relative to the user folder — added by the Rust save
   *  command (`save_commands.rs`), so it survives moving the folder. */
  current_ref?: string | null;
  /** Load-time only, never stored: the absolute file to show, resolved by
   *  the Rust load command from `current_ref` (or an older save's
   *  `current_path`); null when the file isn't in this folder. */
  current_resolved?: string | null;
  /** Whether media persistence mode was on. */
  persistent: boolean;
}

/**
 * Component-level state of an ACTIVE conversation turn (the player's input
 * is armed, Ink is settled at the post-beat position). Without this block a
 * mid-conversation save restored with the `# max_exchanges` gate skipped —
 * the pending choices fell straight through (field-reported bug). Only
 * present when the snapshot was captured on an input turn.
 */
export interface SaveConversationState {
  /** The current segment's parsed tags (beat, speaker, direction, goal…).
   *  Matches StoryTags' shape (optional keys ⇒ undefined values allowed;
   *  JSON.stringify drops them). */
  current_tags: Record<string, string | string[] | undefined>;
  dialogue_settings: {
    type: "conversation" | "monologue";
    maxExchanges: number;
    showChoices: "always" | "after_max" | "never";
    maxStatements?: number;
    maxInterrupts?: number;
  };
  exchange_count: number;
  is_past_max_exchanges: boolean;
  /** Conversation-end scoring state, so restored conversations still score. */
  scoring_config: unknown | null;
  scoring_conversation: AttributedEntry[];
  scoring_applied_for_beat: boolean;
}

/**
 * What the player was LOOKING AT when the snapshot was taken, plus the
 * component state that decides which affordances the scene offers.
 *
 * Ink state alone cannot reconstruct this. Authored prose never enters
 * `conversation_history` (that transcript is the LLM's dialogue context, not a
 * display log), and the settled screen's tags/settings are not re-derivable:
 * restoring lands the engine mid-knot at a stable point, so the walk that
 * parsed `# max_exchanges:` / `# show_choices:` / `# speaker:` never re-runs.
 * Every field here was a real restore bug or one waiting to happen — a blank
 * text box, a phantom input on a `# max_exchanges: 0` scene, buttons showing
 * in a `show_choices: after_max` scene, a parked beat that never spoke.
 *
 * Captured at EVERY quiescent point (unlike `conversation`, which is only
 * present on an armed input turn). Restore applies it verbatim rather than
 * re-deriving, and then does NOT advance the story — the snapshot was taken at
 * a stable point, so the scene is already where it belongs.
 */
export interface SavePresentationState {
  /** The kept in-scene stack (`priorUtterances`), already capped.
   *  `player: true` = the player's own line (shown under "You"); additive
   *  optional field (2026-10-11) — older saves simply have none. */
  scene_stack: Array<{ speaker?: string; text: string; player?: true }>;
  /** The line under the stack. `speaker_override`: "" = narration (no
   *  nameplate), null = use the scene's `# speaker:`. */
  current_line: { text: string; speaker_override: string | null } | null;
  same_knot_continuation: boolean;

  /** Sticky scene tags at the capture point (speaker, room, goal…). */
  current_tags: Record<string, string | string[] | undefined>;
  dialogue_settings: DialogueSettings;
  /** Per-beat info — beat text, goal, and the `# after_exchanges:` hard cut.
   *  Without it the first reply after a restore is generated with no scene
   *  direction and the hard cut never fires. */
  dialogue_beat: DialogueBeatInfo;
  last_processed_beat: string | null;
  exchange_count: number;
  is_past_max_exchanges: boolean;
  is_pure_choice_scene: boolean;
  input_disabled: boolean;
  input_wheel_only: boolean;
  /** Armed `# input_var:` capture, if the scene has one pending. */
  pending_input_var: string | null;

  /** Content the player is still OWED at this point — Ink has already moved
   *  past it, so losing these loses authored lines outright. */
  pending_prose: string[];
  deferred_beats: LLMGenerationInfo[] | null;
  awaiting_continue: boolean;
  clear_stack_on_pause_resume: boolean;
  /** A `...` follows the open conversation (Agentic Ink 1.13): Continue
   *  ends it, and running out of exchanges waits for the tap. Additive
   *  optional field (2026-11-15) — older saves simply have none. */
  conversation_pause?: boolean;
}

export interface SaveSnapshot {
  save_version: string;
  created_at: string;
  playtime_seconds: number;

  story_id: string;
  /** Slot name → character id for the characters in play. A save belongs to
   *  the STORY (`userdata/saves/{story}/{slot}.json`); the cast rides here,
   *  so the slot list can say "…with these characters" and loading re-binds
   *  them. Characters keep their own continuity in `.mv2` memory — a save is
   *  never filed under one of them. */
  character_selections: Record<string, string>;
  /** The launcher's selected character for a story with NO `CHARACTERS`
   *  block (where `character_selections` is empty) — the cast of one. Null
   *  when the story runs without any character. */
  primary_character_id: string | null;

  /** Display only (slot list rows) — restore uses `ink_state`. */
  current_knot: string | null;

  /** `engine.saveState()` JSON string (inkjs `state.toJson()`). */
  ink_state: string;

  /** Session transcript — rebuilds LLM dialogue context after restore.
   *  Assistant entries may carry an optional `internal` (the speaker's private
   *  thought; 2026-10-19). Optional-additive: older snapshots without it load
   *  and render as before, so SAVE_VERSION stays "1". */
  conversation_history: AttributedEntry[];

  /** Live Ink timers. Restore policy: story-scoped preserve remaining time;
   *  knot/stitch-scoped restart from full (scene-local by declaration). */
  timers: SerializedInkTimer[];

  media: SaveMediaState;

  /** Active conversation turn, when saved on one (null at choice settles).
   *  Restore re-arms the input + exchange gate instead of advancing. */
  conversation?: SaveConversationState | null;

  /** The settled screen + its affordances. Always captured; optional only so
   *  snapshots written before it existed still load (those fall back to
   *  rebuilding a partial stack from `conversation_history`). */
  presentation?: SavePresentationState | null;

  /** The HUD buttons at the capture point — what is declared, enabled, how
   *  many uses are left, and any running `# hud_cooldown:` (remaining ms; it
   *  resumes from there). Optional-additive (Agentic Ink 1.17): older saves
   *  have none and load with no HUD buttons, exactly as before; SAVE_VERSION
   *  stays "1". */
  hud?: SavedHudAction[] | null;

  /** Informational — resume opens a FRESH memory session. */
  memory_session_id: string | null;

  engine_info: SaveEngineInfo;

  /** Which story/engine versions produced this save. Optional-additive
   *  (2026-10-11): absent on every older save, which loads unchanged. */
  versions?: SaveVersions | null;

  /** The authored `# checkpoint:` label — present only on `checkpoint_*`
   *  slots (Agentic Ink 1.7). Optional-additive: SAVE_VERSION stays "1";
   *  older builds ignore the key and skip `checkpoint_*` files entirely. */
  checkpoint_label?: string;
}

// (SaveSlotMeta — the backend's listing row — lives in bridge.ts with the
// other command mirrors; everything imports it from there.)

/** The autosave slot name; manual slots are `slot_01` … `slot_10`. */
export const AUTOSAVE_SLOT = "autosave";
export const MANUAL_SLOT_COUNT = 10;

export function manualSlotName(n: number): string {
  return `slot_${String(n).padStart(2, "0")}`;
}

/** Story-authored `# checkpoint:` slots are `checkpoint_<slug>`. */
export const CHECKPOINT_SLOT_PREFIX = "checkpoint_";

export function isCheckpointSlot(slot: string): boolean {
  return slot.startsWith(CHECKPOINT_SLOT_PREFIX);
}

/** A save's `current_knot` as a player reads it: `small_talk.chat` →
 *  "small talk, chat". Display only. */
export function savedPlaceLabel(currentKnot: string): string {
  return currentKnot.split(".").join(", ").replace(/_+/g, " ").trim();
}

/** Max slug length — mirrors the backend's `validate_slot_name` cap. */
const CHECKPOINT_SLUG_MAX = 40;

/**
 * Map a `# checkpoint:` label to its slot name. The slug IS the checkpoint's
 * identity: the same label always lands in the same slot, so any run reaching
 * it overwrites it (that's the contract — checkpoints hold the latest run to
 * reach them, whoever's cast that was). Labels are NOT $var$-expanded for the
 * same reason. Empty labels fall back to the current knot name, then to a
 * bare "checkpoint".
 */
export function checkpointSlotName(label: string, fallback: string): string {
  const slug = (base: string): string =>
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, CHECKPOINT_SLUG_MAX)
      .replace(/_+$/, "");
  const body = slug(label) || slug(fallback) || "checkpoint";
  return `${CHECKPOINT_SLOT_PREFIX}${body}`;
}
