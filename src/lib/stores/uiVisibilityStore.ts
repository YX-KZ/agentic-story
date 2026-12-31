/**
 * UI Visibility Store — Hide-UI mode.
 *
 * Space bar (and, later, two-finger tap) toggles all UI chrome off so the
 * player can view the media unobstructed. Media, audio, and timers keep
 * running; hiding is pure presentation. The state lives in a store (not
 * StoryPlayer-local state) because the transparency traffic lights are
 * mounted in +layout.svelte, outside `.story-player`, and must react too.
 *
 * Session-scoped: reset on story mount, never persisted.
 */

import { writable } from 'svelte/store';

export const uiHidden = writable<boolean>(false);

export function toggleUiHidden(): void {
  uiHidden.update((v) => !v);
}

/** Restore the UI if hidden (no-op when already visible). Called at the
 * auto-restore transitions: new text begins streaming,
 * input is requested, or a QTE starts. */
export function restoreUi(): void {
  uiHidden.set(false);
}

/** Reset when a story session opens so a hide from a previous session
 * never leaks into the next one. */
export function resetUiVisibility(): void {
  uiHidden.set(false);
}
