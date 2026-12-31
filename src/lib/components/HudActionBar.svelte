<script lang="ts">
  /**
   * HudActionBar — persistent action buttons.
   *
   * Writers declare HUD actions via Ink tags (# hud_action: id, Label, knot).
   * These buttons persist across scenes until disabled or cleared.
   *
   * Placement is NOT decided here: StoryPlayer's `.hud-rail` positions the
   * bar and picks its `mode` via `resolveHudPlacement` (player/hudPlacement.ts):
   * - `column`     — vertical strip on the left edge (pushed up, never over text)
   * - `top-row`    — ONE horizontal row along the top when no column fits
   * - `bottom-row` — phones: a strip under the text layer (which sits on it)
   * Rows never scroll or wrap: equal-width buttons, and every label shrinks to
   * one shared size that fits (`fitRowFontSize`), down to 11px, then "…".
   *
   * Input support:
   * - Mouse: single click (no hold needed)
   * - Keyboard: bare digits 1-9 with a 200ms hold-to-confirm, ignored while
   *   typing; Alt/Option + 1-9 fires at once, even while typing
   * - Controller: plain focusable buttons — the app's one navigator
   *   ($lib/input/padNavigator) reaches them by geometry and A clicks
   * - Touch: tap with 200ms hold-to-confirm
   *
   * The word wheel claims the bare digits and shows the same actions as
   * segments, so `inputSuppressed` hands the bare digits over while the wheel
   * is MOUNTED (see StoryPlayer's `wheelVisible`) — not merely while it's
   * open, because WordWheel's window listener is live for its whole lifetime
   * and a collapsed wheel double-fired too. The wheel ignores Alt chords, so
   * Alt+digit stays live then; `chordSuppressed` covers the times the bar
   * itself isn't interactive (wheel open, a menu/overlay up, UI hidden).
   * The matching visual fade lives in overlay-system.css.
   */
  import { fitRowFontSize, type HudMode } from "$lib/player/hudPlacement";
  import { padLit } from "$lib/input/padNavigator";
  import {
    cooldownFill,
    formatCooldownMessage,
    hudAvailability,
    type HudAction,
    type HudActivationSource,
  } from "$lib/player/hudRegistry";

  interface Props {
    actions: HudAction[];
    inFlight: boolean;
    /** THE activation path: every input below reports here, and the HUD gate
     *  (StoryPlayer → `activateHud`) decides. The bar never decides itself. */
    onActivate: (id: string, source: HudActivationSource) => void;
    /** The gate refused a press (`n` makes a repeat refusal re-trigger). */
    rejection?: { id: string; message: string; n: number } | null;
    /** Hand the BARE digit keys to the word wheel while it owns them. */
    inputSuppressed?: boolean;
    /** The bar isn't interactive right now: Alt+digit is ignored too. */
    chordSuppressed?: boolean;
    mode?: HudMode;
    /** Out: mouse over the bar or a hold in progress (placement freezes). */
    interacting?: boolean;
    barEl?: HTMLDivElement | null;
  }

  let {
    actions,
    inFlight,
    onActivate,
    rejection = null,
    inputSuppressed = false,
    chordSuppressed = false,
    mode = "column",
    interacting = $bindable(false),
    barEl = $bindable(null),
  }: Props = $props();

  const HOLD_DURATION_MS = 200;
  /** Row label size before fitting; bottom row is the phone (larger base). */
  const ROW_BASE_PX: Record<HudMode, number> = { column: 13, "top-row": 13, "bottom-row": 14 };

  // Hold-to-confirm state (for keyboard/touch)
  let holdingIndex = $state<number | null>(null);
  let holdProgress = $state(0);
  let holdTimer: ReturnType<typeof setInterval> | null = null;
  let holdStartTime = 0;

  // Hover state for fade behavior
  let isHovered = $state(false);
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let isFaded = $state(false);

  $effect(() => {
    interacting = isHovered || holdingIndex !== null;
  });

  /** The controller highlight is on one of these buttons: never faded. */
  const padLitHere = $derived($padLit !== null && (barEl?.contains($padLit) ?? false));

  /** Look only (button style, hold ring) — the gate in StoryPlayer decides. */
  function isActionUsable(action: HudAction): boolean {
    return hudAvailability(action, { inFlight }).usable;
  }

  // Brief feedback message shown inside a button. Driven by the gate's
  // refusal (`rejection`), so every input path — and the word wheel — shows
  // the same text; a cooling button counts the time down while it shows.
  let feedbackActionId = $state<string | null>(null);
  let feedbackText = $state("");
  let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    if (!rejection) return;
    feedbackActionId = rejection.id;
    feedbackText = rejection.message;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { feedbackActionId = null; }, 1500);
  });

  /** A cooling button's feedback follows the live clock, not the click-time text. */
  function feedbackFor(action: HudAction): string {
    return action.cooldownRemainingMs > 0 ? formatCooldownMessage(action) : feedbackText;
  }

  // --- Single-press activation (mouse click, controller A, Alt+digit) ---
  function activate(action: HudAction, source: HudActivationSource): void {
    onActivate(action.id, source);
  }

  // --- Hold-to-confirm (bare digits/touch) ---
  function startHold(index: number, source: HudActivationSource): void {
    const action = actions[index];
    if (!action) return;
    // A button that can't fire gets no hold ring — the press goes straight to
    // the gate so the player sees WHY (same message as a click).
    if (!isActionUsable(action)) {
      onActivate(action.id, source);
      return;
    }

    holdingIndex = index;
    holdProgress = 0;
    holdStartTime = performance.now();

    holdTimer = setInterval(() => {
      const elapsed = performance.now() - holdStartTime;
      holdProgress = Math.min(1, elapsed / HOLD_DURATION_MS);

      if (holdProgress >= 1) {
        // Confirmed!
        cancelHold();
        onActivate(action.id, source);
      }
    }, 16); // ~60fps updates
  }

  function cancelHold(): void {
    if (holdTimer) {
      clearInterval(holdTimer);
      holdTimer = null;
    }
    holdingIndex = null;
    holdProgress = 0;
  }

  // --- Keyboard ---
  // Bare number keys act as HUD shortcuts ONLY when the player isn't typing.
  // While an input/textarea/contenteditable is focused, the digits must reach
  // the field so the player can type "1"/"2"/… normally. Alt/Option + digit
  // is the chord that works everywhere — matched on `code` because macOS
  // Option+1 reports `key === "¡"`. Ctrl/Meta chords (and AltGr = Ctrl+Alt)
  // are left alone.
  function isTypingTarget(el: EventTarget | Element | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    return (
      el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable
    );
  }

  function chordIndex(e: KeyboardEvent): number {
    const m = /^Digit([1-9])$/.exec(e.code ?? "");
    return m ? Number(m[1]) - 1 : -1;
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.altKey && !e.metaKey && !e.ctrlKey) {
      if (chordSuppressed) return;
      const index = chordIndex(e);
      if (index < 0 || index >= actions.length) return;
      // Swallow the keystroke so "¡"/"1" never lands in the input.
      e.preventDefault();
      if (!e.repeat) activate(actions[index], "chord");
      return;
    }
    if (inputSuppressed || inFlight) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isTypingTarget(e.target)) return;

    const keyIndex = parseInt(e.key, 10) - 1; // "1" -> 0, "2" -> 1, etc.
    if (keyIndex >= 0 && keyIndex < actions.length) {
      e.preventDefault();
      if (holdingIndex === null) {
        startHold(keyIndex, "key");
      }
    }
  }

  function handleKeyup(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const keyIndex = parseInt(e.key, 10) - 1;
    if (keyIndex >= 0 && holdingIndex === keyIndex) {
      cancelHold();
    }
  }

  // --- Touch handlers ---
  function handleTouchStart(index: number, e: TouchEvent): void {
    e.preventDefault();
    startHold(index, "touch");
  }

  function handleTouchEnd(): void {
    cancelHold();
  }

  // --- Fade behavior ---
  function resetIdleTimer(): void {
    isFaded = false;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!isHovered && holdingIndex === null) {
        isFaded = true;
      }
    }, 3000);
  }

  function handleMouseEnter(): void {
    isHovered = true;
    isFaded = false;
    if (idleTimer) clearTimeout(idleTimer);
  }

  function handleMouseLeave(): void {
    isHovered = false;
    resetIdleTimer();
  }

  // Start idle timer on mount
  $effect(() => {
    if (actions.length > 0) {
      resetIdleTimer();
    }
    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (holdTimer) clearInterval(holdTimer);
    };
  });

  // The wheel took the bare digits: an in-flight hold must not land 200ms
  // after it took over.
  $effect(() => {
    if (inputSuppressed) cancelHold();
  });

  // Listen for keyboard events while either path (bare digits or the chord)
  // is live. Reading both flags makes the effect re-run when they flip.
  $effect(() => {
    if (actions.length === 0 || (inputSuppressed && chordSuppressed)) {
      cancelHold();
      return;
    }
    window.addEventListener('keydown', handleKeydown);
    window.addEventListener('keyup', handleKeyup);
    return () => {
      window.removeEventListener('keydown', handleKeydown);
      window.removeEventListener('keyup', handleKeyup);
    };
  });

  // --- Key hints: the chord while bare digits can't work ---
  let typingFocused = $state(false);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent ?? "");
  $effect(() => {
    const update = () => queueMicrotask(() => { typingFocused = isTypingTarget(document.activeElement); });
    update();
    window.addEventListener("focusin", update);
    window.addEventListener("focusout", update);
    return () => {
      window.removeEventListener("focusin", update);
      window.removeEventListener("focusout", update);
    };
  });
  function keyHint(i: number): string {
    if (i >= 9) return "";
    const n = String(i + 1);
    if (!typingFocused && !inputSuppressed) return n;
    return isMac ? `⌥${n}` : `Alt+${n}`;
  }

  // --- Row label fit (rows only; the column keeps its natural size) ---
  let rowFontPx = $state<number | null>(null);
  let measureCtx: CanvasRenderingContext2D | null = null;

  function measureRowFont(): void {
    if (mode === "column" || !barEl) {
      rowFontPx = null;
      return;
    }
    const labels = Array.from(barEl.querySelectorAll<HTMLElement>(".hud-btn-label"));
    if (labels.length === 0) return;
    measureCtx ??= document.createElement("canvas").getContext("2d");
    if (!measureCtx) return;
    const base = ROW_BASE_PX[mode];
    const style = getComputedStyle(labels[0]);
    measureCtx.font = `${style.fontWeight} ${base}px ${style.fontFamily}`;
    const naturals = labels.map((l) => measureCtx!.measureText(l.textContent ?? "").width);
    const slots = labels.map((l) => l.clientWidth);
    const next = fitRowFontSize(naturals, slots, base);
    if (next !== rowFontPx) rowFontPx = next;
  }

  // Re-fit when the row's width changes, the labels change, or the mode
  // flips. jsdom has no ResizeObserver (and no canvas) — rows keep the base.
  $effect(() => {
    void mode;
    void actions.map((a) => a.label).join("\u0000");
    const el = barEl;
    if (!el || typeof ResizeObserver === "undefined") return;
    let raf = requestAnimationFrame(measureRowFont);
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measureRowFont);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  });
</script>

<div
  class="hud-action-bar mode-{mode}"
  class:faded={isFaded && !padLitHere}
  role="toolbar"
  tabindex="-1"
  aria-label="Action buttons"
  aria-orientation={mode === "column" ? "vertical" : "horizontal"}
  bind:this={barEl}
  style:--hud-row-font={rowFontPx != null ? `${rowFontPx}px` : null}
  onmouseenter={handleMouseEnter}
  onmouseleave={handleMouseLeave}
>
  {#each actions as action, i (action.id)}
    {@const usable = isActionUsable(action)}
    {@const cooling = action.cooldownRemainingMs > 0}
    {@const isHolding = holdingIndex === i}
    <button
      class="hud-btn"
      data-glass
      data-hud-id={action.id}
      data-pad-key="hud:{action.id}"
      class:disabled={!usable}
      class:cooling
      class:holding={isHolding}
      class:firing={inFlight}
      style:--cooldown-fill={cooling ? cooldownFill(action) : null}
      title={mode === "column" ? undefined : action.label}
      aria-label="{action.label}{!usable ? ' (unavailable)' : ''}{cooling ? ` (${formatCooldownMessage(action)})` : ''}{action.usesRemaining !== null ? ` (${action.usesRemaining} remaining)` : ''}"
      onclick={() => activate(action, "click")}
      ontouchstart={(e) => handleTouchStart(i, e)}
      ontouchend={handleTouchEnd}
      ontouchcancel={handleTouchEnd}
    >
      <!-- Circular progress ring for hold-to-confirm -->
      {#if isHolding}
        <svg class="hold-ring" viewBox="0 0 36 36">
          <circle
            class="hold-ring-bg"
            cx="18" cy="18" r="16"
            fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="2"
          />
          <circle
            class="hold-ring-fill"
            cx="18" cy="18" r="16"
            fill="none" stroke="rgba(255,255,255,0.9)" stroke-width="2"
            stroke-dasharray={`${holdProgress * 100.5} 100.5`}
            stroke-linecap="round"
            transform="rotate(-90 18 18)"
          />
        </svg>
      {/if}

      {#if feedbackActionId === action.id}
        <span class="hud-btn-feedback">{feedbackFor(action)}</span>
      {:else}
        <span class="hud-btn-label">{action.label}</span>
      {/if}

      <!-- Use count badge -->
      {#if action.usesRemaining !== null}
        <span class="hud-btn-badge" class:depleted={action.usesRemaining <= 0}>
          {action.usesRemaining}
        </span>
      {/if}

      <!-- Keyboard hint (none on the phone row — no keyboard there) -->
      {#if mode !== "bottom-row" && keyHint(i)}
        <span class="hud-btn-key">{keyHint(i)}</span>
      {/if}
    </button>
  {/each}
</div>

<style>
  /* Position comes from the .hud-rail (overlay-system.css §4); the bar only
     lays out its buttons. */
  .hud-action-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    /* Matches the wheel's 0.18s so the bar is gone by the time the wheel has
       bloomed over its old real estate (.story-player.wheel-open). */
    transition: opacity 0.18s ease;
    pointer-events: auto;
  }

  .hud-action-bar.faded {
    opacity: 0.3;
  }

  .hud-action-bar:hover {
    opacity: 1;
  }

  .hud-btn {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    background: rgba(0, 0, 0, 0.6);
    border: 1px solid rgba(255, 255, 255, 0.2);
    border-radius: 20px;
    color: rgba(255, 255, 255, 0.9);
    font-size: 13px;
    font-family: inherit;
    cursor: pointer;
    transition: all 0.2s ease;
    white-space: nowrap;
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
  }

  /* --- Rows: one line, equal-width buttons, shared fitted label size ---- */
  .hud-action-bar.mode-top-row,
  .hud-action-bar.mode-bottom-row {
    flex-direction: row;
    flex-wrap: nowrap;
    width: 100%;
  }

  .mode-top-row .hud-btn,
  .mode-bottom-row .hud-btn {
    flex: 1 1 0;
    min-width: 0;
    max-width: 220px;
    justify-content: center;
    font-size: var(--hud-row-font, 13px);
  }

  .mode-top-row .hud-btn-label,
  .mode-bottom-row .hud-btn-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: center;
  }

  .hud-action-bar.mode-bottom-row {
    justify-content: center;
    gap: 6px;
  }

  .mode-bottom-row .hud-btn {
    min-height: 44px; /* touch target — independent of the fitted text size */
    padding: 6px 10px;
    font-size: var(--hud-row-font, 14px);
  }

  .hud-btn:hover:not(.disabled) {
    background: rgba(0, 0, 0, 0.8);
    border-color: rgba(255, 255, 255, 0.5);
    transform: scale(1.05);
  }

  .hud-btn:active:not(.disabled) {
    transform: scale(0.98);
  }

  .hud-btn.disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .hud-btn.disabled .hud-btn-label {
    text-decoration: line-through;
    opacity: 0.6;
  }

  /* Cooldown: the not-yet-recharged part of the button is NEGATIVE (light),
     the recharged part is the normal dark; the boundary sweeps left→right and
     when it reaches the end the button is just its normal self again. The
     fill itself is the --cooldown-fill (0…1) set by the component. */
  .hud-btn.cooling {
    background: linear-gradient(
      to right,
      rgba(0, 0, 0, 0.6) calc(var(--cooldown-fill, 0) * 100%),
      rgba(255, 255, 255, 0.3) calc(var(--cooldown-fill, 0) * 100%)
    );
    border-color: rgba(255, 255, 255, 0.45);
  }

  .hud-btn.cooling.disabled {
    opacity: 0.9;
  }

  .hud-btn.cooling.disabled .hud-btn-label {
    text-decoration: none;
    opacity: 1;
  }

  .hud-btn-feedback {
    font-size: 11px;
    font-style: italic;
    color: rgba(255, 180, 180, 0.9);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .hud-btn.holding {
    border-color: rgba(255, 255, 255, 0.8);
    background: rgba(255, 255, 255, 0.15);
  }

  .hud-btn.firing {
    opacity: 0.5;
    pointer-events: none;
  }

  .hud-btn-label {
    flex: 1;
  }

  .hud-btn-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    min-width: 18px;
    height: 18px;
    padding: 0 4px;
    background: rgba(255, 255, 255, 0.2);
    border-radius: 9px;
    font-size: 11px;
    font-weight: 600;
  }

  .hud-btn-badge.depleted {
    background: rgba(255, 80, 80, 0.4);
    color: rgba(255, 200, 200, 0.9);
  }

  .hud-btn-key {
    flex-shrink: 0;
    font-size: 10px;
    opacity: 0.4;
    font-weight: 600;
    margin-left: 2px;
  }

  /* Hold-to-confirm ring */
  .hold-ring {
    position: absolute;
    top: -4px;
    left: -4px;
    width: calc(100% + 8px);
    height: calc(100% + 8px);
    pointer-events: none;
  }

  .hold-ring-fill {
    transition: stroke-dasharray 0.05s linear;
  }
</style>
