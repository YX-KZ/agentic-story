<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    metronomeDisplay,
    type MetronomeDisplayState,
  } from "$lib/stores/timerDisplayStore";
  import type { MetronomeState } from "$lib/metronome";

  // Rendered in two places: the corner pip lives in StoryPlayer's top-right
  // rail; the full-screen beat glow stays at top level so it keeps its low
  // global z-index. `part` selects which piece this instance renders.
  let { part = "both" }: { part?: "pip" | "flash" | "both" } = $props();

  let metronomes: MetronomeState[] = $state([]);
  let beatActive = $state(false);
  let beatAccent = $state(false);
  let lastBeatId = 0;
  let fadeTimeout: ReturnType<typeof setTimeout> | null = null;

  const unsubscribe = metronomeDisplay.subscribe((value: MetronomeDisplayState) => {
    metronomes = value.metronomes;

    // Trigger visual flash on every beat
    if (value.lastBeat && value.lastBeat.beat !== lastBeatId) {
      lastBeatId = value.lastBeat.beat;
      beatAccent = value.lastBeat.accent > 1;
      beatActive = true;

      // Clear previous fade timeout
      if (fadeTimeout !== null) clearTimeout(fadeTimeout);

      // Flash on for ~40% of the beat interval, then snap off
      const bpm = value.metronomes[0]?.bpm ?? 120;
      const flashMs = Math.max(60, Math.min(180, 60000 / bpm * 0.35));
      fadeTimeout = setTimeout(() => {
        beatActive = false;
      }, flashMs);
    }
  });

  onDestroy(() => {
    unsubscribe();
    if (fadeTimeout !== null) clearTimeout(fadeTimeout);
  });

  function hasActiveMetronome(): boolean {
    return metronomes.some((m: MetronomeState) => m.running);
  }
</script>

{#if hasActiveMetronome()}
  {#if part !== "flash"}
    <div
      class="metronome-overlay"
      role="status"
      aria-label="Metronome active"
      aria-live="off"
    >
      <!-- Beat pip — pulses on EVERY beat -->
      <div class="metronome-pip">
        <div
          class="pip-dot"
          class:pip-on={beatActive}
          class:pip-accent={beatActive && beatAccent}
        ></div>
      </div>

      <!-- BPM label -->
      {#each metronomes.filter((m: MetronomeState) => m.running) as metro (metro.id)}
        <span class="metronome-bpm">{metro.bpm} BPM</span>
      {/each}
    </div>
  {/if}

  {#if part !== "pip"}
    <!-- Full-screen edge flash on every beat -->
    <div
      class="metronome-edge-flash"
      class:edge-on={beatActive}
      class:edge-accent={beatActive && beatAccent}
      aria-hidden="true"
    ></div>
  {/if}
{/if}

<style>
  /* --- Custom properties for re-skinning --- */
  .metronome-overlay {
    --metro-color: #88c0d0;
    --metro-accent-color: #ebcb8b;
    --metro-text: #d8dee9;
    --metro-pip-size: 18px;
  }

  /* --- Pip container — a flow child of StoryPlayer's top-right corner rail,
     which handles anchoring/stacking, so it does not self-position. --- */
  .metronome-overlay {
    z-index: var(--z-corner);
    display: flex;
    align-items: center;
    gap: 0.5rem;
    pointer-events: none;
  }

  /* --- Pip indicator --- */
  .metronome-pip {
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .pip-dot {
    width: var(--metro-pip-size);
    height: var(--metro-pip-size);
    border-radius: 50%;
    background: var(--metro-color);
    opacity: 0.2;
    transform: scale(0.7);
    transition: opacity 0.04s ease-out, transform 0.04s ease-out, background 0.04s ease-out;
  }

  /* Every beat: full brightness + pop */
  .pip-dot.pip-on {
    opacity: 1;
    transform: scale(1);
    box-shadow: 0 0 8px var(--metro-color);
  }

  /* Accent beat: slightly bigger + gold color */
  .pip-dot.pip-accent {
    background: var(--metro-accent-color);
    transform: scale(1.25);
    box-shadow: 0 0 12px var(--metro-accent-color);
  }

  /* --- BPM label --- */
  .metronome-bpm {
    font-size: 0.75rem;
    color: var(--metro-text);
    opacity: 0.5;
    font-variant-numeric: tabular-nums;
  }

  /* --- Edge flash (screen border glow on every beat). Rendered at top level
     in StoryPlayer (not in the corner rail) so it keeps its low global
     z-index and stays full-screen behind the UI. --- */
  .metronome-edge-flash {
    position: absolute;
    inset: 0;
    z-index: var(--z-metronome-flash);
    pointer-events: none;
    box-shadow: inset 0 0 0 0 transparent;
    transition: box-shadow 0.04s ease-out;
  }

  /* Normal beat: subtle blue edge glow */
  .metronome-edge-flash.edge-on {
    box-shadow: inset 0 0 30px 2px rgba(136, 192, 208, 0.12);
  }

  /* Accent beat: warmer, slightly stronger */
  .metronome-edge-flash.edge-accent {
    box-shadow: inset 0 0 40px 3px rgba(235, 203, 139, 0.18);
  }

  /* --- Reduced motion --- */
  @media (prefers-reduced-motion: reduce) {
    .pip-dot {
      transition: none;
      transform: none !important;
    }
    .metronome-edge-flash {
      transition: none;
    }
  }

  /* Settings > Reduce Motion mirrors the OS-level preference */
  :global(html[data-reduce-motion]) .pip-dot {
    transition: none;
    transform: none !important;
  }
  :global(html[data-reduce-motion]) .metronome-edge-flash {
    transition: none;
  }
</style>
