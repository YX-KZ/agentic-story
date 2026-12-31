<script lang="ts">
  /**
   * MediaAnalysisDialog
   *
   * Modal shown when user clicks Play while VLM analysis is still running.
   * Options: "Play Anyway" (cancel analysis, swap to text LLM) or "Wait".
   * Both are fine, so both buttons are grey.
   * "Don't ask again" checkbox sets settings.media_analysis.auto_analyze = true.
   */

  import type { AnalysisProgressState } from '$lib/stores/transparencyStore';

  interface Props {
    progress: AnalysisProgressState;
    onPlayAnyway: () => void;
    onWait: () => void;
    onAutoAnalyze: (value: boolean) => void;
  }

  let { progress, onPlayAnyway, onWait, onAutoAnalyze }: Props = $props();

  let dontAskAgain = $state(false);
  let waiting = $state(false);

  function handlePlayAnyway() {
    if (dontAskAgain) {
      onAutoAnalyze(true);
    }
    onPlayAnyway();
  }

  function handleWait() {
    waiting = true;
    if (dontAskAgain) {
      onAutoAnalyze(true);
    }
    onWait();
  }

  let percentComplete = $derived(
    progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0
  );

  let currentFileName = $derived(
    progress.currentFile
      ? progress.currentFile.split('/').pop() ?? progress.currentFile
      : ''
  );
</script>

<div class="confirm-overlay overlay-top">
  <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="media-analysis-title" tabindex="-1">
    <h2 id="media-analysis-title" class="dialog-title info">Media Analysis in Progress</h2>

    <div class="progress-section">
      <div class="ui-progress">
        <div class="ui-progress-fill" style="width: {percentComplete}%"></div>
      </div>
      <div class="ui-progress-stats">
        <span>{progress.current} / {progress.total} images ({percentComplete}%)</span>
      </div>
      {#if currentFileName}
        <div class="current-file">Analyzing: {currentFileName}</div>
      {/if}
    </div>

    <p>
      {#if waiting}
        The story starts when this finishes.
      {:else}
        The app is writing descriptions of your images so stories can pick the right one. Play
        now with the ones that are ready, or wait for the rest.
      {/if}
    </p>

    {#if !waiting}
      <label class="dialog-check">
        <input type="checkbox" bind:checked={dontAskAgain} />
        Don't ask again (always play immediately)
      </label>
    {/if}

    <div class="confirm-actions">
      <button class="btn btn-secondary" onclick={handlePlayAnyway}>Play Anyway</button>
      <!-- B on the pad: waiting is the choice that stops nothing. -->
      <button class="btn btn-secondary" data-pad-back disabled={waiting} onclick={handleWait}>
        {#if waiting}
          <span class="btn-spinner" aria-hidden="true"></span>
          Waiting…
        {:else}
          Wait
        {/if}
      </button>
    </div>
  </div>
</div>

<style>
  .progress-section {
    margin-bottom: 1rem;
  }

  .current-file {
    margin-top: 0.25rem;
    font-size: 0.8rem;
    color: var(--ui-text-soft);
    opacity: 0.8;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
