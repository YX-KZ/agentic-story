// The first-launch setup screen and the "needed models" question at Play:
// nothing is fetched or downloaded before a click, only what is missing is
// listed, sizes add up, and every answer is remembered the way it says.

import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

interface FakeSettings {
  ui: { setup_seen?: boolean };
  llm: { model_path: string | null };
}
let settings: FakeSettings;
let chatFiles: { name: string }[];
let statuses: unknown[];
let overriddenRepo: string | null;
const browse = vi.fn();
const saved = vi.fn();

vi.mock('$lib/bridge', () => ({
  isTauriRuntime: () => true,
  getSettings: async () => structuredClone(settings),
  saveSettings: async (next: FakeSettings) => {
    settings = structuredClone(next);
    saved(structuredClone(next));
  },
  listModels: async () => chatFiles,
  listModelStatus: async () => statuses,
  getModelsConfig: async () => ({
    chat_repo_overridden: overriddenRepo !== null,
    chat_llm: { repo: overriddenRepo ?? 'unsloth/gemma-4-E4B-it-GGUF' },
  }),
  browseChatModels: (repo: string, options: unknown) => browse(repo, options),
}));

import FirstRunSetup from './FirstRunSetup.svelte';
import NeededModelsDialog from './NeededModelsDialog.svelte';
import { downloadQueue, setupScreenOpen, setupScreenRequest } from '$lib/stores/downloadStore';
import { activeOverlay } from '$lib/stores/overlayStore';
import { SETUP_CHAT_REPO, neededRoles } from '$lib/setup/firstRun';

function role(name: string, installed: boolean, bytes: (number | null)[]) {
  return {
    role: name,
    display_name: name,
    installed,
    files: bytes.map((expected_bytes, index) => ({
      filename: `f${index}`, path: `/m/${name}/${index}`, exists: installed, size_bytes: 0,
      url: 'https://example.com', expected_bytes,
    })),
  };
}

function option(path: string, bytes: number, extra: Record<string, unknown> = {}) {
  return {
    label: path.replace('.gguf', ''), path, url: `https://example.com/${path}`, sha256: null,
    total_bytes: bytes, file_count: 1, installed: false, recommended: false, authored: false,
    hidden_reason: null, heavily_compressed: false, fit: { verdict: 'fits' }, ...extra,
  };
}

function ladder(repo: string, options: unknown[], fallback: unknown = null) {
  return { repo, display_name: repo, options, projector: null, draft: null, fallback };
}

beforeEach(() => {
  vi.clearAllMocks();
  settings = { ui: {}, llm: { model_path: null } };
  chatFiles = [];
  overriddenRepo = null;
  statuses = [
    role('text_embedding', false, [100 * MB, 28 * MB]),
    role('clip', false, [GB, 0.1 * GB]),
    role('vlm', false, [5 * GB]),
  ];
  browse.mockResolvedValue(
    ladder(SETUP_CHAT_REPO, [
      option('Q4.gguf', 16 * GB, { recommended: true }),
      option('Q6.gguf', 20 * GB),
      option('Q8.gguf', 26 * GB, { fit: { verdict: 'wont_fit' } }),
    ])
  );
  downloadQueue.set([]);
  setupScreenRequest.set(false);
  activeOverlay.set(null);
});

afterEach(() => cleanup());

describe('first-launch setup', () => {
  it('opens on a first launch, and contacts nothing until asked', async () => {
    const ui = render(FirstRunSetup);
    await waitFor(() => expect(ui.getByRole('dialog')).toBeTruthy());
    // One question, two answers; no model list yet.
    expect(ui.getByText(/download them from\s+Hugging Face/)).toBeTruthy();
    expect(ui.getByRole('button', { name: 'Yes' })).toBeTruthy();
    expect(ui.getByRole('button', { name: 'No' }).hasAttribute('data-pad-back')).toBe(true);
    expect(ui.container.querySelectorAll('input')).toHaveLength(0);
    expect(browse).not.toHaveBeenCalled();
    expect(get(downloadQueue)).toEqual([]);
    expect(saved).not.toHaveBeenCalled();
  });

  it('stays closed once answered, or when a chat model is already here', async () => {
    settings.ui.setup_seen = true;
    let ui = render(FirstRunSetup);
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.queryByRole('dialog')).toBeNull();
    cleanup();

    settings.ui.setup_seen = false;
    chatFiles = [{ name: 'some.gguf' }];
    ui = render(FirstRunSetup);
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.queryByRole('dialog')).toBeNull();
    // An upgrader is asked at Play instead; this is not recorded as answered.
    expect(saved).not.toHaveBeenCalled();
  });

  it('Not now closes it, records the answer and downloads nothing', async () => {
    const ui = render(FirstRunSetup);
    const no = await ui.findByRole('button', { name: 'No' });
    // While it is up, the launcher's own prompts wait.
    await waitFor(() => expect(get(setupScreenOpen)).toBe(true));
    await fireEvent.click(no);
    await waitFor(() => expect(ui.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(get(setupScreenOpen)).toBe(false));
    await waitFor(() => expect(settings.ui.setup_seen).toBe(true));
    expect(browse).not.toHaveBeenCalled();
    expect(get(downloadQueue)).toEqual([]);
  });

  it('looks up sizes on request, totals what is ticked, and queues it on Download', async () => {
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(ui.getByText('17.2 GB')).toBeTruthy());
    expect(browse).toHaveBeenCalledExactlyOnceWith(SETUP_CHAT_REPO, { allowFallback: true });
    // Collapsed first: the recommended size on one line with its tags, no list.
    expect(ui.container.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(ui.getByText(/recommended defaults for this PC/)).toBeTruthy();
    expect(ui.getByText(`Chat model: ${SETUP_CHAT_REPO}`)).toBeTruthy();
    expect(ui.getByText(new RegExp(`huggingface.co/${SETUP_CHAT_REPO}`))).toBeTruthy();
    expect(ui.getByText('Memory search: text_embedding')).toBeTruthy();
    expect(ui.getByText('Image search: clip')).toBeTruthy();
    expect(ui.queryByText(/vlm/i)).toBeNull();
    expect(ui.queryByText(/Optional/)).toBeNull();
    expect(ui.queryByText(/different model/)).toBeNull();
    expect(ui.getAllByText('Recommended')).toHaveLength(1);
    expect(ui.getAllByText('Fits on This PC')).toHaveLength(1);
    expect(get(downloadQueue)).toEqual([]);

    // "More options" opens every size that can run here.
    const more = ui.getByRole('button', { name: /More options/ });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(more);
    const radios = [...ui.container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.value)).toEqual(['Q4.gguf', 'Q6.gguf']);
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    await fireEvent.click(ui.getByRole('button', { name: /Fewer options/ }));
    expect(ui.container.querySelectorAll('input[type="radio"]')).toHaveLength(0);

    // Untick image search: the total follows.
    const boxes = ui.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes).toHaveLength(3);
    await fireEvent.click(boxes[2]);
    await waitFor(() => expect(ui.getByText('16.1 GB')).toBeTruthy());

    await fireEvent.click(ui.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(ui.getByText('Downloading')).toBeTruthy());
    expect(get(downloadQueue).map((entry) => [entry.id, entry.role ?? null, entry.adoptAsDefault ?? false])).toEqual([
      ['role:text_embedding', 'text_embedding', false],
      ['Q4.gguf', null, true],
    ]);
    expect(settings.ui.setup_seen).toBe(true);

    // While waiting: Settings is one press away, and the strip takes over.
    await fireEvent.click(ui.getByRole('button', { name: /Open Settings/ }));
    expect(get(activeOverlay)).toBe('settings');
    expect(ui.queryByRole('dialog')).toBeNull();
    expect(ui.getByRole('status').textContent).toContain('Downloading');
  });

  it('with everything unticked there is nothing to download', async () => {
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(ui.getByText('17.2 GB')).toBeTruthy());
    for (const box of ui.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      await fireEvent.click(box);
    }
    await waitFor(() => expect(ui.getByText('nothing selected')).toBeTruthy());
    expect((ui.getByRole('button', { name: 'Download' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('unticking the chat model downloads the small models only', async () => {
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(ui.getByText('17.2 GB')).toBeTruthy());
    await fireEvent.click(ui.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]);
    await waitFor(() => expect(ui.getByText('1.2 GB')).toBeTruthy());
    await fireEvent.click(ui.getByRole('button', { name: 'Download' }));
    await waitFor(() =>
      expect(get(downloadQueue).map((entry) => entry.id)).toEqual(['role:text_embedding', 'role:clip'])
    );
  });

  it('another size picked from the open list is the one downloaded', async () => {
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await fireEvent.click(await ui.findByRole('button', { name: /More options/ }));
    await fireEvent.click(ui.container.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1]);
    await waitFor(() => expect(ui.getByText('21.2 GB')).toBeTruthy());
    await fireEvent.click(ui.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(get(downloadQueue).map((entry) => entry.id)).toContain('Q6.gguf'));
  });

  it('a size with only a small part in system RAM reads as fitting, a large part as slower', async () => {
    browse.mockResolvedValue(
      ladder(SETUP_CHAT_REPO, [
        option('Q4.gguf', 16 * GB, { recommended: true, fit: { verdict: 'fits_spill', light_spill: true } }),
        option('Q6.gguf', 21.2 * GB, { fit: { verdict: 'fits_spill', light_spill: false } }),
      ])
    );
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await fireEvent.click(await ui.findByRole('button', { name: /More options/ }));
    await waitFor(() => expect(ui.getByText('Fits — Slower')).toBeTruthy());
    const rows = [...ui.container.querySelectorAll('label')].filter((label) =>
      label.querySelector('input[type="radio"]')
    );
    expect(rows[0].textContent).toContain('Fits on This PC');
    expect(rows[0].textContent).not.toContain('Slower');
    expect(rows[1].textContent).toContain('Fits — Slower');
  });

  it('with no recommended size, the list is open and nothing is preselected', async () => {
    browse.mockResolvedValue(
      ladder(SETUP_CHAT_REPO, [option('Q4.gguf', 16 * GB, { fit: { verdict: 'fits_spill' } })])
    );
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(ui.getByText(/No chat model size is recommended/)).toBeTruthy());
    expect(ui.getByText('No size selected')).toBeTruthy();
    expect(ui.getByText('Fits — Slower')).toBeTruthy();
    const radio = ui.container.querySelector<HTMLInputElement>('input[type="radio"]')!;
    const chatBox = ui.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect([radio.checked, chatBox.checked]).toEqual([false, false]);
    // Picking a size ticks the chat model.
    await fireEvent.click(radio);
    await waitFor(() => expect(chatBox.checked).toBe(true));
  });

  it('offline: says so, downloads nothing, and can still be closed', async () => {
    browse.mockRejectedValue('network unreachable');
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    const alert = await ui.findByRole('alert');
    expect(alert.textContent).toContain("Couldn't reach huggingface.co");
    expect(alert.textContent).toContain('Nothing was downloaded');
    expect(ui.getByRole('button', { name: 'Try Again' })).toBeTruthy();
    expect(get(downloadQueue)).toEqual([]);
    await fireEvent.click(ui.getByRole('button', { name: 'No' }));
    await waitFor(() => expect(ui.queryByRole('dialog')).toBeNull());
  });

  it('offers the smaller sibling on a machine that cannot hold the samples\' model', async () => {
    const small = ladder('unsloth/gemma-4-E4B-it-GGUF', [option('E4B-Q5.gguf', 5 * GB, { recommended: true })]);
    browse.mockResolvedValue(
      ladder(SETUP_CHAT_REPO, [option('Q4.gguf', 16 * GB, { fit: { verdict: 'wont_fit' } })], small)
    );
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(ui.getByText(/smaller one of the same family/)).toBeTruthy());
    await fireEvent.click(ui.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(get(downloadQueue).map((entry) => entry.id)).toContain('E4B-Q5.gguf'));
  });

  it('uses the chat family the player set in models.yml', async () => {
    overriddenRepo = 'someone/their-model-GGUF';
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(browse).toHaveBeenCalledWith('someone/their-model-GGUF', { allowFallback: true }));
  });

  it('skips what is installed and shows a custom download as size unknown', async () => {
    statuses = [role('text_embedding', false, [null, null]), role('clip', true, [GB])];
    const ui = render(FirstRunSetup);
    await fireEvent.click(await ui.findByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(ui.getByText('size unknown')).toBeTruthy());
    expect(ui.getByText('Memory search: text_embedding')).toBeTruthy();
    expect(ui.queryByText(/Image search/)).toBeNull();
  });

  it('the Model Manager can open it again after it was answered', async () => {
    settings.ui.setup_seen = true;
    const ui = render(FirstRunSetup);
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.queryByRole('dialog')).toBeNull();
    setupScreenRequest.set(true);
    await waitFor(() => expect(ui.getByRole('dialog')).toBeTruthy());
    expect(get(setupScreenRequest)).toBe(false);
  });
});

describe('the "needed models" question at Play', () => {
  it('lists only what is missing, with sizes and a total, and three ways on', async () => {
    const needed = neededRoles(statuses as never);
    const onDownload = vi.fn();
    const onPlayAnyway = vi.fn();
    const onCancel = vi.fn();
    const ui = render(NeededModelsDialog, { needed, onDownload, onPlayAnyway, onCancel });
    expect(ui.getByText('Memory search')).toBeTruthy();
    expect(ui.getByText('Image search')).toBeTruthy();
    expect(ui.getByRole('button', { name: 'Download (1.2 GB)' })).toBeTruthy();

    await fireEvent.click(ui.getByRole('button', { name: 'Play anyway' }));
    await fireEvent.click(ui.getByRole('button', { name: 'Cancel' }));
    await fireEvent.click(ui.getByRole('button', { name: 'Download (1.2 GB)' }));
    expect([onPlayAnyway, onCancel, onDownload].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
    expect(ui.getByRole('button', { name: 'Cancel' }).hasAttribute('data-pad-back')).toBe(true);
  });

  it('with one model missing it names that feature', async () => {
    const needed = neededRoles([role('text_embedding', false, [128 * MB]), role('clip', true, [GB])] as never);
    const ui = render(NeededModelsDialog, { needed, onDownload: () => {}, onPlayAnyway: () => {}, onCancel: () => {} });
    expect(ui.getByText('Memory search is off')).toBeTruthy();
    expect(ui.queryByText('Image search')).toBeNull();
    expect(ui.getByRole('button', { name: 'Download (128 MB)' })).toBeTruthy();
  });
});
