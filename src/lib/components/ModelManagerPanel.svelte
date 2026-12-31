<script lang="ts">
  /**
   * Model Manager Panel
   *
   * Rendered as an overlay from +layout.svelte so the underlying page
   * (including an active story) stays mounted.
   */

  import { onMount, onDestroy, tick } from 'svelte';
  import {
    listModelStatus,
    getAppPaths,
    getSettings,
    saveSettings,
    getModelsConfig,
    listModels,
    downloadModel,
    downloadAllRequired,
    cancelDownload,
    deleteModelFile,
    onDownloadProgress,
    getInterruptedDownload,
    resumeInterruptedDownload,
    onInterruptedDownloadChanged,
    type InterruptedDownload,
    type DownloadResumeState,
    browseChatModels,
    downloadChatModelSelection,
    listVlmModelPairs,
    setVlmModel,
    setChatModelRepo,
    browseVlmModels,
    browseVlmTiers,
    listVlmChatCandidates,
    type VlmChatCandidate,
    type VlmTierBrowse,
    type ChatModelOption,
    getModelUpgradeStatus,
    keepCurrentVlmModel,
    removeRetiredModels,
    onModelsUpdated,
    type VlmModelPair,
    type VlmUpgradeStatus,
    type ModelRoleStatus,
    type DownloadProgress,
    type ModelRole,
    type Settings,
    type ModelsConfigView,
    type DirEntry,
    type ChatModelBrowse,
    type FitEstimate,
    type FitVerdict,
  } from '$lib/bridge';
  import { fitsOnThisPc, fitsSlower } from '$lib/fitBadge';
  import {
    modelManagerDownloadRequest,
    formatDownloadSize,
    formatDownloadPercent,
    downloadSizeTitle,
    downloadProgress,
    downloadQueue,
    pendingChatModelDownload,
    matchesInterruptedDownload,
    queueCompanionDownload,
    removeFromQueue,
    setupScreenRequest,
    type QueuedDownload,
    type ChatModelDownloadRequest,
  } from '$lib/stores/downloadStore';
  import { adoptOnlyChatModel, parseModelLink } from '$lib/setup/chatModel';
  import { SETUP_CHAT_REPO } from '$lib/setup/firstRun';
  import type { UnlistenFn } from '@tauri-apps/api/event';

  interface Props { onClose: () => void; visible?: boolean; }
  let { onClose, visible = true }: Props = $props();

  let statuses = $state<ModelRoleStatus[]>([]);
  let settings = $state<Settings | null>(null);
  let modelsConfig = $state<ModelsConfigView | null>(null);
  let modelsDir = $state('');
  let loading = $state(true);
  let downloading = $state(false);
  let currentProgress = $state<DownloadProgress | null>(null);
  let error = $state<string | null>(null);
  let unlistenProgress: UnlistenFn | null = null;
  let unsubscribeDownloadRequest: (() => void) | null = null;
  let progressSection = $state<HTMLElement | null>(null);
  let listening = $state(false);
  let disposed = false;
  let interrupted = $state<InterruptedDownload | null>(null);
  let backendBusy = false;
  let unlistenResume: UnlistenFn | null = null;
  let resumeVersion = 0;

  function applyResumeState(state: DownloadResumeState) {
    backendBusy = state.active;
    interrupted = state.download;
    // The backend emits its idle state only after the download command has
    // released its lock. A per-file completion event can arrive earlier.
    if (!state.active) {
      void settleRoleEntry().then(() => void drainQueue());
    }
  }

  /**
   * The backend went idle while a role entry is still marked active: no
   * final progress event told us how it ended (every file was already
   * installed, so nothing was transferred). Ask what is on disk.
   */
  async function settleRoleEntry() {
    const active = queue.find((entry) => entry.state === 'active' && entry.role);
    if (!active?.role) return;
    let installed = false;
    try {
      installed = (await listModelStatus()).some((s) => s.role === active.role && s.installed);
    } catch { /* treated as not installed */ }
    // A progress event may have settled it while we were asking.
    if (!queue.some((entry) => entry.id === active.id && entry.state === 'active')) return;
    downloading = false;
    finishActiveQueueEntry(installed ? null : 'The download did not finish');
    void refresh(false);
  }

  /** First-launch setup: the chat model that just landed becomes the default
   *  when the player has none. A default they already chose is never replaced. */
  async function adoptQueuedDefault(entry: QueuedDownload) {
    const filename = entry.files[0]?.destination;
    if (!filename) return;
    try {
      const current = await getSettings();
      if (current.llm.model_path) return;
      current.llm.model_path = filename;
      await saveSettings(current);
      settings = current;
    } catch (e) {
      error = String(e);
    }
  }

  // Settings and installed files may change elsewhere while this panel is
  // hidden. Refresh on reopen without hiding the retained progress card.
  $effect(() => {
    if (visible && listening) void refresh(false);
  });

  interface HashMismatch {
    relativePath: string;
    expected: string;
    actual: string;
  }
  let hashMismatch = $state<HashMismatch | null>(null);

  let chatGgufFiles = $state<string[]>([]);
  let chatLlmOverride = $state(false);

  // Image analysis model: installed pairs to choose from, plus its own
  // browser (same layout as the chat one, sized for the analysis server).
  let vlmPairs = $state<VlmModelPair[]>([]);
  /** Installed chat models that only lack their image reader. */
  let vlmCandidates = $state<VlmChatCandidate[]>([]);
  let vlmChanged = $state(false);
  let vlmBrowse = $state<ChatModelBrowse | null>(null);
  let vlmBrowseLoading = $state(false);
  let vlmBrowseError = $state<string | null>(null);
  let vlmRepoInput = $state('');
  let selectedVlmPath = $state<string | null>(null);
  const selectedVlmOption = $derived(
    vlmBrowse?.options.find((option) => option.path === selectedVlmPath) ?? null
  );

  // "Download another model": a pasted Hugging Face link, then the size list.
  let getModelOpen = $state(false);
  let linkInput = $state('');
  let resettingRepo = $state(false);
  /** The chat model being downloaded from the size list; it becomes the
   *  default when it lands, whatever is selected or open by then. */
  let pendingChatAdopt: string | null = null;

  // Newer default on offer / old default files to clean up.
  let upgrade = $state<VlmUpgradeStatus | null>(null);
  let unlistenModels: UnlistenFn | null = null;

  /**
   * What a finished browser download should be adopted as. Both browsers
   * download through the chat selection command, so the progress event alone
   * can't tell a vision model from a chat model. `automatic`: the player took
   * the recommendation, so models.yml only names the pair if the automatic
   * choice would be another one.
   */
  interface VlmAdoption { modelFile: string; mmprojFile: string; automatic: boolean }
  let pendingVlmAdopt: VlmAdoption | null = null;

  // Model browser: the registry's repo, sized against this machine.
  let browse = $state<ChatModelBrowse | null>(null);
  let browseLoading = $state(false);
  let browseError = $state<string | null>(null);
  let selectedModelPath = $state<string | null>(null);
  let wantProjector = $state(false);
  let wantDraft = $state(false);
  let showAllSizes = $state(false);

  const selectedOption = $derived(
    browse?.options.find((option) => option.path === selectedModelPath) ?? null
  );
  /** Won't-fit rows stay hidden until asked for: a list where most entries
   *  cannot run is the problem this browser exists to solve. */
  const visibleOptions = $derived(
    (browse?.options ?? []).filter(
      (option) => showAllSizes || option.fit.verdict !== 'wont_fit' || option.installed
    )
  );
  const hiddenCount = $derived((browse?.options.length ?? 0) - visibleOptions.length);
  const selectionBytes = $derived(
    (selectedOption && !selectedOption.installed ? selectedOption.total_bytes : 0) +
      (wantProjector && browse?.projector && !browse.projector.installed
        ? browse.projector.total_bytes
        : 0) +
      (wantDraft && browse?.draft && !browse.draft.installed ? browse.draft.total_bytes : 0)
  );

  // Queue handed over from the story dialog. Downloads run one at a time:
  // two 20 GB transfers only make each other slower.
  let queue = $state<QueuedDownload[]>([]);
  let pendingRequest = $state<ChatModelDownloadRequest | null>(null);
  let draining = false;

  const unsubQueue = downloadQueue.subscribe((entries) => {
    queue = entries;
    void drainQueue();
  });
  const unsubPending = pendingChatModelDownload.subscribe((request) => {
    pendingRequest = request;
  });

  /**
   * Run queued downloads in order until none are left.
   *
   * Guarded by `draining` rather than by queue state, because the store
   * updates on every progress tick and re-entering here would start the same
   * transfer twice.
   */
  async function drainQueue() {
    if (!listening || backendBusy || draining || downloading || queue.some((entry) => entry.state === 'active')) return;
    if (interrupted) {
      // A newly queued choice is already the user's request to download this
      // model. Continue its saved request without a second Resume question.
      const saved = interrupted;
      const retry = queue.find((entry) => entry.state === 'pending' && matchesInterruptedDownload(entry, saved));
      if (retry) await handleResume();
      return;
    }
    const next = queue.find((entry) => entry.state === 'pending');
    if (!next) return;

    draining = true;
    pendingChatAdopt = null;
    downloadQueue.update((entries) =>
      entries.map((e) => (e.id === next.id ? { ...e, state: 'active' as const } : e))
    );
    downloading = true;
    error = null;
    void scrollToProgress();

    try {
      // A role entry (image search, memory) goes through download_model, so
      // models.yml, installed-file skipping and hash checks apply to it.
      if (next.role) await downloadModel(next.role);
      else await downloadChatModelSelection(next.files);
      // Both commands return once the transfer is spawned; completion
      // arrives on the progress event, which flips state there.
    } catch (e) {
      downloadQueue.update((entries) =>
        entries.map((entry) =>
          entry.id === next.id
            ? { ...entry, state: 'failed' as const, error: String(e) }
            : entry
        )
      );
      error = String(e);
      downloading = false;
      draining = false;
      void drainQueue();
    }
  }

  /** Mark the active entry finished and let the next one start. */
  function finishActiveQueueEntry(failed: string | null) {
    downloadQueue.update((entries) =>
      entries.map((entry) =>
        entry.state === 'active'
          ? {
              ...entry,
              state: failed ? ('failed' as const) : ('done' as const),
              error: failed ?? undefined,
            }
          : entry
      )
    );
    draining = false;
    if (!failed) void drainQueue();
  }

  function queueExtra(kind: 'projector' | 'draft') {
    const companion =
      kind === 'projector' ? pendingRequest?.projector : pendingRequest?.draft;
    if (!companion || !pendingRequest) return;
    queueCompanionDownload(
      companion,
      `${pendingRequest.displayName} · ${kind === 'projector' ? 'Image reader' : 'Speedup model'}`
    );
  }

  /**
   * Extras still worth offering: not installed, not already queued.
   *
   * Filtering rather than disabling is the point — adding one moves it out of
   * this list and into the queue above, so the click has a visible result and
   * the list only ever holds things you can still act on.
   */
  const availableExtras = $derived.by(() => {
    if (!pendingRequest) return [];
    const rows: {
      kind: 'projector' | 'draft';
      id: string;
      name: string;
      note: string;
      bytes: number;
    }[] = [];

    const projector = pendingRequest.projector;
    if (projector && !projector.installed && !queue.some((q) => q.id === projector.destination)) {
      rows.push({
        kind: 'projector',
        id: projector.destination,
        name: 'Image reader',
        note: 'lets this model describe your photos',
        bytes: projector.total_bytes,
      });
    }

    const draft = pendingRequest.draft;
    if (draft && !draft.installed && !queue.some((q) => q.id === draft.destination)) {
      rows.push({
        kind: 'draft',
        id: draft.destination,
        name: 'Speedup model',
        note: 'quicker replies where it helps',
        bytes: draft.total_bytes,
      });
    }
    return rows;
  });

  const FIT_LABELS: Record<FitVerdict, string> = {
    fits: 'Fits',
    // Runs with part of the model in system RAM instead of on the graphics card.
    fits_spill: 'Fits — slower',
    // The same, but the spilled part needs most of the RAM the machine can spare.
    tight_spill: 'May not fit — RAM',
    tight: 'Tight',
    wont_fit: "Won't fit",
    unknown: 'Unknown',
  };

  /** The shared .quant-tag colour for each verdict (dialog-system.css). */
  const FIT_TAGS: Record<FitVerdict, string> = {
    fits: 'fits',
    fits_spill: 'spill',
    tight_spill: 'tight',
    tight: 'tight',
    wont_fit: 'warn',
    unknown: '',
  };

  /** The badge for a fit estimate. A spill that leaves most of the model on
   *  the graphics card plays fast, so it reads "Fits", like a full fit. */
  function fitLabel(fit: FitEstimate): string {
    return fitsOnThisPc(fit) ? FIT_LABELS.fits : FIT_LABELS[fit.verdict];
  }

  function fitTag(fit: FitEstimate): string {
    return fitsOnThisPc(fit) ? FIT_TAGS.fits : FIT_TAGS[fit.verdict];
  }

  /** A won't-fit verdict that the card could have taken: it was the system
   *  RAM for the spilled part that ran out, and the copy should say so. */
  function ramBound(fit: FitEstimate): boolean {
    return fit.host_bytes > 0 && fit.host_budget_bytes > 0 && fit.device_bytes <= fit.budget_bytes;
  }

  onMount(async () => {
    const unlisten = await onDownloadProgress((p) => {
      currentProgress = p;
      if (p.state === 'downloading' || p.state === 'queued' || p.state === 'verifying') {
        downloading = true;
      }
      // Mirror into the shared store so the launcher's "downloading" dialog
      // can show the same figures without a second listener.
      downloadProgress.set(p);
      if (p.state === 'complete' && p.file_index === p.file_count) {
        downloading = false;
        // A browser download only counts once the app is actually pointed
        // at it; otherwise the file lands and nothing uses it.
        // Recognised by the queue entry, not by the event's model id.
        const landed = queue.find((entry) => entry.state === 'active' && entry.adoptAsDefault);
        if (landed) {
          void adoptQueuedDefault(landed);
        } else if (p.model_id === 'chat_llm') {
          const vlm = pendingVlmAdopt;
          const chat = pendingChatAdopt;
          pendingVlmAdopt = null;
          pendingChatAdopt = null;
          if (vlm) {
            void adoptVlmFiles(vlm).then(() => { if (vlmBrowse) void loadVlmBrowse(vlmBrowse.repo); });
          } else if (chat) {
            void adoptDownloadedModel(chat);
          }
        }
        // A chat model that just landed may only need its image reader now.
        void loadVlmTiers();
        finishActiveQueueEntry(null);
        void refresh(false);
      }
      if (p.state === 'failed' || p.state === 'cancelled') {
        downloading = false;
        pendingVlmAdopt = null;
        // pendingChatAdopt stays: Resume finishes the same model. Starting
        // any other download from this panel replaces or clears it.
        error = p.error;
        finishActiveQueueEntry(p.error ?? 'cancelled');
        void refresh(false);
      }
    });
    if (disposed) {
      unlisten();
      return;
    }
    unlistenProgress = unlisten;
    const resumeListener = await onInterruptedDownloadChanged((state) => {
      resumeVersion++;
      applyResumeState(state);
    });
    if (disposed) { resumeListener(); return; }
    unlistenResume = resumeListener;
    const modelsListener = await onModelsUpdated(() => void refresh(false));
    if (disposed) { modelsListener(); return; }
    unlistenModels = modelsListener;
    const version = resumeVersion;
    try {
      const snapshot = await getInterruptedDownload();
      if (!disposed && version === resumeVersion) applyResumeState(snapshot);
    } catch (e) { error = String(e); }
    if (disposed) return;
    listening = true;
    // Image-analysis tiers are a repo listing (network, cached): never on the
    // critical path.
    void loadVlmTiers();
    // A preflight may have queued work before first mount. The event listener
    // must be installed before a fast/cached download can finish.
    void drainQueue();
    unsubscribeDownloadRequest = modelManagerDownloadRequest.subscribe((role) => {
      if (!role) return;
      modelManagerDownloadRequest.set(null);
      if (typeof role === 'object') {
        // The launcher's image-analysis offer named a size tier.
        void chooseVlmTier(role.tier);
      } else if (role === 'chat_llm') {
        // Chat models are chosen, not auto-fetched — the right size depends
        // on the machine. Open the browser instead of picking for them.
        getModelOpen = true;
        void loadBrowse();
      } else {
        void handleDownloadRole(role);
      }
    });
  });

  onDestroy(() => {
    disposed = true;
    unlistenProgress?.();
    unlistenResume?.();
    unlistenModels?.();
    unsubscribeDownloadRequest?.();
    unsubQueue();
    unsubPending();
  });

  async function refresh(showLoading = true) {
    if (showLoading) {
      loading = true;
      error = null;
    }
    try {
      // reload: pick up hand edits to models.yml made while the app runs.
      const [statusResult, pathsResult, settingsResult, modelsCfg] = await Promise.all([
        listModelStatus(), getAppPaths(), getSettings(), getModelsConfig({ reload: true }),
      ]);
      statuses = statusResult;
      modelsDir = pathsResult.models;
      settings = settingsResult;
      modelsConfig = modelsCfg;
      chatLlmOverride = !!settings.llm.story_override_path;
      await scanModelFiles();
    } catch (e) { error = String(e); }
    loading = false;
  }

  async function scanModelFiles() {
    // The chat model size is a per-machine setting (settings.llm.model_path);
    // the image analysis pair and chat family are choices saved in models.yml.
    // Image search and memory are fixed (see their cards).
    const [chatModels, pairs, upgradeStatus] = await Promise.all([
      listModels().catch(() => [] as DirEntry[]),
      listVlmModelPairs().catch(() => [] as VlmModelPair[]),
      getModelUpgradeStatus().catch(() => null),
    ]);
    const adopted = await adoptOnlyChatModel(chatModels).catch(() => null);
    if (adopted) settings = adopted;
    chatGgufFiles = chatModels.map(f => f.name);
    vlmPairs = pairs;
    upgrade = upgradeStatus;
  }

  // ── Image analysis model ────────────────────────────────────────────

  const pairKey = (modelPath: string, mmprojPath: string) => `${modelPath}\n${mmprojPath}`;

  /** What describes images right now; null when nothing installed can. */
  const vlmInUse = $derived(vlmPairs.find((pair) => pair.in_use) ?? null);

  /** '' = automatic; otherwise the chosen pair's key. */
  const vlmSelection = $derived(
    modelsConfig?.vlm_overridden
      ? pairKey(modelsConfig.vlm.model_path, modelsConfig.vlm.mmproj_path)
      : ''
  );
  const vlmSelectionListed = $derived(
    vlmSelection === '' ||
      vlmPairs.some((pair) => pairKey(pair.model_path, pair.mmproj_path) === vlmSelection)
  );
  /** The pair chosen in models.yml isn't (fully) downloaded, so something
   *  else is used, or nothing. */
  const vlmPinMissing = $derived(
    vlmSelection !== '' && (!vlmInUse || pairKey(vlmInUse.model_path, vlmInUse.mmproj_path) !== vlmSelection)
  );
  /** Dropdown value of a chat model that still needs its image reader. */
  const READER_PREFIX = 'reader:';

  function fileStem(path: string): string {
    return (path.split(/[\\/]/).pop() ?? path).replace(/\.gguf$/i, '');
  }

  async function chooseVlm(select: HTMLSelectElement) {
    const key = select.value;
    if (key.startsWith(READER_PREFIX)) {
      // Not selectable until its image reader is here: keep showing the
      // current choice while that downloads.
      select.value = vlmSelection;
      const model = key.slice(READER_PREFIX.length);
      const candidate = vlmCandidates.find((c) => c.model_path === model);
      if (candidate) await downloadImageReader(candidate);
      return;
    }
    error = null;
    try {
      if (key === '') {
        await setVlmModel(null);
      } else {
        const [modelPath, mmprojPath] = key.split('\n');
        await setVlmModel({ modelPath, mmprojPath });
      }
      vlmChanged = true;
      void loadVlmTiers();
    } catch (e) {
      error = String(e);
    }
    await refresh(false);
  }

  /** The chat model is here; fetch its image reader and use the two. */
  async function downloadImageReader(candidate: VlmChatCandidate) {
    const { url, destination } = candidate.projector;
    await downloadAndAdoptVlm([{ url, destination }], {
      modelFile: candidate.model_path.split('/').pop() ?? candidate.model_path,
      mmprojFile: destination,
      automatic: false,
    });
  }

  async function loadVlmBrowse(repo?: string) {
    vlmBrowseLoading = true;
    vlmBrowseError = null;
    try {
      vlmBrowse = await browseVlmModels(repo?.trim() || undefined);
      vlmRepoInput = vlmBrowse.repo;
      const recommended =
        vlmBrowse.options.find((option) => option.recommended) ?? vlmBrowse.options[0];
      selectedVlmPath = recommended?.path ?? null;
    } catch (e) {
      vlmBrowseError = String(e);
    } finally {
      vlmBrowseLoading = false;
    }
  }

  async function handleVlmDownload() {
    if (vlmBrowse && selectedVlmOption) await fetchVlm(vlmBrowse, selectedVlmOption, false);
  }

  async function fetchVlm(from: ChatModelBrowse, option: ChatModelOption, automatic: boolean) {
    const projector = from.projector;
    if (!projector) return;
    const target = {
      modelFile: option.path.split('/').pop() ?? option.path,
      mmprojFile: projector.destination,
      automatic,
    };
    const files: { url: string; destination: string }[] = [];
    if (!option.installed) {
      files.push({ url: option.url, destination: target.modelFile });
    }
    if (!projector.installed) {
      files.push({ url: projector.url, destination: projector.destination });
    }
    await downloadAndAdoptVlm(files, target);
  }

  async function downloadAndAdoptVlm(
    files: { url: string; destination: string }[],
    target: VlmAdoption
  ) {
    if (files.length === 0) {
      await adoptVlmFiles(target);
      return;
    }
    pendingVlmAdopt = target;
    pendingChatAdopt = null;
    downloading = true; currentProgress = null; error = null;
    void scrollToProgress();
    try {
      await downloadChatModelSelection(files);
    } catch (e) {
      pendingVlmAdopt = null;
      error = String(e);
      downloading = false;
    }
  }

  /** Point image analysis at a downloaded model + projector, by file name
   *  (they may sit in models/ or models/analysis/). */
  async function adoptVlmFiles(target: VlmAdoption) {
    const name = (path: string) => path.split(/[\\/]/).pop();
    const pairs = await listVlmModelPairs();
    const pair = pairs.find(
      (p) => name(p.model_path) === target.modelFile && name(p.mmproj_path) === target.mmprojFile
    );
    if (!pair) {
      error = `Downloaded ${target.modelFile}, but couldn't pair it with ${target.mmprojFile}.`;
      await refresh(false);
      return;
    }
    try {
      await setVlmModel(
        { modelPath: pair.model_path, mmprojPath: pair.mmproj_path },
        { preferAutomatic: target.automatic }
      );
      vlmChanged = true;
    } catch (e) {
      error = String(e);
    }
    await refresh(false);
    void loadVlmTiers();
  }

  // ── Image-analysis size tiers (Low / Medium) ────────────────────────
  // Each tier is a repo; the quant comes from the fit estimator for this
  // machine, like the chat picker. Picking a tier downloads what is missing
  // (model and/or projector) through the same path as the browser below and
  // adopts the pair.
  let vlmTiers = $state<VlmTierBrowse[] | null>(null);
  let vlmTiersLoading = $state(false);
  let vlmTiersError = $state<string | null>(null);

  async function loadVlmTiers() {
    void listVlmChatCandidates()
      .then((found) => { vlmCandidates = found; })
      .catch(() => { /* offline: the installed pairs are still listed */ });
    vlmTiersLoading = true;
    vlmTiersError = null;
    try {
      vlmTiers = await browseVlmTiers();
    } catch (e) {
      vlmTiersError = String(e);
    } finally {
      vlmTiersLoading = false;
    }
  }

  function tierOption(tier: VlmTierBrowse): ChatModelOption | null {
    return tier.browse?.options.find((o) => o.path === tier.recommended_path) ?? null;
  }

  function tierSize(tier: VlmTierBrowse, option: ChatModelOption): string {
    const reader = tier.browse?.projector?.total_bytes ?? 0;
    return tier.uses_chat_model
      ? `${option.label} · image reader ${formatBytes(reader)}`
      : `${option.label} · ${formatBytes(option.total_bytes + reader)}`;
  }

  /** What this machine should use; the built-in default only when the size
   *  list can't be loaded. */
  async function downloadRecommendedVlm() {
    const tier = vlmTiers?.find((t) => t.recommended_tier && t.browse);
    if (tier) await chooseVlmTier(tier.id);
    else await handleDownloadRole('vlm');
  }

  async function chooseVlmTier(id: string) {
    if (!vlmTiers) await loadVlmTiers();
    const tier = vlmTiers?.find((t) => t.id === id);
    if (!tier) {
      error = `Unknown image-analysis tier "${id}"`;
      return;
    }
    const option = tierOption(tier);
    if (!tier.browse || !option) {
      error = tier.error ?? `${tier.label}: no model listing`;
      return;
    }
    await fetchVlm(tier.browse, option, tier.recommended_tier);
  }

  // ── Download another chat model ─────────────────────────────────────

  /** What "recommended" lists: the family set in models.yml, else the one
   *  first-launch setup recommends. */
  const recommendedRepo = $derived(
    modelsConfig?.chat_repo_overridden ? modelsConfig.chat_llm.repo : SETUP_CHAT_REPO
  );

  /** List the sizes behind a pasted link; a link to one file selects it. */
  async function browseLink() {
    const link = parseModelLink(linkInput);
    if (!link) {
      browse = null;
      browseError = "That isn't a Hugging Face model link. It should look like https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF";
      return;
    }
    await loadBrowse(link.repo, link.file);
  }

  /** Forget the chat model family saved in models.yml. */
  async function resetChatRepo() {
    resettingRepo = true;
    try {
      await setChatModelRepo(null);
      await refresh(false);
    } catch (e) {
      error = String(e);
    }
    resettingRepo = false;
  }

  // ── Upgrade offer + cleanup ─────────────────────────────────────────

  async function keepCurrentVlm() {
    error = null;
    try { await keepCurrentVlmModel(); await refresh(false); } catch (e) { error = String(e); }
  }

  let removingOld = $state(false);
  async function removeOldModels() {
    removingOld = true;
    error = null;
    try { await removeRetiredModels(); await refresh(false); } catch (e) { error = String(e); }
    removingOld = false;
  }

  const cleanupBytes = $derived(
    (upgrade?.cleanup ?? []).reduce((total, file) => total + file.size_bytes, 0)
  );

  async function handleSave() {
    if (!settings) return;
    try {
      if (!chatLlmOverride) settings.llm.story_override_path = null;
      await saveSettings(settings);
    } catch (e) { error = String(e); }
  }

  async function scrollToProgress() {
    await tick();
    if (visible) progressSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function parseMismatchError(msg: string): HashMismatch | null {
    if (!msg.startsWith('SHA256_MISMATCH|')) return null;
    const parts = msg.split('|');
    if (parts.length < 4) return null;
    return { relativePath: parts[1], expected: parts[2], actual: parts[3] };
  }

  async function handleDownloadRole(role: ModelRole) {
    downloading = true; currentProgress = null; error = null;
    void scrollToProgress();
    try { await downloadModel(role); } catch (e) {
      const mismatch = parseMismatchError(String(e));
      if (mismatch) { hashMismatch = mismatch; } else { error = String(e); }
      downloading = false;
    }
  }

  /** Load the repo listing. Network-bound, so it is never on the panel's
   *  critical path — the rest of the manager works offline. */
  async function loadBrowse(repo?: string, file: string | null = null) {
    browseLoading = true;
    browseError = null;
    browse = null;
    showAllSizes = false;
    try {
      // Only the recommendation may step down to a smaller model; a pasted
      // link shows exactly the model it names.
      const found = repo
        ? await browseChatModels(repo)
        : await browseChatModels(recommendedRepo, { allowFallback: true });
      const linked = file ? found.options.find((option) => option.path === file) : undefined;
      const pick =
        linked ?? found.options.find((option) => option.recommended) ?? found.options[0];
      // Never leave the selected size in the hidden part of the list.
      showAllSizes = linked?.fit.verdict === 'wont_fit';
      browse = found;
      selectedModelPath = pick?.path ?? null;
      // Extras default off: they are a deliberate choice, and each costs
      // another download. The MTP head is the exception on NVIDIA GPUs.
      wantProjector = false;
      wantDraft = found.draft?.recommended ?? false;
    } catch (e) {
      browseError = String(e);
    } finally {
      browseLoading = false;
    }
  }

  async function handleDownloadSelection() {
    if (!browse || !selectedOption) return;
    const filename = selectedOption.path.split('/').pop() ?? selectedOption.path;
    const files: { url: string; destination: string }[] = [];
    if (!selectedOption.installed) {
      files.push({ url: selectedOption.url, destination: filename });
    }
    if (wantProjector && browse.projector && !browse.projector.installed) {
      files.push({ url: browse.projector.url, destination: browse.projector.destination });
    }
    if (wantDraft && browse.draft && !browse.draft.installed) {
      files.push({ url: browse.draft.url, destination: browse.draft.destination });
    }
    if (files.length === 0) {
      // Everything ticked is already on disk; just adopt the model.
      await adoptDownloadedModel(filename);
      return;
    }

    pendingChatAdopt = filename;
    downloading = true; currentProgress = null; error = null;
    void scrollToProgress();
    try {
      await downloadChatModelSelection(files);
    } catch (e) {
      pendingChatAdopt = null;
      error = String(e);
      downloading = false;
    }
  }

  /** Make the just-downloaded (or already-present) model the default, and
   *  close the size list: the card now shows it as the current model. */
  async function adoptDownloadedModel(filename: string) {
    try {
      const current = await getSettings();
      current.llm.model_path = filename;
      await saveSettings(current);
      browse = null;
      linkInput = '';
      getModelOpen = false;
    } catch (e) {
      error = String(e);
    }
    await refresh(false);
  }

  async function keepMismatchedFile() {
    hashMismatch = null;
    await refresh();
  }

  async function deleteMismatchedFile() {
    if (!hashMismatch) return;
    try { await deleteModelFile(hashMismatch.relativePath); } catch (e) { error = String(e); }
    hashMismatch = null;
    await refresh();
  }

  async function handleDownloadAll() {
    downloading = true; currentProgress = null; error = null;
    try { await downloadAllRequired(); } catch (e) { error = String(e); downloading = false; }
  }

  async function handleCancel() {
    try { await cancelDownload(); } catch { /* ignore */ }
  }

  async function handleResume() {
    if (!interrupted || downloading || backendBusy) return;
    const pending = interrupted;
    downloading = true;
    draining = true;
    currentProgress = null;
    error = null;
    downloadQueue.update((entries) => entries.map((entry) =>
      (entry.state === 'failed' || entry.state === 'pending') && matchesInterruptedDownload(entry, pending)
        ? { ...entry, state: 'active' as const, error: undefined } : entry));
    try {
      await resumeInterruptedDownload(pending.id);
    } catch (e) {
      downloading = false;
      error = String(e);
      finishActiveQueueEntry(String(e));
    }
  }

  function formatBytes(bytes: number): string {
    if (bytes === 0) return '--';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
  }

  function formatSpeed(bps: number): string { return bps > 0 ? `${formatBytes(bps)}/s` : '— MB/s'; }

  const ROLE_NAMES: Record<string, string> = {
    text_embedding: 'Memory Search Model',
    clip: 'Image Search Model',
    vlm: 'Image Analysis Model',
    chat_llm: 'Chat Model',
  };

  const ROLE_DESCRIPTIONS: Record<string, string> = {
    text_embedding: 'Lets characters find what was said earlier, beyond the last few lines.',
    clip: 'Finds the picture that fits a scene.',
    vlm: 'Writes descriptions of your own pictures so stories can use them. Only needed if you add pictures.',
    chat_llm: 'Writes what the characters say. Needed to play. Some stories name the one they were written for.',
  };

  const FILE_LABELS: Record<string, string[]> = {
    text_embedding: ['Memory model (.onnx)', 'Tokenizer (.json)'],
    clip: ['Picture part (visual.onnx)', 'Word part (textual.onnx)'],
    vlm: ['Image analysis model (.gguf)', 'Image reader (mmproj, .gguf)'],
    chat_llm: ['Model (.gguf)'],
  };

  let anyMissing = $derived(statuses.some(s => !s.installed && s.role !== 'chat_llm'));
</script>

<div class="panel-container">
  <header>
    <button class="btn btn-secondary" data-pad-back onclick={onClose}>Close</button>
    <h1>Model Manager</h1>
  </header>

  {#if loading}
    <div class="loading"><div class="spinner"></div><p>Loading model status...</p></div>
  {:else}
    {#if error}
      <div class="error-banner"><p>{error}</p><button class="btn btn-secondary btn-small" onclick={() => { error = null; }}>Dismiss</button></div>
    {/if}

    {#if modelsConfig?.file_error}
      <div class="error-banner">
        <p>
          <code>models.yml</code> has a YAML error, so the app is using its built-in models and
          won't save changes over it until it's fixed: {modelsConfig.file_error}
        </p>
      </div>
    {/if}

    {#if upgrade?.offer}
      <section class="card upgrade-card">
        <h2>A newer image analysis model is available</h2>
        <p class="panel-hint">
          This version of the app describes pictures with Gemma 4.
          You have {upgrade.offer.installed_label}, which keeps working until you decide.
        </p>
        <div class="panel-actions">
          <button class="btn btn-primary" disabled={downloading} onclick={downloadRecommendedVlm}>
            Download the new model
          </button>
          <button class="btn btn-secondary" onclick={keepCurrentVlm}>Keep my current one</button>
        </div>
      </section>
    {/if}

    {#if upgrade && upgrade.cleanup.length > 0}
      <section class="card">
        <h2>Old models no longer used</h2>
        <p class="panel-hint">
          Earlier versions of the app used these. Nothing uses them any more.
        </p>
        <ul class="cleanup-list">
          {#each upgrade.cleanup as file (file.path)}
            <li><code>{file.path}</code> <span class="extra-size">{formatBytes(file.size_bytes)}</span></li>
          {/each}
        </ul>
        <div class="panel-actions">
          <button class="btn btn-danger" disabled={removingOld} onclick={removeOldModels}>
            {removingOld ? 'Removing…' : `Remove old models (${formatBytes(cleanupBytes)})`}
          </button>
        </div>
      </section>
    {/if}

    {#if anyMissing}
      <section class="panel-actions download-all">
        <button class="btn btn-primary" disabled={downloading} onclick={handleDownloadAll}>
          {downloading ? 'Downloading...' : 'Download All Missing Models'}
        </button>
        <!-- The first-launch screen again: chat model, image search and
             memory search as one list with sizes. -->
        <button class="btn btn-secondary" disabled={downloading} onclick={() => { onClose(); setupScreenRequest.set(true); }}>
          Guided setup…
        </button>
      </section>
    {/if}

    {#if interrupted && !downloading}
      <section class="card">
        <h2>Interrupted download</h2>
        <p>{interrupted.label}</p>
        <p class="panel-hint">Continue using the data already downloaded.</p>
        <div class="panel-actions">
          <button class="btn btn-primary" onclick={handleResume}>Resume download</button>
          {#if queue.some((entry) => entry.state === 'pending')}
            <button class="btn btn-secondary" onclick={() => { interrupted = null; void drainQueue(); }}>Start next queued download instead</button>
          {/if}
        </div>
      </section>
    {/if}

    {#if hashMismatch}
      <section class="card mismatch-card">
        <h2>The downloaded file isn't the one we expected</h2>
        <p class="mismatch-desc">
          It may be damaged, or its publisher may have updated it. The app kept it so you can decide.
        </p>
        <div class="mismatch-row"><span class="mismatch-label">File</span><code>{hashMismatch.relativePath}</code></div>
        <div class="mismatch-row"><span class="mismatch-label">Expected</span><code class="hash">{hashMismatch.expected}</code></div>
        <div class="mismatch-row"><span class="mismatch-label">Got</span><code class="hash mismatch-got">{hashMismatch.actual}</code></div>
        <p class="panel-hint">Not sure? Delete it and download it again. Keep it only if you trust where it came from.</p>
        <div class="panel-actions">
          <button class="btn btn-secondary" onclick={keepMismatchedFile}>Keep file</button>
          <button class="btn btn-secondary" onclick={deleteMismatchedFile}>Delete file</button>
        </div>
      </section>
    {/if}

    {#if downloading}
      <section class="card progress-card" bind:this={progressSection}>
        {#if currentProgress}
          <div class="file-info">
            <span class="filename">{currentProgress.filename}</span>
            <span class="counter">({currentProgress.file_index}/{currentProgress.file_count})</span>
          </div>
          <div class="ui-progress">
            <div class="ui-progress-fill" class:download-resuming={currentProgress.state === 'queued'} style="width: {currentProgress.state === 'queued' ? 25 : currentProgress.percent.toFixed(1)}%"></div>
          </div>
          <div class="ui-progress-stats">
            <span>{formatDownloadPercent(currentProgress)}</span>
            <span title={downloadSizeTitle(currentProgress)}>{formatDownloadSize(currentProgress)}</span>
            <span title="Network download speed; cached data excluded">{formatSpeed(currentProgress.state === 'downloading' ? currentProgress.speed : 0)}</span>
          </div>
          {#if currentProgress.state === 'downloading' && !currentProgress.bytes_total}
            <p>Total size unavailable. Free disk space is being monitored.</p>
          {/if}
        {:else}
          <div class="progress-starting">
            <span class="btn-spinner" aria-hidden="true"></span>
            <span>Starting download...</span>
          </div>
        {/if}
        <div class="panel-actions">
          <button class="btn btn-secondary" onclick={handleCancel}>Cancel</button>
        </div>
      </section>
    {/if}

    <!-- Download queue: what a story asked for, plus anything added since -->
    {#if queue.length > 0}
      <section class="card">
        <h2>Downloads</h2>
        <ul class="queue-list">
          {#each queue as entry (entry.id)}
            <li class="queue-row" class:active={entry.state === 'active'}>
              <span class="queue-state {entry.state}">
                {#if entry.state === 'active'}Downloading
                {:else if entry.state === 'pending'}Waiting
                {:else if entry.state === 'done'}Done
                {:else}Failed{/if}
              </span>
              <span class="queue-label">{entry.label}</span>
              <span class="queue-size">{formatBytes(entry.totalBytes)}</span>
              {#if entry.state === 'pending' || entry.state === 'failed'}
                <button class="btn-link" onclick={() => removeFromQueue(entry.id)}>
                  Remove
                </button>
              {/if}
            </li>
            {#if entry.error}
              <li class="queue-error">{entry.error}</li>
            {/if}
          {/each}
        </ul>

        {#if availableExtras.length > 0}
          <p class="queue-extras-title">Also available with this model</p>
          <ul class="extra-list">
            {#each availableExtras as extra (extra.id)}
              <li class="extra-row">
                <span class="extra-name">{extra.name}</span>
                <span class="extra-note">{extra.note}</span>
                <span class="extra-size">+{formatBytes(extra.bytes)}</span>
                <button class="btn btn-primary btn-small" onclick={() => queueExtra(extra.kind)}>
                  Add to queue
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}

    {#each statuses as status}
      {@const friendlyName = ROLE_NAMES[status.role] ?? status.display_name}
      {@const description = ROLE_DESCRIPTIONS[status.role] ?? ''}
      {@const fileLabels = FILE_LABELS[status.role] ?? []}

      <section class="card">
        <div class="model-header">
          <div>
            <h2>{friendlyName}</h2>
            <p class="panel-hint">{description}</p>
          </div>
          <span class="status-badge" class:installed={status.installed} class:missing={!status.installed}>
            {status.installed ? 'Installed' : 'Not installed'}
          </span>
        </div>

        {#if status.role === 'chat_llm'}
          <!-- Chat LLM: the current model, for stories that do not request one -->
          {#if settings}
            {#if chatGgufFiles.length > 0}
              <div class="dropdown-row">
                <label><span class="dropdown-label">Current chat model</span>
                  <select bind:value={settings.llm.model_path} onchange={handleSave}>
                    {#if chatGgufFiles.length > 1 || !settings.llm.model_path}
                      <option value={null}>Ask me before playing</option>
                    {/if}
                    {#if settings.llm.model_path && !chatGgufFiles.includes(settings.llm.model_path)}
                      <option value={settings.llm.model_path}>{settings.llm.model_path} (not installed)</option>
                    {/if}
                    {#each chatGgufFiles as f}<option value={f}>{f}</option>{/each}
                  </select>
                </label>
                <p class="panel-hint">
                  Used for every story that doesn't name a chat model of its own.
                </p>
              </div>
            {:else}
              <p class="no-models-hint">No chat models are installed yet.</p>
            {/if}
          {/if}

          <!-- Chat LLM: override toggle -->
          <div class="override-toggle">
            <label class="toggle-label">
              <input type="checkbox" bind:checked={chatLlmOverride} onchange={handleSave} />
              <span>Use one chat model for every story</span>
            </label>
            <p class="panel-hint toggle-hint">
              {chatLlmOverride ? 'Every story uses the model you pick here.' : 'Stories can use the model they were written for.'}
            </p>
          </div>
          {#if chatLlmOverride && settings}
            {#if chatGgufFiles.length > 0}
              <div class="dropdown-row">
                <label><span class="dropdown-label">Model (.gguf)</span>
                  <select bind:value={settings.llm.story_override_path} onchange={handleSave}>
                    <option value={null}>Off: use the model each story names</option>
                    {#each chatGgufFiles as f}<option value={f}>{f}</option>{/each}
                  </select>
                </label>
              </div>
            {:else}
              <p class="no-models-hint">No chat models are installed yet.</p>
            {/if}
          {/if}

          <!-- Another model: paste a link, then pick a size that suits this machine -->
          <details class="browse get-model" bind:open={getModelOpen}>
            <summary>{chatGgufFiles.length > 0 ? 'Download another model' : 'Download a model'}</summary>
            <form class="link-row" onsubmit={(e) => { e.preventDefault(); void browseLink(); }}>
              <input
                type="text"
                class="text-input"
                bind:value={linkInput}
                aria-label="Hugging Face link"
                placeholder="Paste a Hugging Face link"
                disabled={browseLoading}
              />
              <button type="submit" class="btn btn-primary btn-small" disabled={browseLoading || !linkInput.trim()}>
                Show sizes
              </button>
            </form>
            <p class="panel-hint">
              Lists the sizes that model comes in and marks which ones your computer can run.
              No link?
              <button type="button" class="btn-link" disabled={browseLoading} onclick={() => loadBrowse()}>See the recommended model</button>
            </p>
            {#if modelsConfig?.chat_repo_overridden}
              <p class="panel-hint">
                Recommended is set to <code>{modelsConfig.chat_llm.repo}</code> in models.yml.
                <button type="button" class="btn-link" disabled={resettingRepo} onclick={resetChatRepo}>Reset to app default</button>
              </p>
            {/if}

            {#if browseLoading}
              <p class="panel-hint">Checking what's available…</p>
            {:else if browseError}
              <p class="browse-error">{browseError}</p>
            {:else if browse}
              <p class="panel-hint browse-summary">
                <code>{browse.repo}</code> — about
                <strong>{formatBytes(browse.budget.usable_bytes)}</strong> of this computer's
                memory can be used for a model.
              </p>

              <ul class="option-list">
                {#each visibleOptions as option (option.path)}
                  <li>
                    <label class="quant-row" class:selected={option.path === selectedModelPath}>
                      <input
                        type="radio"
                        name="chat-model-option"
                        value={option.path}
                        bind:group={selectedModelPath}
                      />
                      <span class="quant-name">{option.label}</span>
                      <span class="quant-size">{formatBytes(option.total_bytes)}</span>
                      <span class="quant-tag {fitTag(option.fit)}">
                        {fitLabel(option.fit)}
                      </span>
                      {#if option.recommended}
                        <span class="quant-tag recommended">Recommended</span>
                      {/if}
                      {#if option.heavily_compressed}
                        <span class="quant-tag muted" title="Squeezed to a much smaller size. It runs, but the writing is a little rougher.">Heavily compressed</span>
                      {/if}
                      {#if option.installed}
                        <span class="quant-tag installed">Downloaded</span>
                      {/if}
                      {#if option.file_count > 1}
                        <span class="quant-tag">{option.file_count} files</span>
                      {/if}
                    </label>
                  </li>
                {/each}
              </ul>

              {#if hiddenCount > 0 || showAllSizes}
                <button class="btn-link" onclick={() => (showAllSizes = !showAllSizes)}>
                  {showAllSizes
                    ? 'Hide sizes that will not run'
                    : `Show ${hiddenCount} larger size${hiddenCount === 1 ? '' : 's'} that will not run`}
                </button>
              {/if}

              <div class="extras">
                {#if browse.projector}
                  <label class="extra">
                    <input type="checkbox" bind:checked={wantProjector} />
                    <span>
                      Also download the image reader (mmproj)
                      <span class="extra-size">
                        +{formatBytes(browse.projector.total_bytes)}
                        {browse.projector.installed ? ' — already downloaded' : ''}
                      </span>
                    </span>
                  </label>
                  <p class="panel-hint extra-hint">
                    Lets this model describe your photos and videos, so image search works
                    without downloading a separate Image Analysis Model.
                  </p>
                {/if}
                {#if browse.draft}
                  <label class="extra">
                    <input type="checkbox" bind:checked={wantDraft} />
                    <span>
                      Also download the speedup model (MTP)
                      <span class="extra-size">
                        +{formatBytes(browse.draft.total_bytes)}
                        {browse.draft.installed ? ' — already downloaded' : ''}
                      </span>
                    </span>
                  </label>
                  <p class="panel-hint extra-hint">
                    Guesses several words ahead so replies arrive sooner. Turn it on or off in
                    Settings → Data → AI Models → Advanced → Faster Replies. Auto leaves it
                    off on Macs, where it was slower.
                  </p>
                {/if}
              </div>

              {#if selectedOption?.fit.verdict === 'wont_fit' && ramBound(selectedOption.fit)}
                <p class="fit-warning">
                  {selectedOption.label} would run with about
                  {formatBytes(selectedOption.fit.host_bytes)} of it in system RAM — more
                  than the {formatBytes(selectedOption.fit.host_budget_bytes)} this machine
                  can spare beside the graphics card. It will most likely fail to load, or
                  crawl.
                </p>
              {:else if selectedOption?.fit.verdict === 'wont_fit'}
                <p class="fit-warning">
                  {selectedOption.label} needs about
                  {formatBytes(selectedOption.fit.required_bytes)} — more than the
                  {formatBytes(selectedOption.fit.budget_bytes)} available. It will most
                  likely fail to load.
                </p>
              {:else if selectedOption?.fit.verdict === 'tight_spill'}
                <p class="fit-warning tight">
                  {selectedOption.label} runs with about
                  {formatBytes(selectedOption.fit.host_bytes)} of it in system RAM — most of
                  the {formatBytes(selectedOption.fit.host_budget_bytes)} this machine can
                  spare. It should load; close other programs first, and expect slower
                  replies.
                </p>
              {:else if selectedOption?.fit.verdict === 'tight'}
                <p class="fit-warning tight">
                  {selectedOption.label} needs about
                  {formatBytes(selectedOption.fit.required_bytes)} of the
                  {formatBytes(selectedOption.fit.budget_bytes)} available — it should load,
                  with little room to spare.
                </p>
              {:else if selectedOption && fitsSlower(selectedOption.fit)}
                <p class="fit-warning spill">
                  {selectedOption.label} is too large for the graphics card alone, so part
                  of it runs from system RAM{#if selectedOption.fit.host_bytes > 0}
                    (about {formatBytes(selectedOption.fit.host_bytes)} there,
                    {formatBytes(selectedOption.fit.device_bytes)} on the card){/if}.
                  It works; replies are slower.
                </p>
              {:else if selectedOption?.fit.light_spill}
                <p class="fit-warning spill">
                  {selectedOption.label} runs mostly on the graphics card
                  ({formatBytes(selectedOption.fit.device_bytes)} there, about
                  {formatBytes(selectedOption.fit.host_bytes)} in system RAM). It plays fast.
                </p>
              {/if}

              <div class="panel-actions">
                <button
                  class="btn btn-primary"
                  disabled={downloading || !selectedOption}
                  onclick={handleDownloadSelection}
                >
                  {#if downloading}
                    Downloading…
                  {:else if selectionBytes > 0}
                    Download {formatBytes(selectionBytes)}
                  {:else}
                    Use this model
                  {/if}
                </button>
                <button class="btn btn-secondary" onclick={() => (browse = null)}>Close</button>
              </div>
            {/if}
          </details>

        {:else if status.role === 'text_embedding' && modelsConfig}
          <div class="registry-row">
            <span class="dropdown-label">{fileLabels[0]}</span>
            <code class="registry-path">{modelsConfig.text_embedding.model_path}</code>
          </div>
          <div class="registry-row">
            <span class="dropdown-label">{fileLabels[1]}</span>
            <code class="registry-path">{modelsConfig.text_embedding.tokenizer_path}</code>
          </div>
          <p class="panel-hint">
            {#if modelsConfig.text_embedding.model || modelsConfig.text_embedding.dimension}
              Set in models.yml: {modelsConfig.text_embedding.model ?? 'custom model'}{modelsConfig.text_embedding.dimension ? `, ${modelsConfig.text_embedding.dimension} values per memory` : ''}.
            {:else}
              The default model (English).
            {/if}
            To use another one, describe it under <code>text_embedding</code> in models.yml and
            restart. Memories are kept: only their search index is made again, in the background.
          </p>

        {:else if status.role === 'clip' && modelsConfig}
          <div class="registry-row">
            <span class="dropdown-label">Folder</span>
            <code class="registry-path">{modelsConfig.clip.path}</code>
          </div>
          <p class="panel-hint">
            Fixed: image search is built around this model, so a different one would give wrong
            results.
          </p>

        {:else if status.role === 'vlm' && modelsConfig}
          <div class="dropdown-row">
            <label><span class="dropdown-label">Model</span>
              <select value={vlmSelection} disabled={downloading} onchange={(e) => chooseVlm(e.currentTarget)}>
                <option value="">
                  {vlmSelection === '' && vlmInUse
                    ? `Automatic — ${fileStem(vlmInUse.model_path)}`
                    : 'Automatic — the best one you have'}
                </option>
                {#if !vlmSelectionListed}
                  <option value={vlmSelection}>{fileStem(modelsConfig.vlm.model_path)} (not downloaded)</option>
                {/if}
                {#each vlmPairs as pair (pairKey(pair.model_path, pair.mmproj_path))}
                  <option value={pairKey(pair.model_path, pair.mmproj_path)}>
                    {pair.name} — {fileStem(pair.mmproj_path)} ({formatBytes(pair.model_size_bytes)})
                  </option>
                {/each}
                {#each vlmCandidates as candidate (candidate.model_path)}
                  <option value={READER_PREFIX + candidate.model_path}>
                    {candidate.name} (your chat model): needs image reader, +{formatBytes(candidate.projector.total_bytes)}
                  </option>
                {/each}
              </select>
            </label>
            <p class="panel-hint">
              {modelsConfig.vlm_overridden
                ? 'Your choice, saved in models.yml. Kept across app updates. Share that file to share your setup.'
                : 'Uses the best model you have, often your chat model. Pick one to always use that; the choice is saved in models.yml.'}
            </p>
            {#if vlmChanged}
              <p class="panel-hint">
                New images get described with this model. Images that already have a description keep it.
              </p>
            {/if}
          </div>
          {#if vlmInUse}
            <div class="registry-row">
              <span class="dropdown-label">{fileLabels[0]}</span>
              <code class="registry-path">{vlmInUse.model_path}</code>
            </div>
            <div class="registry-row">
              <span class="dropdown-label">{fileLabels[1]}</span>
              <code class="registry-path">{vlmInUse.mmproj_path}</code>
            </div>
          {/if}

          <!-- Download a vision model: the size tier recommended for this
               machine's memory (quant picked by the fit estimator), the other
               sizes behind a disclosure, and the repo browser for another
               family. -->
          <div class="tier-list">
            <h4 class="section-title">Download an image analysis model</h4>
            {#if modelsConfig.vlm.repo}
              <p class="panel-hint">From the family set in models.yml (vlm.repo): {modelsConfig.vlm.repo}.</p>
            {/if}
            {#if vlmTiersLoading && !vlmTiers}
              <p class="panel-hint">Checking what fits your memory…</p>
            {:else if vlmTiersError && !vlmTiers}
              <p class="browse-error">{vlmTiersError}</p>
              <button class="btn btn-secondary btn-small" onclick={() => loadVlmTiers()}>Retry</button>
            {:else if vlmTiers && vlmTiers.length > 0}
              {@const recommendedTier = vlmTiers.find((t) => t.recommended_tier) ?? vlmTiers[0]}
              {#snippet tierRow(tier: VlmTierBrowse)}
                {@const option = tierOption(tier)}
                <div class="quant-row tier" class:selected={tier.configured}>
                  <span class="quant-name">{tier.label}</span>
                  {#if option}
                    <span class="quant-size">{tierSize(tier, option)}</span>
                    <span class="quant-tag {fitTag(option.fit)}">{fitLabel(option.fit)}</span>
                  {:else}
                    <span class="quant-size">{tier.error ?? 'unavailable'}</span>
                  {/if}
                  {#if tier.recommended_tier}<span class="quant-tag recommended">Recommended for your memory</span>{/if}
                  {#if tier.uses_chat_model}<span class="quant-tag installed">Uses your chat model</span>
                  {:else if tier.installed}<span class="quant-tag installed">Downloaded</span>{/if}
                  <button
                    class="btn btn-primary btn-small"
                    disabled={downloading || !option || tier.configured}
                    onclick={() => chooseVlmTier(tier.id)}
                  >
                    {#if tier.configured}In use
                    {:else if tier.installed}Use
                    {:else if option}Download {formatBytes((option.installed ? 0 : option.total_bytes) + (tier.browse?.projector?.installed ? 0 : (tier.browse?.projector?.total_bytes ?? 0)))}
                    {:else}Download{/if}
                  </button>
                </div>
                <p class="panel-hint tier-blurb">{tier.blurb}</p>
              {/snippet}
              {@render tierRow(recommendedTier)}
              {#if vlmTiers.length > 1}
                <details class="tier-others">
                  <summary>Other sizes</summary>
                  {#each vlmTiers.filter((t) => t.id !== recommendedTier.id) as tier (tier.id)}
                    {@render tierRow(tier)}
                  {/each}
                </details>
              {/if}
            {/if}
          </div>

          <!-- Another family: a repo's models with a vision projector -->
          <div class="browse">
            {#if !vlmBrowse && !vlmBrowseLoading}
              <button class="btn-link" onclick={() => loadVlmBrowse()}>Use a different model family…</button>
              {#if vlmBrowseError}<p class="browse-error">{vlmBrowseError}</p>{/if}
            {:else if vlmBrowseLoading}
              <p class="panel-hint">Checking what's available…</p>
            {:else if vlmBrowse}
              <div class="family-edit">
                <input
                  type="text"
                  class="text-input"
                  bind:value={vlmRepoInput}
                  placeholder="org/repo or a huggingface.co link"
                />
                <button class="btn btn-secondary btn-small" onclick={() => loadVlmBrowse(vlmRepoInput)}>List</button>
              </div>
              {#if vlmBrowseError}<p class="browse-error">{vlmBrowseError}</p>{/if}
              <ul class="option-list">
                {#each vlmBrowse.options.filter((o) => o.fit.verdict !== 'wont_fit' || o.installed) as option (option.path)}
                  <li>
                    <label class="quant-row" class:selected={option.path === selectedVlmPath}>
                      <input type="radio" name="vlm-model-option" value={option.path} bind:group={selectedVlmPath} />
                      <span class="quant-name">{option.label}</span>
                      <span class="quant-size">{formatBytes(option.total_bytes)}</span>
                      <span class="quant-tag {fitTag(option.fit)}">{fitLabel(option.fit)}</span>
                      {#if option.recommended}<span class="quant-tag recommended">Recommended</span>{/if}
                      {#if option.installed}<span class="quant-tag installed">Downloaded</span>{/if}
                    </label>
                  </li>
                {/each}
              </ul>
              {#if vlmBrowse.projector}
                <p class="panel-hint extra-hint">
                  Includes its vision projector (+{formatBytes(vlmBrowse.projector.total_bytes)}{vlmBrowse.projector.installed ? ', already downloaded' : ''}).
                </p>
              {/if}
              <div class="panel-actions">
                <button class="btn btn-primary" disabled={downloading || !selectedVlmOption} onclick={handleVlmDownload}>
                  {#if downloading}Downloading…
                  {:else if selectedVlmOption && (!selectedVlmOption.installed || !vlmBrowse.projector?.installed)}
                    Download {formatBytes(
                      (selectedVlmOption.installed ? 0 : selectedVlmOption.total_bytes) +
                        (vlmBrowse.projector?.installed ? 0 : (vlmBrowse.projector?.total_bytes ?? 0))
                    )}
                  {:else}Use this model{/if}
                </button>
                <button class="btn btn-secondary" onclick={() => { vlmBrowse = null; vlmBrowseError = null; }}>Close</button>
              </div>
            {/if}
          </div>
        {/if}

        <!-- Files on disk (the image-analysis card names its files above) -->
        {#if status.role !== 'vlm' && status.files.some(f => f.exists)}
          <details class="files-details">
            <summary>Files on disk ({status.files.filter(f => f.exists).length})</summary>
            <div class="files-list">
              {#each status.files.filter(f => f.exists) as file}
                <div class="file-row">
                  <div class="file-meta">
                    <span class="file-name">{file.filename}</span>
                    <span class="file-size">{formatBytes(file.size_bytes)}</span>
                  </div>
                  <div class="file-status">
                    <span class="dot exists"></span>
                    <span class="file-path">{file.path}</span>
                  </div>
                </div>
              {/each}
            </div>
          </details>
        {/if}

        <!-- Image analysis is downloaded from its size list above. This button
             fetches exactly what models.yml names, or the built-in default
             when that list can't be loaded. -->
        {#if status.role === 'vlm' ? vlmPinMissing || (!status.installed && !vlmTiers && vlmTiersError) : !status.installed && status.role !== 'chat_llm'}
          <div class="panel-actions">
            <button class="btn btn-primary" disabled={downloading} onclick={() => handleDownloadRole(status.role)}>Download</button>
          </div>
        {/if}
      </section>
    {/each}
  {/if}
</div>

<style>
  /* Panel, cards, buttons, hints, model rows and progress bars are shared:
     styles/dialog-system.css. */
  h2 { margin: 0; }
  .download-all { margin: 0 0 1.5rem; }

  .progress-card { border: 1px solid #5e81ac; }

  .file-info { display: flex; gap: 0.5rem; align-items: baseline; margin-bottom: 0.5rem; }
  .filename { color: #eceff4; font-weight: 500; }
  .counter { color: #d8dee9; opacity: 0.7; font-size: 0.85rem; }

  .progress-starting { display: flex; align-items: center; gap: 0.75rem; color: #d8dee9; }

  .mismatch-card { border: 1px solid #ebcb8b; }
  .mismatch-card h2 { color: #ebcb8b; margin-bottom: 0.5rem; }
  .mismatch-desc { color: #d8dee9; font-size: 0.9rem; margin: 0 0 1rem; }
  .mismatch-row { display: flex; gap: 0.75rem; align-items: baseline; margin-bottom: 0.4rem; flex-wrap: wrap; }
  .mismatch-label { color: #d8dee9; opacity: 0.6; font-size: 0.8rem; min-width: 5rem; flex-shrink: 0; }
  .mismatch-row code { font-size: 0.78rem; background: #2e3440; padding: 0.15rem 0.4rem; border-radius: 4px; word-break: break-all; color: #d8dee9; }
  .hash { font-family: monospace; }
  .mismatch-row .mismatch-got { color: var(--ui-danger-text); }

  .model-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; margin-bottom: 1rem; }

  .status-badge { padding: 0.25rem 0.75rem; border-radius: 12px; font-size: 0.8rem; font-weight: 500; flex-shrink: 0; }
  .status-badge.installed { background: rgba(163, 190, 140, 0.2); color: #a3be8c; }
  .status-badge.missing { background: rgba(235, 203, 139, 0.2); color: #ebcb8b; }

  .override-toggle { margin: 1rem 0; }
  .toggle-label { display: flex; align-items: center; gap: 0.5rem; cursor: pointer; color: #eceff4; font-size: 0.9rem; }
  .toggle-label input[type="checkbox"] { width: 16px; height: 16px; accent-color: #88c0d0; }
  .toggle-hint { margin-left: 1.5rem; }

  .dropdown-row { margin-bottom: 0.75rem; }
  .dropdown-row label { display: block; }
  .dropdown-label { display: block; color: #d8dee9; font-size: 0.85rem; margin-bottom: 0.25rem; }
  .registry-row { margin-bottom: 0.5rem; }
  .registry-path {
    display: block; color: #eceff4; background: #3b4252; border: 1px solid #4c566a;
    padding: 0.4rem 0.6rem; border-radius: 6px; font-size: 0.8rem; word-break: break-all;
  }

  .no-models-hint {
    color: #ebcb8b; opacity: 0.8; font-size: 0.85rem;
    margin: 0.5rem 0; padding: 0.5rem 0.75rem;
    background: rgba(235, 203, 139, 0.08); border-radius: 6px;
  }

  .files-details { margin-top: 0.75rem; }
  .files-details summary { cursor: pointer; color: #d8dee9; opacity: 0.6; font-size: 0.8rem; user-select: none; }
  .files-details summary:hover { opacity: 0.9; }
  .files-list { display: flex; flex-direction: column; gap: 0.5rem; margin-top: 0.5rem; }
  .file-row { background: #434c5e; border-radius: 6px; padding: 0.5rem 0.75rem; }
  .file-meta { display: flex; justify-content: space-between; align-items: baseline; }
  .file-name { font-size: 0.8rem; color: #eceff4; }
  .file-size { font-size: 0.75rem; color: #d8dee9; opacity: 0.7; }
  .file-status { display: flex; align-items: center; gap: 0.4rem; margin-top: 0.15rem; }
  .dot { width: 7px; height: 7px; border-radius: 50%; }
  .dot.exists { background: #a3be8c; }
  .file-path { font-size: 0.7rem; color: #d8dee9; opacity: 0.5; word-break: break-all; }

  /* ── Model browser ─────────────────────────────────────────────────── */
  .browse { margin-top: 1rem; border-top: 1px solid #434c5e; padding-top: 1rem; }
  .panel-hint.browse-summary { margin: 0 0 0.75rem; }
  .browse-summary code { font-size: 0.8rem; background: #2e3440; padding: 0.1rem 0.35rem; border-radius: 4px; }
  .browse-error { color: var(--ui-danger-text); font-size: 0.85rem; margin: 0 0 0.5rem; }

  .option-list {
    list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.25rem;
    /* Rows wrap instead, so there is never anything to reach sideways for. */
    overflow-x: hidden;
  }
  .tier-list { margin: 1rem 0 0.5rem; padding-top: 0.75rem; border-top: 1px solid #4c566a; }
  .section-title { margin: 0 0 0.5rem; font-size: 0.95rem; color: #88c0d0; }
  .tier { cursor: default; }
  .panel-hint.tier-blurb { margin: 0.15rem 0 0.5rem 0.55rem; }
  .tier-others { margin: 0.25rem 0 0.5rem; }
  .tier-others summary { cursor: pointer; color: #d8dee9; opacity: 0.7; font-size: 0.8rem; margin-bottom: 0.4rem; }

  .extras { margin-top: 0.85rem; display: flex; flex-direction: column; gap: 0.15rem; }
  .extra { display: flex; align-items: flex-start; gap: 0.5rem; font-size: 0.85rem; cursor: pointer; }
  .extra-size { color: #d8dee9; opacity: 0.6; font-size: 0.78rem; }
  .extras .extra-hint { margin: 0 0 0.5rem 1.55rem; }

  .fit-warning { color: var(--ui-danger-text); font-size: 0.85rem; margin: 0.75rem 0 0; line-height: 1.45; }
  .fit-warning.tight { color: #ebcb8b; }
  .fit-warning.spill { color: #88c0d0; }

  /* ── Download queue ────────────────────────────────────────────────── */
  .queue-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.2rem; }
  .queue-row {
    display: flex; align-items: center; gap: 0.6rem;
    padding: 0.4rem 0.55rem; border-radius: 6px; font-size: 0.85rem;
  }
  .queue-row.active { background: rgba(94, 129, 172, 0.18); }
  .queue-state {
    font-size: 0.7rem; padding: 0.1rem 0.45rem; border-radius: 10px;
    background: rgba(216, 222, 233, 0.12); min-width: 5.5rem; text-align: center;
  }
  .queue-state.active { background: rgba(94, 129, 172, 0.35); color: #cfe0f5; }
  .queue-state.done { background: rgba(163, 190, 140, 0.2); color: #a3be8c; }
  .queue-state.failed { background: rgba(191, 97, 106, 0.2); color: #bf616a; }
  .queue-label { flex: 1; }
  .queue-size { opacity: 0.7; white-space: nowrap; }
  .queue-error { color: #bf616a; font-size: 0.75rem; padding: 0 0.55rem 0.4rem 6.7rem; }
  .queue-extras-title {
    margin: 0.9rem 0 0.4rem; font-size: 0.75rem; opacity: 0.6;
    text-transform: uppercase; letter-spacing: 0.04em;
  }

  /* Deliberately the same shape as .queue-row: adding an extra moves the row
     from this list into the one above, and matching them makes that read as
     a move rather than as one thing vanishing and another appearing. */
  .extra-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.2rem; }
  .extra-row {
    display: flex; align-items: center; gap: 0.6rem;
    padding: 0.4rem 0.55rem; border-radius: 6px; font-size: 0.85rem;
    background: rgba(216, 222, 233, 0.04);
    flex-wrap: wrap; row-gap: 0.3rem;
  }
  .extra-name { font-weight: 500; flex: 0 0 auto; }
  .extra-note { opacity: 0.6; flex: 1 1 12rem; min-width: 0; }
  .extra-size { opacity: 0.7; white-space: nowrap; flex: 0 0 auto; }

  /* ── models.yml choices ─────────────────────────────────────────────── */
  .upgrade-card { border: 1px solid #a3be8c; }
  .cleanup-list { list-style: none; margin: 0.75rem 0; padding: 0; display: flex; flex-direction: column; gap: 0.3rem; font-size: 0.8rem; }
  .cleanup-list code { word-break: break-all; }
  .get-model > summary { cursor: pointer; color: #eceff4; font-size: 0.9rem; user-select: none; }
  .link-row { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; margin: 0.75rem 0 0.5rem; }
  .text-input { flex: 1 1 14rem; min-width: 0; width: auto; }
</style>
