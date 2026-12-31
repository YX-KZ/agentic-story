<script lang="ts">
  /**
   * HudToast — Floating text popup that appears next to the HUD bar after an action fires.
   * Auto-fades after 2-3 seconds. Stacks if multiple actions fire quickly.
   */

  interface HudToastMessage {
    id: number;
    text: string;
    actionId: string;
  }

  interface Props {
    toasts: HudToastMessage[];
  }

  let { toasts }: Props = $props();
</script>

<div class="hud-toast-container" aria-live="polite">
  {#each toasts as toast (toast.id)}
    <div class="hud-toast" data-glass role="status">
      {toast.text}
    </div>
  {/each}
</div>

<style>
  /* Positioned by the .hud-rail it lives in (overlay-system.css §4): beside
     the column, under a top row, top-centre on the phone's bottom row — so
     toasts follow the bar instead of guessing where it ends. */
  .hud-toast-container {
    display: flex;
    flex-direction: column;
    gap: 6px;
    z-index: var(--z-hud-toast); /* Above HUD bar (overlay-system.css) */
    pointer-events: none;
    /* Fades out with the bar when the wheel opens over this strip
       (.story-player.wheel-open in overlay-system.css). */
    transition: opacity 0.18s ease;
  }

  .hud-toast {
    padding: 8px 16px;
    background: rgba(0, 0, 0, 0.75);
    border: 1px solid rgba(255, 255, 255, 0.25);
    border-radius: 8px;
    color: rgba(255, 255, 255, 0.95);
    font-size: 13px;
    font-family: inherit;
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    max-width: 280px;
    animation: toast-in-out 3s ease forwards;
  }

  @keyframes toast-in-out {
    0% {
      opacity: 0;
      transform: translateX(-10px);
    }
    10% {
      opacity: 1;
      transform: translateX(0);
    }
    75% {
      opacity: 1;
    }
    100% {
      opacity: 0;
      transform: translateX(5px);
    }
  }

  /* Mobile: position above the action bar */
  @media (max-width: 768px) {
    .hud-toast-container {
      left: 8px;
      top: auto;
      bottom: 260px; /* Above the HUD bar on mobile */
      transform: none;
    }
  }
</style>
