/**
 * Pacing Controller
 *
 * Controls text reveal speed. All text (LLM-generated and static Ink)
 * flows through this pipeline before display.
 *
 * Default = instant (no throttle). Stories can slow it down with
 * pacing_speed() for dramatic effect. User tap = reveal all instantly.
 *
 * pacing_speed() is per-knot — resets to instant on knot change.
 */

import { addLogEntry } from "./stores/transparencyStore";

// --- Public types ---

export type PacingSpeed = 'instant' | 'slow' | 'normal' | 'fast';

const SPEED_WPM: Record<PacingSpeed, number> = {
  instant: 0,  // No throttle
  slow: 80,
  normal: 300,
  fast: 900,
};

// Average word = 5 characters + 1 space = 6 chars
const AVG_CHARS_PER_WORD = 6;

// Debounce for story advance inputs
const ADVANCE_DEBOUNCE_MS = 200;

// --- PacingController ---

export class PacingController {
  private speed: PacingSpeed = 'instant';
  private buffer: string = '';
  private revealed: string = '';
  private revealIndex: number = 0;
  private revealTimer: ReturnType<typeof setInterval> | null = null;
  private onReveal: ((text: string, done: boolean) => void) | null = null;
  private resolveReveal: (() => void) | null = null;
  private lastAdvanceTime: number = 0;

  /** Set the reveal speed. 'instant' = no throttle. */
  setSpeed(speed: string): void {
    const normalized = speed.toLowerCase() as PacingSpeed;
    if (normalized in SPEED_WPM) {
      this.speed = normalized;
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'pacing',
        severity: 'safe',
        source: 'pacing_controller',
        message: `Pacing speed set to ${normalized}`,
        details: { speed: normalized, wpm: SPEED_WPM[normalized] },
      });
    }
  }

  getSpeed(): PacingSpeed {
    return this.speed;
  }

  /**
   * Feed text into the pacing buffer.
   * If speed is 'instant', callback fires immediately with full text.
   * Otherwise, characters are revealed at the configured WPM rate.
   *
   * @param text The text to reveal
   * @param callback Called with (revealedSoFar, isDone)
   * @returns Promise that resolves when all text is revealed
   */
  feed(text: string, callback: (text: string, done: boolean) => void): Promise<void> {
    this.stopReveal();
    this.resolveReveal?.();
    this.resolveReveal = null;
    this.buffer = text;
    this.revealed = '';
    this.revealIndex = 0;
    this.onReveal = callback;

    if (this.speed === 'instant' || text.length === 0) {
      callback(text, true);
      this.onReveal = null;
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      this.resolveReveal = resolve;
      const wpm = SPEED_WPM[this.speed];
      // chars per ms = (words per minute * chars per word) / 60000
      const charsPerMs = (wpm * AVG_CHARS_PER_WORD) / 60000;
      // Reveal interval: how often to add one character
      const intervalMs = Math.max(1, 1 / charsPerMs);

      this.revealTimer = setInterval(() => {
        if (this.revealIndex >= this.buffer.length) {
          this.stopReveal();
          callback(this.buffer, true);
          this.onReveal = null;
          this.resolveReveal = null;
          resolve();
          return;
        }

        this.revealIndex++;
        this.revealed = this.buffer.slice(0, this.revealIndex);
        callback(this.revealed, false);
      }, intervalMs);
    });
  }

  /** Reveal all remaining text instantly (tap-to-skip). */
  revealAll(): void {
    if (this.buffer && this.onReveal) {
      this.stopReveal();
      this.onReveal(this.buffer, true);
      this.onReveal = null;
      this.resolveReveal?.();
      this.resolveReveal = null;
    }
  }

  /** Pause before next content (in ms). Returns a promise. */
  pause(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  /** Reset to instant speed (called on knot change). */
  reset(): void {
    this.stopReveal();
    this.resolveReveal?.();
    this.speed = 'instant';
    this.buffer = '';
    this.revealed = '';
    this.revealIndex = 0;
    this.onReveal = null;
    this.resolveReveal = null;
  }

  /**
   * Debounced advance check. Returns true if the advance should proceed,
   * false if it's within the debounce window.
   */
  canAdvance(): boolean {
    const now = performance.now();
    if (now - this.lastAdvanceTime < ADVANCE_DEBOUNCE_MS) {
      return false;
    }
    this.lastAdvanceTime = now;
    return true;
  }

  /** Get the debounce interval (for testing). */
  getDebounceMs(): number {
    return ADVANCE_DEBOUNCE_MS;
  }

  private stopReveal(): void {
    if (this.revealTimer !== null) {
      clearInterval(this.revealTimer);
      this.revealTimer = null;
    }
  }

  destroy(): void {
    this.stopReveal();
    this.resolveReveal?.();
    this.resolveReveal = null;
    this.onReveal = null;
  }
}

// --- Plain-object API for window.AgenticStory.pacing ---

export interface PacingAPI {
  setSpeed(speed: string): void;
  getSpeed(): string;
  revealAll(): void;
  pause(ms: number): Promise<void>;
  reset(): void;
}

export function createPacingAPI(controller: PacingController): PacingAPI {
  return {
    setSpeed: (speed) => controller.setSpeed(speed),
    getSpeed: () => controller.getSpeed(),
    revealAll: () => controller.revealAll(),
    pause: (ms) => controller.pause(ms),
    reset: () => controller.reset(),
  };
}
