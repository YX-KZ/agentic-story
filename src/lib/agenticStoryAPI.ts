/**
 * window.AgenticStory API Bridge
 *
 * Creates singleton instances of framework-level systems and exposes
 * them on window.AgenticStory.
 *
 * FUTURE-FACING: the app does not load a story's game.js yet, so authors
 * cannot use this object today and its shape may still change. StoryPlayer
 * uses the managers returned below directly.
 *
 * The intended use, once game.js is supported, is plain JavaScript:
 *   AgenticStory.timer.create({ ... })
 *   AgenticStory.metronome.create({ ... })
 *   AgenticStory.pacing.setSpeed("slow")
 *   AgenticStory.qte.prompt({ ... })
 *
 * Primitives live in TypeScript. Game logic will live in game.js.
 */

import type { Settings } from "./bridge";
import { TimerManager, createTimerAPI } from "./timer";
import { MetronomeManager, createMetronomeAPI } from "./metronome";
import { PacingController, createPacingAPI } from "./pacing";
import { QteManager, createQteAPI } from "./qte";
import { SoundPlayer, createSoundAPI } from "./sound";

export interface FrameworkManagers {
  timerManager: TimerManager;
  metronomeManager: MetronomeManager;
  pacingController: PacingController;
  qteManager: QteManager;
  soundPlayer: SoundPlayer;
}

/**
 * Initialize all framework-level systems and expose them on window.AgenticStory.
 * Returns the manager instances for StoryPlayer to use internally.
 */
export function initAgenticStoryAPI(settings: Settings): FrameworkManagers {
  const soundPlayer = new SoundPlayer();
  const timerManager = new TimerManager(settings.timer);
  const metronomeManager = new MetronomeManager(settings.metronome, soundPlayer);
  const pacingController = new PacingController();
  const qteManager = new QteManager(settings.qte);

  // Preload built-in sounds (non-blocking)
  soundPlayer.preloadBuiltins();

  // Expose to game.js — preserve any existing properties
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const win = window as any;
  const existing = win.AgenticStory ?? {};
  win.AgenticStory = {
    ...(typeof existing === 'object' && existing !== null ? existing : {}),
    timer: createTimerAPI(timerManager),
    metronome: createMetronomeAPI(metronomeManager),
    pacing: createPacingAPI(pacingController),
    qte: createQteAPI(qteManager),
    sound: createSoundAPI(soundPlayer),
  };

  return { timerManager, metronomeManager, pacingController, qteManager, soundPlayer };
}

/**
 * Clean up all framework systems. Call on story end or component destroy.
 */
export function destroyAgenticStoryAPI(managers: FrameworkManagers): void {
  managers.timerManager.destroy();
  managers.metronomeManager.destroy();
  managers.pacingController.destroy();
  managers.qteManager.destroy();
  managers.soundPlayer.destroy();
}
