<script lang="ts">
  /** About: the app and engine versions, for bug reports. Opened from the
   *  native menu, on top of whatever is showing. */
  import { onMount } from 'svelte';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { getLlamaBuildInfo, type LlamaBuildInfo } from '$lib/bridge';
  import { publicVersion } from '$lib/appVersion';

  const ENGINE_RELEASES_URL = 'https://github.com/ggerganov/llama.cpp/releases';

  interface Props { onClose: () => void; }
  let { onClose }: Props = $props();

  /** This build's app version (tauri.conf.json). */
  let appVersion = $state<string | null>(null);
  let buildInfo = $state<LlamaBuildInfo | null>(null);
  let buildInfoLoading = $state(true);
  let closeButton = $state<HTMLButtonElement | null>(null);

  onMount(() => {
    closeButton?.focus();

    // Spawns `llama-server --version`, which can take a moment to init
    // (Metal, etc.) — its row shows a spinner until it resolves.
    getLlamaBuildInfo()
      .then((info) => { buildInfo = info; })
      .catch(() => { buildInfo = null; })
      .finally(() => { buildInfoLoading = false; });

    import('@tauri-apps/api/app')
      .then(({ getVersion }) => getVersion())
      .then((v) => { appVersion = publicVersion(v); })
      .catch(() => { appVersion = null; });
  });

  let linkError = $state<string | null>(null);

  async function openReleases() {
    linkError = null;
    try {
      await openUrl(ENGINE_RELEASES_URL);
    } catch (e) {
      linkError = `Could not open the page: ${e}`;
    }
  }

  // Capture phase: Escape closes this popup and nothing under it hears it.
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    onClose();
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="confirm-overlay" role="presentation" onclick={onClose}>
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="about-title" tabindex="-1" onclick={(e) => e.stopPropagation()}>
    <h2 id="about-title" class="dialog-title">About Agentic Story</h2>
    <div class="about-row">
      <span class="about-label">Agentic Story</span>
      <span class="about-value">{appVersion ?? 'unknown'}</span>
    </div>
    <div class="about-row">
      <span class="about-label">AI engine (llama.cpp build)</span>
      <span class="about-value">
        {#if buildInfoLoading}
          <span class="btn-spinner" role="img" aria-label="Checking build"></span>
        {:else}
          {buildInfo?.running ?? buildInfo?.pinned ?? 'unknown'}
        {/if}
      </span>
    </div>
    <!-- `running` is normalised to the same `bN` shape as `pinned` by the
         Rust side, so this is a plain comparison. -->
    {#if buildInfo?.running && buildInfo.running !== buildInfo.pinned}
      <p class="dialog-note">Bundled with build {buildInfo.pinned}. A different build is running from <code>models/</code>.</p>
    {/if}
    <p class="dialog-note">
      The app comes with this engine. Newer ones are listed on the
      <!-- A button, not a link: the app opens links from a click listener on
           the window, and this popup keeps its clicks to itself. -->
      <button type="button" class="btn-link inline-link" onclick={openReleases}>llama.cpp releases page</button>.
    </p>
    {#if linkError}<p class="dialog-note" role="alert">{linkError}</p>{/if}
    <div class="confirm-actions">
      <button class="btn btn-secondary" data-pad-back bind:this={closeButton} onclick={onClose}>Close</button>
    </div>
  </div>
</div>

<style>
  .about-row { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; margin-bottom: 0.75rem; }
  .about-label { color: var(--ui-text-soft); font-size: 0.85rem; }
  .about-value { font-family: ui-monospace, monospace; font-size: 0.9rem; }
  .inline-link { padding: 0; font-size: inherit; }
</style>
