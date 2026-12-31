import { PRESET_DEFAULTS, CONFIGURABLE_PRESETS } from '$lib/timer';
import type { TimerRanges } from '$lib/bridge';

// Author-facing duration presets. Each is a player-set range in SECONDS
// (decimals allowed); a timer that names the preset draws a fresh time
// inside the range every time it starts. Defaults come from timer.ts.
// (No zero/"instant" preset: a story that wants no wait has no timer.)
export type PresetKey = keyof TimerRanges;

export const TIMER_PRESETS: { key: PresetKey; label: string; hint: string }[] = [
  { key: 'very_short', label: 'Very short', hint: 'Quick reactions' },
  { key: 'short', label: 'Short', hint: 'Simple tasks' },
  { key: 'medium', label: 'Medium', hint: 'Standard activities' },
  { key: 'long', label: 'Long', hint: 'Complex tasks' },
  { key: 'very_long', label: 'Very long', hint: 'Extended activities' },
  { key: 'marathon', label: 'Marathon', hint: 'Endurance challenges' },
];

export function defaultTimerRanges(): TimerRanges {
  const out = {} as TimerRanges;
  for (const key of CONFIGURABLE_PRESETS) {
    const r = PRESET_DEFAULTS[key];
    out[key] = { min: r.minMs / 1000, max: r.maxMs / 1000 };
  }
  return out;
}

/** Presets whose range can't be saved (blank, negative, or max < min). */
export function invalidTimerPresets(ranges: TimerRanges | null | undefined): PresetKey[] {
  if (!ranges) return [];
  return TIMER_PRESETS.map((p) => p.key).filter((key) => {
    const r = ranges[key];
    return !r || !Number.isFinite(r.min) || !Number.isFinite(r.max) || r.min < 0 || r.max < r.min;
  });
}
