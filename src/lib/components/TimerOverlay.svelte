<script lang="ts">
  import { onDestroy } from "svelte";
  import { timerDisplay, type TimerDisplayState } from "$lib/stores/timerDisplayStore";
  import type { TimerState } from "$lib/timer";
  import {
    timerProgress as progress,
    formatTimerTime as formatTime,
    timerUrgencyColor as urgencyColor,
    resolveTimerPosition,
  } from "$lib/timerFormat";

  // When `railSlot` is true this instance is rendered inside StoryPlayer's
  // top-right corner rail and only handles the `top_right` placement (flowing
  // beneath the exit ✕ / metronome pip). The default standalone instance
  // handles every OTHER placement, self-positioned. This split is what keeps a
  // top-right timer from overlapping the ✕ without any magic offsets.
  let { railSlot = false }: { railSlot?: boolean } = $props();

  let state = $state<TimerDisplayState>({ timers: [] });

  const unsubscribe = timerDisplay.subscribe((value) => {
    state = value;
  });

  onDestroy(() => {
    unsubscribe();
  });

  /**
   * Get visible timers only (hidden timers have no UI)
   */
  function visibleTimers(): TimerState[] {
    return state.timers.filter(t => t.visible);
  }

  /**
   * Where the overlay sits (user > story > default; see timerFormat). All
   * visible timers share one placement (the first visible timer's). When this
   * resolves to 'bottom' the floating overlay renders nothing — StoryPlayer
   * docks the timer into the dialogue box instead.
   */
  function resolvedPosition(): string {
    return resolveTimerPosition(state.timers, state.appearance);
  }

  /** CSS placement class, e.g. 'pos-bottom-left'. */
  function posClass(): string {
    return 'pos-' + resolvedPosition().replace(/_/g, '-');
  }

  /**
   * Whether THIS instance should render, given its rail role. 'bottom' is always
   * docked into the dialogue box by StoryPlayer (rendered nowhere here). The
   * top-right placement is owned by the rail instance; every other placement by
   * the standalone instance — so exactly one instance ever renders a timer.
   */
  function shouldRender(): boolean {
    if (visibleTimers().length === 0) return false;
    const pos = resolvedPosition();
    if (pos === 'bottom') return false;
    return railSlot ? pos === 'top_right' : pos !== 'top_right';
  }

  /**
   * CSS class modifiers for urgency animation
   */
  function urgencyClass(timer: TimerState): string {
    const p = progress(timer);
    if (p > 0.25 || timer.urgency === 'none') return '';
    if (timer.urgency === 'pulse') return 'urgency-pulse';
    if (timer.urgency === 'heartbeat') return 'urgency-heartbeat';
    return '';
  }

  /**
   * SVG arc path for circular timer.
   * Draws a clockwise arc from 12 o'clock position.
   */
  function arcPath(fraction: number): string {
    if (fraction <= 0) return '';
    if (fraction >= 1) return 'M 50 6 A 44 44 0 1 1 49.999 6';
    const angle = fraction * 2 * Math.PI;
    const x = 50 + 44 * Math.sin(angle);
    const y = 50 - 44 * Math.cos(angle);
    const largeArc = fraction > 0.5 ? 1 : 0;
    return `M 50 6 A 44 44 0 ${largeArc} 1 ${x.toFixed(2)} ${y.toFixed(2)}`;
  }
</script>

<!-- 'bottom' is rendered docked inside the dialogue box by StoryPlayer; the
     top-right placement flows in the corner rail (railSlot); every other
     placement is self-positioned by the standalone instance. -->
{#if shouldRender()}
  <div
    class="timer-overlay {posClass()}"
    class:in-rail={railSlot}
    class:high-contrast={state.appearance?.high_contrast === true}
    style={state.appearance?.opacity != null ? `opacity: ${state.appearance.opacity};` : ''}
    role="status"
    aria-label="Active timers"
  >
    {#each visibleTimers() as timer (timer.id)}
      {@const p = progress(timer)}
      {@const timeStr = formatTime(timer)}
      {@const color = urgencyColor(timer)}
      {@const uClass = urgencyClass(timer)}

      {#if timer.style === 'bar'}
        <div class="timer-bar {uClass}" aria-label="{timer.name}: {timeStr} remaining">
          <div class="timer-bar-track">
            <div
              class="timer-bar-fill"
              style="width: {p * 100}%; background: {color};"
            ></div>
          </div>
          <span class="timer-bar-label">{timeStr}</span>
          {#if timer.paused}
            <span class="timer-paused-badge">PAUSED</span>
          {/if}
        </div>

      {:else if timer.style === 'arc'}
        <div class="timer-arc {uClass}" aria-label="{timer.name}: {timeStr} remaining">
          <svg viewBox="0 0 100 100" class="timer-arc-svg">
            <circle cx="50" cy="50" r="44" class="timer-arc-track" />
            <path d={arcPath(p)} class="timer-arc-fill" style="stroke: {color};" />
          </svg>
          <span class="timer-arc-label">{timeStr}</span>
          {#if timer.paused}
            <span class="timer-paused-badge">PAUSED</span>
          {/if}
        </div>

      {:else if timer.style === 'digital'}
        <div class="timer-digital {uClass}" style="color: {color};" aria-label="{timer.name}: {timeStr} remaining">
          <span class="timer-digital-value">{timeStr}</span>
          {#if timer.paused}
            <span class="timer-paused-badge">PAUSED</span>
          {/if}
        </div>

      {:else if timer.style === 'minimal'}
        <div class="timer-minimal {uClass}" data-glass style="color: {color};" aria-label="{timer.name}: {timeStr} remaining">
          <span class="timer-minimal-icon">&#9201;</span>
          <span class="timer-minimal-value">{timeStr}</span>
          {#if timer.paused}
            <span class="timer-paused-badge">P</span>
          {/if}
        </div>
      {/if}
    {/each}
  </div>
{/if}

<style>
  /* --- Container --- */
  .timer-overlay {
    position: absolute;
    z-index: var(--z-corner);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    pointer-events: none;
  }

  /* In the top-right corner rail: drop self-positioning and flow as a rail
     child (the rail anchors/stacks it beneath the exit ✕ — no offsets needed). */
  .timer-overlay.in-rail {
    position: static;
    padding: 0;
    align-items: flex-end;
  }

  /* --- Placement variants (resolved: user setting > story tag > 'top') --- */
  /* Top/bottom span the full width and center their content; corners hug one
     edge so the timer stays clear of a centered media subject. Insets are the
     shared safe-area-aware tokens (overlay-system.css). */
  .timer-overlay.pos-top {
    top: 0; left: 0; right: 0;
    align-items: center;
    padding: var(--overlay-inset-top) var(--overlay-inset-right) 0 var(--overlay-inset-left);
  }
  .timer-overlay.pos-bottom {
    bottom: 0; left: 0; right: 0;
    align-items: center;
    padding: 0 var(--overlay-inset-right) var(--overlay-inset-bottom) var(--overlay-inset-left);
  }
  .timer-overlay.pos-top-left {
    top: 0; left: 0;
    align-items: flex-start;
    padding: var(--overlay-inset-top) 0 0 var(--overlay-inset-left);
  }
  /* Owned by the rail instance (standalone never renders top_right); the rail
     clears the exit ✕, so no manual offset here. */
  .timer-overlay.pos-top-right {
    top: 0; right: 0;
    align-items: flex-end;
    padding: var(--overlay-inset-top) var(--overlay-inset-right) 0 0;
  }
  .timer-overlay.pos-bottom-left {
    bottom: 0; left: 0;
    align-items: flex-start;
    padding: 0 0 var(--overlay-inset-bottom) var(--overlay-inset-left);
  }
  /* Bottom-right: clear the bottom-right controls pill (traffic-light indicator
     / future menu) via the shared allowance token instead of a magic offset. */
  .timer-overlay.pos-bottom-right {
    bottom: 0; right: 0;
    align-items: flex-end;
    padding: 0 var(--overlay-inset-right) calc(var(--overlay-inset-bottom) + var(--exit-button-allowance)) 0;
  }

  /* --- Custom properties for re-skinning --- */
  .timer-overlay {
    --timer-fill: #88c0d0;
    --timer-safe: #a3be8c;
    --timer-warning: #ebcb8b;
    --timer-danger: #bf616a;
    --timer-track: rgba(255, 255, 255, 0.12);
    --timer-text: #eceff4;
    --timer-font: inherit;
    --timer-bar-height: 6px;
    --timer-bar-radius: 3px;
    --timer-bar-width: min(400px, 80%);
    --timer-arc-size: 80px;
    --timer-digital-font-size: 2rem;
    --timer-minimal-font-size: 1rem;
    /* Readability: a subtle dark pill behind each timer and a dark text
       outline keep light digits legible over bright images. Replaces the old
       light "glow" that washed out on light backgrounds. */
    --timer-scrim: rgba(0, 0, 0, 0.34);
    --timer-text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85), 0 0 2px rgba(0, 0, 0, 0.9);
  }

  /* High-contrast (user accessibility override): stronger scrim + outline. */
  .timer-overlay.high-contrast {
    --timer-scrim: rgba(0, 0, 0, 0.66);
    --timer-text-shadow: 0 1px 2px #000, 0 0 3px #000, 0 0 1px #000;
    --timer-track: rgba(255, 255, 255, 0.28);
  }

  /* Each timer sits on a readability pill so light digits stay legible over
     bright images. (Arc is excluded — its fixed circular box + inset label
     don't take padding cleanly; its track ring already provides contrast.) */
  .timer-bar,
  .timer-digital,
  .timer-minimal {
    background: var(--timer-scrim);
    border-radius: 10px;
    padding: 0.3rem 0.6rem;
    backdrop-filter: blur(2px);
  }

  /* --- Bar timer --- */
  .timer-bar {
    width: var(--timer-bar-width);
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .timer-bar-track {
    flex: 1;
    height: var(--timer-bar-height);
    background: var(--timer-track);
    border-radius: var(--timer-bar-radius);
    overflow: hidden;
  }

  .timer-bar-fill {
    height: 100%;
    border-radius: var(--timer-bar-radius);
    transition: width 0.15s linear;
  }

  .timer-bar-label {
    font-family: var(--timer-font);
    font-size: 0.85rem;
    color: var(--timer-text);
    min-width: 2.5rem;
    text-align: right;
    font-variant-numeric: tabular-nums;
    text-shadow: var(--timer-text-shadow);
  }

  /* --- Arc timer --- */
  .timer-arc {
    position: relative;
    width: var(--timer-arc-size);
    height: var(--timer-arc-size);
  }

  .timer-arc-svg {
    width: 100%;
    height: 100%;
  }

  .timer-arc-track {
    fill: none;
    stroke: var(--timer-track);
    stroke-width: 6;
  }

  .timer-arc-fill {
    fill: none;
    stroke-width: 6;
    stroke-linecap: round;
  }

  .timer-arc-label {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--timer-font);
    font-size: 1.1rem;
    font-weight: 600;
    color: var(--timer-text);
    font-variant-numeric: tabular-nums;
    text-shadow: var(--timer-text-shadow);
  }

  /* --- Digital timer --- */
  .timer-digital {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .timer-digital-value {
    font-family: var(--timer-font);
    font-size: var(--timer-digital-font-size);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.05em;
    text-shadow: var(--timer-text-shadow);
  }

  /* --- Minimal timer --- */
  .timer-minimal {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .timer-minimal-icon {
    font-size: var(--timer-minimal-font-size);
  }

  .timer-minimal-value {
    font-family: var(--timer-font);
    font-size: var(--timer-minimal-font-size);
    font-variant-numeric: tabular-nums;
  }

  /* --- Paused badge --- */
  .timer-paused-badge {
    font-size: 0.65rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: var(--timer-text);
    background: rgba(255, 255, 255, 0.15);
    padding: 0.1rem 0.35rem;
    border-radius: 3px;
  }

  /* --- Urgency animations --- */
  .urgency-pulse {
    animation: timer-pulse 0.8s ease-in-out infinite;
  }

  .urgency-heartbeat {
    animation: timer-heartbeat 0.6s ease-in-out infinite;
  }

  @keyframes timer-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.5; }
  }

  @keyframes timer-heartbeat {
    0% { transform: scale(1); }
    15% { transform: scale(1.08); }
    30% { transform: scale(1); }
    45% { transform: scale(1.05); }
    60% { transform: scale(1); }
    100% { transform: scale(1); }
  }

  /* --- Reduced motion --- */
  /* Settings > Reduce Motion mirrors the OS-level preference */
  :global(html[data-reduce-motion]) .urgency-pulse,
  :global(html[data-reduce-motion]) .urgency-heartbeat {
    animation: none;
  }
  :global(html[data-reduce-motion]) .timer-bar-fill {
    transition: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .urgency-pulse,
    .urgency-heartbeat {
      animation: none;
    }

    .timer-bar-fill {
      transition: none;
    }
  }
</style>
