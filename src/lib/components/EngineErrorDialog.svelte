<script lang="ts">
  /**
   * Global engine-error dialog.
   *
   * Surfaces classified llama-server failures (OOM, compute error, context
   * overflow, crash) as a modal instead of letting raw engine output leak
   * into story text. Mounted once in the root layout; driven by
   * engineErrorStore, which dedupes the event storm a broken engine
   * produces (every in-flight request fails at once).
   *
   * Recovery (P3): for memory-class failures the dialog offers the local
   * models as a scale-down picker (smallest first, sizes shown — downloads
   * are deliberately NOT offered mid-story; more options live at story
   * start). Switching goes through the store's recovery handler when a
   * story is active (relaunch with unchanged slot topology + resume from
   * autosave), or a plain engine relaunch from the menu.
   */

  import {
    activeEngineError,
    closeEngineErrorAfterRecovery,
    dismissEngineError,
    getEngineRecoveryHandler,
  } from '$lib/stores/engineErrorStore';
  import {
    listLocalChatModels,
    recoverEngineWithModel,
    isModelLoadCancelled,
    type EngineErrorKind,
    type LocalLlmModel,
  } from '$lib/bridge';
  import { openUrl } from '@tauri-apps/plugin-opener';

  const TITLES: Record<EngineErrorKind, string> = {
    out_of_memory: 'Model Too Large',
    compute_error: 'AI Engine Error',
    context_exceeded: 'Context Size Exceeded',
    crashed: 'AI Engine Stopped',
    gpu_driver: 'Update Your NVIDIA Driver',
    other: 'AI Engine Error',
  };

  const NVIDIA_DRIVERS_URL = 'https://www.nvidia.com/drivers';

  /** Kinds where switching to a smaller model is the actionable fix. */
  const RECOVERABLE: EngineErrorKind[] = ['out_of_memory', 'compute_error', 'crashed'];

  let error = $derived($activeEngineError);
  let showPicker = $derived(error !== null && RECOVERABLE.includes(error.kind));

  let localModels = $state<LocalLlmModel[]>([]);
  let selectedPath = $state<string | null>(null);
  let switching = $state(false);
  let switchError = $state<string | null>(null);

  // Refresh the picker whenever a recoverable error appears. Verdicts come
  // along: the machine knows which of these models it has already run — and
  // which it has already OOMed on — and a recovery picker that stays silent
  // about that sends the player into a second failure.
  $effect(() => {
    if (!showPicker) return;
    switchError = null;
    void listLocalChatModels(true)
      .then((models) => {
        localModels = models
          .filter((m) => !m.is_vlm)
          .sort((a, b) => a.size_bytes - b.size_bytes);
        // Preselect the step down the player is here to make: the largest
        // PROVEN model smaller than the one that failed, else the largest
        // smaller one that history hasn't condemned.
        const failed = localModels.find((m) => m.name === error?.modelName);
        const smaller = failed
          ? localModels.filter((m) => m.size_bytes < failed.size_bytes)
          : localModels.slice(0, -1);
        const usable = smaller.filter(
          (m) => m.verdict !== 'refuted' && m.verdict !== 'unsupported'
        );
        const provenSmaller = usable.filter((m) => m.verdict === 'proven');
        selectedPath =
          (provenSmaller.at(-1) ?? usable.at(-1) ?? localModels[0])?.relative_path ??
          null;
      })
      .catch((e) => {
        switchError = `Could not list local models: ${e}`;
      });
  });

  function gb(bytes: number): string {
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  }

  async function switchModel() {
    if (!selectedPath || switching) return;
    switching = true;
    switchError = null;
    try {
      const handler = getEngineRecoveryHandler();
      if (handler) {
        // In-story: relaunch with unchanged topology, then resume from the
        // autosave — the failed beat regenerates on the new model.
        await handler(selectedPath);
      } else {
        const result = await recoverEngineWithModel(selectedPath);
        if (!result.success) {
          throw new Error(result.error ?? 'Model load failed');
        }
      }
      closeEngineErrorAfterRecovery();
    } catch (e) {
      if (isModelLoadCancelled(e)) {
        dismissEngineError();
        return;
      }
      switchError = String(e);
    } finally {
      switching = false;
    }
  }
</script>

{#if error}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="confirm-overlay" role="presentation" onclick={dismissEngineError}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div
      class="confirm-dialog dialog-wide dialog-alert"
      role="dialog"
      aria-modal="true"
      aria-labelledby="engine-error-title"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
    >
      <h2 id="engine-error-title" class="dialog-title error">{TITLES[error.kind] ?? 'AI Engine Error'}</h2>
      <p>{error.userMessage}</p>

      {#if error.kind === 'context_exceeded'}
        <p>
          Context Size is in Settings &rarr; AI Models &rarr; Advanced. Stories with more
          characters use more memory.
        </p>
      {:else if error.kind === 'out_of_memory'}
        <p>
          A smaller model should run reliably. You can switch
          models from the main menu or the Model Manager.
        </p>
      {:else if error.kind === 'gpu_driver'}
        <p>
          Get the current GeForce or Studio driver from
          <button type="button" class="btn-link inline-link" onclick={() => void openUrl(NVIDIA_DRIVERS_URL)}>nvidia.com/drivers</button>
          or the NVIDIA app, install it, then restart Agentic Story.
        </p>
      {/if}

      {#if error.technicalSummary}
        <pre class="evidence">{error.technicalSummary}</pre>
      {/if}

      {#if showPicker && localModels.length > 0}
        <div class="picker">
          <p class="dialog-note">Switch to a smaller model (downloaded models only):</p>
          <div class="quant-list model-list">
            {#each localModels as model}
              <label class="quant-row" class:selected={selectedPath === model.relative_path}>
                <input
                  type="radio"
                  name="recovery-model"
                  value={model.relative_path}
                  bind:group={selectedPath}
                  disabled={switching}
                />
                <span class="quant-name">{model.relative_path}</span>
                {#if model.name === error.modelName}
                  <span class="quant-tag warn">Current — Failed</span>
                {:else if model.verdict === 'proven'}
                  <span class="quant-tag proven">Verified Working</span>
                {:else if model.verdict === 'refuted'}
                  <span class="quant-tag warn">Ran Out of Memory Here</span>
                {:else if model.verdict === 'unsupported'}
                  <span class="quant-tag warn">Incompatible</span>
                {/if}
                <span class="quant-size">{gb(model.size_bytes)}</span>
              </label>
            {/each}
          </div>
          <p class="dialog-note">More options (downloads, story recommendations) are available when starting a story.</p>
        </div>
      {/if}

      {#if switchError}
        <p class="dialog-error">{switchError}</p>
      {/if}

      <p class="dialog-note">Full details: Transparency Pane (Ctrl+D) and the engine log.</p>

      <div class="confirm-actions">
        {#if showPicker && localModels.length > 0}
          <button
            class="btn btn-go"
            disabled={!selectedPath || switching}
            onclick={switchModel}
          >
            {switching ? 'Switching…' : 'Switch to selected model'}
          </button>
        {/if}
        <button class="btn btn-secondary" data-pad-back disabled={switching} onclick={dismissEngineError}>Dismiss</button>
      </div>
    </div>
  </div>
{/if}

<style>
  /* A link inside a sentence takes the sentence's size. */
  .inline-link {
    padding: 0;
    font-size: inherit;
  }

  .evidence {
    background: #2e3440;
    border-radius: 6px;
    padding: 0.6rem 0.8rem;
    font-size: 0.75rem;
    line-height: 1.4;
    color: #d08770;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
    margin: 0 0 1rem;
  }

  .picker {
    margin: 0 0 1rem;
  }

  .model-list {
    margin-bottom: 0.75rem;
    padding: 0.4rem;
    background: var(--ui-page);
    border-radius: 8px;
  }
</style>
