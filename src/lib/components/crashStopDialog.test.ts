import { render, screen, fireEvent, cleanup } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CrashStopDialog from './CrashStopDialog.svelte';
import type { LastStop } from '$lib/bridge';

afterEach(() => cleanup());

const stop = (crumbs: LastStop['crumbs'], unreadable = false): LastStop => ({ crumbs, unreadable });

describe('CrashStopDialog', () => {
  it('pre-selects every skippable file and reports a story compile as not skippable', async () => {
    const onSkip = vi.fn(async (_paths: string[]) => {});
    render(CrashStopDialog, {
      stop: stop([
        { kind: 'decode', path: '/photos/bad.jpg', started_at: 1 },
        { kind: 'model_load', path: '/models/m.gguf', started_at: 1 },
        { kind: 'story_compile', path: '/stories/x', started_at: 1 },
      ]),
      onSkip,
      onKeep: () => {},
    });

    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(2); // the compile has no checkbox
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect(screen.getByText(/can't be skipped/)).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Skip 2 files' }));
    expect(onSkip).toHaveBeenCalledWith(['/photos/bad.jpg', '/models/m.gguf']);
  });

  it('skips only the files left checked', async () => {
    const onSkip = vi.fn(async (_paths: string[]) => {});
    render(CrashStopDialog, {
      stop: stop([
        { kind: 'decode', path: '/photos/a.jpg', started_at: 1 },
        { kind: 'decode', path: '/photos/b.jpg', started_at: 1 },
      ]),
      onSkip,
      onKeep: () => {},
    });
    const [first] = screen.getAllByRole('checkbox');
    await fireEvent.click(first);
    await fireEvent.click(screen.getByRole('button', { name: 'Skip 1 file' }));
    expect(onSkip).toHaveBeenCalledWith(['/photos/b.jpg']);
  });

  it('keeps everything on Keep them', async () => {
    const onKeep = vi.fn();
    const onSkip = vi.fn();
    render(CrashStopDialog, {
      stop: stop([{ kind: 'decode', path: '/photos/a.jpg', started_at: 1 }]),
      onSkip,
      onKeep,
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Keep them' }));
    expect(onKeep).toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();
  });

  it('explains an unreadable breadcrumb with nothing to skip', async () => {
    const onKeep = vi.fn();
    render(CrashStopDialog, { stop: stop([], true), onSkip: vi.fn(), onKeep });
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByText(/file is unknown/)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(onKeep).toHaveBeenCalled();
  });
});
