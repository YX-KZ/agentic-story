<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import FileContextMenu from "$lib/components/FileContextMenu.svelte";
  import { fileManagerName, nativePath } from "$lib/osPath";
  import {
    getStories,
    getCharacters,
    getStory,
    getCharacter,
    writeTextFile,
    readTextFile,
    readDescriptionMap,
    listModels,
    loadModel,
    isModelLoadCancelled,
    unloadModel,
    getLlmStatus,
    loadVlmForAnalysis,
    swapToTextLlm,
    startAnalysis,
    getAnalysisProgress,
    loadClipModel,
    getClipStatus,
    buildMediaIndex,
    debugPrepareHybridIndex,
    debugLabelPool,
    debugReadSearchLabels,
    debugWriteSearchLabels,
    type SearchLabelSet,
    type DescriptionIndexReport,
    type DirEntry,
    type ServerStatus,
    type StoryIndexEntry,
    type CharacterIndexEntry,
    type Story,
    type Character,
    type StoryMedia,
    type CharacterImage,
    type ClipSearchResult,
  } from "$lib/bridge";
  import {
    planMedia,
    searchCandidates,
    createMediaPlannerTrace,
    type MediaPlannerOptions,
    type MediaPlannerResult,
    type MediaPlannerTrace,
    type MediaPlannerPhase,
    type ScoredEvaluation,
  } from "$lib/mediaPlanner";
  import {
    selectOutfit,
    findOutfitItem,
    resolveOutfitFolder,
    outfitCount,
    seriesStates,
    type OutfitSelectionResult,
  } from "$lib/outfitSelector";

  // --- Picker state ---
  let stories = $state<StoryIndexEntry[]>([]);
  let characters = $state<CharacterIndexEntry[]>([]);
  let selectedStoryId = $state<string | null>(null);
  let selectedCharacterIds = $state<string[]>([]);

  // --- Loaded data ---
  let storyData = $state<Story | null>(null);
  let characterData = $state<Character[]>([]);
  let allMedia = $state<(StoryMedia | CharacterImage & { media_type: string })[]>([]);
  /**
   * Sidecar text per media path, read on demand (lazy descriptions: the
   * story/character payloads carry only `description_path`).
   */
  let descriptionByPath = $state<Record<string, string>>({});

  // --- CLIP / index status ---
  let clipLoaded = $state(false);
  let indexing = $state(false);
  let indexedImageCount = $state(0);
  let statusMessage = $state("");

  // --- LLM model state ---
  let availableModels = $state<DirEntry[]>([]);
  let llmStatus = $state<ServerStatus | null>(null);
  let llmLoading = $state(false);

  // --- Tag modifier fields ---
  let tagMediaNot = $state("");
  let tagMediaFrom = $state<string>("all");
  let tagBeat = $state("");
  let tagMediaType = $state<string>("any");
  let tagThreshold = $state(0);

  // --- Outfit picker state ---
  // The outfit picker scopes the search to a specific (character, outfit, index)
  // triple. It uses the same `selectOutfit` and folder-resolution helpers the
  // engine uses, so the tester stays in lockstep with runtime behavior by
  // construction (no parallel implementation).
  let outfitCharId = $state<string>("");           // selected character id, "" = none
  let outfitId = $state<string>("");               // selected outfit id, "" = none
  let outfitIndex = $state<number>(1);             // 1-based; resets to 1 on outfit change
  let outfitPrompt = $state("");                   // for testing selectOutfit()
  let outfitSelectionResult = $state<OutfitSelectionResult | null>(null);
  let outfitTesting = $state(false);

  // --- Search state ---
  let searchQuery = $state("");
  let searching = $state(false);
  let searchGeneration = $state(0);

  // --- Progress / timing ---
  let currentPhase = $state<MediaPlannerPhase | null>(null);
  let searchStartTime = $state(0);
  let elapsedMs = $state(0);
  let elapsedInterval = $state<ReturnType<typeof setInterval> | null>(null);

  const PHASE_LABELS: Record<MediaPlannerPhase, string> = {
    clip_search: "CLIP Search",
    description_read: "Reading sidecars",
    blocker_prompt: "Building Blocker",
    blocker_inference: "Blocker Inference",
    blocker_parse: "Parsing Blocker",
    ranker_prompt: "Building Ranker",
    ranker_inference: "Ranker Inference",
    ranker_parse: "Parsing Ranker",
    scoring: "Scoring",
    done: "Done",
  };

  const PHASE_ORDER: MediaPlannerPhase[] = [
    "clip_search",
    "blocker_prompt",
    "blocker_inference",
    "blocker_parse",
    "ranker_prompt",
    "ranker_inference",
    "ranker_parse",
    "scoring",
    "done",
  ];

  function startElapsedTimer() {
    searchStartTime = performance.now();
    elapsedMs = 0;
    elapsedInterval = setInterval(() => {
      elapsedMs = performance.now() - searchStartTime;
    }, 50);
  }

  function stopElapsedTimer() {
    if (elapsedInterval) {
      clearInterval(elapsedInterval);
      elapsedInterval = null;
    }
  }

  // --- Results ---
  let result = $state<MediaPlannerResult | null>(null);
  let trace = $state<MediaPlannerTrace | null>(null);
  let selectedIndex = $state(0);

  /** Select the CLIP result row for a ranker-trace filename. */
  function selectRowFor(filename: string): void {
    const idx = clipResults.findIndex((c) => c.filename === filename);
    if (idx >= 0) selectedIndex = idx;
  }
  let imageLoadStates = $state<Record<string, boolean>>({});
  let searchId = $state(0); // bumped each search to force fresh <img> elements

  // --- Progressive results (populated as pipeline stages complete) ---
  let progressiveClipResults = $state<ClipSearchResult[]>([]);
  let blockedFilenames = $state<Set<string>>(new Set());
  let hasNegativeTerms = $state(false);
  let progressiveEvaluations = $state<ScoredEvaluation[] | null>(null);

  // --- Hybrid A/B (DEV BUILDS ONLY — never ships) ---
  // Each search runs twice on the same index: A = hybrid (image search fused
  // with description vectors — the shipped default), B = image search only.
  // The active tab's run drives the grid and the detail panels.
  const AB_AVAILABLE = import.meta.env.DEV;
  type AbTab = "A" | "B";
  const HYBRID_TAB: AbTab = "A";
  const IMAGE_TAB: AbTab = "B";
  const AB_TABS: [AbTab, string][] = [
    [HYBRID_TAB, "Hybrid (image + descriptions)"],
    [IMAGE_TAB, "Image search only"],
  ];
  interface AbRun {
    trace: MediaPlannerTrace | null;
    result: MediaPlannerResult | null;
    clipResults: ClipSearchResult[];
    blocked: Set<string>;
    evaluations: ScoredEvaluation[] | null;
    done: boolean;
    error: string | null;
    ms: number;
    /** The search as the LLM passes saw it — the live slider re-search
     *  repeats it with new strengths. */
    searchQuery: string;
    searchOptions: MediaPlannerOptions | null;
    /** Candidate order the LLM passes ran on, for the Move column. */
    baseOrder: string[];
    /** Description-side strength behind the current `clipResults`. */
    textWeight: number | null;
  }
  const emptyRun = (): AbRun => ({
    trace: null, result: null, clipResults: [], blocked: new Set(), evaluations: null, done: false, error: null, ms: 0,
    searchQuery: "", searchOptions: null, baseOrder: [], textWeight: null,
  });
  let abEnabled = $state(AB_AVAILABLE);
  let activeTab = $state<AbTab>(HYBRID_TAB);
  let abRuns = $state<Record<AbTab, AbRun>>({ A: emptyRun(), B: emptyRun() });
  let hybridPrep = $state<DescriptionIndexReport | null>(null);
  // media_not strength sliders (dev only) — start at the shipped strengths
  // (IMAGE_NEGATIVE_WEIGHT / TEXT_NEGATIVE_WEIGHT in media_index.rs).
  let negImageWeight = $state(0.3);
  let negTextWeight = $state(0.3);
  // Description weight in the hybrid fusion (shipped: TEXT_RRF_WEIGHT = 5).
  let rrfWeight = $state(5);
  let hybridPrepStatus = $state("");

  /** Paths in the two candidate lists, for the comparison summary. */
  let abComparison = $derived.by(() => {
    const hybridRun = abRuns[HYBRID_TAB];
    const imageRun = abRuns[IMAGE_TAB];
    if (!hybridRun.done || !imageRun.done) return null;
    const hybridPaths = hybridRun.clipResults.map((c) => c.path);
    const imagePaths = new Set(imageRun.clipResults.map((c) => c.path));
    const shared = hybridPaths.filter((p) => imagePaths.has(p)).length;
    const newInHybrid = new Set(hybridPaths.filter((p) => !imagePaths.has(p)));
    const samePick = (hybridRun.result?.path ?? null) === (imageRun.result?.path ?? null);
    return { shared, total: Math.max(hybridPaths.length, imagePaths.size), newInHybrid, samePick };
  });

  /** Copy a run into the displayed state (grid + detail panels). The
   *  selection jumps to the run's pick (or the first candidate) when asked,
   *  or stays on the same photo wherever it moved ("keep"); otherwise it is
   *  left alone. */
  function showRun(tab: AbTab, selection: "reset" | "keep" | "none" = "reset") {
    const run = abRuns[tab];
    const selectedPath = clipResults[selectedIndex]?.path ?? null;
    progressiveClipResults = run.clipResults;
    blockedFilenames = run.blocked;
    progressiveEvaluations = run.evaluations;
    trace = run.trace;
    result = run.result;
    if (selection === "reset") {
      const winnerIdx = run.result?.path ? run.clipResults.findIndex((c) => c.path === run.result!.path) : -1;
      selectedIndex = winnerIdx >= 0 ? winnerIdx : 0;
    } else if (selection === "keep") {
      const idx = selectedPath ? run.clipResults.findIndex((c) => c.path === selectedPath) : -1;
      selectedIndex = idx >= 0 ? idx : 0;
    }
  }

  function selectTab(tab: AbTab) {
    activeTab = tab;
    showRun(tab);
  }

  /** Update one run; mirror it to the display when it is the active tab. */
  function patchRun(tab: AbTab, patch: Partial<AbRun>, selection?: "reset" | "keep" | "none") {
    abRuns[tab] = { ...abRuns[tab], ...patch };
    if (activeTab === tab) {
      showRun(tab, selection ?? ("clipResults" in patch || "result" in patch ? "reset" : "none"));
    }
  }

  // --- Live media_not strength (dev only) ---
  // Moving a strength slider after a search re-runs only the vector search
  // (same query, scope and media_not, new strengths) for every finished
  // tab. The LLM passes are not repeated: the pick, BLOCKED marks and ranker
  // scores stay those of the original search.
  let liveTimer: ReturnType<typeof setTimeout> | null = null;
  let liveGeneration = 0;
  let liveStatus = $state("");

  function scheduleLiveSearch() {
    if (!AB_AVAILABLE) return;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = setTimeout(() => void liveSearch(), 150);
  }

  async function liveSearch() {
    if (searching) return;
    const gen = ++liveGeneration;
    const tabs = AB_TABS.map(([tab]) => tab).filter((tab) => abRuns[tab].done && !abRuns[tab].error);
    if (tabs.length === 0) return;
    const imageWeight = negImageWeight;
    const textWeight = negTextWeight;
    const fusionWeight = rrfWeight;
    liveStatus = "Re-ranking…";
    try {
      for (const tab of tabs) {
        const run = abRuns[tab];
        const hasNegative = !!run.searchOptions?.negative;
        const results = await searchCandidates(run.searchQuery, {
          ...run.searchOptions,
          negativeWeight: hasNegative ? imageWeight : undefined,
          textNegativeWeight: hasNegative ? textWeight : undefined,
          textRrfWeight: fusionWeight,
        });
        if (gen !== liveGeneration || searching) return;
        patchRun(tab, { clipResults: results, textWeight: hasNegative ? textWeight : null }, "keep");
      }
      liveStatus = `Re-ranked: not strength image ${imageWeight.toFixed(1)} · descriptions ${textWeight.toFixed(1)} · description weight ×${fusionWeight.toFixed(1)} (LLM pick not re-run)`;
    } catch (err) {
      if (gen === liveGeneration) liveStatus = `Re-rank failed: ${err}`;
    }
  }

  // --- Label mode (DEV BUILDS ONLY — never ships) ---
  // Builds the labelled query set the retrieval bake-offs are scored on:
  // a search shows the union of the CLIP top-50 and the description top-50
  // (no LLM), the user ticks the correct photos, Save writes
  // userdata/search_eval/<scope>.json (never committed).
  const LABEL_POOL = 50;
  let labelMode = $state(false);
  let labelTicks = $state<Set<string>>(new Set());
  let labelSet = $state<SearchLabelSet | null>(null);
  let labelStatus = $state("");
  let labelSaving = $state(false);
  /** One file per search scope: the character, the story, or everything. */
  let labelSetName = $derived.by(() => {
    const raw = tagMediaFrom === "all" ? "all" : tagMediaFrom.replace(":", "_");
    return raw.replace(/[^A-Za-z0-9_.-]/g, "_");
  });
  /** Saved entry for the current query + media_not, if any. */
  let labelSaved = $derived(
    labelSet?.queries.find(
      (q) => q.query === searchQuery.trim() && (q.negative ?? "") === tagMediaNot.trim()
    ) ?? null
  );

  async function loadLabelSet() {
    try {
      labelSet = await debugReadSearchLabels(labelSetName);
      labelStatus = labelSet ? `${labelSet.queries.length} labelled queries in ${labelSetName}.json` : "No labels yet for this scope";
    } catch (err) {
      labelSet = null;
      labelStatus = `Cannot read labels: ${err}`;
    }
  }

  $effect(() => {
    if (AB_AVAILABLE && labelMode) {
      labelSetName; // re-read when the scope changes
      void loadLabelSet();
    }
  });

  /** A saved path is content-root-relative; the pool's paths are absolute. */
  function sameLabelPath(abs: string, saved: string): boolean {
    return abs === saved || abs.endsWith("/" + saved);
  }

  async function runLabelSearch() {
    const gen = ++searchGeneration;
    searching = true;
    liveGeneration++;
    liveStatus = "";
    abRuns = { A: emptyRun(), B: emptyRun() };
    imageLoadStates = {};
    searchId++;
    trace = null;
    result = null;
    progressiveClipResults = [];
    blockedFilenames = new Set();
    progressiveEvaluations = null;
    currentPhase = null;
    try {
      const pool = await debugLabelPool(searchQuery.trim(), resolveAllowedFolders(), LABEL_POOL);
      if (gen !== searchGeneration) return;
      progressiveClipResults = pool;
      selectedIndex = 0;
      sortLabelPool();
      // Preload the ticks already saved for this query.
      const saved = labelSaved;
      labelTicks = new Set(
        saved ? pool.filter((c) => saved.correct.some((s) => sameLabelPath(c.path, s))).map((c) => c.path) : []
      );
      labelStatus = `${pool.length} candidates (CLIP top ${LABEL_POOL} ∪ description top ${LABEL_POOL})${saved ? ` · ${labelTicks.size} saved ticks` : ""}`;
    } catch (err) {
      if (gen === searchGeneration) labelStatus = `Label pool failed: ${err}`;
    } finally {
      if (gen === searchGeneration) searching = false;
    }
  }

  /** Pool order: what the search thinks is right floats to the top so the
   *  correct ones are found early. "clip" = image score, "desc" =
   *  description score, "fused" = the shipped hybrid order (RRF of both). */
  type LabelSort = "clip" | "desc" | "fused";
  let labelSort = $state<LabelSort>("clip");

  function sortLabelPool() {
    const rrf = (rank?: number) => (rank ? 1 / (60 + rank) : 0);
    const key = (c: ClipSearchResult): number => {
      switch (labelSort) {
        case "clip":
          return c.similarity;
        case "desc":
          return c.text_similarity ?? -1;
        case "fused":
          return c.fused_score ?? rrf(c.clip_rank) + rrfWeight * rrf(c.text_rank);
      }
    };
    const selectedPath = clipResults[selectedIndex]?.path ?? null;
    progressiveClipResults = [...progressiveClipResults].sort((a, b) => key(b) - key(a));
    const idx = selectedPath ? progressiveClipResults.findIndex((c) => c.path === selectedPath) : -1;
    selectedIndex = idx >= 0 ? idx : 0;
  }

  function toggleLabelTick(path: string) {
    const next = new Set(labelTicks);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    labelTicks = next;
  }

  async function saveLabels() {
    const query = searchQuery.trim();
    if (!query || progressiveClipResults.length === 0) return;
    const negative = tagMediaNot.trim() || undefined;
    const entry = {
      query,
      negative,
      correct: progressiveClipResults.filter((c) => labelTicks.has(c.path)).map((c) => c.path),
      pool: progressiveClipResults.map((c) => c.path),
    };
    const others = (labelSet?.queries ?? []).filter(
      (q) => !(q.query === query && (q.negative ?? "") === (negative ?? ""))
    );
    const set: SearchLabelSet = {
      version: 1,
      scope: resolveAllowedFolders() ?? [],
      queries: [...others, entry],
    };
    labelSaving = true;
    try {
      const path = await debugWriteSearchLabels(labelSetName, set);
      await loadLabelSet();
      labelStatus = `Saved "${query}" (${entry.correct.length} correct of ${entry.pool.length}) → ${path}`;
    } catch (err) {
      labelStatus = `Save failed: ${err}`;
    } finally {
      labelSaving = false;
    }
  }

  /** Re-run a saved query in label mode (click in the saved list). */
  function openSavedLabel(query: string, negative?: string) {
    searchQuery = query;
    tagMediaNot = negative ?? "";
    void runLabelSearch();
  }

  // --- Scratch describe (DEV BUILDS ONLY) ---
  // Prompt and model experiments over the loaded folders (the current scope,
  // or the story plus every selected character): results go to
  // userdata/search_eval/scratch_<time>/, real sidecars untouched; scored
  // with `media_scale -- embedbake … --sidecars <that folder>`.
  let describeRunning = $state(false);
  let describeStatus = $state("");

  function describeFolders(): string[] {
    const scoped = resolveAllowedFolders();
    if (scoped && scoped.length > 0) return scoped;
    const all: string[] = [];
    if (storyData) all.push(storyData.path);
    for (const c of characterData) all.push(c.path);
    return all;
  }

  async function runScratchDescribe() {
    const folders = describeFolders();
    if (folders.length === 0 || describeRunning) return;
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    const outputRoot = `scratch_${stamp}`;
    describeRunning = true;
    describeStatus = "Loading VLM…";
    try {
      const vlmRes = await loadVlmForAnalysis();
      if (!vlmRes.success || !vlmRes.port) {
        describeStatus = `VLM load failed: ${vlmRes.error ?? "unknown"}`;
        return;
      }
      let done!: (v: { failed: number }) => void;
      const finished = new Promise<{ failed: number }>((r) => (done = r));
      const unlisten = await listen<{ is_running: boolean; current: number; total: number; failed: number }>(
        "analysis_progress",
        (e) => {
          describeStatus = `Describing ${e.payload.current} / ${e.payload.total}…`;
          if (!e.payload.is_running) {
            unlisten();
            done({ failed: e.payload.failed });
          }
        }
      );
      try {
        await startAnalysis({ folders }, vlmRes.port, undefined, false, outputRoot);
      } catch (err) {
        unlisten();
        describeStatus = `Start failed: ${err}`;
        return;
      }
      const r = await finished;
      describeStatus = `Done → userdata/search_eval/${outputRoot} (${r.failed} failed)`;
    } finally {
      describeRunning = false;
      await swapToTextLlm().catch(() => {});
      llmStatus = await getLlmStatus().catch(() => null);
    }
  }

  // --- Phase progress (depends on hasNegativeTerms) ---
  let activePhaseOrder = $derived(
    hasNegativeTerms
      ? PHASE_ORDER
      : PHASE_ORDER.filter((p) => !p.startsWith("blocker_"))
  );

  let phaseProgress = $derived(() => {
    if (!currentPhase) return 0;
    const idx = activePhaseOrder.indexOf(currentPhase);
    if (idx === -1) return 0;
    return ((idx + 1) / activePhaseOrder.length) * 100;
  });

  // --- Description editor ---
  let editingDescription = $state(false);
  let editDescriptionText = $state("");
  let editDescriptionSaving = $state(false);
  let vlmRegenerating = $state(false);
  let vlmConfirmOverwrite = $state(false);
  let vlmRegenerateStatus = $state("");

  // --- Tag options collapsible ---
  let showTagOptions = $state(false);

  // --- Derived ---
  let clipResults = $derived(progressiveClipResults.length > 0 ? progressiveClipResults : (trace?.clipResults ?? []));
  let showNegativeColumns = $derived(
    clipResults.some((clip) =>
      typeof clip.negative_similarity === "number" || typeof clip.negative_penalty === "number"
    )
  );
  // Ranking moves on differences between photos, not on the raw negative score,
  // so the table shows each photo against the average of the candidates shown.
  let negativeAverages = $derived.by(() => {
    const mean = (values: (number | null | undefined)[]) => {
      const nums = values.filter((v): v is number => typeof v === "number");
      return nums.length > 0 ? nums.reduce((sum, v) => sum + v, 0) / nums.length : 0;
    };
    return {
      neg: mean(clipResults.map((clip) => clip.negative_similarity)),
      penalty: mean(clipResults.map((clip) => clip.negative_penalty)),
      textNeg: mean(clipResults.map((clip) => clip.text_negative_similarity)),
    };
  });
  let showHybridColumns = $derived(clipResults.some((clip) => clip.fused_score != null));
  let showTextNegativeColumns = $derived(clipResults.some((clip) => clip.text_negative_similarity != null));
  /** Description-side strength behind the shown results (for Desc pen Δ). */
  let shownTextWeight = $derived(abRuns[activeTab].textWeight ?? 0.3);
  /** Each path's rank in the order the LLM passes ran on (Move column). */
  let baseRankByPath = $derived(new Map(abRuns[activeTab].baseOrder.map((path, i) => [path, i])));

  /** Rank change since the LLM passes: ↑ moved up, ↓ moved down. */
  function rankMove(path: string, index: number): { label: string; dir: "up" | "down" | "same" | "new" } {
    const base = baseRankByPath.get(path);
    if (base === undefined) return baseRankByPath.size > 0 ? { label: "new", dir: "new" } : { label: "", dir: "same" };
    if (base > index) return { label: `↑${base - index}`, dir: "up" };
    if (base < index) return { label: `↓${index - base}`, dir: "down" };
    return { label: "·", dir: "same" };
  }
  let selectedClipResult = $derived(clipResults[selectedIndex] ?? null);
  let selectedMediaItem = $derived(
    selectedClipResult
      ? allMedia.find((m) => m.filename === selectedClipResult.filename) ?? null
      : null
  );
  let selectedDescription = $derived(
    selectedMediaItem ? descriptionByPath[selectedMediaItem.path] ?? null : null
  );
  // Fetch the selected item's sidecar once; "" marks a file without one.
  $effect(() => {
    const item = selectedMediaItem;
    if (!item || descriptionByPath[item.path] !== undefined) return;
    if (!item.description_path) {
      descriptionByPath[item.path] = "";
      return;
    }
    const path = item.path;
    readDescriptionMap([path]).then((m) => {
      descriptionByPath[path] = m.get(path) ?? "";
    });
  });
  let selectedEvaluation = $derived(
    selectedClipResult && trace?.evaluations
      ? trace.evaluations.find(
          (e) => e.evaluation.path === selectedClipResult.path
        ) ?? null
      : null
  );

  // --- Folder options for media_from dropdown ---
  let folderOptions = $derived.by(() => {
    const opts: { value: string; label: string }[] = [
      { value: "all", label: "All folders" },
    ];
    if (storyData) {
      opts.push({ value: `story:${storyData.id}`, label: `Story: ${storyData.metadata.title ?? storyData.id}` });
    }
    for (const c of characterData) {
      opts.push({ value: `char:${c.id}`, label: `Character: ${c.definition.name}` });
    }
    return opts;
  });

  onMount(() => {
    (async () => {
      try {
        [stories, characters, availableModels, llmStatus] = await Promise.all([
          getStories(),
          getCharacters(),
          listModels(),
          getLlmStatus(),
        ]);
        const status = await getClipStatus();
        clipLoaded = status.loaded;
      } catch (err) {
        statusMessage = `Init error: ${err}`;
      }
    })();

    return () => {
      stopElapsedTimer();
    };
  });

  // --- Story selection ---
  async function onStorySelected(id: string | null) {
    if (!id) {
      storyData = null;
      allMedia = [];
      result = null;
      trace = null;
      progressiveClipResults = [];
      blockedFilenames = new Set();
      progressiveEvaluations = null;
      indexedImageCount = 0;
      return;
    }

    statusMessage = "Loading story...";
    try {
      storyData = await getStory(id);
      await rebuildMedia();
      await ensureClipAndIndex();
    } catch (err) {
      statusMessage = `Error loading story: ${err}`;
    }
  }

  // --- Character selection ---
  function toggleCharacter(id: string) {
    if (selectedCharacterIds.includes(id)) {
      selectedCharacterIds = selectedCharacterIds.filter((c) => c !== id);
    } else {
      selectedCharacterIds = [...selectedCharacterIds, id];
    }
    onCharactersChanged();
  }

  async function onCharactersChanged() {
    try {
      characterData = await Promise.all(
        selectedCharacterIds.map((id) => getCharacter(id))
      );
      await rebuildMedia();
      if (storyData) await ensureClipAndIndex();
    } catch (err) {
      statusMessage = `Error loading characters: ${err}`;
    }
  }

  async function onModelSelected(modelPath: string | null) {
    if (llmLoading) return;
    llmLoading = true;
    try {
      if (!modelPath) {
        await unloadModel();
        llmStatus = await getLlmStatus();
        statusMessage = "LLM unloaded";
      } else {
        statusMessage = "Loading LLM model...";
        const res = await loadModel({ model_path: modelPath });
        if (res.error) {
          statusMessage = `Model load failed: ${res.error}`;
        } else {
          statusMessage = `Loaded: ${res.model_name}`;
        }
        llmStatus = await getLlmStatus();
      }
    } catch (err) {
      statusMessage = isModelLoadCancelled(err) ? "Cancelled" : `Model error: ${err}`;
      llmStatus = await getLlmStatus().catch(() => null);
    } finally {
      llmLoading = false;
    }
  }

  async function rebuildMedia() {
    const media: typeof allMedia = [];
    if (storyData) {
      media.push(...storyData.media);
    }
    for (const c of characterData) {
      for (const img of c.images) {
        media.push({ ...img, media_type: "Image" as const });
      }
    }
    allMedia = media;
  }

  async function ensureClipAndIndex() {
    if (!clipLoaded) {
      statusMessage = "Loading CLIP model...";
      try {
        await loadClipModel();
        clipLoaded = true;
      } catch (err) {
        statusMessage = `CLIP load failed: ${err}`;
        return;
      }
    }

    indexing = true;
    statusMessage = "Building media index...";
    try {
      const charPaths = characterData.map((c) => c.path);
      await buildMediaIndex(storyData!.path, charPaths.length > 0 ? charPaths : undefined);
      const imageCount = allMedia.filter((m) => m.media_type === "Image").length;
      indexedImageCount = imageCount;
      statusMessage = `Ready — ${imageCount} images indexed`;
    } catch (err) {
      statusMessage = `Index build failed: ${err}`;
    } finally {
      indexing = false;
    }
  }

  // --- Outfit-aware helpers ---

  /** Lookup the loaded character record for the outfit picker. */
  function getOutfitCharacter(): Character | null {
    if (!outfitCharId) return null;
    return characterData.find((c) => c.id === outfitCharId) ?? null;
  }

  /**
   * Compute the absolute folder path for the currently picked outfit + index.
   * Returns null when no outfit is picked or the resolution fails.
   */
  function getOutfitFolderAbs(): string | null {
    const char = getOutfitCharacter();
    if (!char || !outfitId) return null;
    const item = findOutfitItem(char.definition.outfit, outfitId);
    if (!item) return null;
    const count = outfitCount(item);
    const clamped = Math.max(1, Math.min(count, outfitIndex));
    const rel = resolveOutfitFolder(item, clamped);
    return `${char.path}/${rel}`;
  }

  // --- Resolve allowed folders from tag modifiers ---
  function resolveAllowedFolders(): string[] | undefined {
    const folders: string[] = [];

    // Outfit folder takes priority — same ordering as resolveAllowedFolders
    // in StoryPlayer (most specific first).
    const outfitFolder = getOutfitFolderAbs();
    if (outfitFolder) folders.push(outfitFolder);

    if (tagMediaFrom === "all") {
      return folders.length > 0 ? folders : undefined;
    }

    if (tagMediaFrom.startsWith("story:") && storyData) {
      folders.push(storyData.path);
      return folders;
    }
    if (tagMediaFrom.startsWith("char:")) {
      const charId = tagMediaFrom.slice(5);
      const char = characterData.find((c) => c.id === charId);
      if (char) {
        folders.push(char.path);
        return folders;
      }
    }
    return folders.length > 0 ? folders : undefined;
  }

  // --- Outfit picker actions ---
  async function runOutfitSelector() {
    const char = getOutfitCharacter();
    if (!char || !outfitPrompt.trim()) return;
    outfitTesting = true;
    try {
      outfitSelectionResult = await selectOutfit(outfitPrompt.trim(), char.definition.outfit);
      // Apply the picked outfit to the live filter so the user can see the
      // resulting folder restriction immediately.
      if (outfitSelectionResult.outfitId) {
        outfitId = outfitSelectionResult.outfitId;
        outfitIndex = 1;
      }
    } finally {
      outfitTesting = false;
    }
  }

  function adjustOutfitIndex(delta: number) {
    const char = getOutfitCharacter();
    if (!char || !outfitId) return;
    const item = findOutfitItem(char.definition.outfit, outfitId);
    if (!item) return;
    const count = outfitCount(item);
    outfitIndex = Math.max(1, Math.min(count, outfitIndex + delta));
  }

  function onOutfitCharChanged() {
    outfitId = "";
    outfitIndex = 1;
    outfitSelectionResult = null;
  }

  function onOutfitIdChanged() {
    outfitIndex = 1;
    outfitSelectionResult = null;
  }

  // Derived: the active outfit item + count for UI rendering.
  let outfitItem = $derived.by(() => {
    const char = getOutfitCharacter();
    if (!char || !outfitId) return null;
    return findOutfitItem(char.definition.outfit, outfitId);
  });
  let outfitTierCount = $derived(outfitItem ? outfitCount(outfitItem) : 1);
  let outfitIsSeries = $derived(!!outfitItem && seriesStates(outfitItem).length > 0);
  let outfitFolderAbs = $derived.by(() => getOutfitFolderAbs());

  // --- Search ---
  /**
   * One planner run (CLIP search → LLM blocker/ranker) written into `tab`'s
   * run. `hybrid` undefined = the shipped search, which is always hybrid (A/B off).
   */
  async function runOne(tab: AbTab, hybrid: boolean | undefined, gen: number) {
    // Build options matching StoryPlayer's call pattern. No candidate list:
    // the planner reads the sidecars of its CLIP top-k itself (lazy
    // descriptions), exactly as in play.
    const negative = tagMediaNot.trim() || undefined;
    const exclude = negative
      ? negative.split(",").map((t) => t.trim()).filter((t) => t.length > 0)
      : undefined;

    // Track whether we have negative terms (for conditional blocker UI)
    hasNegativeTerms = (exclude?.length ?? 0) > 0;

    const newTrace = createMediaPlannerTrace((phase) => {
      if (gen === searchGeneration) {
        currentPhase = phase;
      }
    });

    // Dev-only tuning sliders; release builds ignore these anyway.
    const negativeWeight = AB_AVAILABLE && negative ? negImageWeight : undefined;
    const textNegativeWeight = AB_AVAILABLE && negative ? negTextWeight : undefined;
    const searchOptions: MediaPlannerOptions = {
      negative,
      allowedFolders: resolveAllowedFolders(),
      hybrid,
      negativeWeight,
      textNegativeWeight,
      textRrfWeight: AB_AVAILABLE ? rrfWeight : undefined,
    };
    const query = searchQuery;

    // Progressive callback: show CLIP results immediately
    newTrace.onClipResults = (results) => {
      if (gen !== searchGeneration) return;
      patchRun(tab, {
        clipResults: results,
        blocked: new Set(),
        evaluations: null,
        trace: newTrace,
        searchQuery: query,
        searchOptions,
        baseOrder: results.map((c) => c.path),
        textWeight: textNegativeWeight ?? null,
      });
    };

    // Progressive callback: grey out blocked images
    newTrace.onBlockerDone = (blocked) => {
      if (gen !== searchGeneration) return;
      patchRun(tab, { blocked, trace: newTrace });
    };

    // Progressive callback: update evaluations after ranker
    newTrace.onRankerDone = (scoredEvals) => {
      if (gen !== searchGeneration) return;
      patchRun(tab, { evaluations: scoredEvals, trace: newTrace });
    };

    const started = performance.now();
    try {
      const newResult = await planMedia(query, {
        ...searchOptions,
        exclude,
        sceneContext: tagBeat.trim() || undefined,
        trace: newTrace,
      });
      if (gen === searchGeneration) {
        patchRun(tab, { result: newResult, trace: newTrace, done: true, ms: performance.now() - started });
      }
    } catch (err) {
      if (gen === searchGeneration) {
        patchRun(tab, { done: true, error: String(err), ms: performance.now() - started });
        statusMessage = `Search error (${tab}): ${err}`;
      }
    }
  }

  async function doSearch() {
    if (!searchQuery.trim() || !storyData || indexing) return;
    if (AB_AVAILABLE && labelMode) {
      await runLabelSearch();
      return;
    }

    const gen = ++searchGeneration;
    searching = true;
    liveGeneration++;
    liveStatus = "";
    abRuns = { A: emptyRun(), B: emptyRun() };
    imageLoadStates = {};
    searchId++;
    showRun(activeTab);
    startElapsedTimer();
    currentPhase = null;

    try {
      if (abEnabled) {
        // Make sure every indexed photo has a description vector (cheap after
        // the first time: only new or edited descriptions are embedded).
        hybridPrepStatus = "Preparing description vectors for hybrid…";
        try {
          hybridPrep = await debugPrepareHybridIndex();
          hybridPrepStatus = "";
        } catch (err) {
          hybridPrepStatus = `Hybrid prep failed: ${err}`;
        }
        if (gen !== searchGeneration) return;
        await runOne(HYBRID_TAB, true, gen);
        if (gen !== searchGeneration) return;
        await runOne(IMAGE_TAB, false, gen);
      } else {
        activeTab = HYBRID_TAB;
        await runOne(HYBRID_TAB, undefined, gen);
      }
    } finally {
      if (gen === searchGeneration) {
        searching = false;
        stopElapsedTimer();
        currentPhase = "done";
      }
    }
  }

  function cancelSearch() {
    searchGeneration++;
    searching = false;
    stopElapsedTimer();
    currentPhase = null;
    progressiveClipResults = [];
    blockedFilenames = new Set();
    progressiveEvaluations = null;
    liveGeneration++;
    liveStatus = "";
    abRuns = { A: emptyRun(), B: emptyRun() };
  }

  /** Derive the .txt sidecar path from an image path (replace extension with .txt). */
  function descriptionPathFor(imagePath: string): string {
    const dot = imagePath.lastIndexOf(".");
    return (dot >= 0 ? imagePath.slice(0, dot) : imagePath) + ".txt";
  }

  function openDescriptionEditor() {
    editDescriptionText = selectedDescription ?? "";
    vlmConfirmOverwrite = false;
    vlmRegenerating = false;
    vlmRegenerateStatus = "";
    editingDescription = true;
  }

  async function saveDescription() {
    if (!selectedClipResult?.path) return;
    const descPath = selectedMediaItem?.description_path ?? descriptionPathFor(selectedClipResult.path);
    editDescriptionSaving = true;
    try {
      await writeTextFile(descPath, editDescriptionText);
      // Update local state so the UI reflects the change immediately
      const idx = allMedia.findIndex((m) => m.filename === selectedClipResult!.filename);
      if (idx >= 0) {
        allMedia[idx] = { ...allMedia[idx], description_path: descPath };
        allMedia = allMedia; // trigger reactivity
      }
      descriptionByPath[selectedClipResult.path] = editDescriptionText;
      editingDescription = false;
    } catch (err) {
      statusMessage = `Save failed: ${err}`;
    } finally {
      editDescriptionSaving = false;
    }
  }

  async function regenerateWithVlm() {
    if (!selectedClipResult?.path) return;
    // Capture values upfront — derived state may shift across awaits
    const capturedFilename = selectedClipResult.filename;
    vlmRegenerating = true;
    vlmConfirmOverwrite = false;
    vlmRegenerateStatus = "Loading VLM...";

    try {
      // 1. Load VLM
      const vlmRes = await loadVlmForAnalysis();
      if (!vlmRes.success || !vlmRes.port) {
        vlmRegenerateStatus = `VLM load failed: ${vlmRes.error ?? "unknown"}`;
        vlmRegenerating = false;
        return;
      }

      // 2. Listen for completion BEFORE starting analysis to avoid race
      vlmRegenerateStatus = "Analyzing image...";
      const imagePath = selectedClipResult.path;
      const descPath = selectedMediaItem?.description_path ?? descriptionPathFor(imagePath);

      // Set up listener BEFORE starting analysis to avoid missing the completion event
      let resolveAnalysis: (v: { failed: boolean; error?: string }) => void;
      const analysisPromise = new Promise<{ failed: boolean; error?: string }>((r) => { resolveAnalysis = r; });

      // The pipeline reports the sidecar path it wrote (`photo.jpg.txt` when
      // another media file shares the stem), so prefer it over the derived name.
      let writtenPath: string | null = null;
      const unlistenAnalysis = await listen<{ is_running: boolean; failed: number; last_written: string | null; last_error: string | null }>(
        "analysis_progress",
        (event) => {
          console.log("[VLM analysis_progress]", event.payload);
          if (event.payload.last_written) writtenPath = event.payload.last_written;
          if (!event.payload.is_running) {
            unlistenAnalysis();
            if (event.payload.failed > 0) {
              const error = event.payload.last_error ?? "VLM analysis failed";
              console.error("[VLM analysis failed]", error);
              resolveAnalysis({ failed: true, error });
            } else {
              resolveAnalysis({ failed: false });
            }
          }
        },
      );

      try {
        await startAnalysis({ filePaths: [imagePath] }, vlmRes.port!, undefined, true);
      } catch (err) {
        unlistenAnalysis();
        vlmRegenerateStatus = `Analysis start failed: ${err}`;
        vlmRegenerating = false;
        await swapToTextLlm().catch(() => {});
        llmStatus = await getLlmStatus().catch(() => null);
        return;
      }

      const analysisResult = await analysisPromise;

      if (analysisResult.failed) {
        vlmRegenerateStatus = `Analysis failed: ${analysisResult.error}`;
        vlmRegenerating = false;
        await swapToTextLlm().catch(() => {});
        llmStatus = await getLlmStatus().catch(() => null);
        return;
      }

      // 4. Read the new description
      vlmRegenerateStatus = "Reading result...";
      const newDesc = await readTextFile(writtenPath ?? descPath);
      editDescriptionText = newDesc;

      // Update local state
      const idx = allMedia.findIndex((m) => m.filename === capturedFilename);
      if (idx >= 0) {
        allMedia[idx] = { ...allMedia[idx], description_path: writtenPath ?? descPath };
        allMedia = allMedia;
      }
      descriptionByPath[imagePath] = newDesc;

      vlmRegenerateStatus = "Done — review the new description below";

      // 5. Swap back to text LLM
      await swapToTextLlm().catch(() => {});
      llmStatus = await getLlmStatus().catch(() => null);
    } catch (err) {
      if (isModelLoadCancelled(err)) {
        vlmRegenerateStatus = "Cancelled";
        llmStatus = await getLlmStatus().catch(() => null);
        return;
      }
      vlmRegenerateStatus = `Error: ${err}`;
      // Try to swap back even on error
      await swapToTextLlm().catch(() => {});
      llmStatus = await getLlmStatus().catch(() => null);
    } finally {
      vlmRegenerating = false;
    }
  }

  function onImageLoad(filename: string) {
    imageLoadStates[filename] = true;
  }

  /** Append searchId to force the browser to create a fresh <img> and fire onload. */
  function thumbSrc(path: string): string {
    return convertFileSrc(path) + `?v=${searchId}`;
  }

  function signed(n: number): string {
    const fixed = Math.abs(n).toFixed(3);
    return n > 0 ? `+${fixed}` : n < 0 ? `−${fixed}` : ` ${fixed}`;
  }

  function formatSimilarity(n: number): string {
    const scaled = Math.round(Math.abs(n) * 1000);
    return n < 0 ? `-${scaled}` : `${scaled}`;
  }

  let copyInkFeedback = $state("");

  function generateInkScript(): string {
    const lines: string[] = [];
    // media_from: only "story" is a portable literal. A character/outfit source
    // is scoped by the speaking character + active outfit in a real story
    // (controlled elsewhere), so we deliberately emit no media_from for it —
    // emitting a display name/slug here would silently fail to resolve.
    if (tagMediaFrom.startsWith("story:")) {
      lines.push("# media_from: story");
    }
    if (tagMediaNot.trim()) {
      lines.push(`# media_not: ${tagMediaNot.trim()}`);
    }
    if (tagMediaType !== "any") {
      lines.push(`# media_type: ${tagMediaType}`);
    }
    if (tagThreshold > 0) {
      lines.push(`# media_threshold: ${tagThreshold.toFixed(2)}`);
    }
    // Sticky # media: tag (equivalent to ~ media("…")) — the idiom used in stories.
    lines.push(`# media: ${searchQuery.trim()}`);
    // Scene context feeds media selection via the beat, same as the game.
    if (tagBeat.trim()) {
      lines.push(`# beat: ${tagBeat.trim()}`);
    }
    return lines.join("\n");
  }

  async function copyInkScript() {
    const script = generateInkScript();
    try {
      await navigator.clipboard.writeText(script);
      copyInkFeedback = "Copied!";
      setTimeout(() => { copyInkFeedback = ""; }, 2000);
    } catch {
      copyInkFeedback = "Copy failed";
      setTimeout(() => { copyInkFeedback = ""; }, 2000);
    }
  }

  // --- Reveal a media file in the OS file manager (Finder / Explorer) ---
  const revealLabel = `Show in ${fileManagerName()}`;

  async function revealInOS(path: string | null | undefined) {
    if (!path) return;
    try {
      await revealItemInDir(path);
    } catch (err) {
      console.warn("[media-tester] reveal failed:", err);
      statusMessage = `Could not show ${nativePath(path)}: ${err}`;
    }
  }

  // Right-click on a photo: our own menu (show the file, copy its path) in
  // place of the webview's, whose "Copy image link" gives an app-internal
  // address that opens nowhere else.
  let fileMenu = $state<{ path: string; x: number; y: number } | null>(null);

  function openFileMenu(event: MouseEvent, path: string) {
    event.preventDefault();
    fileMenu = { path, x: event.clientX, y: event.clientY };
  }

  // --- Column resizing (media-tester UI only; no shared logic) ---
  const MIN_COL_PX = 140;
  let columnsEl: HTMLDivElement | undefined = $state();
  let colFr = $state({ left: 1.5, mid: 1, right: 1.5 });
  let resizingBoundary = $state<"left" | "right" | null>(null);
  let columnsStyle = $derived(
    `grid-template-columns: minmax(0, ${colFr.left}fr) 12px minmax(0, ${colFr.mid}fr) 12px minmax(0, ${colFr.right}fr);`
  );

  function startColResize(e: PointerEvent, boundary: "left" | "right") {
    e.preventDefault();
    if (!columnsEl) return;
    const left = columnsEl.querySelector(".left-column") as HTMLElement | null;
    const mid = columnsEl.querySelector(".middle-column") as HTMLElement | null;
    const right = columnsEl.querySelector(".right-column") as HTMLElement | null;
    if (!left || !mid || !right) return;

    const wL = left.getBoundingClientRect().width;
    const wM = mid.getBoundingClientRect().width;
    const wR = right.getBoundingClientRect().width;
    const totalPx = wL + wM + wR;
    const totalFr = colFr.left + colFr.mid + colFr.right;
    if (totalPx <= 0) return;
    const startX = e.clientX;
    const toFr = (px: number) => (px / totalPx) * totalFr;

    resizingBoundary = boundary;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      const delta = ev.clientX - startX;
      if (boundary === "left") {
        const sum = wL + wM;
        const nL = Math.max(MIN_COL_PX, Math.min(sum - MIN_COL_PX, wL + delta));
        colFr = { left: toFr(nL), mid: toFr(sum - nL), right: colFr.right };
      } else {
        const sum = wM + wR;
        const nM = Math.max(MIN_COL_PX, Math.min(sum - MIN_COL_PX, wM + delta));
        colFr = { left: colFr.left, mid: toFr(nM), right: toFr(sum - nM) };
      }
    };
    const onUp = () => {
      resizingBoundary = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function blockedColor(blocked: boolean): string {
    return blocked ? "#bf616a" : "#a3be8c";
  }

  function positiveMatchColor(score: number | null): string {
    if (score === null) return "#4c566a";
    if (score >= 0.75) return "#a3be8c";
    if (score >= 0.45) return "#ebcb8b";
    return "#bf616a";
  }
</script>

<div class="media-tester">
  <!-- Top Bar -->
  <header class="top-bar">
    <button class="back-button" onclick={() => goto('/')}>Back</button>

    <div class="picker-group">
      <label>
        <span class="picker-label">Story</span>
        <select
          value={selectedStoryId ?? ""}
          onchange={(e) => {
            const val = e.currentTarget.value || null;
            selectedStoryId = val;
            onStorySelected(val);
          }}
        >
          <option value="">Select a story...</option>
          {#each stories as story}
            <option value={story.id}>
              {story.title ?? story.id} ({story.media_count} media)
            </option>
          {/each}
        </select>
      </label>
    </div>

    <div class="picker-group">
      <label>
        <span class="picker-label">Characters</span>
        <select
          onchange={(e) => {
            const val = e.currentTarget.value;
            if (val && !selectedCharacterIds.includes(val)) {
              toggleCharacter(val);
            }
            e.currentTarget.value = "";
          }}
        >
          <option value="">
            {selectedCharacterIds.length === 0 ? "Add characters..." : `${selectedCharacterIds.length} selected`}
          </option>
          {#each characters as char}
            <option value={char.id} disabled={selectedCharacterIds.includes(char.id)}>
              {char.name} {selectedCharacterIds.includes(char.id) ? "✓" : ""}
            </option>
          {/each}
        </select>
      </label>
      {#if selectedCharacterIds.length > 0}
        <div class="selected-tags">
          {#each selectedCharacterIds as id}
            <span class="selected-tag">
              {characters.find((c) => c.id === id)?.name ?? id}
              <button class="tag-remove" onclick={() => toggleCharacter(id)}>×</button>
            </span>
          {/each}
        </div>
      {/if}
    </div>

    <div class="picker-group">
      <label>
        <span class="picker-label">LLM</span>
        <select
          disabled={llmLoading}
          value={llmStatus?.model_path ?? ""}
          onchange={(e) => {
            const val = e.currentTarget.value || null;
            onModelSelected(val);
          }}
        >
          <option value="">
            {llmLoading ? "Loading..." : "No model"}
          </option>
          {#each availableModels.filter((m) => m.name.endsWith(".gguf")) as model}
            <option value={model.path}>{model.name}</option>
          {/each}
        </select>
      </label>
    </div>

    <div class="status-area">
      <span class="status-dot" class:status-green={clipLoaded} class:status-red={!clipLoaded}></span>
      <span class="status-text">{statusMessage || (clipLoaded ? "CLIP ready" : "CLIP not loaded")}</span>
      {#if indexing}
        <span class="spinner-small"></span>
      {/if}
    </div>
  </header>

  <!-- Three Column Layout (drag the gutters between panels to resize) -->
  <div class="columns" bind:this={columnsEl} style={columnsStyle}>
    <!-- Left: Full Preview -->
    <div class="left-column">
      {#if selectedClipResult}
        <img
          src={convertFileSrc(selectedClipResult.path)}
          alt={selectedClipResult.filename}
          class="preview-image"
          oncontextmenu={(e) => openFileMenu(e, selectedClipResult!.path)}
        />
        <div class="preview-overlay">
          {#if AB_AVAILABLE && labelMode}
            <!-- Label mode: mark the previewed photo without leaving the preview. -->
            <label class="label-correct">
              <input
                type="checkbox"
                checked={labelTicks.has(selectedClipResult.path)}
                onchange={() => toggleLabelTick(selectedClipResult!.path)}
              />
              Correct for "{searchQuery.trim()}"
            </label>
          {/if}
          <div class="sidecar-text">
            <div class="sidecar-header">
              <strong>Sidecar description:</strong>
              {#if selectedClipResult}
                <button class="edit-icon" onclick={openDescriptionEditor} title="Edit description">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
                    <path d="m15 5 4 4"/>
                  </svg>
                </button>
              {/if}
            </div>
            {#if selectedDescription}
              <p>{selectedDescription}</p>
            {:else}
              <p class="muted">No description</p>
            {/if}
          </div>
          {#if selectedEvaluation}
            <div class="evaluation-summary">
              <strong>LLM evaluation:</strong>
              <span class="confidence">clip: {selectedEvaluation.clipSimilarity.toFixed(2)}</span>
              <span
                class="hard-reject"
                style="color: {blockedColor(selectedEvaluation.evaluation.blocked)}"
              >
                {selectedEvaluation.evaluation.blocked ? "BLOCKED" : "ALLOWED"}
              </span>
              <div class="check-row">
                <span
                  class="check-dot"
                  style="background: {positiveMatchColor(selectedEvaluation.evaluation.positive_match)}"
                  title="positive_match: {selectedEvaluation.evaluation.positive_match ?? '—'}"
                >P</span>
                <span
                  class="check-dot"
                  style="background: {blockedColor(selectedEvaluation.evaluation.blocked)}"
                  title="blocked: {selectedEvaluation.evaluation.blocked}"
                >B</span>
                <span
                  class="check-dot"
                  style="background: {selectedEvaluation.selected ? '#88c0d0' : '#4c566a'}"
                  title="selected by planner: {selectedEvaluation.selected}"
                >S</span>
              </div>
              {#if selectedEvaluation.evaluation.block_reasons.length > 0}
                <div class="pick-reasoning">
                  <strong>Block reasons:</strong> {selectedEvaluation.evaluation.block_reasons.join(", ")}
                </div>
              {/if}
              {#if selectedEvaluation.evaluation.block_evidence.length > 0}
                <div class="pick-reasoning">
                  <strong>Evidence:</strong> {selectedEvaluation.evaluation.block_evidence.join(" | ")}
                </div>
              {/if}
              {#if selectedEvaluation.evaluation.blocker_notes}
                <div class="pick-reasoning">
                  <strong>Blocker:</strong> {selectedEvaluation.evaluation.blocker_notes}
                </div>
              {/if}
              {#if selectedEvaluation.evaluation.ranker_notes}
                <div class="pick-reasoning">
                  <strong>Ranker:</strong> {selectedEvaluation.evaluation.ranker_notes}
                </div>
              {/if}
            </div>
          {/if}
          {#if result?.reasoning && selectedClipResult?.filename === result.filename}
            <div class="pick-reasoning">
              <strong>Pick reasoning:</strong> {result.reasoning}
            </div>
          {/if}
        </div>
      {:else}
        <div class="empty-state">
          <p>Select a story and search for images</p>
        </div>
      {/if}
    </div>

    <!-- Resizer: left | middle -->
    <div
      class="col-resizer"
      class:dragging={resizingBoundary === "left"}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize left and middle panels"
      onpointerdown={(e) => startColResize(e, "left")}
    ></div>

    <!-- Middle: Grid + Search -->
    <div class="middle-column">
      {#if AB_AVAILABLE && labelMode}
        <!-- DEV-ONLY label mode: never ships (import.meta.env.DEV). -->
        <div class="label-bar">
          <div class="label-row">
            <span class="label-title">Label mode</span>
            <span class="label-status">{labelStatus}</span>
            <label class="label-sort" title="Order of the pool: image score, description score, or the shipped hybrid order (RRF of both)">
              sort
              <select bind:value={labelSort} onchange={sortLabelPool}>
                <option value="clip">image score</option>
                <option value="desc">description score</option>
                <option value="fused">hybrid order</option>
              </select>
            </label>
            <button
              class="label-save"
              onclick={saveLabels}
              disabled={labelSaving || searching || progressiveClipResults.length === 0 || !searchQuery.trim()}
              title="Write this query's ticks (and the pool shown) to userdata/search_eval/{labelSetName}.json"
            >
              {labelSaving ? "Saving…" : `Save ${labelTicks.size} correct`}
            </button>
          </div>
          {#if labelSet && labelSet.queries.length > 0}
            <div class="label-saved">
              {#each labelSet.queries as q}
                <button
                  class="label-chip"
                  class:label-chip-active={labelSaved === q}
                  title={`${q.correct.length} correct of ${q.pool.length} shown — click to reopen`}
                  onclick={() => openSavedLabel(q.query, q.negative)}
                >
                  {q.query}{q.negative ? ` − ${q.negative}` : ""} · {q.correct.length}
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
      {#if AB_AVAILABLE && abEnabled && !labelMode}
        <!-- DEV-ONLY hybrid A/B: never ships (import.meta.env.DEV). -->
        <div class="ab-bar">
          <div class="ab-tabs" role="tablist">
            {#each AB_TABS as [tab, label]}
              {@const run = abRuns[tab]}
              <button
                role="tab"
                class="ab-tab"
                class:ab-tab-active={activeTab === tab}
                aria-selected={activeTab === tab}
                onclick={() => selectTab(tab)}
              >
                <span class="ab-tab-title">{tab} · {label}</span>
                <span class="ab-tab-meta">
                  {#if run.error}error
                  {:else if run.done}{run.result?.filename ?? "no pick"} · {(run.ms / 1000).toFixed(1)} s
                  {:else if searching}running…
                  {:else}—{/if}
                </span>
              </button>
            {/each}
          </div>
          <div class="ab-summary">
            {#if hybridPrepStatus}
              {hybridPrepStatus}
            {:else if abComparison}
              {abComparison.shared} of {abComparison.total} candidates shared ·
              {abComparison.newInHybrid.size} new in hybrid ·
              {abComparison.samePick ? "same pick" : "DIFFERENT pick"}
            {:else if hybridPrep}
              Description vectors: {hybridPrep.with_description_vectors} of {hybridPrep.photos} photos
              {#if hybridPrep.without_description > 0}({hybridPrep.without_description} without a description){/if}
            {/if}
          </div>
        </div>
      {/if}
      {#if AB_AVAILABLE && labelMode}
        <!-- Label mode: a file list (the pool is ~100 photos — thumbnails
             were unreadable). The checkbox marks a photo correct; clicking
             the name only previews it on the left. -->
        <div class="label-list">
          {#each clipResults as clip, i}
            <div class="label-row" class:label-row-selected={i === selectedIndex} class:label-row-ticked={labelTicks.has(clip.path)}>
              <input
                type="checkbox"
                checked={labelTicks.has(clip.path)}
                onchange={() => toggleLabelTick(clip.path)}
                title="Correct for this query"
              />
              <span class="label-rank">{i + 1}</span>
              <button class="label-name" onclick={() => (selectedIndex = i)} title={clip.path}>{clip.filename}</button>
              <span class="label-ranks" title="Image score · description score; rank in image search · rank in description search (— = outside that side's top 50)">
                {formatSimilarity(clip.similarity)} · {clip.text_similarity != null ? clip.text_similarity.toFixed(2) : "—"}
                &nbsp; img {clip.clip_rank ?? "—"} · desc {clip.text_rank ?? "—"}
              </span>
            </div>
          {/each}
          {#if clipResults.length === 0 && !searching}
            <p class="muted">Enter a query to build its pool</p>
          {/if}
        </div>
      {:else}
      <div class="thumbnail-grid">
        {#each clipResults as clip, i}
          {@const isBlocked = blockedFilenames.has(clip.filename)}
          {@const rankerScore = progressiveEvaluations?.find(
            (e) => e.evaluation.filename === clip.filename
          )}
          <button
            class="thumbnail"
            class:thumbnail-picked={result?.filename === clip.filename}
            class:thumbnail-selected={i === selectedIndex}
            class:thumbnail-blocked={isBlocked}
            onclick={() => (selectedIndex = i)}
            oncontextmenu={(e) => openFileMenu(e, clip.path)}
          >
            {#if !imageLoadStates[clip.filename]}
              <div class="spinner-overlay">
                <div class="spinner"></div>
              </div>
            {/if}
            <img
              src={thumbSrc(clip.path)}
              alt={clip.filename}
              onload={() => onImageLoad(clip.filename)}
              onerror={() => onImageLoad(clip.filename)}
            />
            <span class="score-badge">
              {formatSimilarity(clip.similarity)}
            </span>
            <span class="rank-badge">{i + 1}</span>
            {#if AB_AVAILABLE && ((abEnabled && activeTab === HYBRID_TAB) || labelMode || clip.negative_similarity != null)}
              <!-- Dev-only: where hybrid found it and how strongly the
                   media_not term hits this photo (image / description). -->
              <span class="ab-rank-badge" title="Rank in image search / description search (— = outside the pool); similarity to the media_not term on each side">
                {#if (abEnabled && activeTab === HYBRID_TAB) || labelMode}img {clip.clip_rank ?? "—"} · desc {clip.text_rank ?? "—"}{/if}
                {#if clip.negative_similarity != null}
                  <br />not img {clip.negative_similarity.toFixed(3)}{#if clip.text_negative_similarity != null} · desc {clip.text_negative_similarity.toFixed(3)}{/if}
                {/if}
              </span>
            {/if}
            {#if AB_AVAILABLE && abEnabled && activeTab === HYBRID_TAB}
              {#if abComparison?.newInHybrid.has(clip.path)}
                <span class="ab-new-badge" title="Not in image-search-only's candidates">NEW</span>
              {/if}
            {/if}
            {#if isBlocked}
              <div class="blocked-overlay">
                <span class="blocked-label">BLOCKED</span>
              </div>
            {/if}
          </button>
        {/each}
        {#if clipResults.length === 0 && !searching}
          <div class="grid-empty">
            <p class="muted">{storyData ? "Enter a search query" : "Select a story first"}</p>
          </div>
        {/if}
      </div>
      {/if}

      <!-- Tag Options (collapsible) -->
      <button class="tag-toggle" onclick={() => (showTagOptions = !showTagOptions)}>
        {showTagOptions ? "Hide" : "Show"} tag options
      </button>

      {#if showTagOptions}
        <div class="tag-fields">
          <!-- Outfit picker — shares selectOutfit() and the outfit folder
               resolver with the engine. Shown above other filters because
               outfit selection is the most specific scoping. -->
          <fieldset class="outfit-picker">
            <legend>Outfit (uses runtime selectOutfit + planMedia)</legend>
            <div class="outfit-row">
              <label>
                <span>character</span>
                <select
                  bind:value={outfitCharId}
                  onchange={onOutfitCharChanged}
                  disabled={searching || outfitTesting}
                >
                  <option value="">— none —</option>
                  {#each characterData as c}
                    {#if c.definition.outfit?.items && c.definition.outfit.items.length > 0}
                      <option value={c.id}>{c.definition.name}</option>
                    {/if}
                  {/each}
                </select>
              </label>
              <label>
                <span>outfit</span>
                <select
                  bind:value={outfitId}
                  onchange={onOutfitIdChanged}
                  disabled={!outfitCharId || searching || outfitTesting}
                >
                  <option value="">— none —</option>
                  {#each (getOutfitCharacter()?.definition.outfit?.items ?? []) as item}
                    <option value={item.id}>
                      {item.id}{seriesStates(item).length ? ` (series: ${seriesStates(item).length})` : ""}
                    </option>
                  {/each}
                </select>
              </label>
              {#if outfitIsSeries}
                <label class="series-controls">
                  <span>index ({outfitIndex}/{outfitTierCount})</span>
                  <div class="series-buttons">
                    <button
                      type="button"
                      onclick={() => adjustOutfitIndex(-1)}
                      disabled={outfitIndex <= 1 || searching}
                    >−</button>
                    <button
                      type="button"
                      onclick={() => adjustOutfitIndex(+1)}
                      disabled={outfitIndex >= outfitTierCount || searching}
                    >+</button>
                  </div>
                </label>
              {/if}
            </div>
            <div class="outfit-row">
              <label class="outfit-prompt-label">
                <span>outfit prompt (test selectOutfit)</span>
                <input
                  type="text"
                  bind:value={outfitPrompt}
                  placeholder='e.g. "something formal worn to a wedding"'
                  disabled={!outfitCharId || searching || outfitTesting}
                />
              </label>
              <button
                type="button"
                onclick={runOutfitSelector}
                disabled={!outfitCharId || !outfitPrompt.trim() || outfitTesting}
              >
                {outfitTesting ? "Selecting…" : "Pick outfit"}
              </button>
            </div>
            {#if outfitSelectionResult}
              <p class="muted small">
                {outfitSelectionResult.outfitId
                  ? `Selected: ${outfitSelectionResult.outfitId}${outfitSelectionResult.fallback ? " (fallback)" : ""}`
                  : "No outfit selected."}
                — {outfitSelectionResult.reasoning}
              </p>
            {/if}
            {#if outfitFolderAbs}
              <p class="muted small">Active folder: <code>{outfitFolderAbs}</code></p>
            {/if}
          </fieldset>
          <label>
            <span>media_from</span>
            <select bind:value={tagMediaFrom} disabled={searching}>
              {#each folderOptions as opt}
                <option value={opt.value}>{opt.label}</option>
              {/each}
            </select>
          </label>
          <label>
            <span>media_not</span>
            <input
              type="text"
              bind:value={tagMediaNot}
              placeholder="negative terms, comma-separated"
              disabled={searching}
            />
          </label>
          {#if AB_AVAILABLE}
            <!-- DEV-ONLY: tune the media_not penalty strength per side.
                 After a search, moving a slider re-ranks live (vector search
                 only — the LLM pick is not re-run). -->
            <label class="neg-slider" title="Image side: score = similarity − strength × similarity to the media_not term (shipped: 0.3). Re-ranks the last search live.">
              <span>not strength · image {negImageWeight.toFixed(1)}</span>
              <input type="range" min="0" max="3" step="0.1" bind:value={negImageWeight} oninput={scheduleLiveSearch} disabled={searching} />
            </label>
            <label class="neg-slider" title="Description side (hybrid): same penalty on the description vectors (shipped: 0.3). Re-ranks the last search live.">
              <span>not strength · descriptions {negTextWeight.toFixed(1)}</span>
              <input type="range" min="0" max="3" step="0.1" bind:value={negTextWeight} oninput={scheduleLiveSearch} disabled={searching} />
            </label>
            <label class="neg-slider" title="Hybrid fusion: how much the description ranking counts against the image ranking (shipped: ×5, measured on the labelled sets). Re-ranks the last search live.">
              <span>description weight ×{rrfWeight.toFixed(1)}</span>
              <input type="range" min="0" max="10" step="0.5" bind:value={rrfWeight} oninput={scheduleLiveSearch} disabled={searching} />
            </label>
            {#if liveStatus}
              <p class="neg-live-status">{liveStatus}</p>
            {/if}
          {/if}
          <label>
            <span>beat (scene context)</span>
            <input
              type="text"
              bind:value={tagBeat}
              placeholder="scene description for LLM"
              disabled={searching}
            />
          </label>
          <label>
            <span>media_type</span>
            <select bind:value={tagMediaType} disabled={searching}>
              <option value="any">any</option>
              <option value="photo">photo</option>
              <option value="video">video</option>
            </select>
          </label>
          <label>
            <span>threshold: {Math.round(tagThreshold * 1000)}</span>
            <input
              type="range"
              min="0"
              max="500"
              step="5"
              value={Math.round(tagThreshold * 1000)}
              oninput={(e) => { tagThreshold = parseInt(e.currentTarget.value) / 1000; }}
              disabled={searching}
            />
          </label>
        </div>
      {/if}

      <!-- Search Bar -->
      <div class="search-bar">
        <input
          type="text"
          bind:value={searchQuery}
          placeholder="Search for images..."
          disabled={searching || !storyData || indexing}
          onkeydown={(e) => { if (e.key === "Enter") doSearch(); }}
        />
        {#if AB_AVAILABLE}
          <label class="ab-toggle" title="Dev builds only: run every search twice — hybrid (A) and image search only (B)">
            <input type="checkbox" bind:checked={abEnabled} disabled={searching || labelMode} />
            A/B
          </label>
          <label class="ab-toggle" title="Dev builds only: label mode — a search shows the CLIP top 50 ∪ description top 50 with no LLM; click photos to mark them correct, then Save. Builds userdata/search_eval/<scope>.json for the retrieval bake-offs.">
            <input type="checkbox" bind:checked={labelMode} disabled={searching} />
            Label
          </label>
          <button
            class="scratch-btn"
            onclick={runScratchDescribe}
            disabled={describeRunning || searching || indexing || !storyData}
            title="Dev builds only: describe the loaded folders with the current VLM prompt into userdata/search_eval/scratch_<time>/ — real sidecars untouched. Score with media_scale embedbake --sidecars."
          >
            {describeRunning ? "Describing…" : "Scratch describe"}
          </button>
          {#if describeStatus}<span class="scratch-status">{describeStatus}</span>{/if}
        {/if}
        {#if searching}
          <button class="cancel-button" onclick={cancelSearch}>Cancel</button>
        {:else}
          <button
            class="send-button"
            onclick={doSearch}
            disabled={!searchQuery.trim() || !storyData || indexing}
          >
            Search
          </button>
        {/if}
      </div>

      <!-- Copy Ink Script -->
      {#if result && searchQuery.trim()}
        <div class="copy-ink-row">
          <div class="copy-ink-actions">
            <button class="copy-ink-btn" onclick={copyInkScript}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect width="14" height="14" x="8" y="8" rx="2" ry="2"/>
                <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>
              </svg>
              Copy Ink script
            </button>
            <!-- Reserved slot: feedback sits below the button so the script never shifts. -->
            <span class="copy-feedback">{copyInkFeedback}</span>
          </div>
          <pre class="ink-preview">{generateInkScript()}</pre>
        </div>
      {/if}

      <!-- Progress Bar -->
      {#if searching || currentPhase === "done"}
        <div class="progress-container">
          <div class="progress-bar">
            <div
              class="progress-fill"
              class:progress-done={currentPhase === "done"}
              style="width: {phaseProgress()}%"
            ></div>
          </div>
          <div class="progress-info">
            <span class="progress-phase">
              {#if currentPhase && currentPhase !== "done"}
                {PHASE_LABELS[currentPhase]}...
              {:else if currentPhase === "done"}
                Done
              {:else}
                Starting...
              {/if}
            </span>
            <span class="progress-time">{(elapsedMs / 1000).toFixed(1)}s</span>
          </div>
          {#if currentPhase === "done" && trace?.phases}
            <div class="phase-breakdown">
              {#each trace.phases as p}
                <span class="phase-chip" title="{p.durationMs.toFixed(0)}ms">
                  {PHASE_LABELS[p.phase]} {p.durationMs.toFixed(0)}ms
                </span>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <!-- Resizer: middle | right -->
    <div
      class="col-resizer"
      class:dragging={resizingBoundary === "right"}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize middle and right panels"
      onpointerdown={(e) => startColResize(e, "right")}
    ></div>

    <!-- Right: Debug Panel -->
    <div class="right-column">
      {#if result}
        <div class="debug-section">
          <h3>Search: "{searchQuery}"</h3>
          {#if trace?.totalMs}
            <div class="timing-summary">
              <span class="timing-total">{(trace.totalMs / 1000).toFixed(2)}s total</span>
              {#each trace.phases as p}
                <span class="timing-phase">
                  {PHASE_LABELS[p.phase]}: {p.durationMs >= 1000 ? (p.durationMs / 1000).toFixed(2) + "s" : p.durationMs.toFixed(0) + "ms"}
                </span>
              {/each}
            </div>
          {/if}
          <p>
            Source: <strong>{result.source}</strong>
            {#if result.filename}
              — picked: <strong>{result.filename}</strong>
              (confidence: {result.confidence.toFixed(2)})
            {:else}
              — no match
            {/if}
          </p>
          {#if result.reasoning}
            <p class="reasoning">{result.reasoning}</p>
          {/if}
          {#if tagThreshold > 0 && result.confidence < tagThreshold}
            <p class="threshold-warning">
              Below threshold ({Math.round(result.confidence * 1000)} &lt; {Math.round(tagThreshold * 1000)})
            </p>
          {/if}
        </div>

        <details class="debug-section" open>
          <summary>CLIP Results ({clipResults.length})</summary>
          <table class="clip-table">
            <thead>
              <tr>
                <th>#</th>
                {#if baseRankByPath.size > 0}
                  <th title="Rank change since the LLM passes ran (strength sliders re-rank live): ↑ moved up, ↓ moved down, new = was not in the list">Move</th>
                {/if}
                <th>Filename</th>
                {#if showHybridColumns}
                  <th title="Reciprocal-rank fusion score that orders the hybrid list (higher = earlier)">Fused</th>
                  <th title="Rank in image search · rank in description search (— = outside the top 30)">img · desc</th>
                {/if}
                <th title="Image score after the media_not penalty">Score</th>
                <th title="Image score before the media_not penalty">Raw</th>
                {#if showNegativeColumns}
                  <th title="Image side: similarity to the media_not terms minus the average of these candidates. + = more like the excluded terms than the others (pushed down); − = less (helped).">Neg Δ</th>
                  <th title="Image side: score this photo loses compared with an average candidate: strength × Neg Δ. This is what actually moves the ranking.">Penalty Δ</th>
                {/if}
                {#if showTextNegativeColumns}
                  <th title="Description side: similarity of the description to the media_not terms minus the average of these candidates">Desc Δ</th>
                  <th title="Description side: description strength × Desc Δ — what it loses in the description ranking compared with an average candidate">Desc pen Δ</th>
                {/if}
              </tr>
            </thead>
            <tbody>
              {#each clipResults as clip, i}
                <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
                <tr
                  class:row-picked={result.filename === clip.filename}
                  role="button"
                  tabindex="0"
                  onclick={() => (selectedIndex = i)}
                  onkeydown={(e) => e.key === "Enter" && (selectedIndex = i)}
                >
                  <td>{i + 1}</td>
                  {#if baseRankByPath.size > 0}
                    {@const move = rankMove(clip.path, i)}
                    <td class:neg-delta-down={move.dir === "up"} class:neg-delta-up={move.dir === "down" || move.dir === "new"}>{move.label}</td>
                  {/if}
                  <td class="filename-cell">
                    <button
                      type="button"
                      class="filename-link"
                      title={revealLabel}
                      onclick={(e) => { e.stopPropagation(); revealInOS(clip.path); }}
                      oncontextmenu={(e) => openFileMenu(e, clip.path)}
                    >{clip.filename}</button>
                  </td>
                  {#if showHybridColumns}
                    <td>{clip.fused_score != null ? clip.fused_score.toFixed(4) : "—"}</td>
                    <td>{clip.clip_rank ?? "—"} · {clip.text_rank ?? "—"}</td>
                  {/if}
                  <td>{clip.similarity.toFixed(3)}</td>
                  <td>{clip.raw_similarity?.toFixed(3) ?? "—"}</td>
                  {#if showNegativeColumns}
                    <td class:neg-delta-up={(clip.negative_similarity ?? 0) > negativeAverages.neg} class:neg-delta-down={(clip.negative_similarity ?? 0) < negativeAverages.neg}>
                      {clip.negative_similarity != null ? signed(clip.negative_similarity - negativeAverages.neg) : "—"}
                    </td>
                    <td class:neg-delta-up={(clip.negative_penalty ?? 0) > negativeAverages.penalty} class:neg-delta-down={(clip.negative_penalty ?? 0) < negativeAverages.penalty}>
                      {clip.negative_penalty != null ? signed(clip.negative_penalty - negativeAverages.penalty) : "—"}
                    </td>
                  {/if}
                  {#if showTextNegativeColumns}
                    {@const textDelta = clip.text_negative_similarity != null ? clip.text_negative_similarity - negativeAverages.textNeg : null}
                    <td class:neg-delta-up={(textDelta ?? 0) > 0} class:neg-delta-down={(textDelta ?? 0) < 0}>
                      {textDelta != null ? signed(textDelta) : "—"}
                    </td>
                    <td class:neg-delta-up={(textDelta ?? 0) > 0} class:neg-delta-down={(textDelta ?? 0) < 0}>
                      {textDelta != null ? signed(shownTextWeight * textDelta) : "—"}
                    </td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        </details>

        {#if trace?.evaluations}
          <details class="debug-section" open>
            <summary>LLM Evaluations ({trace.evaluations.length})</summary>
            <table class="eval-table">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Blocked</th>
                  <th>Why</th>
                  <th>Evidence</th>
                  <th>Pos</th>
                  <th>Clip</th>
                  <th>Pick</th>
                  <th>Blocker</th>
                  <th>Ranker</th>
                </tr>
              </thead>
              <tbody>
                {#each trace.evaluations as scored}
                  <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
                  <tr
                    class:row-picked={result.filename === scored.evaluation.filename}
                    role="button"
                    tabindex="0"
                    onclick={() => selectRowFor(scored.evaluation.filename)}
                    onkeydown={(e) => e.key === "Enter" && selectRowFor(scored.evaluation.filename)}
                  >
                    <td class="filename-cell">
                      <button
                        type="button"
                        class="filename-link"
                        title={revealLabel}
                        onclick={(e) => { e.stopPropagation(); revealInOS(scored.evaluation.path); }}
                        oncontextmenu={(e) => openFileMenu(e, scored.evaluation.path)}
                      >{scored.evaluation.filename}</button>
                    </td>
                    <td style="text-align: center; color: {blockedColor(scored.evaluation.blocked)}">
                      {scored.evaluation.blocked ? "Y" : "N"}
                    </td>
                    <td>{scored.evaluation.block_reasons.join(", ") || "—"}</td>
                    <td>{scored.evaluation.block_evidence.join(" | ") || "—"}</td>
                    <td style="color: {positiveMatchColor(scored.evaluation.positive_match)}">
                      {scored.evaluation.positive_match?.toFixed(2) ?? "—"}
                    </td>
                    <td>{scored.clipSimilarity.toFixed(3)}</td>
                    <td style="color: {scored.selected ? '#88c0d0' : scored.accepted ? '#a3be8c' : '#bf616a'}">
                      {scored.selected ? "LLM" : scored.accepted ? "OK" : "—"}
                    </td>
                    <td>{scored.evaluation.blocker_notes || (scored.evaluation.blocker_skipped ? "Skipped" : "—")}</td>
                    <td>{scored.evaluation.ranker_notes || (scored.evaluation.ranker_skipped ? "Skipped" : "—")}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </details>
        {/if}

        {#if trace?.blockerPrompt}
          <details class="debug-section">
            <summary>Blocker Prompt</summary>
            <pre class="debug-pre">{trace.blockerPrompt}</pre>
          </details>
        {/if}

        {#if trace?.blockerRawResponse}
          <details class="debug-section">
            <summary>Blocker Raw Response</summary>
            <pre class="debug-pre">{trace.blockerRawResponse}</pre>
          </details>
        {/if}

        {#if trace?.blockerParsed}
          <details class="debug-section">
            <summary>Blocker Parsed JSON</summary>
            <pre class="debug-pre">{JSON.stringify(trace.blockerParsed, null, 2)}</pre>
          </details>
        {/if}

        {#if trace?.rankerPrompt}
          <details class="debug-section">
            <summary>Ranker Prompt</summary>
            <pre class="debug-pre">{trace.rankerPrompt}</pre>
          </details>
        {/if}

        {#if trace?.rankerRawResponse}
          <details class="debug-section">
            <summary>Ranker Raw Response</summary>
            <pre class="debug-pre">{trace.rankerRawResponse}</pre>
          </details>
        {/if}

        {#if trace?.rankerParsed}
          <details class="debug-section">
            <summary>Ranker Parsed JSON</summary>
            <pre class="debug-pre">{JSON.stringify(trace.rankerParsed, null, 2)}</pre>
          </details>
        {/if}
      {:else}
        <div class="debug-empty">
          <p class="muted">Search results will appear here</p>
        </div>
      {/if}
    </div>
  </div>

  <!-- Description Editor Modal -->
  {#if editingDescription}
    <div class="modal-backdrop">
      <div class="modal">
        <div class="modal-header">
          <div>
            <h3>Edit Sidecar Description</h3>
            <p class="modal-filename">{selectedClipResult?.filename ?? ""}</p>
          </div>
          <button
            class="vlm-regenerate-btn"
            onclick={() => (vlmConfirmOverwrite = true)}
            disabled={vlmRegenerating || editDescriptionSaving}
            title="Re-analyze this image with the VLM"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
              <path d="M3 3v5h5"/>
              <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/>
              <path d="M16 16h5v5"/>
            </svg>
            Re-analyze with VLM
          </button>
        </div>

        {#if vlmConfirmOverwrite}
          <div class="vlm-confirm">
            <p>This will replace the current description with a fresh VLM analysis; the current text is kept beside the image as &lt;name&gt;.txt.pre-&lt;date&gt;. Continue?</p>
            <div class="vlm-confirm-actions">
              <button class="modal-cancel" onclick={() => (vlmConfirmOverwrite = false)}>No, keep it</button>
              <button class="vlm-confirm-yes" onclick={regenerateWithVlm}>Yes, re-analyze</button>
            </div>
          </div>
        {/if}

        {#if vlmRegenerateStatus}
          <div class="vlm-status" class:vlm-status-done={!vlmRegenerating}>
            {#if vlmRegenerating}<span class="spinner-small"></span>{/if}
            {vlmRegenerateStatus}
          </div>
        {/if}

        <textarea
          class="modal-textarea"
          bind:value={editDescriptionText}
          disabled={editDescriptionSaving || vlmRegenerating}
          onkeydown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveDescription();
            if (e.key === "Escape" && !editDescriptionSaving && !vlmRegenerating) editingDescription = false;
          }}
        ></textarea>
        <div class="modal-actions">
          <button class="modal-cancel" onclick={() => (editingDescription = false)} disabled={editDescriptionSaving || vlmRegenerating}>
            Cancel
          </button>
          <button class="modal-save" onclick={saveDescription} disabled={editDescriptionSaving || vlmRegenerating}>
            {editDescriptionSaving ? "Saving..." : "Save"}
          </button>
        </div>
        <p class="modal-hint">Cmd+Enter to save</p>
      </div>
    </div>
  {/if}

  {#if fileMenu}
    <FileContextMenu
      path={fileMenu.path}
      x={fileMenu.x}
      y={fileMenu.y}
      onClose={() => (fileMenu = null)}
      onNotice={(text) => (statusMessage = text)}
    />
  {/if}
</div>

<style>
  .media-tester {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: #2e3440;
    color: #eceff4;
  }

  /* Top Bar */
  .top-bar {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0.75rem 1rem;
    background: #3b4252;
    border-bottom: 1px solid #4c566a;
    flex-wrap: wrap;
  }

  .back-button {
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #d8dee9;
    padding: 0.4rem 0.8rem;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.85rem;
  }

  .back-button:hover {
    background: #4c566a;
    color: #eceff4;
  }

  .picker-group {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .picker-label {
    font-size: 0.8rem;
    color: #81a1c1;
    font-weight: 600;
  }

  .picker-group select {
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 0.35rem 0.5rem;
    border-radius: 4px;
    font-size: 0.85rem;
  }

  .selected-tags {
    display: flex;
    gap: 0.3rem;
    flex-wrap: wrap;
  }

  .selected-tag {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    background: #5e81ac;
    border: 1px solid #81a1c1;
    color: #eceff4;
    padding: 0.15rem 0.5rem;
    border-radius: 12px;
    font-size: 0.75rem;
  }

  .tag-remove {
    background: none;
    border: none;
    color: #d8dee9;
    cursor: pointer;
    padding: 0;
    font-size: 0.85rem;
    line-height: 1;
    opacity: 0.7;
  }

  .tag-remove:hover {
    opacity: 1;
    color: #eceff4;
  }

  .status-area {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.8rem;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .status-green { background: #a3be8c; }
  .status-red { background: #bf616a; }

  .status-text {
    color: #d8dee9;
  }

  /* Three Column Layout */
  .columns {
    display: grid;
    /* grid-template-columns is set inline (resizable); this is the fallback. */
    grid-template-columns: minmax(0, 1.5fr) 12px minmax(0, 1fr) 12px minmax(0, 1.5fr);
    gap: 0;
    flex: 1;
    min-height: 0;
    padding: 0.75rem;
  }

  /* Drag gutter between panels. 12px hit area (matches the old gap); the
     accent line only appears on hover/drag so the resting UI stays clean. */
  .col-resizer {
    position: relative;
    cursor: col-resize;
    z-index: 3;
    touch-action: none;
  }

  .col-resizer::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 2px;
    transform: translateX(-50%);
    border-radius: 1px;
    background: transparent;
    transition: background 0.12s ease;
  }

  .col-resizer:hover::before,
  .col-resizer.dragging::before {
    background: #5e81ac;
  }

  /* Left Column */
  .left-column {
    position: relative;
    background: #1a1d23;
    border-radius: 8px;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .preview-image {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .preview-overlay {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    background: linear-gradient(transparent, rgba(26, 29, 35, 0.95) 30%);
    padding: 2.5rem 1rem 1rem;
    max-height: 45%;
    overflow-y: auto;
  }

  .sidecar-text {
    font-size: 0.8rem;
    color: #d8dee9;
    margin-bottom: 0.5rem;
  }

  .sidecar-text p {
    margin: 0.25rem 0 0;
    white-space: pre-wrap;
  }

  .evaluation-summary {
    font-size: 0.8rem;
    margin-bottom: 0.4rem;
  }

  .confidence {
    color: #88c0d0;
    margin-left: 0.5rem;
  }

  .hard-reject {
    color: #bf616a;
    font-weight: 700;
    margin-left: 0.5rem;
  }

  .check-row {
    display: flex;
    gap: 3px;
    margin-top: 0.3rem;
  }

  .check-dot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 3px;
    font-size: 0.65rem;
    font-weight: 700;
    color: #eceff4;
  }

  .pick-reasoning {
    font-size: 0.8rem;
    color: #ebcb8b;
    margin-top: 0.4rem;
  }

  .empty-state {
    color: #4c566a;
    font-size: 0.9rem;
    text-align: center;
    padding: 2rem;
  }

  /* Middle Column */
  .middle-column {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-height: 0;
  }

  .thumbnail-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 0.4rem;
    flex: 1;
    overflow-y: auto;
    align-content: start;
  }

  .thumbnail {
    position: relative;
    aspect-ratio: 1;
    border-radius: 6px;
    overflow: hidden;
    border: 2px solid transparent;
    cursor: pointer;
    background: #1a1d23;
    padding: 0;
  }

  .thumbnail img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .thumbnail-picked {
    border-color: #a3be8c;
  }

  .thumbnail-selected {
    border-color: #88c0d0;
  }

  .thumbnail-picked.thumbnail-selected {
    border-color: #a3be8c;
    box-shadow: 0 0 0 2px #88c0d0;
  }

  .thumbnail-blocked {
    opacity: 0.35;
    filter: grayscale(0.8);
    border-color: #bf616a;
  }

  .thumbnail-blocked:hover {
    opacity: 0.6;
  }

  .blocked-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .blocked-label {
    background: rgba(191, 97, 106, 0.85);
    color: white;
    font-size: 0.65rem;
    font-weight: bold;
    padding: 0.15rem 0.4rem;
    border-radius: 3px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .score-badge {
    position: absolute;
    top: 4px;
    right: 4px;
    background: rgba(46, 52, 64, 0.85);
    color: #eceff4;
    padding: 1px 5px;
    border-radius: 3px;
    font-size: 0.7rem;
    font-family: monospace;
  }

  .rank-badge {
    position: absolute;
    top: 4px;
    left: 4px;
    background: rgba(46, 52, 64, 0.85);
    color: #88c0d0;
    padding: 1px 5px;
    border-radius: 3px;
    font-size: 0.7rem;
    font-family: monospace;
    font-weight: 700;
  }

  /* --- Dev-only hybrid A/B --- */
  .ab-bar {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 8px;
  }
  .ab-tabs {
    display: flex;
    gap: 4px;
  }
  .ab-tab {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 6px 10px;
    background: #2e3440;
    border: 1px solid #434c5e;
    border-radius: 4px;
    color: #d8dee9;
    cursor: pointer;
    text-align: left;
    min-width: 0;
  }
  .ab-tab-active {
    border-color: #88c0d0;
    background: #3b4252;
  }
  .ab-tab-title {
    font-weight: 600;
    font-size: 0.85rem;
  }
  .ab-tab-meta {
    font-size: 0.75rem;
    color: #a3b1c6;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .ab-summary {
    font-size: 0.8rem;
    color: #ebcb8b;
    min-height: 1.1em;
  }
  .ab-rank-badge {
    position: absolute;
    bottom: 4px;
    left: 4px;
    background: rgba(46, 52, 64, 0.85);
    color: #a3be8c;
    padding: 1px 5px;
    border-radius: 3px;
    font-size: 0.65rem;
    font-family: monospace;
  }
  .ab-new-badge {
    position: absolute;
    bottom: 4px;
    right: 4px;
    background: #ebcb8b;
    color: #2e3440;
    padding: 1px 5px;
    border-radius: 3px;
    font-size: 0.65rem;
    font-weight: 700;
  }
  .neg-slider input[type="range"] {
    width: 100%;
  }
  .neg-live-status {
    margin: 0;
    font-size: 0.72rem;
    color: #88c0d0;
  }
  .ab-toggle {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 0.8rem;
    color: #d8dee9;
    white-space: nowrap;
  }

  /* --- Dev-only scratch describe --- */
  .scratch-btn {
    background: #3b4252;
    color: #ebcb8b;
    border: 1px solid #ebcb8b;
    border-radius: 3px;
    padding: 0.2rem 0.5rem;
    font-size: 0.75rem;
    cursor: pointer;
    white-space: nowrap;
  }
  .scratch-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .scratch-status {
    font-size: 0.72rem;
    color: #88c0d0;
    white-space: nowrap;
    max-width: 22rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* --- Dev-only label mode --- */
  .label-bar {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding: 0.4rem 0.5rem;
    margin-bottom: 0.5rem;
    background: #2e3440;
    border: 1px solid #ebcb8b;
    border-radius: 4px;
    font-size: 0.78rem;
  }
  .label-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  .label-title {
    color: #ebcb8b;
    font-weight: bold;
    white-space: nowrap;
  }
  .label-sort {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    color: #d8dee9;
    white-space: nowrap;
  }
  .label-sort select {
    background: #3b4252;
    color: #eceff4;
    border: 1px solid #4c566a;
    border-radius: 3px;
    font-size: 0.75rem;
  }
  .label-status {
    flex: 1;
    color: #d8dee9;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .label-save {
    background: #a3be8c;
    color: #2e3440;
    border: none;
    border-radius: 3px;
    padding: 0.25rem 0.6rem;
    font-weight: bold;
    cursor: pointer;
    white-space: nowrap;
  }
  .label-save:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .label-saved {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
  }
  .label-chip {
    background: #3b4252;
    color: #d8dee9;
    border: 1px solid #4c566a;
    border-radius: 10px;
    padding: 0.1rem 0.55rem;
    font-size: 0.72rem;
    cursor: pointer;
  }
  .label-chip-active {
    border-color: #ebcb8b;
    color: #ebcb8b;
  }
  .label-list {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    font-family: monospace;
    font-size: 0.78rem;
  }
  .label-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.2rem 0.4rem;
    border-bottom: 1px solid #3b4252;
  }
  .label-row-selected {
    background: #434c5e;
  }
  .label-row-ticked .label-name {
    color: #a3be8c;
  }
  .label-row input[type="checkbox"] {
    accent-color: #a3be8c;
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
  .label-rank {
    color: #88c0d0;
    width: 2.2em;
    text-align: right;
    flex-shrink: 0;
  }
  .label-name {
    background: none;
    border: none;
    color: #eceff4;
    cursor: pointer;
    padding: 0;
    text-align: left;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font: inherit;
  }
  .label-name:hover {
    text-decoration: underline;
  }
  .label-ranks {
    color: #d8dee9;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .label-correct {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.5rem;
    padding: 0.35rem 0.6rem;
    background: #2e3440;
    border: 1px solid #a3be8c;
    border-radius: 4px;
    color: #a3be8c;
    font-weight: bold;
    cursor: pointer;
    width: fit-content;
  }
  .label-correct input[type="checkbox"] {
    accent-color: #a3be8c;
    width: 18px;
    height: 18px;
  }

  .spinner-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #1a1d23;
    z-index: 1;
  }

  .spinner {
    width: 24px;
    height: 24px;
    border: 3px solid #4c566a;
    border-top-color: #88c0d0;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  .spinner-small {
    display: inline-block;
    width: 12px;
    height: 12px;
    border: 2px solid #4c566a;
    border-top-color: #88c0d0;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .grid-empty {
    grid-column: 1 / -1;
    /* Fill the grid's height (which uses align-content: start for thumbnails)
       so the placeholder centers vertically like the side panels. */
    min-height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2rem;
  }

  /* Tag Options */
  .tag-toggle {
    background: none;
    border: none;
    color: #81a1c1;
    font-size: 0.75rem;
    cursor: pointer;
    padding: 0.2rem;
    text-align: left;
  }

  .tag-toggle:hover {
    color: #88c0d0;
  }

  .tag-fields {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: 0.5rem;
    background: #3b4252;
    border-radius: 6px;
    font-size: 0.8rem;
    min-width: 0;
    box-sizing: border-box;
  }

  .tag-fields label {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 0;
  }

  .tag-fields label span {
    color: #81a1c1;
    font-size: 0.7rem;
    font-weight: 600;
  }

  .tag-fields input[type="text"],
  .tag-fields select {
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 0.3rem 0.4rem;
    border-radius: 4px;
    font-size: 0.8rem;
    /* Never let the intrinsic control width push past the panel. */
    box-sizing: border-box;
    width: 100%;
    max-width: 100%;
    min-width: 0;
  }

  .tag-fields input[type="range"] {
    width: 100%;
  }

  .outfit-picker {
    border: 1px solid #4c566a;
    border-radius: 6px;
    padding: 0.5rem;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    /* <fieldset> defaults to min-width: min-content — force it to shrink. */
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }

  .outfit-picker legend {
    color: #88c0d0;
    font-size: 0.7rem;
    font-weight: 600;
    padding: 0 0.3rem;
  }

  /* Long absolute paths (Active folder / selection result) must wrap, not overflow. */
  .outfit-picker p {
    margin: 0;
    max-width: 100%;
    overflow-wrap: anywhere;
  }

  .outfit-picker code {
    overflow-wrap: anywhere;
    word-break: break-all;
  }

  .outfit-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    align-items: end;
    min-width: 0;
  }

  .outfit-row label {
    flex: 1 1 auto;
    min-width: 8rem;
  }

  .outfit-prompt-label {
    flex: 1 1 100%;
  }

  .series-controls {
    flex: 0 0 auto;
  }

  .series-buttons {
    display: flex;
    gap: 0.2rem;
  }

  .series-buttons button {
    background: #4c566a;
    color: #eceff4;
    border: 1px solid #5e6776;
    border-radius: 4px;
    padding: 0.25rem 0.6rem;
    font-weight: 600;
    cursor: pointer;
  }

  .series-buttons button:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .small {
    font-size: 0.7rem;
  }


  /* Search Bar */
  .search-bar {
    display: flex;
    gap: 0.4rem;
  }

  .search-bar input {
    flex: 1;
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 0.5rem 0.6rem;
    border-radius: 6px;
    font-size: 0.9rem;
  }

  .search-bar input:disabled {
    opacity: 0.5;
  }

  .search-bar input::placeholder {
    color: #4c566a;
  }

  .send-button,
  .cancel-button {
    padding: 0.5rem 1rem;
    border: none;
    border-radius: 6px;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s;
  }

  .send-button {
    background: #5e81ac;
    color: #eceff4;
  }

  .send-button:hover:not(:disabled) {
    background: #81a1c1;
  }

  .send-button:disabled {
    background: #4c566a;
    cursor: not-allowed;
    opacity: 0.5;
  }

  .cancel-button {
    background: #bf616a;
    color: #eceff4;
  }

  .cancel-button:hover {
    background: #d08770;
  }

  /* Right Column */
  .right-column {
    overflow-y: auto;
    padding: 0.75rem;
    background: #3b4252;
    border-radius: 8px;
    font-size: 0.8rem;
  }

  .debug-section {
    margin-bottom: 0.75rem;
    padding-bottom: 0.75rem;
    border-bottom: 1px solid #434c5e;
  }

  .debug-section h3 {
    margin: 0 0 0.3rem;
    font-size: 0.9rem;
    color: #88c0d0;
  }

  .debug-section p {
    margin: 0.2rem 0;
  }

  .debug-section summary {
    cursor: pointer;
    color: #81a1c1;
    font-weight: 600;
    font-size: 0.85rem;
    margin-bottom: 0.4rem;
  }

  .reasoning {
    color: #ebcb8b;
    font-style: italic;
  }

  .threshold-warning {
    color: #bf616a;
    font-weight: 600;
  }

  .debug-pre {
    background: #2e3440;
    padding: 0.5rem;
    border-radius: 4px;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 0.75rem;
    max-height: 300px;
    overflow-y: auto;
    color: #d8dee9;
  }

  /* Tables */
  .clip-table,
  .eval-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.75rem;
    font-family: monospace;
  }

  .clip-table th,
  .eval-table th {
    text-align: left;
    color: #81a1c1;
    padding: 0.2rem 0.3rem;
    border-bottom: 1px solid #4c566a;
    font-size: 0.7rem;
  }

  .clip-table td,
  .eval-table td {
    padding: 0.2rem 0.3rem;
    border-bottom: 1px solid #3b4252;
  }

  .clip-table tr,
  .eval-table tr {
    cursor: pointer;
  }

  .clip-table tr:hover,
  .eval-table tr:hover {
    background: #434c5e;
  }

  /* Neg Δ: + = pushed down vs an average candidate, − = helped */
  .clip-table td.neg-delta-up {
    color: #d08770;
  }

  .clip-table td.neg-delta-down {
    color: #a3be8c;
  }

  .row-picked {
    background: rgba(163, 190, 140, 0.15);
  }

  .filename-cell {
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .filename-link {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    display: inline-block;
    vertical-align: bottom;
    background: none;
    border: none;
    padding: 0;
    margin: 0;
    font: inherit;
    color: #88c0d0;
    cursor: pointer;
    text-align: left;
  }

  .filename-link:hover {
    text-decoration: underline;
  }

  .debug-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
  }

  .muted {
    color: #4c566a;
  }

  /* Progress Bar */
  .progress-container {
    padding: 0.3rem 0;
  }

  .progress-bar {
    width: 100%;
    height: 6px;
    background: #3b4252;
    border-radius: 3px;
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    background: #5e81ac;
    border-radius: 3px;
    transition: width 0.2s ease-out;
  }

  .progress-fill.progress-done {
    background: #a3be8c;
  }

  .progress-info {
    display: flex;
    justify-content: space-between;
    margin-top: 0.2rem;
    font-size: 0.7rem;
  }

  .progress-phase {
    color: #81a1c1;
  }

  .progress-time {
    color: #d8dee9;
    font-family: monospace;
  }

  .phase-breakdown {
    display: flex;
    gap: 0.3rem;
    flex-wrap: wrap;
    margin-top: 0.25rem;
  }

  .phase-chip {
    background: #3b4252;
    color: #d8dee9;
    padding: 0.1rem 0.4rem;
    border-radius: 3px;
    font-size: 0.65rem;
    font-family: monospace;
  }

  /* Timing in right panel */
  .timing-summary {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    align-items: baseline;
    margin-bottom: 0.4rem;
    padding: 0.4rem;
    background: #2e3440;
    border-radius: 4px;
    font-family: monospace;
    font-size: 0.75rem;
  }

  .timing-total {
    color: #a3be8c;
    font-weight: 700;
    font-size: 0.85rem;
  }

  .timing-phase {
    color: #81a1c1;
  }

  .timing-phase::before {
    content: "|";
    margin-right: 0.4rem;
    color: #4c566a;
  }

  /* Sidecar edit icon */
  .sidecar-header {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }

  .edit-icon {
    background: none;
    border: none;
    color: #81a1c1;
    cursor: pointer;
    padding: 2px;
    border-radius: 3px;
    display: inline-flex;
    align-items: center;
    opacity: 0.7;
    transition: opacity 0.15s, color 0.15s;
  }

  .edit-icon:hover {
    opacity: 1;
    color: #88c0d0;
  }

  /* Modal */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.6);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
  }

  .modal {
    background: #3b4252;
    border: 1px solid #4c566a;
    border-radius: 10px;
    padding: 1.25rem;
    width: min(560px, 90vw);
    max-height: 80vh;
    display: flex;
    flex-direction: column;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
  }

  .modal h3 {
    margin: 0 0 0.2rem;
    font-size: 1rem;
    color: #88c0d0;
  }

  .modal-filename {
    margin: 0 0 0.75rem;
    font-size: 0.75rem;
    color: #81a1c1;
    font-family: monospace;
  }

  .modal-textarea {
    flex: 1;
    min-height: 180px;
    background: #2e3440;
    border: 1px solid #4c566a;
    border-radius: 6px;
    color: #eceff4;
    padding: 0.6rem;
    font-size: 0.85rem;
    font-family: inherit;
    line-height: 1.5;
    resize: vertical;
  }

  .modal-textarea:focus {
    outline: none;
    border-color: #81a1c1;
  }

  .modal-textarea:disabled {
    opacity: 0.5;
  }

  .modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 0.75rem;
  }

  .modal-cancel,
  .modal-save {
    padding: 0.45rem 1rem;
    border: none;
    border-radius: 6px;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
  }

  .modal-cancel {
    background: #434c5e;
    color: #d8dee9;
  }

  .modal-cancel:hover:not(:disabled) {
    background: #4c566a;
  }

  .modal-save {
    background: #5e81ac;
    color: #eceff4;
  }

  .modal-save:hover:not(:disabled) {
    background: #81a1c1;
  }

  .modal-save:disabled,
  .modal-cancel:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .modal-hint {
    margin: 0.4rem 0 0;
    font-size: 0.65rem;
    color: #4c566a;
    text-align: right;
  }

  .modal-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 0.75rem;
    margin-bottom: 0.5rem;
  }

  .modal-header h3 {
    margin: 0;
  }

  .vlm-regenerate-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #d8dee9;
    padding: 0.35rem 0.65rem;
    border-radius: 6px;
    font-size: 0.75rem;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s, border-color 0.15s;
  }

  .vlm-regenerate-btn:hover:not(:disabled) {
    background: #4c566a;
    border-color: #81a1c1;
    color: #eceff4;
  }

  .vlm-regenerate-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .vlm-confirm {
    background: #3b4252;
    border: 1px solid #bf616a;
    border-radius: 6px;
    padding: 0.6rem 0.75rem;
    margin-bottom: 0.5rem;
  }

  .vlm-confirm p {
    margin: 0 0 0.5rem;
    font-size: 0.85rem;
    color: #ebcb8b;
  }

  .vlm-confirm-actions {
    display: flex;
    gap: 0.5rem;
    justify-content: flex-end;
  }

  .vlm-confirm-yes {
    padding: 0.35rem 0.8rem;
    border: none;
    border-radius: 6px;
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
    background: #bf616a;
    color: #eceff4;
  }

  .vlm-confirm-yes:hover {
    background: #d08770;
  }

  .vlm-status {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.8rem;
    color: #81a1c1;
    padding: 0.4rem 0;
  }

  .vlm-status-done {
    color: #a3be8c;
  }

  /* Copy Ink Script */
  .copy-ink-row {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.4rem;
    max-width: 100%;
  }

  .copy-ink-actions {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.15rem;
  }

  .copy-ink-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #d8dee9;
    padding: 0.3rem 0.6rem;
    border-radius: 5px;
    font-size: 0.75rem;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s;
  }

  .copy-ink-btn:hover {
    background: #4c566a;
    color: #eceff4;
  }

  /* Reserve height even when empty so toggling the message never moves the script. */
  .copy-feedback {
    font-size: 0.7rem;
    color: #a3be8c;
    min-height: 0.85rem;
    line-height: 0.85rem;
  }

  .ink-preview {
    align-self: stretch;
    max-width: 100%;
    min-width: 0;
    background: #2e3440;
    color: #a3be8c;
    padding: 0.3rem 0.5rem;
    border-radius: 4px;
    font-size: 0.7rem;
    font-family: monospace;
    margin: 0;
    white-space: pre;
    overflow-x: auto;
  }
</style>
