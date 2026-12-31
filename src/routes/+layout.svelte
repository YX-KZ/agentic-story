<script lang="ts">
  /**
   * Root Layout
   *
   * Global systems: transparency pane, download dialog, overlay panels
   * (Settings, Model Manager), and debug-tool quit confirmation.
   *
   * Settings and Model Manager render as overlay panels so the underlying
   * page (including an active StoryPlayer) stays mounted.
   */

  import { onMount, onDestroy } from 'svelte';
  import { goto } from '$app/navigation';
  import { listen, type UnlistenFn } from '@tauri-apps/api/event';
  import '$lib/styles/overlay-system.css';
  import '$lib/styles/dialog-system.css';
  import { addLogEntry, initTransparency, stopTransparency, transparencyPaneVisible, toggleTransparencyPane, analysisProgress, clipIndexProgress } from '$lib/stores/transparencyStore';
  import type { ClipIndexProgress, ClipIndexComplete } from '$lib/bridge';
  import { initInputModality } from '$lib/stores/inputModality';
  import { startControllerService } from '$lib/input/controllerInput';
  import { startControllerAudit } from '$lib/input/controllerAudit';
  import { initUiSettings } from '$lib/uiSettings';
  import { isTauriRuntime, checkGpuDriver } from '$lib/bridge';
  import { downloadDialogRequest } from '$lib/stores/downloadStore';
  import { activeOverlay, aboutOpen, openOverlay, closeOverlay } from '$lib/stores/overlayStore';
  import { initEngineErrors, stopEngineErrors } from '$lib/stores/engineErrorStore';
  import TransparencyPane from '$lib/components/TransparencyPane.svelte';
  import IndexingBar from '$lib/components/IndexingBar.svelte';
  import ModelDownloadDialog from '$lib/components/ModelDownloadDialog.svelte';
  import FirstRunSetup from '$lib/components/FirstRunSetup.svelte';
  import ModelManagerOverlay from '$lib/components/ModelManagerOverlay.svelte';
  import SettingsPanel from '$lib/components/SettingsPanel.svelte';
  import AboutDialog from '$lib/components/AboutDialog.svelte';
  import EngineErrorDialog from '$lib/components/EngineErrorDialog.svelte';
  import ModelLoadingDialog from '$lib/components/ModelLoadingDialog.svelte';
  import LeaveStoryDialog from '$lib/components/LeaveStoryDialog.svelte';
  import { initModelLoads, stopModelLoads } from '$lib/stores/modelLoadStore';
  import type { Snippet } from 'svelte';
  import { installGamepadBridge, gamepadBridgeActive } from '$lib/gamepadBridge';

  // Gamepad polyfill install — script body, NOT onMount: the root layout's
  // script runs before any page component initializes, so the standard
  // Gamepad API surface exists before every $effect probe (wheel-tester),
  // the virtual controller's first frame, and the Transparency probe below.
  // No-op wherever navigator.getGamepads already exists (Windows WebView2,
  // plain browsers) or outside Tauri.
  installGamepadBridge();

  let { children }: { children: Snippet } = $props();

  let unlisteners: UnlistenFn[] = [];

  // Active input-device detection (last-used-wins → data-input-method on <html>).
  let disposeInputModality: (() => void) | null = null;
  let stopControllerService: (() => void) | null = null;
  let stopControllerAudit: (() => void) | null = null;

  // Pending debug navigation (waiting for user confirmation)
  let pendingDebugRoute = $state<string | null>(null);

  /** Whether user is currently in a story. */
  function isInStory(): boolean {
    return typeof document !== 'undefined' &&
      document.querySelector('[data-story-player]') !== null;
  }

  /** Navigate to a debug tool, warning if a story is active. */
  function navigateDebugTool(route: string) {
    if (isInStory()) {
      pendingDebugRoute = route;
    } else {
      goto(route);
    }
  }

  function confirmLeaveStory() {
    if (pendingDebugRoute) {
      const route = pendingDebugRoute;
      pendingDebugRoute = null;
      goto(route);
    }
  }

  function cancelLeaveStory() {
    pendingDebugRoute = null;
  }

  onMount(async () => {
    disposeInputModality = initInputModality();
    // The one virtual controller runs for the app's lifetime: pad use flips
    // the input modality even before any surface claims the pad.
    stopControllerService = startControllerService();
    // Dev builds only: warn about a popup a controller can't reach.
    if (import.meta.env.DEV) stopControllerAudit = startControllerAudit();

    // Plain-browser dev (vite without the Tauri shell, e.g. /gesture-tester
    // opened from a phone): every invoke/listen throws, and an onMount
    // rejection takes down the whole page. Skip the backend wiring; the
    // pure-frontend routes still work.
    if (!isTauriRuntime()) {
      console.warn('[layout] No Tauri runtime — skipping settings/transparency/menu wiring (browser dev mode)');
      return;
    }

    initTransparency();
    await initEngineErrors();
    await initModelLoads();

    // NVIDIA driver too old or missing for the bundled CUDA engine → the
    // backend raises the gpu_driver engine-error dialog (listener is up by
    // now). Without this the engine silently runs every reply on the CPU.
    void checkGpuDriver().catch((e) => console.warn('[layout] GPU driver check failed', e));

    // Gamepad probe — the definitive in-app answer to "why doesn't my
    // controller work", visible in the Transparency Pane (Ctrl+D) instead of
    // requiring devtools. Three possible sources:
    // "bridge" = the gilrs polyfill installed above (macOS/Linux
    // — pads appear as soon as they're connected), "native" = the webview's
    // own Gamepad API (Windows WebView2 — a pad surfaces after its first
    // button press), "none" = neither (controller input unavailable).
    const gamepadsAvailable = typeof navigator.getGamepads === 'function';
    const gamepadSource = !gamepadsAvailable ? 'none' : gamepadBridgeActive() ? 'bridge' : 'native';
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'system',
      severity: gamepadsAvailable ? 'safe' : 'warning',
      source: 'gamepad',
      message:
        gamepadSource === 'bridge'
          ? 'Gamepad API provided by the native bridge (gilrs) — controllers appear as soon as they are connected, no button press needed (story text: A advances; word wheel: stick aims, A confirms, B collapses)'
          : gamepadSource === 'native'
            ? 'Gamepad API native in this webview — a controller appears after its first button press (story text: A advances; word wheel: stick aims, A confirms, B collapses)'
            : 'Gamepad API unavailable — controller input disabled (see terminal [Gamepad] log at launch)',
      details: null,
    });

    // Apply user UI settings (scale, font size, contrast, motion) app-wide,
    // now and on every settings save.
    unlisteners.push(await initUiSettings());

    // Background CLIP indexing (story open): one event per batch landed on
    // disk, one at the end. Lives here so the launcher and the player both
    // show the "Indexing images" strip.
    unlisteners.push(await listen<ClipIndexProgress>('clip_index_progress', (event) => {
      const p = event.payload;
      clipIndexProgress.set({
        running: p.done < p.total,
        current: p.done,
        total: p.total,
        currentFile: p.current_file,
        folder: p.folder,
      });
    }));
    unlisteners.push(await listen<ClipIndexComplete>('clip_index_complete', (event) => {
      const c = event.payload;
      clipIndexProgress.set({ running: false, current: c.indexed, total: c.indexed, currentFile: '', folder: '' });
      if (c.indexed > 0 || c.failed > 0 || c.cancelled) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'media',
          severity: c.failed > 0 ? 'info' : 'safe',
          source: 'clip_index',
          message: c.cancelled
            ? `Image indexing stopped: ${c.indexed} embedded, ${c.failed} failed (resumes next time)`
            : `Image indexing finished: ${c.indexed} embedded, ${c.failed} failed in ${(c.elapsed_ms / 1000).toFixed(0)} s`,
          details: { ...c },
        });
      }
    }));

    const menuUn = await listen<string>('menu_action', (event) => {
      const action = event.payload;
      switch (action) {
        case 'model_manager':
          openOverlay('model-manager');
          break;
        case 'media_search_tester':
          navigateDebugTool('/media-tester');
          break;
        case 'vlm_comparison':
          navigateDebugTool('/vlm-compare');
          break;
        case 'download_all':
          downloadDialogRequest.set({ mode: 'all' });
          break;
        case 'transparency_pane':
          toggleTransparencyPane();
          break;
        case 'settings':
          openOverlay('settings');
          break;
        case 'about':
          aboutOpen.set(true);
          break;
      }
    });
    unlisteners.push(menuUn);
  });

  onDestroy(() => {
    stopTransparency();
    stopEngineErrors();
    stopModelLoads();
    disposeInputModality?.();
    disposeInputModality = null;
    stopControllerService?.();
    stopControllerService = null;
    stopControllerAudit?.();
    stopControllerAudit = null;
    for (const fn of unlisteners) fn();
    unlisteners = [];
  });
</script>

<!-- App container with flex layout for split view -->
<div class="app-layout" class:pane-open={$transparencyPaneVisible}>
  <!-- Main content area (shrinks when pane is open) -->
  <main
    class="main-content"
    class:indexing={$analysisProgress.running || $clipIndexProgress.running}
    class:indexing-two={$analysisProgress.running && $clipIndexProgress.running}
  >
    {@render children()}
  </main>

  <!-- Transparency pane (global, always available via Ctrl+D) -->
  <TransparencyPane />
</div>

<!-- Image-indexing strip pinned to the window top (shows only while running) -->
<IndexingBar />

<!-- Overlay panels — rendered on top, page stays mounted underneath -->
<ModelManagerOverlay visible={$activeOverlay === 'model-manager'} onClose={closeOverlay} />
{#if $activeOverlay === 'settings'}
  <!-- A dialog: the controller navigator traps to it (B presses Close). -->
  <div class="overlay-panel" role="dialog" aria-modal="true" aria-label="Settings">
    <SettingsPanel onClose={closeOverlay} />
  </div>
{/if}

<!-- About (native menu): after the panels, so it opens on top of them -->
{#if $aboutOpen}
  <AboutDialog onClose={() => aboutOpen.set(false)} />
{/if}

<!-- Global download dialog -->
<ModelDownloadDialog />

<!-- First-launch setup (and its progress strip); also opened from the Model Manager -->
<FirstRunSetup />

<!-- Global engine-error dialog (classified llama-server failures) -->
<EngineErrorDialog />

<ModelLoadingDialog />

<!-- Debug tool quit confirmation -->
{#if pendingDebugRoute}
  <LeaveStoryDialog
    message="Opening this tool will end your current story. Any unsaved progress may be lost."
    onStay={cancelLeaveStory}
    onLeave={confirmLeaveStory}
  />
{/if}

<style>
  .app-layout {
    display: flex;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
  }

  .main-content {
    flex: 1;
    min-width: 0;
    height: 100%;
    overflow: auto;
    margin-right: var(--transparency-pane-width, 0);
    transition: margin-right 0.2s ease;
  }

  /* Clear the fixed IndexingBar; border-box keeps children's 100% heights
     inside the viewport. */
  .main-content.indexing {
    box-sizing: border-box;
    padding-top: var(--indexing-bar-height);
  }

  /* Both strips (CLIP indexing + VLM describing) stacked. */
  .main-content.indexing-two {
    padding-top: calc(2 * var(--indexing-bar-height));
  }

  .main-content :global(> *) {
    min-height: 100%;
  }
</style>
