/**
 * The virtual controller — THE one gamepad reader for the whole app.
 *
 * One frame loop reads the pad once and hands every consumer the same
 * device-free picture. Nothing else in src/ calls navigator.getGamepads()
 * (the gilrs polyfill in $lib/gamepadBridge aside) — the controller contract
 * test enforces it.
 *
 * Vocabulary (`VirtualButton`): ACTION/CANCEL/BTN1/BTN2 (face), L/R
 * (bumpers — page), PTT (left trigger — host push-to-talk), RT (reserved),
 * VIEW (host hide-UI toggle), MENU (host menu), UP/DOWN/LEFT/RIGHT (D-pad), plus the
 * two sticks as axes. Standard-mapping indices are private to this module.
 *
 * Three tiers decide who hears a press:
 *
 * 1. HOST GLOBALS (`bindGlobal`) — MENU, PTT, VIEW. Never claimable: the
 *    host always keeps pause/menu, the microphone and hide-UI.
 * 2. CLAIMS (`claimController`) form a STACK. The owner is the TOPMOST
 *    ELIGIBLE claim: blocked claims are skipped (input falls through to
 *    the next one down), and while a DOM modal is open
 *    (`[role=dialog][aria-modal=true]` / `[role=menu]`) only claims whose
 *    `scope()` lies inside that modal — or that `followsModal` (the generic
 *    navigator) — are eligible. So a new popup outranks every page surface
 *    without any wiring. Whenever the owner changes, input re-arms: nothing
 *    fires until the buttons are released, so the press that opened a
 *    surface never leaks into it.
 * 3. THE NAVIGATOR ($lib/input/padNavigator) sits at the bottom and makes
 *    every focusable element reachable by geometry.
 *
 * Claims receive SEMANTIC actions (`move`/`page`/`accept`/`back`, with the
 * app-wide hold-to-repeat curve) and, with `raw: true`, the whole
 * `PadFrame` every frame — sticks and every button edge — for surfaces that
 * need analog or non-menu buttons (the word wheel's aim, QTEs, later
 * game.js action games).
 */

import {
  holdStep,
  initialHoldState,
  isRepeating,
  padHeldDirection,
  type HoldRepeatState,
  type PadDirection,
} from "./holdRepeat";
import { noteControllerInput } from "$lib/stores/inputModality";

// ── Vocabulary ───────────────────────────────────────────────────────────────

export type VirtualButton =
  | "ACTION"
  | "CANCEL"
  | "BTN1"
  | "BTN2"
  | "L"
  | "R"
  | "PTT"
  | "RT"
  | "VIEW"
  | "MENU"
  | "UP"
  | "DOWN"
  | "LEFT"
  | "RIGHT";

/** W3C "standard" gamepad mapping → virtual button. */
export const STANDARD_MAPPING: Readonly<Record<VirtualButton, number>> = {
  ACTION: 0,
  CANCEL: 1,
  BTN1: 2,
  BTN2: 3,
  L: 4,
  R: 5,
  PTT: 6,
  RT: 7,
  VIEW: 8,
  MENU: 9,
  UP: 12,
  DOWN: 13,
  LEFT: 14,
  RIGHT: 15,
};

const VIRTUAL_BUTTONS = Object.keys(STANDARD_MAPPING) as VirtualButton[];

/** Analog triggers count as held past this pull; digital buttons past half. */
const TRIGGER_THRESHOLD = 0.1;
const BUTTON_THRESHOLD = 0.5;
/** An axis past this marks the pad as "in use" (input modality). */
const ACTIVITY_AXIS = 0.5;

/** Buttons only the host may bind (never delivered as claim edges). */
export const HOST_BUTTONS: ReadonlySet<VirtualButton> = new Set(["MENU", "PTT", "VIEW"]);

/** Everything the pad says this frame, in virtual terms. */
export interface PadFrame {
  held: ReadonlySet<VirtualButton>;
  /** Went down this frame. */
  pressed: ReadonlySet<VirtualButton>;
  /** Came up this frame. */
  released: ReadonlySet<VirtualButton>;
  /** Raw stick values (−1..1, no dead zone — consumers apply their own). */
  axes: { lx: number; ly: number; rx: number; ry: number };
  /** Any button held or a stick pushed past half: the player is using the pad. */
  active: boolean;
}

type PadLike = Pick<Gamepad, "buttons" | "axes"> | null;

const NO_BUTTONS: ReadonlySet<VirtualButton> = new Set();

function buttonHeld(pad: NonNullable<PadLike>, name: VirtualButton): boolean {
  const b = pad.buttons[STANDARD_MAPPING[name]];
  if (!b) return false;
  const threshold = name === "PTT" || name === "RT" ? TRIGGER_THRESHOLD : BUTTON_THRESHOLD;
  return Boolean(b.pressed || b.value > threshold);
}

/**
 * A second way to press virtual buttons — e.g. the keyboard source the game
 * host will add. Whatever a source holds is
 * merged into the frame exactly like a pad press, so every claim, the
 * navigator and games see one controller whatever the device.
 */
export interface VirtualButtonSource {
  held(): Iterable<VirtualButton>;
}

/** Pure: the pad (or no pad), extra source presses, and last frame's held
 *  set → this frame. */
export function readPadFrame(
  pad: PadLike,
  prevHeld: ReadonlySet<VirtualButton>,
  extraHeld: Iterable<VirtualButton> = [],
): PadFrame {
  const held = new Set<VirtualButton>(extraHeld);
  if (pad) for (const name of VIRTUAL_BUTTONS) if (buttonHeld(pad, name)) held.add(name);
  const pressed = new Set<VirtualButton>();
  const released = new Set<VirtualButton>();
  for (const name of held) if (!prevHeld.has(name)) pressed.add(name);
  for (const name of prevHeld) if (!held.has(name)) released.add(name);
  const ax = pad?.axes ?? [];
  const axes = { lx: ax[0] ?? 0, ly: ax[1] ?? 0, rx: ax[2] ?? 0, ry: ax[3] ?? 0 };
  const anyRawButton = pad
    ? pad.buttons.some((b) => b && (b.pressed || b.value > BUTTON_THRESHOLD))
    : false;
  const active =
    anyRawButton || held.size > 0 || [axes.lx, axes.ly, axes.rx, axes.ry].some((v) => Math.abs(v) > ACTIVITY_AXIS);
  return { held, pressed, released, axes, active };
}

// ── Claims ───────────────────────────────────────────────────────────────────

export type ControllerAction =
  | { type: "move"; dir: PadDirection; repeating: boolean }
  | { type: "page"; dir: "up" | "down"; repeating: boolean }
  | { type: "accept" }
  | { type: "back" };

export interface ControllerClaim {
  /** Semantic actions while this claim owns input. */
  onAction?: (action: ControllerAction) => void;
  /** Called on owned frames with no semantic action (e.g. to keep a
   *  highlight valid as the DOM reacts to the last press). */
  onIdleFrame?: () => void;
  /** `raw: true` → every owned frame, armed or not. Edges (`pressed` /
   *  `released`) are empty until the claim is armed, and host buttons
   *  (MENU, PTT, VIEW) never appear in them. */
  raw?: boolean;
  onFrame?: (frame: PadFrame) => void;
  /** The element this surface lives in. While a modal is open, a claim is
   *  eligible only if its scope is inside the topmost modal. No scope = a
   *  page-level surface (stands down under any modal). */
  scope?: () => Element | null;
  /** The generic navigator: always eligible — it navigates the modal. */
  followsModal?: boolean;
  /** Insert at the BOTTOM of the stack (the app navigator — whatever
   *  mounts later must sit above it, whenever it was claimed). */
  base?: boolean;
  /** "vertical" ignores left/right entirely (pure lists). Default "both". */
  axes?: "both" | "vertical";
  /** false = D-pad only; the left stick is left to whoever else reads it
   *  (the word wheel's aim). Default true. */
  stick?: boolean;
  /** While true the claim is skipped and input falls through to the next. */
  isBlocked?: () => boolean;
}

export interface GlobalBinding {
  button: VirtualButton;
  onPress?: () => void;
  onRelease?: () => void;
  /** Checked on press only: a release always follows its press. */
  isEnabled?: () => boolean;
}

export interface ControllerDeps {
  getGamepads: () => readonly PadLike[];
  requestFrame: (cb: FrameRequestCallback) => number;
  cancelFrame: (handle: number) => void;
  now: () => number;
  /** The topmost open modal scope, or null. Default: DOM query. */
  modalScope?: () => Element | null;
  /** Pad activity (input modality). Default: noteControllerInput. */
  onActivity?: () => void;
}

/** Popups that trap controller navigation (the controller contract). */
export const MODAL_SCOPES = '[role="dialog"][aria-modal="true"], [role="menu"]';

/** The topmost open modal: last in DOM order (append-at-end dialogs). A
 *  modal kept mounted but `hidden` (the Model Manager panel) is closed. */
export function topmostModal(doc: Document = document): HTMLElement | null {
  const modals = Array.from(doc.querySelectorAll<HTMLElement>(MODAL_SCOPES)).filter(
    (m) => !m.closest("[hidden]"),
  );
  return modals.length > 0 ? modals[modals.length - 1] : null;
}

export interface ControllerHub {
  /** Push a claim; returns its release function (safe to call twice). */
  claim: (claim: ControllerClaim) => () => void;
  /** Bind a host button; returns its unbind function. */
  bindGlobal: (binding: GlobalBinding) => () => void;
  /** Keep the loop running with no claims/globals (input-modality
   *  detection needs it). Returns the undo. */
  keepAlive: () => () => void;
  /** Add a virtual-button source (keyboard, on-screen pad). Returns removal. */
  addSource: (source: VirtualButtonSource) => () => void;
}

/** Build a hub with explicit dependencies (tests inject a fake pad/clock). */
export function createControllerHub(deps: ControllerDeps): ControllerHub {
  const modalScope =
    deps.modalScope ?? (() => (typeof document === "undefined" ? null : topmostModal(document)));
  const onActivity = deps.onActivity ?? noteControllerInput;

  const stack: ControllerClaim[] = [];
  const globals: GlobalBinding[] = [];
  const sources: VirtualButtonSource[] = [];
  const globalDown = new Set<GlobalBinding>();
  let keepAlives = 0;
  let frame = 0;
  let running = false;
  let owner: ControllerClaim | null = null;
  let armed = false;
  let prevHeld: ReadonlySet<VirtualButton> = NO_BUTTONS;
  let prevA = false;
  let prevB = false;
  let dirHold: HoldRepeatState<PadDirection> = initialHoldState();
  let pageHold: HoldRepeatState<"up" | "down"> = initialHoldState();

  function disarm() {
    armed = false;
    dirHold = initialHoldState();
    pageHold = initialHoldState();
  }

  function eligible(claim: ControllerClaim, modal: Element | null): boolean {
    if (claim.isBlocked?.()) return false;
    if (!modal || claim.followsModal) return true;
    const scope = claim.scope?.();
    return Boolean(scope && modal.contains(scope));
  }

  function currentOwner(): ControllerClaim | null {
    if (stack.length === 0) return null;
    const modal = modalScope();
    for (let i = stack.length - 1; i >= 0; i--) {
      if (eligible(stack[i], modal)) return stack[i];
    }
    return null;
  }

  function runGlobals(f: PadFrame) {
    for (const g of globals) {
      if (f.pressed.has(g.button) && !globalDown.has(g) && g.isEnabled?.() !== false) {
        globalDown.add(g);
        g.onPress?.();
      } else if (!f.held.has(g.button) && globalDown.has(g)) {
        globalDown.delete(g);
        g.onRelease?.();
      }
    }
  }

  function poll() {
    if (!running) return;
    frame = deps.requestFrame(poll);

    const pad = deps.getGamepads().find((p) => p !== null) ?? null;
    const extra = sources.flatMap((src) => [...src.held()]);
    const f = readPadFrame(pad, prevHeld, extra);
    prevHeld = f.held;
    if (f.active) onActivity();
    runGlobals(f);

    const top = currentOwner();
    if (top !== owner) {
      // New owner (pushed, popped, unblocked, or a modal opened/closed):
      // re-arm so a held press from the previous surface can't fire here.
      owner = top;
      disarm();
    }
    if (!top || (!pad && extra.length === 0 && f.released.size === 0)) {
      disarm();
      return;
    }

    // Direction and paging come from the VIRTUAL buttons (so any source
    // drives them); the stick adds direction when the pad has one.
    const vertical = top.axes === "vertical";
    const dpad: PadDirection | null = f.held.has("UP")
      ? "up"
      : f.held.has("DOWN")
        ? "down"
        : !vertical && f.held.has("LEFT")
          ? "left"
          : !vertical && f.held.has("RIGHT")
            ? "right"
            : null;
    const dir =
      dpad ?? (pad && top.stick !== false ? padHeldDirection(pad, { axes: top.axes ?? "both", stick: true }) : null);
    const page: "up" | "down" | null = f.held.has("L") ? "up" : f.held.has("R") ? "down" : null;
    const a = f.held.has("ACTION");
    const b = f.held.has("CANCEL");

    if (!armed) {
      // Raw surfaces arm on buttons only — a stick held as the wheel mounts
      // is aim, not a leaked press. Host buttons never block arming.
      const claimButtonsHeld = [...f.held].some((n) => !HOST_BUTTONS.has(n));
      const clear = top.raw ? !claimButtonsHeld : dir === null && page === null && !a && !b;
      if (clear) {
        armed = true;
        prevA = prevB = false;
      }
      if (top.raw) top.onFrame?.({ ...f, pressed: NO_BUTTONS, released: NO_BUTTONS });
      return;
    }

    if (top.raw) {
      const strip = (s: ReadonlySet<VirtualButton>) => {
        const out = new Set(s);
        for (const h of HOST_BUTTONS) out.delete(h);
        return out;
      };
      top.onFrame?.({ ...f, pressed: strip(f.pressed), released: strip(f.released) });
      // The frame handler may have released this claim.
      if (!stack.includes(top)) return;
    }

    const actions: ControllerAction[] = [];
    const t = deps.now();
    const d = holdStep(dirHold, dir, t);
    dirHold = d.state;
    if (d.fire && dir) actions.push({ type: "move", dir, repeating: isRepeating(d.state) });
    const p = holdStep(pageHold, page, t);
    pageHold = p.state;
    if (p.fire && page) actions.push({ type: "page", dir: page, repeating: isRepeating(p.state) });
    if (a && !prevA) actions.push({ type: "accept" });
    if (b && !prevB) actions.push({ type: "back" });
    prevA = a;
    prevB = b;

    if (actions.length > 0) {
      for (const action of actions) {
        // A handler may release its claim (e.g. accept closed the menu):
        // stop delivering to a surface that's no longer the owner.
        if (!stack.includes(top)) break;
        top.onAction?.(action);
      }
      // After the actions: a synthetic key a handler dispatched (B →
      // Escape) must not flip the modality to keyboard.
      onActivity();
    } else {
      top.onIdleFrame?.();
    }
  }

  function start() {
    if (running) return;
    running = true;
    frame = deps.requestFrame(poll);
  }

  function stopIfIdle() {
    if (stack.length > 0 || globals.length > 0 || keepAlives > 0 || sources.length > 0) return;
    running = false;
    deps.cancelFrame(frame);
    owner = null;
    prevHeld = NO_BUTTONS;
    disarm();
  }

  return {
    claim(claim) {
      if (claim.base) stack.unshift(claim);
      else stack.push(claim);
      start();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const i = stack.lastIndexOf(claim);
        if (i >= 0) stack.splice(i, 1);
        stopIfIdle();
      };
    },
    bindGlobal(binding) {
      globals.push(binding);
      start();
      let unbound = false;
      return () => {
        if (unbound) return;
        unbound = true;
        const i = globals.indexOf(binding);
        if (i >= 0) globals.splice(i, 1);
        // A hold in flight when the binding goes away still gets its release.
        if (globalDown.delete(binding)) binding.onRelease?.();
        stopIfIdle();
      };
    },
    addSource(source) {
      sources.push(source);
      start();
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        const i = sources.indexOf(source);
        if (i >= 0) sources.splice(i, 1);
        stopIfIdle();
      };
    },
    keepAlive() {
      keepAlives++;
      start();
      let undone = false;
      return () => {
        if (undone) return;
        undone = true;
        keepAlives--;
        stopIfIdle();
      };
    },
  };
}

/** Ids of the connected pads, for diagnostics screens (the wheel tester).
 *  Reading pad STATE belongs to the hub; this only lists what's plugged in. */
export function connectedPadIds(): string[] {
  if (typeof navigator === "undefined" || !navigator.getGamepads) return [];
  return navigator
    .getGamepads()
    .filter((p): p is Gamepad => p !== null)
    .map((p) => p.id);
}

let defaultHub: ControllerHub | null = null;

/** The app-wide hub (browser only). */
export function controllerHub(): ControllerHub | null {
  if (typeof window === "undefined") return null;
  defaultHub ??= createControllerHub({
    getGamepads: () => navigator.getGamepads?.() ?? [],
    requestFrame: (cb) => requestAnimationFrame(cb),
    cancelFrame: (h) => cancelAnimationFrame(h),
    now: () => performance.now(),
  });
  return defaultHub;
}

/**
 * Claim the app's controller. Call on mount; call the returned function on
 * destroy. Browser-only (no-op release on the server).
 */
export function claimController(claim: ControllerClaim): () => void {
  return controllerHub()?.claim(claim) ?? (() => {});
}

/** Bind a host-only button (MENU, PTT, VIEW). Browser-only. */
export function bindGlobal(binding: GlobalBinding): () => void {
  return controllerHub()?.bindGlobal(binding) ?? (() => {});
}

/**
 * Keep the virtual controller running for the app's lifetime so pad use is
 * noticed (input modality) even before any surface claims it. Called once
 * from the root layout.
 */
export function startControllerService(): () => void {
  return controllerHub()?.keepAlive() ?? (() => {});
}
