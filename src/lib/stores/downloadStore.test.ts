import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import type { ChatModelOption, CompanionOption } from '$lib/bridge';
import { downloadQueue, queueModelDownload } from './downloadStore';

const option = {
  label: 'UD-Q6_K_XL',
  path: 'gemma-4-26B-A4B-it-UD-Q6_K_XL.gguf',
  url: 'https://hf/model',
  total_bytes: 20_000,
} as ChatModelOption;

function head(overrides: Partial<CompanionOption>): CompanionOption {
  return {
    label: 'Q8_0',
    path: 'mtp.gguf',
    url: 'https://hf/mtp',
    sha256: null,
    total_bytes: 400,
    destination: 'mtp-gemma-4-26B-A4B-it.gguf',
    installed: false,
    recommended: true,
    ...overrides,
  };
}

function queuedIds(draft: CompanionOption | null): string[] {
  queueModelDownload({
    repo: 'org/repo', displayName: 'Gemma', option, projector: null, draft, storyId: null,
  });
  return get(downloadQueue).map((entry) => entry.id);
}

describe('queueModelDownload and the MTP speedup model', () => {
  beforeEach(() => downloadQueue.set([]));

  it('queues a recommended head right behind the model', () => {
    expect(queuedIds(head({}))).toEqual([option.path, 'mtp-gemma-4-26B-A4B-it.gguf']);
  });

  it('leaves an installed, optional or absent head alone', () => {
    expect(queuedIds(head({ installed: true }))).toEqual([option.path]);
    expect(queuedIds(head({ recommended: false }))).toEqual([option.path]);
    expect(queuedIds(null)).toEqual([option.path]);
  });
});
