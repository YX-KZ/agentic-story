<script lang="ts">
  /**
   * In-story save/load slots dialog.
   *
   * 10 manual slots + the autosave and `# checkpoint:` slots (both
   * load-only), all belonging to the STORY —
   * one set of slots per story, each row naming the cast that save was played
   * with (characters keep their own continuity in .mv2; saves are never filed
   * per character). Opened from the hamburger menu. Saving is disabled while
   * the story is generating (quiescent-point rule — the Save button greys out
   * rather than capturing mid-stream). Loading REMOUNTS StoryPlayer via the
   * onLoad callback: restore happens only through the mount path, never in
   * place.
   */

  import { listSaves, deleteSave, getCharacters, type SaveSlotMeta } from '$lib/bridge';
  import { AUTOSAVE_SLOT, MANUAL_SLOT_COUNT, isCheckpointSlot, manualSlotName, savedPlaceLabel } from '$lib/save/saveTypes';
  import { isSaveFromChangedStory } from '$lib/save/saveVersions';

  interface Props {
    storyId: string;
    /** The running story's content hash — rows whose save recorded a
     *  different one get a subtle "story updated" marker. */
    currentStoryHash?: string | null;
    /** Whether a snapshot can be captured right now (quiescent point). */
    canSave: boolean;
    onSave: (slot: string) => Promise<void>;
    onLoad: (slot: string) => void;
    onClose: () => void;
  }
  let { storyId, currentStoryHash = null, canSave, onSave, onLoad, onClose }: Props = $props();

  /** Save provenance: this save was made against different story content. */
  function storyUpdated(meta: SaveSlotMeta | undefined): boolean {
    return !!meta && isSaveFromChangedStory(meta.story_hash, currentStoryHash);
  }
  const STORY_UPDATED_TITLE =
    'The story was updated since this save was made. It will still try to load.';

  let saves = $state<SaveSlotMeta[]>([]);
  let busySlot = $state<string | null>(null);
  let errorText = $state<string | null>(null);
  /** Non-empty slot armed for overwrite (two-click confirm). */
  let confirmOverwrite = $state<string | null>(null);

  /** Character index, for naming a save's cast (id → display name). */
  let characterNames = $state<Record<string, string>>({});

  async function refresh() {
    try {
      saves = await listSaves(storyId);
      errorText = null;
    } catch (e) {
      errorText = String(e);
    }
  }
  void refresh();
  void (async () => {
    try {
      const index = await getCharacters();
      characterNames = Object.fromEntries(index.map((c) => [c.id, c.name]));
    } catch {
      // Names are a nicety — the row still reads without them.
    }
  })();

  function metaFor(slot: string): SaveSlotMeta | undefined {
    return saves.find((s) => s.slot === slot);
  }

  /** A save belongs to the story and records the cast it was played with —
   *  say so on the row (no per-character save lines to disambiguate). */
  function castLabel(meta: SaveSlotMeta): string {
    const names = meta.character_ids.filter(Boolean).map((id) => characterNames[id] ?? id);
    return names.join(', ');
  }

  function slotLabel(meta: SaveSlotMeta): string {
    const when = meta.created_at ? new Date(meta.created_at).toLocaleString() : 'unknown time';
    const parts = [when];
    if (meta.current_knot) parts.push(savedPlaceLabel(meta.current_knot));
    const cast = castLabel(meta);
    if (cast) parts.push(`with ${cast}`);
    return parts.join(' — ');
  }

  async function handleSave(slot: string) {
    if (!canSave || busySlot) return;
    if (metaFor(slot) && confirmOverwrite !== slot) {
      confirmOverwrite = slot; // first click arms, second confirms
      return;
    }
    confirmOverwrite = null;
    busySlot = slot;
    try {
      await onSave(slot);
      await refresh();
    } catch (e) {
      errorText = String(e);
    } finally {
      busySlot = null;
    }
  }

  async function handleDelete(slot: string) {
    if (busySlot) return;
    busySlot = slot;
    try {
      await deleteSave(storyId, slot);
      await refresh();
    } catch (e) {
      errorText = String(e);
    } finally {
      busySlot = null;
    }
  }

  const manualSlots = Array.from({ length: MANUAL_SLOT_COUNT }, (_, i) => manualSlotName(i + 1));
  let autosaveMeta = $derived(saves.find((s) => s.slot === AUTOSAVE_SLOT));
  /** Story-authored `# checkpoint:` slots — load-only chapter entries (no
   *  Save, no delete: the story owns them and overwrites them as any run
   *  reaches them). `listSaves` order (created_at desc) = reached order. */
  let checkpointSaves = $derived(saves.filter((s) => isCheckpointSlot(s.slot)));
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="confirm-overlay" role="presentation" onclick={onClose}>
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="confirm-dialog dialog-wide saveload-dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="saveload-title"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
  >
    <h2 id="saveload-title" class="dialog-title info">Save / Load</h2>

    {#if !canSave}
      <p class="dialog-note">The story is generating — saving unlocks when the scene settles.</p>
    {/if}
    {#if errorText}
      <p class="dialog-error">{errorText}</p>
    {/if}

    <div class="slot-list">
      {#if autosaveMeta}
        <div class="slot-row autosave">
          <div class="slot-info">
            <span class="slot-name">Autosave{#if storyUpdated(autosaveMeta)}<span class="story-updated" title={STORY_UPDATED_TITLE}>story updated</span>{/if}</span>
            <span class="slot-detail">{slotLabel(autosaveMeta)}</span>
          </div>
          <div class="slot-actions">
            <button class="btn btn-secondary btn-small" disabled={busySlot !== null} onclick={() => onLoad(AUTOSAVE_SLOT)}>Load</button>
          </div>
        </div>
      {/if}

      {#each checkpointSaves as meta (meta.slot)}
        <div class="slot-row checkpoint">
          <div class="slot-info">
            <span class="slot-name">📍 {meta.checkpoint_label ?? meta.slot}{#if storyUpdated(meta)}<span class="story-updated" title={STORY_UPDATED_TITLE}>story updated</span>{/if}</span>
            <span class="slot-detail">{slotLabel(meta)}</span>
          </div>
          <div class="slot-actions">
            <button class="btn btn-secondary btn-small" disabled={busySlot !== null} onclick={() => onLoad(meta.slot)}>Load</button>
          </div>
        </div>
      {/each}

      {#each manualSlots as slot, i}
        {@const meta = metaFor(slot)}
        <div class="slot-row">
          <div class="slot-info">
            <span class="slot-name">Slot {i + 1}{#if storyUpdated(meta)}<span class="story-updated" title={STORY_UPDATED_TITLE}>story updated</span>{/if}</span>
            <span class="slot-detail">{meta ? slotLabel(meta) : 'Empty'}</span>
          </div>
          <div class="slot-actions">
            <button
              class={`btn btn-small ${confirmOverwrite === slot ? 'btn-danger' : 'btn-primary'}`}
              disabled={!canSave || busySlot !== null}
              onclick={() => handleSave(slot)}
            >
              {confirmOverwrite === slot ? 'Overwrite?' : busySlot === slot ? 'Saving…' : 'Save'}
            </button>
            {#if meta}
              <button class="btn btn-secondary btn-small" disabled={busySlot !== null} onclick={() => onLoad(slot)}>Load</button>
              <button class="btn btn-danger btn-small" disabled={busySlot !== null} onclick={() => handleDelete(slot)} aria-label={`Delete slot ${i + 1}`}>✕</button>
            {/if}
          </div>
        </div>
      {/each}
    </div>

    <div class="confirm-actions">
      <button class="btn btn-secondary" data-pad-back onclick={onClose}>Close</button>
    </div>
  </div>
</div>

<style>
  /* The slots scroll; the title and Close stay put. */
  .saveload-dialog {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .slot-list {
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .slot-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    background: #2e3440;
    border-radius: 8px;
    padding: 0.5rem 0.75rem;
  }

  .slot-row.autosave {
    border: 1px solid rgba(136, 192, 208, 0.35);
  }

  .slot-row.checkpoint {
    border: 1px solid rgba(163, 190, 140, 0.35);
  }

  .slot-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .slot-name {
    font-size: 0.9rem;
    font-weight: 600;
  }

  /* Save provenance: subtle, informational — the save still loads. */
  .story-updated {
    margin-left: 0.5rem;
    font-size: 0.7rem;
    font-weight: 400;
    color: #ebcb8b;
    opacity: 0.85;
  }

  .slot-detail {
    font-size: 0.75rem;
    color: #81a1c1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .slot-actions {
    display: flex;
    gap: 0.4rem;
    flex-shrink: 0;
  }
</style>
