<script lang="ts">
  /**
   * DeathScreen — the `# death:` game-over modal (Agentic Ink 1.7).
   *
   * Props-driven, no store: StoryPlayer latches the death, decides when the
   * screen shows (at the END settle), and owns every exit — Continue and
   * Restart remount the player through the parent, Quit is the End screen's
   * exit path. The Continue button exists only when the story has a written
   * checkpoint (most recently reached one).
   *
   * Input grammar (SelectionList doctrine — one confirm() funnel):
   * mouse hover highlights + click commits; ArrowUp/Down + Enter; gamepad
   * D-pad/stick steps + A commits. No dismiss: death is a mandatory stop.
   */
  import { onDestroy, onMount } from "svelte";
  import { moveIndex } from "$lib/selectionList";
  import { claimController, type ControllerAction } from "$lib/input/controllerInput";
  import { hapticTick } from "$lib/haptics";

  interface Props {
    message: string;
    hint: string | null;
    /** Most recently written checkpoint, or null when the story has none. */
    checkpoint: { slot: string; label: string } | null;
    onContinue: (slot: string) => void;
    onRestart: () => void;
    onQuit: () => void;
  }

  const { message, hint, checkpoint, onContinue, onRestart, onQuit }: Props = $props();

  interface DeathAction {
    id: string;
    label: string;
    run: () => void;
  }

  const actions: DeathAction[] = $derived([
    ...(checkpoint
      ? [{
          id: "continue",
          label: `Continue from "${checkpoint.label}"`,
          run: () => onContinue(checkpoint.slot),
        }]
      : []),
    { id: "restart", label: "Restart", run: onRestart },
    { id: "quit", label: "Quit", run: onQuit },
  ]);

  let highlighted = $state(0);
  let confirmed = false;

  function setHighlight(index: number): void {
    if (index === highlighted) return;
    highlighted = index;
    hapticTick();
  }

  function step(delta: number): void {
    setHighlight(moveIndex(highlighted, delta, actions.length));
  }

  /** The single commit funnel — every input source ends here. */
  function confirm(index = highlighted): void {
    if (confirmed) return; // every action leaves the session — commit once
    const action = actions[index];
    if (!action) return;
    confirmed = true;
    action.run();
  }

  // ── Keyboard ──────────────────────────────────────────────────────────────

  function onWindowKeydown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      step(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      step(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      confirm();
    }
    // Escape deliberately unhandled: death is a mandatory stop.
  }

  // ── Gamepad: claims the shared controller service ($lib/controllerInput)
  // — arming after release (the press that advanced into the death beat
  // can't leak in) and the repeat curve live there. B does nothing:
  // death is a mandatory stop.

  function onPadAction(action: ControllerAction): void {
    if (action.type === "move" && (action.dir === "up" || action.dir === "down")) {
      const delta = action.dir === "down" ? 1 : -1;
      // Fresh press wraps; auto-repeat clamps at the ends.
      if (action.repeating) {
        setHighlight(Math.min(actions.length - 1, Math.max(0, highlighted + delta)));
      } else {
        step(delta);
      }
    } else if (action.type === "accept") {
      confirm();
    }
  }

  /** The claim's scope: eligible while this dialog is the topmost modal. */
  let dialogEl = $state<HTMLDivElement | null>(null);
  let releasePad: () => void = () => {};
  onMount(() => {
    releasePad = claimController({ onAction: onPadAction, axes: "vertical", scope: () => dialogEl });
  });
  onDestroy(() => releasePad());
</script>

<svelte:window onkeydown={onWindowKeydown} />

<!-- data-gesture-exempt: touches on the modal are modal interactions, never
     surface gestures. -->
<div class="death-scrim" data-gesture-exempt>
  <div class="death-dialog" data-glass role="dialog" aria-modal="true" aria-label="Game over" bind:this={dialogEl}>
    <h2 class="death-title">Game Over</h2>
    <p class="death-message">{message}</p>
    {#if hint}
      <p class="death-hint">{hint}</p>
    {/if}

    <div class="death-actions">
      {#each actions as action, i (action.id)}
        <button
          type="button"
          class="death-action"
          class:highlighted={i === highlighted}
          onclick={() => confirm(i)}
          onmouseenter={() => setHighlight(i)}
        >
          {action.label}
        </button>
      {/each}
    </div>
  </div>
</div>

<style>
  .death-scrim {
    position: absolute;
    inset: 0;
    z-index: var(--z-modal, 95);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--overlay-inset-top, 1rem) var(--overlay-inset-right, 1rem)
      var(--overlay-inset-bottom, 1rem) var(--overlay-inset-left, 1rem);
    background: rgb(0 0 0 / 0.7);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }

  .death-dialog {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    width: min(28rem, 100%);
    padding: 2rem 1.5rem;
    border-radius: 12px;
    border: 1px solid rgb(191 97 106 / 0.5);
    background: rgb(var(--theme-text-box-bg-rgb, 0 0 0) / 0.9);
    backdrop-filter: blur(var(--user-text-box-blur, 1px));
    color: var(--theme-font-color, #eceff4);
    font-family: var(--user-font-family, var(--theme-font-family, inherit));
    text-shadow: var(--user-text-shadow, none);
    text-align: center;
  }

  .death-title {
    margin: 0;
    font-size: 1.6rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #bf616a;
  }

  .death-message {
    margin: 0;
    font-size: 1.05rem;
    line-height: 1.5;
  }

  .death-hint {
    margin: 0;
    font-size: 0.9rem;
    font-style: italic;
    opacity: 0.7;
  }

  .death-actions {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    width: 100%;
    margin-top: 0.5rem;
  }

  .death-action {
    padding: 0.65rem 1rem;
    border: 1px solid transparent;
    border-radius: 8px;
    background: rgb(255 255 255 / 0.06);
    color: inherit;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .death-action.highlighted {
    border-color: var(--theme-wheel-choice-accent, #88c0d0);
    background: rgb(255 255 255 / 0.14);
  }
</style>
