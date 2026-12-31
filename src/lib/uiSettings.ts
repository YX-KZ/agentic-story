/**
 * User UI settings application.
 *
 * Applies the persisted `ui.*` settings to the document so every screen
 * (hub, story, panels) reacts:
 *
 * - `ui_scale`   → root font-size (the app is rem-based), clamped 0.75–1.5
 * - `font_size`  → `--user-font-size` (dialogue/text-box text)
 * - `text_shadow_*` → `--user-text-shadow` (chiseled drop shadow on
 *   dialogue, choice and status-label text — lets text carry its own legibility so the box
 *   opacity/blur can go lower; ON by default)
 * - `high_contrast` → `.high-contrast` class on <html>
 * - `reduce_motion` → `data-reduce-motion` on <html> (CSS matches it
 *   alongside `prefers-reduced-motion`)
 *
 * Resolution order stays user > story > app default: these are the user
 * tier; story themes (P2) read the same vars with the user values winning.
 */

import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { writable } from 'svelte/store';
import { getSettings, type Settings, type UiSettings } from '$lib/bridge';
import { FONT_STACKS, type FontKeyword } from '$lib/textMarkup';

const BASE_FONT_PX = 16;

/**
 * The user's dialogue input method (`ui.input_method`, Settings > Input).
 * `wheel` mounts the word wheel at input time; anything unrecognized (e.g.
 * the future `voice`) falls back to `text`. Kept as a store so StoryPlayer
 * reacts to a Settings save mid-session without a reload. This is the
 * user-preference axis (separation of control) — NOT the live device
 * detection in stores/inputModality.ts.
 */
export const userInputMethod = writable<'text' | 'wheel'>('text');

function resolveInputMethod(ui: UiSettings | undefined): 'text' | 'wheel' {
  return ui?.input_method === 'wheel' ? 'wheel' : 'text';
}

/**
 * Whether the user has enabled push-to-talk dictation (`ui.voice_input`).
 *
 * A separate axis from `userInputMethod` on purpose: voice is additive to the
 * text box rather than an alternative to it (the transcript lands in the box
 * so it can be read and corrected), so it composes with either input method.
 * Defaults off — enabling it is what triggers the microphone permission
 * prompt.
 */
export const voiceInputEnabled = writable<boolean>(false);

/**
 * Whether a dictated line sends itself on release (`ui.voice_auto_send`).
 * Defaults on (unset counts as on); off leaves the transcript in the box to be
 * corrected and sent by hand.
 */
export const voiceAutoSend = writable<boolean>(true);

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** Write a clamped numeric custom property, or remove it when the user hasn't
 *  set one — removal is what lets the CSS fallback (theme / app default) win. */
function setOrClear(
  root: HTMLElement,
  prop: string,
  value: number | null | undefined,
  min: number,
  max: number
): void {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    root.style.removeProperty(prop);
    return;
  }
  root.style.setProperty(prop, String(clamp(Number(value), min, max)));
}

export function applyUiSettings(ui: UiSettings | undefined): void {
  userInputMethod.set(resolveInputMethod(ui));
  voiceInputEnabled.set(ui?.voice_input === true);
  voiceAutoSend.set(ui?.voice_auto_send !== false);

  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  const scale = clamp(Number(ui?.ui_scale) || 1.0, 0.75, 1.5);
  root.style.fontSize = `${BASE_FONT_PX * scale}px`;

  const fontSize = clamp(Number(ui?.font_size) || BASE_FONT_PX, 10, 32);
  root.style.setProperty('--user-font-size', `${fontSize}px`);

  // Dialogue font override: FONT_STACKS keyword → --user-font-family, the
  // outermost tier of the font chain (user > story theme > app default).
  // Unset/unknown keyword removes the var so the theme tier wins.
  const fontKeyword = ui?.font_family_override ?? null;
  if (fontKeyword && fontKeyword in FONT_STACKS) {
    root.style.setProperty('--user-font-family', FONT_STACKS[fontKeyword as FontKeyword]);
  } else {
    root.style.removeProperty('--user-font-family');
  }

  // Chiseled text shadow: a crisp 1px edge layer plus a soft layer whose
  // offset ("distance") and blur ("softness") are user-tunable.
  if (ui?.text_shadow_enabled ?? true) {
    const distance = clamp(Number(ui?.text_shadow_distance ?? 1), 0, 6);
    const softness = clamp(Number(ui?.text_shadow_softness ?? 2), 0, 12);
    root.style.setProperty(
      '--user-text-shadow',
      `0 1px 0 rgba(0, 0, 0, 0.55), 0 ${distance}px ${softness}px rgba(0, 0, 0, 0.85)`
    );
  } else {
    root.style.setProperty('--user-text-shadow', 'none');
  }

  // Word wheel. Each is the outermost tier of a var chain whose
  // fallback is the responsive token in overlay-system.css, so REMOVING the
  // property is what restores the app default — never write a "neutral" value.
  // Note ui_scale can't reach the wheel: it works through root font-size and
  // the wheel is sized in vw/vh, which is exactly why these exist.
  setOrClear(root, '--user-wheel-scale', ui?.wheel?.scale, 0.5, 2);
  setOrClear(root, '--user-wheel-label-scale', ui?.wheel?.label_scale, 0.7, 1.6);
  setOrClear(root, '--user-wheel-scrim-alpha', ui?.wheel?.scrim_alpha, 0, 0.8);

  root.classList.toggle('high-contrast', ui?.high_contrast === true);

  if (ui?.reduce_motion) {
    root.setAttribute('data-reduce-motion', 'true');
  } else {
    root.removeAttribute('data-reduce-motion');
  }
}

/**
 * Load settings, apply them, and keep applying on every settings save.
 * Call once from the root layout; returns a disposer.
 */
export async function initUiSettings(): Promise<UnlistenFn> {
  try {
    const settings = await getSettings();
    applyUiSettings(settings.ui);
  } catch (e) {
    console.warn('[uiSettings] Could not load settings, using defaults:', e);
    applyUiSettings(undefined);
  }
  return listen<Settings>('settings://updated', (event) => {
    applyUiSettings(event.payload.ui);
  });
}
