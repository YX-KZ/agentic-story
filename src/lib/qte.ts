/**
 * QTE (Quick Time Event) System
 *
 * 5 abstract inputs: U, D, L, R, confirm
 * QTE types: prompt, sequence, mash, choice, rhythm
 * Multi-attempt support with time penalties
 * Built-in fail presets
 *
 * QTE always uses bar-style timer (not affected by timer_style sticky tag).
 *
 * Input is fed via handleInput(): StoryPlayer maps the keyboard (arrows /
 * WASD / Space / Enter) and the virtual controller (a raw claim while a QTE
 * runs: D-pad or left-stick flick → U/D/L/R, A → confirm). Touch input is
 * not wired yet.
 */

import type { QteSettings } from "./bridge";
import { addLogEntry } from "./stores/transparencyStore";

// --- Public types ---

export type QteAction = 'U' | 'D' | 'L' | 'R' | 'confirm';
export type QteFailEffect = 'none' | 'shake' | 'flash_red' | 'full';

export interface QtePromptOptions {
  action: QteAction;
  duration: number;           // ms
  attempts?: number;          // Default: 1
  timePenalty?: number;       // ms removed per fail
  failEffect?: QteFailEffect;
  onSuccess?: () => void;
  onFail?: () => void;
  onAttemptFail?: (attemptsRemaining: number) => void;
}

export interface QteSequenceOptions {
  actions: QteAction[];
  timeBetween: number;        // ms per input
  attempts?: number;
  timePenalty?: number;
  failEffect?: QteFailEffect;
  onAttemptFail?: (attemptsRemaining: number) => void;
  onProgress?: (index: number) => void;
  onSuccess?: () => void;
  onFail?: () => void;
}

export interface QteMashOptions {
  action: QteAction;
  duration: number;           // ms
  targetPresses: number;
  failEffect?: QteFailEffect;
  onProgress?: (count: number) => void;
  onSuccess?: () => void;
  onFail?: () => void;
}

export interface QteChoiceOptions {
  options: Record<string, string>;  // direction -> label
  duration: number;           // ms
  failEffect?: QteFailEffect;
  onChoice?: (direction: string) => void;
  onTimeout?: () => void;
  onFail?: () => void;
}

export interface QteResult {
  success: boolean;
  result: string;             // 'success' | 'fail' | 'timeout' | chosen direction
  attemptsUsed: number;
  presses: number;
}

/** Read-only snapshot of active QTE state for UI rendering */
export interface QteDisplaySnapshot {
  id: string;
  type: 'prompt' | 'sequence' | 'mash' | 'choice';
  durationMs: number;
  remainingMs: number;
  progress: number;           // 0..1 (time remaining fraction)
  attempts: number;
  maxAttempts: number;
  failEffect: QteFailEffect;
  expectedAction?: QteAction;
  expectedSequence?: QteAction[];
  sequenceIndex?: number;
  correctPresses?: number;
  targetPresses?: number;
  choiceOptions?: Record<string, string>;
}

// --- Internal state ---

interface ActiveQte {
  id: string;
  type: 'prompt' | 'sequence' | 'mash' | 'choice';
  durationMs: number;
  remainingMs: number;
  attempts: number;
  maxAttempts: number;
  timePenalty: number;
  failEffect: QteFailEffect;
  presses: number;
  // Type-specific state
  expectedAction?: QteAction;          // prompt
  expectedSequence?: QteAction[];      // sequence
  sequenceIndex?: number;              // sequence
  timeBetween?: number;                // sequence
  targetPresses?: number;              // mash
  choiceOptions?: Record<string, string>; // choice
  chosenDirection?: string;            // choice
  correctPresses?: number;             // mash: only correct button presses
  // Callbacks
  onSuccess?: () => void;
  onFail?: () => void;
  onAttemptFail?: (attemptsRemaining: number) => void;
  onProgress?: (value: number) => void;
  onChoice?: (direction: string) => void;
  onTimeout?: () => void;
  // Timer
  timerId: ReturnType<typeof setInterval> | null;
  resolve?: (result: QteResult) => void;
}

// --- QteManager ---

export class QteManager {
  private active: ActiveQte | null = null;
  private settings: QteSettings;
  private nextId = 0;

  constructor(settings?: QteSettings) {
    this.settings = settings ?? {
      enabled: true,
      timing_multiplier: 1.0,
      visual_cues: true,
      audio_cues: true,
      haptic_feedback: true,
    };
  }

  /** Check if QTEs are enabled (accessibility setting) */
  isEnabled(): boolean {
    return this.settings.enabled;
  }

  /** Scale a duration by the timing multiplier (accessibility) */
  private scaleDuration(ms: number): number {
    return ms * this.settings.timing_multiplier;
  }

  // --- QTE Types ---

  /** Single-button prompt QTE */
  prompt(options: QtePromptOptions): Promise<QteResult> {
    // Auto-succeed if disabled
    if (!this.settings.enabled) {
      const result: QteResult = { success: true, result: 'success', attemptsUsed: 0, presses: 0 };
      if (options.onSuccess) options.onSuccess();
      return Promise.resolve(result);
    }

    const durationMs = this.scaleDuration(options.duration);
    const maxAttempts = options.attempts ?? 1;

    return new Promise<QteResult>((resolve) => {
      const qte: ActiveQte = {
        id: `qte_${this.nextId++}`,
        type: 'prompt',
        durationMs,
        remainingMs: durationMs,
        attempts: 0,
        maxAttempts,
        timePenalty: options.timePenalty ?? 0,
        failEffect: options.failEffect ?? 'shake',
        presses: 0,
        expectedAction: options.action,
        onSuccess: options.onSuccess,
        onFail: options.onFail,
        onAttemptFail: options.onAttemptFail,
        timerId: null,
        resolve,
      };

      this.startQte(qte);
    });
  }

  /** Sequence QTE — press actions in order */
  sequence(options: QteSequenceOptions): Promise<QteResult> {
    if (!this.settings.enabled) {
      const result: QteResult = { success: true, result: 'success', attemptsUsed: 0, presses: 0 };
      if (options.onSuccess) options.onSuccess();
      return Promise.resolve(result);
    }

    const totalDuration = this.scaleDuration(options.timeBetween * options.actions.length);
    const maxAttempts = options.attempts ?? 1;

    return new Promise<QteResult>((resolve) => {
      const qte: ActiveQte = {
        id: `qte_${this.nextId++}`,
        type: 'sequence',
        durationMs: totalDuration,
        remainingMs: totalDuration,
        attempts: 0,
        maxAttempts,
        timePenalty: options.timePenalty ?? 0,
        failEffect: options.failEffect ?? 'shake',
        presses: 0,
        expectedSequence: [...options.actions],
        sequenceIndex: 0,
        timeBetween: options.timeBetween,
        onAttemptFail: options.onAttemptFail,
        onProgress: options.onProgress,
        onSuccess: options.onSuccess,
        onFail: options.onFail,
        timerId: null,
        resolve,
      };

      this.startQte(qte);
    });
  }

  /** Mash QTE — press action N times within duration */
  mash(options: QteMashOptions): Promise<QteResult> {
    if (!this.settings.enabled) {
      const result: QteResult = { success: true, result: 'success', attemptsUsed: 0, presses: 0 };
      if (options.onSuccess) options.onSuccess();
      return Promise.resolve(result);
    }

    const durationMs = this.scaleDuration(options.duration);

    return new Promise<QteResult>((resolve) => {
      const qte: ActiveQte = {
        id: `qte_${this.nextId++}`,
        type: 'mash',
        durationMs,
        remainingMs: durationMs,
        attempts: 0,
        maxAttempts: 1,
        timePenalty: 0,
        failEffect: options.failEffect ?? 'shake',
        presses: 0,
        expectedAction: options.action,
        targetPresses: options.targetPresses,
        correctPresses: 0,
        onProgress: options.onProgress,
        onSuccess: options.onSuccess,
        onFail: options.onFail,
        timerId: null,
        resolve,
      };

      this.startQte(qte);
    });
  }

  /** Choice QTE — pick a direction within time */
  choice(options: QteChoiceOptions): Promise<QteResult> {
    if (!this.settings.enabled) {
      // Auto-pick first option
      const firstDir = Object.keys(options.options)[0] ?? 'confirm';
      const result: QteResult = { success: true, result: firstDir, attemptsUsed: 0, presses: 0 };
      if (options.onChoice) options.onChoice(firstDir);
      return Promise.resolve(result);
    }

    const durationMs = this.scaleDuration(options.duration);

    return new Promise<QteResult>((resolve) => {
      const qte: ActiveQte = {
        id: `qte_${this.nextId++}`,
        type: 'choice',
        durationMs,
        remainingMs: durationMs,
        attempts: 0,
        maxAttempts: 1,
        timePenalty: 0,
        failEffect: options.failEffect ?? 'none',
        presses: 0,
        choiceOptions: options.options,
        onChoice: options.onChoice,
        onTimeout: options.onTimeout,
        onFail: options.onFail,
        timerId: null,
        resolve,
      };

      this.startQte(qte);
    });
  }

  // --- Input handling ---

  /**
   * Feed an input action to the active QTE (keyboard + controller are wired
   * in StoryPlayer; touch is not yet).
   */
  handleInput(action: QteAction): void {
    if (!this.active) return;

    const qte = this.active;
    qte.presses++;

    switch (qte.type) {
      case 'prompt':
        this.handlePromptInput(qte, action);
        break;
      case 'sequence':
        this.handleSequenceInput(qte, action);
        break;
      case 'mash':
        this.handleMashInput(qte, action);
        break;
      case 'choice':
        this.handleChoiceInput(qte, action);
        break;
    }
  }

  private handlePromptInput(qte: ActiveQte, action: QteAction): void {
    if (action === qte.expectedAction) {
      this.completeQte(qte, true, 'success');
    } else {
      qte.attempts++;
      // Fire fail effect on every wrong press (including the final one)
      if (qte.onAttemptFail) {
        qte.onAttemptFail(qte.maxAttempts - qte.attempts);
      }
      if (qte.attempts >= qte.maxAttempts) {
        this.completeQte(qte, false, 'fail');
      } else {
        // Apply time penalty
        if (qte.timePenalty > 0) {
          qte.remainingMs -= qte.timePenalty;
          if (qte.remainingMs <= 0) {
            this.completeQte(qte, false, 'timeout');
            return;
          }
        }
      }
    }
  }

  private handleSequenceInput(qte: ActiveQte, action: QteAction): void {
    if (!qte.expectedSequence) return;
    const expected = qte.expectedSequence[qte.sequenceIndex ?? 0];

    if (action === expected) {
      qte.sequenceIndex = (qte.sequenceIndex ?? 0) + 1;
      if (qte.onProgress) qte.onProgress(qte.sequenceIndex);

      if (qte.sequenceIndex >= qte.expectedSequence.length) {
        this.completeQte(qte, true, 'success');
      }
    } else {
      // Wrong input — fail attempt
      qte.attempts++;
      if (qte.onAttemptFail) {
        qte.onAttemptFail(qte.maxAttempts - qte.attempts);
      }
      if (qte.attempts >= qte.maxAttempts) {
        this.completeQte(qte, false, 'fail');
      } else {
        // Reset sequence, apply penalty
        qte.sequenceIndex = 0;
        if (qte.timePenalty > 0) {
          qte.remainingMs -= qte.timePenalty;
          if (qte.remainingMs <= 0) {
            this.completeQte(qte, false, 'timeout');
            return;
          }
        }
      }
    }
  }

  private handleMashInput(qte: ActiveQte, action: QteAction): void {
    if (action !== qte.expectedAction) return; // Wrong button, ignore

    qte.correctPresses = (qte.correctPresses ?? 0) + 1;
    if (qte.onProgress) qte.onProgress(qte.correctPresses);

    if (qte.targetPresses && qte.correctPresses >= qte.targetPresses) {
      this.completeQte(qte, true, 'success');
    }
  }

  private handleChoiceInput(qte: ActiveQte, action: QteAction): void {
    // Map action to direction string
    const dirMap: Record<QteAction, string> = {
      'U': 'up', 'D': 'down', 'L': 'left', 'R': 'right', 'confirm': 'confirm',
    };
    const direction = dirMap[action];

    if (qte.choiceOptions && direction in qte.choiceOptions) {
      qte.chosenDirection = direction;
      if (qte.onChoice) qte.onChoice(direction);
      this.completeQte(qte, true, direction);
    }
  }

  // --- Timer management ---

  private startQte(qte: ActiveQte): void {
    this.cancel(); // Cancel any existing QTE
    this.active = qte;

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'qte',
      severity: 'safe',
      source: 'qte_manager',
      message: `QTE started: ${qte.type}`,
      details: { id: qte.id, type: qte.type, duration: qte.durationMs },
    });

    // Tick every 100ms for countdown
    qte.timerId = setInterval(() => {
      qte.remainingMs -= 100;
      if (qte.remainingMs <= 0) {
        if (qte.type === 'mash') {
          // Mash: timeout = fail if target not reached
          this.completeQte(qte, false, 'fail');
        } else if (qte.type === 'choice') {
          this.completeQte(qte, false, 'timeout');
          if (qte.onTimeout) qte.onTimeout();
        } else {
          this.completeQte(qte, false, 'timeout');
        }
      }
    }, 100);
  }

  private completeQte(qte: ActiveQte, success: boolean, resultStr: string): void {
    if (qte.timerId !== null) {
      clearInterval(qte.timerId);
      qte.timerId = null;
    }

    this.active = null;

    const result: QteResult = {
      success,
      result: resultStr,
      attemptsUsed: qte.attempts,
      presses: qte.presses,
    };

    // TODO: Play success/fail sound via audio system
    if (success && qte.onSuccess) qte.onSuccess();
    if (!success && qte.onFail) qte.onFail();

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'qte',
      severity: 'safe',
      source: 'qte_manager',
      message: `QTE ${success ? 'succeeded' : 'failed'}: ${qte.type} (${resultStr})`,
      details: { id: qte.id, result },
    });

    if (qte.resolve) qte.resolve(result);
  }

  /** Cancel active QTE */
  cancel(): void {
    if (this.active) {
      this.completeQte(this.active, false, 'cancelled');
    }
  }

  /** Check if a QTE is currently active */
  isActive(): boolean {
    return this.active !== null;
  }

  /** Get remaining time on active QTE */
  getRemaining(): number {
    return this.active?.remainingMs ?? 0;
  }

  /** Get a read-only snapshot of active QTE state for UI rendering */
  getDisplayState(): QteDisplaySnapshot | null {
    if (!this.active) return null;
    const a = this.active;
    return {
      id: a.id,
      type: a.type,
      durationMs: a.durationMs,
      remainingMs: a.remainingMs,
      progress: a.durationMs > 0 ? Math.max(0, a.remainingMs / a.durationMs) : 0,
      attempts: a.attempts,
      maxAttempts: a.maxAttempts,
      failEffect: a.failEffect,
      expectedAction: a.expectedAction,
      expectedSequence: a.expectedSequence ? [...a.expectedSequence] : undefined,
      sequenceIndex: a.sequenceIndex,
      correctPresses: a.correctPresses,
      targetPresses: a.targetPresses,
      choiceOptions: a.choiceOptions ? { ...a.choiceOptions } : undefined,
    };
  }

  destroy(): void {
    this.cancel();
  }
}

// --- Plain-object API for window.AgenticStory.qte ---

export interface QteAPI {
  prompt(options: QtePromptOptions): Promise<QteResult>;
  sequence(options: QteSequenceOptions): Promise<QteResult>;
  mash(options: QteMashOptions): Promise<QteResult>;
  choice(options: QteChoiceOptions): Promise<QteResult>;
  handleInput(action: QteAction): void;
  cancel(): void;
  isActive(): boolean;
  isEnabled(): boolean;
  getDisplayState(): QteDisplaySnapshot | null;
}

export function createQteAPI(manager: QteManager): QteAPI {
  return {
    prompt: (options) => manager.prompt(options),
    sequence: (options) => manager.sequence(options),
    mash: (options) => manager.mash(options),
    choice: (options) => manager.choice(options),
    handleInput: (action) => manager.handleInput(action),
    cancel: () => manager.cancel(),
    isActive: () => manager.isActive(),
    isEnabled: () => manager.isEnabled(),
    getDisplayState: () => manager.getDisplayState(),
  };
}
