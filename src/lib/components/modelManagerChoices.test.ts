import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  DownloadProgress, ModelsConfigView, VlmChatCandidate, VlmModelPair, VlmTierBrowse, VlmUpgradeStatus,
} from '$lib/bridge';

// Model choices the Model Manager writes into models.yml: the image analysis
// pair, the chat model family, the upgrade offer, and old-model cleanup.

const progressListeners = new Set<(progress: DownloadProgress) => void>();
let config: ModelsConfigView;
let pairs: VlmModelPair[];
let upgrade: VlmUpgradeStatus;
let candidates: VlmChatCandidate[];
let vlmInstalled: boolean;

const setVlmModel = vi.fn(async (_pair: unknown) => {});
const setVlmOptions = vi.fn((_options: unknown) => {});
const setChatModelRepo = vi.fn(async (_repo: string | null) => {});
const browseChatModels = vi.fn(async (_repo?: string): Promise<unknown> => ({ options: [] }));
let chatModels: { name: string; path: string; is_dir: boolean }[];
let defaultChatModel: string | null;
const browseVlmModels = vi.fn(async (_repo?: string) => vlmBrowse());
// The size-tier listing is network-bound and not on the card's critical
// path; most tests here exercise the installed-pair dropdown and the browser.
const browseVlmTiers = vi.fn(async (): Promise<VlmTierBrowse[]> => []);
const keepCurrentVlmModel = vi.fn(async () => {});
const removeRetiredModels = vi.fn(async () => 0);
const downloadModel = vi.fn(async (_role: string) => {});
const downloadSelection = vi.fn(async (_files: unknown) => {});
const saveSettings = vi.fn(async (settings: { llm: { model_path: string | null } }) => {
  defaultChatModel = settings.llm.model_path;
});

vi.mock('$lib/bridge', () => ({
  listModelStatus: async () => [
    { role: 'chat_llm', display_name: 'Chat', installed: true, files: [] },
    { role: 'vlm', display_name: 'VLM', installed: vlmInstalled, files: [] },
  ],
  getAppPaths: async () => ({ models: '/models' }),
  getSettings: async () => ({ llm: { story_override_path: null, model_path: defaultChatModel } }),
  saveSettings: (settings: { llm: { model_path: string | null } }) => saveSettings(settings),
  getModelsConfig: async () => config,
  listModels: async () => chatModels,
  downloadModel: (role: string) => downloadModel(role),
  downloadAllRequired: async () => {},
  cancelDownload: async () => {},
  deleteModelFile: async () => {},
  browseChatModels: (repo?: string) => browseChatModels(repo),
  downloadChatModelSelection: (files: unknown) => downloadSelection(files),
  getInterruptedDownload: async () => ({ active: false, download: null }),
  resumeInterruptedDownload: async () => {},
  onInterruptedDownloadChanged: async () => () => {},
  onDownloadProgress: async (callback: (progress: DownloadProgress) => void) => {
    progressListeners.add(callback);
    return () => { progressListeners.delete(callback); };
  },
  listVlmModelPairs: async () => pairs,
  getModelUpgradeStatus: async () => upgrade,
  listVlmChatCandidates: async () => candidates,
  setVlmModel: (pair: unknown, options: unknown) => { setVlmOptions(options); return setVlmModel(pair); },
  setChatModelRepo: (repo: string | null) => setChatModelRepo(repo),
  browseVlmModels: (repo?: string) => browseVlmModels(repo),
  browseVlmTiers: () => browseVlmTiers(),
  keepCurrentVlmModel: () => keepCurrentVlmModel(),
  removeRetiredModels: () => removeRetiredModels(),
  onModelsUpdated: async () => () => {},
}));

import ModelManagerOverlay from './ModelManagerOverlay.svelte';

const DEFAULT_MODEL = 'analysis/gemma-4-E4B-it-Q5_K_M.gguf';
const DEFAULT_MMPROJ = 'analysis/mmproj-gemma-4-E4B-it-F16.gguf';

function makeConfig(overrides: Partial<ModelsConfigView> = {}): ModelsConfigView {
  return {
    text_embedding: { model_url: '', model_path: 'embeddings/bge.onnx', tokenizer_url: '', tokenizer_path: 'embeddings/tok.json' },
    vlm: { repo: null, model_url: '', model_path: DEFAULT_MODEL, mmproj_url: '', mmproj_path: DEFAULT_MMPROJ, prompt: null },
    clip: { visual_url: '', textual_url: '', tokenizer_url: '', path: 'analysis/siglip2-so400m' },
    chat_llm: { repo: 'unsloth/gemma-4-E4B-it-GGUF', default_url: null, default_path: null },
    hf_token_set: false,
    vlm_overridden: false,
    chat_repo_overridden: false,
    default_vlm_model_path: DEFAULT_MODEL,
    default_chat_repo: 'unsloth/gemma-4-E4B-it-GGUF',
    file_path: '/userdata/models.yml',
    file_error: null,
    ...overrides,
  } as ModelsConfigView;
}

const fit = { verdict: 'fits', basis: 'estimated', weights_bytes: 1, kv_bytes: 1,
  overhead_bytes: 1, required_bytes: 3, budget_bytes: 10, n_parallel: 1, per_slot_ctx: 8192,
  device_bytes: 3, host_bytes: 0, spill_fraction: 0, host_budget_bytes: 0, cpu_layers: 0,
  light_spill: false };

function vlmBrowse() {
  return {
    repo: 'org/vision-GGUF', display_name: 'Org — vision', n_parallel: 1, per_slot_ctx: 8192,
    budget: { usable_bytes: 10 }, cache_status: 'fresh', draft: null,
    options: [{
      label: 'Q5_K_M', bits_per_weight: 5, path: 'vision-Q5_K_M.gguf',
      url: 'https://huggingface.co/org/vision-GGUF/resolve/main/vision-Q5_K_M.gguf',
      sha256: null, total_bytes: 4_000, file_count: 1, fit, installed: false,
      recommended: true, authored: false, hidden_reason: null, heavily_compressed: false,
    }],
    fallback: null,
    projector: {
      label: 'F16', path: 'mmproj-F16.gguf', url: 'https://huggingface.co/org/vision-GGUF/resolve/main/mmproj-F16.gguf',
      sha256: null, total_bytes: 1_000, destination: 'mmproj-vision-F16.gguf', installed: false,
    },
  };
}

function complete() {
  for (const callback of progressListeners) callback({
    model_id: 'chat_llm', model_name: '', filename: 'mmproj-vision-F16.gguf',
    file_index: 2, file_count: 2, percent: 100, bytes_downloaded: 1, bytes_total: 1,
    speed: 0, state: 'complete', error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  config = makeConfig();
  chatModels = [];
  defaultChatModel = null;
  upgrade = { offer: null, cleanup: [] };
  candidates = [];
  vlmInstalled = true;
  browseVlmTiers.mockImplementation(async () => []);
  pairs = [
    { name: 'gemma 4 E4B', model_path: DEFAULT_MODEL, mmproj_path: DEFAULT_MMPROJ, model_size_bytes: 5_000, is_configured: true, in_use: true },
    { name: 'Other VLM', model_path: 'other.gguf', mmproj_path: 'mmproj-other.gguf', model_size_bytes: 3_000, is_configured: false, in_use: false },
  ];
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  progressListeners.clear();
});

// Structural type: `ReturnType<typeof render>` loses render's query generics
// and makes every query return a union svelte-check rejects.
function vlmSelect(ui: { getByRole: (role: string, options: { name: RegExp }) => HTMLElement }): HTMLSelectElement {
  const select = ui.getByRole('option', { name: /Automatic/ }).closest('select');
  if (!select) throw new Error('VLM select missing');
  return select;
}

/** The 26B row when its chat model is installed and only the reader is not. */
function chatModelTier(): VlmTierBrowse {
  const browse = vlmBrowse();
  browse.options[0].installed = true;
  return {
    id: 'medium', label: 'Gemma 4 26B', blurb: '', browse, error: null,
    recommended_path: 'vision-Q5_K_M.gguf', installed: false, configured: false,
    recommended_tier: true, uses_chat_model: true,
  } as unknown as VlmTierBrowse;
}

const READER = {
  url: 'https://huggingface.co/org/vision-GGUF/resolve/main/mmproj-F16.gguf',
  destination: 'mmproj-vision-F16.gguf',
};
const CHAT_PAIR: VlmModelPair = {
  name: 'vision', model_path: 'vision-Q5_K_M.gguf', mmproj_path: 'mmproj-vision-F16.gguf',
  model_size_bytes: 4_000, is_configured: false, in_use: false,
};

it('lists a chat model without its image reader, and downloads only the reader', async () => {
  candidates = [{
    name: 'vision', model_path: 'vision-Q5_K_M.gguf', fit, projector: vlmBrowse().projector,
  } as unknown as VlmChatCandidate];
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('option', { name: /needs image reader/ })).toBeTruthy());

  await fireEvent.change(vlmSelect(ui), { target: { value: 'reader:vision-Q5_K_M.gguf' } });
  expect(downloadSelection).toHaveBeenCalledWith([READER]);
  expect(setVlmModel).not.toHaveBeenCalled();

  pairs = [...pairs, CHAT_PAIR];
  complete();
  await waitFor(() => expect(setVlmModel).toHaveBeenCalledWith({
    modelPath: 'vision-Q5_K_M.gguf', mmprojPath: 'mmproj-vision-F16.gguf',
  }));
  // Picked by hand, so it is pinned.
  expect(setVlmOptions).toHaveBeenCalledWith({ preferAutomatic: false });
  expect(saveSettings).not.toHaveBeenCalled();
});

it('recommends the chat model with only its reader to download, and no second Download button', async () => {
  pairs = [];
  vlmInstalled = false;
  browseVlmTiers.mockImplementation(async () => [chatModelTier()]);
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByText('Uses your chat model')).toBeTruthy());
  expect(ui.queryByRole('button', { name: 'Download' })).toBeNull();

  await fireEvent.click(ui.getByRole('button', { name: 'Download 1000.0 B' }));
  expect(downloadSelection).toHaveBeenCalledWith([READER]);
  expect(downloadModel).not.toHaveBeenCalled();

  pairs = [CHAT_PAIR];
  complete();
  await waitFor(() => expect(setVlmOptions).toHaveBeenCalledWith({ preferAutomatic: true }));
});

it('checks the size list again when a download finishes', async () => {
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('option', { name: /Automatic/ })).toBeTruthy());
  await waitFor(() => expect(progressListeners.size).toBe(1));
  await waitFor(() => expect(browseVlmTiers).toHaveBeenCalledTimes(1));
  complete();
  await waitFor(() => expect(browseVlmTiers).toHaveBeenCalledTimes(2));
});

it('can still fetch the built-in default when the size list cannot be loaded', async () => {
  pairs = [];
  vlmInstalled = false;
  browseVlmTiers.mockImplementation(async () => { throw new Error('offline'); });
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('button', { name: 'Download' })).toBeTruthy());
  await fireEvent.click(ui.getByRole('button', { name: 'Download' }));
  expect(downloadModel).toHaveBeenCalledWith('vlm');
});

it('saves a picked vision pair to models.yml, and automatic as null', async () => {
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('option', { name: /Automatic/ })).toBeTruthy());
  const select = vlmSelect(ui);
  // "Automatic" names the model it lands on; every pair can also be pinned.
  expect(select.options[0].text).toBe('Automatic — gemma-4-E4B-it-Q5_K_M');
  expect([...select.options].map((o) => o.value)).toEqual([
    '', `${DEFAULT_MODEL}\n${DEFAULT_MMPROJ}`, 'other.gguf\nmmproj-other.gguf',
  ]);

  await fireEvent.change(select, { target: { value: 'other.gguf\nmmproj-other.gguf' } });
  expect(setVlmModel).toHaveBeenCalledWith({ modelPath: 'other.gguf', mmprojPath: 'mmproj-other.gguf' });

  await fireEvent.change(select, { target: { value: '' } });
  expect(setVlmModel).toHaveBeenLastCalledWith(null);
});

it('shows a chosen pair as selected, and says it is kept across updates', async () => {
  config = makeConfig({
    vlm_overridden: true,
    vlm: { repo: null, model_url: '', model_path: 'other.gguf', mmproj_url: '', mmproj_path: 'mmproj-other.gguf', prompt: null },
  });
  pairs = pairs.map((p) => ({ ...p, is_configured: p.model_path === 'other.gguf' }));
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(vlmSelect(ui).value).toBe('other.gguf\nmmproj-other.gguf'));
  expect(ui.getByText(/Your choice, saved in models.yml/)).toBeTruthy();
});

it('offers a newer default once: download it, or keep the current one', async () => {
  upgrade = {
    offer: { installed_label: 'Qwen3 VL 4B', retired_model_path: 'a.gguf', retired_mmproj_path: 'b.gguf' },
    cleanup: [],
  };
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByText('A newer image analysis model is available')).toBeTruthy());
  expect(ui.getByText(/You have Qwen3 VL 4B/)).toBeTruthy();

  await fireEvent.click(ui.getByRole('button', { name: 'Keep my current one' }));
  expect(keepCurrentVlmModel).toHaveBeenCalledTimes(1);

  await fireEvent.click(ui.getByRole('button', { name: 'Download the new model' }));
  expect(downloadModel).toHaveBeenCalledWith('vlm');
});

it('lists old models only when there are some, and removes them on request', async () => {
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('option', { name: /Automatic/ })).toBeTruthy());
  expect(ui.queryByText('Old models no longer used')).toBeNull();
  cleanup();

  upgrade = { offer: null, cleanup: [{ path: 'analysis/old.gguf', size_bytes: 2 * 1024 ** 3 }] };
  const second = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(second.getByText('Old models no longer used')).toBeTruthy());
  await fireEvent.click(second.getByRole('button', { name: 'Remove old models (2.0 GB)' }));
  expect(removeRetiredModels).toHaveBeenCalledTimes(1);
});

const chatFile = (name: string) => ({ name, path: `/models/${name}`, is_dir: false });

function chatBrowse(repo: string) {
  const row = { ...vlmBrowse().options[0], sha256: null };
  return {
    ...vlmBrowse(), repo, projector: null,
    options: [
      { ...row, label: 'Q4_K_M', path: 'chat-Q4_K_M.gguf', url: `https://huggingface.co/${repo}/resolve/main/chat-Q4_K_M.gguf`, recommended: false },
      { ...row, label: 'Q5_K_M', path: 'chat-Q5_K_M.gguf', url: `https://huggingface.co/${repo}/resolve/main/chat-Q5_K_M.gguf`, recommended: true },
    ],
  };
}

async function pasteLink(value: string) {
  const input = await waitFor(() => screen.getByPlaceholderText('Paste a Hugging Face link'));
  await fireEvent.input(input, { target: { value } });
  await fireEvent.click(screen.getByRole('button', { name: 'Show sizes', hidden: true }));
}

it('shows the only installed chat model as the current one, and saves it', async () => {
  chatModels = [chatFile('gemma-26B.gguf')];
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  const select = await waitFor(() => ui.getByLabelText('Current chat model') as HTMLSelectElement);
  await waitFor(() => expect(select.value).toBe('gemma-26B.gguf'));
  expect(defaultChatModel).toBe('gemma-26B.gguf');
  // Nothing to ask with one model, and no model family field on the card.
  expect(ui.queryByRole('option', { name: 'Ask me before playing' })).toBeNull();
  expect(ui.queryByText('Model family')).toBeNull();
});

it('keeps "Ask me before playing" when there are models to choose between', async () => {
  chatModels = [chatFile('a.gguf'), chatFile('b.gguf')];
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('option', { name: 'Ask me before playing' })).toBeTruthy());
  expect(saveSettings).not.toHaveBeenCalled();
});

it('a pasted link lists its sizes, and the downloaded one becomes the current model', async () => {
  chatModels = [chatFile('old.gguf')];
  defaultChatModel = 'old.gguf';
  browseChatModels.mockImplementationOnce(async (repo) => chatBrowse(repo!));
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  // A link to one file selects that size over the recommended one.
  await pasteLink('https://huggingface.co/org/chat-GGUF/blob/main/chat-Q4_K_M.gguf');
  expect(browseChatModels).toHaveBeenCalledWith('org/chat-GGUF');
  const download = await waitFor(() => ui.getByRole('button', { name: /^Download 3\.9 KB$/, hidden: true }));
  await fireEvent.click(download);
  expect(downloadSelection).toHaveBeenCalledWith([
    { url: 'https://huggingface.co/org/chat-GGUF/resolve/main/chat-Q4_K_M.gguf', destination: 'chat-Q4_K_M.gguf' },
  ]);

  chatModels = [...chatModels, chatFile('chat-Q4_K_M.gguf')];
  complete();
  await waitFor(() => expect(defaultChatModel).toBe('chat-Q4_K_M.gguf'));
  expect(setChatModelRepo).not.toHaveBeenCalled();
});

it('says so when the link is not a model, or cannot be listed', async () => {
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await pasteLink('https://example.com/some/model');
  await waitFor(() => expect(ui.getByText(/isn't a Hugging Face model link/)).toBeTruthy());
  expect(browseChatModels).not.toHaveBeenCalled();

  browseChatModels.mockRejectedValueOnce('Repo not found');
  await pasteLink('nope/nope');
  await waitFor(() => expect(ui.getByText('Repo not found')).toBeTruthy());
});

it('a chat model family set in models.yml can be reset', async () => {
  config = makeConfig({ chat_repo_overridden: true });
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await fireEvent.click(await waitFor(() => ui.getByRole('button', { name: 'Reset to app default', hidden: true })));
  await waitFor(() => expect(setChatModelRepo).toHaveBeenCalledWith(null));
});

it('adopts a vision model downloaded from its browser, never as the chat model', async () => {
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('button', { name: 'Use a different model family…' })).toBeTruthy());
  await fireEvent.click(ui.getByRole('button', { name: 'Use a different model family…' }));
  await waitFor(() => expect(ui.getByRole('button', { name: /Download/ })).toBeTruthy());

  await fireEvent.click(ui.getByRole('button', { name: /^Download 4\.9 KB$/ }));
  expect(downloadSelection).toHaveBeenCalledWith([
    { url: 'https://huggingface.co/org/vision-GGUF/resolve/main/vision-Q5_K_M.gguf', destination: 'vision-Q5_K_M.gguf' },
    { url: 'https://huggingface.co/org/vision-GGUF/resolve/main/mmproj-F16.gguf', destination: 'mmproj-vision-F16.gguf' },
  ]);

  pairs = [...pairs, {
    name: 'vision', model_path: 'vision-Q5_K_M.gguf', mmproj_path: 'mmproj-vision-F16.gguf',
    model_size_bytes: 4_000, is_configured: false, in_use: false,
  }];
  complete();
  await waitFor(() => expect(setVlmModel).toHaveBeenCalledWith({
    modelPath: 'vision-Q5_K_M.gguf', mmprojPath: 'mmproj-vision-F16.gguf',
  }));
  expect(saveSettings).not.toHaveBeenCalled();
});

it('labels a model that runs partly from system RAM "Fits — slower", and lists it', async () => {
  browseVlmModels.mockResolvedValueOnce({
    ...vlmBrowse(),
    options: [{ ...vlmBrowse().options[0], fit: { ...fit, verdict: 'fits_spill' } }],
  });
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('button', { name: 'Use a different model family…' })).toBeTruthy());
  await fireEvent.click(ui.getByRole('button', { name: 'Use a different model family…' }));
  await waitFor(() => expect(ui.getByText('Fits — slower')).toBeTruthy());
});

it('labels a model with only a small part in system RAM "Fits", not "slower"', async () => {
  browseVlmModels.mockResolvedValueOnce({
    ...vlmBrowse(),
    options: [{
      ...vlmBrowse().options[0],
      fit: { ...fit, verdict: 'fits_spill', spill_fraction: 0.36, light_spill: true },
    }],
  });
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('button', { name: 'Use a different model family…' })).toBeTruthy());
  await fireEvent.click(ui.getByRole('button', { name: 'Use a different model family…' }));
  await waitFor(() => expect(ui.container.querySelector('.quant-tag.fits')?.textContent?.trim()).toBe('Fits'));
  expect(ui.queryByText('Fits — slower')).toBeNull();
});

it('labels a spill that needs most of the spare RAM "May not fit — RAM"', async () => {
  browseVlmModels.mockResolvedValueOnce({
    ...vlmBrowse(),
    options: [{ ...vlmBrowse().options[0], fit: { ...fit, verdict: 'tight_spill' } }],
  });
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByRole('button', { name: 'Use a different model family…' })).toBeTruthy());
  await fireEvent.click(ui.getByRole('button', { name: 'Use a different model family…' }));
  await waitFor(() => expect(ui.getByText('May not fit — RAM')).toBeTruthy());
});

it('warns that a broken models.yml is being ignored', async () => {
  config = makeConfig({ file_error: 'did not find expected key at line 3' });
  const ui = render(ModelManagerOverlay, { visible: true, onClose: () => {} });
  await waitFor(() => expect(ui.getByText(/did not find expected key at line 3/)).toBeTruthy());
});
