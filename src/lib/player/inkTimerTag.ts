// # timer: / # timer_idle: tag → TimerManager (SPLIT-P8d). A NEW module —
// player/pipelineTimer.ts is the timing-diagnostics spans utility, a
// different concern. The onComplete closure is the risk center: it
// supersedes the active pipeline, keeps the interrupted line for same-knot
// idle rotation, jumps, and re-advances — all through component-wired ctx
// callbacks with the bodies verbatim.

import { addLogEntry } from "$lib/stores/transparencyStore";
import { parseTimerGate, parseInkTimerDuration, type InkEngine, type StoryChoice } from "$lib/inkEngine";
import { resolvePresetDefault, type TimerManager, type TimerScope, type TimerStyle, type TimerPosition, type UrgencyMode } from "$lib/timer";
import type { SoundPlayer } from "$lib/sound";

export interface InkTimerTagCtx {
  getTimerManager(): TimerManager | null;
  getEngine(): InkEngine | null;
  getSoundPlayer(): SoundPlayer | null;
  getCurrentKnot(): string | null;
  // onComplete flow seams — component-wired to the pipeline/speculation/
  // utterance-stack owners; bodies stay in the component.
  supersedeActivePipeline(reason: string): void;
  disarmTimerDestination(reason: string): void;
  stackCurrentUtterance(): void;
  setSameKnotContinuation(v: boolean): void;
  getPriorUtterancesCount(): number;
  getChoices(): StoryChoice[];
  setHeldChoices(v: StoryChoice[]): void;
  advanceAndCollect(): Promise<void>;
  maybeStartSpeculation(): void;
  /** Arm the deterministic timeout destination for speculation. */
  setArmedTimer(destination: string, name: string): void;
}

/**
 * The declarative identity of an Ink-created timer — everything needed to
 * re-create it (with its divert/hold/speculation wiring) WITHOUT re-reading
 * sticky tags from the engine. Save snapshots serialize this verbatim:
 * sticky-tag state at the restore position may differ from what it was when
 * a story-scoped timer was created three knots ago, so tag re-parsing is
 * not a faithful restore path.
 */
export interface ResolvedInkTimerConfig {
  timerName: string;
  /** Seconds or preset string, resolved by TimerManager (presets re-resolve
   *  against the CURRENT user duration settings on restore — intended). */
  duration: string | undefined;
  failKnot: string | undefined;
  scope: TimerScope;
  ownerPath: string | null;
  idle: boolean;
  style: TimerStyle;
  position: TimerPosition;
  visible: boolean;
  urgency: UrgencyMode;
  /** Milliseconds remaining at which the warning fires (0 = none). */
  warningAtMs: number;
}

/** How an Ink-driven timer LOOKS — read from the sticky # timer_* tags. */
export interface InkTimerAppearance {
  style: TimerStyle;
  position: TimerPosition;
  visible: boolean;
  urgency: UrgencyMode;
  /** Milliseconds remaining at which the warning fires (0 = none). */
  warningAtMs: number;
}

/**
 * THE one reader of the sticky appearance tags (# timer_style:,
 * # timer_position:, # timer_visible:, # timer_urgency:, # timer_warning:)
 * and their defaults. Every Ink-driven timer — a # timer: / # timer_idle:,
 * and a monologue # gap: wait — goes through here, so a default or a new
 * appearance tag changes all of them at once.
 */
export function readInkTimerAppearance(tags: Record<string, unknown>): InkTimerAppearance {
  const warning = tags.timer_warning;
  return {
    style: ((tags.timer_style as string) || 'bar') as TimerStyle,
    position: ((tags.timer_position as string) || 'bottom') as TimerPosition,
    visible: tags.timer_visible !== 'false',
    urgency: ((tags.timer_urgency as string) || 'color_shift') as UrgencyMode,
    // Tag value is SECONDS (frozen grammar); the manager takes ms.
    warningAtMs: warning ? parseFloat(String(warning)) * 1000 : 0,
  };
}

/**
 * Start a monologue `# gap:` wait as a STANDARD story timer: the usual timer
 * widget, the shared appearance reader, knot scope. `delay` is milliseconds
 * or a preset name — a preset is resolved by the TimerManager against the
 * player's Settings → You → Timers range (a fresh draw per wait). Without a manager
 * (framework not up yet) it falls back to a silent setTimeout, drawing a
 * preset from the default ranges. The gap timer is not saved: the monologue
 * re-arms its own gate.
 */
export function startInkGapTimer(opts: {
  timerManager: TimerManager | null;
  tags: Record<string, unknown>;
  delay: number | string;
  ownerKnot: string | null;
  onDone: () => void;
}): { cancel(): void } {
  const { timerManager, tags, delay, ownerKnot, onDone } = opts;
  const silent = () => {
    const ms = typeof delay === 'number' ? delay : (resolvePresetDefault(delay) ?? 0);
    const id = setTimeout(onDone, ms);
    return { cancel: () => clearTimeout(id) };
  };
  if (!timerManager) return silent();
  const { warningAtMs, ...look } = readInkTimerAppearance(tags);
  const handle = timerManager.create({
    name: '__monologue_gap',
    type: 'countdown',
    // TimerManager takes a number as MILLISECONDS; a preset name as-is.
    duration: delay,
    scope: 'knot',
    ownerPath: ownerKnot,
    ...look,
    warningAt: warningAtMs > 0 ? warningAtMs : undefined,
    onComplete: onDone,
  });
  if (!handle) return silent();
  handle.start();
  return { cancel: () => handle.cancel() };
}

/** One live Ink timer in a save snapshot. */
export interface SerializedInkTimer {
  config: ResolvedInkTimerConfig;
  elapsedMs: number;
  paused: boolean;
}

export function createInkTimerTag(ctx: InkTimerTagCtx) {
  let timerGateSeq = 0;

  /** Live Ink-created timers by TimerManager id. Entries are pruned lazily
   *  (snapshot time) against `timerManager.has(id)` — completion, cancel,
   *  and scope retirement all remove the timer from the manager. */
  const inkTimerRegistry = new Map<string, { config: ResolvedInkTimerConfig; handle: { id: string; getElapsed(): number; isPaused(): boolean; pause(): void } }>();

  /**
   * Create + start a timer from its resolved config — the shared core of
   * the tag path and the save-restore path. Owns the onComplete divert
   * closure, the keyed scene hold, and speculation arming, so a restored
   * timer behaves identically to a freshly-tagged one.
   */
  function createResolvedInkTimer(
    config: ResolvedInkTimerConfig,
    initialElapsedMs = 0,
  ): { id: string; pause(): void } | null {
    const timerManager = ctx.getTimerManager();
    const engine = ctx.getEngine();
    if (!timerManager || !engine) return null;
    const { timerName, duration, failKnot, scope, ownerPath, idle, style, position, visible, urgency, warningAtMs } = config;

    const handle = timerManager.create({
      name: timerName,
      type: 'countdown',
      duration: parseInkTimerDuration(duration),
      scope,
      ownerPath,
      idle,
      style,
      position,
      visible,
      urgency,
      warningAt: warningAtMs > 0 ? warningAtMs : undefined,
      initialElapsedMs,
      onWarning: () => ctx.getSoundPlayer()?.play('timer_warning', 'sfx'),
      onComplete: () => {
        // The timer's divert supersedes anything in flight — abort a
        // mid-stream beat generation (llama-server stops decoding) and
        // invalidate the suspended pipeline before jumping. (For an idle
        // timer this is a no-op safety: it can only fire in true silence.)
        ctx.supersedeActivePipeline(`timer fired -> ${failKnot ?? 'gate destination'}`);
        ctx.disarmTimerDestination('timer fired');
        // No hold release here: onRetire fires (with this timer's id)
        // right after this callback returns, so THIS timer's scene hold
        // outlives the jump's first dry Continue() below — the window
        // where the old blanket release let a bogus run-dry be recorded —
        // while any OTHER live timer's hold is untouched.
        if (failKnot && ctx.getEngine()) {
          // Keep the interrupted line: a same-knot divert (idle-loop stitch
          // rotation) appends beneath it; a knot change clears the stack.
          ctx.stackCurrentUtterance();
          ctx.setSameKnotContinuation(ctx.getPriorUtterancesCount() > 0);
          ctx.setHeldChoices(ctx.getChoices());  // decision buttons ride through the rotation
          ctx.getEngine()!.jumpToKnot(failKnot);
          // The speculation (if any) is consumed inside generateDialogue
          // via key match; the tail re-arms speculation for the new scene.
          void ctx.advanceAndCollect().then(() => ctx.maybeStartSpeculation());
        }
      },
    });
    if (!handle) return null;
    // Invalid duration → no handle → no hold was acquired: the scene
    // cannot hang on a timer that never ran (the manager already warned).

    handle.start();
    // Any timer that will divert somewhere is a pending autonomous
    // exit: hold the scene open (keyed by this timer's unique id) so
    // running out of content is not treated as story end. Covers the
    // passive gate AND the named + # timer_fail: form — the story is
    // over only when no pending exit remains. Released by onRetire
    // however the timer dies (complete, cancel, stop, scope change).
    if (failKnot) {
      engine.acquireSceneHold(`timer:${handle.id}`, `${timerName} -> ${failKnot}`);
    }
    // A deterministic timeout destination arms speculation: while the
    // player idles, the framework can pre-generate the timeout beat.
    if (failKnot) {
      ctx.setArmedTimer(failKnot, timerName);
    }

    inkTimerRegistry.set(handle.id, { config, handle });
    return handle;
  }

  /**
   * Create a timer from an Ink tag value — shared by `# timer:` (named or
   * passive-gate form) and `# timer_idle:` (the silence clock, gate form
   * only). Reads the sticky timer_* appearance/scope tags, arms the keyed
   * scene hold + speculation when the timer has a divert destination, and
   * starts it. The idle flag flows into TimerManager, whose probes pin the
   * countdown at full while the character speaks and hold it in hidden-UI.
   */
  function createInkTimerFromTag(
    rawValue: string,
    opts: { idle: boolean; timerDuration?: string; timerFail?: string; segmentKnot?: string | null },
  ): void {
    const timerManager = ctx.getTimerManager();
    const engine = ctx.getEngine();
    if (!timerManager || !engine) return;
    const { idle } = opts;
    // Passive-gate form: `10 -> next_scene`. The `->` in the value switches
    // modes — duration + destination travel in the one tag, the timer is
    // auto-named, and the scene auto-holds (no `-> DONE` needed).
    const gate = parseTimerGate(rawValue);

    // The silence clock is gate-form only: without a destination there is
    // nothing to divert to when the conversation lulls. (Lint flags this at
    // load; warn-and-play at runtime.)
    if (idle && !gate) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'timer',
        severity: 'warning',
        source: 'story_player',
        message: `# timer_idle: needs the gate form "N -> target" — got "${rawValue}"; no idle timer created.`,
        details: { value: rawValue },
      });
      return;
    }

    const timerName = gate
      ? `${idle ? '__timer_idle_' : '__timer_gate_'}${timerGateSeq++}`
      : rawValue;
    // In gate mode the duration rides in the tag (falling back to a
    // separate # timer_duration: / the default if the left side is empty).
    const duration = gate ? (gate.duration || opts.timerDuration) : opts.timerDuration;
    // Read sticky settings from current engine tags (the shared reader —
    // the monologue # gap: timer uses the same one).
    const engineTags = engine.getCurrentTags();
    const appearance = readInkTimerAppearance(engineTags);
    const { style, position, urgency } = appearance;
    // Lifetime scope (sticky # timer_scope:). Passive gates are always
    // knot-scoped: a gate is "this scene waits, then moves on" — leaving the
    // scene by any other route retires it. Idle timers default to STITCH
    // scope — the silence clock belongs to the conversation moment, and a
    // choice/goal moving to a sibling stitch must retire it — but the sticky
    // override is honored.
    const defaultScope = idle ? 'stitch' : 'knot';
    const rawScope = (engineTags.timer_scope as string) || defaultScope;
    const scope = ((!idle && gate)
      ? 'knot'
      : (['stitch', 'knot', 'story'].includes(rawScope) ? rawScope : defaultScope)) as TimerScope;
    const ownerPath = scope === 'stitch'
      ? engine.getCurrentStitchPath()
      : (opts.segmentKnot ?? ctx.getCurrentKnot() ?? engine.getCurrentStitchPath()?.split('.')[0] ?? null);

    // Gate destination takes precedence over any stray # timer_fail:.
    const failKnot = gate
      ? gate.destination
      : (opts.timerFail?.replace(/^->\s*/, '').trim() || undefined);

    const config: ResolvedInkTimerConfig = {
      timerName,
      duration,
      failKnot,
      scope,
      ownerPath,
      idle,
      ...appearance,
    };

    const handle = createResolvedInkTimer(config);
    if (handle) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'timer',
        severity: 'safe',
        source: 'story_player',
        message: `Timer started from Ink: ${timerName} (${duration || 'medium'})${idle ? ' [idle/silence]' : gate ? ' [passive gate]' : ''}${scope !== 'story' ? ` [${scope}-scoped]` : ''}`,
        details: { timerName, duration, failKnot, style, position, urgency, gate: !!gate, idle, scope, ownerPath },
      });
    }
  }

  /**
   * Serialize every live Ink-created timer for a save snapshot. Dead
   * registry entries (completed / cancelled / scope-retired) are pruned
   * here against the manager.
   */
  function snapshotInkTimers(): SerializedInkTimer[] {
    const timerManager = ctx.getTimerManager();
    if (!timerManager) return [];
    const out: SerializedInkTimer[] = [];
    for (const [id, entry] of inkTimerRegistry) {
      if (!timerManager.has(id)) {
        inkTimerRegistry.delete(id);
        continue;
      }
      out.push({
        config: entry.config,
        elapsedMs: entry.handle.getElapsed(),
        paused: entry.handle.isPaused(),
      });
    }
    return out;
  }

  /**
   * Re-create timers from a save snapshot. Scope decides the restore
   * policy:
   * - `story`-scoped timers preserve remaining time and paused state — a
   *   60-minute bomb keeps ticking from where it was.
   * - `knot`/`stitch`-scoped timers restart from FULL duration — they are
   *   scene-local by declaration; walking back into the scene re-arms them.
   */
  function restoreInkTimers(timers: SerializedInkTimer[]): void {
    for (const saved of timers) {
      const preserve = saved.config.scope === 'story';
      const handle = createResolvedInkTimer(saved.config, preserve ? saved.elapsedMs : 0);
      if (handle && preserve && saved.paused) {
        handle.pause();
      }
    }
  }

  return { createInkTimerFromTag, snapshotInkTimers, restoreInkTimers };
}
