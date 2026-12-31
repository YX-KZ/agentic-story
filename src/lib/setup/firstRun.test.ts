import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import type { ChatModelBrowse, ChatModelOption, InterruptedDownload, ModelRoleStatus } from '$lib/bridge';
import {
  downloadQueue,
  matchesInterruptedDownload,
  queueIsBusy,
  queueRoleDownload,
  roleQueueId,
} from '$lib/stores/downloadStore';
import {
  SETUP_CHAT_REPO,
  formatModelSize,
  formatTotal,
  missingBytes,
  neededRoles,
  offeredOptions,
  queueSetup,
  recommendedOption,
  setupLadder,
} from './firstRun';

const MEMORY_BYTES = 133_093_490 + 711_396;

function status(
  role: ModelRoleStatus['role'],
  files: { exists: boolean; expected_bytes?: number | null }[]
): ModelRoleStatus {
  return {
    role,
    display_name: role,
    installed: files.every((file) => file.exists),
    files: files.map((file, index) => ({
      filename: `file${index}`,
      path: `/models/${role}/file${index}`,
      size_bytes: 0,
      url: `https://example.com/${role}/${index}`,
      ...file,
    })),
  } as ModelRoleStatus;
}

function option(overrides: Partial<ChatModelOption>): ChatModelOption {
  return {
    label: 'Q4_K_M',
    path: 'model-Q4_K_M.gguf',
    url: 'https://example.com/model-Q4_K_M.gguf',
    sha256: null,
    total_bytes: 16 * 1024 ** 3,
    file_count: 1,
    installed: false,
    recommended: false,
    authored: false,
    hidden_reason: null,
    heavily_compressed: false,
    fit: { verdict: 'fits' },
    ...overrides,
  } as ChatModelOption;
}

function browse(options: ChatModelOption[], fallback: ChatModelBrowse | null = null): ChatModelBrowse {
  return {
    repo: 'org/big',
    display_name: 'Org — Big',
    options,
    projector: null,
    draft: null,
    fallback,
  } as ChatModelBrowse;
}

describe('what is missing, and how big it is', () => {
  it('lists only the roles that are not installed, small one first', () => {
    const statuses = [
      status('clip', [{ exists: false, expected_bytes: 400 }, { exists: false, expected_bytes: 700 }]),
      status('text_embedding', [{ exists: false, expected_bytes: 100 }, { exists: false, expected_bytes: 1 }]),
      status('vlm', [{ exists: false, expected_bytes: 9 }]),
    ];
    expect(neededRoles(statuses).map((role) => [role.role, role.bytes])).toEqual([
      ['text_embedding', 101],
      ['clip', 1100],
    ]);
    statuses[1] = status('text_embedding', [{ exists: true }, { exists: true }]);
    expect(neededRoles(statuses).map((role) => role.role)).toEqual(['clip']);
    expect(neededRoles(statuses, ['text_embedding'])).toEqual([]);
  });

  it('counts only the files still to download', () => {
    expect(missingBytes(status('clip', [{ exists: true, expected_bytes: 400 }, { exists: false, expected_bytes: 700 }]))).toBe(700);
  });

  it('a custom URL has no known size, and says so', () => {
    const custom = status('text_embedding', [{ exists: false, expected_bytes: null }, { exists: false, expected_bytes: 5 }]);
    expect(missingBytes(custom)).toBeNull();
    expect(formatModelSize(null)).toBe('size unknown');
    expect(formatTotal([null])).toBe('size unknown');
    expect(formatTotal([null, 2 * 1024 ** 3])).toBe('2.0 GB + unknown');
  });

  it('shows sizes in the units the Model Manager and the progress bar use', () => {
    expect(formatModelSize(MEMORY_BYTES)).toBe('128 MB');
    expect(formatModelSize(1_179_688_981)).toBe('1.1 GB');
    expect(formatTotal([MEMORY_BYTES, 1_179_688_981, 16 * 1024 ** 3])).toBe('17.2 GB');
  });
});

describe('the chat model offered', () => {
  it('leads with the smaller sibling when the repo has nothing for this machine', () => {
    const small = browse([option({ path: 'small.gguf', recommended: true })]);
    const big = browse([option({ fit: { verdict: 'wont_fit' } as ChatModelOption['fit'] })], small);
    expect(setupLadder(big)).toBe(small);
    expect(setupLadder(small)).toBe(small);
    expect(recommendedOption(setupLadder(big))?.path).toBe('small.gguf');
  });

  it('offers sizes that fit or are installed, and none that cannot run', () => {
    const ladder = browse([
      option({ path: 'a.gguf' }),
      option({ path: 'b.gguf', fit: { verdict: 'wont_fit' } as ChatModelOption['fit'] }),
      option({ path: 'c.gguf', fit: { verdict: 'wont_fit' } as ChatModelOption['fit'], installed: true }),
      option({ path: 'd.gguf', hidden_reason: 'known_failure' as ChatModelOption['hidden_reason'] }),
    ]);
    expect(offeredOptions(ladder).map((o) => o.path)).toEqual(['a.gguf', 'c.gguf']);
    expect(recommendedOption(ladder)).toBeNull();
  });

  it('is the family every sample story names', () => {
    const stories = join(process.cwd(), 'stories');
    const named: Record<string, string> = {};
    for (const folder of readdirSync(stories).filter((name) => name.startsWith('_'))) {
      const main = join(stories, folder, `${folder}.ink`);
      const match = /^VAR _llm_url = "([^"]+)"/m.exec(readFileSync(main, 'utf8'));
      if (match) named[folder] = match[1];
    }
    expect(Object.keys(named).length).toBeGreaterThan(0);
    for (const [folder, url] of Object.entries(named)) {
      expect(url, folder).toBe(`huggingface.co/${SETUP_CHAT_REPO}`);
    }
  });
});

describe('the one download queue', () => {
  beforeEach(() => downloadQueue.set([]));

  it('queues the small models first, then the chat model as the default-to-be', () => {
    const roles = neededRoles([
      status('clip', [{ exists: false, expected_bytes: 700 }]),
      status('text_embedding', [{ exists: false, expected_bytes: 100 }]),
    ]);
    const chosen = option({ path: 'models/model-Q4_K_M.gguf', recommended: true });
    queueSetup(roles, { ladder: browse([chosen]), option: chosen });
    const queue = get(downloadQueue);
    expect(queue.map((entry) => entry.id)).toEqual(['role:text_embedding', 'role:clip', 'model-Q4_K_M.gguf']);
    expect(queue.map((entry) => entry.role ?? null)).toEqual(['text_embedding', 'clip', null]);
    expect(queue[0].files).toEqual([]);
    expect(queue[2].adoptAsDefault).toBe(true);
    expect(queue.every((entry) => entry.state === 'pending')).toBe(true);
  });

  it('queues nothing for an unticked line or an installed chat model', () => {
    const chosen = option({ installed: true });
    queueSetup([], { ladder: browse([chosen]), option: chosen });
    queueSetup([], null);
    expect(get(downloadQueue)).toEqual([]);
  });

  it('does not double a role that is waiting, and retries one that failed', () => {
    queueRoleDownload('text_embedding', 'Memory search', 100);
    queueRoleDownload('text_embedding', 'Memory search', 100);
    expect(get(downloadQueue)).toHaveLength(1);
    downloadQueue.update((queue) => queue.map((entry) => ({ ...entry, state: 'failed' as const, error: 'offline' })));
    // A failed download is not "busy": Play is never held up by it.
    expect(queueIsBusy()).toBe(false);
    queueRoleDownload('text_embedding', 'Memory search', 100);
    expect(get(downloadQueue).map((entry) => [entry.state, entry.error])).toEqual([['pending', undefined]]);
    expect(queueIsBusy()).toBe(true);
  });

  it('matches an interrupted role download to its queue entry only', () => {
    queueRoleDownload('clip', 'Image search', 0);
    const [entry] = get(downloadQueue);
    const saved = (role: 'clip' | 'text_embedding'): InterruptedDownload => ({
      id: 'x', label: role, filename: null, request: { kind: 'role', role },
    });
    expect(entry.id).toBe(roleQueueId('clip'));
    expect(matchesInterruptedDownload(entry, saved('clip'))).toBe(true);
    expect(matchesInterruptedDownload(entry, saved('text_embedding'))).toBe(false);
  });
});
