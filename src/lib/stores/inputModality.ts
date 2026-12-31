/**
 * Input modality store — "which device is the player using *right now*?"
 *
 * Last-used-input-wins. People play in every combination (touch on a laptop,
 * controller on a phone, mouse+keyboard on a tablet, …), so the UI can't rely
 * on device *capability* alone — it has to follow the *active* device and swap
 * affordances/prompts accordingly. This store is the substrate that future
 * input affordances (controller glyphs, swipe vs keyboard hints, the word
 * wheel) will read; this pass builds the engine and publishes the signal, the
 * affordance-swapping ships when those affordances exist.
 *
 * The resolved method is mirrored onto <html> as `data-input-method` (and the
 * keyboard sub-kind as `data-keyboard-kind`) so plain CSS can react the same
 * live, no-JS way it reacts to viewport size.
 *
 * Detection is heuristic — perfect onscreen-vs-physical keyboard detection is
 * impossible on the web — so it degrades gracefully and a manual override
 * (`setInputOverride`, wired to the user's input-method setting) always wins.
 */

import { writable, get } from 'svelte/store';

export type InputMethod = 'mouse' | 'touch' | 'keyboard' | 'controller';

/**
 * Distinguishes a physical keyboard (→ desktop inline text entry)
 * from an on-screen/soft keyboard (a *consequence of touch* — the method stays
 * `touch`, and a text field must reposition above the keyboard).
 */
export type KeyboardKind = 'physical' | 'onscreen';

export interface InputModalityState {
  method: InputMethod;
  keyboardKind: KeyboardKind;
}

/** Best-effort default from device capability, before any real input arrives. */
function capabilityDefault(): InputMethod {
  if (typeof window === 'undefined' || !window.matchMedia) return 'mouse';
  return window.matchMedia('(pointer: coarse), (hover: none)').matches ? 'touch' : 'mouse';
}

const initialMethod = capabilityDefault();

export const inputModality = writable<InputModalityState>({
  method: initialMethod,
  keyboardKind: initialMethod === 'touch' ? 'onscreen' : 'physical',
});

// ---- Internal detection state (module-scoped; engine is a singleton) -------

let started = false;
let override: InputMethod | null = null;
let softKeyboardOpen = false;
let mouseEverUsed = false;
const cleanups: Array<() => void> = [];

/** Apply a resolved modality, writing the DOM attributes only on real change. */
function apply(method: InputMethod, keyboardKind: KeyboardKind) {
  const effective = override ?? method;
  const prev = get(inputModality);
  if (prev.method === effective && prev.keyboardKind === keyboardKind) return;

  inputModality.set({ method: effective, keyboardKind });
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-input-method', effective);
    document.documentElement.setAttribute('data-keyboard-kind', keyboardKind);
  }
}

/**
 * Force a specific modality regardless of detection (or pass `null` to resume
 * auto-detection). The user's input-method preference is the escape hatch when
 * heuristics misfire; only device-meaningful values should be passed here.
 */
export function setInputOverride(method: InputMethod | null) {
  override = method;
  const current = get(inputModality);
  apply(method ?? current.method, current.keyboardKind);
}

// ---- Event handlers --------------------------------------------------------

function onPointerDown(e: PointerEvent) {
  // Only an actual press flips to mouse — never mousemove — so an incidental
  // cursor nudge can't steal an active touch/controller session.
  if (e.pointerType === 'mouse') {
    mouseEverUsed = true;
    apply('mouse', get(inputModality).keyboardKind);
  } else {
    // 'touch' and 'pen' are both direct-manipulation → touch modality.
    apply('touch', 'onscreen');
  }
}

function onKeyDown() {
  // A keydown while the soft keyboard is open (or, as a fallback, on a
  // touch-only device that's never seen a mouse) is the *on-screen* keyboard —
  // device stays `touch`. Otherwise it's a real, physical keyboard.
  const touchContext =
    softKeyboardOpen ||
    (get(inputModality).method === 'touch' && initialMethod === 'touch' && !mouseEverUsed);
  if (touchContext) {
    apply('touch', 'onscreen');
  } else {
    apply('keyboard', 'physical');
  }
}

function updateSoftKeyboard() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!vv) return;
  // Soft keyboard open ⇒ the visual viewport is markedly shorter than the
  // layout viewport. 150px clears browser-chrome jitter.
  softKeyboardOpen = window.innerHeight - vv.height > 150;
}

/**
 * The virtual controller ($lib/input/controllerInput — the app's ONE pad
 * reader) reports pad use here every frame the player touches the pad, and
 * again after dispatching actions, so a synthetic key a handler sent
 * (B → Escape) never leaves the modality on "keyboard". This store no
 * longer polls the pad itself.
 */
export function noteControllerInput() {
  apply('controller', get(inputModality).keyboardKind);
}

/**
 * Attach the global listeners. Call once on app mount (browser only); the
 * returned cleanup detaches everything. Idempotent. Pad use arrives via
 * noteControllerInput() from the virtual controller.
 */
export function initInputModality(): () => void {
  if (started || typeof window === 'undefined') return () => {};
  started = true;

  // Publish the capability default immediately.
  apply(initialMethod, get(inputModality).keyboardKind);

  const add = (target: Window | VisualViewport, type: string, handler: EventListener) => {
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  };

  add(window, 'pointerdown', onPointerDown as EventListener);
  add(window, 'keydown', onKeyDown as EventListener);

  if (window.visualViewport) {
    add(window.visualViewport, 'resize', updateSoftKeyboard as EventListener);
    updateSoftKeyboard();
  }

  // Progressive enhancement: where the VirtualKeyboard API exists (Chromium /
  // WebView2) use its geometry too. Absent on WKWebView — visualViewport covers
  // that case. We don't set overlaysContent (non-invasive: no layout change).
  const vk = (navigator as unknown as { virtualKeyboard?: EventTarget & { boundingRect?: DOMRect } })
    .virtualKeyboard;
  if (vk && typeof vk.addEventListener === 'function') {
    const onGeo = () => {
      softKeyboardOpen = (vk.boundingRect?.height ?? 0) > 0;
    };
    vk.addEventListener('geometrychange', onGeo);
    cleanups.push(() => vk.removeEventListener('geometrychange', onGeo));
  }

  return () => {
    for (const fn of cleanups) fn();
    cleanups.length = 0;
    started = false;
  };
}
