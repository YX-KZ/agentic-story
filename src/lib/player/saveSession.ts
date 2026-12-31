// Save capture + slot writing (SPLIT module, ctx-wired
// from StoryPlayer like the other player/ modules).
//
// Snapshots are captured ONLY at quiescent points: flow IDLE with nothing in
// flight. That single gate is what keeps the format small (no stream state,
// no speculation state, no half-generated beats) and the resume-equivalence
// property testable. `captureSnapshot()` returning null is normal — callers
// simply don't save at that moment.

import {
  getLlmStatus,
  saveSnapshot as saveSnapshotBridge,
  type SaveSlotMeta,
} from "$lib/bridge";
import {
  AUTOSAVE_SLOT,
  SAVE_VERSION,
  checkpointSlotName,
  type SaveConversationState,
  type SaveEngineInfo,
  type SavePresentationState,
  type SaveSnapshot,
  type SaveVersions,
} from "$lib/save/saveTypes";
import { readAppVersion } from "$lib/save/saveVersions";
import type { AttributedEntry } from "$lib/dialoguePrompt";
import type { SerializedInkTimer } from "$lib/player/inkTimerTag";
import type { SavedHudAction } from "$lib/player/hudRegistry";
import { addLogEntry } from "$lib/stores/transparencyStore";

export interface SaveSessionCtx {
  getStoryId(): string;
  /** Slot name → character id for the characters in play. */
  getCharacterSelections(): Record<string, string>;
  /** Selected character for a story with no CHARACTERS block (null = none).
   *  Recorded in the snapshot, never in the save path. */
  getPrimaryCharacterId(): string | null;

  /** Engine state serializer (inkjs state.toJson()), null before load. */
  saveEngineState(): string | null;
  getCurrentKnot(): string | null;
  getConversationHistory(): AttributedEntry[];
  snapshotInkTimers(): SerializedInkTimer[];
  getCurrentImage(): string | null;
  /** The `# media_persistent:` mode: media survives knot changes. */
  getPersistentMedia(): boolean;
  getMemorySessionId(): string | null;
  getPlaytimeSeconds(): number;
  getNParallel(): number | null;

  /** Active conversation turn state (null unless the input is armed). */
  getConversationState(): SaveConversationState | null;

  /** The settled screen + its affordances (captured at every save point). */
  getPresentationState(): SavePresentationState;

  /** The HUD buttons + their cooldowns (`snapshotHudActions`). */
  getHudState(): SavedHudAction[];

  /** Save provenance for the loaded story (`buildSaveVersions`), null before
   *  the story is loaded. `app` is filled in by the writer (async). */
  getSaveVersions(): SaveVersions | null;

  /** The quiescence gate: flow IDLE and nothing generating/streaming. */
  isQuiescent(): boolean;
}

export function createSaveSession(ctx: SaveSessionCtx) {
  /** Fingerprint of the last successful autosave — skip identical writes (a
   *  no-op tap settles back to IDLE without moving the story). */
  let lastAutosavedKey: string | null = null;

  /**
   * What "the story moved" means for autosave dedupe. Ink state alone is NOT
   * enough: a conversation reply never calls continueAsync/choose, so
   * `state.toJson()` is byte-identical across a whole exchange — the
   * reply-settle autosave would dedupe itself away and the autosave slot could
   * never hold `exchange_count > 0`, which is exactly the mid-conversation
   * save the `conversation` block exists for. The exchange count and the
   * transcript length are what advance on that path.
   *
   * The media persistence mode is in the key because it can change while the
   * Ink state does not: a HUD action knot that calls `~ media()` with
   * `# media_persistent:` sets the mode, then its Ink state is rolled back.
   */
  function autosaveKey(snapshot: SaveSnapshot): string {
    const exchanges = snapshot.conversation?.exchange_count ?? -1;
    const persistent = snapshot.media?.persistent === true;
    return `${exchanges}:${snapshot.conversation_history.length}:${persistent}:${snapshot.ink_state}`;
  }

  function captureSnapshot(): SaveSnapshot | null {
    if (!ctx.isQuiescent()) return null;
    const inkState = ctx.saveEngineState();
    if (!inkState) return null;

    return {
      save_version: SAVE_VERSION,
      created_at: new Date().toISOString(),
      playtime_seconds: ctx.getPlaytimeSeconds(),
      story_id: ctx.getStoryId(),
      character_selections: ctx.getCharacterSelections(),
      primary_character_id: ctx.getPrimaryCharacterId(),
      current_knot: ctx.getCurrentKnot(),
      ink_state: inkState,
      conversation_history: ctx.getConversationHistory(),
      timers: ctx.snapshotInkTimers(),
      media: { current_path: ctx.getCurrentImage(), persistent: ctx.getPersistentMedia() },
      conversation: ctx.getConversationState(),
      presentation: ctx.getPresentationState(),
      hud: ctx.getHudState(),
      memory_session_id: ctx.getMemorySessionId(),
      // Filled by the writers (needs an async status call).
      engine_info: { model_name: null, n_parallel: ctx.getNParallel(), per_slot_ctx: null },
      // Which story/engine versions produced this save (provenance; the
      // writer fills `app`). Every autosave, manual slot and checkpoint
      // carries it — they are all this one snapshot shape.
      versions: ctx.getSaveVersions(),
    };
  }

  async function fillEngineInfo(info: SaveEngineInfo): Promise<void> {
    try {
      const status = await getLlmStatus();
      info.model_name = status.model_name ?? null;
    } catch {
      // Informational only — a save without a model name is still valid.
    }
  }

  /** Slot writes started but not landed. A snapshot is captured at a
   *  quiescent settle, but its write awaits two lookups first, so the story
   *  can reach END or a `# death:` before the write lands. */
  const pendingWrites = new Set<Promise<unknown>>();

  function writeSlot(slot: string, snapshot: SaveSnapshot): Promise<SaveSlotMeta> {
    const write = (async () => {
      await fillEngineInfo(snapshot.engine_info);
      if (snapshot.versions) snapshot.versions.app = await readAppVersion();
      return await saveSnapshotBridge(ctx.getStoryId(), slot, JSON.stringify(snapshot));
    })();
    pendingWrites.add(write);
    void write.finally(() => pendingWrites.delete(write)).catch(() => {});
    return write;
  }

  /**
   * Resolves once every slot write already started has landed (or failed).
   * END and death bookkeeping (deleting the autosave, recording a death or a
   * completion) wait on this, so a pre-END autosave can't land after the
   * autosave delete and leave a finished story resumable.
   */
  async function whenWritesSettle(): Promise<void> {
    await Promise.allSettled([...pendingWrites]);
  }

  /**
   * Autosave if the story is at a quiescent point and has moved since the
   * last autosave. Fire-and-forget from the advance settle path — never
   * blocks or throws into the flow pipeline.
   */
  async function maybeAutosave(reason: string): Promise<void> {
    try {
      const snapshot = captureSnapshot();
      if (!snapshot) return;
      const key = autosaveKey(snapshot);
      if (key === lastAutosavedKey) return;
      await writeSlot(AUTOSAVE_SLOT, snapshot);
      lastAutosavedKey = key;
      console.log(`[Save] Autosaved (${reason})`);
    } catch (e) {
      // An autosave failure must never disturb play; the pane records it.
      console.warn("[Save] Autosave failed:", e);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "system",
        severity: "warning",
        source: "save_system",
        message: `Autosave failed: ${e}`,
        details: { reason },
      });
    }
  }

  /**
   * Write a `# checkpoint:` slot (Agentic Ink 1.7). Silent by design — the
   * only visible trace is the backend's Transparency DiskWrite entry. The
   * label slugs to the slot name, so any run reaching the same checkpoint
   * overwrites it. Returns false when the story isn't at a quiescent point
   * yet (the caller keeps its latch and retries at the next settle) or the
   * write failed (logged, non-fatal — same policy as maybeAutosave).
   */
  async function writeCheckpoint(label: string): Promise<boolean> {
    const snapshot = captureSnapshot();
    if (!snapshot) return false;
    snapshot.checkpoint_label = label;
    const slot = checkpointSlotName(label, ctx.getCurrentKnot() ?? "");
    try {
      await writeSlot(slot, snapshot);
      console.log(`[Save] Checkpoint written: ${slot} ("${label}")`);
      return true;
    } catch (e) {
      console.warn("[Save] Checkpoint write failed:", e);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "system",
        severity: "warning",
        source: "save_system",
        message: `Checkpoint write failed: ${e}`,
        details: { slot, label },
      });
      return true; // consumed: don't retry a write the backend rejected
    }
  }

  /** Manual save into a slot. Throws when not at a quiescent point (the UI
   *  disables the button, this is the backstop). */
  async function saveToSlot(slot: string): Promise<SaveSlotMeta> {
    const snapshot = captureSnapshot();
    if (!snapshot) {
      throw new Error("Cannot save while the story is generating — wait for the scene to settle.");
    }
    return await writeSlot(slot, snapshot);
  }

  /** After restoring from a snapshot, treat its state as already autosaved. */
  function primeAutosaveDedupe(snapshot: SaveSnapshot): void {
    lastAutosavedKey = autosaveKey(snapshot);
  }

  return { captureSnapshot, maybeAutosave, writeCheckpoint, saveToSlot, primeAutosaveDedupe, whenWritesSettle };
}

export type SaveSession = ReturnType<typeof createSaveSession>;
