// Screen effects (SPLIT-P8c) — the ~ screen_shake / ~ screen_flash Ink
// externals (Agentic Ink 1.1). One-shot and fire-and-forget: the externals
// resolve immediately, the story never waits for the animation. Durations
// are MILLISECONDS. The markup-facing `screenFlash` $state stays in the
// component behind ctx accessors; the two timeout handles are module-owned
// (destroy() clears them from the component's onDestroy).

import { addLogEntry } from "$lib/stores/transparencyStore";
import { clampEffectNumber, sanitizeFlashColor } from "$lib/storyPlayerHelpers";

export interface ScreenFlashState {
  color: string;
  durationMs: number;
  key: number;
}

export interface ScreenEffectsCtx {
  getScreenFlash(): ScreenFlashState | null;
  setScreenFlash(v: ScreenFlashState | null): void;
}

const SCREEN_EFFECT_SHAKE_CLASS = 'screen-effect-shake';

export function createScreenEffects(ctx: ScreenEffectsCtx) {
  let screenFlashTimeout: ReturnType<typeof setTimeout> | null = null;
  let screenEffectShakeTimeout: ReturnType<typeof setTimeout> | null = null;

  /**
   * ~ screen_shake(intensity, duration_ms): shake the whole player.
   * Generalizes the QTE screen-shake class pattern (QteOverlay.svelte) with
   * author-controlled amplitude/duration via CSS vars. intensity 0..1 maps to
   * a translation amplitude; reduce_motion (user setting or OS preference)
   * disables it entirely in CSS.
   */
  function triggerScreenShake(intensityRaw: unknown, durationRaw: unknown): void {
    const intensity = clampEffectNumber(intensityRaw, 0.5, 0, 1);
    const durationMs = clampEffectNumber(durationRaw, 400, 50, 5000);
    if (typeof document === 'undefined') return;
    const el = document.querySelector('.story-player');
    if (!(el instanceof HTMLElement)) return;

    el.style.setProperty('--screen-shake-amp', `${(intensity * 14).toFixed(1)}px`);
    el.style.setProperty('--screen-shake-duration', `${durationMs}ms`);
    el.classList.remove(SCREEN_EFFECT_SHAKE_CLASS);
    void el.offsetWidth; // restart the animation
    el.classList.add(SCREEN_EFFECT_SHAKE_CLASS);

    if (screenEffectShakeTimeout !== null) clearTimeout(screenEffectShakeTimeout);
    screenEffectShakeTimeout = setTimeout(() => {
      el.classList.remove(SCREEN_EFFECT_SHAKE_CLASS);
      screenEffectShakeTimeout = null;
    }, durationMs + 50);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'screen_effect',
      message: `Screen shake (intensity ${intensity}, ${durationMs}ms)`,
      details: { intensity, durationMs },
    });
  }

  /**
   * ~ screen_flash(color, duration_ms): one full-screen color pulse on a
   * dedicated low-z layer (--z-screen-flash, the metronome-glow tier),
   * fading out over the duration. Pointer-transparent.
   */
  function triggerScreenFlash(colorRaw: unknown, durationRaw: unknown): void {
    const color = sanitizeFlashColor(colorRaw);
    const durationMs = clampEffectNumber(durationRaw, 150, 50, 5000);
    ctx.setScreenFlash({ color, durationMs, key: (ctx.getScreenFlash()?.key ?? 0) + 1 });
    if (screenFlashTimeout !== null) clearTimeout(screenFlashTimeout);
    screenFlashTimeout = setTimeout(() => {
      ctx.setScreenFlash(null);
      screenFlashTimeout = null;
    }, durationMs + 50);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'screen_effect',
      message: `Screen flash (${color}, ${durationMs}ms)`,
      details: { color, durationMs },
    });
  }

  /** Clear both pending effect timeouts (component onDestroy). */
  function destroy(): void {
    if (screenFlashTimeout !== null) {
      clearTimeout(screenFlashTimeout);
      screenFlashTimeout = null;
    }
    if (screenEffectShakeTimeout !== null) {
      clearTimeout(screenEffectShakeTimeout);
      screenEffectShakeTimeout = null;
    }
  }

  return { triggerScreenShake, triggerScreenFlash, destroy };
}
