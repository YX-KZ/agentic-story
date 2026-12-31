import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ModelLoadingDialog from './ModelLoadingDialog.svelte';
import { activeModelLoad, initModelLoads, stopModelLoads, unattendedModelLoad } from '$lib/stores/modelLoadStore';
import type { ModelLoadProgress } from '$lib/bridge';
import { get } from 'svelte/store';

const bridge = vi.hoisted(() => ({
  cancel: vi.fn(async (_id: string) => true),
  status: vi.fn<() => Promise<ModelLoadProgress | null>>(async () => null),
  listener: null as ((event: ModelLoadProgress) => void) | null,
  stop: vi.fn(),
}));
vi.mock('$lib/bridge', () => ({
  cancelModelLoad: bridge.cancel,
  getModelLoadStatus: bridge.status,
  isTauriRuntime: () => true,
  onModelLoadProgress: async (callback: (event: ModelLoadProgress) => void) => {
    bridge.listener = callback;
    return bridge.stop;
  },
}));

const load = (
  phase: ModelLoadProgress['phase'], loadId = 'load-a', background = false, quiet = false,
): ModelLoadProgress => ({
  loadId, phase, modelName: 'Gemma 4 26B A4B', background, quiet,
});

beforeEach(() => { stopModelLoads(); vi.clearAllMocks(); bridge.status.mockResolvedValue(null); });
afterEach(() => { cleanup(); stopModelLoads(); });

describe('model loading UI', () => {
  it.each([
    ['starting', 'Starting the AI engine'], ['loading', 'Loading Gemma 4 26B A4B'], ['verifying', 'Checking the model'],
  ] as const)('shows %s and can cancel it', async (phase, label) => {
    activeModelLoad.set(load(phase));
    render(ModelLoadingDialog);
    expect(screen.getByRole('heading', { name: label })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(bridge.cancel).toHaveBeenCalledWith('load-a');
    expect(screen.getByRole('dialog')).toBeTruthy(); // Wait for backend cleanup.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancelling…' })).toBeTruthy());
    activeModelLoad.set(null);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('stays out of the way of a background (image-indexing) load', async () => {
    activeModelLoad.set(load('loading', 'vlm', true));
    render(ModelLoadingDialog);
    expect(screen.queryByRole('dialog')).toBeNull();
    activeModelLoad.set(load('starting', 'player-load'));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  });

  // A story launch is reported by the story loading screen (its Engine line
  // and its own Cancel), so this dialog must not cover that screen.
  it('stays closed for a quiet load (a story launch)', async () => {
    activeModelLoad.set(load('loading', 'story-launch', false, true));
    render(ModelLoadingDialog);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(get(unattendedModelLoad)?.loadId).toBe('story-launch');
    // An explicit pick afterwards is still a blocking load.
    activeModelLoad.set(load('starting', 'explicit-pick'));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    expect(get(unattendedModelLoad)).toBeNull();
  });

  it('dismisses cancellation without dismissing a different active load', async () => {
    await initModelLoads();
    bridge.listener!(load('starting'));
    bridge.listener!(load('cancelled'));
    expect(get(activeModelLoad)).toBeNull();
    bridge.listener!(load('starting', 'load-b'));
    bridge.listener!(load('finished'));
    expect(get(activeModelLoad)?.loadId).toBe('load-b');
  });

  it('does not resurrect a finished load from a stale initial snapshot', async () => {
    let resolve!: (value: ModelLoadProgress) => void;
    bridge.status.mockReturnValue(new Promise((r) => { resolve = r; }));
    const initializing = initModelLoads();
    await waitFor(() => expect(bridge.status).toHaveBeenCalled());
    bridge.listener!(load('starting'));
    bridge.listener!(load('finished'));
    resolve(load('loading'));
    await initializing;
    expect(get(activeModelLoad)).toBeNull();
  });
});
