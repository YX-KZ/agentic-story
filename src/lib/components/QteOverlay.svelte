<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    qteDisplay,
    clearQteFailEffect,
    type QteDisplayState,
  } from "$lib/stores/qteDisplayStore";
  import type { QteDisplaySnapshot, QteAction } from "$lib/qte";

  let active: QteDisplaySnapshot | null = $state(null);
  let failEffect: QteDisplayState['failEvent'] = $state(null);
  let failKey: number = $state(0); // Incremented to force CSS animation restart
  let lastFailTimestamp: number = $state(0);
  let failTimeout: ReturnType<typeof setTimeout> | null = null;
  let screenShakeTimeout: ReturnType<typeof setTimeout> | null = null;

  const SCREEN_SHAKE_CLASS = 'qte-screen-shake';

  function triggerScreenShake(): void {
    if (typeof document === 'undefined') return;
    const storyPlayer = document.querySelector('.story-player');
    if (!(storyPlayer instanceof HTMLElement)) return;

    storyPlayer.classList.remove(SCREEN_SHAKE_CLASS);
    void storyPlayer.offsetWidth;
    storyPlayer.classList.add(SCREEN_SHAKE_CLASS);

    if (screenShakeTimeout !== null) clearTimeout(screenShakeTimeout);
    screenShakeTimeout = setTimeout(() => {
      storyPlayer.classList.remove(SCREEN_SHAKE_CLASS);
      screenShakeTimeout = null;
    }, 400);
  }

  const unsubscribe = qteDisplay.subscribe((value: QteDisplayState) => {
    active = value.active;

    // Handle fail effect events
    if (value.failEvent && value.failEvent.timestamp !== lastFailTimestamp) {
      failEffect = value.failEvent;
      lastFailTimestamp = value.failEvent.timestamp;
      failKey++; // Force Svelte to re-render the animated elements

      if (value.failEvent.effect === 'shake' || value.failEvent.effect === 'full') {
        triggerScreenShake();
      }

      // Auto-clear after animation
      if (failTimeout !== null) clearTimeout(failTimeout);
      failTimeout = setTimeout(() => {
        failEffect = null;
        clearQteFailEffect();
      }, 400);
    }
  });

  onDestroy(() => {
    unsubscribe();
    if (failTimeout !== null) clearTimeout(failTimeout);
    if (screenShakeTimeout !== null) clearTimeout(screenShakeTimeout);
    if (typeof document !== 'undefined') {
      document.querySelector('.story-player')?.classList.remove(SCREEN_SHAKE_CLASS);
    }
  });

  // --- Display helpers ---

  const ACTION_GLYPHS: Record<QteAction, string> = {
    U: '\u2191',   // ↑
    D: '\u2193',   // ↓
    L: '\u2190',   // ←
    R: '\u2192',   // →
    confirm: '\u23CE', // ⏎
  };

  const ACTION_LABELS: Record<QteAction, string> = {
    U: 'UP',
    D: 'DOWN',
    L: 'LEFT',
    R: 'RIGHT',
    confirm: 'SPACE',
  };

  const DIRECTION_GLYPHS: Record<string, string> = {
    up: '\u2191',
    down: '\u2193',
    left: '\u2190',
    right: '\u2192',
    confirm: '\u23CE',
    U: '\u2191',
    D: '\u2193',
    L: '\u2190',
    R: '\u2192',
  };

  function timerColor(progress: number): string {
    if (progress > 0.5) return 'var(--qte-safe, #a3be8c)';
    if (progress > 0.25) return 'var(--qte-warning, #ebcb8b)';
    return 'var(--qte-danger, #bf616a)';
  }

  function formatTime(remainingMs: number): string {
    const sec = Math.ceil(Math.max(0, remainingMs) / 1000);
    return `${sec}`;
  }
</script>

{#if active}
  <!-- Shadow backdrop for readability -->
  <div class="qte-backdrop" aria-hidden="true"></div>

  <!-- Main QTE container — {#key} forces re-mount so shake animation replays -->
  {#key failEffect && (failEffect.effect === 'shake' || failEffect.effect === 'full') ? failKey : 0}
  <div
    class="qte-overlay"
    class:qte-shake={failEffect && (failEffect.effect === 'shake' || failEffect.effect === 'full')}
    role="alert"
    aria-label="Quick time event: press {active.expectedAction ? ACTION_LABELS[active.expectedAction] : 'button'}"
  >
    <!-- Type-specific display -->
    {#if active.type === 'prompt' && active.expectedAction}
      <div class="qte-prompt">
        <div class="qte-keycap qte-keycap-large">{ACTION_GLYPHS[active.expectedAction]}</div>
        <div class="qte-action-label">Press {ACTION_LABELS[active.expectedAction]}!</div>
      </div>

    {:else if active.type === 'sequence' && active.expectedSequence}
      <div class="qte-sequence">
        {#each active.expectedSequence as action, i}
          <div
            class="qte-keycap qte-seq-step"
            class:completed={i < (active.sequenceIndex ?? 0)}
            class:current={i === (active.sequenceIndex ?? 0)}
          >
            {ACTION_GLYPHS[action]}
          </div>
        {/each}
      </div>

    {:else if active.type === 'mash' && active.expectedAction}
      <div class="qte-mash">
        <div class="qte-keycap qte-keycap-large qte-mash-pulse">{ACTION_GLYPHS[active.expectedAction]}</div>
        <div class="qte-mash-count">
          {active.correctPresses ?? 0} / {active.targetPresses ?? 0}
        </div>
        <div class="qte-mash-label">MASH!</div>
      </div>

    {:else if active.type === 'choice' && active.choiceOptions}
      <div class="qte-choice-cross">
        {#if active.choiceOptions['up']}
          <div class="qte-choice-slot qte-slot-up">
            <div class="qte-keycap">{DIRECTION_GLYPHS['up']}</div>
            <span class="qte-choice-label">{active.choiceOptions['up']}</span>
          </div>
        {/if}
        {#if active.choiceOptions['left']}
          <div class="qte-choice-slot qte-slot-left">
            <span class="qte-choice-label">{active.choiceOptions['left']}</span>
            <div class="qte-keycap">{DIRECTION_GLYPHS['left']}</div>
          </div>
        {/if}
        <div class="qte-slot-center" aria-hidden="true"></div>
        {#if active.choiceOptions['right']}
          <div class="qte-choice-slot qte-slot-right">
            <div class="qte-keycap">{DIRECTION_GLYPHS['right']}</div>
            <span class="qte-choice-label">{active.choiceOptions['right']}</span>
          </div>
        {/if}
        {#if active.choiceOptions['down']}
          <div class="qte-choice-slot qte-slot-down">
            <div class="qte-keycap">{DIRECTION_GLYPHS['down']}</div>
            <span class="qte-choice-label">{active.choiceOptions['down']}</span>
          </div>
        {/if}
        {#if active.choiceOptions['confirm']}
          <div class="qte-choice-slot qte-slot-confirm">
            <div class="qte-keycap">{DIRECTION_GLYPHS['confirm']}</div>
            <span class="qte-choice-label">{active.choiceOptions['confirm']}</span>
          </div>
        {/if}
      </div>
    {/if}

    <!-- Bar timer (always present) -->
    <div class="qte-timer-bar">
      <div class="qte-timer-track">
        <div
          class="qte-timer-fill"
          style="width: {active.progress * 100}%; background: {timerColor(active.progress)};"
        ></div>
      </div>
      <span class="qte-timer-label">{formatTime(active.remainingMs)}</span>
    </div>

    <!-- Attempts remaining -->
    {#if active.maxAttempts > 1}
      <div class="qte-attempts">
        {active.maxAttempts - active.attempts} {active.maxAttempts - active.attempts === 1 ? 'try' : 'tries'} left
      </div>
    {/if}
  </div>
  {/key}
{/if}

{#key failEffect && (failEffect.effect === 'flash_red' || failEffect.effect === 'full') ? failKey : 0}
{#if failEffect && (failEffect.effect === 'flash_red' || failEffect.effect === 'full')}
  <div class="qte-fail-flash" aria-hidden="true"></div>
{/if}
{/key}

<style>
  /* --- Custom properties --- */
  .qte-overlay {
    --qte-safe: #a3be8c;
    --qte-warning: #ebcb8b;
    --qte-danger: #bf616a;
    --qte-text: #eceff4;
    --qte-track: rgba(255, 255, 255, 0.12);
    --qte-bar-height: 8px;
    --qte-bar-width: min(500px, 80vw);
    --qte-purple: #b48efa;
    --qte-purple-bright: #d4b8ff;
    --qte-purple-dim: rgba(180, 142, 250, 0.35);
    --qte-purple-glow: 0 0 12px rgba(180, 142, 250, 0.5);
    --qte-keycap-size: 3rem;
    --qte-keycap-radius: 8px;
    --qte-keycap-border: 2.5px;
    --qte-keycap-bg: rgba(120, 60, 200, 0.12);
    --qte-keycap-shadow: 0 2px 0 rgba(80, 40, 160, 0.5), 0 3px 6px rgba(0, 0, 0, 0.4);
    --qte-keycap-font: 'SF Mono', 'Cascadia Code', 'Consolas', 'Liberation Mono', monospace;
  }

  /* --- Keycap base --- */
  .qte-keycap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--qte-keycap-size);
    height: var(--qte-keycap-size);
    border: var(--qte-keycap-border) solid var(--qte-purple);
    border-radius: var(--qte-keycap-radius);
    background: var(--qte-keycap-bg);
    box-shadow: var(--qte-keycap-shadow);
    font-family: var(--qte-keycap-font);
    font-size: 1.4rem;
    font-weight: 700;
    color: var(--qte-text);
    line-height: 1;
    flex-shrink: 0;
    user-select: none;
  }

  .qte-keycap-large {
    width: 5rem;
    height: 5rem;
    font-size: 2.5rem;
    border-width: 3px;
  }

  /* --- Shadow backdrop --- */
  .qte-backdrop {
    position: absolute;
    inset: 0;
    z-index: calc(var(--z-qte) - 1);
    background: radial-gradient(
      ellipse 60% 40% at 50% 65%,
      rgba(0, 0, 0, 0.55) 0%,
      rgba(0, 0, 0, 0.25) 50%,
      transparent 100%
    );
    pointer-events: none;
  }

  /* --- Main overlay container --- */
  .qte-overlay {
    position: absolute;
    z-index: var(--z-qte);
    bottom: 24%;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    padding: 1.5rem 2rem;
    pointer-events: none;
    width: fit-content;
    max-width: 95vw;
  }

  /* --- Prompt type --- */
  .qte-prompt {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;
  }

  .qte-action-label {
    font-size: 0.9rem;
    font-weight: 600;
    color: var(--qte-purple);
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.8);
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  /* --- Sequence type --- */
  .qte-sequence {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    justify-content: center;
    width: 90vw;
    max-width: 900px;
    flex-wrap: nowrap;
    overflow-x: auto;
  }

  .qte-seq-step {
    transition: opacity 0.15s ease, transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
  }

  .qte-seq-step.completed {
    opacity: 0.3;
    border-color: var(--qte-purple-dim);
    box-shadow: none;
    transform: scale(0.9);
  }

  .qte-seq-step.current {
    border-color: var(--qte-purple-bright);
    box-shadow: var(--qte-purple-glow), var(--qte-keycap-shadow);
    transform: scale(1.1);
    background: rgba(180, 142, 250, 0.2);
  }

  /* --- Mash type --- */
  .qte-mash {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;
  }

  .qte-mash-count {
    font-size: 1.5rem;
    font-weight: 700;
    color: var(--qte-text);
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.8);
    font-variant-numeric: tabular-nums;
  }

  .qte-mash-label {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--qte-purple);
    letter-spacing: 0.15em;
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.8);
  }

  .qte-mash-pulse {
    animation: qte-mash-bounce 0.3s ease-in-out infinite alternate;
  }

  @keyframes qte-mash-bounce {
    from { transform: scale(1); }
    to   { transform: scale(1.08); box-shadow: var(--qte-purple-glow), 0 2px 0 rgba(80, 40, 160, 0.5), 0 3px 6px rgba(0, 0, 0, 0.4); }
  }

  /* --- Choice type (D-pad cross layout) --- */
  .qte-choice-cross {
    display: grid;
    grid-template-columns: auto auto auto;
    grid-template-rows: auto auto auto;
    gap: 0.25rem;
    align-items: center;
    justify-items: center;
  }

  .qte-choice-slot {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    white-space: nowrap;
  }

  .qte-slot-up {
    grid-column: 2;
    grid-row: 1;
    flex-direction: column;
  }

  .qte-slot-left {
    grid-column: 1;
    grid-row: 2;
    flex-direction: row;
  }

  .qte-slot-center {
    grid-column: 2;
    grid-row: 2;
    width: var(--qte-keycap-size);
    height: var(--qte-keycap-size);
  }

  .qte-slot-right {
    grid-column: 3;
    grid-row: 2;
    flex-direction: row;
  }

  .qte-slot-down {
    grid-column: 2;
    grid-row: 3;
    flex-direction: column;
  }

  .qte-slot-confirm {
    grid-column: 2;
    grid-row: 2;
    flex-direction: column;
  }

  .qte-choice-label {
    font-size: 0.85rem;
    font-weight: 500;
    color: var(--qte-text);
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.8);
  }

  /* --- Timer bar (always present) --- */
  .qte-timer-bar {
    width: var(--qte-bar-width);
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .qte-timer-track {
    flex: 1;
    height: var(--qte-bar-height);
    background: var(--qte-track);
    border-radius: 4px;
    overflow: hidden;
  }

  .qte-timer-fill {
    height: 100%;
    border-radius: 4px;
    transition: width 0.1s linear;
  }

  .qte-timer-label {
    font-size: 0.9rem;
    font-weight: 600;
    color: var(--qte-text);
    min-width: 1.5rem;
    text-align: right;
    font-variant-numeric: tabular-nums;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
  }

  /* --- Attempts indicator --- */
  .qte-attempts {
    font-size: 0.75rem;
    color: var(--qte-text);
    opacity: 0.7;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
  }

  /* --- Fail effects --- */

  /* Shake animation on the QTE container (while QTE is still active) */
  .qte-shake {
    animation: qte-shake-centered 0.35s ease-out;
  }

  @keyframes qte-shake-centered {
    0%, 100% { transform: translateX(-50%); }
    15% { transform: translateX(calc(-50% - 10px)); }
    30% { transform: translateX(calc(-50% + 8px)); }
    45% { transform: translateX(calc(-50% - 6px)); }
    60% { transform: translateX(calc(-50% + 4px)); }
    75% { transform: translateX(calc(-50% - 2px)); }
  }

  :global(.story-player.qte-screen-shake) {
    animation: qte-screen-shake 0.35s ease-out;
  }

  @keyframes qte-screen-shake {
    0%, 100% { transform: translateX(0); }
    15% { transform: translateX(-10px); }
    30% { transform: translateX(8px); }
    45% { transform: translateX(-6px); }
    60% { transform: translateX(4px); }
    75% { transform: translateX(-2px); }
  }

  /* Red flash overlay — renders outside {#if active} so it works after QTE ends */
  .qte-fail-flash {
    position: absolute;
    inset: 0;
    z-index: calc(var(--z-qte) + 1);
    pointer-events: none;
    animation: qte-flash-red 0.35s ease-out forwards;
  }

  @keyframes qte-flash-red {
    from { background: rgba(191, 97, 106, 0.4); }
    to { background: transparent; }
  }

  /* --- Reduced motion --- */
  /* Settings > Reduce Motion mirrors the OS-level preference */
  :global(html[data-reduce-motion]) .qte-shake,
  :global(html[data-reduce-motion] .story-player.qte-screen-shake) {
    animation: none;
  }
  :global(html[data-reduce-motion]) .qte-fail-flash {
    animation: none;
    background: rgba(191, 97, 106, 0.2);
  }

  @media (prefers-reduced-motion: reduce) {
    .qte-shake,
    :global(.story-player.qte-screen-shake) {
      animation: none;
    }

    .qte-fail-flash {
      animation: none;
      background: rgba(191, 97, 106, 0.2);
    }

    .qte-timer-fill {
      transition: none;
    }

    .qte-seq-step {
      transition: none;
    }

    .qte-mash-pulse {
      animation: none;
    }
  }
</style>
