import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { SoundPlayer } from './sound';
import { transparencyLogs } from './stores/transparencyStore';

// A machine without audio (no Web Audio in the webview, or no output device)
// must play the story silently: no throw, no unhandled rejection, and one
// Transparency entry saying why there is no sound.

const g = globalThis as Record<string, unknown>;
const originalAudioContext = g.AudioContext;

function audioWarnings() {
  return get(transparencyLogs).filter(
    (e) => e.source === 'sound_player' && e.message.startsWith('Audio unavailable'),
  );
}

async function exerciseEverything(player: SoundPlayer) {
  await player.preloadBuiltins();
  player.play('qte_success');
  player.play('metro_click', 'metronome');
  const handle = await player.playFile('/story/door.ogg');
  handle.stop();
  player.setVolume('sfx', 0.5);
  player.setMasterVolume(0.5);
}

describe('SoundPlayer without audio', () => {
  beforeEach(() => transparencyLogs.set([]));
  afterEach(() => {
    if (originalAudioContext === undefined) delete g.AudioContext;
    else g.AudioContext = originalAudioContext;
  });

  it('runs silently when the webview has no Web Audio', async () => {
    delete g.AudioContext;
    const player = new SoundPlayer();
    expect(player.ensureContext()).toBeNull();
    await expect(exerciseEverything(player)).resolves.toBeUndefined();
    expect(audioWarnings()).toHaveLength(1);
    expect(audioWarnings()[0].severity).toBe('warning');
  });

  it('runs silently when the AudioContext fails to start (no output device)', async () => {
    let constructed = 0;
    g.AudioContext = class {
      constructor() {
        constructed++;
        throw new Error('NotSupportedError: no audio output device');
      }
    };
    const player = new SoundPlayer();
    await expect(exerciseEverything(player)).resolves.toBeUndefined();
    // Gave up after the first failure instead of retrying on every sound.
    expect(constructed).toBe(1);
    expect(audioWarnings()).toHaveLength(1);
    expect(audioWarnings()[0].details).toMatchObject({ error: expect.stringContaining('no audio output device') });
  });

  it('destroy() lets a later session try audio again', () => {
    delete g.AudioContext;
    const player = new SoundPlayer();
    expect(player.ensureContext()).toBeNull();
    player.destroy();
    expect(player.ensureContext()).toBeNull();
    expect(audioWarnings()).toHaveLength(2);
  });
});
