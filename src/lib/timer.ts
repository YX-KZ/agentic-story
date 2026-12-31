/**
 * Timer Manager
 *
 * Framework-level timer system. Lifetime is scope-based: story-scoped timers
 * survive knot changes; knot/stitch-scoped timers (the Ink default) are
 * silently retired via stopOutOfScope() when the story leaves their owner.
 * Single shared requestAnimationFrame loop for all timers.
 * StoryPlayer uses the TimerManager class directly. The plain-object API on
 * window.AgenticStory.timer is for game.js, which the app does not load yet.
 */

import type { TimerSettings, TimerAppearance } from "./bridge";
import { addLogEntry } from "./stores/transparencyStore";

// --- Public types ---

export type TimerStyle = 'bar' | 'arc' | 'digital' | 'minimal' | 'hidden';
export type UrgencyMode = 'none' | 'color_shift' | 'pulse' | 'accelerate' | 'heartbeat';
export type DurationPreset = 'very_short' | 'short' | 'medium' | 'long' | 'very_long' | 'marathon';
// On-screen placement of the timer overlay. Set per scene by the author via
// `# timer_position:`; a user setting (timer.appearance.position) overrides it.
export type TimerPosition = 'top' | 'bottom' | 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
// Timer lifetime relative to the story location that created it. `knot`
// (the default for Ink-created timers) and `stitch` timers are silently
// stopped when the story leaves their owner (stopOutOfScope); `story` timers
// persist until they fire or are stopped explicitly. Authors set it via the
// sticky `# timer_scope:` tag.
export type TimerScope = 'stitch' | 'knot' | 'story';

/** A preset's range in milliseconds; a timer draws uniformly inside it. */
export interface PresetRangeMs {
  minMs: number;
  maxMs: number;
}

/**
 * Default preset ranges — the player overrides them in Settings → You → Timers
 * (settings.timer.ranges, seconds). Mirrors Rust `TimerRanges::default()`
 * (src-tauri/src/fs/settings.rs). There is no zero preset: a story that
 * wants no wait simply has no timer.
 */
export const PRESET_DEFAULTS: Record<DurationPreset, PresetRangeMs> = {
  very_short: { minMs: 1000, maxMs: 3000 },
  short: { minMs: 8000, maxMs: 15000 },
  medium: { minMs: 15000, maxMs: 30000 },
  long: { minMs: 30000, maxMs: 70000 },
  very_long: { minMs: 60000, maxMs: 120000 },
  marathon: { minMs: 150000, maxMs: 400000 },
};

/** The presets, in Settings order. */
export const CONFIGURABLE_PRESETS = ['very_short', 'short', 'medium', 'long', 'very_long', 'marathon'] as const;

/**
 * THE one mapping from user settings to preset ranges (ms). Missing,
 * non-finite or negative values fall back / clamp; a reversed pair swaps.
 */
export function buildPresetRanges(settings?: TimerSettings): Record<DurationPreset, PresetRangeMs> {
  const out: Record<DurationPreset, PresetRangeMs> = { ...PRESET_DEFAULTS };
  const ranges = settings?.ranges;
  if (!ranges) return out;
  for (const preset of CONFIGURABLE_PRESETS) {
    const r = ranges[preset];
    if (!r || !Number.isFinite(r.min) || !Number.isFinite(r.max)) continue;
    const a = Math.max(0, r.min) * 1000;
    const b = Math.max(0, r.max) * 1000;
    out[preset] = a <= b ? { minMs: a, maxMs: b } : { minMs: b, maxMs: a };
  }
  return out;
}

/** Draw a duration (ms) from a range. */
function drawFromRange(r: PresetRangeMs): number {
  return r.minMs + Math.random() * (r.maxMs - r.minMs);
}

/** Is `name` a duration preset (case-insensitive)? */
export function isDurationPreset(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, name.trim().toLowerCase());
}

/**
 * Resolve a preset against the DEFAULT ranges — for the rare path that has no
 * TimerManager (e.g. a monologue gap before framework managers exist).
 */
export function resolvePresetDefault(name: string): number | null {
  const r = PRESET_DEFAULTS[name.trim().toLowerCase() as DurationPreset];
  return r ? drawFromRange(r) : null;
}

export interface TimerOptions {
  name?: string;
  type: 'countdown' | 'countup';
  duration: number | string | { min: number | string; max: number | string };
  /** Lifetime scope (default 'story' for JS-created timers; StoryPlayer passes
   *  'knot' for Ink-created ones). Non-story scopes need an ownerPath. */
  scope?: TimerScope;
  /** Owner location: knot name for 'knot' scope, `knot.stitch` path for
   *  'stitch' scope. Missing/null with a non-story scope falls back to
   *  'story' with a Transparency warning (never silently lose a timer). */
  ownerPath?: string | null;
  visible?: boolean;
  style?: TimerStyle;
  position?: TimerPosition;    // overlay placement (default 'top')
  urgency?: UrgencyMode;
  urgencyStart?: number;
  warningAt?: number;          // Milliseconds remaining (function args are ms; the # timer_warning: tag is seconds — StoryPlayer converts)
  onTick?: (value: number) => void;
  onWarning?: () => void;
  onComplete?: () => void;
  onCancel?: () => void;
  onMax?: () => void;          // countup only: fired when maxDuration reached
  maxDuration?: number | string; // countup only
  /** Idle mode (# timer_idle:): the countdown runs only while the scene is
   *  quiet — the manager's idleResetProbe pins it at full (character
   *  speaking/revealing), idleFreezeProbe holds its value (hidden-UI), and
   *  resetIdleTimers() restarts it on player typing. */
  idle?: boolean;
  /** Save/load restore support: create the timer partway through (clamped to
   *  [0, duration]). Used for story-scoped timers, which preserve remaining
   *  time across a restore; scene-scoped timers restore fresh instead. */
  initialElapsedMs?: number;
}

export interface TimerHandle {
  id: string;
  start(): void;
  pause(): void;
  resume(): void;
  cancel(): void;
  addTime(ms: number): void;
  /** Restart from full: elapsed to 0, warning re-armed, tick re-primed. */
  reset(): void;
  getRemaining(): number;
  getElapsed(): number;
  getDuration(): number;
  isPaused(): boolean;
  isRunning(): boolean;
}

export interface TimerState {
  id: string;
  name: string;
  type: 'countdown' | 'countup';
  durationMs: number;
  elapsedMs: number;
  paused: boolean;
  running: boolean;
  visible: boolean;
  style: TimerStyle;
  position: TimerPosition;
  urgency: UrgencyMode;
  warningFired: boolean;
  scope: TimerScope;
  ownerPath: string | null;
  idle: boolean;
}

// --- Internal timer representation ---

interface InternalTimer {
  id: string;
  name: string;
  type: 'countdown' | 'countup';
  durationMs: number;
  elapsedMs: number;
  paused: boolean;
  running: boolean;
  visible: boolean;
  style: TimerStyle;
  position: TimerPosition;
  urgency: UrgencyMode;
  urgencyStart: number;
  warningAtMs: number;       // 0 = no warning
  warningFired: boolean;
  lastTickSec: number;       // Last second value where onTick fired
  scope: TimerScope;
  ownerPath: string | null;  // knot name (knot scope) or knot.stitch (stitch scope)
  idle: boolean;
  onTick?: (value: number) => void;
  onWarning?: () => void;
  onComplete?: () => void;
  onCancel?: () => void;
  onMax?: () => void;
}

// --- TimerManager ---

export class TimerManager {
  private timers: Map<string, InternalTimer> = new Map();
  private animFrameId: number | null = null;
  private lastFrameTime: number = 0;
  private durations: Record<DurationPreset, PresetRangeMs>;
  private pauseOnBlur: boolean;
  private appearance: TimerAppearance | undefined;
  private nextId = 0;

  /**
   * Called whenever a timer leaves the registry, however it dies — completion,
   * cancel, stopAll/cancelAll, scope retirement. Lets the owner release
   * per-timer resources (scene holds) in ONE place instead of chasing every
   * removal path. Fires AFTER the timer's own callbacks (onComplete/onCancel).
   */
  onRetire: ((timer: TimerState) => void) | null = null;

  /**
   * Idle-mode gates, consulted each tick for `idle: true` timers only.
   * idleResetProbe true ⇒ the timer is PINNED AT FULL (elapsed re-zeroed,
   * warning re-armed): the character is speaking / a reply is revealing, so
   * silence counts from zero once it finishes. idleFreezeProbe true ⇒ the
   * countdown HOLDS its current value (hidden-UI / full-picture mode) and
   * resumes where it was. Reset wins when both are true. Author
   * pause/resume (`~ timer_pause()`) is orthogonal — a paused timer skips
   * the tick before either probe is read.
   */
  idleResetProbe: (() => boolean) | null = null;
  idleFreezeProbe: (() => boolean) | null = null;

  /** Player-typing signal: restart every running idle timer from full. */
  resetIdleTimers(): void {
    for (const timer of this.timers.values()) {
      if (timer.idle && timer.running) this.resetInternal(timer);
    }
  }

  private resetInternal(timer: InternalTimer): void {
    timer.elapsedMs = 0;
    timer.warningFired = false;
    timer.lastTickSec = -1;
  }

  constructor(settings?: TimerSettings) {
    this.durations = buildPresetRanges(settings);
    this.pauseOnBlur = settings?.pause_on_blur ?? false;
    this.appearance = settings?.appearance;

    // Bind blur/focus handlers if pause_on_blur is enabled
    if (this.pauseOnBlur && typeof window !== 'undefined') {
      window.addEventListener('blur', this.handleBlur);
      window.addEventListener('focus', this.handleFocus);
    }
  }

  /**
   * Re-apply user timer settings mid-session (settings dialog save). Preset
   * durations and appearance overrides affect the NEXT timer start / next
   * display frame; already-running timers keep their resolved duration.
   */
  applySettings(settings?: TimerSettings): void {
    this.durations = buildPresetRanges(settings);
    this.appearance = settings?.appearance;
    const pauseOnBlur = settings?.pause_on_blur ?? false;
    if (pauseOnBlur !== this.pauseOnBlur && typeof window !== 'undefined') {
      if (pauseOnBlur) {
        window.addEventListener('blur', this.handleBlur);
        window.addEventListener('focus', this.handleFocus);
      } else {
        window.removeEventListener('blur', this.handleBlur);
        window.removeEventListener('focus', this.handleFocus);
      }
    }
    this.pauseOnBlur = pauseOnBlur;
  }

  private handleBlur = () => {
    if (this.pauseOnBlur) this.pauseAll();
  };

  private handleFocus = () => {
    if (this.pauseOnBlur) this.resumeAll();
  };

  /**
   * Resolve a duration value to milliseconds, or null when unresolvable.
   *
   * Strict by design: a string must be a preset name or a full-string number.
   * `parseFloat("10s")` would happily return 10 (milliseconds!) and fire the
   * timer near-instantly — the load-time lint flags suffixed values, and the
   * runtime answer to one is "no timer", never a misparsed one (warn-and-play).
   */
  resolveDuration(duration: number | string | { min: number | string; max: number | string }): number | null {
    if (typeof duration === 'number') return duration;

    if (typeof duration === 'string') {
      // A preset draws a FRESH random duration inside the player's range on
      // every call (case-insensitive, like the linter).
      const preset = this.presetRange(duration);
      if (preset) return drawFromRange(preset);
      if (/^-?\d+(?:\.\d+)?$/.test(duration.trim())) return parseFloat(duration);
      return null;
    }

    // Random range. A preset at either end contributes its own bound:
    // { min: 'short', max: 'long' } spans short's min to long's max.
    const bound = (v: number | string, end: 'minMs' | 'maxMs'): number | null => {
      if (typeof v === 'string') {
        const preset = this.presetRange(v);
        if (preset) return preset[end];
      }
      return this.resolveDuration(v);
    };
    const minMs = bound(duration.min, 'minMs');
    const maxMs = bound(duration.max, 'maxMs');
    if (minMs === null || maxMs === null) return null;
    return minMs + Math.random() * (maxMs - minMs);
  }

  /** The player's range for a preset name (case-insensitive), if it is one. */
  private presetRange(name: string): PresetRangeMs | undefined {
    const key = name.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(this.durations, key)
      ? this.durations[key as DurationPreset]
      : undefined;
  }

  /**
   * Create a timer. Does NOT auto-start; call start() on the handle.
   * Returns null (with a Transparency warning) when the duration is
   * unresolvable — callers skip the timer rather than run a misparsed one.
   */
  create(options: TimerOptions): TimerHandle | null {
    const durationMs = this.resolveDuration(options.duration);
    if (durationMs === null) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'timer',
        severity: 'warning',
        source: 'timer_manager',
        message: `Invalid timer duration ${JSON.stringify(options.duration)} — timer not created. Use seconds (plain number) or a preset (${Object.keys(PRESET_DEFAULTS).join(', ')}).`,
        details: { name: options.name, duration: options.duration },
      });
      return null;
    }
    const id = `timer_${this.nextId++}`;

    // Warning threshold: plain milliseconds remaining. (Pre-1.0 this field
    // had a seconds/fraction heuristic that made `# timer_warning: 1` mean
    // "100% of the duration" — removed with the value-grammar freeze: tag
    // values are seconds, converted at the tag site; JS/function args are ms.)
    const warningAtMs = options.warningAt ?? 0;

    // Resolve scope: a non-story scope without an owner can never be matched
    // by stopOutOfScope, so it would silently behave like a story timer —
    // make that explicit (and visible) instead.
    let scope: TimerScope = options.scope ?? 'story';
    let ownerPath = options.ownerPath ?? null;
    if (scope !== 'story' && !ownerPath) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'timer',
        severity: 'warning',
        source: 'timer_manager',
        message: `Timer "${options.name || id}" requested ${scope} scope but no owner location was available — falling back to story scope.`,
        details: { name: options.name, scope },
      });
      scope = 'story';
      ownerPath = null;
    }

    const timer: InternalTimer = {
      id,
      name: options.name || id,
      type: options.type,
      durationMs,
      elapsedMs: Math.min(Math.max(options.initialElapsedMs ?? 0, 0), durationMs),
      paused: false,
      running: false,
      visible: options.visible ?? true,
      style: options.style ?? 'bar',
      position: options.position ?? 'bottom',
      urgency: options.urgency ?? 'color_shift',
      urgencyStart: options.urgencyStart ?? 0.25,
      warningAtMs,
      warningFired: false,
      lastTickSec: -1,
      scope,
      ownerPath,
      idle: options.idle ?? false,
      onTick: options.onTick,
      onWarning: options.onWarning,
      onComplete: options.onComplete,
      onCancel: options.onCancel,
      onMax: options.onMax,
    };

    this.timers.set(id, timer);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'timer',
      severity: 'safe',
      source: 'timer_manager',
      message: `Timer created: ${timer.name} (${options.type}, ${durationMs}ms${scope !== 'story' ? `, ${scope}-scoped to ${ownerPath}` : ''})`,
      details: { id, name: timer.name, type: options.type, durationMs, scope, ownerPath },
    });

    return this.makeHandle(id);
  }

  /** Whether a timer with this id is still registered (not completed,
   *  cancelled, or scope-retired). Save snapshots use this to prune dead
   *  registry entries — handle getters return 0/false for a missing id,
   *  which can't be told apart from a real state. */
  has(id: string): boolean {
    return this.timers.has(id);
  }

  private makeHandle(id: string): TimerHandle {
    return {
      id,
      start: () => this.start(id),
      pause: () => this.pause(id),
      resume: () => this.resume(id),
      cancel: () => this.cancel(id),
      addTime: (ms: number) => this.addTime(id, ms),
      reset: () => this.reset(id),
      getRemaining: () => this.getRemaining(id),
      getElapsed: () => this.getElapsed(id),
      getDuration: () => this.getDuration(id),
      isPaused: () => this.isPaused(id),
      isRunning: () => this.isRunning(id),
    };
  }

  private start(id: string): void {
    const timer = this.timers.get(id);
    if (!timer || timer.running) return;
    timer.running = true;
    timer.paused = false;
    this.ensureLoop();
  }

  private pause(id: string): void {
    const timer = this.timers.get(id);
    if (!timer || !timer.running) return;
    timer.paused = true;
  }

  private resume(id: string): void {
    const timer = this.timers.get(id);
    if (!timer || !timer.paused) return;
    timer.paused = false;
    this.ensureLoop();
  }

  private cancel(id: string): void {
    const timer = this.timers.get(id);
    if (!timer) return;
    const onCancel = timer.onCancel;
    const snapshot = this.snapshotTimer(timer);
    this.timers.delete(id);
    if (onCancel) onCancel();
    this.onRetire?.(snapshot);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'timer',
      severity: 'safe',
      source: 'timer_manager',
      message: `Timer cancelled: ${timer.name}`,
      details: { id },
    });
    this.checkStopLoop();
  }

  private addTime(id: string, ms: number): void {
    const timer = this.timers.get(id);
    if (!timer) return;
    if (timer.type === 'countdown') {
      timer.durationMs += ms;
    }
    // For countup, addTime doesn't make sense — ignore silently
  }

  private reset(id: string): void {
    const timer = this.timers.get(id);
    if (!timer) return;
    this.resetInternal(timer);
  }

  private getRemaining(id: string): number {
    const timer = this.timers.get(id);
    if (!timer) return 0;
    if (timer.type === 'countdown') {
      return Math.max(0, timer.durationMs - timer.elapsedMs);
    }
    return 0; // countup has no "remaining"
  }

  private getElapsed(id: string): number {
    const timer = this.timers.get(id);
    return timer?.elapsedMs ?? 0;
  }

  private getDuration(id: string): number {
    const timer = this.timers.get(id);
    return timer?.durationMs ?? 0;
  }

  private isPaused(id: string): boolean {
    const timer = this.timers.get(id);
    return timer?.paused ?? false;
  }

  private isRunning(id: string): boolean {
    const timer = this.timers.get(id);
    return timer?.running ?? false;
  }

  // --- Bulk operations ---

  /** Silent kill — no per-timer events fired (onRetire still notifies) */
  stopAll(): void {
    const stopped = Array.from(this.timers.values()).map(t => this.snapshotTimer(t));
    this.timers.clear();
    this.stopLoop();
    for (const t of stopped) this.onRetire?.(t);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'timer',
      severity: 'safe',
      source: 'timer_manager',
      message: 'All timers stopped (silent)',
      details: {},
    });
  }

  /**
   * Silently stop timers whose owner location no longer matches the current
   * story position. `knot`-scoped timers stop when the current knot differs
   * from their owner knot; `stitch`-scoped timers stop when the current
   * stitch path differs from their owner path; `story` timers never stop
   * here. NO callbacks fire (no onComplete, no onCancel, no fail divert) —
   * leaving the scene simply retires its timers. Returns the stopped timers'
   * states so the caller can release gate holds / log context.
   */
  stopOutOfScope(currentKnot: string | null, currentStitchPath: string | null): TimerState[] {
    const stopped: TimerState[] = [];
    for (const [id, timer] of this.timers) {
      if (timer.scope === 'story' || !timer.ownerPath) continue;
      const ownerKnot = timer.ownerPath.split('.')[0];
      const outOfScope =
        timer.scope === 'knot'
          ? ownerKnot !== currentKnot
          : timer.ownerPath !== currentStitchPath;
      if (outOfScope) {
        stopped.push(this.snapshotTimer(timer));
        this.timers.delete(id);
      }
    }
    for (const t of stopped) this.onRetire?.(t);
    if (stopped.length > 0) {
      this.checkStopLoop();
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'timer',
        severity: 'safe',
        source: 'timer_manager',
        message: `Timer(s) auto-cancelled leaving ${stopped[0].scope === 'stitch' ? (stopped[0].ownerPath ?? 'stitch') : (stopped[0].ownerPath?.split('.')[0] ?? 'knot')}: ${stopped.map(t => t.name).join(', ')}`,
        details: { stopped: stopped.map(t => ({ name: t.name, scope: t.scope, ownerPath: t.ownerPath })), currentKnot, currentStitchPath },
      });
    }
    return stopped;
  }

  /** Cancel all — fires onCancel for each */
  cancelAll(): void {
    const callbacks: (() => void)[] = [];
    const cancelled = Array.from(this.timers.values()).map(t => this.snapshotTimer(t));
    for (const timer of this.timers.values()) {
      if (timer.onCancel) callbacks.push(timer.onCancel);
    }
    this.timers.clear();
    this.stopLoop();
    for (const cb of callbacks) cb();
    for (const t of cancelled) this.onRetire?.(t);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'timer',
      severity: 'safe',
      source: 'timer_manager',
      message: 'All timers cancelled',
      details: {},
    });
  }

  pauseAll(): void {
    for (const timer of this.timers.values()) {
      if (timer.running) timer.paused = true;
    }
  }

  resumeAll(): void {
    let anyResumed = false;
    for (const timer of this.timers.values()) {
      if (timer.paused) {
        timer.paused = false;
        anyResumed = true;
      }
    }
    if (anyResumed) this.ensureLoop();
  }

  // --- Animation loop ---

  private ensureLoop(): void {
    if (this.animFrameId !== null) return;
    this.lastFrameTime = performance.now();
    this.animFrameId = requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  private checkStopLoop(): void {
    if (this.timers.size === 0) this.stopLoop();
  }

  private tick = (now: number): void => {
    const dt = now - this.lastFrameTime;
    this.lastFrameTime = now;

    const completed: string[] = [];

    for (const [id, timer] of this.timers) {
      if (!timer.running || timer.paused) continue;

      // Idle-mode gates: while the character is speaking/revealing, the
      // silence clock is pinned at full (reset probe); while the UI is
      // hidden it holds its value (freeze probe). Reset wins.
      if (timer.idle) {
        if (this.idleResetProbe?.()) {
          this.resetInternal(timer);
          continue;
        }
        if (this.idleFreezeProbe?.()) continue;
      }

      timer.elapsedMs += dt;

      if (timer.type === 'countdown') {
        const remaining = Math.max(0, timer.durationMs - timer.elapsedMs);
        const currentSec = Math.floor(remaining / 1000);

        // Fire onTick once per second
        if (currentSec !== timer.lastTickSec) {
          timer.lastTickSec = currentSec;
          if (timer.onTick) timer.onTick(remaining);
        }

        // Fire warning
        if (!timer.warningFired && timer.warningAtMs > 0 && remaining <= timer.warningAtMs) {
          timer.warningFired = true;
          if (timer.onWarning) timer.onWarning();
        }

        // Complete
        if (remaining <= 0) {
          completed.push(id);
          if (timer.onComplete) timer.onComplete();
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'timer',
            severity: 'safe',
            source: 'timer_manager',
            message: `Timer completed: ${timer.name}`,
            details: { id },
          });
        }
      } else {
        // countup
        const currentSec = Math.floor(timer.elapsedMs / 1000);
        if (currentSec !== timer.lastTickSec) {
          timer.lastTickSec = currentSec;
          if (timer.onTick) timer.onTick(timer.elapsedMs);
        }

        // Check max duration
        if (timer.durationMs > 0 && timer.elapsedMs >= timer.durationMs) {
          completed.push(id);
          if (timer.onMax) timer.onMax();
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'timer',
            severity: 'safe',
            source: 'timer_manager',
            message: `Timer max reached: ${timer.name}`,
            details: { id },
          });
        }
      }
    }

    // Remove completed timers
    for (const id of completed) {
      const timer = this.timers.get(id);
      this.timers.delete(id);
      if (timer) this.onRetire?.(this.snapshotTimer(timer));
    }

    // Continue loop if timers remain
    if (this.timers.size > 0) {
      this.animFrameId = requestAnimationFrame(this.tick);
    } else {
      this.animFrameId = null;
    }
  };

  // --- State queries ---

  getActiveTimers(): TimerState[] {
    return Array.from(this.timers.values()).map(t => this.snapshotTimer(t));
  }

  private snapshotTimer(t: InternalTimer): TimerState {
    return {
      id: t.id,
      name: t.name,
      type: t.type,
      durationMs: t.durationMs,
      elapsedMs: t.elapsedMs,
      paused: t.paused,
      running: t.running,
      visible: t.visible,
      style: t.style,
      position: t.position,
      urgency: t.urgency,
      warningFired: t.warningFired,
      scope: t.scope,
      ownerPath: t.ownerPath,
      idle: t.idle,
    };
  }

  /** User-level timer appearance overrides (from settings.timer.appearance). */
  getAppearance(): TimerAppearance | undefined {
    return this.appearance;
  }

  // --- Save/Load ---

  serialize(): TimerState[] {
    return this.getActiveTimers();
  }

  restore(states: TimerState[]): void {
    this.stopAll();
    for (const s of states) {
      const timer: InternalTimer = {
        id: s.id,
        name: s.name,
        type: s.type,
        durationMs: s.durationMs,
        elapsedMs: s.elapsedMs,
        paused: s.paused,
        running: s.running,
        visible: s.visible,
        style: s.style,
        position: s.position ?? 'bottom',
        urgency: s.urgency,
        urgencyStart: 0.25,
        warningAtMs: 0,
        warningFired: s.warningFired,
        lastTickSec: -1,
        // Pre-scope saves default to story so a restored timer never
        // vanishes on the first knot change after load.
        scope: s.scope ?? 'story',
        ownerPath: s.ownerPath ?? null,
        // Pre-idle saves restore as plain timers.
        idle: s.idle ?? false,
      };
      this.timers.set(s.id, timer);
    }
    // Restart loop if any timers are running
    if (Array.from(this.timers.values()).some(t => t.running && !t.paused)) {
      this.ensureLoop();
    }
  }

  /** Cleanup event listeners */
  destroy(): void {
    this.stopAll();
    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', this.handleBlur);
      window.removeEventListener('focus', this.handleFocus);
    }
  }
}

// --- Plain-object API for window.AgenticStory.timer ---

export interface TimerAPI {
  /** Returns null when the duration is unresolvable (invalid string). */
  create(options: TimerOptions): TimerHandle | null;
  stopAll(): void;
  cancelAll(): void;
  pauseAll(): void;
  resumeAll(): void;
  getActive(): TimerState[];
  serialize(): TimerState[];
  restore(states: TimerState[]): void;
}

export function createTimerAPI(manager: TimerManager): TimerAPI {
  return {
    create: (options) => manager.create(options),
    stopAll: () => manager.stopAll(),
    cancelAll: () => manager.cancelAll(),
    pauseAll: () => manager.pauseAll(),
    resumeAll: () => manager.resumeAll(),
    getActive: () => manager.getActiveTimers(),
    serialize: () => manager.serialize(),
    restore: (states) => manager.restore(states),
  };
}
