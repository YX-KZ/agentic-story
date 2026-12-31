import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import TransparencyPane from '../components/TransparencyPane.svelte';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

import {
  addLogEntry,
  clearLogs,
  entryPrivacyLights,
  entryPrivacySeverity,
  entryDisplaySeverity,
  getLogsBySeverity,
  resetTrafficLights,
  trafficLights,
  transparencyPaneVisible,
  type TransparencyLogEntry,
} from './transparencyStore';

function entry(overrides: Partial<TransparencyLogEntry>): TransparencyLogEntry {
  return {
    timestamp: '2026-04-28T12:00:00.000Z',
    category: 'system',
    severity: 'safe',
    source: 'test',
    message: 'test',
    details: {},
    ...overrides,
  };
}

describe('transparencyStore privacy lights', () => {
  beforeEach(() => {
    clearLogs();
    resetTrafficLights();
    transparencyPaneVisible.set(false);
  });
  afterEach(cleanup);

  it('keeps internal subsystem warnings out of the privacy lights', () => {
    addLogEntry(entry({ category: 'hud', severity: 'warning', message: 'Unknown HUD action' }));

    expect(get(trafficLights)).toEqual({
      network: 'safe',
      disk: 'safe',
      external_inference: 'safe',
    });
  });

  it('maps network and disk rows to their three privacy lights', () => {
    addLogEntry(entry({ category: 'network', severity: 'info' }));
    addLogEntry(entry({ category: 'disk_write', severity: 'warning', details: { disk_access: 'unauthorized' } }));

    expect(get(trafficLights)).toEqual({
      network: 'info',
      disk: 'warning',
      external_inference: 'safe',
    });
  });

  it('forces external inference to red for both inference and network lights', () => {
    const remote = entry({
      category: 'llm',
      severity: 'safe',
      details: { provider: 'OpenAI' },
    });

    expect(entryPrivacyLights(remote)).toEqual(['external_inference', 'network']);
    expect(entryPrivacySeverity(remote)).toBe('warning');

    addLogEntry(remote);
    expect(get(trafficLights)).toEqual({
      network: 'warning',
      disk: 'safe',
      external_inference: 'warning',
    });
  });

  it.each([
    ['llm', 'Checking story model: Sarah’s Corner'],
    ['llm', 'Saved model choice for this story: gemma.gguf'],
    ['llm', 'Using default model for story without _llm_url: gemma.gguf'],
    ['disk_read', 'Checked interrupted download record'],
    ['disk_read', 'Read cached model list'],
    ['disk_write', 'Saved resumable download'],
    ['system', 'Local engine failed; retrying'],
  ] as const)('keeps local %s diagnostics green: %s', (category, message) => {
    for (const severity of ['safe', 'info', 'warning'] as const) {
      const local = entry({ category, message, severity });
      addLogEntry(local);
      expect(entryPrivacySeverity(local)).toBe('safe');
    }
    expect(getLogsBySeverity('info')).toEqual([]);
    expect(getLogsBySeverity('warning')).toEqual([]);
    expect(get(trafficLights)).toEqual({ network: 'safe', disk: 'safe', external_inference: 'safe' });
  });

  it.each(['http://localhost:8080', 'http://127.0.0.1:8080', 'http://127.1:8080', 'http://[::1]:8188']) (
    'keeps localhost inference and requests green: %s', (endpoint) => {
      for (const category of ['network', 'llm', 'media', 'audio'] as const) {
        const local = entry({ category, severity: 'warning', details: { endpoint, provider: 'ComfyUI' } });
        expect(entryPrivacySeverity(local)).toBe('safe');
        addLogEntry(local);
      }
      expect(get(trafficLights)).toEqual({ network: 'safe', disk: 'safe', external_inference: 'safe' });
    }
  );

  it.each(['https://huggingface.co/org/model', 'https://unknown.example/model.gguf', 'http://192.168.1.20/model']) (
    'marks outside contact yellow independently of diagnostic severity: %s', (url) => {
      for (const severity of ['safe', 'info', 'warning'] as const) {
        const request = entry({ category: 'network', severity, details: { url } });
        expect(entryPrivacySeverity(request)).toBe('info');
        addLogEntry(request);
      }
      expect(get(trafficLights).network).toBe('info');
      expect(getLogsBySeverity('info')).toHaveLength(3);
    }
  );

  it('does not mistake a cached source URL for a network call', () => {
    const cached = entry({ category: 'disk_read', severity: 'info', details: { url: 'https://huggingface.co/org/model' } });
    addLogEntry(cached);
    expect(entryPrivacySeverity(cached)).toBe('safe');
    expect(get(trafficLights).network).toBe('safe');
  });

  it('paints a media warning yellow in the pane without turning a privacy lamp', () => {
    const skipped = entry({
      category: 'media',
      severity: 'warning',
      source: 'vlm_analysis',
      details: { reason_kind: 'undecodable', disk_operation: { op: 'write', ok: true } },
    });
    expect(entryPrivacySeverity(skipped)).toBe('safe');
    expect(entryDisplaySeverity(skipped)).toBe('info');
    addLogEntry(skipped);
    expect(get(trafficLights).disk).toBe('safe');
    // An ordinary media row stays green, and red privacy evidence is never lowered.
    expect(entryDisplaySeverity(entry({ category: 'media', severity: 'safe' }))).toBe('safe');
    const unauthorized = entry({ category: 'media', severity: 'warning', details: { disk_access: 'unauthorized' } });
    expect(entryDisplaySeverity(unauthorized)).toBe('warning');
  });

  it('marks a custom remote inference endpoint red without mistaking a model URL for inference', () => {
    const hosted = entry({ category: 'llm', details: { endpoint: 'http://192.168.1.20:8080', provider: 'llama.cpp' } });
    expect(entryPrivacySeverity(hosted)).toBe('warning');
    expect(entryPrivacyLights(hosted)).toEqual(['external_inference', 'network']);
    const preparing = entry({ category: 'llm', details: { url: 'https://huggingface.co/org/model' } });
    expect(entryPrivacySeverity(preparing)).toBe('safe');
  });

  it.each([
    [{ disk_access: 'outside_intended' }, 'info'],
    [{ disk_access: 'unauthorized' }, 'warning'],
    [{ disk_operation: 'delete' }, 'warning'],
    // Routine save-slot deletion is allowlisted by PATH EVIDENCE (the file
    // the deleting command actually removed), never by an emitter claim —
    // the autosave removed at story completion, a ✕'d manual slot, an
    // overwritten checkpoint.
    [{ disk_operation: 'delete', path: '/data/saves/demo_story/autosave.json' }, 'safe'],
    [{ disk_operation: 'delete', path: 'C:\\data\\saves\\demo_story\\slot_03.json' }, 'safe'],
    [{ disk_operation: 'delete', path: '/data/saves/demo_story/checkpoint_chapter_2.json' }, 'safe'],
    // Deleting anything that is not a save slot stays red, wherever it
    // lives — memory, models, progress, or a slot-shaped name outside a
    // saves directory.
    [{ disk_operation: 'delete', path: '/data/characters/sarah/sarah.mv2' }, 'warning'],
    [{ disk_operation: 'delete', path: '/data/stories/demo_story/memories/stats.yaml' }, 'warning'],
    [{ disk_operation: 'delete', path: '/data/models/autosave.json' }, 'warning'],
    // A regenerable cache costs a rebuild, not data: yellow, by path evidence.
    [{ disk_operation: 'delete', path: '/data/characters/sarah/.clip_index.bin' }, 'info'],
    [{ disk_operation: 'delete', path: 'C:\\data\\stories\\demo\\media\\.clip_index.bin' }, 'info'],
    // …but only the exact cache file; memory sidecars stay red, and an
    // emitter's own "derived" flag without the path proves nothing.
    [{ disk_operation: 'delete', path: '/data/characters/sarah/sarah.mv2.idx' }, 'warning'],
    [{ disk_operation: 'delete', path: '/data/characters/sarah/clip_index.bin.bak' }, 'warning'],
    [{ disk_operation: 'delete', file: '.clip_index.bin', derived: true }, 'warning'],
  ] as const)('honors explicit disk privacy evidence: %j', (details, expected) => {
    const disk = entry({ category: 'disk_write', severity: 'safe', details });
    addLogEntry(disk);
    expect(entryPrivacySeverity(disk)).toBe(expected);
    expect(get(trafficLights).disk).toBe(expected);
    expect(get(trafficLights).network).toBe('safe');
  });

  it.each([
    { path: 'sarah.mv2' },
    { path: 'sarah.embeddings.bin' },
    { private_data_sent: true },
    { model_data_sent: true },
  ])('makes private outbound content red even when the emitter says safe: %j', (details) => {
    const sent = entry({ category: 'network', severity: 'safe', details });
    addLogEntry(sent);
    expect(entryPrivacySeverity(sent)).toBe('warning');
    expect(get(trafficLights).network).toBe('warning');
    if ('path' in details) expect(get(trafficLights).disk).toBe('warning');
    addLogEntry(entry({ category: 'network', severity: 'info' }));
    expect(get(trafficLights).network).toBe('warning');
  });

  it('uses privacy colors in the Ctrl+D pane and its Yellow + Red filter', async () => {
    addLogEntry(entry({ category: 'disk_read', severity: 'info', message: 'Checked interrupted download record' }));
    addLogEntry(entry({ category: 'network', severity: 'safe', message: 'Reached out to Hugging Face' }));
    // Deletion is yellow by default (story_stat_reset shape); a save-slot
    // delete is recognized by its path evidence and stays green.
    addLogEntry(entry({ category: 'disk_write', severity: 'safe', message: 'Deleted story progress for demo', details: { disk_operation: 'delete', path: '/data/stories/demo/memories/stats.yaml' } }));
    addLogEntry(entry({ category: 'disk_write', severity: 'safe', message: 'Deleted save autosave (demo)', details: { disk_operation: 'delete', path: '/data/saves/demo/autosave.json' } }));
    const pane = render(TransparencyPane);
    await fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
    expect(pane.getByText('Checked interrupted download record').closest('details')?.classList.contains('severity-safe')).toBe(true);
    expect(pane.getByText('Reached out to Hugging Face').closest('details')?.classList.contains('severity-info')).toBe(true);
    expect(pane.getByText('Deleted story progress for demo').closest('details')?.classList.contains('severity-warning')).toBe(true);
    expect(pane.getByText('Deleted save autosave (demo)').closest('details')?.classList.contains('severity-safe')).toBe(true);
    await fireEvent.click(pane.getByRole('button', { name: 'Yellow + Red' }));
    expect(pane.queryByText('Checked interrupted download record')).toBeNull();
    expect(pane.queryByText('Deleted save autosave (demo)')).toBeNull();
    expect(pane.getByText('Reached out to Hugging Face')).toBeTruthy();
    expect(pane.getByText('Deleted story progress for demo')).toBeTruthy();
  });
});
