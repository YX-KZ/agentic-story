/**
 * Overlay panel store
 *
 * Controls which overlay panel (if any) is shown on top of the current page.
 * The page underneath stays mounted — story playback is not interrupted.
 */

import { writable } from 'svelte/store';

export type OverlayPanel = 'model-manager' | 'settings' | null;

/** The currently visible overlay panel, or null if none. */
export const activeOverlay = writable<OverlayPanel>(null);

export function openOverlay(panel: OverlayPanel) {
  activeOverlay.set(panel);
}

export function closeOverlay() {
  activeOverlay.set(null);
}

/** The About popup. Separate from the panels: it opens on top of Settings
 *  without closing it, so unsaved edits are kept. */
export const aboutOpen = writable(false);
