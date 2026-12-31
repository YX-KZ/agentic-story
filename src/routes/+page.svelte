<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import {
    getAppPaths,
    openStoriesFolder,
    openAuthoringGuide,
    getSettings,
    getStories,
    getStory,
    getCharacters,
    listModels,
    getLlmStatus,
    loadModel,
    isModelLoadCancelled,
    scanMissingSidecars,
    getSettingsLoadError,
    loadVlmForAnalysis,
    startAnalysis,
    cancelAnalysis,
    swapToTextLlm,
    saveSettings,
    listModelStatus,
    browseVlmTiers,
    type VlmTierBrowse,
    preflightStoryModel,
    storyEnginePreloadTarget,
    type EnginePreloadTarget,
    type DownloadProgress,
    clearStoryModelPref,
    storyModelRequest,
    type StoryModelRequestInfo,
    listSaves,
    getStoryProgress,
    getLastStop,
    skipFiles,
    type LastStop,
    getStoryCharacters,
    ensureStoryCast,
    promoteStoryCharacter,
    resetCharacterData,
    deleteLibraryCharacter,
    type StoryProgressEntry,
    type SaveSlotMeta,
    type AppPathsInfo,
    type Settings,
    type StoryIndexEntry,
    type CharacterIndexEntry,
    type DirEntry,
    type ServerStatus,
    type AnalysisProgress,
    type ModelRoleStatus,
    type StoryModelPreflight,
  } from "$lib/bridge";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { isCheckpointSlot, savedPlaceLabel } from "$lib/save/saveTypes";
  import StoryPlayer from "$lib/components/StoryPlayer.svelte";
  import ContinueCard from "$lib/launcher/ContinueCard.svelte";
  import StoryDetail from "$lib/launcher/StoryDetail.svelte";
  import LauncherTools from "$lib/launcher/LauncherTools.svelte";
  import ResetCharacterDialog from "$lib/launcher/ResetCharacterDialog.svelte";
  import { newestInProgress, relativeTimeLabel, storyBadge } from "$lib/launcher/progress";
  import {
    STORY_FILTERS,
    filterStories,
    isSampleStory,
    landingStoryFilter,
    parseStoryFilter,
    storyFilterCounts,
    type StoryFilter,
  } from "$lib/launcher/storyFilter";
  import type { PickerRow } from "$lib/launcher/pickerTypes";
  import MediaAnalysisDialog from "$lib/components/MediaAnalysisDialog.svelte";
  import CrashStopDialog from "$lib/components/CrashStopDialog.svelte";
  import ModelSelectorDialog from "$lib/components/ModelSelectorDialog.svelte";
  import {
    parseCharacterSlots,
    type CharacterSlotDefinition,
  } from "$lib/inkPreprocessor";
  import { slotsToMaterialize } from "$lib/storyPlayerHelpers";
  import { storyEngineSlots } from "$lib/player/storyLoad";
  import { ensureClipModelLoaded } from "$lib/player/frameworkBootstrap";
  import { awaitMemoryFinalize } from "$lib/stores/memoryFinalize";
  import {
    canStartStorySchema,
    storySchemaBadgeKind,
    storySchemaBadgeText,
    storySchemaPlayHint,
  } from "$lib/storySchemaUi";
  import { addLogEntry } from "$lib/stores/transparencyStore";
  import { analysisProgress as analysisProgressStore } from "$lib/stores/transparencyStore";
  import { activeOverlay, openOverlay } from "$lib/stores/overlayStore";
  import { registerPadRoot } from "$lib/input/padNavigator";
  import { get } from "svelte/store";
  import NeededModelsDialog from "$lib/components/NeededModelsDialog.svelte";
  import LeaveStoryDialog from "$lib/components/LeaveStoryDialog.svelte";
  import {
    SETUP_ROLES,
    formatModelSize,
    neededRoles,
    queueRoles,
    type NeededRole,
  } from "$lib/setup/firstRun";
  import { adoptOnlyChatModel } from "$lib/setup/chatModel";
  import {
    modelManagerDownloadRequest,
    downloadQueue,
    downloadProgress,
    neededModelsDismissed,
    setupScreenOpen,
    roleQueueId,
    queueIsBusy,
    type QueuedDownload,
    formatDownloadSize,
    formatDownloadPercent,
    downloadSizeTitle,
  } from "$lib/stores/downloadStore";

  interface StoryModelPreflightLog {
    story_id: string;
    stage: string;
    message: string;
    elapsed_ms: number;
    details: Record<string, unknown>;
  }

  // System state
  let paths = $state<AppPathsInfo | null>(null);
  let settings = $state<Settings | null>(null);
  let stories = $state<StoryIndexEntry[]>([]);
  let characters = $state<CharacterIndexEntry[]>([]);
  let models = $state<DirEntry[]>([]);
  let llmStatus = $state<ServerStatus | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  // Non-fatal: settings.json failed to parse and defaults are in use (the
  // corrupt file was backed up to settings.json.bak by the backend).
  let settingsLoadWarning = $state<string | null>(null);

  // Selection state
  let selectedStory = $state<string | null>(null);
  let selectedCharacter = $state<string | null>(null);
  let selectedModel = $state<string | null>(null);

  // Screen state (character library phase 4): null = the story list
  // (screen 1); a story id = its full-screen detail view (screen 2).
  let detailStoryId = $state<string | null>(null);
  // Cross-story progress rows — tri-state badges + the Continue card.
  let storyProgress = $state<StoryProgressEntry[]>([]);
  const progressById = $derived(new Map(storyProgress.map((p) => [p.story_id, p])));
  // Story-list tab (Played / Unplayed / All), persisted in settings.ui.
  // `_` sample stories show only under All.
  let storyFilter = $state<StoryFilter>("unplayed");
  const visibleStories = $derived(filterStories(stories, progressById, storyFilter));
  const storyFilterCount = $derived(storyFilterCounts(stories, progressById));
  // The selected story's own bundled cast (stories/{id}/characters/).
  let storyCastCharacters = $state<CharacterIndexEntry[]>([]);
  /** Armed by the Continue card: proceedToPlay consumes it and resumes this
   *  slot directly instead of showing the Continue dialog. Cleared on story
   *  switch and every dialog-cancel path so a bailed launch can't leak it
   *  into the next plain Play. */
  let pendingResumeSlot = $state<string | null>(null);
  /** Armed by the detail screen's Play / New Game button: proceedToPlay
   *  consumes it and starts FRESH without checking saves — the Continue
   *  button owns the "check saves and ask" path. Same clear discipline as
   *  pendingResumeSlot. */
  let pendingFreshStart = $state(false);

  // Multi-slot character picker state. Stories with 2+ slots in their
  // /* CHARACTERS: */ block get a per-slot chooser; 0/1-slot stories keep
  // the classic single-select. Empty selection = use story default/inline.
  let storySlots = $state<CharacterSlotDefinition[]>([]);
  let slotSelections = $state<Record<string, string>>({});
  let multiSlotStory = $derived(storySlots.length >= 2);

  async function selectStory(id: string) {
    selectedStory = id;
    storySlots = [];
    slotSelections = {};
    selectedCharacter = null;
    storyCastCharacters = [];
    pendingResumeSlot = null;
    pendingFreshStart = false;
    // Whatever went wrong for the last story is not a fact about this one.
    modelError = null;
    try {
      const story = await getStory(id);
      if (selectedStory !== id) return; // user switched stories mid-fetch
      storySlots = parseCharacterSlots(story.ink_content);
      // A CHARACTERS-block slot with its own personality is a story-owned
      // folder (generated from the block, regenerated when it changes) —
      // make it real BEFORE listing the cast so it shows as a "Story cast"
      // row with the same promote/reset menu as a writer-shipped folder.
      await ensureStoryCast(id, slotsToMaterialize(storySlots)).catch((e) => {
        console.warn("[Launcher] ensureStoryCast failed:", e);
      });
      if (selectedStory !== id) return;
      storyCastCharacters = await getStoryCharacters(id).catch(() => [] as CharacterIndexEntry[]);
    } catch (e) {
      console.warn("[Launcher] Could not parse character slots:", e);
    }
  }

  /** Open a story's full-screen detail view. */
  function openStoryDetail(id: string) {
    detailStoryId = id;
    // Opening a story is the signal that it is about to be played: get the
    // slow parts moving while the player looks at the cast. The engine only
    // when that is a known-good load Play would make without asking.
    void selectStory(id).then(() => maybePreloadEngine(id));
    void prewarmImageSearch(id);
  }

  function closeStoryDetail() {
    detailStoryId = null;
    pendingResumeSlot = null;
    pendingFreshStart = false;
  }

  /** Refresh just the progress rows (cheap; runs after every play session). */
  async function refreshProgress() {
    try {
      storyProgress = await getStoryProgress();
      // Playing the last unplayed story empties that tab.
      storyFilter = landingStoryFilter(storyFilter, stories, progressById);
    } catch (e) {
      console.warn("[Launcher] progress refresh failed:", e);
    }
  }

  // --- Continue hero card (newest in-progress run across stories) ---
  const heroProgress = $derived(newestInProgress(storyProgress));
  const heroStory = $derived(
    heroProgress ? (stories.find((s) => s.id === heroProgress.story_id) ?? null) : null
  );

  function resolveCastNames(ids: string[]): string {
    return ids
      .filter(Boolean)
      .map(
        (id) =>
          characters.find((c) => c.id === id)?.name ??
          storyCastCharacters.find((c) => c.id === id)?.name ??
          id
      )
      .join(", ");
  }

  /** One-click resume of the newest in-progress run. */
  async function continueFromCard() {
    if (!heroProgress) return;
    await selectStory(heroProgress.story_id);
    detailStoryId = heroProgress.story_id;
    pendingResumeSlot = heroProgress.autosave?.slot ?? "autosave";
    await startPlay();
  }

  // Play state
  let isPlaying = $state(false);
  /** Image search and/or memory search are not installed: asked at Play,
   *  once per session (`neededModelsDismissed`). */
  let neededForPlay = $state<NeededRole[] | null>(null);
  /** The memory model is missing: the launcher says so and offers it. */
  let memoryOff = $state<NeededRole | null>(null);
  let showVlmPreflightDialog = $state(false);
  let vlmPreflightStatus = $state<ModelRoleStatus | null>(null);
  // Characters/stories whose images still need descriptions (display names).
  let vlmMissingDescriptionSources = $state<string[]>([]);
  // The size tiers on offer (Low / Medium), sized for this machine; the
  // recommended one is pre-selected.
  let vlmTiers = $state<VlmTierBrowse[] | null>(null);
  let vlmTiersError = $state<string | null>(null);
  let vlmTierChoice = $state<string | null>(null);
  /** Shown when Play is pressed while a queued model is still arriving. */
  let showDownloadingDialog = $state(false);
  /** Start the story by itself the moment the queue empties. */
  let launchWhenFinished = $state(false);
  let queueEntries = $state<QueuedDownload[]>([]);
  let liveProgress = $state<DownloadProgress | null>(null);
  /** What the previous run was reading when it died (crash breadcrumb); null = clean exit. */
  let lastStop = $state<LastStop | null>(null);

  const queueRemaining = $derived(
    queueEntries.filter((e) => e.state === 'pending' || e.state === 'active')
  );
  const queueFailed = $derived(queueEntries.filter((e) => e.state === 'failed'));
  /** The memory model is already on its way: don't offer it again. */
  const memoryDownloadQueued = $derived(
    queueEntries.some(
      (e) => e.id === roleQueueId('text_embedding') && (e.state === 'pending' || e.state === 'active')
    )
  );

  /** The one model screen (ModelSelectorDialog): open while non-null. */
  let selectorPreflight = $state<StoryModelPreflight | null>(null);
  /** 'resolver' = preflight sent us there; 'override' = the player forced it. */
  let selectorMode = $state<'resolver' | 'override'>('resolver');
  let showDefaultModelDialog = $state(false);
  let selectedDefaultModel = $state<string>("");
  // Right-click menu on a story card (favorite info + per-launch override).
  let storyContextMenu = $state<{ storyId: string; x: number; y: number } | null>(null);
  let storyContextMenuInfo = $state<StoryModelRequestInfo | null>(null);

  // Loading states
  let loadingModel = $state(false);
  let modelLoadMessage = $state<string | null>(null);
  let modelError = $state<string | null>(null);

  /**
   * One engine launch the launcher started. Three kinds, by who waits:
   * - "dialog": an explicit pick (model selector, default-model dialog).
   *   The launcher awaits it behind the blocking loading dialog.
   * - "quiet": a story launch that needed no question. The player mounts
   *   at once and waits on `promise` while it reads, compiles and casts the
   *   story; the story loading screen reports it.
   * - "background": started when a story was opened, before Play, for a
   *   model that is remembered for the story and has loaded here before.
   *   A later Play press adopts it instead of starting a second launch.
   */
  interface EngineLoad {
    modelPath: string;
    nParallel: number;
    /** Resolves true when the engine is ready, false on failure or cancel. */
    promise: Promise<boolean>;
    settled: boolean;
    /** Someone is waiting on the result, so a failure must be shown. A
     *  background load nobody adopted fails without a launcher error. */
    attended: boolean;
  }
  let engineLoad: EngineLoad | null = null;
  /** Name shown as a hint while a quiet or background launch is running. */
  let backgroundLoadName = $state<string | null>(null);
  /** What the mounted player waits on. Undefined = the engine is ready. */
  let engineReadyForPlay = $state<Promise<boolean> | undefined>(undefined);
  /** `performance.now()` at the click that led to the mount (load-time row). */
  let launchStartedAt = $state<number | undefined>(undefined);

  /**
   * The launcher's copy of the model error.
   *
   * `modelError` is one shared string rendered by the launcher AND by
   * whichever model dialog is open, so a load failure showed up two or three
   * times at once — inside the dialog and again behind it. While a dialog
   * owns the message, the launcher stays quiet.
   */
  const launcherModelError = $derived(
    selectorPreflight !== null || showDefaultModelDialog ? null : modelError
  );

  // Analysis state
  let analysisRunning = $state(false);
  let analysisProgressLocal = $state<AnalysisProgress | null>(null);
  let vlmPort = $state<number | null>(null);
  let showAnalysisDialog = $state(false);
  let waitingForAnalysis = $state(false);
  let prevLastWritten: string | null = null;

  let unlisteners: UnlistenFn[] = [];

  onMount(() => {
    // Initialize: refreshAll + set up listeners + auto-analysis (all async, fire-and-forget)
    initPage();

    // Track the queue so Play can tell the player what it is waiting for, and
    // so "launch when finished" can fire the moment it empties.
    const unsubQueue = downloadQueue.subscribe((entries) => {
      const wasBusy = queueEntries.some(
        (e) => e.state === 'pending' || e.state === 'active'
      );
      queueEntries = entries;
      const nowIdle = !entries.some((e) => e.state === 'pending' || e.state === 'active');
      // A download just ended: the memory model may have arrived.
      if (wasBusy && nowIdle) void refreshMemoryOff();
      if (wasBusy && nowIdle && launchWhenFinished && showDownloadingDialog) {
        launchWhenFinished = false;
        showDownloadingDialog = false;
        void startPlay();
      }
    });
    const unsubProgress = downloadProgress.subscribe((p) => (liveProgress = p));
    // Models can also be installed from the Model Manager: look again when
    // an overlay closes.
    let overlayWasOpen = false;
    const unsubOverlay = activeOverlay.subscribe((panel) => {
      if (overlayWasOpen && panel === null) void refreshMemoryOff();
      overlayWasOpen = panel !== null;
    });
    unlisteners.push(unsubOverlay);

    return () => {
      for (const fn of unlisteners) {
        fn();
      }
      unlisteners = [];
      unsubQueue();
      unsubProgress();
    };
  });

  async function initPage() {
    await refreshAll();
    void refreshMemoryOff();

    // Crash breadcrumb: did the previous run die mid-file? The backend hands
    // this out once per app run, so the dialog cannot come back on remount.
    try {
      const stop = await getLastStop();
      if (stop.crumbs.length > 0 || stop.unreadable) lastStop = stop;
    } catch (e) {
      console.warn("[launcher] get_last_stop failed", e);
    }

    // Verbose backend-side story model preflight diagnostics.
    unlisteners.push(await listen<StoryModelPreflightLog>("story-model-preflight-log", (event) => {
      const log = event.payload;
      console.info(
        `[story-model-preflight] ${log.story_id} ${log.stage} +${log.elapsed_ms}ms: ${log.message}`,
        log.details,
      );
    }));

    // Listen for analysis progress events
    unlisteners.push(await listen<AnalysisProgress>("analysis_progress", (event) => {
      const progress = event.payload;
      analysisProgressLocal = progress;

      // Update the transparency store for the progress bar
      analysisProgressStore.set({
        running: progress.is_running,
        current: progress.current,
        total: progress.total,
        currentFile: progress.current_file,
      });

      // Yellow log for each new sidecar write (info = yellow, warning = red).
      // The payload carries only the latest path, never the finished list.
      if (progress.last_written && progress.last_written !== prevLastWritten) {
        const basename = progress.last_written.split(/[\\/]/).pop() ?? progress.last_written;
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'media',
          severity: 'info',
          source: 'vlm_analysis',
          message: `Writing ${basename}`,
          details: { path: progress.last_written, completed: progress.completed, failed: progress.failed },
        });
      }
      prevLastWritten = progress.last_written;

      // Check if analysis finished
      if (!progress.is_running) {
        analysisRunning = false;
        analysisProgressStore.set({
          running: false,
          current: progress.current,
          total: progress.total,
          currentFile: '',
        });

        // If user was waiting for analysis, proceed to play
        if (waitingForAnalysis) {
          waitingForAnalysis = false;
          showAnalysisDialog = false;
          proceedToPlay();
        }
      }
    }));

    // Listen for analysis_complete as a fallback
    unlisteners.push(await listen("analysis_complete", () => {
      analysisRunning = false;
      analysisProgressStore.set({
        running: false,
        current: analysisProgressLocal?.current ?? 0,
        total: analysisProgressLocal?.total ?? 0,
        currentFile: '',
      });
      if (waitingForAnalysis) {
        waitingForAnalysis = false;
        showAnalysisDialog = false;
        proceedToPlay();
      }
    }));

    // Rosters follow library lifecycle changes (promotion, reset, delete)
    // from any surface — the backend emits after every mutation.
    unlisteners.push(await listen("character_library_changed", () => {
      void refreshRosters();
    }));

    // Fire-and-forget: try auto-analysis
    tryAutoAnalysis();
  }

  /** Put the files the previous crash was reading on the skip list. */
  async function handleSkipFiles(paths: string[]) {
    if (paths.length === 0) return;
    try {
      await skipFiles(paths);
    } catch (e) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'system',
        severity: 'warning',
        source: 'crash_breadcrumb',
        message: `Could not update the skip list: ${e}`,
        details: { paths },
      });
    }
  }

  async function refreshAll() {
    try {
      loading = true;
      error = null;

      // Load system info in parallel
      const [pathsResult, settingsResult, storiesResult, charactersResult, modelsResult, statusResult, progressResult] = await Promise.all([
        getAppPaths(),
        getSettings(),
        getStories(),
        getCharacters(),
        listModels(),
        getLlmStatus(),
        getStoryProgress().catch(() => [] as StoryProgressEntry[]),
      ]);

      paths = pathsResult;
      settings = (await adoptOnlyChatModel(modelsResult).catch(() => null)) ?? settingsResult;
      stories = storiesResult;
      characters = charactersResult;
      models = modelsResult;
      llmStatus = statusResult;
      storyProgress = progressResult;
      // An empty saved tab opens on All; the saved choice itself is kept.
      storyFilter = landingStoryFilter(
        parseStoryFilter(settingsResult.ui?.launcher_filter),
        stories,
        progressById
      );

      // Surface (once) a settings.json parse failure — the backend fell back
      // to defaults and backed the file up; the user must not find out by
      // silently losing their configuration.
      getSettingsLoadError()
        .then((msg) => { settingsLoadWarning = msg; })
        .catch(() => { /* non-fatal */ });

      // Auto-select first available options (never a broken entry)
      const firstPlayable = stories.find((s) => !s.error);
      if (firstPlayable && !selectedStory) {
        selectedStory = firstPlayable.id;
      }
      // Character selection defaults to null ("Story's own characters")
      if (models.length > 0 && !selectedModel) {
        const configuredModel = settings.llm.model_path?.replace(/\\/g, "/");
        selectedModel = configuredModel && models.some((m) => m.name === configuredModel)
          ? configuredModel
          : models[0].name;
      }

      loading = false;
    } catch (e) {
      error = String(e);
      loading = false;
    }
  }

  /** Try to auto-analyze images on launch (fire-and-forget). */
  async function tryAutoAnalysis() {
    try {
      // Counts per folder only; the backend walks the folders itself when
      // the run starts (no 10k-path list over IPC).
      const scan = await scanMissingSidecars();
      if (scan.total_missing === 0) return;
      const folders = scan.folders.filter((f) => f.missing > 0).map((f) => f.path);

      // The indexing bar covers the VLM load too — it is a background load
      // (no blocking dialog), so this is the only sign that work started.
      analysisProgressStore.set({ running: true, current: 0, total: scan.total_missing, currentFile: '' });

      const result = await loadVlmForAnalysis();
      if (!result.success) {
        analysisProgressStore.set({ running: false, current: 0, total: 0, currentFile: '' });
        await promptForVlmIfMissing(folders, result.error);
        return;
      }

      analysisRunning = true;
      vlmPort = result.port ?? null;

      await startAnalysis({ folders }, result.port!);
    } catch (e) {
      // Non-fatal — analysis is optional (a Play click cancels the VLM load)
      if (!isModelLoadCancelled(e)) console.warn("[auto-analysis]", e);
      analysisRunning = false;
      analysisProgressStore.set({ running: false, current: 0, total: 0, currentFile: '' });
    }
  }

  /**
   * Offer the image-analysis model download — only ever reached when the
   * launcher scan found images without a description, i.e. a creator added
   * their own pictures (every shipped image already has one). Players who
   * never add images are never asked.
   */
  async function promptForVlmIfMissing(missingFolders: string[], errorMsg?: string | null) {
    if (missingFolders.length === 0) return;

    try {
      const statuses = await listModelStatus();
      const vlmStatus = statuses.find((status) => status.role === "vlm") ?? null;
      const modelMissing = !vlmStatus?.installed || errorMsg?.startsWith("MODEL_MISSING:vlm:");
      if (!modelMissing) return;

      vlmPreflightStatus = vlmStatus;
      vlmMissingDescriptionSources = [...new Set(missingFolders.map(sidecarFolderName))];
      showVlmPreflightDialog = true;
      // Size tiers: a cached repo listing, fetched while the dialog is up.
      vlmTiers = null;
      vlmTiersError = null;
      vlmTierChoice = null;
      try {
        const tiers = await browseVlmTiers();
        vlmTiers = tiers;
        vlmTierChoice = tiers.find((t) => t.recommended_tier)?.id ?? tiers[0]?.id ?? null;
      } catch (e) {
        vlmTiersError = String(e);
      }
    } catch (e) {
      console.warn("[vlm_preflight]", e);
    }
  }

  /** A scanned folder's character name or story title; story-cast folders
   *  (not in the library list) fall back to the folder name. */
  function sidecarFolderName(folder: string): string {
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
    const target = norm(folder);
    return (
      characters.find((c) => norm(c.path) === target)?.name ??
      stories.find((s) => norm(s.path) === target)?.title ??
      target.split("/").pop() ??
      folder
    );
  }

  function tierSizeLine(tier: VlmTierBrowse): string {
    const option = tier.browse?.options.find((o) => o.path === tier.recommended_path);
    if (!option) return tier.error ?? "not available right now";
    if (tier.uses_chat_model) {
      const reader = ((tier.browse?.projector?.total_bytes ?? 0) / 1e9).toFixed(1);
      return `Uses your chat model · ${tier.installed ? "ready" : `only its image reader to download, ${reader} GB`}`;
    }
    const bytes = option.total_bytes + (tier.browse?.projector?.total_bytes ?? 0);
    const gb = (bytes / 1e9).toFixed(1);
    return [option.label, `${gb} GB`, tier.installed ? "downloaded" : ""].filter(Boolean).join(" · ");
  }

  /** Red tag for a size this machine can't run — the LLM picker's warning.
   *  The recommended tier never gets one (it's the recommendation). */
  function tierTooLarge(tier: VlmTierBrowse): boolean {
    if (tier.recommended_tier) return false;
    const option = tier.browse?.options.find((o) => o.path === tier.recommended_path);
    return option?.fit.verdict === "wont_fit";
  }

  function currentLoadedModelMatches(modelPath: string): boolean {
    if (!llmStatus?.ready || !llmStatus.model_path) return false;
    const loaded = llmStatus.model_path.replace(/\\/g, "/");
    const requested = modelPath.replace(/\\/g, "/");
    return loaded.endsWith(`/${requested}`) || loaded === requested;
  }

  function modelDisplayName(modelPath: string): string {
    return modelPath.split(/[\\/]/).pop() ?? modelPath;
  }

  function formatBytes(bytes: number): string {
    if (!bytes) return '--';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
  }

  /** Slots the selected story's engine launch needs (3 + its cast, capped).
   *  Launching with this count is what lets the engine start once: the
   *  player's ensureDialogueSlots then finds the pool already the right size. */
  function selectedStoryEngineSlots(): number {
    return storyEngineSlots(storySlots.length, settings?.llm.max_character_slots ?? 4);
  }

  /**
   * Start one engine launch and track it. Resolves true when the engine is
   * ready. Never rejects.
   */
  function startEngineLoad(
    modelPath: string,
    nParallel: number,
    presentation: "dialog" | "quiet" | "background"
  ): EngineLoad {
    const modelName = modelDisplayName(modelPath);
    const blocking = presentation === "dialog";
    const load: EngineLoad = {
      modelPath,
      nParallel,
      promise: Promise.resolve(false),
      settled: false,
      attended: presentation !== "background",
    };

    if (blocking) {
      loadingModel = true;
      modelLoadMessage = `Loading ${modelName}...`;
      backgroundLoadName = null;
    } else {
      backgroundLoadName = modelName;
    }
    if (load.attended) modelError = null;

    load.promise = (async () => {
      try {
        // The story the player just left may still be writing its END
        // summary on the engine this launch is about to stop. Let it land
        // first (30 s cap); stopping the engine would cut it off.
        await awaitMemoryFinalize();

        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'llm',
          severity: 'safe',
          source: 'model_swap',
          message:
            presentation === "background"
              ? `Loading model ahead of Play: ${modelName}`
              : `Loading model: ${modelName}`,
          details: {
            requested_model: modelPath,
            previous_model: llmStatus?.model_path ?? null,
            n_parallel: nParallel,
            presentation,
          },
        });

        // The launch stops whatever engine is running. The launcher keeps
        // working while a quiet or background launch runs, so its picture of
        // "what is loaded" has to go stale-proof now: otherwise a Play press
        // for the model that WAS loaded would find it "already loaded" and
        // start the story on whichever model this launch brings up.
        if (llmStatus) llmStatus = { ...llmStatus, running: false, ready: false };

        const result = await loadModel({
          model_path: modelPath,
          n_parallel: nParallel,
          presentation,
        });
        if (!result.success) {
          const failure = result.error || "Failed to load model";
          llmStatus = await getLlmStatus().catch(() => llmStatus);
          if (load.attended) modelError = failure;
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'llm',
            severity: 'safe',
            source: 'model_swap',
            message: `Model load failed: ${modelName}`,
            details: {
              requested_model: modelPath,
              error: failure,
            },
          });
          return false;
        }
        llmStatus = await getLlmStatus();
        settings = await getSettings();
        vlmPort = null;
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'llm',
          severity: 'safe',
          source: 'model_swap',
          message: `Model ready: ${modelName}`,
          details: {
            requested_model: modelPath,
            port: llmStatus?.port ?? result.port ?? null,
          },
        });
        return true;
      } catch (e) {
        if (isModelLoadCancelled(e)) {
          // Only the launch someone is waiting on closes its dialogs and
          // disarms its Play. A background launch is cancelled BY a player's
          // load, and must not disturb the launch that replaced it.
          if (load.attended) {
            closeModelSelector();
            cancelDefaultModelDialog();
          }
          llmStatus = await getLlmStatus().catch(() => llmStatus);
          return false;
        }
        const failure = String(e);
        llmStatus = await getLlmStatus().catch(() => llmStatus);
        if (load.attended) modelError = failure;
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'llm',
          severity: load.attended ? 'warning' : 'safe',
          source: 'model_swap',
          message: `Model load failed: ${modelName}`,
          details: {
            requested_model: modelPath,
            error: failure,
            presentation,
          },
        });
        return false;
      } finally {
        load.settled = true;
        if (blocking) {
          loadingModel = false;
          modelLoadMessage = null;
        }
        if (engineLoad === load) backgroundLoadName = null;
      }
    })();

    engineLoad = load;
    return load;
  }

  /**
   * Make `modelPath` the loaded model for the selected story.
   *
   * `defer: true` (a story launch that needed no question) starts the launch
   * and returns true at once: the player mounts and works while it runs,
   * waiting on `engineReadyForPlay`. Without it the call waits for the
   * result, as an explicit pick does.
   */
  async function loadStoryModelPath(
    modelPath: string,
    options: { defer?: boolean } = {}
  ): Promise<boolean> {
    engineReadyForPlay = undefined;
    const needed = selectedStoryEngineSlots();

    // A launch of this model is already running (started when the story was
    // opened, or by an earlier Play press): wait on it, don't start another.
    const running = engineLoad;
    if (
      running &&
      !running.settled &&
      running.modelPath === modelPath &&
      running.nParallel >= needed
    ) {
      running.attended = true;
      modelError = null;
      if (options.defer) {
        engineReadyForPlay = running.promise;
        return true;
      }
      return await running.promise;
    }

    if (currentLoadedModelMatches(modelPath)) return true;

    // Image analysis has its vision model loaded: that hand-over
    // (swapToTextLlm in proceedToPlay) runs in order, never alongside.
    const defer = options.defer === true && vlmPort === null;
    const load = startEngineLoad(modelPath, needed, defer ? "quiet" : "dialog");
    if (defer) {
      engineReadyForPlay = load.promise;
      return true;
    }
    return await load.promise;
  }

  /**
   * The player opened a story: start loading its model now, before Play,
   * when that is a load Play would make without asking and one that has
   * already worked on this machine (`storyEnginePreloadTarget` decides).
   * Otherwise nothing happens and the load waits for the click.
   */
  async function maybePreloadEngine(storyId: string): Promise<void> {
    const idle = () =>
      !isPlaying &&
      !loadingModel &&
      !analysisRunning &&
      vlmPort === null &&
      !queueIsBusy() &&
      !(engineLoad && !engineLoad.settled) &&
      detailStoryId === storyId &&
      selectedStory === storyId;
    if (!idle()) return;
    let target: EnginePreloadTarget | null;
    try {
      target = await storyEnginePreloadTarget(storyId, storySlots.length);
    } catch (e) {
      console.warn("[Launcher] preload target lookup failed:", e);
      return;
    }
    // The player may have pressed Play or moved on while that was answered.
    if (!target || !idle()) return;
    startEngineLoad(target.model_path, target.n_parallel, "background");
  }

  /**
   * Start loading the image-search model (about 1 GB, CPU) when the library
   * has pictures and the model is installed, so the story load finds it
   * ready. One shared load: the player joins it instead of starting its own.
   */
  async function prewarmImageSearch(storyId: string): Promise<void> {
    const storyEntry = stories.find((story) => story.id === storyId);
    const libraryHasMedia =
      (storyEntry?.media_count ?? 0) > 0 ||
      characters.some((character) => character.image_count > 0);
    if (!libraryHasMedia) return;
    try {
      const statuses = await listModelStatus();
      const clip = statuses.find((status) => status.role === "clip");
      if (!clip?.installed) return;
      await ensureClipModelLoaded();
    } catch (e) {
      console.warn("[Launcher] image search prewarm failed:", e);
    }
  }

  /**
   * Open the one model screen (ModelSelectorDialog).
   *
   * 'resolver' mode is the preflight asking a question it could not answer
   * silently — a missing model, a family mismatch, an unsafe URL, a differing
   * file. 'override' mode is the player forcing the screen (right-click,
   * alt/shift+Play); it never persists a favorite without the checkbox.
   */
  function openModelSelector(
    preflight: StoryModelPreflight,
    mode: 'resolver' | 'override'
  ): void {
    // A failure from the previous attempt is not this story's news. Left
    // standing it reads as a fresh verdict on whatever model is being offered
    // now — and it is the same shared string the launcher renders, so it also
    // sits behind the dialog on the menu.
    modelError = null;
    selectorMode = mode;
    selectorPreflight = preflight;
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: preflight.status === "unsafe" || preflight.status === "sha_mismatch" ? 'warning' : 'safe',
      source: 'story_model_preflight',
      message:
        mode === 'override'
          ? 'Model selector opened by the player'
          : `Story model requires user action: ${preflight.status}`,
      details: {
        story_id: preflight.story_id,
        mode,
        status: preflight.status,
        requested_url: preflight.requested_url,
        requested_family: preflight.requested_family,
        family_key: preflight.family_key,
        local_model_count: preflight.local_models.length,
        unsafe_reason: preflight.unsafe_reason,
        message: preflight.message,
      },
    });
  }

  function closeModelSelector(): void {
    selectorPreflight = null;
    // Cancelling the model question cancels the launch it was gating.
    pendingResumeSlot = null;
    pendingFreshStart = false;
  }

  async function selectorPlay(): Promise<void> {
    selectorPreflight = null;
    launchStartedAt = performance.now();
    settings = await getSettings();
    await proceedToPlay();
  }

  function openStoryContextMenu(event: MouseEvent, storyId: string): void {
    event.preventDefault();
    storyContextMenu = { storyId, x: event.clientX, y: event.clientY };
    // The menu needs the story's requested family and any favorite — cheap
    // metadata parse, fetched async so the menu opens instantly.
    storyContextMenuInfo = null;
    storyModelRequest(storyId)
      .then((info) => {
        if (storyContextMenu?.storyId === storyId) storyContextMenuInfo = info;
      })
      .catch(() => {});
  }

  function closeStoryContextMenu(): void {
    storyContextMenu = null;
    storyContextMenuInfo = null;
  }

  /** Forget this story's remembered model choice so its election comes back. */
  async function resetStoryModelChoice(storyId: string) {
    closeStoryContextMenu();
    try {
      await clearStoryModelPref(storyId);
      settings = await getSettings();
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'info',
        source: 'story_model_pref',
        message: `Reset saved model choice for ${storyId}`,
        details: { story_id: storyId },
      });
    } catch (e) {
      modelError = String(e);
    }
  }

  function openDefaultModelDialog(): void {
    selectedDefaultModel =
      selectedModel ??
      settings?.llm.model_path ??
      models[0]?.name ??
      "";
    if (selectedDefaultModel && !models.some((model) => model.name === selectedDefaultModel)) {
      selectedDefaultModel = models[0]?.name ?? "";
    }
    showDefaultModelDialog = true;
  }

  async function ensureStoryModelReady(): Promise<boolean> {
    if (!selectedStory) return false;

    const storyEntry = stories.find((story) => story.id === selectedStory);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: 'info',
      source: 'story_model_preflight',
      message: `Checking story model: ${storyEntry?.title || selectedStory}`,
      details: {
        story_id: selectedStory,
        story_title: storyEntry?.title ?? null,
      },
    });

    console.info("[story-model-preflight] frontend start", {
      story_id: selectedStory,
      story_title: storyEntry?.title ?? null,
    });

    let preflight: StoryModelPreflight;
    try {
      preflight = await preflightStoryModel(selectedStory);
      console.info("[story-model-preflight] frontend result", preflight);
    } catch (e) {
      modelError = String(e);
      console.error("[story-model-preflight] frontend failed", {
        story_id: selectedStory,
        error: modelError,
      });
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'story_model_preflight',
        message: `Story model preflight command failed: ${modelError}`,
        details: {
          story_id: selectedStory,
          error: modelError,
        },
      });
      return false;
    }
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: preflight.status === "unsafe" || preflight.status === "sha_mismatch" ? 'warning' : 'safe',
      source: 'story_model_preflight',
      message: `Story model preflight result: ${preflight.status}`,
      details: {
        story_id: preflight.story_id,
        requested_url: preflight.requested_url,
        requested_sha256: preflight.requested_sha256,
        inferred_filename: preflight.inferred_filename,
        model_path: preflight.model_path,
        candidate_model: preflight.candidate_model?.relative_path ?? null,
        local_model_count: preflight.local_models.length,
        unsafe_reason: preflight.unsafe_reason,
        message: preflight.message,
      },
    });

    if (preflight.status === "override" || preflight.status === "ready") {
      // The story named a model family and something else is about to load
      // (an "always override" model, usually). Ask before playing on it —
      // once per requested family, unless the player has already said don't.
      if (preflight.family_mismatch && !preflight.family_warning_suppressed) {
        openModelSelector(preflight, 'resolver');
        return false;
      }
      // No question to ask: start the launch and mount the player now. It
      // reads, compiles and casts the story while the engine comes up.
      return preflight.model_path
        ? await loadStoryModelPath(preflight.model_path, { defer: true })
        : true;
    }

    if (preflight.status === "no_request") {
      const freshSettings = await getSettings();
      settings = freshSettings;
      const defaultModelPath = freshSettings.llm.model_path;
      if (defaultModelPath) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'llm',
          severity: 'info',
          source: 'story_model_preflight',
          message: `Using default model for story without _llm_url: ${modelDisplayName(defaultModelPath)}`,
          details: {
            story_id: selectedStory,
            default_model: defaultModelPath,
          },
        });
        return await loadStoryModelPath(defaultModelPath, { defer: true });
      }
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'story_model_preflight',
        message: "Story has no _llm_url and no default model is set",
        details: {
          story_id: selectedStory,
        },
      });
      openDefaultModelDialog();
      return false;
    }

    if (preflight.status === "error") {
      modelError = preflight.message || "Story model preflight failed";
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'story_model_preflight',
        message: `Story model preflight failed: ${modelError}`,
        details: {
          story_id: preflight.story_id,
          error: modelError,
        },
      });
      return false;
    }

    openModelSelector(preflight, 'resolver');
    return false;
  }

  /**
   * Force the model screen for one launch — right-click "Play with a
   * different model…" or alt/shift+Play. Runs the normal preflight for its
   * rows and family fields, then opens the selector whatever the status.
   */
  async function playWithDifferentModel(storyId: string): Promise<void> {
    closeStoryContextMenu();
    if (selectedStory !== storyId) await selectStory(storyId);
    try {
      const preflight = await preflightStoryModel(storyId);
      if (preflight.status === "error") {
        modelError = preflight.message || "Story model preflight failed";
        return;
      }
      openModelSelector(preflight, 'override');
    } catch (e) {
      modelError = String(e);
    }
  }

  async function startPlay(event?: MouseEvent) {
    if (!selectedStory) return;
    if (!canStartStorySchema(selectedStoryEntry)) return;

    // Alt/shift+Play = choose the model for this launch, whatever the
    // resolver would have picked.
    if (event && (event.altKey || event.shiftKey)) {
      await playWithDifferentModel(selectedStory);
      return;
    }

    // A model this story is waiting on is still arriving. Say so plainly
    // rather than launching into a fallback model the player did not choose.
    if (queueIsBusy()) {
      showDownloadingDialog = true;
      return;
    }

    const needed = await modelsNeededForPlay();
    if (needed.length > 0) {
      neededForPlay = needed;
      return;
    }

    // If analysis is running and auto_analyze is not set, show dialog
    if (analysisRunning && !settings?.media_analysis?.auto_analyze) {
      showAnalysisDialog = true;
      return;
    }

    // If analysis running + auto_analyze: cancel silently and proceed
    if (analysisRunning) {
      cancelAnalysis().catch(() => {});
      analysisRunning = false;
    }

    launchStartedAt = performance.now();
    engineReadyForPlay = undefined;
    // Image search needs nothing from the engine: load it alongside.
    void prewarmImageSearch(selectedStory);

    if (!(await ensureStoryModelReady())) {
      return;
    }

    proceedToPlay();
  }


  /**
   * Which of memory search and image search this Play would run without.
   * Local read only. Empty once the player has said "Play anyway" in this
   * session, so the question is asked once and never blocks Play.
   */
  async function modelsNeededForPlay(): Promise<NeededRole[]> {
    if (!selectedStory || get(neededModelsDismissed)) return [];

    // Image search is used by story media and character portraits: ask for
    // it only when the library has images it could pick from.
    const storyEntry = stories.find((story) => story.id === selectedStory);
    const libraryHasMedia =
      (storyEntry?.media_count ?? 0) > 0 ||
      characters.some((character) => character.image_count > 0);

    try {
      const statuses = await listModelStatus();
      return neededRoles(statuses, libraryHasMedia ? SETUP_ROLES : ["text_embedding"]);
    } catch (e) {
      console.warn("[needed_models]", e);
      return [];
    }
  }

  /** Download: onto the one queue, then wait for it with the story armed. */
  function handleDownloadNeeded() {
    const needed = neededForPlay ?? [];
    neededForPlay = null;
    queueRoles(needed);
    launchWhenFinished = true;
    showDownloadingDialog = true;
  }

  async function handlePlayWithoutNeeded() {
    neededModelsDismissed.set(true);
    neededForPlay = null;
    await startPlay();
  }

  function cancelNeededModels() {
    neededForPlay = null;
    pendingResumeSlot = null;
    pendingFreshStart = false;
  }

  /** Is the memory model missing? Drives the launcher's "off" line. */
  async function refreshMemoryOff() {
    try {
      memoryOff = neededRoles(await listModelStatus(), ["text_embedding"])[0] ?? null;
    } catch (e) {
      console.warn("[memory_model]", e);
    }
  }

  function downloadMemoryModel() {
    if (memoryOff) queueRoles([memoryOff]);
  }

  function imageAnalysisModelLabel(filename: string): string {
    if (filename.toLowerCase().startsWith("mmproj-")) {
      return "Image reader add-on";
    }
    return "Image analysis model";
  }

  // Shown beside the button: the launcher's own error banner is far above it.
  let guideError = $state<string | null>(null);

  async function handleOpenAuthoringGuide() {
    guideError = null;
    try {
      await openAuthoringGuide();
    } catch (e) {
      guideError = String(e);
    }
  }

  async function handleOpenStoriesFolder() {
    try {
      await openStoriesFolder();
    } catch (e) {
      error = String(e);
    }
  }

  function handleDownloadVlmModel() {
    showVlmPreflightDialog = false;
    openOverlay("model-manager");
    // A chosen tier downloads and adopts that size; without a listing
    // (offline) the default pair is fetched as before.
    modelManagerDownloadRequest.set(vlmTierChoice ? { role: "vlm", tier: vlmTierChoice } : "vlm");
  }

  function handleOpenModelManagerForVlm() {
    showVlmPreflightDialog = false;
    openOverlay("model-manager");
  }

  function cancelVlmPreflight() {
    showVlmPreflightDialog = false;
  }

  function cancelDefaultModelDialog() {
    showDefaultModelDialog = false;
    modelError = null;
    pendingResumeSlot = null;
    pendingFreshStart = false;
  }

  async function useSelectedDefaultModel() {
    if (!selectedDefaultModel) return;
    if (!settings) settings = await getSettings();
    if (settings) {
      settings.llm.model_path = selectedDefaultModel;
      await saveSettings(settings);
    }
    launchStartedAt = performance.now();
    const loaded = await loadStoryModelPath(selectedDefaultModel);
    if (!loaded) return;
    cancelDefaultModelDialog();
    selectedModel = selectedDefaultModel;
    await proceedToPlay();
  }

  function downloadDefaultChatModel() {
    cancelDefaultModelDialog();
    openOverlay('model-manager');
    modelManagerDownloadRequest.set('chat_llm');
  }

  /** Actually start playing — swap to text LLM if needed, then go. */
  async function proceedToPlay() {
    if (vlmPort !== null) {
      try {
        const result = await swapToTextLlm();
        llmStatus = await getLlmStatus();
        settings = await getSettings();
        vlmPort = null;

        if (!result.success) {
          modelError = result.error || "Failed to load text model after analysis";
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'media',
            severity: 'warning',
            source: 'swap_to_text_llm',
            message: `Text LLM restore failed: ${modelError}`,
          });
          return;
        }
      } catch (e) {
        console.error("[swap_to_text_llm]", e);
        llmStatus = await getLlmStatus().catch(() => llmStatus);
        vlmPort = null;
        if (isModelLoadCancelled(e)) {
          pendingResumeSlot = null;
          pendingFreshStart = false;
          return;
        }
        modelError = String(e);
        return;
      }
    }

    // A Continue-card launch already knows its slot — resume it directly,
    // no Continue dialog. Single consumption: armed by continueFromCard,
    // cleared here or on any cancel.
    if (pendingResumeSlot) {
      const slot = pendingResumeSlot;
      pendingResumeSlot = null;
      pendingFreshStart = false;
      resumeSlotForPlay = slot;
      isPlaying = true;
      return;
    }

    // The detail screen's Play / New Game: start fresh, never ask about
    // saves — its Continue button owns that question.
    if (pendingFreshStart) {
      pendingFreshStart = false;
      resumeSlotForPlay = null;
      isPlaying = true;
      return;
    }

    // Continue or New Game? — the
    // STORY's saves, each row labeled with the cast that run was played with
    // (a save belongs to the story, not to a character). A non-empty listing
    // IS the gate: the autosave only exists while a run is resumable (a
    // finished story deletes it), and manual saves / `# checkpoint:` slots
    // (chapter select) are resumable by definition.
    // Failure to list (first run, no saves dir) silently proceeds fresh.
    try {
      const saves = await listSaves(selectedStory!);
      if (saves.length > 0) {
        pendingContinueSaves = saves;
        showContinueDialog = true;
        return;
      }
    } catch (e) {
      console.warn("[saves] list failed:", e);
    }
    resumeSlotForPlay = null;
    isPlaying = true;
  }

  // --- Save/resume plumbing ---
  /** Slot the next StoryPlayer mount restores from (null = fresh start). */
  let resumeSlotForPlay = $state<string | null>(null);
  /** Bumped to force a StoryPlayer remount for in-story Load. */
  let playSessionNonce = $state(0);
  let showContinueDialog = $state(false);
  let pendingContinueSaves = $state<SaveSlotMeta[]>([]);
  /** Resume rows (autosave + manual slots) vs. story-authored chapter
   *  checkpoints — the Continue dialog shows them as separate sections. */
  let continueResumeSaves = $derived(
    pendingContinueSaves.filter((s) => !isCheckpointSlot(s.slot))
  );
  let continueCheckpointSaves = $derived(
    pendingContinueSaves.filter((s) => isCheckpointSlot(s.slot))
  );

  /** "…with X and Y" label: the cast recorded in the save, resolved against
   *  the character index. Saves belong to the story; this is what tells one
   *  run from another. */
  function saveCharacterLabel(meta: SaveSlotMeta): string {
    // Resolves against the library AND the selected story's own cast, so a
    // run played with story-owned characters is labeled by name too.
    return resolveCastNames(meta.character_ids) || "(no character)";
  }

  function handleContinueSave(meta: SaveSlotMeta) {
    showContinueDialog = false;
    resumeSlotForPlay = meta.slot;
    // The launcher selection follows the save's cast (the player resumes as
    // whoever that run was played with; the snapshot re-binds the slots).
    if (!multiSlotStory && meta.character_ids.length > 0) {
      selectedCharacter = meta.character_ids[0];
    }
    // The engine has been launching since Play; the load is timed from the
    // choice the player just made.
    launchStartedAt = performance.now();
    isPlaying = true;
  }

  function handleNewGame() {
    showContinueDialog = false;
    resumeSlotForPlay = null;
    launchStartedAt = performance.now();
    isPlaying = true;
  }

  function handleRequestResume(slot: string | null) {
    // In-story Load / engine recovery: remount the player restoring from
    // the chosen slot (null = fresh start — e.g. recovery before the first
    // autosave existed). The cast rides in the snapshot, so nothing else
    // needs pinning here.
    resumeSlotForPlay = slot;
    // A remount is its own load: the engine is already up, and the timing
    // starts now, not at the Play press that began the session.
    engineReadyForPlay = undefined;
    launchStartedAt = performance.now();
    playSessionNonce++;
  }

  async function handlePlayAnyway() {
    showAnalysisDialog = false;
    await cancelAnalysis().catch(() => {});
    analysisRunning = false;
    // This path hands the engine over in proceedToPlay (swapToTextLlm) and
    // starts no launch of its own, so nothing from an earlier attempt may
    // be waited on.
    engineReadyForPlay = undefined;
    launchStartedAt = performance.now();
    await proceedToPlay();
  }

  function handleWaitForAnalysis() {
    waitingForAnalysis = true;
    // Dialog stays open — will auto-close when analysis_progress says is_running=false
  }

  async function selectStoryFilter(filter: StoryFilter) {
    storyFilter = filter;
    if (!settings) return;
    settings.ui.launcher_filter = filter;
    try {
      await saveSettings(settings);
    } catch (e) {
      console.error("[save_settings]", e);
    }
  }

  async function handleAutoAnalyzeChange(value: boolean) {
    if (settings) {
      settings.media_analysis.auto_analyze = value;
      try {
        await saveSettings(settings);
      } catch (e) {
        console.error("[save_settings]", e);
      }
    }
  }

  // Exit confirmation
  let showExitConfirm = $state(false);

  function exitPlay() {
    showExitConfirm = true;
  }

  function confirmExit() {
    showExitConfirm = false;
    isPlaying = false;
    // Badges/Continue card reflect the session that just ended.
    void refreshProgress();
  }

  function exitCancelledModelLoad() {
    pendingResumeSlot = null;
    pendingFreshStart = false;
    confirmExit();
    void getLlmStatus().then((status) => { llmStatus = status; });
  }

  function cancelExit() {
    showExitConfirm = false;
  }

  // Story model preflight may load or download the model on click.
  let selectedStoryEntry = $derived(
    stories.find((story) => story.id === selectedStory) ?? null
  );
  let selectedStorySchemaHint = $derived(storySchemaPlayHint(selectedStoryEntry));
  let canPlay = $derived(
    selectedStory !== null &&
      !selectedStoryEntry?.error &&
      canStartStorySchema(selectedStoryEntry)
  );

  // --- Story detail screen wiring (phase 4) ---
  const detailStoryEntry = $derived(
    detailStoryId ? (stories.find((s) => s.id === detailStoryId) ?? null) : null
  );
  const detailProgress = $derived(
    detailStoryId ? (progressById.get(detailStoryId) ?? null) : null
  );
  const detailHints = $derived(
    [
      analysisRunning && analysisProgressLocal
        ? `Describing images: ${analysisProgressLocal.current}/${analysisProgressLocal.total}`
        : null,
      loadingModel && modelLoadMessage ? modelLoadMessage : null,
      !loadingModel && backgroundLoadName ? `Loading ${backgroundLoadName}...` : null,
      launcherModelError,
      selectedStorySchemaHint,
    ].filter((h): h is string => !!h)
  );

  /** Detail screen's Continue: the button that checks saves and ASKS —
   *  runs the normal launch path, whose save listing opens the
   *  resume/chapters dialog. (The screen-1 hero card stays one-click.) */
  async function detailContinue() {
    pendingResumeSlot = null;
    pendingFreshStart = false;
    await startPlay();
  }

  /** Detail screen's Play / New Game: always a fresh start, no save check. */
  async function detailPlay(event?: MouseEvent) {
    pendingFreshStart = true;
    await startPlay(event);
  }

  // --- Controller navigation (D-pad/stick moves a highlight, A clicks,
  // B goes back): the launcher registers its <main> with the app's one
  // navigator while it's on screen; during play the story player registers
  // its own root. The Settings/Model Manager overlay panels are
  // aria-modal dialogs, so the navigator traps to them like any popup.
  let launcherMain = $state<HTMLElement | null>(null);
  $effect(() => {
    if (isPlaying) return;
    return registerPadRoot({ el: () => launcherMain });
  });

  /** Escape (keyboard, or the controller's B inside a menu) closes an open
   *  context menu. Dialogs handle their own Escape. */
  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key !== "Escape" || isPlaying) return;
    if (characterContextMenu) {
      event.preventDefault();
      closeCharacterContextMenu();
    } else if (storyContextMenu) {
      event.preventDefault();
      closeStoryContextMenu();
    }
  }

  function handleSlotPick(slotName: string, id: string | null) {
    slotSelections[slotName] = id ?? "";
  }

  function handleSinglePick(id: string | null) {
    selectedCharacter = id;
  }

  // --- Character lifecycle: promote / reset / delete (phase 5) ---
  let characterContextMenu = $state<{ row: PickerRow; x: number; y: number } | null>(null);
  let resetDialogRow = $state<PickerRow | null>(null);
  /** Promotion hit an existing library id — offer a rename, or a replace
   *  behind a typed confirmation (the old folder is moved aside, never
   *  deleted). */
  let promoteConflict = $state<{ characterId: string; newId: string; replaceText: string } | null>(null);
  const replaceArmed = $derived(promoteConflict?.replaceText.trim().toLowerCase() === "replace");
  /** After a promotion: says plainly that the player now owns this
   *  character, and that every story casting the id uses their copy. */
  let promoteNotice = $state<string | null>(null);

  function handleRowContext(event: MouseEvent, row: PickerRow) {
    if (row.id === null) return; // the default row has no lifecycle
    characterContextMenu = { row, x: event.clientX, y: event.clientY };
  }

  function closeCharacterContextMenu() {
    characterContextMenu = null;
  }

  async function refreshRosters() {
    try {
      characters = await getCharacters();
      storyCastCharacters = detailStoryId ? await getStoryCharacters(detailStoryId) : [];
    } catch (e) {
      console.warn("[Launcher] roster refresh failed:", e);
    }
  }

  /** The first `<id>_2`, `<id>_3`, … not already in the library — the
   *  rename suggested when "Add to My Characters" hits an existing id. */
  function freeCharacterId(id: string): string {
    const base = id.replace(/_\d+$/, "");
    const taken = new Set(characters.map((c) => c.id));
    for (let n = 2; ; n++) {
      if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
    }
  }

  /** "Add to My Characters" — promote a story-owned character. */
  async function promoteCharacter(characterId: string, newId?: string, replace = false) {
    if (!detailStoryId) return;
    closeCharacterContextMenu();
    try {
      const result = await promoteStoryCharacter(detailStoryId, characterId, newId, replace);
      if (result.status === "conflict") {
        promoteConflict = { characterId, newId: freeCharacterId(newId ?? characterId), replaceText: "" };
        return;
      }
      promoteConflict = null;
      await refreshRosters();
      const name = characters.find((c) => c.id === result.promoted_id)?.name ?? result.promoted_id;
      promoteNotice =
        `${name} is now in My Characters. Every story that casts "${result.promoted_id}" uses your copy from now on` +
        (result.replaced_backup
          ? `. Your previous "${result.promoted_id}" was moved to ${result.replaced_backup} (not deleted).`
          : ".");
    } catch (e) {
      modelError = String(e);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'system',
        severity: 'warning',
        source: 'character_library',
        message: `Promotion failed: ${e}`,
        details: { character_id: characterId },
      });
    }
  }

  function openResetDialog(row: PickerRow) {
    closeCharacterContextMenu();
    resetDialogRow = row;
  }

  async function performReset(resetMemories: boolean, resetStats: boolean) {
    const row = resetDialogRow;
    resetDialogRow = null;
    if (!row?.id) return;
    try {
      await resetCharacterData(row.id, {
        storyId: row.kind === "story" ? (detailStoryId ?? undefined) : undefined,
        resetMemories,
        resetStats,
      });
    } catch (e) {
      modelError = String(e);
    }
  }

  async function performDelete() {
    const row = resetDialogRow;
    resetDialogRow = null;
    if (!row?.id || row.kind !== "library") return;
    try {
      await deleteLibraryCharacter(row.id);
      // A deleted character must not linger in slot picks.
      for (const [slot, id] of Object.entries(slotSelections)) {
        if (id === row.id) slotSelections[slot] = "";
      }
      if (selectedCharacter === row.id) selectedCharacter = null;
      await refreshRosters();
    } catch (e) {
      modelError = String(e);
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if isPlaying && selectedStory}
  {#key playSessionNonce}
    <StoryPlayer
      storyId={selectedStory}
      characterId={multiSlotStory ? undefined : (selectedCharacter ?? undefined)}
      characterIds={multiSlotStory
        ? storySlots.map((slot) => slotSelections[slot.name] ?? "")
        : undefined}
      resumeSlot={resumeSlotForPlay ?? undefined}
      onRequestResume={handleRequestResume}
      onExit={exitPlay}
      onEndExit={confirmExit}
      onLoadCancelled={exitCancelledModelLoad}
      engineReady={engineReadyForPlay}
      {launchStartedAt}
    />
  {/key}

  {#if showExitConfirm}
    <LeaveStoryDialog
      message="Are you sure you want to exit? Any unsaved progress may be lost."
      onStay={cancelExit}
      onLeave={confirmExit}
    />
  {/if}
{:else}
  <main class="container" bind:this={launcherMain}>
    {#if !detailStoryId}
      <header>
        <h1>Agentic Story</h1>
        <p class="subtitle">Interactive stories with AI characters, on your own computer</p>
      </header>
    {/if}

    {#if loading}
      <div class="loading-card">
        <div class="spinner"></div>
        <p>Loading...</p>
      </div>
    {:else if error}
      <div class="error-card">
        <h3>Error</h3>
        <p>{error}</p>
        <button class="btn btn-primary" onclick={refreshAll}>Retry</button>
      </div>
    {:else}
      {#if settingsLoadWarning}
        <div class="settings-warning-banner" role="alert">
          <span>⚠ {settingsLoadWarning}</span>
          <button class="btn btn-secondary btn-small" onclick={() => (settingsLoadWarning = null)}>Dismiss</button>
        </div>
      {/if}
      {#if memoryOff && models.length > 0 && !memoryDownloadQueued}
        <div class="settings-warning-banner" role="status">
          <span>
            Memory search is off because its model isn't downloaded. Characters will only
            remember the last few lines.
          </span>
          <button class="btn btn-go btn-small" onclick={downloadMemoryModel}>
            Download ({formatModelSize(memoryOff.bytes)})
          </button>
        </div>
      {/if}
      {#if detailStoryId && detailStoryEntry}
        <!-- Screen 2: full-screen story detail -->
        <StoryDetail
          story={detailStoryEntry}
          thumbnailUrl={detailStoryEntry.thumbnail ? convertFileSrc(detailStoryEntry.thumbnail) : null}
          progress={detailProgress}
          slots={storySlots}
          storyCast={storyCastCharacters}
          library={characters}
          {slotSelections}
          {selectedCharacter}
          {canPlay}
          playBusy={loadingModel}
          playLabel={analysisRunning ? "Play Story (still describing images)" : "Play Story"}
          hints={detailHints}
          onPlay={(e) => detailPlay(e)}
          onContinue={detailContinue}
          onBack={closeStoryDetail}
          onSlotPick={handleSlotPick}
          onSinglePick={handleSinglePick}
          toDisplayUrl={convertFileSrc}
          onRowContext={handleRowContext}
        />
      {:else}
        <!-- Screen 1: Continue card + story list -->
        {#if heroProgress && heroStory}
          <ContinueCard
            title={heroStory.title || heroStory.id}
            castLabel={resolveCastNames(heroProgress.autosave?.character_ids ?? [])}
            timeLabel={heroProgress.autosave ? relativeTimeLabel(heroProgress.autosave.created_at) : ""}
            checkpointLabel={heroProgress.autosave?.checkpoint_label ?? null}
            onContinue={continueFromCard}
          />
        {/if}

        <!-- Story list -->
        <section class="card">
          <div class="stories-header">
            <h2>Stories</h2>
            <div class="story-filter" role="group" aria-label="Show stories">
              {#each STORY_FILTERS as f (f.id)}
                <button
                  class="story-filter-tab"
                  class:active={storyFilter === f.id}
                  aria-pressed={storyFilter === f.id}
                  onclick={() => selectStoryFilter(f.id)}
                >{f.label} <span class="story-filter-count">{storyFilterCount[f.id]}</span></button>
              {/each}
            </div>
          </div>
          {#if stories.length === 0}
            <p class="hint">
              No stories found.
              <button class="btn-link" onclick={handleOpenStoriesFolder}>Open the stories folder</button>
              to add some, then restart the app.
            </p>
          {:else if visibleStories.length === 0}
            <div class="story-filter-empty">
              <p class="hint">
                {storyFilter === "played"
                  ? "You haven't played any of your own stories yet."
                  : "No unplayed stories of your own."}
                The samples that come with the app are under All.
              </p>
              <button class="btn btn-secondary" onclick={() => selectStoryFilter("all")}>Show all stories, including samples</button>
            </div>
          {:else}
            <div class="story-list">
              {#each visibleStories as story (story.id)}
                {@const badge = story.error ? null : storyBadge(progressById.get(story.id))}
                <button
                  class="story-row"
                  class:broken={!!story.error}
                  disabled={!!story.error}
                  title={story.error ?? undefined}
                  onclick={() => openStoryDetail(story.id)}
                  oncontextmenu={(e) => openStoryContextMenu(e, story.id)}
                >
                  {#if story.thumbnail}
                    <img class="story-thumb" src={convertFileSrc(story.thumbnail)} alt="" />
                  {:else}
                    <span class="story-thumb story-thumb-placeholder" aria-hidden="true">📖</span>
                  {/if}
                  <span class="story-row-body">
                    <span class="story-row-title">
                      {story.title || story.id}
                      {#if story.error}
                        <span class="schema-blocked">Broken</span>
                      {:else}
                        {#if isSampleStory(story.id)}
                          <span class="story-badge badge-sample">Sample</span>
                        {/if}
                        {#if badge}
                          <span
                            class="story-badge"
                            class:badge-completed={badge.kind === "completed"}
                            class:badge-in-progress={badge.kind === "in_progress"}
                            class:badge-new={badge.kind === "new"}
                          >{badge.label}</span>
                        {/if}
                        {@const schemaBadge = storySchemaBadgeText(story.schema_compatibility, paths?.is_dev ?? false)}
                        {#if schemaBadge}
                          <span class:schema-ok={storySchemaBadgeKind(story.schema_compatibility) === "ok"} class:schema-warning={storySchemaBadgeKind(story.schema_compatibility) === "warning"} class:schema-blocked={storySchemaBadgeKind(story.schema_compatibility) === "blocked"}>
                            {schemaBadge}
                          </span>
                        {/if}
                      {/if}
                    </span>
                    {#if story.error}
                      <span class="broken-error">{story.error}</span>
                    {:else if story.description}
                      <span class="story-row-desc">{story.description}</span>
                    {/if}
                  </span>
                </button>
              {/each}
            </div>
          {/if}
        </section>
      {/if}

      {#if storyContextMenu}
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div class="context-menu-scrim" role="presentation" onclick={closeStoryContextMenu} oncontextmenu={(e) => { e.preventDefault(); closeStoryContextMenu(); }}></div>
        <div
          class="story-context-menu"
          role="menu"
          tabindex="-1"
          style="left: {storyContextMenu.x}px; top: {storyContextMenu.y}px;"
        >
          <button
            class="context-menu-item"
            role="menuitem"
            onclick={() => playWithDifferentModel(storyContextMenu?.storyId ?? "")}
          >
            Play with a different model…
          </button>
          {#if storyContextMenuInfo?.has_favorite && storyContextMenuInfo.favorite_model_path}
            <p class="context-menu-note">
              This story plays with: {modelDisplayName(
                storyContextMenuInfo.favorite_model_path
              )}{storyContextMenuInfo.favorite_implicit ? " (remembered automatically)" : ""}
            </p>
            <button
              class="context-menu-item"
              role="menuitem"
              onclick={() => resetStoryModelChoice(storyContextMenu?.storyId ?? "")}
            >
              Reset model choice
            </button>
          {:else if storyContextMenuInfo && !storyContextMenuInfo.requested_url}
            <p class="context-menu-note">This story works with any chat model.</p>
          {:else if storyContextMenuInfo}
            <p class="context-menu-note">No saved model for this story.</p>
          {:else}
            <p class="context-menu-note">…</p>
          {/if}
        </div>
      {/if}

      {#if characterContextMenu}
        <!-- Right-click menu on a picker character row (phase 5). Same
             scrim/menu pattern as the story context menu above. -->
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div class="context-menu-scrim" role="presentation" onclick={closeCharacterContextMenu} oncontextmenu={(e) => { e.preventDefault(); closeCharacterContextMenu(); }}></div>
        <div
          class="story-context-menu"
          role="menu"
          tabindex="-1"
          style="left: {characterContextMenu.x}px; top: {characterContextMenu.y}px;"
        >
          {#if characterContextMenu.row.kind === "story"}
            <button
              class="context-menu-item"
              role="menuitem"
              onclick={() => promoteCharacter(characterContextMenu!.row.id!)}
            >
              Add to My Characters
            </button>
          {/if}
          <button
            class="context-menu-item"
            role="menuitem"
            onclick={() => openResetDialog(characterContextMenu!.row)}
          >
            Reset…
          </button>
          {#if characterContextMenu.row.kind === "story"}
            <p class="context-menu-note">Story characters can be reset, not deleted.</p>
          {/if}
        </div>
      {/if}

      {#if resetDialogRow}
        <ResetCharacterDialog
          characterName={resetDialogRow.name}
          isLibrary={resetDialogRow.kind === "library"}
          onReset={performReset}
          onDelete={performDelete}
          onCancel={() => (resetDialogRow = null)}
        />
      {/if}

      {#if promoteConflict}
        <!-- Promotion collision: the safe default is a rename. Replace is
             offered too, behind a typed word (a stray click must never cost
             a years-old character its memories); the old folder is moved
             to characters/.replaced/, never deleted. -->
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div class="confirm-overlay" role="presentation" onclick={() => (promoteConflict = null)}>
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="promote-conflict-title" tabindex="-1" onclick={(e) => e.stopPropagation()}>
            <h2 id="promote-conflict-title" class="dialog-title">You already have "{promoteConflict.characterId}"</h2>
            <p>
              You already have a character with this folder name. Add this story's
              copy under a different name:
            </p>
            <input
              class="dialog-input"
              type="text"
              aria-label="New name"
              bind:value={promoteConflict.newId}
            />
            <div class="confirm-actions">
              <button
                class="btn btn-primary"
                disabled={!promoteConflict.newId.trim()}
                onclick={() => promoteCharacter(promoteConflict!.characterId, promoteConflict!.newId.trim())}
              >
                Add as "{promoteConflict.newId.trim()}"
              </button>
              <button class="btn btn-secondary" data-pad-back onclick={() => (promoteConflict = null)}>Cancel</button>
            </div>
            <p class="replace-note">
              Or replace your "{promoteConflict.characterId}" with the story's copy.
              Your current one — memories, stats and images — is moved to
              <code>characters/.replaced/</code>, never deleted.
              Type <code>replace</code> to confirm:
            </p>
            <input
              class="dialog-input"
              type="text"
              aria-label="Type replace to confirm"
              placeholder="replace"
              bind:value={promoteConflict.replaceText}
              data-testid="replace-confirm-input"
            />
            <div class="confirm-actions">
              <button
                class="btn btn-danger"
                disabled={!replaceArmed}
                data-testid="replace-button"
                onclick={() => promoteCharacter(promoteConflict!.characterId, undefined, true)}
              >
                Replace my "{promoteConflict.characterId}"
              </button>
            </div>
          </div>
        </div>
      {/if}

      {#if promoteNotice}
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div class="confirm-overlay" role="presentation" onclick={() => (promoteNotice = null)}>
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="promote-notice-title" tabindex="-1" onclick={(e) => e.stopPropagation()}>
            <h2 id="promote-notice-title" class="dialog-title info">Added to My Characters</h2>
            <p data-testid="promote-notice">{promoteNotice}</p>
            <div class="confirm-actions">
              <button class="btn btn-primary" data-pad-back onclick={() => (promoteNotice = null)}>OK</button>
            </div>
          </div>
        </div>
      {/if}

      {#if lastStop}
        <CrashStopDialog
          stop={lastStop}
          onSkip={async (paths) => {
            await handleSkipFiles(paths);
            lastStop = null;
          }}
          onKeep={() => (lastStop = null)}
        />
      {/if}

      {#if showAnalysisDialog && analysisProgressLocal}
        <MediaAnalysisDialog
          progress={{
            running: analysisRunning,
            current: analysisProgressLocal.current,
            total: analysisProgressLocal.total,
            currentFile: analysisProgressLocal.current_file,
          }}
          onPlayAnyway={handlePlayAnyway}
          onWait={handleWaitForAnalysis}
          onAutoAnalyze={handleAutoAnalyzeChange}
        />
      {/if}

      {#if neededForPlay}
        <NeededModelsDialog
          needed={neededForPlay}
          onDownload={handleDownloadNeeded}
          onPlayAnyway={handlePlayWithoutNeeded}
          onCancel={cancelNeededModels}
        />
      {/if}

      {#if showVlmPreflightDialog && !$setupScreenOpen}
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div class="confirm-overlay" role="presentation" onclick={cancelVlmPreflight}>
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <div class="confirm-dialog dialog-wide" role="dialog" aria-modal="true" aria-labelledby="vlm-preflight-title" tabindex="-1" onclick={(e) => e.stopPropagation()}>
            <h2 id="vlm-preflight-title" class="dialog-title">Describe your images?</h2>
            <p>
              Some images have no text description. An image analysis model writes these
              descriptions to help the app pick the right picture for each scene.
            </p>
            {#if vlmMissingDescriptionSources.length > 0}
              <h3 class="vlm-missing-heading">Images need descriptions in</h3>
              <div class="vlm-missing-sources">
                {#each vlmMissingDescriptionSources as source (source)}
                  <span>{source}</span>
                {/each}
              </div>
            {/if}
            {#if vlmTiers && vlmTiers.length > 0}
              {@const recommendedTier = vlmTiers.find((t) => t.recommended_tier) ?? vlmTiers[0]}
              {#snippet tierRadio(tier: VlmTierBrowse)}
                <label class="vlm-tier" class:selected={vlmTierChoice === tier.id}>
                  <input type="radio" name="vlm-tier" value={tier.id} bind:group={vlmTierChoice} disabled={!tier.recommended_path} />
                  <span class="vlm-tier-body">
                    <strong>
                      {tier.label}
                      {#if tier.recommended_tier}<em class="quant-tag recommended">Recommended for your memory</em>{/if}
                      {#if tierTooLarge(tier)}<em class="quant-tag warn">Too large to fit</em>{/if}
                    </strong>
                    <small>{tierSizeLine(tier)}</small>
                    <small class="vlm-tier-blurb">{tier.blurb}</small>
                  </span>
                </label>
              {/snippet}
              <div class="vlm-tiers" role="radiogroup" aria-label="Image analysis model size">
                {@render tierRadio(recommendedTier)}
                {#if vlmTiers.length > 1}
                  <details class="vlm-tier-others">
                    <summary>Other sizes</summary>
                    {#each vlmTiers.filter((t) => t.id !== recommendedTier.id) as tier (tier.id)}
                      {@render tierRadio(tier)}
                    {/each}
                  </details>
                {/if}
              </div>
            {:else if vlmTiersError}
              <p class="dialog-note">Couldn't list the sizes ({vlmTiersError}); Download fetches the default model.</p>
              {#if vlmPreflightStatus}
                <div class="missing-files">
                  {#each vlmPreflightStatus.files.filter((file) => !file.exists) as file}
                    <span>
                      <strong>{imageAnalysisModelLabel(file.filename)}</strong>
                      <small>{file.filename}</small>
                    </span>
                  {/each}
                </div>
              {/if}
            {:else}
              <p class="dialog-note">Checking which sizes fit your machine…</p>
            {/if}
            <div class="confirm-actions">
              <button class="btn btn-go" onclick={handleDownloadVlmModel} disabled={!vlmTiers && !vlmTiersError}>
                {vlmTiers && vlmTierChoice && vlmTiers.find((t) => t.id === vlmTierChoice)?.installed ? "Use" : "Download"}
              </button>
              <button class="btn btn-secondary" onclick={handleOpenModelManagerForVlm}>Go to Model Manager</button>
              <button class="btn btn-stop" data-pad-back onclick={cancelVlmPreflight}>Not now</button>
            </div>
          </div>
        </div>
      {/if}

      {#if showDefaultModelDialog}
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div class="confirm-overlay" role="presentation" onclick={cancelDefaultModelDialog}>
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <div
            class="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="default-model-title"
            tabindex="-1"
            onclick={(e) => e.stopPropagation()}
          >
            <h2 id="default-model-title" class="dialog-title">Pick a chat model</h2>
            {#if models.length > 0}
              <p>
                The story has not set a default chat model. Which model would you like to use
                for stories without default chat models?
              </p>
              <div class="field story-model-select">
                <label for="default-story-model">Chat model</label>
                <select id="default-story-model" bind:value={selectedDefaultModel}>
                  {#each models as model}
                    <option value={model.name}>{model.name}</option>
                  {/each}
                </select>
              </div>
              <div class="confirm-actions">
                <button
                  class="btn btn-go"
                  disabled={!selectedDefaultModel || loadingModel}
                  onclick={useSelectedDefaultModel}
                >
                  {#if loadingModel}
                    <span class="btn-spinner" aria-hidden="true"></span>
                    Loading...
                  {:else}
                    Use Model
                  {/if}
                </button>
                <button class="btn btn-stop" data-pad-back onclick={cancelDefaultModelDialog}>Cancel</button>
              </div>
            {:else}
              <p>
                No chat models are installed yet. The Model Manager lists the sizes
                available and marks which ones this computer can run, so you can pick one
                and download it.
              </p>
              <div class="confirm-actions">
                <button
                  class="btn btn-go"
                  onclick={downloadDefaultChatModel}
                >
                  Choose a model…
                </button>
                <button class="btn btn-stop" data-pad-back onclick={cancelDefaultModelDialog}>Cancel</button>
              </div>
            {/if}
          </div>
        </div>
      {/if}

      {#if selectorPreflight}
        <ModelSelectorDialog
          preflight={selectorPreflight}
          mode={selectorMode}
          loadModel={loadStoryModelPath}
          onPlay={selectorPlay}
          onClose={closeModelSelector}
        />
      {/if}

      {#if showDownloadingDialog}
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div class="confirm-overlay" role="presentation" onclick={() => { showDownloadingDialog = false; pendingResumeSlot = null; pendingFreshStart = false; }}>
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <div
            class="confirm-dialog dialog-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="downloading-title"
            tabindex="-1"
            onclick={(e) => e.stopPropagation()}
          >
            <button
              class="dialog-close"
              data-pad-back
              title="Close"
              aria-label="Close"
              onclick={() => { showDownloadingDialog = false; pendingResumeSlot = null; pendingFreshStart = false; }}>×</button
            >
            <h2 id="downloading-title" class="dialog-title info">Model is downloading</h2>

            {#if liveProgress}
              <p class="model-lede">{liveProgress.filename}</p>
              <div class="ui-progress"><div class="ui-progress-fill" class:download-resuming={liveProgress.state === 'queued'} style="width: {liveProgress.state === 'queued' ? 25 : liveProgress.percent.toFixed(1)}%"></div></div>
              <div class="ui-progress-stats">
                <span>{formatDownloadPercent(liveProgress)}</span>
                <span title={downloadSizeTitle(liveProgress)}>{formatDownloadSize(liveProgress)}</span>
                <span>{liveProgress.state === 'downloading' && liveProgress.speed > 0 ? `${formatBytes(liveProgress.speed)}/s` : '— MB/s'}</span>
              </div>
            {:else}
              <p class="model-lede">Starting…</p>
            {/if}

            {#if queueRemaining.length > 1}
              <p class="dialog-note queue-note">
                {queueRemaining.length - 1} more waiting after this one.
              </p>
            {/if}
            {#each queueFailed as failed (failed.id)}
              <p class="dialog-error">{failed.label} failed: {failed.error}</p>
            {/each}

            <label class="dialog-check">
              <input type="checkbox" bind:checked={launchWhenFinished} />
              <span>Start the story when it finishes</span>
            </label>

            <div class="confirm-actions">
              <button
                class="btn btn-go"
                disabled={queueRemaining.length > 0}
                onclick={() => {
                  showDownloadingDialog = false;
                  void startPlay();
                }}
              >
                Launch
              </button>
            </div>
          </div>
        </div>
      {/if}


      {#if !detailStoryId}
      <LauncherTools
        isDev={paths?.is_dev ?? false}
        storyCount={stories.length}
        characterCount={characters.length}
        modelCount={models.length}
        onModelManager={() => openOverlay('model-manager')}
        onMediaTester={() => goto('/media-tester')}
        onVlmCompare={() => goto('/vlm-compare')}
        onAuthoringGuide={handleOpenAuthoringGuide}
        {guideError}
      />
      {/if}
    {/if}
  </main>
{/if}

{#if showContinueDialog}
  <!-- Continue or New Game? Top-level: it opens from
       the Play flow while the launcher is still showing. -->
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="confirm-overlay" role="presentation" onclick={() => (showContinueDialog = false)}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div
      class="confirm-dialog dialog-wide"
      role="dialog"
      aria-modal="true"
      aria-labelledby="continue-title"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
    >
      <h2 id="continue-title" class="dialog-title">Continue?</h2>
      <p>You have saved games for this story. Each save keeps the characters it was played with — pick one to continue, or start fresh with your current selection.</p>
      <div class="continue-save-list">
        {#each continueResumeSaves.slice(0, 4) as meta (meta.slot)}
          <button class="continue-save-row" onclick={() => handleContinueSave(meta)}>
            <span class="continue-save-chars">{saveCharacterLabel(meta)}</span>
            <span class="continue-save-detail">
              {meta.created_at ? new Date(meta.created_at).toLocaleString() : "recently"}
              {meta.current_knot ? ` — ${savedPlaceLabel(meta.current_knot)}` : ""}
              {meta.slot === "autosave" ? " (autosave)" : ` (${meta.slot.replace("slot_", "slot ")})`}
            </span>
          </button>
        {/each}
        {#if continueCheckpointSaves.length > 0}
          <!-- Story-authored `# checkpoint:` slots double as chapter select.
               Each holds the latest run to reach it — the row names that
               run's cast. -->
          <span class="continue-section-label">Chapters</span>
          {#each continueCheckpointSaves as meta (meta.slot)}
            <button class="continue-save-row" onclick={() => handleContinueSave(meta)}>
              <span class="continue-save-chars">📍 {meta.checkpoint_label ?? meta.slot}</span>
              <span class="continue-save-detail">
                {saveCharacterLabel(meta)}
                {meta.created_at ? ` — ${new Date(meta.created_at).toLocaleString()}` : ""}
              </span>
            </button>
          {/each}
        {/if}
      </div>
      <div class="confirm-actions">
        <button class="btn btn-secondary" onclick={handleNewGame}>New Game</button>
        <button class="btn btn-secondary" data-pad-back onclick={() => (showContinueDialog = false)}>Cancel</button>
      </div>
    </div>
  </div>
{/if}

<style>
  :root {
    font-family: Inter, Avenir, Helvetica, Arial, sans-serif;
    font-size: 16px;
    line-height: 1.5;
    font-weight: 400;
    color: #eceff4;
    background: #2e3440;
  }

  .container {
    max-width: 900px;
    margin: 0 auto;
    padding: 2rem;
    min-height: 100vh;
  }

  header {
    text-align: center;
    margin-bottom: 2rem;
  }

  h1 {
    margin-bottom: 0.25rem;
    font-size: 2rem;
  }

  .subtitle {
    color: #d8dee9;
    opacity: 0.8;
  }

  .card {
    background: #3b4252;
    border-radius: 12px;
    padding: 1.5rem;
    margin-bottom: 1.5rem;
  }

  .missing-files {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin: 1.25rem 0 1.75rem;
  }

  .vlm-tiers {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin: 0.75rem 0 1.25rem;
  }

  .vlm-tier {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    padding: 0.55rem 0.7rem;
    border: 1px solid #4c566a;
    border-radius: 6px;
    background: #2e3440;
    cursor: pointer;
    text-align: left;
  }

  .vlm-tier.selected {
    border-color: #88c0d0;
    background: #3b4252;
  }

  .vlm-tier input[type="radio"] {
    margin-top: 0.2rem;
    accent-color: #88c0d0;
  }

  .vlm-tier-body {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .vlm-tier-body strong {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .vlm-tier-body small {
    color: #d8dee9;
    font-size: 0.78rem;
  }

  .vlm-tier-blurb {
    opacity: 0.7;
  }

  .vlm-tier-others summary {
    cursor: pointer;
    color: #d8dee9;
    opacity: 0.7;
    font-size: 0.8rem;
    margin: 0.2rem 0 0.4rem;
  }

  .vlm-tier-others .vlm-tier {
    margin-bottom: 0.4rem;
  }

  .missing-files span {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    border: 1px solid #4c566a;
    border-radius: 6px;
    color: #d8dee9;
    font-size: 0.95rem;
    min-width: 220px;
    padding: 0.65rem 0.85rem;
  }

  .missing-files strong {
    color: #eceff4;
    font-size: 0.95rem;
    font-weight: 600;
  }

  .missing-files small {
    color: #d8dee9;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    font-size: 0.78rem;
    opacity: 0.75;
  }

  .story-model-select {
    margin: 1rem 0 1.25rem;
    text-align: left;
  }

  .story-model-select label {
    color: #d8dee9;
    display: block;
    font-size: 0.85rem;
    margin-bottom: 0.35rem;
  }

  .story-model-select select {
    width: 100%;
  }

  /* Right-click menu on a story card. The scrim sits under the menu and
     catches the next click (or right-click) anywhere to dismiss it. */
  /* Above the character picker (50) — the row menu opens over it — and
     below the confirm dialogs (--z-modal). */
  .context-menu-scrim {
    inset: 0;
    position: fixed;
    z-index: 60;
  }

  .story-context-menu {
    background: #2e3440;
    border: 1px solid #4c566a;
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    min-width: 220px;
    padding: 0.35rem;
    position: fixed;
    z-index: 61;
  }

  .context-menu-note {
    color: #81a1c1;
    font-size: 0.75rem;
    margin: 0;
    overflow-wrap: anywhere;
    padding: 0.4rem 0.6rem;
  }

  .context-menu-item {
    background: none;
    border: none;
    border-radius: 4px;
    color: #eceff4;
    cursor: pointer;
    display: block;
    font-size: 0.85rem;
    padding: 0.5rem 0.6rem;
    text-align: left;
    width: 100%;
  }

  .context-menu-item:hover {
    background: #3b4252;
  }

  h2 {
    margin: 0 0 1rem;
    font-size: 1.25rem;
    color: #88c0d0;
  }

  h3 {
    margin: 0 0 0.5rem;
    font-size: 1rem;
  }

  /* Loading and Error States */
  .loading-card,
  .error-card {
    text-align: center;
    padding: 3rem;
    background: #3b4252;
    border-radius: 12px;
  }

  .spinner {
    width: 40px;
    height: 40px;
    border: 3px solid #4c566a;
    border-top-color: #88c0d0;
    border-radius: 50%;
    animation: spin 1s linear infinite;
    margin: 0 auto 1rem;
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .error-card h3 {
    color: #bf616a;
  }

  .settings-warning-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.75rem 1rem;
    margin-bottom: 1rem;
    background: rgba(235, 203, 139, 0.12);
    border: 1px solid #ebcb8b;
    border-radius: 8px;
    color: #ebcb8b;
    font-size: 0.9rem;
  }

  .broken-error {
    color: #bf616a;
    font-size: 0.8rem;
    word-break: break-word;
  }

  select {
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 0.5rem 1rem;
    border-radius: 6px;
    font-size: 0.9rem;
    min-width: 200px;
  }

  select:focus {
    outline: 2px solid #88c0d0;
    outline-offset: 2px;
  }

  /* The launcher's own rows, tabs and tiles. Shared buttons (.btn) and the
     dialog × are styled in styles/dialog-system.css. `:where` keeps this
     rule weak, so the page's own class rules still win over it. */
  button:where(:not(.btn, .dialog-close)) {
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 0.5rem 1rem;
    border-radius: 6px;
    font-size: 0.9rem;
    cursor: pointer;
    transition: all 0.2s;
  }

  button:where(:not(.btn, .dialog-close)):hover:not(:disabled) {
    background: #4c566a;
  }

  button:where(:not(.btn, .dialog-close)):disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .hint {
    color: #d8dee9;
    opacity: 0.7;
    font-size: 0.9rem;
    margin: 0.5rem 0 0;
  }

  /* "Model is downloading" */
  .model-lede { margin: 0 0 0.35rem; overflow-wrap: anywhere; }
  .queue-note { margin-top: 0.75rem; }

  /* Story list (screen 1, character library phase 4) */
  .story-list {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .story-row {
    align-items: center;
    background: #434c5e;
    border: 1px solid transparent;
    border-radius: 10px;
    color: inherit;
    cursor: pointer;
    display: flex;
    gap: 1rem;
    padding: 0.75rem 0.9rem;
    text-align: left;
    transition: border-color 0.15s ease;
    width: 100%;
  }

  .story-row:hover:not(:disabled) {
    border-color: #88c0d0;
  }

  .story-row.broken {
    border-color: #bf616a;
    cursor: not-allowed;
    opacity: 0.65;
  }

  .story-thumb {
    border-radius: 8px;
    flex-shrink: 0;
    height: 3.6rem;
    object-fit: cover;
    width: 3.6rem;
  }

  .story-thumb-placeholder {
    align-items: center;
    background: #3b4252;
    border: 1px dashed #4c566a;
    display: flex;
    font-size: 1.3rem;
    justify-content: center;
  }

  .story-row-body {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    min-width: 0;
  }

  .story-row-title {
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    font-size: 1.05rem;
    font-weight: 600;
    gap: 0.6rem;
  }

  .story-row-desc {
    color: #d8dee9;
    display: -webkit-box;
    font-size: 0.875rem;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    opacity: 0.85;
    overflow: hidden;
  }

  .story-badge {
    border-radius: 999px;
    font-size: 0.72rem;
    font-weight: 500;
    padding: 0.12rem 0.55rem;
  }

  .story-badge.badge-completed {
    background: rgba(163, 190, 140, 0.18);
    color: #a3be8c;
  }

  .story-badge.badge-in-progress {
    background: rgba(235, 203, 139, 0.18);
    color: #ebcb8b;
  }

  .story-badge.badge-new {
    background: rgba(136, 192, 208, 0.18);
    color: #88c0d0;
  }

  .story-badge.badge-sample {
    background: rgba(180, 142, 173, 0.18);
    color: #b48ead;
  }

  /* Played / Unplayed / All tabs above the story list */
  .stories-header {
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    justify-content: space-between;
    margin-bottom: 0.75rem;
  }

  .stories-header h2 {
    margin: 0;
  }

  .story-filter {
    background: #3b4252;
    border-radius: 999px;
    display: inline-flex;
    gap: 0.2rem;
    padding: 0.2rem;
  }

  .story-filter-tab {
    background: transparent;
    border: 1px solid transparent;
    border-radius: 999px;
    color: #d8dee9;
    cursor: pointer;
    font-size: 0.85rem;
    padding: 0.3rem 0.85rem;
  }

  .story-filter-tab:hover {
    border-color: #88c0d0;
  }

  .story-filter-tab.active {
    background: #5e81ac;
    color: #eceff4;
  }

  .story-filter-count {
    opacity: 0.7;
  }

  .story-filter-empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.6rem;
  }

  .story-row-title .schema-ok,
  .story-row-title .schema-warning,
  .story-row-title .schema-blocked {
    border-radius: 999px;
    font-size: 0.72rem;
    font-weight: 500;
    padding: 0.12rem 0.55rem;
  }

  .story-row-title .schema-ok {
    background: rgba(163, 190, 140, 0.18);
    color: #a3be8c;
  }

  .story-row-title .schema-warning {
    background: rgba(235, 203, 139, 0.18);
    color: #ebcb8b;
  }

  .story-row-title .schema-blocked {
    background: rgba(191, 97, 106, 0.18);
    color: #bf616a;
  }

  /* Continue-or-New prompt: one row per save, labeled with the characters
     the save binds (loading restores THEM, not the launcher selection). */
  .continue-save-list {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin: 0 0 1.25rem;
    max-height: 40vh;
    overflow-y: auto;
  }

  .continue-save-row {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.15rem;
    background: #2e3440;
    border: 1px solid transparent;
    border-radius: 8px;
    padding: 0.6rem 0.85rem;
    cursor: pointer;
    text-align: left;
    color: #eceff4;
  }

  .continue-section-label {
    margin-top: 0.5rem;
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #81a1c1;
  }

  .continue-save-row:hover {
    border-color: #88c0d0;
    background: rgba(136, 192, 208, 0.08);
  }

  .continue-save-chars {
    font-weight: 600;
    font-size: 0.95rem;
    color: #a3be8c;
  }

  .continue-save-detail {
    font-size: 0.78rem;
    color: #81a1c1;
  }

  .vlm-missing-heading {
    margin: 1rem 0 0.5rem;
    font-size: 1rem;
  }

  .vlm-missing-sources {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin-bottom: 0.75rem;
  }

  .vlm-missing-sources span {
    padding: 0.2rem 0.6rem;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    font-size: 0.9rem;
  }

  /* The controller highlight (.pad-focus) is app-wide: overlay-system.css §5. */

  .replace-note {
    border-top: 1px solid #4c566a;
    margin: 1.25rem 0 0.75rem;
    padding-top: 1rem;
  }

  /* Responsive */
  @media (max-width: 600px) {
    .container {
      padding: 1rem;
    }

    select {
      min-width: 100%;
    }
  }
</style>
