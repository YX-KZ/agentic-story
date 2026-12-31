<script lang="ts">
  /**
   * Hold-to-talk microphone button.
   *
   * Hold to record, release to send. Note this is hold-to-RECORD — it fires on
   * release — which is semantically inverted from HudActionBar's
   * hold-to-CONFIRM (fires at 200ms). It borrows that component's hold-ring
   * visual, not its timing logic.
   *
   * Pointer events cover mouse, touch and pen in one path, and pointer capture
   * means dragging off the button still stops the recording rather than
   * stranding an open microphone.
   */
  import {
    beginDictation,
    dictationAvailable,
    dictationOnDevice,
    dictationState,
    endDictation,
  } from "$lib/dictation";

  interface Props {
    /** Disable while the story can't take input at all. */
    disabled?: boolean;
  }

  let { disabled = false }: Props = $props();

  let button = $state<HTMLButtonElement | null>(null);
  /**
   * Set the instant the pointer goes down, before the engine confirms.
   *
   * Opening the microphone takes a moment (engine start, and with voice
   * processing the echo canceller has to converge). Without immediate
   * feedback the button looks idle during that window, so a player who starts
   * talking on the press loses their first word or two. Showing "armed" right
   * away, and the live ring only once the engine is really listening, makes
   * the difference visible instead of silently eating audio.
   */
  let armed = $state(false);

  const listening = $derived($dictationState === "listening");
  const finalizing = $derived($dictationState === "finalizing");
  const busy = $derived($dictationState === "preparing");

  function press(event: PointerEvent): void {
    if (disabled || busy) return;
    event.preventDefault();
    armed = true;
    // Capture so a release outside the button still reaches us.
    button?.setPointerCapture(event.pointerId);
    void beginDictation();
  }

  function release(event: PointerEvent): void {
    armed = false;
    if (button?.hasPointerCapture(event.pointerId)) {
      button.releasePointerCapture(event.pointerId);
    }
    void endDictation();
  }

  const label = $derived(
    listening
      ? "Recording — release to send"
      : finalizing
        ? "Transcribing…"
        : armed
          ? "Opening the microphone…"
          : "Hold to speak",
  );
</script>

{#if $dictationAvailable}
  <!-- data-pad-skip: the pad dictates with PTT (left trigger). -->
  <button
    bind:this={button}
    class="mic-button"
    data-pad-skip
    class:armed={armed && !listening}
    class:listening
    class:finalizing
    type="button"
    aria-label={label}
    title="{label}{$dictationOnDevice ? ' · On-device' : ''}"
    disabled={disabled || busy}
    onpointerdown={press}
    onpointerup={release}
    onpointercancel={release}
    onclick={(e) => e.stopPropagation()}
  >
    {#if finalizing}
      <span class="spinner" aria-hidden="true"></span>
    {:else}
      <svg class="glyph" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"
          fill="currentColor"
        />
        <path
          d="M5 11a1 1 0 0 1 2 0 5 5 0 0 0 10 0 1 1 0 0 1 2 0 7 7 0 0 1-6 6.93V20h2a1 1 0 0 1 0 2H9a1 1 0 0 1 0-2h2v-2.07A7 7 0 0 1 5 11z"
          fill="currentColor"
        />
      </svg>
    {/if}

    {#if listening}
      <!-- Breathing ring: this is a live-microphone indicator, so it must be
           unmistakable rather than decorative. -->
      <span class="pulse" aria-hidden="true"></span>
    {/if}
  </button>
{/if}

<style>
  /* Sizing tracks .send-button in TextLayer.svelte so the input row stays on
     one baseline; palette is the same Nord set used across the text layer. */
  .mic-button {
    position: relative;
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 3.25rem;
    padding: 1rem 0;
    background: rgb(var(--theme-text-box-bg-rgb, 0 0 0) / 0.35);
    color: #d8dee9;
    border: 1px solid #4c566a;
    border-radius: 6px;
    cursor: pointer;
    transition:
      background 0.15s ease,
      color 0.15s ease,
      border-color 0.15s ease;
    touch-action: none; /* hold must not scroll the page on touch */
  }

  .mic-button:hover:not(:disabled) {
    border-color: #88c0d0;
    color: #eceff4;
  }

  .mic-button:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px rgba(136, 192, 208, 0.4);
  }

  .mic-button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  /* Pressed but the engine hasn't confirmed yet — distinct from the live
     ring, so "armed" never reads as "I'm hearing you". */
  .mic-button.armed {
    background: #4c566a;
    border-color: #88c0d0;
    color: #eceff4;
  }

  .mic-button.listening {
    background: #bf616a;
    border-color: #bf616a;
    color: #eceff4;
  }

  .mic-button.finalizing {
    border-color: #88c0d0;
    color: #88c0d0;
  }

  .glyph {
    width: 1.15rem;
    height: 1.15rem;
  }

  .pulse {
    position: absolute;
    inset: -3px;
    border: 2px solid #bf616a;
    border-radius: 8px;
    animation: mic-pulse 1.4s ease-out infinite;
    pointer-events: none;
  }

  @keyframes mic-pulse {
    0% {
      opacity: 0.8;
      transform: scale(1);
    }
    100% {
      opacity: 0;
      transform: scale(1.25);
    }
  }

  .spinner {
    width: 1.05rem;
    height: 1.05rem;
    border: 2px solid rgba(136, 192, 208, 0.3);
    border-top-color: #88c0d0;
    border-radius: 50%;
    animation: mic-spin 0.7s linear infinite;
  }

  @keyframes mic-spin {
    to {
      transform: rotate(360deg);
    }
  }

  /* Respect the accessibility setting — a static ring still reads as "live". */
  :global(html[data-reduce-motion="true"]) .pulse {
    animation: none;
    opacity: 0.9;
  }

  :global(html[data-reduce-motion="true"]) .spinner {
    animation-duration: 2s;
  }

  :global(html[data-high-contrast="true"]) .mic-button {
    background: #000;
    border-color: #fff;
    color: #fff;
  }

  @media (max-width: 600px) {
    .mic-button {
      width: 2.75rem;
      padding: 0.75rem 0;
    }
  }
</style>
