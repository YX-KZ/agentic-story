/**
 * Shared timer-display formatting.
 *
 * Used by both the floating TimerOverlay and the "docked" bottom timer that
 * StoryPlayer renders inside the dialogue box, so the two stay identical.
 */

import type { TimerState } from './timer';
import type { TimerAppearance } from './bridge';

/** Progress fraction 0..1. Countdown: 1 = full, 0 = expired. */
export function timerProgress(timer: TimerState): number {
  if (timer.durationMs <= 0) return 0;
  if (timer.type === 'countdown') {
    return Math.max(0, Math.min(1, 1 - timer.elapsedMs / timer.durationMs));
  }
  return Math.min(1, timer.elapsedMs / timer.durationMs);
}

/** Remaining (countdown) or elapsed (countup) time as `s` or `m:ss`. */
export function formatTimerTime(timer: TimerState): string {
  const ms = timer.type === 'countdown'
    ? Math.max(0, timer.durationMs - timer.elapsedMs)
    : timer.elapsedMs;
  const totalSec = Math.ceil(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min}:${sec.toString().padStart(2, '0')}` : `${sec}`;
}

/**
 * Fill/text colour for the current urgency. Returns CSS that falls back to a
 * concrete hex when the `--timer-*` custom properties aren't in scope (e.g. the
 * docked bar lives in the dialogue box, not under `.timer-overlay`).
 */
export function timerUrgencyColor(timer: TimerState): string {
  if (timer.urgency === 'none') return 'var(--timer-fill, #88c0d0)';
  if (timer.urgency !== 'color_shift' && timer.urgency !== 'pulse' && timer.urgency !== 'heartbeat') {
    return 'var(--timer-fill, #88c0d0)';
  }
  const p = timerProgress(timer);
  if (p > 0.5) return 'var(--timer-safe, #a3be8c)';
  if (p > 0.25) return 'var(--timer-warning, #ebcb8b)';
  return 'var(--timer-danger, #bf616a)';
}

const VALID_POSITIONS = new Set([
  'top', 'bottom', 'top_left', 'top_right', 'bottom_left', 'bottom_right',
]);

/**
 * Resolve overlay placement following the user > story > default rule:
 * a user setting (appearance.position) wins over the first visible timer's
 * own `# timer_position:`, which wins over 'top'.
 */
export function resolveTimerPosition(
  timers: TimerState[],
  appearance?: TimerAppearance,
): string {
  const candidate = appearance?.position || timers.find((t) => t.visible)?.position || 'bottom';
  return VALID_POSITIONS.has(candidate) ? candidate : 'bottom';
}
