import { render, screen, cleanup } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { tick } from 'svelte';
import IndexingBar from './IndexingBar.svelte';
import { analysisProgress, clipIndexProgress } from '$lib/stores/transparencyStore';

const idle = { running: false, current: 0, total: 0, currentFile: '' };
const clipIdle = { ...idle, folder: '' };

afterEach(() => {
  cleanup();
  analysisProgress.set(idle);
  clipIndexProgress.set(clipIdle);
});

describe('IndexingBar', () => {
  it('is absent while nothing is indexing', () => {
    analysisProgress.set(idle);
    clipIndexProgress.set(clipIdle);
    render(IndexingBar);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('labels the VLM load phase before any counts arrive', () => {
    analysisProgress.set({ running: true, current: 0, total: 0, currentFile: '' });
    render(IndexingBar);
    expect(screen.getByRole('progressbar').textContent).toContain('Describing images');
  });

  it('fills left to right with an inverted label over the filled part', async () => {
    analysisProgress.set({ running: true, current: 1, total: 4, currentFile: 'stories/x/media/a.jpg' });
    const { container } = render(IndexingBar);
    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('1');
    expect(bar.getAttribute('title')).toBe('Describing a.jpg');
    const filled = container.querySelector<HTMLElement>('.filled')!;
    expect(filled.textContent).toBe('Describing images 1 / 4');
    expect(filled.style.clipPath).toBe('inset(0 75% 0 0)');

    analysisProgress.set({ running: true, current: 4, total: 4, currentFile: '' });
    await tick();
    expect(filled.style.clipPath).toBe('inset(0 0% 0 0)');
  });

  it('shows the CLIP strip on its own while a story indexes in the background', () => {
    clipIndexProgress.set({ running: true, current: 160, total: 917, currentFile: 'DSC00177.jpg', folder: '/c/sarah' });
    render(IndexingBar);
    const bars = screen.getAllByRole('progressbar');
    expect(bars).toHaveLength(1);
    expect(bars[0].textContent).toContain('Indexing images 160 / 917');
    expect(bars[0].getAttribute('title')).toBe('Indexing DSC00177.jpg');
  });

  it('stacks both strips when CLIP indexing and VLM describing run together', () => {
    clipIndexProgress.set({ running: true, current: 2, total: 10, currentFile: 'a.jpg', folder: '/c/sarah' });
    analysisProgress.set({ running: true, current: 5, total: 50, currentFile: 'b.jpg' });
    render(IndexingBar);
    const bars = screen.getAllByRole('progressbar');
    expect(bars.map((b) => b.getAttribute('aria-label'))).toEqual(['Indexing images', 'Describing images']);
    expect(bars[0].style.top).toContain('0');
    expect(bars[1].style.top).toContain('1');
  });
});
