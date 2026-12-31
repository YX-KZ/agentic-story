<script lang="ts">
  /**
   * CrashStopDialog
   *
   * Shown once on the launcher when the previous run died mid-operation
   * (src-tauri/src/fs/breadcrumb.rs left `logs/in_progress.json` behind).
   * Names the files the app was reading and offers to put them on the skip
   * list so the next Play does not repeat the crash. A story compile is
   * reported but not skippable — nothing auto-opens a story, so the player
   * already controls whether it runs again.
   */

  import type { LastStop, Breadcrumb } from '$lib/bridge';

  interface Props {
    stop: LastStop;
    onSkip: (paths: string[]) => void | Promise<void>;
    onKeep: () => void;
  }

  let { stop, onSkip, onKeep }: Props = $props();

  const SKIPPABLE = new Set(['decode', 'metadata', 'probe', 'video', 'model_load']);

  const KIND_LABEL: Record<string, string> = {
    decode: 'opening the image',
    metadata: 'reading photo metadata from',
    probe: 'checking the media file',
    video: 'reading video frames from',
    model_load: 'loading the model',
    story_compile: 'preparing the story',
  };

  function label(c: Breadcrumb): string {
    return KIND_LABEL[c.kind] ?? `working on (${c.kind})`;
  }

  function basename(p: string): string {
    return p.split(/[\\/]/).pop() ?? p;
  }

  // Unique skippable paths, all pre-selected: the common case is "yes, skip it".
  const skippable = $derived(
    Array.from(new Set(stop.crumbs.filter((c) => SKIPPABLE.has(c.kind)).map((c) => c.path)))
  );
  let selected = $state<Set<string>>(new Set());
  $effect(() => {
    selected = new Set(skippable);
  });

  let working = $state(false);

  function toggle(path: string) {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    selected = next;
  }

  async function handleSkip() {
    working = true;
    try {
      await onSkip(Array.from(selected));
    } finally {
      working = false;
    }
  }
</script>

<div class="confirm-overlay">
  <div class="confirm-dialog dialog-wide" role="dialog" aria-modal="true" aria-label="The app stopped unexpectedly last time" tabindex="-1">
    <h2 class="dialog-title">Last time, Agentic Story stopped unexpectedly</h2>

    {#if stop.unreadable && stop.crumbs.length === 0}
      <p>
        The app was in the middle of reading a file when it stopped, but the note it keeps
        about that was cut short, so the file is unknown. If this happens again with the
        same story or character, the next note will name it.
      </p>
      <div class="confirm-actions">
        <button class="btn btn-primary" data-pad-back onclick={onKeep}>OK</button>
      </div>
    {:else}
      <p>
        It was working on the following when it stopped. A file that crashes the app once
        will usually do it again. Skipped files are never read again until you remove them
        under <strong>Settings → Data → Skipped files</strong>.
      </p>

      <ul class="crumbs">
        {#each stop.crumbs as c (c.kind + c.path)}
          <li>
            {#if SKIPPABLE.has(c.kind)}
              <label class="crumb-row">
                <input
                  type="checkbox"
                  checked={selected.has(c.path)}
                  onchange={() => toggle(c.path)}
                  disabled={working}
                />
                <span class="crumb-text">
                  <span class="crumb-kind">{label(c)}</span>
                  <span class="crumb-file" title={c.path}>{basename(c.path)}</span>
                </span>
              </label>
            {:else}
              <div class="crumb-row">
                <span class="crumb-text">
                  <span class="crumb-kind">{label(c)}</span>
                  <span class="crumb-file" title={c.path}>{basename(c.path)}</span>
                  <span class="crumb-note">(can't be skipped: it only runs when you press Play)</span>
                </span>
              </div>
            {/if}
          </li>
        {/each}
      </ul>

      <div class="confirm-actions">
        <button
          class="btn btn-go"
          disabled={working || selected.size === 0}
          onclick={handleSkip}
        >
          {working ? 'Saving…' : `Skip ${selected.size} file${selected.size === 1 ? '' : 's'}`}
        </button>
        <button class="btn btn-stop" data-pad-back disabled={working} onclick={onKeep}>Keep them</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .crumbs {
    list-style: none;
    margin: 0 0 1rem;
    padding: 0;
    max-height: 40vh;
    overflow-y: auto;
  }

  .crumb-row {
    display: flex;
    gap: 0.6rem;
    align-items: flex-start;
    padding: 0.4rem 0.5rem;
    border-radius: 6px;
    cursor: default;
  }

  label.crumb-row {
    cursor: pointer;
  }

  label.crumb-row:hover {
    background: rgba(255, 255, 255, 0.05);
  }

  .crumb-text {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }

  .crumb-kind {
    color: #88c0d0;
    font-size: 0.8rem;
  }

  .crumb-file {
    color: #eceff4;
    font-size: 0.9rem;
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
    word-break: break-all;
  }

  .crumb-note {
    color: #a3abb8;
    font-size: 0.78rem;
  }
</style>
