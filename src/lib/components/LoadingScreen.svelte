<script lang="ts">
  // Story-load progress screen (SPLIT-P9b) — carved out of StoryPlayer.
  // `spin` is a scoped copy (StoryPlayer keeps its own for .thinking-spinner
  // — scoped keyframes don't clash).
  //
  // One line per step, each waiting, running or done. Steps overlap (the
  // engine can load while the story compiles), so several lines can be
  // running at once. Names only: no counts, sizes or percentages.

  import { LOAD_STEP_LABELS, type LoadSteps } from '$lib/player/storyLoad';
  import { unattendedModelLoad } from '$lib/stores/modelLoadStore';
  import { cancelModelLoad } from '$lib/bridge';

  interface Props {
    steps: LoadSteps;
    /** A save is being restored: show the "Restoring save" line. */
    resuming?: boolean;
    /** The story is waiting on its own engine launch. Only then is a load
     *  in flight this screen's to cancel: image indexing also loads a model
     *  outside the blocking dialog, and that one is not the player's wait. */
    waitingForEngine?: boolean;
  }

  let { steps, resuming = false, waitingForEngine = false }: Props = $props();

  const lines = $derived(LOAD_STEP_LABELS.filter((line) => line.id !== 'save' || resuming));

  // A story launch loads the engine without the blocking loading dialog
  // (this screen reports it), so the dialog's Cancel has to live here.
  const cancellable = $derived(waitingForEngine ? $unattendedModelLoad : null);
  let cancellingId = $state<string | null>(null);
  const cancelling = $derived(cancellingId !== null && cancellingId === cancellable?.loadId);

  async function cancelEngineLoad() {
    const load = cancellable;
    if (!load || cancelling) return;
    cancellingId = load.loadId;
    try {
      await cancelModelLoad(load.loadId);
    } catch (e) {
      console.warn('[LoadingScreen] Could not cancel the engine load:', e);
      cancellingId = null;
    }
  }

  // Escape cancels, as it does in the blocking loading dialog. Captured so
  // the player's own Escape handling does not also act on it.
  function keydown(event: KeyboardEvent) {
    if (!cancellable || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void cancelEngineLoad();
  }
</script>

<svelte:window onkeydowncapture={keydown} />

<div class="loading">
  <div class="spinner"></div>
  <div class="loading-phases">
    {#each lines as line (line.id)}
      <p
        class="loading-phase"
        class:active={steps[line.id] === 'active'}
        class:done={steps[line.id] === 'done'}
      >
        {line.label}
      </p>
    {/each}
  </div>
  {#if cancellable}
    <button class="btn btn-secondary loading-cancel" onclick={cancelEngineLoad} disabled={cancelling}>
      {cancelling ? 'Cancelling…' : 'Cancel'}
    </button>
  {/if}
</div>

<style>
  /* Loading state */
  .loading {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    color: #fff;
  }

  .spinner {
    width: 48px;
    height: 48px;
    border: 3px solid #333;
    border-top-color: #fff;
    border-radius: 50%;
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .loading-phases {
    margin-top: 1.5rem;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;
  }

  .loading-phase {
    margin: 0;
    font-size: 0.9rem;
    color: #4c566a;
    transition: color 0.3s ease, opacity 0.3s ease;
    opacity: 0.5;
  }

  .loading-phase.active {
    color: #88c0d0;
    opacity: 1;
    font-weight: 500;
  }

  .loading-phase.done {
    color: #a3be8c;
    opacity: 0.7;
  }

  .loading-phase.done::before {
    content: "✓ ";
  }

  .loading p {
    margin-top: 1rem;
  }

  .loading-cancel {
    margin-top: 2rem;
  }

  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation: none;
    }
  }
</style>
