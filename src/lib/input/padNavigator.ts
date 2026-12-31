/**
 * THE controller navigator — move a highlight between clickable things with
 * the D-pad / left stick, A clicks, B goes back. One instance serves the
 * whole app (launcher, story player, every dialog/menu/panel, later game.js
 * DOM UI): pages REGISTER a root (`registerPadRoot`) and the topmost
 * registered root is navigated; a page never attaches its own navigator.
 *
 * Generic on purpose: it knows nothing about stories or characters. Every
 * focusable element (button, input, summary, link, [tabindex]) inside the
 * active SCOPE is a target, and `pickNext` (`$lib/spatialNav`) chooses the
 * neighbour in the pressed direction by on-screen geometry. The scope is the
 * topmost open modal (`[role=dialog][aria-modal=true]` or `[role=menu]`) —
 * so dialogs trap navigation exactly like they trap the mouse — else the
 * caller's root.
 *
 * Markup hooks (optional) — the controller contract:
 * - `data-pad-default` — where the highlight lands when a scope opens
 *   (else the first target in DOM order);
 * - `data-pad-back`    — what B presses inside a scope (else B dispatches
 *   an Escape keydown, which the launcher's dialogs already honour);
 * - value controls (`input[type=range|number]`, `select`) need no markup:
 *   A enters ADJUST mode (the D-pad changes the value — right/up more,
 *   left/down less — and fires input/change like a person would), A or B
 *   leaves it;
 * - `data-pad-key`     — a stable identity: when the lit element is replaced
 *   by a re-render (same key), the light moves to the new element instead of
 *   being lost (the choice list rebuilt as a generation finishes keeps the
 *   player's place; a NEW set of options has new keys and starts unlit);
 * - `data-pad-skip`    — never visit this element or anything inside it
 *   (reachable another way: the ≡ button is MENU, a text field can't be
 *   typed with a pad, the mic is PTT).
 *
 * A root's BEHAVIOR (`PadRootBehavior`) tunes the root scope only — inside a
 * modal the standard dialog rules always apply. The story player uses it for
 * play: nothing is lit until a D-pad press, A with nothing lit advances the
 * story, B clears the light, a vanished highlight clears instead of
 * re-landing (new choices start unlit).
 *
 * The highlight is the `pad-focus` class; the launcher's CSS paints it only
 * while `<html data-input-method="controller">` (set by the inputModality
 * store), so mouse users never see it and touching the mouse hides it.
 *
 * Input comes from the virtual controller (`./controllerInput`): this module
 * only CLAIMS the pad (as the bottom-of-stack `base` claim that
 * `followsModal`) and handles semantic actions — no poll, arming, or repeat
 * logic of its own.
 */

import { pickNext, pickPage, type NavDirection, type NavBox } from "./spatialNav";
import {
  claimController,
  createControllerHub,
  topmostModal,
  type ControllerAction,
  type ControllerClaim,
} from "./controllerInput";
import { get, writable } from "svelte/store";
import { inputModality } from "$lib/stores/inputModality";

export const PAD_FOCUS_CLASS = "pad-focus";
/** Added while a lit value control is being adjusted (A entered it). */
export const PAD_ADJUST_CLASS = "pad-adjusting";

/** Value controls A ADJUSTS instead of clicking: sliders, number fields,
 *  dropdowns. While adjusting, the D-pad changes the value (right/up = more,
 *  left/down = less); A or B leaves. Works for any such control, no markup. */
const ADJUSTABLE = 'input[type="range"], input[type="number"], select';

function isAdjustable(el: HTMLElement): boolean {
  return el.matches(ADJUSTABLE);
}

/** Step a value control one notch and fire the events a person's change
 *  would (Svelte bind:value listens to `input`, handlers to `change`). */
export function stepValue(el: HTMLElement, delta: 1 | -1): void {
  if (el instanceof HTMLSelectElement) {
    const next = Math.min(el.options.length - 1, Math.max(0, el.selectedIndex + delta));
    if (next === el.selectedIndex) return;
    el.selectedIndex = next;
  } else if (el instanceof HTMLInputElement) {
    const before = el.value;
    try {
      if (delta > 0) el.stepUp();
      else el.stepDown();
    } catch {
      return; // not steppable (e.g. an empty number field with no min)
    }
    if (el.value === before) return;
  } else {
    return;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** The element the controller highlight is on (null = nothing lit). */
export const padLit = writable<HTMLElement | null>(null);

/** How many reconcile frames (~60/s) a lit element's `data-pad-key` is
 *  looked for after it vanished before the light is let go. */
const KEY_RELAND_FRAMES = 90;

/** Fraction of the visible scroll area one page (trigger) press travels. */
const PAGE_FRACTION = 0.8;

const FOCUSABLE =
  'button, [href], input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
type PadLike = Pick<Gamepad, "buttons" | "axes"> | null;

/** How the ROOT scope behaves (modals always use the standard rules). */
export interface PadRootBehavior {
  /** false = a vanished highlight clears instead of re-landing, and nothing
   *  lights on its own (play). Default true (launcher). */
  landOnLoss?: boolean;
  /** A with nothing lit (play: advance the story). */
  onAcceptUnlit?: () => void;
  /** B clears the highlight instead of Back/Escape (play). */
  backClears?: boolean;
  /** false = D-pad only (the word wheel owns the stick). Default true. */
  stick?: boolean;
  /** No targets right now (UI hidden, a QTE): moves do nothing and A goes
   *  to `onAcceptUnlit`. */
  inert?: boolean;
}

export interface PadNavigatorOptions {
  /** Scope used when no modal is open (the launcher's <main>). */
  getRoot: () => HTMLElement | null;
  /** The root's behavior, read on every press. */
  getBehavior?: () => PadRootBehavior;
  /** True while navigation must stand down (e.g. an overlay panel owns input). */
  isBlocked?: () => boolean;
  /** Claim at the BOTTOM of the controller stack (the app navigator). */
  base?: boolean;
  /** Test seams: when any is given, a private controller hub is built with
   *  them instead of claiming the app-wide one. */
  getGamepads?: () => readonly PadLike[];
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  now?: () => number;
  doc?: Document;
}

/** The element navigation is confined to right now. */
export function activeScope(doc: Document, root: HTMLElement | null): HTMLElement | null {
  return topmostModal(doc) ?? root;
}

function isNavigable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.closest("[inert]") || el.closest("[data-pad-skip]")) return false;
  // Hide-UI keeps layout (visibility:hidden) — those boxes aren't targets.
  if (getComputedStyle(el).visibility === "hidden") return false;
  // Collapsed <details> content and display:none subtrees have no boxes.
  // (jsdom returns no client rects for anything — tests stub this.)
  return el.getClientRects().length > 0;
}

/** Focus targets inside `scope`, in DOM order. */
export function navigableIn(scope: HTMLElement): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(isNavigable);
}

/** Height of the area `el` scrolls within: its nearest scrollable ancestor
 *  (e.g. the picker's list), else the window. One page = a fraction of it. */
function visibleScrollHeight(el: HTMLElement): number {
  for (let a = el.parentElement; a; a = a.parentElement) {
    if (a.clientHeight > 0 && a.scrollHeight > a.clientHeight) {
      const overflow = getComputedStyle(a).overflowY;
      if (overflow === "auto" || overflow === "scroll") return a.clientHeight;
    }
  }
  return window.innerHeight;
}

function toBox(el: HTMLElement): NavBox {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

/**
 * Where to re-land inside a surviving section after the highlighted element
 * was replaced in place (e.g. a disclosure toggle became its expanded
 * content). Prefers candidates that reach BELOW the old element's top edge
 * — pressing something usually reveals what comes after it — and among
 * those the nearest by center distance; falls back to the nearest overall
 * (a collapse that leaves only content above, like "Keep the surprise"
 * returning to the toggle).
 */
export function nearestReplacement(old: NavBox, candidates: NavBox[]): number {
  const ocx = old.x + old.w / 2;
  const ocy = old.y + old.h / 2;
  let best = -1;
  let bestDist = Infinity;
  let bestPreferred = false;
  candidates.forEach((c, i) => {
    const preferred = c.y + c.h > old.y + 1;
    const dist = Math.hypot(c.x + c.w / 2 - ocx, c.y + c.h / 2 - ocy);
    if (
      (preferred && !bestPreferred) ||
      (preferred === bestPreferred && dist < bestDist)
    ) {
      best = i;
      bestDist = dist;
      bestPreferred = preferred;
    }
  });
  return best;
}

/**
 * Attach the poll. Returns a detach function. Nothing is highlighted until
 * the pad is actually used, so a mouse-only session never gets a stray
 * focus ring or a stolen focus.
 */
export function attachPadNavigator(options: PadNavigatorOptions): () => void {
  if (typeof window === "undefined") return () => {};
  const doc = options.doc ?? document;

  let current: HTMLElement | null = null;
  /** The lit value control while A has it in adjust mode. */
  let adjusting: HTMLElement | null = null;

  function stopAdjusting() {
    adjusting?.classList.remove(PAD_ADJUST_CLASS);
    adjusting = null;
  }
  let padUsed = false;
  // Where the highlight was, remembered so a vanished element can be
  // replaced sensibly (see reconcile).
  let lastBox: NavBox | null = null;
  let lastAncestors: HTMLElement[] = [];
  // The lit element's identity (`data-pad-key`) and how many reconcile
  // frames it has been missing: a RE-RENDER of the same thing (the choice
  // list rebuilt when a generation finishes) keeps the light; a new set of
  // options (different keys) doesn't.
  let lastKey: string | null = null;
  let keyMissingFrames = 0;
  // Elements that were highlighted when a dialog/menu opened over them —
  // the highlight returns to them when that layer closes.
  const returnStack: HTMLElement[] = [];

  function remember(el: HTMLElement) {
    lastBox = toBox(el);
    lastKey = el.dataset.padKey ?? null;
    keyMissingFrames = 0;
    lastAncestors = [];
    for (let a = el.parentElement; a; a = a.parentElement) {
      lastAncestors.push(a);
      if (a === doc.body) break;
    }
  }

  const behavior = (): PadRootBehavior => options.getBehavior?.() ?? {};
  /** Root-scope behavior applies only while no modal is open. */
  const atRoot = (scope: HTMLElement | null) => scope !== null && scope === options.getRoot();

  function setCurrent(el: HTMLElement | null) {
    if (current === el) return;
    stopAdjusting();
    current?.classList.remove(PAD_FOCUS_CLASS);
    current = el;
    padLit.set(el);
    if (el) {
      el.classList.add(PAD_FOCUS_CLASS);
      el.focus({ preventScroll: true });
      el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      remember(el);
    }
  }

  /** Put the highlight on `scope`'s default spot (a fresh screen/dialog). */
  function landIn(scope: HTMLElement) {
    const targets = navigableIn(scope);
    const preferred = targets.find((t) => t.hasAttribute("data-pad-default"));
    setCurrent(preferred ?? targets[0] ?? null);
  }

  /**
   * Keep the highlight valid for the current DOM. Three situations:
   * 1. a dialog/menu opened OVER the highlight → remember it, jump in;
   * 2. the highlight vanished because its layer closed → return to the
   *    element that opened that layer;
   * 3. it vanished because its SECTION re-rendered in place (a disclosure
   *    toggle became its content) → stay in the surviving section, on the
   *    element nearest where the old one was;
   * else (the whole screen changed) → the scope's default spot.
   */
  function reconcile(scope: HTMLElement) {
    if (current && current.isConnected) {
      if (scope.contains(current)) return;
      // (1) a new layer sits above the highlight.
      returnStack.push(current);
      landIn(scope);
      return;
    }

    const vanished = current !== null || lastBox !== null;
    current = null;
    padLit.set(null);

    // (2) return to an opener that is live in this scope. Stale openers
    // (disconnected) are discarded; live ones belonging to a layer that is
    // still covered by another modal stay for later.
    while (returnStack.length > 0) {
      const top = returnStack[returnStack.length - 1];
      if (!top.isConnected || !isNavigable(top)) {
        returnStack.pop();
        continue;
      }
      if (scope.contains(top)) {
        returnStack.pop();
        setCurrent(top);
        return;
      }
      break;
    }

    // The same element re-rendered (same data-pad-key): stay on it.
    if (lastKey !== null) {
      const again = navigableIn(scope).find((t) => t.dataset.padKey === lastKey);
      if (again) {
        setCurrent(again);
        return;
      }
      // Give a re-render a moment to land (the old list can unmount a frame
      // or two before the new one mounts), then forget the key.
      if (++keyMissingFrames > KEY_RELAND_FRAMES) lastKey = null;
    }

    // Play: a lost highlight clears — the next D-pad press lands fresh.
    if (atRoot(scope) && behavior().landOnLoss === false) {
      lastBox = null;
      return;
    }

    // (3) in-place re-render: the nearest surviving ancestor that is strictly
    // inside the scope still holds the section — re-land within it.
    if (vanished && lastBox) {
      const section = lastAncestors.find((a) => a.isConnected);
      if (section && section !== scope && scope.contains(section)) {
        const candidates = navigableIn(section);
        const idx = nearestReplacement(lastBox, candidates.map(toBox));
        if (idx >= 0) {
          setCurrent(candidates[idx]);
          return;
        }
      }
    }

    landIn(scope);
  }

  /** Dev only: a press inside a popup with nothing to light is a controller
   *  dead end (the player can't act or leave with the pad). */
  function warnDeadEnd(scope: HTMLElement) {
    if (!import.meta.env.DEV || atRoot(scope) || navigableIn(scope).length > 0) return;
    console.warn(
      "[controller] dead end: a popup is open with nothing the pad can reach — give it a focusable button (and data-pad-back for B):",
      scope,
    );
  }

  /** Nothing lit in this scope yet: the first press lands. */
  function landFirst(scope: HTMLElement) {
    warnDeadEnd(scope);
    if (atRoot(scope) && behavior().landOnLoss === false) {
      // The same element may have re-rendered (data-pad-key) — light it
      // again where the player left it; otherwise the root's default.
      reconcile(scope);
      if (!current) landIn(scope);
    } else {
      reconcile(scope);
    }
  }

  function move(dir: NavDirection) {
    const scope = activeScope(doc, options.getRoot());
    if (!scope) return;
    if (atRoot(scope) && behavior().inert) return;
    if (!current || !current.isConnected || !scope.contains(current)) {
      landFirst(scope);
      return;
    }
    const targets = navigableIn(scope).filter((t) => t !== current);
    const idx = pickNext(toBox(current), targets.map(toBox), dir);
    if (idx >= 0) setCurrent(targets[idx]);
  }

  /** Trigger/bumper paging: jump ~a screenful along the same neighbour
   *  chain the D-pad walks. */
  function page(dir: "up" | "down") {
    const scope = activeScope(doc, options.getRoot());
    if (!scope) return;
    if (atRoot(scope) && behavior().inert) return;
    if (!current || !current.isConnected || !scope.contains(current)) {
      landFirst(scope);
      return;
    }
    const targets = navigableIn(scope).filter((t) => t !== current);
    const distance = visibleScrollHeight(current) * PAGE_FRACTION;
    const idx = pickPage(toBox(current), targets.map(toBox), dir, distance);
    if (idx >= 0) setCurrent(targets[idx]);
  }

  function accept() {
    const scope = activeScope(doc, options.getRoot());
    if (!scope) return;
    const lit = current !== null && current.isConnected && scope.contains(current) ? current : null;
    if (atRoot(scope)) {
      const b = behavior();
      if (b.onAcceptUnlit && (b.inert || !lit)) {
        b.onAcceptUnlit();
        return;
      }
    }
    if (!lit) {
      reconcile(scope);
      return;
    }
    // Re-measure right before the click: layout may have shifted since the
    // highlight landed, and the box anchors the in-place re-land.
    remember(lit);
    lit.click();
  }

  function back() {
    const scope = activeScope(doc, options.getRoot());
    if (atRoot(scope) && behavior().backClears) {
      current?.blur();
      setCurrent(null);
      lastBox = null;
      lastKey = null;
      return;
    }
    if (current?.isConnected) remember(current);
    const backEl = scope
      ? navigableIn(scope).find((t) => t.hasAttribute("data-pad-back"))
      : undefined;
    if (backEl) {
      backEl.click();
      return;
    }
    doc.defaultView?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  }

  function onAction(action: ControllerAction) {
    padUsed = true;
    if (adjusting && (!adjusting.isConnected || adjusting !== current)) stopAdjusting();
    if (adjusting) {
      // Adjust mode: the D-pad changes the value; A or B leaves.
      if (action.type === "move") {
        stepValue(adjusting, action.dir === "right" || action.dir === "up" ? 1 : -1);
      } else if (action.type === "accept" || action.type === "back") {
        stopAdjusting();
      }
      return;
    }
    if (action.type === "accept" && current?.isConnected && isAdjustable(current)) {
      const scope = activeScope(doc, options.getRoot());
      if (scope?.contains(current)) {
        adjusting = current;
        adjusting.classList.add(PAD_ADJUST_CLASS);
        return;
      }
    }
    switch (action.type) {
      case "move":
        move(action.dir);
        break;
      case "page":
        page(action.dir);
        break;
      case "accept":
        accept();
        break;
      case "back":
        back();
        break;
    }
  }

  function onIdleFrame() {
    // The DOM reacts to the last press a frame or two later (Svelte flushes
    // in a microtask) — keep the highlight valid. Only while the controller
    // is the active device: re-landing moves real focus, which must never
    // be yanked from a mouse/keyboard user.
    if (!padUsed || get(inputModality).method !== "controller") return;
    const scope = activeScope(doc, options.getRoot());
    if (scope) reconcile(scope);
  }

  // Claim the shared controller (repeat curve, arming-after-release, and
  // the "owned by the topmost surface" rule all live in the service).
  // followsModal: the navigator is the one surface that is always eligible
  // under a modal — it navigates the modal itself. `stick` is read every
  // frame: a root may hand the stick to the word wheel; a modal never does.
  const claim: ControllerClaim = {
    onAction,
    onIdleFrame,
    isBlocked: options.isBlocked,
    followsModal: true,
    base: options.base,
    get stick() {
      const scope = activeScope(doc, options.getRoot());
      return atRoot(scope) ? behavior().stick ?? true : true;
    },
  };
  const testSeams =
    options.getGamepads || options.requestFrame || options.cancelFrame || options.now;
  const release = testSeams
    ? createControllerHub({
        getGamepads: options.getGamepads ?? (() => navigator.getGamepads?.() ?? []),
        requestFrame: options.requestFrame ?? requestAnimationFrame,
        cancelFrame: options.cancelFrame ?? cancelAnimationFrame,
        now: options.now ?? (() => performance.now()),
      }).claim(claim)
    : claimController(claim);

  return () => {
    release();
    stopAdjusting();
    current?.classList.remove(PAD_FOCUS_CLASS);
    current = null;
    padLit.set(null);
  };
}

// ── The app navigator: one instance, roots registered by pages ───────────────

export interface PadRoot {
  el: () => HTMLElement | null;
  behavior?: () => PadRootBehavior;
  /** Stand down at this root (e.g. the word wheel owns the pad). Never
   *  blocks an open modal — the navigator always serves dialogs. */
  isBlocked?: () => boolean;
}

const roots: PadRoot[] = [];
let detachApp: (() => void) | null = null;

/** The registered root elements (the dev controller audit's "reachable"
 *  set). */
export function padRootElements(): HTMLElement[] {
  return roots.map((r) => r.el()).filter((el): el is HTMLElement => el !== null);
}

const topRoot = (): PadRoot | null => (roots.length > 0 ? roots[roots.length - 1] : null);

/**
 * Register a page's navigation root (launcher <main>, the story player, a
 * game container). The most recent registration is navigated; the app
 * navigator is attached with the first root and detached with the last.
 * Returns the unregister function.
 */
export function registerPadRoot(root: PadRoot): () => void {
  if (typeof window === "undefined") return () => {};
  roots.push(root);
  detachApp ??= attachPadNavigator({
    getRoot: () => topRoot()?.el() ?? null,
    getBehavior: () => topRoot()?.behavior?.() ?? {},
    isBlocked: () => !topmostModal(document) && (topRoot()?.isBlocked?.() ?? false),
    base: true,
  });
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const i = roots.lastIndexOf(root);
    if (i >= 0) roots.splice(i, 1);
    if (roots.length === 0) {
      detachApp?.();
      detachApp = null;
    }
  };
}
