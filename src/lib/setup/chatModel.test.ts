import { beforeEach, describe, expect, it, vi } from 'vitest';

let modelPath: string | null = null;
const saveSettings = vi.fn(async (_settings: { llm: { model_path: string | null } }) => {});
vi.mock('$lib/bridge', () => ({
  getSettings: async () => ({ llm: { model_path: modelPath } }),
  saveSettings: (settings: { llm: { model_path: string | null } }) => saveSettings(settings),
}));

import { adoptOnlyChatModel, parseModelLink } from './chatModel';

const model = (name: string) => ({ name, path: `/models/${name}`, is_dir: false });

describe('adoptOnlyChatModel', () => {
  beforeEach(() => {
    modelPath = null;
    saveSettings.mockClear();
  });

  it('makes the only installed chat model the default', async () => {
    const saved = await adoptOnlyChatModel([model('only.gguf')]);
    expect(saved?.llm.model_path).toBe('only.gguf');
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });

  it('never replaces a default, and leaves a real choice to the player', async () => {
    expect(await adoptOnlyChatModel([])).toBeNull();
    expect(await adoptOnlyChatModel([model('a.gguf'), model('b.gguf')])).toBeNull();
    modelPath = 'chosen.gguf';
    expect(await adoptOnlyChatModel([model('only.gguf')])).toBeNull();
    expect(saveSettings).not.toHaveBeenCalled();
  });
});

describe('parseModelLink', () => {
  const repo = 'unsloth/gemma-4-26B-A4B-it-GGUF';

  it('reads every way a repo is usually pasted', () => {
    for (const input of [
      repo,
      ` https://huggingface.co/${repo} `,
      `https://huggingface.co/${repo}/tree/main`,
      `huggingface.co/${repo}/`,
      `https://hf.co/${repo}?library=llama-cpp`,
    ]) {
      expect(parseModelLink(input), input).toEqual({ repo, file: null });
    }
  });

  it('keeps the file a link points at', () => {
    expect(parseModelLink(`https://huggingface.co/${repo}/blob/main/x-Q4_K_M.gguf`))
      .toEqual({ repo, file: 'x-Q4_K_M.gguf' });
    expect(parseModelLink(`https://huggingface.co/${repo}/resolve/main/Q8/x-Q8.gguf?download=true`))
      .toEqual({ repo, file: 'Q8/x-Q8.gguf' });
    expect(parseModelLink(`https://huggingface.co/${repo}/blob/main/README.md`))
      .toEqual({ repo, file: null });
  });

  it('refuses anything else', () => {
    for (const input of ['', 'gemma', 'https://example.com/a/b', 'example.com/a/b', 'https://huggingface.co/unsloth']) {
      expect(parseModelLink(input), input).toBeNull();
    }
  });
});
