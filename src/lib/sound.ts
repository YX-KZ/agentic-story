/**
 * Sound Player
 *
 * Minimal Web Audio API sound player with per-category gain nodes.
 * Built-in sounds load from static/sounds/*.ogg with synthesized fallbacks.
 * Category gain nodes can later be rerouted through audio buses without
 * changing this code — just disconnect from masterGain and reconnect to a bus.
 *
 * Architecture:
 *   bufferSource → categoryGain → masterGain → destination
 *   Future: bufferSource → categoryGain → busProcessor → masterGain → destination
 */

import { addLogEntry } from './stores/transparencyStore';

// --- Public types ---

// Categories mirror the planned audio buses (music, sfx, voice,
// video, metronome). Each gets its own GainNode today so the future user
// mixer can take over these nodes without rerouting callers.
export type SoundCategory = 'sfx' | 'ui' | 'music' | 'metronome';

export interface SoundHandle {
  stop(): void;
}

// --- Built-in sound names ---

const BUILTIN_SOUNDS = [
  'qte_success',
  'qte_fail',
  'ui_click',
  'timer_warning',
  'timer_tick',
  'metro_click',
  'metro_accent',
] as const;

export type BuiltinSoundName = typeof BUILTIN_SOUNDS[number];

// --- SoundPlayer ---

export class SoundPlayer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private categoryGains: Map<SoundCategory, GainNode> = new Map();
  private cache: Map<string, AudioBuffer> = new Map();
  private initialized = false;

  /** Set once the audio output failed to start; every later call is a no-op. */
  private unavailable = false;

  /**
   * Lazily create AudioContext on first interaction.
   * Required for mobile where AudioContext must be created after user gesture.
   *
   * Returns null when audio can't run: the webview has no Web Audio, or the
   * AudioContext fails to start (no usable output device). That is logged to
   * the Transparency Pane ONCE, and every sound call becomes a silent no-op
   * — a machine without audio plays the story without sound, never an error.
   */
  ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (this.unavailable) return null;

    let ctx: AudioContext | null = null;
    try {
      if (typeof AudioContext === 'undefined') {
        throw new Error('Web Audio is not available in this webview');
      }
      ctx = new AudioContext();
      const masterGain = ctx.createGain();
      masterGain.connect(ctx.destination);

      // Create per-category gain nodes
      const categoryGains = new Map<SoundCategory, GainNode>();
      for (const cat of ['sfx', 'ui', 'music', 'metronome'] as SoundCategory[]) {
        const gain = ctx.createGain();
        gain.connect(masterGain);
        categoryGains.set(cat, gain);
      }

      this.ctx = ctx;
      this.masterGain = masterGain;
      this.categoryGains = categoryGains;
      return ctx;
    } catch (err) {
      this.unavailable = true;
      try { ctx?.close(); } catch { /* never started */ }
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'audio',
        severity: 'warning',
        source: 'sound_player',
        message: 'Audio unavailable — sounds are off for this session',
        details: { error: err instanceof Error ? err.message : String(err) },
      });
      return null;
    }
  }

  /**
   * Preload all built-in sounds. Tries to fetch .ogg files from static/sounds/,
   * falls back to synthesized placeholders if the file doesn't exist.
   */
  async preloadBuiltins(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const ctx = this.ensureContext();
    if (!ctx) return;

    const loadPromises = BUILTIN_SOUNDS.map(async (name) => {
      try {
        const resp = await fetch(`/sounds/${name}.ogg`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const arrayBuf = await resp.arrayBuffer();
        const audioBuf = await ctx.decodeAudioData(arrayBuf);
        this.cache.set(name, audioBuf);
      } catch {
        // Generate synth placeholder
        const placeholder = this.generatePlaceholder(name, ctx);
        if (placeholder) {
          this.cache.set(name, placeholder);
        }
      }
    });

    await Promise.allSettled(loadPromises);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'audio',
      severity: 'safe',
      source: 'sound_player',
      message: `Preloaded ${this.cache.size}/${BUILTIN_SOUNDS.length} built-in sounds`,
      details: { loaded: [...this.cache.keys()] },
    });
  }

  /**
   * Play a named built-in sound from the preloaded cache.
   */
  play(name: string, category: SoundCategory = 'sfx'): void {
    const buffer = this.cache.get(name);
    if (!buffer) return;

    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume();
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gainNode = this.categoryGains.get(category) ?? this.masterGain!;
    source.connect(gainNode);
    source.start();
  }

  /**
   * Play any audio file by URL. Fetches, decodes, caches, and plays.
   * Supports .ogg natively via WebView's decodeAudioData.
   */
  async playFile(url: string, category: SoundCategory = 'sfx'): Promise<SoundHandle> {
    const ctx = this.ensureContext();
    if (!ctx) return { stop() {} };
    if (ctx.state === 'suspended') {
      ctx.resume();
    }

    // Check cache first
    let buffer = this.cache.get(url);
    if (!buffer) {
      const resp = await fetch(url);
      if (!resp.ok) {
        // Local asset URLs (relative paths, Tauri asset protocol, file://) are safe.
        // External HTTP/HTTPS calls reveal the user's IP to a third party.
        const isExternal = /^https?:\/\//i.test(url) && !/^https?:\/\/asset\.localhost/i.test(url);
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'audio',
          severity: isExternal ? 'warning' : 'safe',
          source: 'sound_player',
          message: `Failed to load sound: ${url} (HTTP ${resp.status})`,
          details: { url, status: resp.status },
        });
        return { stop() {} };
      }
      const arrayBuf = await resp.arrayBuffer();
      buffer = await ctx.decodeAudioData(arrayBuf);
      this.cache.set(url, buffer);
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gainNode = this.categoryGains.get(category) ?? this.masterGain!;
    source.connect(gainNode);
    source.start();

    return {
      stop() {
        try { source.stop(); } catch { /* already stopped */ }
      },
    };
  }

  /** Set volume for a category (0-1) */
  setVolume(category: SoundCategory, volume: number): void {
    const gain = this.categoryGains.get(category);
    if (gain) {
      gain.gain.value = Math.max(0, Math.min(1, volume));
    }
  }

  /** Set master volume (0-1) */
  setMasterVolume(volume: number): void {
    if (this.masterGain) {
      this.masterGain.gain.value = Math.max(0, Math.min(1, volume));
    }
  }

  /**
   * Get the gain node for a category.
   * Used by future AudioManager to reroute through buses.
   */
  getCategoryNode(category: SoundCategory): GainNode | null {
    return this.categoryGains.get(category) ?? null;
  }

  destroy(): void {
    if (this.ctx) {
      this.ctx.close();
      this.ctx = null;
    }
    this.masterGain = null;
    this.categoryGains.clear();
    this.cache.clear();
    this.initialized = false;
    this.unavailable = false;
  }

  // --- Placeholder sound generation ---

  /**
   * Generate a synthetic placeholder AudioBuffer for a built-in sound.
   * These are intentionally simple — just enough to give audio feedback
   * until designed .ogg files are dropped in.
   */
  private generatePlaceholder(name: string, ctx: AudioContext): AudioBuffer | null {
    const sampleRate = ctx.sampleRate;

    switch (name) {
      case 'qte_success':
        return this.synthTone(ctx, [
          { freq: 523, duration: 0.08 },  // C5
          { freq: 659, duration: 0.12 },  // E5
        ]);

      case 'qte_fail':
        return this.synthBuzz(ctx, 80, 0.2);

      case 'ui_click':
        return this.synthNoise(ctx, 0.01);

      case 'timer_warning':
        return this.synthTone(ctx, [{ freq: 440, duration: 0.15 }]);

      case 'timer_tick':
        return this.synthNoise(ctx, 0.005);

      case 'metro_click':
        return this.synthTone(ctx, [{ freq: 800, duration: 0.02 }]);

      case 'metro_accent':
        return this.synthTone(ctx, [{ freq: 1200, duration: 0.025 }]);

      default:
        return null;
    }
  }

  /** Generate a multi-segment tone (sine wave with quick envelope) */
  private synthTone(
    ctx: AudioContext,
    segments: { freq: number; duration: number }[]
  ): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const totalDuration = segments.reduce((sum, s) => sum + s.duration, 0);
    const totalSamples = Math.ceil(totalDuration * sampleRate);
    const buffer = ctx.createBuffer(1, totalSamples, sampleRate);
    const data = buffer.getChannelData(0);

    let offset = 0;
    for (const { freq, duration } of segments) {
      const samples = Math.ceil(duration * sampleRate);
      for (let i = 0; i < samples && offset + i < totalSamples; i++) {
        const t = i / sampleRate;
        const envelope = Math.min(1, (duration - t) / 0.01); // Quick fade out
        data[offset + i] = Math.sin(2 * Math.PI * freq * t) * 0.3 * Math.max(0, envelope);
      }
      offset += samples;
    }

    return buffer;
  }

  /** Generate a low buzz (sawtooth-ish) */
  private synthBuzz(ctx: AudioContext, freq: number, duration: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const samples = Math.ceil(duration * sampleRate);
    const buffer = ctx.createBuffer(1, samples, sampleRate);
    const data = buffer.getChannelData(0);

    for (let i = 0; i < samples; i++) {
      const t = i / sampleRate;
      const envelope = Math.max(0, 1 - t / duration);
      // Sawtooth approximation
      const phase = (t * freq) % 1;
      data[i] = (2 * phase - 1) * 0.25 * envelope;
    }

    return buffer;
  }

  /** Generate a short noise burst */
  private synthNoise(ctx: AudioContext, duration: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const samples = Math.ceil(duration * sampleRate);
    const buffer = ctx.createBuffer(1, samples, sampleRate);
    const data = buffer.getChannelData(0);

    for (let i = 0; i < samples; i++) {
      const envelope = Math.max(0, 1 - i / samples);
      data[i] = (Math.random() * 2 - 1) * 0.2 * envelope;
    }

    return buffer;
  }
}

// --- Plain-object API for window.AgenticStory.sound ---

export interface SoundAPI {
  play(name: string, category?: SoundCategory): void;
  playFile(url: string, category?: SoundCategory): Promise<SoundHandle>;
  setVolume(category: SoundCategory, volume: number): void;
  setMasterVolume(volume: number): void;
}

export function createSoundAPI(player: SoundPlayer): SoundAPI {
  return {
    play: (name, category) => player.play(name, category),
    playFile: (url, category) => player.playFile(url, category),
    setVolume: (cat, vol) => player.setVolume(cat, vol),
    setMasterVolume: (vol) => player.setMasterVolume(vol),
  };
}
