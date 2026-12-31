/**
 * Metronome Engine
 *
 * Independent beat scheduling system. The metronome runs independently
 * of all other systems — media changes, story advances, and timer events
 * never interrupt the beat.
 *
 * Uses setInterval at ~25ms to pre-schedule beats within a lookahead window.
 * TODO: Integrate with Web Audio API for sub-millisecond precision
 * when the audio system is implemented. For now, fires callbacks directly.
 */

import type { MetronomeSettings } from "./bridge";
import type { SoundPlayer } from "./sound";
import { addLogEntry } from "./stores/transparencyStore";

// --- Public types ---

export type BpmCurveType = 'constant' | 'sine' | 'ramp_up' | 'ramp_down' | 'random';

export interface BpmCurve {
  type: BpmCurveType;
  min: number;
  max: number;
  period?: number;  // For sine: oscillation period in beats
}

export interface MetronomeOptions {
  bpm: number | BpmCurve;
  timeSignature?: [number, number]; // [beatsPerMeasure, noteValue], default [4, 4]
  accentPattern?: number[];         // Accent strengths per beat in measure (e.g., [3, 1, 2, 1])
  sound?: string;                   // click | beep | drum | none
  maxBeats?: number;                // Stop after N beats
  maxDuration?: number;             // Stop after N ms
  advanceImageEvery?: number;       // Advance image every N beats (for game.js, not supported yet)
  fireEventEvery?: number;          // Fire custom event every N beats
  eventName?: string;               // Custom event name
  onBeat?: (beat: number, accent: number) => void;
  onMeasure?: (measure: number) => void;
  onComplete?: () => void;
  onBpmChange?: (bpm: number) => void;
}

export interface MetronomeHandle {
  id: string;
  start(): void;
  stop(): void;
  setBpm(bpm: number): void;
  getBpm(): number;
  getBeat(): number;
  getMeasure(): number;
  isRunning(): boolean;
}

export interface MetronomeState {
  id: string;
  bpm: number;
  beat: number;
  measure: number;
  running: boolean;
  sound: string;
}

// --- Internal representation ---

interface InternalMetronome {
  id: string;
  bpm: number;
  bpmCurve: BpmCurve | null;
  timeSignature: [number, number];
  accentPattern: number[];
  sound: string;
  maxBeats: number;           // 0 = unlimited
  maxDuration: number;        // 0 = unlimited (ms)
  advanceImageEvery: number;  // 0 = disabled
  fireEventEvery: number;     // 0 = disabled
  eventName: string;
  beat: number;               // Current beat count (1-indexed)
  measure: number;            // Current measure count (1-indexed)
  running: boolean;
  startTime: number;          // performance.now() at start
  lastBeatTime: number;       // When the last beat was scheduled
  intervalId: ReturnType<typeof setInterval> | null;
  onBeat?: (beat: number, accent: number) => void;
  onMeasure?: (measure: number) => void;
  onComplete?: () => void;
  onBpmChange?: (bpm: number) => void;
}

// --- MetronomeManager ---

export class MetronomeManager {
  private metronomes: Map<string, InternalMetronome> = new Map();
  private nextId = 0;
  private settings: MetronomeSettings | undefined;
  private soundPlayer: Pick<SoundPlayer, 'play'> | undefined;

  constructor(settings?: MetronomeSettings, soundPlayer?: Pick<SoundPlayer, 'play'>) {
    this.settings = settings;
    this.soundPlayer = soundPlayer;
  }

  /** Create a metronome. Call start() on the handle to begin. */
  create(options: MetronomeOptions): MetronomeHandle {
    const id = `metro_${this.nextId++}`;
    const baseBpm = typeof options.bpm === 'number' ? options.bpm : options.bpm.min;
    const bpmCurve = typeof options.bpm === 'object' ? options.bpm : null;
    const timeSignature = options.timeSignature ?? [4, 4];
    const beatsPerMeasure = timeSignature[0];

    const metro: InternalMetronome = {
      id,
      bpm: baseBpm,
      bpmCurve,
      timeSignature,
      accentPattern: options.accentPattern ?? this.defaultAccentPattern(beatsPerMeasure),
      sound: options.sound ?? 'click',
      maxBeats: options.maxBeats ?? 0,
      maxDuration: options.maxDuration ?? 0,
      advanceImageEvery: options.advanceImageEvery ?? 0,
      fireEventEvery: options.fireEventEvery ?? 0,
      eventName: options.eventName ?? 'metronome_event',
      beat: 0,
      measure: 0,
      running: false,
      startTime: 0,
      lastBeatTime: 0,
      intervalId: null,
      onBeat: options.onBeat,
      onMeasure: options.onMeasure,
      onComplete: options.onComplete,
      onBpmChange: options.onBpmChange,
    };

    this.metronomes.set(id, metro);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'metronome',
      severity: 'safe',
      source: 'metronome_manager',
      message: `Metronome created: ${baseBpm} BPM`,
      details: { id, bpm: baseBpm, maxBeats: metro.maxBeats, maxDuration: metro.maxDuration },
    });

    return this.makeHandle(id);
  }

  private defaultAccentPattern(beatsPerMeasure: number): number[] {
    // First beat accented (3), rest normal (1)
    const pattern = new Array(beatsPerMeasure).fill(1);
    pattern[0] = 3;
    return pattern;
  }

  private makeHandle(id: string): MetronomeHandle {
    return {
      id,
      start: () => this.start(id),
      stop: () => this.stop(id),
      setBpm: (bpm: number) => this.setBpm(id, bpm),
      getBpm: () => this.getBpm(id),
      getBeat: () => this.getBeat(id),
      getMeasure: () => this.getMeasure(id),
      isRunning: () => this.isRunning(id),
    };
  }

  private msPerBeat(bpm: number): number {
    return 60000 / bpm;
  }

  private start(id: string): void {
    const metro = this.metronomes.get(id);
    if (!metro || metro.running) return;

    metro.running = true;
    metro.startTime = performance.now();
    metro.lastBeatTime = metro.startTime;
    metro.beat = 0;
    metro.measure = 0;

    // Fire the first beat immediately
    this.fireBeat(metro);

    // Schedule lookahead interval (~25ms)
    metro.intervalId = setInterval(() => this.scheduler(metro), 25);
  }

  private scheduler(metro: InternalMetronome): void {
    if (!metro.running) return;

    const now = performance.now();

    // Check maxDuration stop condition
    if (metro.maxDuration > 0 && (now - metro.startTime) >= metro.maxDuration) {
      this.completeMetronome(metro);
      return;
    }

    // Apply BPM curve if present
    if (metro.bpmCurve) {
      const newBpm = this.computeCurveBpm(metro.bpmCurve, metro.beat);
      if (newBpm !== metro.bpm) {
        metro.bpm = newBpm;
        if (metro.onBpmChange) metro.onBpmChange(newBpm);
      }
    }

    const interval = this.msPerBeat(metro.bpm);

    // Stay on the beat grid anchored at the last scheduled beat. If one or
    // more grid points are already in the past (BPM raised mid-interval, or
    // the main thread stalled), skip them silently instead of firing
    // immediately — a tempo change waits for the next on-grid opportunity,
    // and a stall never machine-guns catch-up beats. Skipped points do not
    // advance the beat count, so accents and maxBeats count audible beats.
    const missed = Math.floor((now - metro.lastBeatTime) / interval);
    if (missed > 0) {
      metro.lastBeatTime += missed * interval;
    }

    const nextBeatTime = metro.lastBeatTime + interval;

    // Schedule beats within the lookahead window (100ms ahead)
    // TODO: Use Web Audio API scheduling when the audio system exists
    if (nextBeatTime <= now + 100) {
      // Check maxBeats stop condition
      if (metro.maxBeats > 0 && metro.beat >= metro.maxBeats) {
        this.completeMetronome(metro);
        return;
      }

      this.fireBeat(metro);
      metro.lastBeatTime = nextBeatTime;
    }
  }

  private fireBeat(metro: InternalMetronome): void {
    metro.beat++;
    const beatsPerMeasure = metro.timeSignature[0];
    const beatInMeasure = ((metro.beat - 1) % beatsPerMeasure);
    const accent = metro.accentPattern[beatInMeasure] ?? 1;

    // Detect measure boundary
    if (beatInMeasure === 0) {
      metro.measure++;
      if (metro.onMeasure) metro.onMeasure(metro.measure);
    }

    // All sound presets (click/beep/drum) share the click/accent pair until
    // per-preset assets exist. Routed through the 'metronome' category gain —
    // the future user mixer's metronome bus.
    if (metro.sound !== 'none' && this.soundPlayer) {
      this.soundPlayer.play(accent > 1 ? 'metro_accent' : 'metro_click', 'metronome');
    }

    if (metro.onBeat) metro.onBeat(metro.beat, accent);
  }

  private completeMetronome(metro: InternalMetronome): void {
    metro.running = false;
    if (metro.intervalId !== null) {
      clearInterval(metro.intervalId);
      metro.intervalId = null;
    }
    if (metro.onComplete) metro.onComplete();
    this.metronomes.delete(metro.id);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'metronome',
      severity: 'safe',
      source: 'metronome_manager',
      message: `Metronome completed after ${metro.beat} beats`,
      details: { id: metro.id, beats: metro.beat },
    });
  }

  private computeCurveBpm(curve: BpmCurve, beat: number): number {
    const range = curve.max - curve.min;
    switch (curve.type) {
      case 'constant':
        return curve.min;
      case 'ramp_up':
        // Linear ramp based on beat count (over ~32 beats by default)
        return Math.min(curve.max, curve.min + (range * beat / (curve.period ?? 32)));
      case 'ramp_down':
        return Math.max(curve.min, curve.max - (range * beat / (curve.period ?? 32)));
      case 'sine': {
        const period = curve.period ?? 16;
        const t = (beat % period) / period;
        return curve.min + range * (0.5 + 0.5 * Math.sin(2 * Math.PI * t));
      }
      case 'random':
        return curve.min + Math.random() * range;
      default:
        return curve.min;
    }
  }

  // --- Individual operations ---

  private stop(id: string): void {
    const metro = this.metronomes.get(id);
    if (!metro) return;
    metro.running = false;
    if (metro.intervalId !== null) {
      clearInterval(metro.intervalId);
      metro.intervalId = null;
    }
    this.metronomes.delete(id);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'metronome',
      severity: 'safe',
      source: 'metronome_manager',
      message: `Metronome stopped`,
      details: { id, beats: metro.beat },
    });
  }

  setBpm(id: string, bpm: number): void {
    const metro = this.metronomes.get(id);
    if (!metro) return;
    metro.bpm = bpm;
    metro.bpmCurve = null; // Override curve
    if (metro.onBpmChange) metro.onBpmChange(bpm);
  }

  private getBpm(id: string): number {
    return this.metronomes.get(id)?.bpm ?? 0;
  }

  private getBeat(id: string): number {
    return this.metronomes.get(id)?.beat ?? 0;
  }

  private getMeasure(id: string): number {
    return this.metronomes.get(id)?.measure ?? 0;
  }

  private isRunning(id: string): boolean {
    return this.metronomes.get(id)?.running ?? false;
  }

  // --- Bulk operations ---

  stopAll(): void {
    for (const metro of this.metronomes.values()) {
      if (metro.intervalId !== null) {
        clearInterval(metro.intervalId);
      }
    }
    this.metronomes.clear();

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'metronome',
      severity: 'safe',
      source: 'metronome_manager',
      message: 'All metronomes stopped',
      details: {},
    });
  }

  getActiveMetronomes(): MetronomeState[] {
    return Array.from(this.metronomes.values()).map(m => ({
      id: m.id,
      bpm: m.bpm,
      beat: m.beat,
      measure: m.measure,
      running: m.running,
      sound: m.sound,
    }));
  }

  destroy(): void {
    this.stopAll();
  }
}

// --- Plain-object API for window.AgenticStory.metronome ---

export interface MetronomeAPI {
  create(options: MetronomeOptions): MetronomeHandle;
  stopAll(): void;
  getActive(): MetronomeState[];
}

export function createMetronomeAPI(manager: MetronomeManager): MetronomeAPI {
  return {
    create: (options) => manager.create(options),
    stopAll: () => manager.stopAll(),
    getActive: () => manager.getActiveMetronomes(),
  };
}
