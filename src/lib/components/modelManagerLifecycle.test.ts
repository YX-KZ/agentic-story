import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DownloadProgress, DownloadResumeState, InterruptedDownload } from '$lib/bridge';

const listeners = new Set<(progress: DownloadProgress) => void>();
const resumeListeners = new Set<(state: DownloadResumeState) => void>();
let resumeState: DownloadResumeState = { active: false, download: null };
const resumeDownload = vi.fn(async (_id: string) => {});
const unlisten = vi.fn();
const cancelDownload = vi.fn(async () => {});
const downloadSelection = vi.fn(async (_files: unknown) => {});
const browseChatModels = vi.fn(async () => ({ options: [] }));
const downloadRole = vi.fn(async (_role: string) => {});
const modelStatus = vi.fn(async (): Promise<{ role: string; installed: boolean; files: [] }[]> => []);
const modelsConfig = vi.fn(async (): Promise<Record<string, unknown>> => ({}));
const saveSettingsSpy = vi.fn(async (_settings: { llm: { model_path: string | null } }) => {});
let listenerGate: Promise<void> = Promise.resolve();

vi.mock('$lib/bridge', () => ({
  listModelStatus: () => modelStatus(),
  getAppPaths: async () => ({ models: '/models' }),
  getSettings: async () => ({ llm: { story_override_path: null, model_path: null } }),
  saveSettings: (settings: { llm: { model_path: string | null } }) => saveSettingsSpy(settings),
  getModelsConfig: () => modelsConfig(),
  listModels: async () => [],
  downloadModel: (role: string) => downloadRole(role),
  downloadAllRequired: async () => {},
  cancelDownload: () => cancelDownload(),
  deleteModelFile: async () => {},
  browseChatModels: () => browseChatModels(),
  downloadChatModelSelection: (files: unknown) => downloadSelection(files),
  listVlmModelPairs: async () => [],
  listVlmChatCandidates: async () => [],
  getModelUpgradeStatus: async () => ({ offer: null, cleanup: [] }),
  setVlmModel: async () => {},
  setChatModelRepo: async () => {},
  browseVlmModels: async () => ({ options: [] }),
  keepCurrentVlmModel: async () => {},
  removeRetiredModels: async () => 0,
  onModelsUpdated: async () => () => {},
  getInterruptedDownload: async () => resumeState,
  resumeInterruptedDownload: (id: string) => resumeDownload(id),
  onInterruptedDownloadChanged: async (callback: (state: DownloadResumeState) => void) => {
    resumeListeners.add(callback);
    return () => { resumeListeners.delete(callback); };
  },
  onDownloadProgress: async (callback: (progress: DownloadProgress) => void) => {
    await listenerGate;
    listeners.add(callback);
    return () => { listeners.delete(callback); unlisten(); };
  },
}));

import ModelManagerOverlay from './ModelManagerOverlay.svelte';
import {
  downloadProgress, downloadQueue, pendingChatModelDownload,
  modelManagerDownloadRequest, queueModelDownload, queueRoleDownload, queueIsBusy,
  type QueuedDownload, type ChatModelDownloadRequest,
} from '$lib/stores/downloadStore';

function queued(id: string): QueuedDownload {
  return {
    id, label: id, files: [{ url: `https://example.com/${id}`, destination: id }],
    totalBytes: 10_000, becomesChatModel: false, storyId: null, state: 'pending',
  };
}

function saved(filename: string): InterruptedDownload {
  return { id: 'interrupted', label: filename, filename,
    request: { kind: 'chat', files: [[`https://example.com/${filename}`, filename]] } };
}

function storyRequest(filename: string): ChatModelDownloadRequest {
  return {
    repo: 'example/models', displayName: 'Example models', storyId: 'story',
    projector: null, draft: null,
    option: {
      path: `models/${filename}`, url: `https://example.com/${filename}`, label: 'Q5',
      sha256: null, total_bytes: 10_000, file_count: 1, installed: false,
      recommended: true, authored: true, hidden_reason: null, heavily_compressed: false,
      fit: { verdict: 'fits', basis: 'estimated', weights_bytes: 1, kv_bytes: 1,
        overhead_bytes: 1, required_bytes: 3, budget_bytes: 10, n_parallel: 1, per_slot_ctx: 1024,
        device_bytes: 3, host_bytes: 0, spill_fraction: 0, host_budget_bytes: 0, cpu_layers: 0 },
    },
  };
}

function emit(filename: string, percent: number, state: DownloadProgress['state'] = 'downloading', idle = true) {
  for (const callback of listeners) callback({
    model_id: 'ChatLlm', model_name: 'Chat', filename,
    file_index: 1, file_count: 1, percent, bytes_downloaded: percent * 100,
    bytes_total: 10_000, speed: 1000, state,
    error: state === 'failed' ? 'Network failed' : state === 'cancelled' ? 'Download cancelled' : null,
  });
  if (idle && (state === 'complete' || state === 'failed' || state === 'cancelled')) {
    emitResume({ active: false, download: state === 'complete' ? null : saved(filename) });
  }
}

function emitResume(state: DownloadResumeState) {
  resumeState = state;
  for (const callback of resumeListeners) callback(state);
}

beforeEach(() => {
  vi.clearAllMocks();
  listenerGate = Promise.resolve();
  resumeState = { active: false, download: null };
  downloadQueue.set([]);
  downloadProgress.set(null);
  pendingChatModelDownload.set(null);
  modelManagerDownloadRequest.set(null);
  modelStatus.mockImplementation(async () => []);
  modelsConfig.mockImplementation(async () => ({}));
  Element.prototype.scrollIntoView = vi.fn();
  downloadSelection.mockImplementation(async (files) => {
    const file = (files as QueuedDownload['files'])[0];
    emitResume({ active: true, download: null });
    emit(file.destination, 10);
  });
  resumeDownload.mockImplementation(async () => {
    const filename = resumeState.download?.filename ?? 'saved.gguf';
    emitResume({ active: true, download: null });
    emit(filename, 35);
  });
});

afterEach(() => {
  cleanup();
  listeners.clear();
  resumeListeners.clear();
  downloadQueue.set([]);
});

it('keeps live progress and queue completion running across Close and reopen', async () => {
  let releaseListener!: () => void;
  listenerGate = new Promise<void>((resolve) => { releaseListener = resolve; });
  downloadQueue.set([queued('first.gguf'), queued('second.gguf')]);
  const ui = render(ModelManagerOverlay, { visible: false, onClose: () => {} });
  // Waiting work mounts the panel (it runs the queue), but leaves it hidden.
  expect(ui.container.querySelector('.panel-container')).not.toBeNull();
  expect(ui.container.querySelector<HTMLElement>('.overlay-panel')?.hidden).toBe(true);
  await ui.rerender({ visible: true, onClose: () => { void ui.rerender({ visible: false }); } });
  expect(downloadSelection).not.toHaveBeenCalled();
  releaseListener();
  await waitFor(() => expect(ui.getByText('10.0%')).toBeTruthy());
  const panel = ui.container.querySelector('.panel-container');
  expect(downloadSelection).toHaveBeenCalledTimes(1);

  await fireEvent.click(ui.getByRole('button', { name: 'Close' }));
  expect(ui.container.querySelector<HTMLElement>('.overlay-panel')?.hidden).toBe(true);
  emit('first.gguf', 39.3);
  await tick();
  expect(get(downloadProgress)?.percent).toBe(39.3);
  await ui.rerender({ visible: true });
  expect(ui.container.querySelector('.panel-container')).toBe(panel);
  expect(ui.getByText('39.3%')).toBeTruthy();
  expect(downloadSelection).toHaveBeenCalledTimes(1);
  expect(cancelDownload).not.toHaveBeenCalled();
  expect(unlisten).not.toHaveBeenCalled();

  await ui.rerender({ visible: false });
  emit('first.gguf', 100, 'complete');
  await waitFor(() => expect(downloadSelection).toHaveBeenCalledTimes(2));
  expect(get(downloadQueue).map((entry) => entry.state)).toEqual(['done', 'active']);
  emit('second.gguf', 65);
  await ui.rerender({ visible: true });
  expect(ui.getByText('65.0%')).toBeTruthy();
  expect(listeners.size).toBe(1);
  await ui.rerender({ visible: false });
  emit('second.gguf', 100, 'complete');
  await ui.rerender({ visible: true });
  expect(get(downloadQueue).map((entry) => entry.state)).toEqual(['done', 'done']);
  expect(ui.container.querySelector('.progress-card')).toBeNull();
  expect(downloadSelection).toHaveBeenCalledTimes(2);
  ui.unmount();
  expect(unlisten).toHaveBeenCalledTimes(1);
});

it('does not browse the registry while hidden, opened, or reopened without a download request', async () => {
  const ui = render(ModelManagerOverlay, { visible: false, onClose: () => {} });
  await tick();
  expect(browseChatModels).not.toHaveBeenCalled();
  await ui.rerender({ visible: true });
  await waitFor(() => expect(listeners.size).toBe(1));
  await tick();
  expect(browseChatModels).not.toHaveBeenCalled();
  await ui.rerender({ visible: false });
  await ui.rerender({ visible: true });
  await tick();
  expect(browseChatModels).not.toHaveBeenCalled();
  expect(downloadSelection).not.toHaveBeenCalled();
});

it('cleans up a listener whose registration finishes after app teardown', async () => {
  let release!: () => void;
  listenerGate = new Promise<void>((resolve) => { release = resolve; });
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  ui.unmount();
  release();
  await waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  expect(listeners.size).toBe(0);
  expect(downloadSelection).not.toHaveBeenCalled();
});

it.each(['failed', 'cancelled'] as const)('retains a %s result received while hidden', async (state) => {
  downloadQueue.set([queued('model.gguf')]);
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByText('10.0%')).toBeTruthy());
  await ui.rerender({ visible: false });
  emit('model.gguf', 10, state);
  await ui.rerender({ visible: true });
  expect(get(downloadQueue)[0].state).toBe('failed');
  expect(ui.container.querySelector('.progress-card')).toBeNull();
  expect(ui.getAllByText(state === 'failed' ? 'Network failed' : 'Download cancelled').length).toBeGreaterThan(0);
  expect(downloadSelection).toHaveBeenCalledTimes(1);
});

it('offers Resume after a fresh mount without automatically starting or losing progress UI', async () => {
  resumeState = { active: false, download: { ...saved('saved.gguf'), id: 'saved-request' } };
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('button', { name: 'Resume download' })).toBeTruthy());
  expect(downloadSelection).not.toHaveBeenCalled();
  expect(resumeDownload).not.toHaveBeenCalled();
  await fireEvent.click(ui.getByRole('button', { name: 'Resume download' }));
  expect(resumeDownload).toHaveBeenCalledWith('saved-request');
  await waitFor(() => expect(ui.getByText('35.0%')).toBeTruthy());
  emit('saved.gguf', 100, 'complete');
  await tick();
  expect(ui.queryByRole('button', { name: 'Resume download' })).toBeNull();
});

it('pauses queued extras after failure so they cannot replace the interrupted model cache', async () => {
  downloadQueue.set([queued('model.gguf'), queued('extra.gguf')]);
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByText('10.0%')).toBeTruthy());
  emit('model.gguf', 10, 'failed');
  await tick();
  expect(downloadSelection).toHaveBeenCalledTimes(1);
  expect(get(downloadQueue).map((entry) => entry.state)).toEqual(['failed', 'pending']);
  expect(ui.getByRole('button', { name: 'Resume download' })).toBeTruthy();
  await fireEvent.click(ui.getByRole('button', { name: 'Start next queued download instead' }));
  await waitFor(() => expect(downloadSelection).toHaveBeenCalledTimes(2));
});

it('waits for backend idle after the final file event before starting the next download', async () => {
  downloadQueue.set([queued('model.gguf'), queued('extra.gguf')]);
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByText('10.0%')).toBeTruthy());
  emit('model.gguf', 100, 'complete', false);
  await tick();
  expect(downloadSelection).toHaveBeenCalledTimes(1);
  expect(get(downloadQueue).map((entry) => entry.state)).toEqual(['done', 'pending']);
  emitResume({ active: false, download: null });
  await waitFor(() => expect(downloadSelection).toHaveBeenCalledTimes(2));
  expect(get(downloadQueue).map((entry) => entry.state)).toEqual(['done', 'active']);
});

it.each([false, true])('resumes a stopped model when chosen again, including with paused extras (%s)', async (extras) => {
  queueModelDownload(storyRequest('model.gguf'));
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByText('10.0%')).toBeTruthy());
  if (extras) downloadQueue.update((queue) => [...queue, queued('extra.gguf')]);
  emit('model.gguf', 10, 'cancelled');
  await tick();
  expect(resumeDownload).not.toHaveBeenCalled();
  expect(ui.getByRole('button', { name: 'Resume download' })).toBeTruthy();
  await ui.rerender({ visible: false });

  // The story picker allows this explicit retry even if extras are waiting.
  expect(queueIsBusy('model.gguf')).toBe(false);
  queueModelDownload(storyRequest('model.gguf'));
  await ui.rerender({ visible: true });
  await waitFor(() => expect(ui.getByText('35.0%')).toBeTruthy());
  expect(resumeDownload).toHaveBeenCalledExactlyOnceWith('interrupted');
  expect(downloadSelection).toHaveBeenCalledTimes(1);
  expect(ui.queryByRole('button', { name: 'Resume download' })).toBeNull();
  expect(ui.queryByRole('button', { name: 'Start next queued download instead' })).toBeNull();
  expect(get(downloadQueue).filter((entry) => entry.id === 'model.gguf')).toHaveLength(1);
  expect(get(downloadQueue)[0]).toMatchObject({ state: 'active', storyId: 'story', becomesChatModel: true });
  if (extras) expect(get(downloadQueue)[1].state).toBe('pending');

  // A second interruption must stop again, not become an automatic retry loop.
  emit('model.gguf', 35, 'failed');
  await tick();
  expect(resumeDownload).toHaveBeenCalledTimes(1);
});

it('continues a saved partial on first mount when the story has already requested that download', async () => {
  resumeState = { active: false, download: saved('model.gguf') };
  queueModelDownload(storyRequest('model.gguf'));
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByText('35.0%')).toBeTruthy());
  expect(resumeDownload).toHaveBeenCalledExactlyOnceWith('interrupted');
  expect(downloadSelection).not.toHaveBeenCalled();
  expect(ui.queryByRole('button', { name: 'Resume download' })).toBeNull();
  emit('model.gguf', 100, 'complete');
  await tick();
  expect(get(downloadQueue)[0].state).toBe('done');
});

// ── Role entries (image search, memory) on the same queue ────────────────────

function emitRole(state: DownloadProgress['state'], fileIndex = 1, fileCount = 1) {
  for (const callback of listeners) callback({
    model_id: 'TextEmbedding', model_name: 'Memory', filename: 'model.onnx',
    file_index: fileIndex, file_count: fileCount, percent: 100, bytes_downloaded: 100,
    bytes_total: 100, speed: 0, state,
    error: state === 'failed' ? 'Network failed' : null,
  });
}

it('runs a role entry with download_model after a chat entry, without the overlay open', async () => {
  queueModelDownload({ ...storyRequest('chat.gguf'), storyId: null, adoptAsDefault: true });
  queueRoleDownload('text_embedding', 'Memory search', 100);
  // Never shown: queued work alone mounts the runner.
  render(ModelManagerOverlay, { visible: false, onClose: () => {} });
  await waitFor(() => expect(downloadSelection).toHaveBeenCalledTimes(1));
  expect(downloadRole).not.toHaveBeenCalled();

  emit('chat.gguf', 100, 'complete');
  await waitFor(() => expect(downloadRole).toHaveBeenCalledExactlyOnceWith('text_embedding'));
  // The first-launch chat model became the default, because none was set.
  await waitFor(() => expect(saveSettingsSpy).toHaveBeenCalled());
  expect(saveSettingsSpy.mock.calls[0][0].llm.model_path).toBe('chat.gguf');
  expect(get(downloadQueue).map((entry) => entry.state)).toEqual(['done', 'active']);

  emitResume({ active: true, download: null });
  emitRole('complete');
  emitResume({ active: false, download: null });
  await waitFor(() => expect(get(downloadQueue).map((entry) => entry.state)).toEqual(['done', 'done']));
  expect(queueIsBusy()).toBe(false);
  expect(downloadSelection).toHaveBeenCalledTimes(1);
});

it('settles a role entry whose files were all installed already (no progress event)', async () => {
  modelStatus.mockImplementation(async () => [{ role: 'clip', installed: true, files: [] }]);
  modelsConfig.mockImplementation(async () => ({ clip: { path: 'analysis/siglip2' } }));
  queueRoleDownload('clip', 'Image search', 0);
  render(ModelManagerOverlay, { visible: false, onClose: () => {} });
  await waitFor(() => expect(downloadRole).toHaveBeenCalledExactlyOnceWith('clip'));
  emitResume({ active: true, download: null });
  emitResume({ active: false, download: null });
  await waitFor(() => expect(get(downloadQueue)[0].state).toBe('done'));
});

it('a failed role entry stops as failed and leaves the queue idle, so Play is not blocked', async () => {
  queueRoleDownload('text_embedding', 'Memory search', 100);
  render(ModelManagerOverlay, { visible: false, onClose: () => {} });
  await waitFor(() => expect(downloadRole).toHaveBeenCalledTimes(1));
  emitResume({ active: true, download: null });
  emitRole('failed', 0, 0);
  emitResume({ active: false, download: { id: 'r', label: 'Memory', filename: null, request: { kind: 'role', role: 'text_embedding' } } });
  await waitFor(() => expect(get(downloadQueue)[0].state).toBe('failed'));
  expect(queueIsBusy()).toBe(false);
  // No automatic retry.
  await tick();
  expect(downloadRole).toHaveBeenCalledTimes(1);
});

it('does not resume a different source just because it uses the same filename', async () => {
  resumeState = { active: false, download: saved('model.gguf') };
  const request = storyRequest('model.gguf');
  request.option.url = 'https://example.com/different-repo/model.gguf';
  queueModelDownload(request);
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('button', { name: 'Resume download' })).toBeTruthy());
  expect(resumeDownload).not.toHaveBeenCalled();
  expect(downloadSelection).not.toHaveBeenCalled();
});
