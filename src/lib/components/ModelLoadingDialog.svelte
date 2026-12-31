<script lang="ts">
  import { blockingModelLoad, modelLoadLabel } from '$lib/stores/modelLoadStore';
  import { cancelModelLoad } from '$lib/bridge';

  let cancelButton: HTMLButtonElement | undefined = $state();
  let cancellingId = $state<string | null>(null);
  let cancelError = $state<string | null>(null);
  const cancelling = $derived(cancellingId === $blockingModelLoad?.loadId);

  $effect(() => {
    if ($blockingModelLoad?.loadId && cancelButton) {
      cancelError = null;
      cancelButton.focus();
    }
  });

  async function cancel() {
    const load = $blockingModelLoad;
    if (!load || cancelling) return;
    cancellingId = load.loadId;
    cancelError = null;
    try {
      await cancelModelLoad(load.loadId);
    } catch (error) {
      cancelError = `Could not stop loading: ${error}`;
      cancellingId = null;
    }
  }

  function keydown(event: KeyboardEvent) {
    if (!$blockingModelLoad) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); void cancel(); }
    if (event.key === 'Tab') { event.preventDefault(); cancelButton?.focus(); }
  }
</script>

<svelte:window onkeydowncapture={keydown} />

{#if $blockingModelLoad}
  <div class="confirm-overlay overlay-top">
    <div role="dialog" aria-modal="true" aria-labelledby="model-loading-title" tabindex="-1" class="confirm-dialog">
      <h2 id="model-loading-title" class="dialog-title info loading-title" aria-live="polite">
        <span class="btn-spinner" aria-hidden="true"></span>
        <span class="loading-label">{modelLoadLabel($blockingModelLoad)}</span>
      </h2>
      {#if cancelError}<p class="dialog-error" role="alert">{cancelError}</p>{/if}
      <div class="confirm-actions">
        <button class="btn btn-secondary" bind:this={cancelButton} data-pad-back onclick={cancel} disabled={cancelling}>
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .loading-title { display: flex; align-items: center; gap: 0.75rem; }
  .loading-label { min-width: 0; overflow-wrap: anywhere; }
</style>
