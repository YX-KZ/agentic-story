<script lang="ts">
  /** Settings → Data: the user folder, models, and what the app keeps. */
  import { onMount } from 'svelte';
  import {
    clearStoryMemory,
    listStoryMemories,
    openContentFolder,
    pickUserFolder,
    setUserFolder,
    restartApp,
    openDocumentationFolder,
    openLogsFolder,
    unskipFile,
    type Settings,
    type StoryMemoryEntry,
    type AppPathsInfo,
    type ModelsConfigView,
    type DirEntry,
    type LlamaBuildInfo,
    type CharacterSlotVramEstimate,
    type ContextPressure,
  } from '$lib/bridge';
  import { activeStoryMemory } from '$lib/stores/storyMemoryStore';
  import ClearStoryMemoryDialog from './ClearStoryMemoryDialog.svelte';
  import { downloadQueue } from '$lib/stores/downloadStore';

  interface Props {
    settings: Settings;
    /** Files the player chose never to read again after one took the app down
     *  (crash breadcrumbs, src-tauri/src/fs/breadcrumb.rs). */
    skippedFiles: string[];
    /** Resolved folders (dev → project root, release → user data dir). */
    appPaths: AppPathsInfo | null;
    chatModels: DirEntry[];
    modelsConfig: ModelsConfigView | null;
    buildInfo: LlamaBuildInfo | null;
    slotVram: CharacterSlotVramEstimate | null;
    contextPressure: ContextPressure | null;
    onError: (message: string | null) => void;
  }
  let {
    settings = $bindable(),
    skippedFiles = $bindable(),
    appPaths,
    chatModels,
    modelsConfig,
    buildInfo,
    slotVram,
    contextPressure,
    onError,
  }: Props = $props();

  const contentPath = $derived(appPaths?.content_root ?? '');

  // Clear Story Memory: one row per story that has recorded conversations.
  /** null = still loading. */
  let storyMemories = $state<StoryMemoryEntry[] | null>(null);
  /** The stories waiting for a typed confirmation. */
  let toClear = $state<StoryMemoryEntry[] | null>(null);
  let clearing = $state(false);
  let clearResult = $state<string | null>(null);
  let clearError = $state<string | null>(null);

  async function loadStoryMemories() {
    try {
      storyMemories = await listStoryMemories();
    } catch (e) {
      storyMemories ??= [];
      clearError = `Could not list the stories: ${e}`;
    }
  }
  onMount(loadStoryMemories);

  function askToClear(stories: StoryMemoryEntry[]) {
    clearResult = null;
    clearError = null;
    toClear = stories;
  }

  async function clearStories(stories: StoryMemoryEntry[]) {
    clearing = true;
    const cleared: string[] = [];
    const failed: string[] = [];
    for (const story of stories) {
      try {
        // The story being played closes and reopens its own session.
        const playing = $activeStoryMemory;
        if (playing?.storyId === story.story_id) await playing.clear();
        else await clearStoryMemory(story.story_dir);
        cleared.push(story.title);
      } catch (e) {
        failed.push(`${story.title}: ${e}`);
      }
    }
    if (cleared.length > 0) clearResult = `Cleared ${cleared.join(', ')}.`;
    if (failed.length > 0) clearError = `Not cleared. ${failed.join(' ')}`;
    await loadStoryMemories();
    clearing = false;
    toClear = null;
  }

  let unskipError = $state<string | null>(null);

  async function handleUnskip(path: string) {
    unskipError = null;
    try {
      skippedFiles = await unskipFile(path);
    } catch (e) {
      unskipError = String(e);
    }
  }

  function basename(p: string): string {
    return p.split(/[\\/]/).pop() ?? p;
  }

  function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
    return `${Math.round(bytes / (1024 * 1024))} MB`;
  }

  // Change User Folder: a folder picked but not applied yet.
  // undefined = nothing pending; null = back to the default folder.
  let pendingUserFolder = $state<string | null | undefined>(undefined);
  let userFolderBusy = $state(false);
  let userFolderError = $state<string | null>(null);

  const canMoveUserFolder = $derived(!appPaths?.is_dev && !appPaths?.is_portable);

  /** Queued or running model downloads (they write into the user folder). */
  const downloadsRunning = $derived(
    $downloadQueue.some((entry) => entry.state === 'pending' || entry.state === 'active')
  );

  async function handleChooseUserFolder() {
    userFolderError = null;
    try {
      const picked = await pickUserFolder();
      if (picked === null) return;
      if (picked === contentPath) {
        userFolderError = 'That is already the user folder.';
        return;
      }
      pendingUserFolder = picked === appPaths?.default_root ? null : picked;
    } catch (e) {
      userFolderError = String(e);
    }
  }

  // Write the pointer, then restart — paths are fixed for the life of the
  // process, so the new folder is only used after a restart.
  async function applyUserFolder() {
    if (pendingUserFolder === undefined) return;
    userFolderBusy = true;
    userFolderError = null;
    try {
      await setUserFolder(pendingUserFolder);
      await restartApp();
    } catch (e) {
      userFolderError = String(e);
      userFolderBusy = false;
    }
  }

  /** Open a folder in the file manager; a failure goes to the panel's banner. */
  async function reveal(open: () => Promise<unknown>) {
    onError(null);
    try {
      await open();
    } catch (e) {
      onError(String(e));
    }
  }
</script>

<!-- Content -->
<section class="card">
  <h2>Content</h2>
  <p class="panel-hint section-hint">
    Characters, stories, and downloaded AI models live here.
    {#if contentPath}<br /><code>{contentPath}</code>{/if}
  </p>
  {#if pendingUserFolder !== undefined}
    <div class="confirm-inline">
      <span>
        Restart and use <code>{pendingUserFolder ?? appPaths?.default_root}</code>? Nothing is
        copied: move your files there yourself if you want them along.
      </span>
      <button class="btn btn-secondary" disabled={userFolderBusy || downloadsRunning} onclick={applyUserFolder}>Restart Now</button>
      <button class="btn btn-secondary" disabled={userFolderBusy} onclick={() => (pendingUserFolder = undefined)}>Cancel</button>
    </div>
  {:else}
    <div class="confirm-inline">
      <button class="btn btn-secondary" onclick={() => reveal(openContentFolder)}>Open User Folder</button>
      {#if canMoveUserFolder}
        <button class="btn btn-secondary" disabled={downloadsRunning} onclick={handleChooseUserFolder}>Change User Folder…</button>
        {#if appPaths?.is_redirected}
          <button class="btn btn-secondary" disabled={downloadsRunning} onclick={() => (pendingUserFolder = null)}>Use Default Folder</button>
        {/if}
      {/if}
    </div>
  {/if}
  {#if appPaths?.is_dev}
    <p class="panel-hint card-note">Development builds always use the project folder.</p>
  {:else if appPaths?.is_portable}
    <p class="panel-hint card-note">Portable mode always uses the folder next to the app.</p>
  {:else if downloadsRunning}
    <!-- Models download into this folder; a restart would cut them off. -->
    <p class="panel-hint card-note">A model is downloading. The folder can be changed once it finishes.</p>
  {/if}
  {#if userFolderError}<p class="data-error">{userFolderError}</p>{/if}
</section>

<section class="card">
  <h2>Documentation</h2>
  <p class="panel-hint section-hint">
    Want to write your own character or story? Use the full authoring guide with an agent or
    with your own coding skills to create new ones.
  </p>
  <button class="btn btn-secondary" onclick={() => reveal(openDocumentationFolder)}>Go to Documentation Folder</button>
</section>

<section class="card">
  <h2>Logs</h2>
  <p class="panel-hint section-hint">
    Useful for reporting bugs or determining issues with your stories.
    {#if appPaths?.logs}<br /><code>{appPaths.logs}</code>{/if}
  </p>
  <button class="btn btn-secondary" onclick={() => reveal(openLogsFolder)}>Go to Logs Folder</button>
</section>

<!-- AI Models: which chat model stories use; everything technical is
     collapsed under Advanced. `temperature`, `top_p` and `max_tokens`
     have no control because no generation reads them, and `json_grammar`
     has none because it should stay on. The keys are still saved. -->
<section class="card">
  <h2>AI Models</h2>
  <p class="panel-hint section-hint">
    Models you haven't chosen follow the app's built-in defaults, so updates reach you
    automatically. Download chat models and choose the image analysis model in the Model
    Manager.
  </p>

  <div class="field">
    <label for="story-llm-default">Chat model for stories that don't name one</label>
    <select
      id="story-llm-default"
      value={settings.llm.model_path ?? ""}
      onchange={(e) => { settings.llm.model_path = e.currentTarget.value || null; }}
    >
      {#if chatModels.length !== 1 || !settings.llm.model_path}
        <option value="">Ask me before playing</option>
      {/if}
      {#each chatModels as model}
        <option value={model.name}>{model.name}</option>
      {/each}
    </select>
  </div>
  <p class="panel-hint section-hint">
    Some stories name the chat model they were written for. This one is used for all the
    others.
  </p>

  <div class="field">
    <label for="story-llm-override">Use one chat model for every story</label>
    <select
      id="story-llm-override"
      value={settings.llm.story_override_path ?? ""}
      onchange={(e) => { settings.llm.story_override_path = e.currentTarget.value || null; }}
    >
      <option value="">Off: use the model each story names</option>
      {#each chatModels as model}
        <option value={model.name}>{model.name}</option>
      {/each}
    </select>
  </div>
  <p class="panel-hint section-hint">
    Stories use this model even if they name another, and you aren't asked to download
    theirs. The app tells you once per story if the two are very different. A model you
    saved for one story still wins. To undo that, right-click the story.
  </p>

  <div class="field checkbox-field">
    <input id="llm-predictive" type="checkbox" bind:checked={settings.llm.predictive_generation} />
    <label for="llm-predictive">Prepare the Next Scene Early</label>
  </div>
  <p class="panel-hint section-hint">
    Prepares the next scene when the app has high confidence of the next generated
    segment. This causes processing when the system is idle.
  </p>

  {#if contextPressure?.crowded}
    <p class="panel-hint section-hint context-crowded">
      Scenes are close to the limit of what the AI can read at once. Raising Context Size
      under Advanced gives them more room but uses more memory.
    </p>
  {/if}

  <details class="model-section" data-testid="ai-models-advanced">
    <summary>Advanced</summary>
    <div class="field">
      <label for="llm-ctx">Context Size</label>
      <input id="llm-ctx" type="number" min="1024" max="131072" step="1024" bind:value={settings.llm.context_size} />
    </div>
    <p class="panel-hint section-hint">
      How much text the AI can read at once: the character, their memories and the recent
      conversation. Higher uses more memory.
      {#if contextPressure && contextPressure.peak_prompt_tokens > 0}
        The fullest the AI has been so far:
        {contextPressure.peak_prompt_tokens.toLocaleString()} of
        {contextPressure.per_slot_ctx.toLocaleString()}
        ({Math.round(
          (contextPressure.peak_prompt_tokens / contextPressure.per_slot_ctx) * 100
        )}%).
      {/if}
    </p>

    <div class="field">
      <label for="llm-char-slots">Characters Ready at Once</label>
      <input id="llm-char-slots" type="number" min="1" max="8" bind:value={settings.llm.max_character_slots} />
    </div>
    <p class="panel-hint section-hint">
      The app keeps this many characters loaded so they can answer quickly. In a story
      with more, the extra ones share a place and answer more slowly.
      {#if slotVram?.bytes_per_slot}
        Each one uses about {formatBytes(slotVram.bytes_per_slot)} of graphics memory.
      {/if}
      Takes effect the next time a story is started.
    </p>

    <div class="field">
      <label for="llm-gpu">Graphics Card Use (GPU layers)</label>
      <input id="llm-gpu" type="number" min="-1" max="999" bind:value={settings.llm.gpu_layers} />
    </div>
    <p class="panel-hint section-hint">
      -1 = automatic, recommended. 0 = don't use the graphics card (much slower).
      {#if settings.llm.gpu_layers >= 0}
        With a fixed number, the app can't split a large model between the graphics card
        and main memory. Models too large for the graphics card alone need -1.
      {/if}
    </p>

    <div class="field">
      <label for="llm-speculative">Faster Replies (speedup model)</label>
      <select id="llm-speculative" bind:value={settings.llm.speculative_decoding}>
        <option value="auto">Auto (recommended)</option>
        <option value="on">On</option>
        <option value="off">Off</option>
      </select>
    </div>
    <p class="panel-hint section-hint">
      A secondary prediction model (MTP) guesses words and speeds up generations. The
      dialogue is the same whether you use this option or not. This is faster on NVIDIA
      hardware and can be slower on other hardware.
      {#if buildInfo}
        Auto is <strong>{buildInfo.speculation_auto_enabled ? 'on' : 'off'}</strong> on this PC.
      {/if}
    </p>

    {#if modelsConfig}
      <span class="field-title model-files-title">Model files (read-only)</span>
      <p class="panel-hint model-files-hint">
        Where the app downloads its other models. To use a private Hugging Face model or
        your own image instructions, edit <code>userdata/models.yml</code>.
        {#if modelsConfig.hf_token_set}<strong>A Hugging Face access token is set.</strong>{/if}
      </p>
      <div class="field">
        <span class="ro-label">Memory search</span>
        <code class="ro-url">{modelsConfig.text_embedding.model_url}</code>
      </div>
      <div class="field">
        <span class="ro-label">Image analysis</span>
        <code class="ro-url">{modelsConfig.vlm.model_url}</code>
      </div>
      <div class="field">
        <span class="ro-label">Image analysis add-on</span>
        <code class="ro-url">{modelsConfig.vlm.mmproj_url}</code>
      </div>
      <div class="field">
        <span class="ro-label">Image analysis instructions</span>
        <code class="ro-url">
          {modelsConfig.vlm.prompt ? `Custom (models.yml, ${modelsConfig.vlm.prompt.length} chars)` : 'Built-in'}
        </code>
      </div>
      <div class="field">
        <span class="ro-label">Image search (pictures)</span>
        <code class="ro-url">{modelsConfig.clip.visual_url}</code>
      </div>
      <div class="field">
        <span class="ro-label">Image search (words)</span>
        <code class="ro-url">{modelsConfig.clip.textual_url}</code>
      </div>
    {/if}
  </details>
</section>

<!-- Images & Memory -->
<section class="card">
  <h2>Images &amp; Memory</h2>
  <div class="field checkbox-field">
    <input id="auto-analyze" type="checkbox" bind:checked={settings.media_analysis.auto_analyze} />
    <label for="auto-analyze">Play right away, even while images are still being described</label>
  </div>

  <div class="field">
    <span class="field-title">Skipped files</span>
    <p class="panel-hint section-hint">
      Files the app stopped on once and you chose to skip. The app won't open them
      again until you remove them here (stored in <code>userdata/skip_files.json</code>).
    </p>
    {#if skippedFiles.length === 0}
      <p class="panel-hint section-hint">None.</p>
    {:else}
      <ul class="skip-list">
        {#each skippedFiles as path (path)}
          <li>
            <span class="skip-path" title={path}>{basename(path)}</span>
            <button class="btn btn-secondary btn-small" onclick={() => handleUnskip(path)}>Remove</button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if unskipError}
      <p class="data-error" role="alert">{unskipError}</p>
    {/if}
  </div>

  <div class="field clear-memory-field">
    <span class="field-title">Clear Story Memory</span>
    <p class="panel-hint section-hint">
      Each story keeps a record of your conversations. Clearing it lets the story start
      fresh. Your saves, achievements and counters are kept, and so is everything the
      characters themselves remember. To erase a character's memory, right-click them in
      the launcher and choose Reset.
    </p>
    {#if storyMemories === null}
      <p class="panel-hint section-hint">Loading…</p>
    {:else if storyMemories.length === 0}
      {#if !clearError}<p class="panel-hint section-hint">No data for stories yet.</p>{/if}
    {:else}
      <ul class="skip-list" aria-label="Stories with recorded conversations">
        {#each storyMemories as story (story.story_id)}
          <li>
            <span class="story-title">{story.title}</span>
            <button
              class="btn btn-secondary btn-small"
              aria-label={`Clear ${story.title}`}
              onclick={() => askToClear([story])}
            >Clear…</button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if storyMemories?.length || clearResult}
      <div class="panel-actions">
        {#if storyMemories?.length}
          <button class="btn btn-secondary" onclick={() => askToClear(storyMemories ?? [])}>Clear All Stories…</button>
        {/if}
        {#if clearResult}<span class="story-title" role="status">{clearResult}</span>{/if}
      </div>
    {/if}
    {#if clearError}<p class="data-error" role="alert">{clearError}</p>{/if}
  </div>
</section>

{#if toClear}
  {@const stories = toClear}
  <ClearStoryMemoryDialog
    titles={stories.map((story) => story.title)}
    {clearing}
    onConfirm={() => clearStories(stories)}
    onCancel={() => (toClear = null)}
  />
{/if}

<style>
  /* Prompts are close enough to the context ceiling to be worth acting on. */
  .panel-hint.context-crowded { color: #ebcb8b; opacity: 0.9; }

  .model-section { background: #434c5e; border-radius: 8px; padding: 0.75rem 1rem; margin-bottom: 0.5rem; }
  .model-section summary { cursor: pointer; color: #eceff4; font-weight: 500; padding: 0.25rem 0; }
  .model-section .field { margin-top: 0.75rem; }
  .model-files-title { margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid #4c566a; }
  .model-files-hint { margin: 0; }
  .model-files-hint code { font-family: ui-monospace, monospace; }
  .ro-label { display: block; color: #d8dee9; font-size: 0.8rem; margin-bottom: 0.2rem; }
  .ro-url {
    display: block; color: #eceff4; background: #3b4252; border: 1px solid #4c566a;
    padding: 0.35rem 0.55rem; border-radius: 6px; font-size: 0.75rem; word-break: break-all;
  }

  .section-hint { overflow-wrap: anywhere; }
  .card-note { margin: 0.5rem 0 0; }
  .confirm-inline code { font-family: ui-monospace, monospace; background: #434c5e; padding: 0 0.25rem; border-radius: 3px; overflow-wrap: anywhere; }
  .data-error { color: var(--ui-danger-text); font-size: 0.85rem; margin: 0.5rem 0 0; }

  .clear-memory-field { margin-top: 1rem; padding-top: 1rem; border-top: 1px solid #434c5e; }
  .confirm-inline { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
  .confirm-inline span { color: #ebcb8b; font-size: 0.85rem; }
  .skip-list { list-style: none; margin: 0.25rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 0.3rem; }
  .skip-list li { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
  .story-title { color: #eceff4; font-size: 0.9rem; overflow-wrap: anywhere; }
  .skip-path { color: #eceff4; font-size: 0.85rem; font-family: ui-monospace, "SF Mono", Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
