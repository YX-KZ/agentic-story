<script lang="ts">
  /**
   * The one model screen.
   *
   * Replaces three dialogs — "Story Model Missing", its "Use Alternate
   * Model" sub-view, and the family-mismatch prompt — with a single
   * election. It appears only when the resolver could not settle the model
   * silently (proven models auto-play in preflight), or when the player
   * forces it (right-click "Play with a different model…", alt/shift+Play).
   *
   * Layout follows the request's shape. When the story's model is missing,
   * the author's quant ladder leads ("This story was written for…",
   * recommended row preselected, primary button = Download) with the
   * machine's own models below — proven ones badged, so "it just works" is
   * one click away. When the player's model merely differs in family, their
   * model leads. The primary button is always the answer: Play when the
   * selected row is on disk, Download when it is not.
   *
   * Elections are remembered per REQUESTED family: the checkbox writes the
   * favorite explicitly; a resolver-initiated election with no existing
   * favorite records the pick implicitly after its model loads, so the
   * screen genuinely appears once per family. Player-forced elections never
   * persist without the checkbox.
   */

  import {
    HIDDEN_REASON_LABELS,
    browseChatModels,
    downloadStoryLlmModel,
    listLocalChatModels,
    onDownloadProgress,
    setStoryModelPref,
    type ChatModelBrowse,
    type ChatModelOption,
    type LocalLlmModel,
    type StoryModelPreflight,
  } from '$lib/bridge';
  import { addLogEntry } from '$lib/stores/transparencyStore';
  import { queueIsBusy, queueModelDownload, formatDownloadSize, formatDownloadPercent } from '$lib/stores/downloadStore';
  import { openOverlay } from '$lib/stores/overlayStore';
  import { LIGHT_SPILL_TITLE, SLOWER_TITLE, fitsOnThisPc, fitsSlower } from '$lib/fitBadge';

  let {
    preflight,
    mode,
    loadModel,
    onPlay,
    onClose,
  }: {
    preflight: StoryModelPreflight;
    /** 'resolver' = preflight sent us here; 'override' = the player did. */
    mode: 'resolver' | 'override';
    /** Parent's model loader (loadStoryModelPath) — shows its own progress. */
    loadModel: (modelPath: string) => Promise<boolean>;
    onPlay: () => void;
    onClose: () => void;
  } = $props();

  type Reason = 'unsafe' | 'sha_mismatch' | 'family_mismatch' | 'missing' | 'override';
  const reason: Reason = $derived(
    mode === 'override'
      ? 'override'
      : preflight.status === 'unsafe'
        ? 'unsafe'
        : preflight.status === 'sha_mismatch'
          ? 'sha_mismatch'
          : preflight.status === 'override' || preflight.status === 'ready'
            ? 'family_mismatch'
            : 'missing'
  );

  let browse = $state<ChatModelBrowse | null>(null);
  let browseFailed = $state(false);
  let locals = $state<LocalLlmModel[]>([]);
  let localsLoaded = $state(false);
  let selectedKey = $state<string | null>(null);
  let showHidden = $state(false);
  let rememberChoice = $state(false);
  let working = $state(false);
  let downloadStatus = $state<string | null>(null);
  let errorText = $state<string | null>(null);

  const basename = (p: string) => p.split(/[\\/]/).pop() ?? p;
  /** Local rows read like the ladder: no path, no `.gguf` tail. */
  const displayName = (p: string) => basename(p).replace(/\.gguf$/i, '');

  function formatBytes(bytes: number): string {
    if (!bytes) return '--';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
  }

  // ── Data ────────────────────────────────────────────────────────────

  async function refreshLocals(): Promise<void> {
    try {
      const models = await listLocalChatModels(true);
      locals = models.filter((m) => !m.is_vlm);
    } catch {
      locals = [];
    } finally {
      localsLoaded = true;
    }
  }

  async function refreshBrowse(): Promise<void> {
    if (!preflight.requested_url) return;
    try {
      // A repo-form request browses the REPO, not the file preflight chose
      // from it — otherwise the chosen quant comes back badged "Authored
      // Model". With a fallback: when no size of it is recommendable here,
      // the family's smaller sibling rides along and leads the screen.
      browse = await browseChatModels(preflight.requested_repo ?? preflight.requested_url, {
        allowFallback: true,
      });
      browseFailed = false;
    } catch {
      browseFailed = true;
    }
  }

  /** The ladder the screen leads with: the sibling that stood in, else the
   *  requested repo itself. */
  const primary = $derived<ChatModelBrowse | null>(browse?.fallback ?? browse);
  /** The requested repo's own ladder when a sibling stood in — kept behind
   *  an expansion, verdicts and all, for a player who knows better. */
  const requestedLadder = $derived<ChatModelBrowse | null>(browse?.fallback ? browse : null);
  let showRequested = $state(false);
  const allOptions = $derived<ChatModelOption[]>([
    ...(primary?.options ?? []),
    ...(requestedLadder?.options ?? []),
  ]);
  /** Which ladder a row belongs to — the queue needs its repo and extras. */
  function ladderFor(option: ChatModelOption): ChatModelBrowse | null {
    return requestedLadder?.options.includes(option) ? requestedLadder : primary;
  }

  $effect(() => {
    void refreshLocals();
    void refreshBrowse();
  });

  /**
   * The ladder, curated down to a handful of real choices: the authored
   * quant leads, already-downloaded sizes ride directly below it, and the
   * recommendation (plus its nearest fitting neighbors) fills to about four
   * rows. Everything else — including won't-fit sizes — waits behind
   * "Show more sizes".
   */
  const visibleOptions = $derived.by(() => {
    const options = primary?.options ?? [];
    if (showHidden) return options;
    const picked = new Set<string>(
      options
        .filter((o) => o.authored || o.installed || o.recommended)
        .map((o) => o.path)
    );
    const anchor =
      options.find((o) => o.recommended) ?? options.find((o) => !o.hidden_reason);
    const fillers = options
      .filter((o) => !picked.has(o.path) && !o.hidden_reason)
      .sort(
        (a, b) =>
          Math.abs(a.total_bytes - (anchor?.total_bytes ?? 0)) -
          Math.abs(b.total_bytes - (anchor?.total_bytes ?? 0))
      );
    for (const filler of fillers) {
      if (picked.size >= 4) break;
      picked.add(filler.path);
    }
    const rowKey = (o: ChatModelOption) => (o.authored ? 0 : o.installed ? 1 : 2);
    return options
      .filter((o) => picked.has(o.path))
      .sort((a, b) => rowKey(a) - rowKey(b) || a.total_bytes - b.total_bytes);
  });
  const hiddenCount = $derived(
    (primary?.options ?? []).length - visibleOptions.length
  );

  /** Ladder basenames, to keep the local sections free of duplicates. */
  const ladderNames = $derived(
    new Set(allOptions.map((o) => basename(o.path)))
  );
  /** One section for everything installed that isn't a ladder row —
   *  verified models first, tags carry the difference. */
  const localsOffLadder = $derived(
    locals
      .filter((m) => !ladderNames.has(basename(m.relative_path)))
      .toSorted((a, b) => {
        const verified = (m: LocalLlmModel) => (m.verdict === 'proven' ? 0 : 1);
        return verified(a) - verified(b) || a.relative_path.localeCompare(b.relative_path);
      })
  );

  /** A local model matching an installed ladder row, for Play routing. */
  function localForOption(option: ChatModelOption): LocalLlmModel | null {
    return locals.find((m) => basename(m.relative_path) === basename(option.path)) ?? null;
  }

  function localVerdictForOption(option: ChatModelOption): string | null {
    return localForOption(option)?.verdict ?? null;
  }

  function isRecommended(option: ChatModelOption): boolean {
    const verdict = localVerdictForOption(option);
    return (
      option.recommended &&
      option.fit.verdict !== 'wont_fit' &&
      option.fit.verdict !== 'tight_spill' &&
      verdict !== 'unsupported' &&
      verdict !== 'refuted'
    );
  }

  /** Whether a row's fit chips may be shown at all: not for a file this
   *  machine has refused, and not for a row hidden for another reason. */
  function fitChipsApply(option: ChatModelOption): boolean {
    const verdict = localVerdictForOption(option);
    return !option.hidden_reason && verdict !== 'unsupported' && verdict !== 'refuted';
  }

  /** Installed ladder rows use the same key for display and preselection. */
  function keyForLocal(model: LocalLlmModel): string {
    const option = allOptions.find(
      (o) => o.installed && localForOption(o)?.relative_path === model.relative_path
    );
    return option ? `remote:${option.path}` : `local:${model.relative_path}`;
  }

  const selectedOption = $derived(
    selectedKey?.startsWith('remote:')
      ? allOptions.find((o) => `remote:${o.path}` === selectedKey) ?? null
      : null
  );
  const selectedLocal = $derived(
    selectedKey?.startsWith('local:')
      ? locals.find((m) => `local:${m.relative_path}` === selectedKey) ?? null
      : selectedOption?.installed
        ? localForOption(selectedOption)
        : null
  );
  /** True when pressing the primary button means downloading first. */
  const needsDownload = $derived(selectedOption !== null && selectedLocal === null);

  // Preselect once the data is in: the row the player would pick anyway.
  let preselected = false;
  $effect(() => {
    if (preselected || !localsLoaded || (!browse && !browseFailed && preflight.requested_url)) return;
    if (locals.length === 0 && !browse) return;
    preselected = true;
    selectedKey = initialSelection();
  });

  /** The parameter count in a model name ("26b", "31b", "e4b"): the same
   *  token the resolver compares (`param_size_token` in download.rs). */
  function paramSize(nameOrUrl: string): string | null {
    const tokens = basename(nameOrUrl).toLowerCase().split(/[-_.]/);
    return tokens.find((t) => /^[a-z]?[\dx]+b$/.test(t)) ?? null;
  }

  function initialSelection(): string | null {
    if (reason === 'sha_mismatch' && preflight.candidate_model) {
      return keyForLocal(preflight.candidate_model);
    }
    if ((reason === 'family_mismatch' || reason === 'override') && preflight.model_path) {
      const mine = locals.find((m) => m.relative_path === preflight.model_path);
      if (mine) return keyForLocal(mine);
    }
    // A recommended quant that is ALREADY DOWNLOADED is the one-click
    // answer — no reason to make the player find and click it themselves.
    const downloadedRec = allOptions.find(
      (o) => isRecommended(o) && o.installed && localForOption(o)
    );
    if (downloadedRec) return `remote:${downloadedRec.path}`;
    // Same-family local the resolver would not auto-play (never-run, or a
    // lower quant): preselect the best of them — "known good, one click".
    // Family alone is not enough: a dense 31B on disk is no stand-in for the
    // 26B-A4B the story asked for. Another size leads only when there is no
    // ladder to download from (offline).
    const family = preflight.requested_family;
    const sameFamily = !family
      ? []
      : localsOffLadder
          .concat(locals.filter((m) => ladderNames.has(basename(m.relative_path))))
          .filter((m) => m.family === family)
          .filter((m) => m.verdict !== 'refuted' && m.verdict !== 'unsupported')
          .sort((a, b) => {
            const proven = (m: LocalLlmModel) => (m.verdict === 'proven' ? 1 : 0);
            return proven(b) - proven(a) || b.size_bytes - a.size_bytes;
          });
    const requestedSize = paramSize(preflight.inferred_filename ?? preflight.requested_url ?? '');
    const sameSize = sameFamily.find((m) => paramSize(m.relative_path) === requestedSize);
    if (sameSize) return keyForLocal(sameSize);
    const ladder = primary?.options ?? [];
    const pick =
      ladder.find(isRecommended) ?? ladder.find((o) => !o.hidden_reason) ?? ladder[0];
    if (pick) return `remote:${pick.path}`;
    if (sameFamily[0]) return keyForLocal(sameFamily[0]);
    const anyLocal = locals.find((m) => m.verdict === 'proven') ?? locals[0];
    return anyLocal ? `local:${anyLocal.relative_path}` : null;
  }

  // ── Actions ─────────────────────────────────────────────────────────

  async function persistChoice(modelPath: string, allowImplicit = true) {
    const explicit = rememberChoice;
    // A resolver-triggered election with no standing choice remembers the
    // answer implicitly — that is what makes the screen appear once per
    // story. A forced election (override mode) only persists when asked,
    // and a queued download persists nothing implicit (it hasn't run yet).
    const implicit =
      allowImplicit && !explicit && mode === 'resolver' && !preflight.family_warning_suppressed;
    if (!explicit && !implicit) return;
    try {
      await setStoryModelPref(preflight.story_id, modelPath, {
        implicit,
      });
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'info',
        source: 'story_model_pref',
        message: `${implicit ? 'Remembered' : 'Saved'} model choice for this story: ${basename(modelPath)}`,
        details: { story_id: preflight.story_id, model_path: modelPath, implicit },
      });
    } catch (e) {
      console.warn('[story_model_pref] save failed', e);
    }
  }

  async function playLocal(modelPath: string) {
    working = true;
    errorText = null;
    try {
      const ok = await loadModel(modelPath);
      if (!ok) {
        errorText = 'The model could not be loaded. For details, open the Transparency Pane (Ctrl+D).';
        // The failed load just wrote a run-history entry; re-read so the
        // row's badges tell the truth ("Fits on this PC" must not survive
        // an engine that just refused the file).
        await refreshLocals();
        await refreshBrowse();
        return;
      }
      await persistChoice(modelPath);
      onPlay();
    } finally {
      working = false;
    }
  }

  /**
   * Hand the chosen size to the Model Manager and get out of the way — a
   * multi-gigabyte download is not something to hold a modal open for, and
   * the repo's extras (vision, speedup) are offered on that screen.
   */
  function queueDownload(option: ChatModelOption) {
    const ladder = ladderFor(option);
    if (!ladder) return;
    if (queueIsBusy(basename(option.path))) {
      errorText = 'Another model is downloading — check the Model Manager first.';
      return;
    }
    // The checkbox still means what it says; nothing implicit is written for
    // a model that has not run yet.
    void persistChoice(basename(option.path), false);
    queueModelDownload({
      repo: ladder.repo,
      displayName: ladder.display_name,
      option,
      projector: ladder.projector,
      draft: ladder.draft,
      storyId: preflight.story_id,
    });
    onClose();
    openOverlay('model-manager');
  }

  /**
   * The unverified-source escape hatch. There is no Model Manager path for a
   * URL the browser cannot enumerate, so this one downloads inline (with the
   * player's explicit consent) and plays when it lands.
   */
  async function downloadAnyway(url: string, sha256: string | null, filename: string | null) {
    if (queueIsBusy()) {
      errorText = 'Another model is downloading — check the Model Manager first.';
      return;
    }
    working = true;
    errorText = null;
    downloadStatus = 'Downloading…';
    const unlisten = await onDownloadProgress((p) => {
      if (!filename || p.filename === filename) {
        downloadStatus = `${p.state === 'downloading' ? 'Downloading… ' : ''}${formatDownloadPercent(p)} · ${formatDownloadSize(p)}`;
      }
    });
    try {
      const modelPath = await downloadStoryLlmModel(url, sha256, true);
      downloadStatus = null;
      const ok = await loadModel(modelPath);
      if (!ok) {
        errorText = 'Downloaded, but the model could not be loaded.';
        await refreshLocals();
        await refreshBrowse();
        return;
      }
      await persistChoice(modelPath);
      onPlay();
    } catch (e) {
      errorText = String(e);
    } finally {
      unlisten();
      downloadStatus = null;
      working = false;
    }
  }

  async function confirm() {
    if (working) return;
    if (selectedLocal) {
      await playLocal(selectedLocal.relative_path);
    } else if (selectedOption) {
      if (reason === 'unsafe') {
        await downloadAnyway(
          selectedOption.url,
          selectedOption.sha256,
          basename(selectedOption.path)
        );
      } else {
        queueDownload(selectedOption);
      }
    }
  }

  const headline = $derived(
    reason === 'unsafe'
      ? 'Unsafe Model Download'
      : reason === 'sha_mismatch'
        ? 'Model File Differs'
        : reason === 'family_mismatch'
          ? `This story was written for ${preflight.requested_family ?? 'a different model'}`
          : reason === 'override'
            ? 'Choose a Model'
            : 'Choose a Model for This Story'
  );

  const primaryLabel = $derived(
    working
      ? downloadStatus ?? 'Loading…'
      : needsDownload
        ? reason === 'unsafe'
          ? 'Download Anyway'
          : 'Download'
        : 'Play'
  );
</script>

{#snippet quantRow(option: ChatModelOption)}
  <label class="quant-row" class:selected={selectedKey === `remote:${option.path}`}>
    <input
      type="radio"
      name="selector-row"
      value={`remote:${option.path}`}
      bind:group={selectedKey}
    />
    <span class="quant-name">
      {#if option.bits_per_weight}
        <span class="quant-bits">{option.bits_per_weight}-Bit</span>
        <span class="quant-real">({option.label})</span>
      {:else}
        {option.label}
      {/if}
    </span>
    {#if isRecommended(option)}<span class="quant-tag recommended">Recommended</span>{/if}
    {#if option.authored}<span class="quant-tag authored">Author's choice</span>{/if}
    {#if localVerdictForOption(option) === 'proven'}
      <span class="quant-tag proven">Verified Working</span>
    {:else if fitsOnThisPc(option.fit) && fitChipsApply(option)}
      <span class="quant-tag fits" title={option.fit.light_spill ? LIGHT_SPILL_TITLE : undefined}>Fits on This PC</span>
    {/if}
    {#if fitsSlower(option.fit) && fitChipsApply(option)}
      <span class="quant-tag spill" title={SLOWER_TITLE}>Fits — Slower</span>
    {/if}
    <!-- A fact about the file, beside whatever the fit says: a 3-bit quant
         can be the recommended one here and still be heavily compressed. -->
    {#if option.heavily_compressed}
      <span class="quant-tag muted" title="Squeezed to a much smaller size. It runs, but the writing is a little rougher.">Heavily compressed</span>
    {/if}
    {#if option.installed}<span class="quant-tag installed">Downloaded</span>{/if}
    {#if localVerdictForOption(option) === 'unsupported'}
      <span class="quant-tag warn">Incompatible</span>
    {:else if localVerdictForOption(option) === 'refuted'}
      <span class="quant-tag warn">Ran Out of Memory Here</span>
    {:else if option.fit.verdict === 'wont_fit'}
      <span class="quant-tag warn">Too Large to Fit</span>
    {:else if option.fit.verdict === 'tight_spill'}
      <span class="quant-tag warn" title="The part of this model that runs from system RAM needs most of what this machine can spare. It should load; little is left for anything else.">May Not Fit — RAM</span>
    {:else if option.hidden_reason}
      <span class="quant-tag muted">{HIDDEN_REASON_LABELS[option.hidden_reason]}</span>
    {/if}
    <span class="quant-size">{formatBytes(option.total_bytes)}</span>
  </label>
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="confirm-overlay" role="presentation" onclick={() => !working && onClose()}>
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="confirm-dialog dialog-widest selector-dialog"
    class:dialog-alert={reason === 'unsafe'}
    role="dialog"
    aria-modal="true"
    aria-labelledby="model-selector-title"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
  >
    <button class="dialog-close" data-pad-back title="Cancel" aria-label="Cancel" onclick={onClose}>×</button>

    <h2 id="model-selector-title" class="dialog-title">{headline}</h2>

    <div class="selector-body">
    {#if reason === 'unsafe'}
      <p>
        This story wants a model from an unverified location. Playing one of your own
        models is always safe; downloading from here is at your own risk.
      </p>
      <p class="url-copy">{preflight.requested_url}</p>
      {#if preflight.unsafe_reason}
        <p class="dialog-note">{preflight.unsafe_reason}</p>
      {/if}
    {:else if reason === 'sha_mismatch'}
      <p>
        We found the model, but this is not the exact file the author used for this
        story. It should play fine — continue, or pick another model below.
      </p>
    {:else if reason === 'family_mismatch'}
      <p>
        A different model is about to load. Characters may not sound exactly as the
        author intended — pick which to use.
      </p>
    {:else if reason === 'override'}
      <p>Pick a model for this launch.</p>
    {/if}

    <!-- The author's ladder -->
    {#if preflight.requested_url}
      {#if browse && primary}
        <p class="section-heading">
          {#if requestedLadder}
            This story was written for <strong>{requestedLadder.display_name}</strong> —
            no size of it fits this machine, so
            <strong>{primary.display_name}</strong> is recommended instead
          {:else}
            This story was written for <strong>{primary.display_name}</strong>
          {/if}
          {#if primary.cache_status === 'stale' || requestedLadder?.cache_status === 'stale'}
            <span class="note-inline">(sizes from an older listing — network unreachable)</span>
          {/if}
        </p>
        <div class="quant-list" role="radiogroup" aria-label="Model sizes">
          {#each visibleOptions as option (option.path)}
            {@render quantRow(option)}
          {/each}
        </div>
        {#if hiddenCount > 0}
          <button class="btn-link" onclick={() => (showHidden = !showHidden)}>
            <span class="caret" class:open={showHidden}>▸</span>
            {showHidden ? 'Show fewer sizes' : `Show ${hiddenCount} more sizes`}
          </button>
        {/if}
        {#if requestedLadder}
          <!-- The recommendation can be wrong. A player who knows the larger
               model runs here can still reach it, verdicts and all. -->
          <button class="btn-link" onclick={() => (showRequested = !showRequested)}>
            <span class="caret" class:open={showRequested}>▸</span>
            {showRequested
              ? `Hide ${requestedLadder.display_name} sizes`
              : `Show ${requestedLadder.display_name} sizes anyway`}
          </button>
          {#if showRequested}
            <p class="dialog-note">
              These models need more memory than has been detected on this PC. Download one if
              you know it runs.
            </p>
            <div class="quant-list" role="radiogroup" aria-label="Requested model sizes">
              {#each requestedLadder.options as option (option.path)}
                {@render quantRow(option)}
              {/each}
            </div>
          {/if}
        {/if}
      {:else if browseFailed && reason === 'unsafe'}
        <p class="dialog-note">
          This source can't be browsed for sizes. Your own models below are always
          safe to play.
        </p>
      {:else if browseFailed}
        <p class="dialog-note">
          Couldn't list the story's model sizes (offline?). Your own models below still
          play.
        </p>
      {:else}
        <p class="dialog-note">Checking available sizes…</p>
      {/if}
    {/if}

    <!-- Everything installed that isn't a ladder row: verified first, the
         tags carry the difference. -->
    {#if localsOffLadder.length > 0}
      <p class="section-heading">Also on this machine</p>
      <div class="quant-list" role="radiogroup" aria-label="Installed models">
        {#each localsOffLadder as model (model.relative_path)}
          <label class="quant-row" class:selected={selectedKey === `local:${model.relative_path}`}>
            <input
              type="radio"
              name="selector-row"
              value={`local:${model.relative_path}`}
              bind:group={selectedKey}
            />
            <span class="quant-name">{displayName(model.relative_path)}</span>
            {#if model.verdict === 'proven'}
              <span class="quant-tag proven">Verified Working</span>
            {:else if model.verdict === 'unsupported'}
              <span class="quant-tag warn">Incompatible</span>
            {:else if model.verdict === 'refuted'}
              <span class="quant-tag warn">Ran Out of Memory Here</span>
            {:else if fitsOnThisPc(model.fit)}
              <span class="quant-tag fits" title={model.fit?.light_spill ? LIGHT_SPILL_TITLE : undefined}>Fits on This PC</span>
            {:else if model.fit?.verdict === 'wont_fit'}
              <span class="quant-tag warn">Probably Too Large</span>
            {:else if model.fit?.verdict === 'tight_spill'}
              <span class="quant-tag warn" title="The part of this model that runs from system RAM needs most of what this machine can spare. It should load; little is left for anything else.">May Not Fit — RAM</span>
            {/if}
            {#if fitsSlower(model.fit) && model.verdict !== 'unsupported' && model.verdict !== 'refuted'}
              <span class="quant-tag spill" title={SLOWER_TITLE}>Fits — Slower</span>
            {/if}
            <span class="quant-size">{formatBytes(model.size_bytes)}</span>
          </label>
        {/each}
      </div>
    {/if}

    {#if locals.length === 0 && !preflight.requested_url}
      <p class="dialog-note">No models are installed yet.</p>
    {/if}
    </div>

    {#if preflight.requested_url || locals.length > 0}
      <label class="dialog-check">
        <input type="checkbox" bind:checked={rememberChoice} />
        Don't ask again for this story
      </label>
    {/if}

    {#if errorText}
      <p class="dialog-error">{errorText}</p>
    {/if}

    <div class="confirm-actions">
      <button
        class={['btn', needsDownload && reason === 'unsafe' ? 'btn-stop' : 'btn-go']}
        disabled={working || !selectedKey || (needsDownload && !selectedOption)}
        onclick={confirm}
      >
        {#if working}<span class="btn-spinner" aria-hidden="true"></span>{/if}
        {primaryLabel}
      </button>
      {#if reason === 'unsafe' && !browse && preflight.requested_url}
        <!-- No ladder to pick from: the raw URL is the only download there is. -->
        <button
          class="btn btn-stop"
          disabled={working}
          onclick={() =>
            preflight.requested_url &&
            downloadAnyway(
              preflight.requested_url,
              preflight.requested_sha256,
              preflight.inferred_filename
            )}
        >
          {#if working}<span class="btn-spinner" aria-hidden="true"></span>{/if}
          Download Anyway
        </button>
      {/if}
      <button class="btn btn-secondary" disabled={working} onclick={onClose}>Cancel</button>
    </div>
  </div>
</div>

<style>
  /* .dialog-widest: a row with three chips (Recommended + Fits + Downloaded)
     keeps its size on the same line instead of wrapping. */
  .selector-dialog {
    /* The list scrolls inside .selector-body; the headline and the
       checkbox/actions footer stay pinned, so Play and Cancel are reachable
       at any window size. */
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .selector-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding-right: 0.25rem;
  }

  .url-copy {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.78rem;
    word-break: break-all;
    margin: 0 0 0.75rem;
  }

  .note-inline {
    font-size: 0.75rem;
    opacity: 0.7;
    font-weight: 400;
  }

  .section-heading {
    margin: 0.9rem 0 0.4rem;
  }

  .caret {
    display: inline-block;
    transition: transform 0.15s ease;
  }
  .caret.open {
    transform: rotate(90deg);
  }
</style>
