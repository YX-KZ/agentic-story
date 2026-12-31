/**
 * Touch gesture layer.
 *
 * Two halves:
 *
 *  1. A PURE recognizer core (`createGestureRecognizer`) — a single state
 *     machine consuming normalized `GestureEvent`s. Pure so vitest can drive
 *     it directly (jsdom has no reliable TouchEvent constructor) and so a
 *     future adapter (pointer events, virtual controller) can reuse it.
 *  2. A thin Svelte `use:` action (`gestures`) that translates TouchEvents
 *     on `.story-player` into core events and applies the results.
 *
 * Recognized gestures (v1):
 *  - Two-finger tap  → hide-UI toggle
 *  - Right-edge swipe → open transparency pane
 *  - Long-press-and-drag → recognizer built + tested here, but DORMANT until
 *    the P5 dialogue wheel supplies callbacks (the candidate is only armed
 *    when `onLongPressDragStart` exists, so native touch text-selection is
 *    untouched today)
 *  - Pinch: deferred.
 *
 * ONE state machine, not three recognizers, because the gestures cancel each
 * other: a second finger kills the long-press and edge-swipe candidates,
 * drift past tolerance demotes the long-press but can still complete an edge
 * swipe, a third finger kills everything.
 *
 * Synthetic click suppression: a recognized gesture must NOT produce the
 * compatibility click (a two-finger tap that toggled hide-UI would otherwise
 * immediately restore/advance via handleClick). Two layers: preventDefault()
 * on the recognized touchend (the standards mechanism), plus a capture-phase
 * click listener that swallows clicks within SYNTHETIC_CLICK_SUPPRESS_MS of
 * recognition (engine variance; the first finger's touchend precedes
 * recognition in the two-finger case). Unrecognized sequences suppress
 * nothing — a plain tap keeps exactly today's click semantics.
 */

// ── Pure core ────────────────────────────────────────────────────────────────

export interface GesturePoint {
  x: number;
  y: number;
}

/** Normalized input event, node-relative coordinates, ms timestamp. Durations
 * only ever compare `t` values within one sequence, so the timestamp origin
 * (epoch vs navigation) is irrelevant. */
export interface GestureEvent {
  kind: 'down' | 'move' | 'up' | 'cancel';
  id: number;
  x: number;
  y: number;
  t: number;
}

export interface GestureCallbacks {
  onTwoFingerTap?: () => void;
  onEdgeSwipeFromRight?: () => void;
  onLongPressDragStart?: (p: GesturePoint) => void;
  onLongPressDragMove?: (p: GesturePoint) => void;
  /** null = cancelled (touchcancel / reset) rather than released. */
  onLongPressDragEnd?: (p: GesturePoint | null) => void;
}

// Thresholds. Exported for tests and future tuning.
export const TWO_FINGER_TAP_MAX_MS = 300; // both fingers down→up within this
export const TWO_FINGER_TAP_MAX_MOVE_PX = 12; // per-finger drift cap
export const EDGE_ZONE_PX = 24; // start zone from the node's right edge
export const EDGE_SWIPE_MIN_DX_PX = 60; // leftward travel to fire
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_MAX_MOVE_PX = 10; // drift before hold ⇒ demote
export const SYNTHETIC_CLICK_SUPPRESS_MS = 400; // capture-click belt window

export interface GestureTimers {
  set(fn: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

export interface RecognizerOptions {
  /** Node width in px, read at gesture start (for the right-edge zone). */
  getWidth: () => number;
  /** Read-through ref so the action's update() swaps callbacks mid-gesture. */
  callbacks: () => GestureCallbacks;
  /** Injectable clock for the long-press hold (the only wall-clock need).
   * Defaults to global setTimeout/clearTimeout — vi.useFakeTimers()-friendly. */
  timers?: GestureTimers;
}

export interface HandleResult {
  /** True when this up/move belongs to a recognized gesture — the adapter
   * must suppress the synthetic click derived from it. */
  suppressClick: boolean;
}

interface TouchTrack {
  x0: number;
  y0: number;
  t0: number;
  x: number;
  y: number;
  /** True once drift exceeded TWO_FINGER_TAP_MAX_MOVE_PX. */
  moved: boolean;
}

type Phase =
  | 'idle' // no touches
  | 'single' // one finger down, all candidates possibly live
  | 'twoFinger' // two fingers down, tap candidate
  | 'dragging' // long-press fired, streaming drag
  | 'recognized' // edge swipe / two-finger tap fired; consume rest of sequence
  | 'dead'; // sequence disqualified; wait for all-up, no suppression

const NO_SUPPRESS: HandleResult = { suppressClick: false };
const SUPPRESS: HandleResult = { suppressClick: true };

const defaultTimers: GestureTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export function createGestureRecognizer(opts: RecognizerOptions): {
  handleEvent(ev: GestureEvent): HandleResult;
  reset(): void;
} {
  const timers = opts.timers ?? defaultTimers;

  let phase: Phase = 'idle';
  const touches = new Map<number, TouchTrack>();
  let firstDownT = 0;
  // Edge-swipe candidacy for the single tracked finger.
  let edgeCandidate = false;
  // Long-press timer handle (armed only while a lone finger is eligible).
  let pressTimer: unknown = null;

  function clearPressTimer(): void {
    if (pressTimer !== null) {
      timers.clear(pressTimer);
      pressTimer = null;
    }
  }

  function endDrag(p: GesturePoint | null): void {
    opts.callbacks().onLongPressDragEnd?.(p);
  }

  /** Full reset — clears the timer and forgets all touches. Cancels an
   * in-flight drag. Called by the action on destroy/disable. */
  function reset(): void {
    clearPressTimer();
    if (phase === 'dragging') endDrag(null);
    touches.clear();
    phase = 'idle';
    edgeCandidate = false;
  }

  /** Transition helper: sequence disqualified, keep tracking until all-up. */
  function die(): void {
    clearPressTimer();
    edgeCandidate = false;
    phase = touches.size === 0 ? 'idle' : 'dead';
  }

  function handleDown(ev: GestureEvent): HandleResult {
    touches.set(ev.id, { x0: ev.x, y0: ev.y, t0: ev.t, x: ev.x, y: ev.y, moved: false });

    if (phase === 'idle' && touches.size === 1) {
      phase = 'single';
      firstDownT = ev.t;
      edgeCandidate = ev.x >= opts.getWidth() - EDGE_ZONE_PX;
      // Long-press only exists as a candidate when a consumer supplied the
      // start callback (P5 wheel) — otherwise never arm the timer, so native
      // long-press behavior (text selection) is untouched.
      if (opts.callbacks().onLongPressDragStart) {
        const id = ev.id;
        pressTimer = timers.set(() => {
          pressTimer = null;
          const t = touches.get(id);
          if (phase === 'single' && t && !t.moved) {
            phase = 'dragging';
            edgeCandidate = false;
            opts.callbacks().onLongPressDragStart?.({ x: t.x, y: t.y });
          }
        }, LONG_PRESS_MS);
      }
      return NO_SUPPRESS;
    }

    if (phase === 'single' && touches.size === 2) {
      // Second finger: two-finger tap candidate iff it landed inside the tap
      // window and the first finger hasn't wandered.
      const first = [...touches.values()][0];
      clearPressTimer();
      edgeCandidate = false;
      if (ev.t - firstDownT <= TWO_FINGER_TAP_MAX_MS && !first.moved) {
        phase = 'twoFinger';
      } else {
        phase = 'dead';
      }
      return NO_SUPPRESS;
    }

    // Third finger (or a down in any terminal phase): disqualify. A drag in
    // progress is cancelled — the wheel shouldn't fight a multi-touch mess.
    if (phase === 'dragging') endDrag(null);
    if (phase !== 'recognized') die();
    return phase === 'recognized' ? SUPPRESS : NO_SUPPRESS;
  }

  function handleMove(ev: GestureEvent): HandleResult {
    const t = touches.get(ev.id);
    if (!t) return NO_SUPPRESS;
    t.x = ev.x;
    t.y = ev.y;
    const dx = ev.x - t.x0;
    const dy = ev.y - t.y0;
    const drift = Math.hypot(dx, dy);
    if (drift > TWO_FINGER_TAP_MAX_MOVE_PX) t.moved = true;

    if (phase === 'dragging') {
      opts.callbacks().onLongPressDragMove?.({ x: ev.x, y: ev.y });
      return SUPPRESS;
    }

    if (phase === 'single') {
      // Drift kills the long-press candidate (but edge swipe survives — it
      // NEEDS movement).
      if (drift > LONG_PRESS_MAX_MOVE_PX) clearPressTimer();
      // Edge swipe: leftward, axis-locked travel from the edge zone.
      if (edgeCandidate && t.x0 - ev.x >= EDGE_SWIPE_MIN_DX_PX && Math.abs(dy) < Math.abs(dx)) {
        clearPressTimer();
        phase = 'recognized';
        opts.callbacks().onEdgeSwipeFromRight?.();
        return SUPPRESS;
      }
      return NO_SUPPRESS;
    }

    if (phase === 'twoFinger') {
      if (t.moved) die();
      return NO_SUPPRESS;
    }

    return phase === 'recognized' ? SUPPRESS : NO_SUPPRESS;
  }

  function handleUp(ev: GestureEvent): HandleResult {
    const t = touches.get(ev.id);
    if (!t) return NO_SUPPRESS;
    touches.delete(ev.id);

    switch (phase) {
      case 'dragging':
        endDrag({ x: ev.x, y: ev.y });
        phase = touches.size === 0 ? 'idle' : 'dead';
        return SUPPRESS;
      case 'twoFinger': {
        // A finger lifting late or after wandering disqualifies the tap. The
        // tap itself fires only when the LAST finger lifts inside the window
        // (firing on the first up would misread a two-finger hold or a pinch
        // start as a tap). The synthetic click derives from the final
        // touchend, so suppressing that one is what matters.
        if (ev.t - firstDownT > TWO_FINGER_TAP_MAX_MS || t.moved) {
          die();
          return NO_SUPPRESS;
        }
        if (touches.size > 0) return NO_SUPPRESS; // first finger up; keep waiting
        phase = 'idle';
        opts.callbacks().onTwoFingerTap?.();
        return SUPPRESS;
      }
      case 'recognized': {
        if (touches.size === 0) phase = 'idle';
        return SUPPRESS;
      }
      case 'single': {
        // Plain tap / short press: nothing recognized, click falls through.
        clearPressTimer();
        edgeCandidate = false;
        phase = touches.size === 0 ? 'idle' : 'dead';
        return NO_SUPPRESS;
      }
      default: {
        if (touches.size === 0) phase = 'idle';
        return NO_SUPPRESS;
      }
    }
  }

  function handleCancel(ev: GestureEvent): HandleResult {
    if (!touches.has(ev.id)) return NO_SUPPRESS;
    touches.delete(ev.id);
    if (phase === 'dragging') {
      endDrag(null);
      phase = touches.size === 0 ? 'idle' : 'dead';
      return NO_SUPPRESS;
    }
    clearPressTimer();
    edgeCandidate = false;
    phase = touches.size === 0 ? 'idle' : 'dead';
    return NO_SUPPRESS;
  }

  function handleEvent(ev: GestureEvent): HandleResult {
    switch (ev.kind) {
      case 'down':
        return handleDown(ev);
      case 'move':
        return handleMove(ev);
      case 'up':
        return handleUp(ev);
      case 'cancel':
        return handleCancel(ev);
    }
  }

  return { handleEvent, reset };
}

// ── Svelte action (DOM adapter) ──────────────────────────────────────────────

/**
 * Touches starting on interactive elements never feed the recognizer — a HUD
 * button hold, a choice tap, or typing must not form gestures. Deliberately
 * NO bare `[role="button"]`: the `.story-player` root itself carries that
 * role and would match closest() for every touch. `[data-gesture-exempt]` is
 * the escape hatch for future containers (e.g. the JS game layer).
 */
export const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="separator"]', // text-box resize handle
  '[data-gesture-exempt]',
].join(', ');

export interface GestureActionParams extends GestureCallbacks {
  /** Checked when a new sequence starts (first finger down). Mirrors
   * handleClick's QTE guard so gestures are inert during QTEs. */
  isEnabled?: () => boolean;
  interactiveSelector?: string;
}

export function gestures(node: HTMLElement, params: GestureActionParams = {}) {
  let current = params;
  // Ids the adapter is deliberately not forwarding this sequence: touches on
  // interactive children, or every touch while disabled.
  const ignoredIds = new Set<number>();
  let lastSuppressT = -Infinity;

  const recognizer = createGestureRecognizer({
    getWidth: () => node.getBoundingClientRect().width,
    callbacks: () => current,
  });

  function toEvent(kind: GestureEvent['kind'], touch: Touch, t: number): GestureEvent {
    const rect = node.getBoundingClientRect();
    return { kind, id: touch.identifier, x: touch.clientX - rect.left, y: touch.clientY - rect.top, t };
  }

  function isInteractiveTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    const sel = current.interactiveSelector ?? INTERACTIVE_SELECTOR;
    const hit = target.closest(sel);
    return hit !== null && hit !== node && node.contains(hit);
  }

  function onTouchStart(e: TouchEvent): void {
    for (const touch of Array.from(e.changedTouches)) {
      if (current.isEnabled?.() === false || isInteractiveTarget(touch.target)) {
        ignoredIds.add(touch.identifier);
        continue;
      }
      recognizer.handleEvent(toEvent('down', touch, e.timeStamp));
    }
  }

  function onTouchMove(e: TouchEvent): void {
    for (const touch of Array.from(e.changedTouches)) {
      if (ignoredIds.has(touch.identifier)) continue;
      recognizer.handleEvent(toEvent('move', touch, e.timeStamp));
    }
  }

  function onTouchEnd(e: TouchEvent): void {
    let suppress = false;
    for (const touch of Array.from(e.changedTouches)) {
      if (ignoredIds.delete(touch.identifier)) continue;
      if (recognizer.handleEvent(toEvent('up', touch, e.timeStamp)).suppressClick) {
        suppress = true;
      }
    }
    if (suppress) {
      // Standards path for killing the compatibility click.
      if (e.cancelable) e.preventDefault();
      lastSuppressT = e.timeStamp;
    }
  }

  function onTouchCancel(e: TouchEvent): void {
    for (const touch of Array.from(e.changedTouches)) {
      if (ignoredIds.delete(touch.identifier)) continue;
      recognizer.handleEvent(toEvent('cancel', touch, e.timeStamp));
    }
  }

  // Belt for engines that synthesize a click despite touchend.preventDefault
  // (and for the two-finger case, where the first finger's touchend precedes
  // recognition). Safe to swallow broadly: the stamp only arms for gestures
  // that started on non-interactive targets, so the derived click can only be
  // a would-be story-advance, never a button press.
  function onClickCapture(e: MouseEvent): void {
    if (e.timeStamp - lastSuppressT < SYNTHETIC_CLICK_SUPPRESS_MS) {
      lastSuppressT = -Infinity;
      e.stopPropagation();
      e.preventDefault();
    }
  }

  // touchstart/move stay passive — gestures never block native scrolling
  // (.text-box-scroll). Only touchend needs preventDefault power.
  node.addEventListener('touchstart', onTouchStart, { passive: true });
  node.addEventListener('touchmove', onTouchMove, { passive: true });
  node.addEventListener('touchend', onTouchEnd, { passive: false });
  node.addEventListener('touchcancel', onTouchCancel, { passive: true });
  node.addEventListener('click', onClickCapture, { capture: true });

  return {
    update(next: GestureActionParams = {}) {
      // Swap the callback ref only; an in-flight gesture keeps its state
      // (the recognizer reads callbacks lazily at fire time).
      current = next;
    },
    destroy() {
      node.removeEventListener('touchstart', onTouchStart);
      node.removeEventListener('touchmove', onTouchMove);
      node.removeEventListener('touchend', onTouchEnd);
      node.removeEventListener('touchcancel', onTouchCancel);
      node.removeEventListener('click', onClickCapture, { capture: true });
      recognizer.reset();
      ignoredIds.clear();
    },
  };
}
