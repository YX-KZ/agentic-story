import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoadingScreen from './LoadingScreen.svelte';
import { activeModelLoad } from '$lib/stores/modelLoadStore';
import { initialLoadSteps, type LoadSteps } from '$lib/player/storyLoad';
import type { ModelLoadProgress } from '$lib/bridge';

const bridge = vi.hoisted(() => ({ cancel: vi.fn(async (_id: string) => true) }));
vi.mock('$lib/bridge', () => ({
  cancelModelLoad: bridge.cancel,
  getModelLoadStatus: async () => null,
  isTauriRuntime: () => true,
  onModelLoadProgress: async () => () => {},
}));

const steps = (overrides: Partial<LoadSteps> = {}): LoadSteps => ({ ...initialLoadSteps(), ...overrides });
const engineLoad = (overrides: Partial<ModelLoadProgress> = {}): ModelLoadProgress => ({
  loadId: 'launch', modelName: 'Gemma 4 26B A4B', phase: 'loading', background: false, quiet: true, ...overrides,
});
const line = (label: string) => screen.getByText(label);

beforeEach(() => { activeModelLoad.set(null); vi.clearAllMocks(); });
afterEach(() => { cleanup(); activeModelLoad.set(null); });

describe('story loading screen', () => {
  it('shows one plain line per step, in order, with no detail', () => {
    const { container } = render(LoadingScreen, { steps: steps() });
    const labels = [...container.querySelectorAll('.loading-phase')].map((p) => p.textContent?.trim());
    expect(labels).toEqual(['Story', 'AI engine','Characters', 'Image search', 'Memories']);
  });

  it('shows the save line only when a save is being restored', () => {
    render(LoadingScreen, { steps: steps(), resuming: true });
    expect(line('Restoring save')).toBeTruthy();
  });

  it('lets several steps run at once: the engine loads while the story compiles', () => {
    render(LoadingScreen, { steps: steps({ story: 'done', engine: 'active', characters: 'active' }) });
    expect(line('Story').classList.contains('done')).toBe(true);
    expect(line('AI engine').classList.contains('active')).toBe(true);
    expect(line('Characters').classList.contains('active')).toBe(true);
    expect(line('Memories').classList.contains('active')).toBe(false);
    expect(line('Memories').classList.contains('done')).toBe(false);
  });

  // The blocking loading dialog stays closed for a story launch, so this
  // screen is the only place the player can stop a launch that hangs.
  it('offers Cancel while a story launch is loading the engine, and cancels that load', async () => {
    render(LoadingScreen, { steps: steps({ engine: 'active' }), waitingForEngine: true });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    activeModelLoad.set(engineLoad());
    const cancel = await waitFor(() => screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.click(cancel);
    expect(bridge.cancel).toHaveBeenCalledWith('launch');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancelling…' })).toBeTruthy());

    activeModelLoad.set(null);
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
  });

  it('cancels on Escape, like the blocking dialog', async () => {
    activeModelLoad.set(engineLoad());
    render(LoadingScreen, { steps: steps({ engine: 'active' }), waitingForEngine: true });
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(bridge.cancel).toHaveBeenCalledWith('launch');
  });

  it('offers Cancel for a launch adopted from before Play (a background load)', () => {
    activeModelLoad.set(engineLoad({ background: true, quiet: false }));
    render(LoadingScreen, { steps: steps({ engine: 'active' }), waitingForEngine: true });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  // Image indexing also loads a model outside the blocking dialog. When the
  // story is not waiting on a launch, that load is not this screen's to stop.
  it('does not offer Cancel for a load the story is not waiting on', async () => {
    activeModelLoad.set(engineLoad({ background: true, quiet: false, loadId: 'image-indexing' }));
    render(LoadingScreen, { steps: steps({ engine: 'done' }) });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(bridge.cancel).not.toHaveBeenCalled();
  });

  it('leaves Cancel to the blocking dialog when that dialog is showing the load', () => {
    activeModelLoad.set(engineLoad({ quiet: false }));
    render(LoadingScreen, { steps: steps({ engine: 'active' }), waitingForEngine: true });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});
