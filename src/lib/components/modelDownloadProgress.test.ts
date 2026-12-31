import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import type { DownloadProgress } from '$lib/bridge';

let receiveProgress: (progress: DownloadProgress) => void;
vi.mock('$lib/bridge', () => ({
  isTauriRuntime: () => true,
  onDownloadProgress: async (callback: typeof receiveProgress) => {
    receiveProgress = callback;
    return () => {};
  },
  downloadAllRequired: async () => {},
  downloadModel: async () => {},
  cancelDownload: async () => {},
}));

import ModelDownloadDialog from './ModelDownloadDialog.svelte';
import { downloadDialogRequest, formatTransferredBytes } from '$lib/stores/downloadStore';

afterEach(() => {
  cleanup();
  downloadDialogRequest.set(null);
});

it('shows the final size in MB alongside live received bytes and independent percentage', async () => {
  downloadDialogRequest.set({ mode: 'all' });
  const ui = render(ModelDownloadDialog);
  await fireEvent.click(ui.getByRole('button', { name: /^Download$/ }));
  await waitFor(() => expect(receiveProgress).toBeTypeOf('function'));

  const progress: DownloadProgress = {
    model_id: 'ChatLlm', model_name: 'Chat', filename: 'model.gguf',
    file_index: 1, file_count: 1, bytes_total: 0,
    bytes_downloaded: 2_500_000_000, speed: 0,
    percent: 12.5, state: 'downloading', error: null,
  };
  receiveProgress(progress);
  await tick();
  expect(ui.getByText('12.5%')).toBeTruthy();
  expect(ui.container.querySelector<HTMLElement>('.progress-bar')?.style.width).toBe('12.5%');
  expect(ui.getByText(`${formatTransferredBytes(progress.bytes_downloaded)} transferred`)).toBeTruthy();
  expect(ui.getByText('— MB/s')).toBeTruthy();

  // Once the file size is known, keep both sides in MB even for large models.
  progress.bytes_total = 20 * 1024 ** 3;
  progress.speed = 90_000_000;
  receiveProgress({ ...progress });
  await tick();
  expect(ui.getByText(`${formatTransferredBytes(progress.bytes_downloaded)} / ${formatTransferredBytes(progress.bytes_total)}`)).toBeTruthy();
  expect(ui.getByText('12.5%')).toBeTruthy();
  expect(ui.getByTitle('Network download speed; cached data excluded').textContent).toContain('85.8 MB/s');

  // Network progress advances even while reconstruction percentage is unchanged.
  progress.bytes_downloaded += 5_000_000;
  receiveProgress({ ...progress });
  await tick();
  expect(ui.getByText('12.5%')).toBeTruthy();
  expect(ui.getByText(`${formatTransferredBytes(progress.bytes_downloaded)} / ${formatTransferredBytes(progress.bytes_total)}`)).toBeTruthy();

  // Cached bytes can still advance while no network speed is available.
  receiveProgress({ ...progress, bytes_downloaded: progress.bytes_downloaded + 500_000_000, speed: 0 });
  await tick();
  expect(ui.getByText('— MB/s')).toBeTruthy();

  // Neither byte counts nor 100% may finish the UI before the backend does.
  receiveProgress({ ...progress, percent: 100 });
  await tick();
  expect(ui.getByText('100.0%')).toBeTruthy();
  expect(ui.queryByText('All files downloaded successfully.')).toBeNull();
  receiveProgress({ ...progress, percent: 25, state: 'verifying', speed: 90_000_000 });
  await tick();
  expect(ui.getByText('Verifying… 25.0%')).toBeTruthy();
  expect(ui.getByText('— MB/s')).toBeTruthy();
  expect(ui.getByTitle('Verified data / final model size')).toBeTruthy();
  expect(ui.queryByText('All files downloaded successfully.')).toBeNull();
  receiveProgress({ ...progress, percent: 100, state: 'complete' });
  await tick();
  expect(ui.getByText('All files downloaded successfully.')).toBeTruthy();
});
