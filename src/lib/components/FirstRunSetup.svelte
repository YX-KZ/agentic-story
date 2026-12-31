<script lang="ts">
  /**
   * First-launch setup, in two screens. The first asks one question: may the
   * app contact Hugging Face? Yes or No. The second lists the models (chat,
   * memory search, image search) by name, with the defaults recommended for
   * this computer, their sizes, a total and one Download button.
   *
   * Shown by itself once, on a launch with no chat model installed; the
   * Model Manager's "Guided setup…" opens it again. No network request is
   * made before Yes, and nothing is downloaded before Download.
   *
   * Downloads go onto the shared queue, which the Model Manager runs. After
   * Download the dialog can be closed; a strip shows the progress.
   */
  import { onDestroy, onMount } from 'svelte';
  import {
    browseChatModels,
    getModelsConfig,
    getSettings,
    isTauriRuntime,
    listModels,
    listModelStatus,
    saveSettings,
    type ChatModelBrowse,
    type ChatModelOption,
    type DownloadProgress,
  } from '$lib/bridge';
  import { downloadProgress, downloadQueue, setupScreenOpen, setupScreenRequest, type QueuedDownload } from '$lib/stores/downloadStore';
  import { openOverlay } from '$lib/stores/overlayStore';
  import { LIGHT_SPILL_TITLE, SLOWER_TITLE, fitsOnThisPc, fitsSlower } from '$lib/fitBadge';
  import {
    SETUP_CHAT_REPO,
    formatModelSize,
    formatTotal,
    neededRoles,
    offeredOptions,
    queueSetup,
    recommendedOption,
    setupLadder,
    type NeededRole,
  } from '$lib/setup/firstRun';

  type Step = 'ask' | 'looking' | 'ready' | 'waiting';


  let open = $state(false);
  let step = $state<Step>('ask');
  let roles = $state<NeededRole[]>([]);
  let roleChecked = $state<Record<string, boolean>>({});
  let ladder = $state<ChatModelBrowse | null>(null);
  let steppedDown = $state(false);
  let options = $state<ChatModelOption[]>([]);
  let chatChoice = $state<string | null>(null);
  /** Unticked means "no chat model for now". */
  let chatChecked = $state(false);
  /** The list of every size; closed until asked for. */
  let sizesOpen = $state(false);
  let lookupError = $state<string | null>(null);

  // The strip: only for downloads this screen started, in this session.
  let started = $state(false);
  let stripDismissed = $state(false);
  let queue = $state<QueuedDownload[]>([]);
  let progress = $state<DownloadProgress | null>(null);
  let doneTimer: ReturnType<typeof setTimeout> | null = null;

  const chatOption = $derived(options.find((option) => option.path === chatChoice) ?? null);
  const chatWanted = $derived(chatChecked && chatOption !== null && !chatOption.installed);
  const hasRecommended = $derived(options.some(isRecommended));
  const pickedRoles = $derived(roles.filter((role) => roleChecked[role.role]));
  const pickedSizes = $derived([
    ...pickedRoles.map((role) => role.bytes),
    ...(chatWanted && chatOption ? [chatOption.total_bytes] : []),
  ]);
  const nothingPicked = $derived(pickedSizes.length === 0);

  const busy = $derived(queue.some((entry) => entry.state === 'pending' || entry.state === 'active'));
  const active = $derived(queue.find((entry) => entry.state === 'active') ?? null);
  const waitingCount = $derived(queue.filter((entry) => entry.state === 'pending').length);
  const failed = $derived(queue.filter((entry) => entry.state === 'failed'));
  const stripVisible = $derived(started && !open && !stripDismissed && queue.length > 0);

  /** Same rule as the model selector: never recommend what may not fit. */
  function isRecommended(option: ChatModelOption): boolean {
    return option.recommended && option.fit.verdict !== 'wont_fit' && option.fit.verdict !== 'tight_spill';
  }

  const unsubQueue = downloadQueue.subscribe((entries) => {
    const wasBusy = busy;
    queue = entries;
    const nowBusy = entries.some((entry) => entry.state === 'pending' || entry.state === 'active');
    // Everything landed: say so for a moment, then get out of the way.
    if (started && wasBusy && !nowBusy && !entries.some((entry) => entry.state === 'failed')) {
      doneTimer = setTimeout(() => (stripDismissed = true), 8000);
    }
  });
  const unsubProgress = downloadProgress.subscribe((p) => (progress = p));

  // One prompt at a time: the launcher holds its own back while this is up.
  $effect(() => setupScreenOpen.set(open));
  const unsubRequest = setupScreenRequest.subscribe((asked) => {
    if (!asked) return;
    setupScreenRequest.set(false);
    void show();
  });

  onMount(async () => {
    // Browser dev mode has no backend to ask.
    if (!isTauriRuntime()) return;
    try {
      const settings = await getSettings();
      if (settings.ui.setup_seen) return;
      // A player who already has a chat model is not a first launch. They
      // are asked about missing models at Play instead.
      if (settings.llm.model_path || (await listModels()).length > 0) return;
      await show();
    } catch (e) {
      console.warn('[setup] first-launch check failed', e);
    }
  });

  onDestroy(() => {
    unsubQueue();
    unsubProgress();
    unsubRequest();
    setupScreenOpen.set(false);
    if (doneTimer) clearTimeout(doneTimer);
  });

  /** Open at the first step. Local reads only. */
  async function show() {
    lookupError = null;
    ladder = null;
    options = [];
    chatChoice = null;
    chatChecked = false;
    sizesOpen = false;
    step = 'ask';
    try {
      roles = neededRoles(await listModelStatus());
      roleChecked = Object.fromEntries(roles.map((role) => [role.role, true]));
    } catch (e) {
      console.warn('[setup] could not read model status', e);
      roles = [];
    }
    open = true;
  }

  /** The one network request before Download: the repo's list of sizes. */
  async function lookUpSizes() {
    step = 'looking';
    lookupError = null;
    try {
      const config = await getModelsConfig();
      // A family the player chose in models.yml wins over the samples'.
      const repo = config.chat_repo_overridden ? config.chat_llm.repo : SETUP_CHAT_REPO;
      const browse = await browseChatModels(repo, { allowFallback: true });
      ladder = setupLadder(browse);
      steppedDown = browse.fallback !== null;
      options = offeredOptions(ladder);
      // The default is the size recommended for this computer. With none
      // recommended the player picks from the list, or downloads none now.
      const recommended = recommendedOption(ladder);
      const pick =
        (recommended && options.includes(recommended) ? recommended : null) ??
        options.find((option) => option.installed) ??
        null;
      chatChoice = pick?.path ?? null;
      chatChecked = pick !== null;
      // Nothing to show on one line: open the list so a size can be picked.
      sizesOpen = pick === null;
      step = 'ready';
    } catch (e) {
      lookupError = String(e);
      step = 'ask';
    }
  }

  async function markSeen() {
    try {
      const settings = await getSettings();
      if (settings.ui.setup_seen) return;
      settings.ui.setup_seen = true;
      await saveSettings(settings);
    } catch (e) {
      console.warn('[setup] could not save settings', e);
    }
  }

  /** An installed size was picked: nothing to download, just use it. */
  async function adoptInstalled(option: ChatModelOption) {
    try {
      const settings = await getSettings();
      if (settings.llm.model_path) return;
      settings.llm.model_path = option.path.split('/').pop() ?? option.path;
      await saveSettings(settings);
    } catch (e) {
      console.warn('[setup] could not save the chat model choice', e);
    }
  }

  async function download() {
    await markSeen();
    if (chatChecked && chatOption?.installed) await adoptInstalled(chatOption);
    queueSetup(pickedRoles, chatWanted && chatOption && ladder ? { ladder, option: chatOption } : null);
    started = true;
    stripDismissed = false;
    if (doneTimer) clearTimeout(doneTimer);
    step = 'waiting';
  }

  async function notNow() {
    open = false;
    await markSeen();
  }

  function close() {
    if (step === 'waiting') open = false;
    else void notNow();
  }

  function goTo(panel: 'settings' | 'model-manager') {
    open = false;
    openOverlay(panel);
  }

  function stripText(): string {
    if (busy) {
      const name = active?.label ?? 'Starting';
      const percent = progress && active && progress.bytes_total > 0 ? ` ${progress.percent.toFixed(0)}%` : '';
      const more = waitingCount > 0 ? `, ${waitingCount} waiting` : '';
      return `Downloading: ${name}${percent}${more}`;
    }
    if (failed.length > 0) {
      return `A download stopped (${failed.map((entry) => entry.label).join(', ')}). You can still play; open the Model Manager to try again.`;
    }
    return 'Models are ready.';
  }
</script>

{#snippet optionName(option: ChatModelOption)}
  <span class="quant-name">
    {#if option.bits_per_weight}
      <span class="quant-bits">{option.bits_per_weight}-Bit</span>
      <span class="quant-real">({option.label})</span>
    {:else}
      {option.label}
    {/if}
  </span>
{/snippet}

<!-- The model selector's tags and colours. -->
{#snippet optionTags(option: ChatModelOption)}
  {#if isRecommended(option)}<span class="quant-tag recommended">Recommended</span>{/if}
  {#if fitsOnThisPc(option.fit)}
    <span class="quant-tag fits" title={option.fit.light_spill ? LIGHT_SPILL_TITLE : undefined}>Fits on This PC</span>
  {:else if fitsSlower(option.fit)}
    <span class="quant-tag spill" title={SLOWER_TITLE}>Fits — Slower</span>
  {:else if option.fit.verdict === 'tight_spill'}
    <span class="quant-tag warn" title="The part of this model that runs from system RAM needs most of what this machine can spare. It should load; little is left for anything else.">May Not Fit — RAM</span>
  {/if}
  {#if option.heavily_compressed}
    <span class="quant-tag muted" title="Squeezed to a much smaller size. It runs, but the writing is a little rougher.">Heavily compressed</span>
  {/if}
  {#if option.installed}<span class="quant-tag installed">Downloaded</span>{/if}
{/snippet}

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="confirm-overlay" role="presentation" onclick={close}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div
      class="confirm-dialog dialog-wide"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-title"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
    >
      {#if step === 'waiting'}
        <h2 id="setup-title" class="dialog-title info">Downloading</h2>
        <p>
          The downloads run in the background and continue if you close this. A story can
          start once they finish. While you wait:
        </p>
        <div class="setup-while">
          <button class="btn btn-secondary" onclick={() => goTo('settings')}>
            Open Settings
            <small>Your Stable Identity, text size and display, controller and input</small>
          </button>
          <button class="btn btn-secondary" onclick={() => goTo('model-manager')}>
            Show the downloads
            <small>Progress, pause and resume, in the Model Manager</small>
          </button>
          <button class="btn btn-primary" data-pad-back onclick={close}>
            Browse stories and characters
          </button>
        </div>
      {:else if step === 'ready'}
        <h2 id="setup-title" class="dialog-title">Choose what to download</h2>
        <p>
          {#if hasRecommended}
            These are the recommended defaults for this PC.
          {:else if options.length > 0}
            No chat model size is recommended for this PC. Pick one from the list, or leave
            the chat model for later.
          {:else}
            No size of {ladder?.display_name ?? 'the chat model'} fits this PC. You can pick
            another chat model later in the Model Manager.
          {/if}
        </p>

        <ul class="model-cards">
          <li>
            <label class="model-line">
              {#if options.length > 0}
                <input type="checkbox" bind:checked={chatChecked} disabled={!chatOption} />
              {/if}
              <span class="model-line-name">Chat model: {ladder?.display_name}</span>
              <span class="model-line-size">
                {#if !chatOption}
                  Not selected
                {:else if chatOption.installed}
                  Installed
                {:else}
                  {formatModelSize(chatOption.total_bytes)}
                {/if}
              </span>
            </label>
            <span class="model-line-note">
              Writes what the characters say. Needed to play. From huggingface.co/{ladder?.repo}.
              {#if steppedDown}
                This computer can't hold the larger model the sample stories were written
                for, so the smaller one of the same family is offered.
              {/if}
            </span>
            {#if options.length > 0}
              <!-- Collapsed: the chosen size on one line. Open: every size. -->
              <button
                class="setup-expand"
                aria-expanded={sizesOpen}
                aria-controls="setup-sizes"
                onclick={() => (sizesOpen = !sizesOpen)}
              >
                <span class="setup-caret" aria-hidden="true">{sizesOpen ? '▾' : '▸'}</span>
                {#if chatOption}
                  {@render optionName(chatOption)}
                  {@render optionTags(chatOption)}
                {:else}
                  <span class="quant-name quant-none">No size selected</span>
                {/if}
                <span class="quant-size">{sizesOpen ? 'Fewer options' : 'More options'}</span>
              </button>
              {#if sizesOpen}
                <div id="setup-sizes" class="quant-list" role="radiogroup" aria-label="Chat model size">
                  {#each options as option (option.path)}
                    <label class="quant-row" class:selected={chatChoice === option.path}>
                      <input
                        type="radio"
                        name="setup-chat"
                        value={option.path}
                        bind:group={chatChoice}
                        onchange={() => (chatChecked = true)}
                      />
                      {@render optionName(option)}
                      {@render optionTags(option)}
                      <span class="quant-size">{formatModelSize(option.total_bytes)}</span>
                    </label>
                  {/each}
                </div>
              {/if}
            {/if}
          </li>
          {#each roles as role (role.role)}
            <li>
              <label class="model-line">
                <input type="checkbox" bind:checked={roleChecked[role.role]} />
                <span class="model-line-name">{role.title}: {role.model}</span>
                <span class="model-line-size">{formatModelSize(role.bytes)}</span>
              </label>
              <span class="model-line-note">{role.note}</span>
            </li>
          {/each}
        </ul>

        <p class="setup-total">Total: <strong>{nothingPicked ? 'nothing selected' : formatTotal(pickedSizes)}</strong></p>
        <div class="confirm-actions">
          <button class="btn btn-go" disabled={nothingPicked} onclick={download}>Download</button>
          <button class="btn btn-stop" data-pad-back onclick={notNow}>Not now</button>
        </div>
      {:else}
        <h2 id="setup-title" class="dialog-title">Set up Agentic Story</h2>
        <p>
          Additional AI models are needed before you can use Agentic Story. Do you want to
          download them from Hugging Face?
        </p>

        {#if lookupError}
          <p class="setup-error" role="alert">
            Couldn't reach huggingface.co ({lookupError}). Nothing was downloaded. You can try
            again, or answer No and set up later from the Model Manager.
          </p>
        {/if}

        <div class="confirm-actions">
          <button class="btn btn-go" disabled={step === 'looking'} onclick={lookUpSizes}>
            {step === 'looking' ? 'Contacting Hugging Face…' : lookupError ? 'Try Again' : 'Yes'}
          </button>
          <button class="btn btn-stop" data-pad-back onclick={notNow}>No</button>
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if stripVisible}
  <div class="setup-strip" role="status">
    <span class="setup-strip-text">{stripText()}</span>
    <button class="btn btn-secondary btn-small" onclick={() => openOverlay('model-manager')}>Details</button>
    {#if !busy}
      <button class="btn btn-secondary btn-small" onclick={() => (stripDismissed = true)}>Dismiss</button>
    {/if}
  </div>
{/if}

<style>
  /* Everything shared (dialog, buttons, model cards, size rows and tags) is in
     styles/dialog-system.css. */

  /* The collapsed chat line: caret, chosen size and tags, "More options". */
  .setup-expand {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem;
    row-gap: 0.25rem;
    width: 100%;
    text-align: left;
    background: rgba(216, 222, 233, 0.06);
    border: none;
    border-radius: 6px;
    padding: 0.4rem 0.55rem;
    font-family: inherit;
    font-size: 0.85rem;
    color: var(--ui-text);
    cursor: pointer;
  }

  .setup-expand:hover {
    background: rgba(216, 222, 233, 0.12);
  }

  .setup-caret {
    flex: 0 0 auto;
    width: 0.9rem;
    color: #88c0d0;
  }

  .setup-total {
    text-align: right;
    margin-bottom: 0.75rem;
  }

  .setup-error {
    color: #ebcb8b;
    background: #2e3440;
    border-left: 3px solid #d08770;
    border-radius: 4px;
    padding: 0.6rem 0.8rem;
    overflow-wrap: anywhere;
  }

  .setup-while {
    display: grid;
    gap: 0.6rem;
  }

  /* Full-width rows with a line of explanation under the label. */
  .setup-while button {
    display: grid;
    justify-content: start;
    gap: 0.15rem;
    text-align: left;
  }

  small {
    font-size: var(--font-dialog-note);
    font-weight: 400;
    color: var(--ui-text-soft);
  }

  .setup-strip {
    position: fixed;
    left: 1rem;
    bottom: 1rem;
    max-width: min(560px, calc(100vw - 2rem));
    z-index: calc(var(--z-overlay-panel) - 1);
    display: flex;
    align-items: center;
    gap: 0.75rem;
    background: #3b4252;
    color: #eceff4;
    border: 1px solid #4c566a;
    border-radius: 8px;
    padding: 0.5rem 0.75rem;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
    font-size: 0.9rem;
  }

  .setup-strip-text {
    flex: 1;
    min-width: 0;
  }
</style>
