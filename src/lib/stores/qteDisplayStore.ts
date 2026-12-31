/**
 * QTE Display Store
 *
 * Reactive store bridging QteManager state to UI overlay components.
 * Polling is driven by timerDisplayStore's existing rAF loop (no second rAF).
 * Fail effects are event-driven (pushed via callback, not polled).
 */

import { writable } from 'svelte/store';
import type { QteDisplaySnapshot, QteFailEffect, QteManager } from '$lib/qte';
import { restoreUi } from '$lib/stores/uiVisibilityStore';

// --- QTE display state ---

export interface QteDisplayState {
  active: QteDisplaySnapshot | null;
  failEvent: { effect: QteFailEffect; timestamp: number } | null;
}

export const qteDisplay = writable<QteDisplayState>({
  active: null,
  failEvent: null,
});

// --- Manager reference ---

let qteMgr: QteManager | null = null;

/**
 * Set the QteManager instance for polling.
 * Call once when framework managers are initialized.
 */
export function setQteManager(manager: QteManager): void {
  qteMgr = manager;
}

/**
 * Clear the QteManager reference and reset state.
 * Call on cleanup/destroy.
 */
export function clearQteManager(): void {
  qteMgr = null;
  qteDisplay.set({ active: null, failEvent: null });
}

// Tracks the previous poll's active state so a QTE *starting* (null → active)
// can auto-restore hidden UI exactly once, without fighting the
// user every frame while the QTE runs.
let qteWasActive = false;

/**
 * Poll QTE state from the manager.
 * Called from timerDisplayStore's pollLoop — not its own rAF.
 */
export function pollQteState(): void {
  if (!qteMgr) return;
  const active = qteMgr.getDisplayState();
  if (active && !qteWasActive) restoreUi();
  qteWasActive = active != null;
  qteDisplay.update(s => ({
    ...s,
    active,
  }));
}

/**
 * Push a fail effect event.
 * Called from QTE onAttemptFail/onFail callback.
 */
export function pushQteFailEffect(effect: QteFailEffect): void {
  qteDisplay.update(s => ({
    ...s,
    failEvent: { effect, timestamp: performance.now() },
  }));
}

/**
 * Clear the fail event after animation completes.
 */
export function clearQteFailEffect(): void {
  qteDisplay.update(s => ({ ...s, failEvent: null }));
}
