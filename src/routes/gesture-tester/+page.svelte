<script lang="ts">
  /**
   * Dev-only touch gesture tester (UI buildout P4).
   *
   * Exercises src/lib/gestures.ts with REAL touch input, no Tauri backend
   * needed: run `pnpm dev -- --host` and open
   * http://<mac-ip>:1420/gesture-tester from a phone on the same network.
   * (Console errors from Tauri bridge calls in the root layout are expected
   * and harmless in a plain browser.)
   *
   * What to verify:
   *  - Two-finger tap anywhere → "hidden" flips (screen dims) and the tap's
   *    synthetic click is SUPPRESSED (no "click reached page" line).
   *  - Swipe left from the highlighted right-edge strip → pane event, click
   *    suppressed.
   *  - Long-press (~0.5s) then drag → start/move/end stream with a dot
   *    following the finger (armed HERE to prove the recognizer; the real
   *    app leaves it dormant until the P5 wheel).
   *  - Plain tap → "click reached page" (nothing suppressed).
   *  - Touches starting on the [Interactive button] never form gestures and
   *    the button still clicks.
   */
  import { gestures } from "$lib/gestures";

  interface LogLine {
    t: string;
    msg: string;
    kind: "gesture" | "click" | "suppress" | "info";
  }

  let log = $state<LogLine[]>([]);
  let hidden = $state(false);
  let dragPoint = $state<{ x: number; y: number } | null>(null);
  let moveCount = 0;

  function stamp(): string {
    const d = new Date();
    return `${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}.${String(d.getMilliseconds()).padStart(3, "0")}`;
  }

  function add(msg: string, kind: LogLine["kind"] = "gesture"): void {
    log = [{ t: stamp(), msg, kind }, ...log].slice(0, 40);
  }

  // Stand-in for StoryPlayer's handleClick: any click that bubbles to the
  // surface would advance the story in the real app.
  function onSurfaceClick(): void {
    add("click reached page (would advance story)", "click");
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="surface"
  class:hidden
  onclick={onSurfaceClick}
  use:gestures={{
    onTwoFingerTap: () => {
      hidden = !hidden;
      add(`two-finger tap → hide-UI ${hidden ? "ON" : "OFF"}`);
    },
    onEdgeSwipeFromRight: () => add("right-edge swipe → transparency pane would open"),
    onLongPressDragStart: (p) => {
      dragPoint = p;
      moveCount = 0;
      add(`long-press drag START @ ${Math.round(p.x)},${Math.round(p.y)}`);
    },
    onLongPressDragMove: (p) => {
      dragPoint = p;
      moveCount++;
      if (moveCount % 10 === 0) add(`… drag move #${moveCount} @ ${Math.round(p.x)},${Math.round(p.y)}`);
    },
    onLongPressDragEnd: (p) => {
      dragPoint = null;
      add(p ? `long-press drag END @ ${Math.round(p.x)},${Math.round(p.y)}` : "long-press drag CANCELLED", p ? "gesture" : "info");
    },
  }}
>
  <div class="edge-zone" aria-hidden="true"></div>

  {#if dragPoint}
    <div class="drag-dot" style:left={`${dragPoint.x}px`} style:top={`${dragPoint.y}px`}></div>
  {/if}

  <header>
    <h1>Gesture tester</h1>
    <p>
      two-finger tap = hide-UI · swipe left from the orange strip = pane ·
      hold ~0.5s then drag = wheel recognizer · plain tap = click passes
    </p>
    <button
      onclick={(e) => {
        e.stopPropagation();
        add("interactive button clicked (touches here never form gestures)", "info");
      }}
    >
      Interactive button
    </button>
  </header>

  <ol class="log" aria-live="polite">
    {#each log as line (line.t + line.msg)}
      <li class={line.kind}><span class="t">{line.t}</span> {line.msg}</li>
    {/each}
  </ol>
</div>

<style>
  .surface {
    position: fixed;
    inset: 0;
    background: #1b2230;
    color: #d8dee9;
    font-family: system-ui, sans-serif;
    overflow: hidden;
    /* The gesture layer never calls preventDefault on touchstart/move, so
       without this the browser owns drags (scroll/back-swipe) and long-press
       (text selection / callout). The real app's surface is similarly
       non-scrollable at the root. */
    touch-action: none;
    -webkit-user-select: none;
    user-select: none;
    transition: background 0.2s ease;
  }
  .surface.hidden {
    background: #05070c;
  }
  .surface.hidden header,
  .surface.hidden .log {
    opacity: 0.25;
  }

  .edge-zone {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 24px; /* EDGE_ZONE_PX */
    background: repeating-linear-gradient(
      -45deg,
      rgba(235, 160, 60, 0.35),
      rgba(235, 160, 60, 0.35) 8px,
      transparent 8px,
      transparent 16px
    );
    pointer-events: none;
  }

  .drag-dot {
    position: absolute;
    width: 44px;
    height: 44px;
    margin: -22px 0 0 -22px;
    border-radius: 50%;
    border: 2px solid #88c0d0;
    background: rgba(136, 192, 208, 0.25);
    pointer-events: none;
  }

  header {
    padding: max(1rem, env(safe-area-inset-top)) 3rem 0.5rem 1rem;
  }
  h1 {
    margin: 0 0 0.25rem;
    font-size: 1.1rem;
  }
  header p {
    margin: 0 0 0.75rem;
    font-size: 0.8rem;
    opacity: 0.7;
    max-width: 34rem;
  }
  button {
    padding: 0.6rem 1.1rem;
    font-size: 0.9rem;
    border-radius: 8px;
    border: 1px solid #5e81ac;
    background: rgba(94, 129, 172, 0.25);
    color: inherit;
  }

  .log {
    list-style: none;
    margin: 0.75rem 0 0;
    padding: 0 3rem 1rem 1rem;
    font-size: 0.8rem;
    line-height: 1.5;
    overflow: hidden;
  }
  .log .t {
    opacity: 0.5;
    font-variant-numeric: tabular-nums;
    margin-right: 0.4rem;
  }
  .log .gesture {
    color: #a3be8c;
  }
  .log .click {
    color: #ebcb8b;
  }
  .log .info {
    color: #88c0d0;
  }
</style>
