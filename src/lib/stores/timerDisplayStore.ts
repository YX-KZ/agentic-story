/**
 * Timer Display Store
 *
 * Reactive store that polls TimerManager and MetronomeManager state
 * and exposes it to UI overlay components. Uses requestAnimationFrame
 * for smooth visual updates without coupling to the manager internals.
 */

import { writable } from 'svelte/store';
import type { TimerState } from '$lib/timer';
import type { MetronomeState } from '$lib/metronome';
import type { TimerManager } from '$lib/timer';
import type { MetronomeManager } from '$lib/metronome';
import type { TimerAppearance } from '$lib/bridge';
import { pollQteState, clearQteManager } from './qteDisplayStore';

// --- Timer display state ---

export interface TimerDisplayState {
  timers: TimerState[];
  // User-level appearance overrides (settings.timer.appearance), if any.
  appearance?: TimerAppearance;
}

export const timerDisplay = writable<TimerDisplayState>({ timers: [] });

// --- Metronome display state ---

export interface MetronomeBeatEvent {
  beat: number;
  accent: number;
  timestamp: number;
}

export interface MetronomeDisplayState {
  metronomes: MetronomeState[];
  lastBeat: MetronomeBeatEvent | null;
}

export const metronomeDisplay = writable<MetronomeDisplayState>({
  metronomes: [],
  lastBeat: null,
});

// --- Polling controller ---

let pollRafId: number | null = null;
let timerMgr: TimerManager | null = null;
let metronomeMgr: MetronomeManager | null = null;

/**
 * Start polling the managers for display state.
 * Call once when framework managers are initialized.
 */
export function startTimerDisplayPolling(
  timerManager: TimerManager,
  metronomeManager: MetronomeManager
): void {
  timerMgr = timerManager;
  metronomeMgr = metronomeManager;

  if (pollRafId !== null) return;
  pollRafId = requestAnimationFrame(pollLoop);
}

/**
 * Stop polling. Call on cleanup/destroy.
 */
export function stopTimerDisplayPolling(): void {
  if (pollRafId !== null) {
    cancelAnimationFrame(pollRafId);
    pollRafId = null;
  }
  timerMgr = null;
  metronomeMgr = null;
  timerDisplay.set({ timers: [] });
  metronomeDisplay.set({ metronomes: [], lastBeat: null });
  clearQteManager();
}

function pollLoop(): void {
  if (timerMgr) {
    timerDisplay.set({
      timers: timerMgr.getActiveTimers(),
      appearance: timerMgr.getAppearance(),
    });
  }
  if (metronomeMgr) {
    metronomeDisplay.set({
      metronomes: metronomeMgr.getActiveMetronomes(),
      lastBeat: null, // Beat events come from the callback, not polling
    });
  }
  pollQteState();
  pollRafId = requestAnimationFrame(pollLoop);
}

/**
 * Push a beat event from the metronome callback into the store.
 * Called by StoryPlayer when it wires up metronome onBeat.
 */
export function pushMetronomeBeat(beat: number, accent: number): void {
  metronomeDisplay.update(s => ({
    ...s,
    lastBeat: { beat, accent, timestamp: performance.now() },
  }));
}
