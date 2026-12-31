<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import { IMAGE_EXTENSIONS as APP_IMAGE_EXTENSIONS } from "$lib/mediaFormats";
  import {
    getStories,
    getCharacters,
    getStory,
    getCharacter,
    swapToTextLlm,
    listVlmModelPairs,
    runVlmComparisonBatch,
    isModelLoadCancelled,
    type StoryIndexEntry,
    type CharacterIndexEntry,
    type Story,
    type Character,
    type VlmModelPair,
    type VlmComparisonResult,
    type VlmComparisonProgress,
    type VlmImageResult,
  } from "$lib/bridge";
  import FileContextMenu from "$lib/components/FileContextMenu.svelte";

  // Right-click on a photo: show its file or copy its real path, in place of
  // the webview's menu and its app-internal image link.
  let fileMenu = $state<{ path: string; x: number; y: number } | null>(null);

  function openFileMenu(event: MouseEvent, path: string) {
    event.preventDefault();
    fileMenu = { path, x: event.clientX, y: event.clientY };
  }

  // ─── Source picker state ───────────────────────────────────────────────
  type SourceType = "character" | "story";
  let sourceType = $state<SourceType>("character");
  let stories = $state<StoryIndexEntry[]>([]);
  let characters = $state<CharacterIndexEntry[]>([]);
  let selectedSourceId = $state<string | null>(null);
  let images = $state<{ path: string; filename: string }[]>([]);
  let selectedImageIndex = $state(0);

  // ─── Model selection ───────────────────────────────────────────────────
  let availablePairs = $state<VlmModelPair[]>([]);
  let selectedPairIndices = $state<Set<number>>(new Set());
  let customModelPath = $state("");
  let customMmprojPath = $state("");
  let customEnabled = $state(false);

  // ─── Prompt ────────────────────────────────────────────────────────────
  let promptMode = $state<"default" | "custom">("default");
  let customPrompt = $state("");

  // ─── Run state ─────────────────────────────────────────────────────────
  type ComparisonState = "idle" | "running" | "done" | "cancelled";
  type ModelStatus = "pending" | "loading" | "analyzing" | "done" | "error";

  interface ModelRunState {
    pair: VlmModelPair;
    status: ModelStatus;
    progress: { current: number; total: number; filename: string };
    result: VlmComparisonResult | null;
    error: string | null;
  }

  let comparisonState = $state<ComparisonState>("idle");
  let modelRuns = $state<ModelRunState[]>([]);
  let columns = $state(2);

  // ─── Tag highlighting ──────────────────────────────────────────────────
  let hlSame = $state(false);
  let hlDifferent = $state(false);
  let hlUnique = $state(false);

  // ─── Status ────────────────────────────────────────────────────────────
  let statusMessage = $state("");

  // ─── Derived ───────────────────────────────────────────────────────────
  let canRun = $derived(
    images.length > 0 &&
      (selectedPairIndices.size > 0 || customEnabled) &&
      comparisonState !== "running",
  );

  let currentImageResults = $derived(
    modelRuns.map((run) => {
      if (!run.result?.results) return null;
      const img = images[selectedImageIndex];
      if (!img) return null;
      return run.result.results.find((r) => r.filename === img.filename) ?? null;
    }),
  );

  // Classify each tag across all models for the current image:
  // - "same": appears in ALL models that have results
  // - "unique": appears in exactly ONE model
  // - "different": appears in some but not all (i.e., neither same nor unique)
  let tagClassification = $derived.by(() => {
    const results = currentImageResults.filter((r): r is NonNullable<typeof r> => r != null && !r.error);
    if (results.length < 2) return new Map<string, "same" | "different" | "unique">();

    // Count how many models produce each tag (normalized lowercase)
    const tagCounts = new Map<string, number>();
    for (const r of results) {
      for (const tag of r.tags) {
        const key = tag.toLowerCase().trim();
        tagCounts.set(key, (tagCounts.get(key) ?? 0) + 1);
      }
    }

    const totalModels = results.length;
    const classification = new Map<string, "same" | "different" | "unique">();
    for (const [key, count] of tagCounts) {
      if (count === totalModels) {
        classification.set(key, "same");
      } else if (count === 1) {
        classification.set(key, "unique");
      } else {
        classification.set(key, "different");
      }
    }
    return classification;
  });

  function tagClass(tag: string): string {
    const cls = tagClassification.get(tag.toLowerCase().trim());
    if (!cls) return "";
    if (hlSame && cls === "same") return "tag-same";
    if (hlDifferent && cls === "different") return "tag-different";
    if (hlUnique && cls === "unique") return "tag-unique";
    return "";
  }

  // ─── Load sources on mount ────────────────────────────────────────────
  onMount(async () => {
    try {
      const [s, c, pairs] = await Promise.all([
        getStories(),
        getCharacters(),
        listVlmModelPairs(),
      ]);
      stories = s;
      characters = c;
      availablePairs = pairs;

      // Pre-select all available pairs
      const indices = new Set<number>();
      for (let i = 0; i < pairs.length; i++) {
        indices.add(i);
      }
      selectedPairIndices = indices;
    } catch (e) {
      statusMessage = `Error loading data: ${e}`;
    }
  });

  // ─── Source selection ──────────────────────────────────────────────────
  // The app's one image list (mirrors the Rust walker) — AVIF included.
  const IMAGE_EXTENSIONS = new Set<string>(APP_IMAGE_EXTENSIONS);

  function isImage(filename: string): boolean {
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    return IMAGE_EXTENSIONS.has(ext);
  }

  async function loadSource() {
    if (!selectedSourceId) {
      images = [];
      return;
    }
    try {
      if (sourceType === "character") {
        const char = await getCharacter(selectedSourceId);
        images = char.images
          .filter((img) => isImage(img.filename))
          .map((img) => ({ path: img.path, filename: img.filename }));
      } else {
        const story = await getStory(selectedSourceId);
        images = story.media
          .filter((m) => m.media_type === "Image" && isImage(m.filename))
          .map((m) => ({ path: m.path, filename: m.filename }));
      }
      selectedImageIndex = 0;
      statusMessage = `${images.length} images loaded`;
    } catch (e) {
      statusMessage = `Error loading source: ${e}`;
      images = [];
    }
  }

  function handleSourceTypeChange() {
    selectedSourceId = null;
    images = [];
  }

  // ─── Model selection helpers ───────────────────────────────────────────
  function togglePair(index: number) {
    const next = new Set(selectedPairIndices);
    if (next.has(index)) {
      next.delete(index);
    } else {
      next.add(index);
    }
    selectedPairIndices = next;
  }

  function formatSize(bytes: number): string {
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)} MB`;
    return `${bytes} B`;
  }

  function formatMs(ms: number): string {
    if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
    return `${ms}ms`;
  }

  // ─── Build selected models list ───────────────────────────────────────
  function getSelectedModels(): VlmModelPair[] {
    const models: VlmModelPair[] = [];
    for (const i of selectedPairIndices) {
      if (i < availablePairs.length) {
        models.push(availablePairs[i]);
      }
    }
    if (customEnabled && customModelPath && customMmprojPath) {
      models.push({
        name: "Custom",
        model_path: customModelPath,
        mmproj_path: customMmprojPath,
        model_size_bytes: 0,
        is_configured: false,
        in_use: false,
      });
    }
    return models;
  }

  // ─── Run comparison ───────────────────────────────────────────────────
  async function runComparison() {
    const selectedModels = getSelectedModels();
    if (selectedModels.length === 0 || images.length === 0) return;

    comparisonState = "running";
    statusMessage = "Starting comparison...";

    const imagePaths = images.map((img) => img.path);

    // Initialize model run states
    modelRuns = selectedModels.map((pair) => ({
      pair,
      status: "pending" as ModelStatus,
      progress: { current: 0, total: imagePaths.length, filename: "" },
      result: null,
      error: null,
    }));

    // Adjust columns to fit
    columns = Math.min(selectedModels.length, Math.max(columns, 2));

    // Listen for progress events
    const unlisten: UnlistenFn = await listen<VlmComparisonProgress>(
      "vlm_comparison_progress",
      (event) => {
        const p = event.payload;
        const run = modelRuns.find((r) => r.pair.name === p.model_name);
        if (run) {
          if (p.phase === "loading") {
            run.status = "loading";
          } else if (p.phase === "analyzing") {
            run.status = "analyzing";
          }
          run.progress = {
            current: p.current_image,
            total: p.total_images,
            filename: p.current_filename,
          };
          modelRuns = [...modelRuns]; // trigger reactivity
        }
      },
    );

    // Sequential: one model at a time
    // Use a cancelled check function to avoid TS narrowing issues
    // (comparisonState can be changed by cancelComparison() between awaits)
    const isCancelled = () => comparisonState === ("cancelled" as ComparisonState);

    for (let i = 0; i < selectedModels.length; i++) {
      if (isCancelled()) break;

      const model = selectedModels[i];
      modelRuns[i].status = "loading";
      modelRuns = [...modelRuns];
      statusMessage = `Loading ${model.name}...`;

      try {
        const result = await runVlmComparisonBatch({
          model_name: model.name,
          model_path: model.model_path,
          mmproj_path: model.mmproj_path,
          image_paths: imagePaths,
          prompt: promptMode === "custom" ? customPrompt : undefined,
        });

        modelRuns[i].result = result;
        modelRuns[i].status = result.success ? "done" : "error";
        modelRuns[i].error = result.error;
        modelRuns = [...modelRuns];
      } catch (err) {
        if (isModelLoadCancelled(err)) {
          comparisonState = "cancelled";
          break;
        }
        modelRuns[i].status = "error";
        modelRuns[i].error = String(err);
        modelRuns = [...modelRuns];
      }
    }

    unlisten();

    // Cancelling engine startup exits the comparison, without starting a
    // second model load behind the Cancel action.
    if (isCancelled()) { statusMessage = "Cancelled"; return; }

    // Restore chat LLM
    statusMessage = "Restoring chat model...";
    try {
      await swapToTextLlm();
    } catch {
      // Best-effort restore
    }

    if (!isCancelled()) {
      comparisonState = "done";
      statusMessage = "Comparison complete";
    } else {
      statusMessage = "Cancelled";
    }
  }

  function cancelComparison() {
    comparisonState = "cancelled";
    statusMessage = "Cancelling after current model...";
  }

  function addColumn() {
    columns = Math.min(columns + 1, modelRuns.length || getSelectedModels().length);
  }

  function removeColumn() {
    if (columns > 1) columns--;
  }
</script>

<!-- ─── Top bar ──────────────────────────────────────────────────────── -->
<div class="page">
  <div class="top-bar">
    <button class="back-btn" onclick={() => goto("/")}>Back</button>
    <h1 class="title">VLM Comparison Tool</h1>
    <span class="status">{statusMessage}</span>
  </div>

  <!-- ─── Config section ──────────────────────────────────────────────── -->
  <div class="config-section">
    <!-- Source picker -->
    <div class="config-row">
      <span class="config-label">Source</span>
      <div class="source-picker">
        <select
          bind:value={sourceType}
          onchange={handleSourceTypeChange}
          class="select"
        >
          <option value="character">Character</option>
          <option value="story">Story</option>
        </select>
        <select
          bind:value={selectedSourceId}
          onchange={loadSource}
          class="select source-select"
        >
          <option value={null}>-- Select --</option>
          {#if sourceType === "character"}
            {#each characters as char}
              <option value={char.id}>{char.name} ({char.image_count} images)</option>
            {/each}
          {:else}
            {#each stories as story}
              <option value={story.id}>{story.title || story.id} ({story.media_count} media)</option>
            {/each}
          {/if}
        </select>
      </div>

      <span class="config-label prompt-label">Prompt</span>
      <select bind:value={promptMode} class="select prompt-select">
        <option value="default">Indexing prompt (models.yml or built-in)</option>
        <option value="custom">Custom</option>
      </select>
    </div>

    {#if promptMode === "custom"}
      <div class="config-row">
        <textarea
          bind:value={customPrompt}
          class="prompt-textarea"
          placeholder="Enter custom VLM prompt..."
          rows="3"
        ></textarea>
      </div>
    {/if}

    <!-- Model checkboxes -->
    <div class="config-row models-row">
      <span class="config-label">Models</span>
      <div class="model-list">
        {#each availablePairs as pair, i}
          <label class="model-check">
            <input
              type="checkbox"
              checked={selectedPairIndices.has(i)}
              onchange={() => togglePair(i)}
              disabled={comparisonState === "running"}
            />
            <span class="model-name">{pair.name}</span>
            <span class="model-size">{formatSize(pair.model_size_bytes)}</span>
            {#if pair.is_configured}
              <span class="model-badge">default</span>
            {/if}
          </label>
        {/each}
        <label class="model-check custom-check">
          <input
            type="checkbox"
            bind:checked={customEnabled}
            disabled={comparisonState === "running"}
          />
          <span class="model-name">Custom</span>
          {#if customEnabled}
            <input
              type="text"
              bind:value={customModelPath}
              placeholder="model path"
              class="custom-input"
            />
            <input
              type="text"
              bind:value={customMmprojPath}
              placeholder="mmproj path"
              class="custom-input"
            />
          {/if}
        </label>
      </div>
    </div>

    <!-- Run button + tag highlight -->
    <div class="config-row action-row">
      {#if comparisonState === "running"}
        <button class="cancel-btn" onclick={cancelComparison}>Cancel</button>
      {:else}
        <button class="run-btn" onclick={runComparison} disabled={!canRun}>
          Run Comparison
        </button>
      {/if}

      <div class="highlight-toggle">
        <span class="config-label">Tags</span>
        <label class="hl-check hl-same"><input type="checkbox" bind:checked={hlSame} /> Same</label>
        <label class="hl-check hl-different"><input type="checkbox" bind:checked={hlDifferent} /> Different</label>
        <label class="hl-check hl-unique"><input type="checkbox" bind:checked={hlUnique} /> Unique</label>
      </div>
    </div>
  </div>

  <!-- ─── Image strip ────────────────────────────────────────────────── -->
  {#if images.length > 0}
    <div class="image-strip">
      {#each images as img, i}
        <button
          class="thumb"
          class:thumb-selected={i === selectedImageIndex}
          onclick={() => (selectedImageIndex = i)}
          oncontextmenu={(e) => openFileMenu(e, img.path)}
        >
          <img
            src={convertFileSrc(img.path)}
            alt={img.filename}
            loading="lazy"
          />
          <span class="thumb-label">{img.filename}</span>
        </button>
      {/each}
    </div>
  {/if}

  <!-- ─── Results area ───────────────────────────────────────────────── -->
  {#if modelRuns.length > 0 || images.length > 0}
    <div class="results-area">
      <!-- Left: selected image preview -->
      <div class="preview-col">
        {#if images[selectedImageIndex]}
          <img
            class="preview-image"
            src={convertFileSrc(images[selectedImageIndex].path)}
            alt={images[selectedImageIndex].filename}
            oncontextmenu={(e) => openFileMenu(e, images[selectedImageIndex].path)}
          />
          <div class="preview-filename">{images[selectedImageIndex].filename}</div>
        {/if}
      </div>

      <!-- Model columns -->
      <div
        class="model-columns"
        style="grid-template-columns: repeat({columns}, 1fr);"
      >
        {#each modelRuns.slice(0, columns) as run, colIdx}
          <div class="model-col" class:model-error={run.status === "error"}>
            <!-- Header -->
            <div class="col-header">
              <span class="col-title">{run.pair.name}</span>
              <span class="col-status" class:status-done={run.status === "done"} class:status-error={run.status === "error"}>
                {#if run.status === "pending"}
                  Waiting
                {:else if run.status === "loading"}
                  Loading model...
                {:else if run.status === "analyzing"}
                  Analyzing {run.progress.current}/{run.progress.total}
                {:else if run.status === "done"}
                  Done
                {:else if run.status === "error"}
                  Error
                {/if}
              </span>
            </div>

            <!-- Progress bar -->
            {#if run.status === "loading" || run.status === "analyzing"}
              <div class="progress-bar-container">
                {#if run.status === "loading"}
                  <div class="progress-bar progress-indeterminate"></div>
                {:else}
                  <div
                    class="progress-bar"
                    style="width: {(run.progress.current / run.progress.total) * 100}%;"
                  ></div>
                {/if}
              </div>
              {#if run.status === "analyzing"}
                <div class="progress-label">{run.progress.filename}</div>
              {/if}
            {/if}

            <!-- Timing stats -->
            {#if run.result && run.status === "done"}
              <div class="timing-stats">
                <span>Load: {formatMs(run.result.load_ms)}</span>
                <span>Total: {formatMs(run.result.total_inference_ms)}</span>
                <span>Avg: {formatMs(run.result.avg_inference_ms)}/img</span>
              </div>
            {/if}

            <!-- Error display -->
            {#if run.status === "error" && run.error}
              <div class="error-box">
                <div class="error-title">Model failed to load</div>
                <pre class="error-text">{run.error}</pre>
              </div>
            {/if}

            <!-- Result for selected image -->
            {#if run.result && currentImageResults[colIdx]}
              {@const imgResult = currentImageResults[colIdx]}
              <div class="result-content">
                {#if imgResult.error}
                  <div class="error-box">
                    <pre class="error-text">{imgResult.error}</pre>
                  </div>
                {:else}
                  <div class="result-timing">
                    {formatMs(imgResult.inference_ms)}
                  </div>
                  <div class="result-section">
                    <div class="section-label">DESCRIPTION</div>
                    <div class="section-text">{imgResult.description}</div>
                  </div>
                  <div class="result-section">
                    <div class="section-label">TAGS</div>
                    <div class="tags-list">
                      {#each imgResult.tags as tag}
                        <span class="tag {tagClass(tag)}">{tag}</span>
                      {/each}
                    </div>
                  </div>
                  <details class="raw-output">
                    <summary>Raw output</summary>
                    <pre>{imgResult.raw_output}</pre>
                  </details>
                {/if}
              </div>
            {:else if run.status === "done" && !currentImageResults[colIdx]}
              <div class="no-result">No result for this image</div>
            {/if}
          </div>
        {/each}

        <!-- Column controls -->
        <div class="col-controls">
          {#if columns < modelRuns.length}
            <button class="col-btn" onclick={addColumn} title="Add column">+</button>
          {/if}
          {#if columns > 1}
            <button class="col-btn" onclick={removeColumn} title="Remove column">-</button>
          {/if}
        </div>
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
  .page {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: #2e3440;
    color: #d8dee9;
    overflow: hidden;
  }

  /* ─── Top bar ─────────────────────────────────────────── */
  .top-bar {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0.5rem 1rem;
    background: #3b4252;
    border-bottom: 1px solid #4c566a;
    flex-shrink: 0;
  }

  .back-btn {
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #d8dee9;
    padding: 0.3rem 0.7rem;
    border-radius: 5px;
    cursor: pointer;
    font-size: 0.8rem;
  }

  .back-btn:hover {
    background: #4c566a;
  }

  .title {
    font-size: 1rem;
    font-weight: 600;
    margin: 0;
    color: #eceff4;
  }

  .status {
    margin-left: auto;
    font-size: 0.8rem;
    color: #81a1c1;
  }

  /* ─── Config section ──────────────────────────────────── */
  .config-section {
    padding: 0.6rem 1rem;
    background: #3b4252;
    border-bottom: 1px solid #4c566a;
    flex-shrink: 0;
  }

  .config-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.4rem;
    flex-wrap: wrap;
  }

  .config-label {
    font-size: 0.75rem;
    font-weight: 600;
    color: #81a1c1;
    text-transform: uppercase;
    min-width: 50px;
  }

  .prompt-label {
    margin-left: 1.5rem;
  }

  .select {
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #d8dee9;
    padding: 0.3rem 0.5rem;
    border-radius: 5px;
    font-size: 0.8rem;
  }

  .source-select {
    min-width: 200px;
  }

  .prompt-select {
    min-width: 100px;
  }

  .source-picker {
    display: flex;
    gap: 0.4rem;
  }

  .prompt-textarea {
    flex: 1;
    min-width: 300px;
    background: #434c5e;
    border: 1px solid #4c566a;
    color: #d8dee9;
    padding: 0.4rem;
    border-radius: 5px;
    font-size: 0.8rem;
    font-family: monospace;
    resize: vertical;
  }

  /* ─── Models ──────────────────────────────────────────── */
  .models-row {
    align-items: flex-start;
  }

  .model-list {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .model-check {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    background: #434c5e;
    padding: 0.25rem 0.5rem;
    border-radius: 5px;
    font-size: 0.8rem;
    cursor: pointer;
  }

  .model-check:hover {
    background: #4c566a;
  }

  .model-name {
    color: #eceff4;
  }

  .model-size {
    color: #81a1c1;
    font-size: 0.7rem;
  }

  .model-badge {
    background: #5e81ac;
    color: #eceff4;
    padding: 0.1rem 0.3rem;
    border-radius: 3px;
    font-size: 0.65rem;
    font-weight: 600;
  }

  .custom-check {
    flex-wrap: wrap;
  }

  .custom-input {
    background: #2e3440;
    border: 1px solid #4c566a;
    color: #d8dee9;
    padding: 0.2rem 0.4rem;
    border-radius: 4px;
    font-size: 0.75rem;
    width: 200px;
  }

  /* ─── Action row ──────────────────────────────────────── */
  .action-row {
    margin-top: 0.3rem;
    margin-bottom: 0;
  }

  .run-btn {
    background: #5e81ac;
    border: none;
    color: #eceff4;
    padding: 0.4rem 1.2rem;
    border-radius: 5px;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
  }

  .run-btn:hover:not(:disabled) {
    background: #81a1c1;
  }

  .run-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .cancel-btn {
    background: #bf616a;
    border: none;
    color: #eceff4;
    padding: 0.4rem 1.2rem;
    border-radius: 5px;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
  }

  .cancel-btn:hover {
    background: #d08770;
  }

  .highlight-toggle {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-left: auto;
  }

  .hl-check {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.75rem;
    cursor: pointer;
    padding: 0.2rem 0.4rem;
    border-radius: 4px;
    background: #434c5e;
  }

  .hl-check:hover {
    background: #4c566a;
  }

  .hl-same { color: #a3be8c; }
  .hl-different { color: #bf616a; }
  .hl-unique { color: #ebcb8b; }

  /* ─── Image strip ─────────────────────────────────────── */
  .image-strip {
    display: flex;
    gap: 0.3rem;
    padding: 0.4rem 1rem;
    overflow-x: auto;
    background: #2e3440;
    border-bottom: 1px solid #3b4252;
    flex-shrink: 0;
  }

  .thumb {
    flex-shrink: 0;
    width: 72px;
    height: 72px;
    border: 2px solid transparent;
    border-radius: 5px;
    overflow: hidden;
    cursor: pointer;
    background: #3b4252;
    padding: 0;
    position: relative;
  }

  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .thumb-selected {
    border-color: #88c0d0;
  }

  .thumb-label {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    background: rgba(0, 0, 0, 0.7);
    color: #d8dee9;
    font-size: 0.55rem;
    padding: 1px 3px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ─── Results area ────────────────────────────────────── */
  .results-area {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .preview-col {
    width: 300px;
    flex-shrink: 0;
    padding: 0.5rem;
    display: flex;
    flex-direction: column;
    align-items: center;
    overflow-y: auto;
    border-right: 1px solid #3b4252;
  }

  .preview-image {
    max-width: 100%;
    max-height: 400px;
    object-fit: contain;
    border-radius: 5px;
  }

  .preview-filename {
    font-size: 0.75rem;
    color: #81a1c1;
    margin-top: 0.3rem;
    text-align: center;
    word-break: break-all;
  }

  /* ─── Model columns ──────────────────────────────────── */
  .model-columns {
    display: grid;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    gap: 1px;
    background: #3b4252;
  }

  .model-col {
    background: #2e3440;
    padding: 0.5rem;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 200px;
    overflow-y: auto;
  }

  .model-error {
    opacity: 0.5;
    filter: grayscale(0.4);
  }

  .col-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-bottom: 0.3rem;
    border-bottom: 1px solid #3b4252;
  }

  .col-title {
    font-weight: 600;
    font-size: 0.85rem;
    color: #eceff4;
  }

  .col-status {
    font-size: 0.7rem;
    color: #81a1c1;
  }

  .status-done {
    color: #a3be8c;
  }

  .status-error {
    color: #bf616a;
  }

  /* ─── Progress bar ────────────────────────────────────── */
  .progress-bar-container {
    height: 4px;
    background: #3b4252;
    border-radius: 2px;
    overflow: hidden;
  }

  .progress-bar {
    height: 100%;
    background: #88c0d0;
    border-radius: 2px;
    transition: width 0.3s ease;
  }

  .progress-indeterminate {
    width: 40%;
    animation: indeterminate 1.5s ease-in-out infinite;
  }

  @keyframes indeterminate {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(350%);
    }
  }

  .progress-label {
    font-size: 0.65rem;
    color: #81a1c1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ─── Timing stats ────────────────────────────────────── */
  .timing-stats {
    display: flex;
    gap: 0.6rem;
    font-size: 0.7rem;
    color: #a3be8c;
    flex-wrap: wrap;
  }

  /* ─── Error ───────────────────────────────────────────── */
  .error-box {
    background: rgba(191, 97, 106, 0.15);
    border: 1px solid #bf616a;
    border-radius: 5px;
    padding: 0.4rem;
  }

  .error-title {
    font-size: 0.75rem;
    font-weight: 600;
    color: #bf616a;
    margin-bottom: 0.3rem;
  }

  .error-text {
    font-size: 0.7rem;
    color: #d08770;
    white-space: pre-wrap;
    word-break: break-all;
    margin: 0;
    font-family: monospace;
    max-height: 200px;
    overflow-y: auto;
  }

  /* ─── Result content ──────────────────────────────────── */
  .result-content {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .result-timing {
    font-size: 0.7rem;
    color: #81a1c1;
  }

  .result-section {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }

  .section-label {
    font-size: 0.65rem;
    font-weight: 600;
    color: #5e81ac;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .section-text {
    font-size: 0.8rem;
    line-height: 1.4;
    color: #d8dee9;
  }

  .tags-list {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .tag {
    background: #434c5e;
    padding: 0.15rem 0.4rem;
    border-radius: 3px;
    font-size: 0.7rem;
    color: #88c0d0;
    transition: background 0.15s, color 0.15s;
  }

  .tag-same {
    background: rgba(163, 190, 140, 0.25);
    color: #a3be8c;
    border: 1px solid rgba(163, 190, 140, 0.4);
  }

  .tag-different {
    background: rgba(191, 97, 106, 0.25);
    color: #bf616a;
    border: 1px solid rgba(191, 97, 106, 0.4);
  }

  .tag-unique {
    background: rgba(235, 203, 139, 0.25);
    color: #ebcb8b;
    border: 1px solid rgba(235, 203, 139, 0.4);
  }

  .raw-output {
    margin-top: 0.3rem;
  }

  .raw-output summary {
    font-size: 0.7rem;
    color: #4c566a;
    cursor: pointer;
  }

  .raw-output summary:hover {
    color: #81a1c1;
  }

  .raw-output pre {
    font-size: 0.7rem;
    color: #d8dee9;
    white-space: pre-wrap;
    word-break: break-all;
    background: #3b4252;
    padding: 0.3rem;
    border-radius: 4px;
    margin: 0.2rem 0 0;
    max-height: 200px;
    overflow-y: auto;
  }

  .no-result {
    font-size: 0.75rem;
    color: #4c566a;
    font-style: italic;
  }

  /* ─── Column controls ─────────────────────────────────── */
  .col-controls {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    padding: 0.3rem;
    align-items: center;
    justify-content: flex-start;
    padding-top: 0.5rem;
  }

  .col-btn {
    width: 24px;
    height: 24px;
    border: 1px solid #4c566a;
    background: #434c5e;
    color: #d8dee9;
    border-radius: 4px;
    cursor: pointer;
    font-size: 1rem;
    line-height: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
  }

  .col-btn:hover {
    background: #4c566a;
    color: #eceff4;
  }
</style>
