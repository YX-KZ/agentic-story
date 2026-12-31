<script lang="ts">
  /** Typed confirmation before the record of one or more stories is erased. */
  import { onMount } from 'svelte';

  interface Props {
    /** The stories about to be cleared. */
    titles: string[];
    clearing: boolean;
    onConfirm: () => void;
    onCancel: () => void;
  }
  let { titles, clearing, onConfirm, onCancel }: Props = $props();

  let confirmText = $state('');
  let input = $state<HTMLInputElement | null>(null);
  const armed = $derived(!clearing && confirmText.trim().toLowerCase() === 'delete');

  onMount(() => input?.focus());

  function cancel() {
    if (!clearing) onCancel();
  }

  // Capture phase: Escape closes this popup and not the Settings panel under it.
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cancel();
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="confirm-overlay" role="presentation" onclick={cancel}>
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="clear-story-title" tabindex="-1" onclick={(e) => e.stopPropagation()}>
    <h2 id="clear-story-title" class="dialog-title">
      {titles.length === 1 ? `Clear ${titles[0]}` : `Clear ${titles.length} stories`}
    </h2>
    <p>
      This erases the record of your conversations in {titles.join(', ')}. It cannot be
      undone. Your saves and the characters' own memories are kept.
    </p>
    <form onsubmit={(e) => { e.preventDefault(); if (armed) onConfirm(); }}>
      <label class="confirm-row">
        <span>Type <code>delete</code> to confirm:</span>
        <input class="dialog-input" type="text" placeholder="delete" autocomplete="off" bind:value={confirmText} bind:this={input} />
      </label>
      <div class="confirm-actions">
        <button type="submit" class="btn btn-danger" disabled={!armed}>{clearing ? 'Clearing…' : 'OK, erase'}</button>
        <button type="button" class="btn btn-secondary" data-pad-back disabled={clearing} onclick={cancel}>Cancel</button>
      </div>
    </form>
  </div>
</div>

<style>
  .confirm-row { display: flex; align-items: center; gap: 0.6rem; margin-top: 0.9rem; }
  .confirm-row span { flex-shrink: 0; font-size: var(--font-dialog-note); color: var(--ui-text-soft); }
</style>
