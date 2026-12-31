<script module lang="ts">
  const TABS = [
    { id: 'you', label: 'You' },
    { id: 'display', label: 'Display' },
    { id: 'input', label: 'Input' },
    { id: 'data', label: 'Data' },
  ] as const;
  type TabId = (typeof TABS)[number]['id'];

  /** The tab to open on: the last one used since the app started. */
  let lastTab: TabId = 'you';
</script>

<script lang="ts">
  /**
   * Settings Panel
   *
   * Rendered as an overlay from +layout.svelte so the underlying page
   * (including an active story) stays mounted.
   *
   * This file loads, saves and switches tabs; the controls live in
   * settings/*Tab.svelte. Every tab edits the one `settings` object, so edits
   * survive a tab switch and Save writes all of them.
   */

  import { onMount } from 'svelte';
  import {
    getSettings,
    saveSettings,
    getModelsConfig,
    listModels,
    getLlamaBuildInfo,
    estimateCharacterSlotVram,
    getContextPressure,
    getAppPaths,
    listSkippedFiles,
    speechProbe,
    type AppPathsInfo,
    type Settings,
    type ModelsConfigView,
    type DirEntry,
    type LlamaBuildInfo,
    type CharacterSlotVramEstimate,
    type ContextPressure,
    type SpeechCapability,
  } from '$lib/bridge';
  import { defaultTimerRanges, invalidTimerPresets } from './settings/timerRanges';
  import YouTab from './settings/YouTab.svelte';
  import DisplayTab from './settings/DisplayTab.svelte';
  import InputTab from './settings/InputTab.svelte';
  import DataTab from './settings/DataTab.svelte';

  interface Props { onClose: () => void; }
  let { onClose }: Props = $props();

  let settings = $state<Settings | null>(null);
  let loading = $state(true);
  let saving = $state(false);
  let saved = $state(false);
  let error = $state<string | null>(null);

  // Read once per opening and handed to the tabs, so switching tabs never
  // probes the machine again.
  // The speech probe never opens the microphone; null until it answers.
  let speechCapability = $state<SpeechCapability | null>(null);
  let skippedFiles = $state<string[]>([]);
  let appPaths = $state<AppPathsInfo | null>(null);
  let chatModels = $state<DirEntry[]>([]);
  let modelsConfig = $state<ModelsConfigView | null>(null);
  let buildInfo = $state<LlamaBuildInfo | null>(null);
  let slotVram = $state<CharacterSlotVramEstimate | null>(null);
  let contextPressure = $state<ContextPressure | null>(null);

  let tab = $state<TabId>(lastTab);
  let panelEl = $state<HTMLElement | null>(null);

  function selectTab(id: TabId) {
    if (id === tab) return;
    tab = id;
    lastTab = id;
    const scroller = panelEl?.closest('.overlay-panel');
    if (scroller) scroller.scrollTop = 0;
  }

  /** Left/Right move between tabs, and the focus moves along. */
  function onTabKeydown(e: KeyboardEvent) {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const from = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(from + step + TABS.length) % TABS.length];
    selectTab(next.id);
    document.getElementById(`settings-tab-${next.id}`)?.focus();
  }

  /** Tabs holding a value that can't be saved. */
  const timersInvalid = $derived(invalidTimerPresets(settings?.timer.ranges).length > 0);

  onMount(async () => {
    listSkippedFiles()
      .then((list) => (skippedFiles = list))
      .catch(() => {});
    try {
      const [settingsResult, modelResult, pathsResult, modelsCfg, speechResult] =
        await Promise.all([
          getSettings(),
          listModels().catch(() => [] as DirEntry[]),
          getAppPaths().catch(() => null),
          getModelsConfig().catch(() => null),
          // Never let a missing/older sidecar break the whole panel — the
          // toggle just renders as unavailable.
          speechProbe().catch(
            () =>
              ({
                available: false,
                onDevice: false,
                supported: false,
                installed: false,
                locale: '',
                assetStatus: 'unavailable',
                reason: 'Speech engine could not be reached',
                totalMemoryMb: 0,
              }) satisfies SpeechCapability
          ),
        ]);
      speechCapability = speechResult;
      // Older settings files predate ui.voice_input; default it off so the
      // checkbox can bind without guarding.
      settingsResult.ui.voice_input ??= false;
      // ...and ui.voice_auto_send; unset means on (the original behavior).
      settingsResult.ui.voice_auto_send ??= true;
      // Older settings files predate timer.appearance; ensure it exists so the
      // appearance controls can bind without guarding every field.
      settingsResult.timer.appearance ??= {};
      // The backend always fills timer.ranges; guard anyway so the range
      // rows can bind without null checks.
      settingsResult.timer.ranges ??= defaultTimerRanges();
      // Older settings files predate the player sheet.
      settingsResult.player ??= {};
      settings = settingsResult;
      chatModels = modelResult;
      modelsConfig = modelsCfg;
      appPaths = pathsResult;
    } catch (e) {
      error = String(e);
    }
    loading = false;

    // Per-slot KV VRAM estimate for the Characters Ready at Once hint (reads the
    // GGUF header of the configured model; non-blocking, best effort).
    estimateCharacterSlotVram()
      .then((est) => { slotVram = est; })
      .catch(() => { slotVram = null; });

    // What prompts have really cost this session. Empty until a story has
    // generated something, so it never blocks the panel.
    getContextPressure()
      .then((pressure) => { contextPressure = pressure; })
      .catch(() => { contextPressure = null; });

    // Says whether Faster Replies' Auto is on. It spawns `llama-server
    // --version`, which can take a moment, so it never blocks the panel.
    getLlamaBuildInfo()
      .then((info) => { buildInfo = info; })
      .catch(() => { buildInfo = null; });
  });

  async function handleSave() {
    if (!settings) return;
    saving = true;
    saved = false;
    error = null;
    try {
      await saveSettings(settings);
      saved = true;
      setTimeout(() => { saved = false; }, 2000);
    } catch (e) {
      error = String(e);
    }
    saving = false;
  }
</script>

<div class="panel-container" bind:this={panelEl}>
  <div class="panel-head">
    <header>
      <button class="btn btn-secondary" data-pad-back onclick={onClose}>Close</button>
      <h1>Settings</h1>
      <div class="header-actions">
        {#if saved}
          <span class="saved-label">Saved</span>
        {/if}
        <button
          class="btn btn-primary"
          disabled={saving || !settings || timersInvalid}
          title={timersInvalid ? 'Fix the timer ranges in You → Timers' : undefined}
          onclick={handleSave}
        >
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>
    </header>

    {#if settings}
      <div class="panel-tabs" role="tablist" aria-label="Settings sections">
        <!-- Every tab stays in the Tab order (no roving tabindex): the
             controller navigator only reaches focusable elements. -->
        {#each TABS as t (t.id)}
          <button
            class="panel-tab"
            role="tab"
            id="settings-tab-{t.id}"
            aria-selected={tab === t.id}
            aria-controls="settings-tabpanel"
            onclick={() => selectTab(t.id)}
            onkeydown={onTabKeydown}
          >
            {t.label}
            {#if t.id === 'you' && timersInvalid}
              <span class="panel-tab-flag" role="img" aria-label="needs fixing">!</span>
            {/if}
          </button>
        {/each}
      </div>
    {/if}

    {#if error}
      <div class="error-banner" role="alert"><p>{error}</p></div>
    {/if}
  </div>

  {#if loading}
    <div class="loading"><div class="spinner"></div><p>Loading settings...</p></div>
  {:else if settings}
    <div id="settings-tabpanel" role="tabpanel" aria-labelledby="settings-tab-{tab}">
      {#if tab === 'you'}
        <YouTab bind:settings />
      {:else if tab === 'display'}
        <DisplayTab bind:settings onError={(message) => (error = message)} />
      {:else if tab === 'input'}
        <InputTab bind:settings {speechCapability} />
      {:else}
        <DataTab
          bind:settings
          bind:skippedFiles
          {appPaths}
          {chatModels}
          {modelsConfig}
          {buildInfo}
          {slotVram}
          {contextPressure}
          onError={(message) => (error = message)}
        />
      {/if}
    </div>
  {/if}
</div>

<style>
  /* Panel, tabs, cards, buttons, inputs and hints are shared:
     styles/dialog-system.css. */
  .header-actions { display: flex; gap: 0.75rem; align-items: center; }
  .saved-label { color: #a3be8c; font-size: 0.85rem; font-weight: 500; }
</style>
