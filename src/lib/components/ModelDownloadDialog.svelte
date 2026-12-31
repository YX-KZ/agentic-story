<script lang="ts">
  /**
   * ModelDownloadDialog
   *
   * Modal overlay for downloading models. Supports single-model and
   * download-all modes. Shows progress bar, speed, source domain,
   * and a cancel button.
   */

  import { onMount, onDestroy } from 'svelte';
  import {
    downloadModel,
    downloadAllRequired,
    cancelDownload,
    onDownloadProgress,
    isTauriRuntime,
    type DownloadProgress,
    type ModelRole,
  } from '$lib/bridge';
  import { downloadDialogRequest, modelManagerDownloadRequest, formatDownloadSize, formatDownloadPercent, downloadSizeTitle } from '$lib/stores/downloadStore';
  import { openOverlay } from '$lib/stores/overlayStore';
  import type { UnlistenFn } from '@tauri-apps/api/event';

  let progress = $state<DownloadProgress | null>(null);
  let started = $state(false);
  let finished = $state(false);
  let errorMsg = $state<string | null>(null);
  let unlistenProgress: UnlistenFn | null = null;

  // Read the dialog config from the store
  let config = $state<{ mode: 'single' | 'all'; role?: ModelRole } | null>(null);

  const unsubStore = downloadDialogRequest.subscribe((v) => {
    if (v?.mode === 'single' && v.role) {
      downloadDialogRequest.set(null);
      openOverlay('model-manager');
      modelManagerDownloadRequest.set(v.role);
      return;
    }

    config = v;
    if (v) {
      // Reset state when dialog opens
      progress = null;
      started = false;
      finished = false;
      errorMsg = null;
    }
  });

  onMount(async () => {
    // Browser dev mode (no Tauri shell): the progress listener would throw.
    if (!isTauriRuntime()) return;
    unlistenProgress = await onDownloadProgress((p) => {
      progress = p;
      if (p.state === 'complete' && p.file_index === p.file_count) {
        finished = true;
      }
      if (p.state === 'failed') {
        errorMsg = p.error;
      }
      if (p.state === 'cancelled') {
        errorMsg = 'Download cancelled';
      }
    });
  });

  onDestroy(() => {
    unlistenProgress?.();
    unsubStore();
  });

  function close() {
    downloadDialogRequest.set(null);
  }

  async function startDownload() {
    started = true;
    errorMsg = null;
    try {
      if (config?.mode === 'all') {
        await downloadAllRequired();
      } else if (config?.role) {
        await downloadModel(config.role);
      }
    } catch (e) {
      errorMsg = String(e);
    }
  }

  async function handleCancel() {
    try {
      await cancelDownload();
    } catch {
      // ignore
    }
  }

  function formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
  }

  function formatSpeed(bytesPerSec: number): string {
    return bytesPerSec > 0 ? `${formatBytes(bytesPerSec)}/s` : '— MB/s';
  }

  function extractDomain(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return 'unknown';
    }
  }
</script>

{#if config}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="confirm-overlay" role="presentation" onclick={close}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="download-dialog-title" tabindex="-1" onclick={(e) => e.stopPropagation()}>
      <h2 id="download-dialog-title" class="dialog-title" class:info={started}>
        {#if config.mode === 'all'}
          Download All Models
        {:else}
          Download Model
        {/if}
      </h2>

      {#if !started}
        <p>
          {#if config.mode === 'all'}
            Downloads what's missing: the memory model, the image search model, and an
            image analysis model in the size recommended for this computer's memory.
            You can pick a different size later in the Model Manager.
          {:else}
            Download the {config.role?.replace('_', ' ')} model.
          {/if}
        </p>
        <div class="confirm-actions">
          <button class="btn btn-go" data-pad-default onclick={startDownload}>Download</button>
          <button class="btn btn-stop" data-pad-back onclick={close}>Cancel</button>
        </div>
      {:else if finished && !errorMsg}
        <p>All files downloaded successfully.</p>
        <div class="confirm-actions">
          <button class="btn btn-primary" data-pad-back onclick={close}>Close</button>
        </div>
      {:else if errorMsg}
        <p class="dialog-error">{errorMsg}</p>
        <div class="confirm-actions">
          <button class="btn btn-go" onclick={() => { started = false; errorMsg = null; }}>Retry</button>
          <button class="btn btn-secondary" data-pad-back onclick={close}>Close</button>
        </div>
      {:else if progress}
        <div class="progress-section">
          <div class="file-info">
            <span class="filename">{progress.filename}</span>
            <span class="file-counter">({progress.file_index}/{progress.file_count})</span>
          </div>
          <div class="ui-progress">
            <div class="ui-progress-fill progress-bar" class:download-resuming={progress.state === 'queued'} style="width: {progress.state === 'queued' ? 25 : progress.percent.toFixed(1)}%"></div>
          </div>
          <div class="ui-progress-stats">
            <span>{formatDownloadPercent(progress)}</span>
            <span title={downloadSizeTitle(progress)}>{formatDownloadSize(progress)}</span>
            <span title="Network download speed; cached data excluded">{formatSpeed(progress.state === 'downloading' ? progress.speed : 0)}</span>
          </div>
          <p class="dialog-note model-name">{progress.model_name}</p>
          {#if progress.state === 'downloading' && !progress.bytes_total}
            <p class="dialog-note">Total size unavailable. Free disk space is being monitored.</p>
          {/if}
        </div>
        <div class="confirm-actions">
          <button class="btn btn-stop" data-pad-back onclick={handleCancel}>Cancel Download</button>
        </div>
      {:else}
        <p>Starting download...</p>
        <div class="confirm-actions">
          <button class="btn btn-stop" data-pad-back onclick={handleCancel}>Cancel Download</button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .progress-section {
    margin: 1rem 0;
  }

  .file-info {
    display: flex;
    gap: 0.5rem;
    align-items: baseline;
    margin-bottom: 0.5rem;
  }

  .filename {
    color: #eceff4;
    font-weight: 500;
    word-break: break-all;
  }

  .file-counter {
    color: #d8dee9;
    opacity: 0.7;
    font-size: 0.85rem;
  }

  .model-name {
    margin-top: 0.75rem;
  }
</style>
