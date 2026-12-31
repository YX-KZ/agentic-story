/**
 * Haptic ticks for touch aiming.
 *
 * One place, because two surfaces need it and both must share the same guard:
 * the word wheel's own press-drag (WordWheel.svelte) and the long-press summon
 * that StoryPlayer drives through the gesture layer.
 *
 * REACH, honestly stated: the Vibration API is Android/Chromium only. iOS
 * Safari — and therefore every iPhone, including the app's WKWebView — has no
 * web vibration at all, and there is no polyfill for it; a native Tauri bridge
 * to `UIImpactFeedbackGenerator` would be the only route, and there is no iOS
 * build. So this is a progressive enhancement: real on Android, a silent no-op
 * everywhere else. Nothing may depend on it firing.
 */

/**
 * A short tick, for "the selection moved under your finger". Deliberately tiny
 * — this fires on every wedge crossing during a drag, so anything longer reads
 * as buzzing rather than texture.
 */
export function hapticTick(durationMs = 8): void {
  if (typeof navigator === "undefined") return;
  const nav = navigator as Navigator & {
    vibrate?: (pattern: number | number[]) => boolean;
  };
  if (typeof nav.vibrate !== "function") return;
  try {
    nav.vibrate(durationMs);
  } catch {
    // Some engines throw when the page isn't user-activated or is hidden.
    // A missing tick is never worth breaking aiming over.
  }
}
