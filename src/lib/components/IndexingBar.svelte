<script lang="ts">
  /**
   * IndexingBar — full-width strips pinned to the top of the window while a
   * background image pass runs. Two independent pipelines, two strips
   * (stacked, each shown only while it runs):
   *
   *   "Describing images" — the launch-time VLM sidecar pass (including the
   *   VLM model load that precedes it); `analysisProgress`.
   *   "Indexing images"   — the CLIP vector build at story open (CPU, batches
   *   of 16 landing on disk); `clipIndexProgress`.
   *
   * Each strip fills left→right; the label inverts as the fill passes under
   * it. Stays put however the page scrolls; +layout pads the content below
   * by the number of visible strips.
   */
  import { analysisProgress, clipIndexProgress } from '$lib/stores/transparencyStore';

  type Strip = { label: string; current: number; total: number; currentFile: string; verb: string; aria: string };

  const strips = $derived.by((): Strip[] => {
    const out: Strip[] = [];
    if ($clipIndexProgress.running) {
      out.push({
        label: $clipIndexProgress.total > 0
          ? `Indexing images ${$clipIndexProgress.current} / ${$clipIndexProgress.total}`
          : 'Indexing images',
        current: $clipIndexProgress.current,
        total: $clipIndexProgress.total,
        currentFile: $clipIndexProgress.currentFile,
        verb: 'Indexing',
        aria: 'Indexing images',
      });
    }
    if ($analysisProgress.running) {
      out.push({
        label: $analysisProgress.total > 0
          ? `Describing images ${$analysisProgress.current} / ${$analysisProgress.total}`
          : 'Describing images',
        current: $analysisProgress.current,
        total: $analysisProgress.total,
        currentFile: $analysisProgress.currentFile,
        verb: 'Describing',
        aria: 'Describing images',
      });
    }
    return out;
  });

  const percent = (s: Strip) => (s.total > 0 ? Math.min(100, (s.current / s.total) * 100) : 0);
  const basename = (p: string) => p.split(/[\\/]/).pop() ?? '';
</script>

{#each strips as strip, i (strip.aria)}
  <div
    class="indexing-bar"
    style="top: calc({i} * var(--indexing-bar-height))"
    role="progressbar"
    aria-label={strip.aria}
    aria-valuemin={0}
    aria-valuemax={strip.total}
    aria-valuenow={strip.current}
    title={basename(strip.currentFile) ? `${strip.verb} ${basename(strip.currentFile)}` : undefined}
  >
    <span class="layer empty">{strip.label}</span>
    <span class="layer filled" style="clip-path: inset(0 {100 - percent(strip)}% 0 0)" aria-hidden="true">{strip.label}</span>
  </div>
{/each}

<style>
  .indexing-bar {
    position: fixed;
    left: 0;
    right: var(--transparency-pane-width, 0);
    height: var(--indexing-bar-height);
    z-index: var(--z-banner);
    overflow: hidden;
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-variant-numeric: tabular-nums;
  }

  .layer {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    white-space: nowrap;
  }

  .empty {
    background: #000;
    color: #88c0d0;
  }

  .filled {
    background: #88c0d0;
    color: #000;
    transition: clip-path 0.3s ease;
  }

  @media (prefers-reduced-motion: reduce) {
    .filled { transition: none; }
  }
</style>
