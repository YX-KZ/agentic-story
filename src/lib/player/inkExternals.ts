// Ink EXTERNAL function registration for StoryPlayer (SPLIT-P3).
// Every ~ function() the framework exposes to stories is wired here, in one
// place — the EXTERNAL surface only grows (AGENTS.md §1) and is
// declared via FRAMEWORK_EXTERNALS in inkPreprocessor.ts. Story-stat
// externals live in storyStatsSync.ts (they need the async Phase A sync).
//
// Bridge functions and addLogEntry are imported here directly so the
// transparency-log call sites are byte-identical to the pre-extraction
// component code; everything that lives in component state arrives through
// the ctx closures.

import { addLogEntry } from "$lib/stores/transparencyStore";
import { pushQteFailEffect } from "$lib/stores/qteDisplayStore";
import { requestDialogueInput } from "$lib/stores/dialogueStore";
import { inkSecondsToMs, parseInkDurationMs, type InkEngine } from "$lib/inkEngine";
import { parseMediaOptions, type MediaOptions } from "$lib/storyPlayerHelpers";
import type { TimerManager } from "$lib/timer";
import type { MetronomeManager } from "$lib/metronome";
import type { PacingController } from "$lib/pacing";
import type { QteManager, QteResult, QteAction, QteFailEffect } from "$lib/qte";
import type { SoundPlayer } from "$lib/sound";

export interface InkExternalCtx {
  media: {
    /** The ONE media resolver shared with the # media: sticky tag. */
    resolveAndApply(source: string, opts: MediaOptions): Promise<void>;
    /** Clear the screen NOW (image, video, effects, playlist, result vars). */
    clearNow(): void;
    /** `mediaType`: a `# media_type:` value set before the call (restricts the pool). */
    cycle(delta: number, mediaType?: string | null): void;
    random(mediaType?: string | null): void;
  };
  hud: {
    isActionInFlight(): boolean;
    getPendingRoute(): string | null;
    setPendingRoute(route: string): void;
  };
  fw: {
    getTimer(): TimerManager | null;
    getMetronome(): MetronomeManager | null;
    getPacing(): PacingController | null;
    getQte(): QteManager | null;
    getSound(): SoundPlayer | null;
  };
  fx: {
    shake(intensity: unknown, durationMs: unknown): void;
    flash(color: unknown, durationMs: unknown): void;
  };
  pipeline: {
    disarmTimerDestination(reason: string): void;
    invalidateSpeculation(reason: string): void;
  };
}

/**
 * Write a QTE result back into the story and jump to the fail knot on
 * failure. One shared implementation for all four QTE externals (the
 * pre-extraction code repeated it verbatim per handler).
 */
function applyQteOutcome(engine: InkEngine, result: QteResult, fail: unknown): void {
  try {
    engine.setVariable('qte_success', result.success);
    engine.setVariable('qte_result', result.result);
    engine.setVariable('qte_attempts_used', result.attemptsUsed);
    engine.setVariable('qte_presses', result.presses);
  } catch { /* variables may not be declared in story */ }

  if (!result.success && typeof fail === 'string') {
    const failKnot = fail.replace(/^->\s*/, '').trim();
    if (failKnot) {
      engine.jumpToKnot(failKnot);
    }
  }
}

/** The shared fail-feedback callback body (fail flash + fail sfx). */
function qteFailFeedback(ctx: InkExternalCtx, failEffect: QteFailEffect): () => void {
  return () => {
    pushQteFailEffect(failEffect);
    ctx.fw.getSound()?.play('qte_fail', 'sfx');
  };
}

/**
 * Register every framework EXTERNAL handler on the engine. The caller runs
 * engine.bindAsyncHandlers() afterwards (after story-stat externals too).
 */
export function registerInkExternals(engine: InkEngine, ctx: InkExternalCtx): void {
  // Async external function handler for dialogue_text (pauses the walk until
  // the player submits). Constrained picks are ordinary Ink `*`/`+` choices —
  // the removed dialogue_choice() menu was a second way to make buttons.
  //
  // NOT STORED (for now): what the player types here only returns to Ink as a
  // value (a name, a number, a code word) — it is not recorded as a line the
  // player said: no Recent Exchanges entry, no .mv2 frame. Every other player
  // line goes through $lib/player/shownLines. If this input should become a
  // spoken line one day, commit it there (commitPlayerLine) once the field
  // has been submitted; this is the one open exception to "every spoken
  // line is stored".
  engine.registerAsyncHandler("dialogue_text", async (prompt?: unknown) => {
    const promptStr = typeof prompt === "string" ? prompt : "Enter your response:";
    return await requestDialogueInput(promptStr);
  });

  // media() external function handler. This is the PROGRAMMER front door —
  // it accepts a computed argument. It shares ONE resolver
  // (resolveAndApplyMedia) with the writer-facing # media: sticky tag.
  // media_video() is the same door with the result restricted to videos — a
  // fixed `type: "video"` that wins over any # media_type: set before the call.
  const fireMedia = async (source: unknown, typeOverride?: "video"): Promise<void> => {
    const sourceStr = typeof source === "string" ? source : "";
    if (!sourceStr) return;
    // Read # media_* options before clearing them, then resolve via the core.
    const opts = parseMediaOptions(engine.getCurrentTags());
    engine.clearTagsByPrefix('media_');
    if (typeOverride) opts.type = typeOverride;
    await ctx.media.resolveAndApply(sourceStr, opts);
  };
  engine.registerAsyncHandler("media", async (source?: unknown) => {
    await fireMedia(source);
  });
  engine.registerAsyncHandler("media_video", async (source?: unknown) => {
    await fireMedia(source, "video");
  });

  // clear_media() handler — clear the screen NOW (image, video, effects,
  // playlist, result vars). Orthogonal to the # media_persistent: mode
  // toggle: the flag is untouched, so persistent mode stays on for whatever
  // media fires next; use # media_persistent: false to turn the mode off.
  engine.registerAsyncHandler("clear_media", async () => {
    ctx.media.clearNow();
  });

  // media_next() / media_prev() — cycle the valid-results (or outfit-folder)
  // playlist, wrapping around. The PROGRAMMER door; the # media_next /
  // # media_prev tags are the writer door (handled in the advance pipeline).
  // A # media_type: set before the call restricts the pool to that kind (read,
  // not consumed — it stays a per-beat option for a later ~ media() too).
  const mediaTypeTag = (): string | null => {
    const t = engine.getCurrentTags().media_type;
    return typeof t === "string" ? t : null;
  };
  engine.registerAsyncHandler("media_next", async () => {
    ctx.media.cycle(1, mediaTypeTag());
  });
  engine.registerAsyncHandler("media_prev", async () => {
    ctx.media.cycle(-1, mediaTypeTag());
  });
  // media_random() — pick a RANDOM item from the same playlist (valid search
  // hits, or the speaker's outfit-folder files), avoiding an immediate repeat.
  engine.registerAsyncHandler("media_random", async () => {
    ctx.media.random(mediaTypeTag());
  });

  // HUD actions can request a real story route after their sandboxed action
  // execution completes. The route is applied by executeHudAction after it
  // restores the original story state and reapplies captured variable changes.
  engine.registerAsyncHandler("hud_route", async (target?: unknown) => {
    const rawTarget = String(target ?? "").trim();
    const routeTarget = rawTarget.replace(/^->\s*/, "").trim();

    if (!ctx.hud.isActionInFlight()) {
      console.warn(`[HUD] hud_route("${rawTarget}") ignored outside HUD action execution`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'hud',
        severity: 'safe',
        source: 'story_player',
        message: `hud_route ignored outside HUD action: ${rawTarget}`,
        details: { target: rawTarget },
      });
      return "";
    }

    if (!routeTarget) {
      console.warn('[HUD] hud_route called with empty target');
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'hud',
        severity: 'safe',
        source: 'story_player',
        message: 'hud_route ignored: empty target',
        details: {},
      });
      return "";
    }

    const pendingRoute = ctx.hud.getPendingRoute();
    if (pendingRoute) {
      console.warn(`[HUD] Multiple hud_route calls in one action; keeping first route "${pendingRoute}", ignoring "${routeTarget}"`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'hud',
        severity: 'safe',
        source: 'story_player',
        message: `hud_route ignored: action already requested ${pendingRoute}`,
        details: { firstRoute: pendingRoute, ignoredRoute: routeTarget },
      });
      return "";
    }

    ctx.hud.setPendingRoute(routeTarget);
    return "";
  });

  // --- Timer/Metronome/Pacing external functions ---
  // These are called from Ink via ~ timer_cancel() etc.
  engine.registerAsyncHandler("timer_cancel", async () => {
    engine.clearSceneHolds();
    ctx.fw.getTimer()?.cancelAll();
    ctx.pipeline.disarmTimerDestination('timer_cancel()');
    ctx.pipeline.invalidateSpeculation('timer cancelled');
  });
  engine.registerAsyncHandler("timer_pause", async () => {
    ctx.fw.getTimer()?.pauseAll();
  });
  engine.registerAsyncHandler("timer_resume", async () => {
    ctx.fw.getTimer()?.resumeAll();
  });
  engine.registerAsyncHandler("timer_stop", async () => {
    engine.clearSceneHolds();
    ctx.fw.getTimer()?.stopAll();
    ctx.pipeline.disarmTimerDestination('timer_stop()');
    ctx.pipeline.invalidateSpeculation('timers stopped');
  });
  engine.registerAsyncHandler("metronome_set_bpm", async (bpm?: unknown) => {
    // Accept numeric strings too — Ink stories feed dialogue_text() input here
    const parsed = typeof bpm === 'number' ? bpm : parseFloat(String(bpm).trim());
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1000) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'metronome',
        severity: 'warning',
        source: 'story_player',
        message: `metronome_set_bpm ignored invalid value: ${JSON.stringify(bpm)} (need a number in 1-1000)`,
        details: { raw: String(bpm) },
      });
      return;
    }
    const metronomeManager = ctx.fw.getMetronome();
    if (metronomeManager) {
      const active = metronomeManager.getActiveMetronomes();
      if (active.length === 0) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'metronome',
          severity: 'warning',
          source: 'story_player',
          message: `metronome_set_bpm(${parsed}) had no effect — no metronome is running. Use # metronome_bpm: to start one.`,
          details: { bpm: parsed },
        });
        return;
      }
      // setBpm on all active metronomes
      for (const m of active) {
        metronomeManager.setBpm(m.id, parsed);
      }
    }
  });
  engine.registerAsyncHandler("metronome_stop", async () => {
    ctx.fw.getMetronome()?.stopAll();
  });
  // pacing_pause(seconds): Ink time is seconds (decimals allowed), ms only here.
  engine.registerAsyncHandler("pacing_pause", async (seconds?: unknown) => {
    const pacingController = ctx.fw.getPacing();
    const ms = inkSecondsToMs(seconds);
    if (!Number.isFinite(ms) || ms <= 0) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'pacing',
        severity: 'warning',
        source: 'story_player',
        message: `pacing_pause(${String(seconds)}) ignored — the argument is a positive number of seconds (e.g. 2 or 1.5).`,
        details: { seconds },
      });
      return;
    }
    if (pacingController) {
      await pacingController.pause(ms);
    }
  });
  engine.registerAsyncHandler("pacing_speed", async (speed?: unknown) => {
    const pacingController = ctx.fw.getPacing();
    if (typeof speed === 'string' && pacingController) {
      pacingController.setSpeed(speed);
    }
  });

  // --- Screen effects (Agentic Ink 1.1) ---
  // One-shot, fire-and-forget: resolve immediately, never hold the story
  // for the animation. The one Ink time value in milliseconds: these are
  // sub-second flourishes (120–600 ms), so the signature says duration_ms.
  engine.registerAsyncHandler("screen_shake", async (intensity?: unknown, durationMs?: unknown) => {
    ctx.fx.shake(intensity, durationMs);
    return "";
  });
  engine.registerAsyncHandler("screen_flash", async (color?: unknown, durationMs?: unknown) => {
    ctx.fx.flash(color, durationMs);
    return "";
  });

  // --- QTE external functions ---
  engine.registerAsyncHandler("qte_prompt", async (action?: unknown, duration?: unknown, fail?: unknown) => {
    const qteManager = ctx.fw.getQte();
    if (!qteManager) return;
    const engineTags = engine.getCurrentTags();
    const attempts = parseInt(String(engineTags.qte_attempts ?? '1'), 10) || 1;
    const timePenalty = parseInkDurationMs(String(engineTags.qte_time_penalty ?? '0'));
    const failEffect = (engineTags.qte_fail_effect as string as QteFailEffect) ?? 'none';

    const result = await qteManager.prompt({
      action: (String(action ?? 'confirm')) as QteAction,
      duration: parseInkDurationMs(String(duration ?? 'short')),
      attempts,
      timePenalty,
      failEffect,
      onAttemptFail: qteFailFeedback(ctx, failEffect),
      onSuccess: () => ctx.fw.getSound()?.play('qte_success', 'sfx'),
      onFail: qteFailFeedback(ctx, failEffect),
    });

    applyQteOutcome(engine, result, fail);
  });

  engine.registerAsyncHandler("qte_sequence", async (buttons?: unknown, duration?: unknown, fail?: unknown) => {
    const qteManager = ctx.fw.getQte();
    if (!qteManager) return;
    const engineTags = engine.getCurrentTags();
    const actions = String(buttons ?? 'confirm').split(',').map(s => s.trim()) as QteAction[];
    const attempts = parseInt(String(engineTags.qte_attempts ?? '1'), 10) || 1;
    const timePenalty = parseInkDurationMs(String(engineTags.qte_time_penalty ?? '0'));
    const failEffect = (engineTags.qte_fail_effect as string as QteFailEffect) ?? 'none';

    const result = await qteManager.sequence({
      actions,
      timeBetween: parseInkDurationMs(String(duration ?? 'short')) / actions.length,
      attempts,
      timePenalty,
      failEffect,
      onAttemptFail: qteFailFeedback(ctx, failEffect),
      onSuccess: () => ctx.fw.getSound()?.play('qte_success', 'sfx'),
      onFail: qteFailFeedback(ctx, failEffect),
    });

    applyQteOutcome(engine, result, fail);
  });

  engine.registerAsyncHandler("qte_mash", async (button?: unknown, target?: unknown, duration?: unknown, fail?: unknown) => {
    const qteManager = ctx.fw.getQte();
    if (!qteManager) return;
    const failEffect = (engine.getCurrentTags().qte_fail_effect as string as QteFailEffect) ?? 'none';

    const result = await qteManager.mash({
      action: (String(button ?? 'confirm')) as QteAction,
      targetPresses: parseInt(String(target ?? '10'), 10) || 10,
      duration: parseInkDurationMs(String(duration ?? 'short')),
      failEffect,
      onSuccess: () => ctx.fw.getSound()?.play('qte_success', 'sfx'),
      onFail: qteFailFeedback(ctx, failEffect),
    });

    applyQteOutcome(engine, result, fail);
  });

  engine.registerAsyncHandler("qte_choice", async (options?: unknown, duration?: unknown, fail?: unknown) => {
    const qteManager = ctx.fw.getQte();
    if (!qteManager) return;
    // Parse "L: Fire escape, R: Dumpsters" format
    const optionMap: Record<string, string> = {};
    const optStr = String(options ?? '');
    for (const part of optStr.split(',')) {
      const [dir, ...labelParts] = part.split(':');
      if (dir && labelParts.length > 0) {
        // Map L/R/U/D to left/right/up/down for choiceOptions
        const dirMap: Record<string, string> = { L: 'left', R: 'right', U: 'up', D: 'down' };
        const key = dirMap[dir.trim()] ?? dir.trim().toLowerCase();
        optionMap[key] = labelParts.join(':').trim();
      }
    }

    const choiceFailEffect = (engine.getCurrentTags().qte_fail_effect as string as QteFailEffect) ?? 'none';
    const result = await qteManager.choice({
      options: optionMap,
      duration: parseInkDurationMs(String(duration ?? 'short')),
      failEffect: choiceFailEffect,
      onTimeout: qteFailFeedback(ctx, choiceFailEffect),
      onFail: qteFailFeedback(ctx, choiceFailEffect),
    });

    applyQteOutcome(engine, result, fail);
  });
}
