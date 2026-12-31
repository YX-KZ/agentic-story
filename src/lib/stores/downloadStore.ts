/**
 * Download system stores
 *
 * Tracks model download progress and manages download dialog requests.
 */

import { get, writable } from 'svelte/store';
import type { ChatModelOption, CompanionOption, DownloadProgress, InterruptedDownload, ModelRole } from '$lib/bridge';

/** Current download progress (updated via Tauri events). */
export const downloadProgress = writable<DownloadProgress | null>(null);

const transferredMbFormat = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** Keep active counters in MB: rounding to 0.1 GB hides ~100 MB of arrivals. */
export function formatTransferredBytes(bytes: number): string {
  return `${transferredMbFormat.format(bytes / (1024 * 1024))} MB`;
}

/** Live received count beside the known final model size, both in MB. */
export function formatDownloadSize(progress: Pick<DownloadProgress, 'bytes_downloaded' | 'bytes_total'>): string {
  const received = formatTransferredBytes(progress.bytes_downloaded);
  return progress.bytes_total > 0
    ? `${received} / ${formatTransferredBytes(progress.bytes_total)}`
    : `${received} transferred`;
}

/** Verification is disk I/O, so label its percentage and never show a stale rate. */
export function formatDownloadPercent(progress: Pick<DownloadProgress, 'state' | 'percent'>): string {
  if (progress.state === 'queued') return 'Resuming download…';
  const percent = `${progress.percent.toFixed(1)}%`;
  return progress.state === 'verifying' ? `Verifying… ${percent}` : percent;
}

export function downloadSizeTitle(progress: Pick<DownloadProgress, 'state'>): string {
  return progress.state === 'verifying' ? 'Verified data / final model size' : 'Transferred data / final model size';
}

/** Request to open the download dialog. */
export interface DownloadDialogConfig {
  /** 'single' to download one role, 'all' to download all missing. */
  mode: 'single' | 'all';
  /** Which role to download (only used when mode === 'single'). */
  role?: ModelRole;
}

/**
 * Set this store to open the download dialog.
 * Set to null to close it.
 */
export const downloadDialogRequest = writable<DownloadDialogConfig | null>(null);

/** A specific image-analysis tier to fetch and adopt (`browse_vlm_tiers`). */
export interface VlmTierRequest {
  role: "vlm";
  tier: string;
}

/**
 * Request the Model Manager overlay to start downloading a model role — or,
 * for image analysis, one size tier (the launcher's offer).
 * Set by preflight prompts, consumed by ModelManagerPanel after it opens.
 */
export const modelManagerDownloadRequest = writable<ModelRole | VlmTierRequest | null>(null);

/** A model waiting to be fetched, or being fetched now. */
export interface QueuedDownload {
  /** Stable key: the destination filename under models/. */
  id: string;
  /** What to call it in the queue list, e.g. "Unsloth — Qwen3.8 27B · Q4_K_M". */
  label: string;
  /** Files this entry needs, in order. Sharded models have several. Empty for
   *  a role entry: the backend knows a role's files. */
  files: { url: string; destination: string }[];
  /** A model role (image search, memory) fetched with `download_model`, so
   *  `models.yml`, installed-file skipping and hash checks all apply. */
  role?: ModelRole;
  /** Make this the default chat model when it lands, if none is set yet
   *  (the first-launch setup). Never replaces a default the player chose. */
  adoptAsDefault?: boolean;
  /** 0 = size unknown (a custom URL in `models.yml`). */
  totalBytes: number;
  /** Set once this becomes the app's chat model, so Play knows what to wait for. */
  becomesChatModel: boolean;
  /** Story that asked for it, so we can offer to launch when it lands. */
  storyId: string | null;
  state: 'pending' | 'active' | 'done' | 'failed';
  error?: string;
}

/**
 * Models queued for download, in the order they were asked for.
 *
 * A queue rather than a single slot because choosing a chat model naturally
 * comes with optional extras, and because someone who has just waited for a
 * 20 GB download should be able to line up the next one instead of babysitting
 * this one. Only one transfer runs at a time — parallel downloads of files
 * this size just make each other slower.
 */
export const downloadQueue = writable<QueuedDownload[]>([]);

/** Request from the story dialog: fetch this model, and optionally its extras. */
export interface ChatModelDownloadRequest {
  repo: string;
  displayName: string;
  option: ChatModelOption;
  projector: CompanionOption | null;
  draft: CompanionOption | null;
  storyId: string | null;
  /** See `QueuedDownload.adoptAsDefault`. */
  adoptAsDefault?: boolean;
}

/**
 * Put a chosen chat model on the queue and hand off to the Model Manager.
 *
 * An MTP head the backend recommends (NVIDIA) is queued right behind it. The
 * other extras are NOT queued here — they are offered on the Manager page,
 * where their sizes sit next to everything else already waiting.
 */
export function queueModelDownload(request: ChatModelDownloadRequest): void {
  const filename = request.option.path.split('/').pop() ?? request.option.path;
  const entry: QueuedDownload = {
    id: filename,
    label: `${request.displayName} · ${request.option.label}`,
    files: [{ url: request.option.url, destination: filename }],
    totalBytes: request.option.total_bytes,
    adoptAsDefault: request.adoptAsDefault,
    becomesChatModel: true,
    storyId: request.storyId,
    state: 'pending',
  };
  downloadQueue.update((queue) =>
    // A fresh Download choice retries a stopped/failed entry. Active/pending
    // work remains deduplicated; finished files may have since been deleted.
    queue.some((q) => q.id === entry.id)
      ? queue.map((q) => q.id === entry.id && (q.state === 'failed' || q.state === 'done') ? entry : q)
      : [...queue, entry]
  );
  if (request.draft?.recommended && !request.draft.installed) {
    queueCompanionDownload(request.draft, `${request.displayName} · Speedup model`);
  }
  pendingChatModelDownload.set(request);
}

/** The chat-model request the Model Manager should show extras for. */
export const pendingChatModelDownload = writable<ChatModelDownloadRequest | null>(null);

/** Match source AND destination, never just a filename shared by two repos. */
export function matchesInterruptedDownload(entry: QueuedDownload, saved: InterruptedDownload): boolean {
  const request = saved.request;
  if (request.kind === 'chat') {
    return entry.files.length === request.files.length && entry.files.every((file, index) =>
      file.url === request.files[index][0] && file.destination === request.files[index][1]);
  }
  if (request.kind === 'story') {
    return entry.files.length === 1 && entry.files[0].url === request.url
      && entry.files[0].destination === saved.filename;
  }
  if (request.kind === 'role') {
    return entry.role === request.role;
  }
  return false;
}

/** Queue id of a role entry. Never a filename, so it can't collide with one. */
export function roleQueueId(role: ModelRole): string {
  return `role:${role}`;
}

/**
 * Queue a model role (image search, memory search) behind whatever is
 * already waiting. The Model Manager's runner fetches it with
 * `download_model`. A stopped or failed entry is retried; one that is waiting
 * or running is left alone.
 */
export function queueRoleDownload(role: ModelRole, label: string, totalBytes: number): void {
  const entry: QueuedDownload = {
    id: roleQueueId(role),
    label,
    files: [],
    role,
    totalBytes,
    becomesChatModel: false,
    storyId: null,
    state: 'pending',
  };
  downloadQueue.update((queue) =>
    queue.some((q) => q.id === entry.id)
      ? queue.map((q) => q.id === entry.id && (q.state === 'failed' || q.state === 'done') ? entry : q)
      : [...queue, entry]
  );
}

/** Set to open the first-launch setup screen again (from the Model Manager). */
export const setupScreenRequest = writable(false);

/** The setup screen is on screen. Other launch-time prompts wait their turn. */
export const setupScreenOpen = writable(false);

/**
 * The "models this story needs" question was answered with "Play anyway".
 * Kept for the session only, so it is asked once and not at every Play.
 */
export const neededModelsDismissed = writable(false);

/** Queue one of the optional extras alongside the model already queued. */
export function queueCompanionDownload(companion: CompanionOption, label: string): void {
  downloadQueue.update((queue) =>
    queue.some((q) => q.id === companion.destination)
      ? queue
      : [
          ...queue,
          {
            id: companion.destination,
            label,
            files: [{ url: companion.url, destination: companion.destination }],
            totalBytes: companion.total_bytes,
            becomesChatModel: false,
            storyId: null,
            state: 'pending' as const,
          },
        ]
  );
}

export function removeFromQueue(id: string): void {
  downloadQueue.update((queue) => queue.filter((entry) => entry.id !== id));
}

/** True while anything is still waiting or in flight. */
export function queueIsBusy(retryId?: string): boolean {
  const queue = get(downloadQueue);
  // Paused extras must not block a fresh request for the model that stopped.
  if (retryId && queue.some((entry) => entry.id === retryId && entry.state === 'failed')
      && !queue.some((entry) => entry.state === 'active')) return false;
  return queue.some((entry) => entry.state === 'pending' || entry.state === 'active');
}

/**
 * Check if an error string is a "model missing" error from the backend.
 * Format: "MODEL_MISSING:role_name:human message"
 *
 * If it is, opens the download dialog for that role and returns true.
 * Otherwise returns false (caller should handle the error normally).
 */
export function handleModelMissingError(errorMsg: string): boolean {
  if (!errorMsg.startsWith('MODEL_MISSING:')) return false;

  const parts = errorMsg.split(':');
  if (parts.length < 3) return false;

  const role = parts[1] as ModelRole;
  downloadDialogRequest.set({ mode: 'single', role });
  return true;
}
