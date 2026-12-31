/**
 * Transparency Store
 *
 * Manages the transparency pane state including log entries and privacy lights.
 * Listens to Tauri events from the Rust backend for real-time updates.
 */

import { writable, derived, get } from 'svelte/store';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

// Pane visibility state (exported so layout can react to it)
export const transparencyPaneVisible = writable<boolean>(false);

// Toggle pane visibility
export function toggleTransparencyPane(): void {
  transparencyPaneVisible.update((v) => !v);
}

// Log entry tags. Rust emits a subset; frontend systems add the rest.
export type Category =
  | 'llm'
  | 'disk_read'
  | 'disk_write'
  | 'network'
  | 'ink'
  | 'system'
  | 'scoring'
  | 'timer'
  | 'metronome'
  | 'qte'
  | 'audio'
  | 'memory'
  | 'media'
  | 'hud'
  | 'pacing'
  | 'speech';

// Emitter diagnostic levels (matches Rust Severity enum). Display colors are
// privacy impact, computed by entryPrivacySeverity, not diagnostic severity.
export type Severity = 'safe' | 'info' | 'warning';
export type PrivacyLight = 'network' | 'disk' | 'external_inference';

// A single transparency log entry (matches Rust TransparencyLogEntry struct)
export interface TransparencyLogEntry {
  timestamp: string;
  category: Category;
  severity: Severity;
  source: string;
  message: string;
  // Optional: many log calls carry no structured details. Kept nullable so
  // existing explicit-null call sites stay valid.
  details?: Record<string, unknown> | null;
}

// Traffic light state for the three privacy-impacting categories.
export type TrafficLightState = Record<PrivacyLight, Severity>;

// Maximum number of log entries to keep (ring buffer)
const MAX_LOG_ENTRIES = 500;

// Event name from Rust backend
const TRANSPARENCY_LOG_EVENT = 'transparency://log';

// Store for log entries (ring buffer, newest first when displayed)
export const transparencyLogs = writable<TransparencyLogEntry[]>([]);

function createSafeTrafficLights(): TrafficLightState {
  return {
    network: 'safe',
    disk: 'safe',
    external_inference: 'safe',
  };
}

export const privacyLightOrder: PrivacyLight[] = ['network', 'disk', 'external_inference'];

// Store for traffic light states (highest severity seen per privacy category)
export const trafficLights = writable<TrafficLightState>(createSafeTrafficLights());

// Analysis progress state (for progress bar)
export interface AnalysisProgressState {
  running: boolean;
  current: number;
  total: number;
  currentFile: string;
}

export const analysisProgress = writable<AnalysisProgressState>({
  running: false,
  current: 0,
  total: 0,
  currentFile: '',
});

/**
 * Background CLIP indexing ("Indexing images"): runs at story open on the
 * CPU, one event per batch landed on disk. Separate from `analysisProgress`
 * (the VLM "Describing images" pass) — two pipelines, two bars.
 */
export interface ClipIndexProgressState {
  running: boolean;
  current: number;
  total: number;
  currentFile: string;
  folder: string;
}

export const clipIndexProgress = writable<ClipIndexProgressState>({
  running: false,
  current: 0,
  total: 0,
  currentFile: '',
  folder: '',
});

// Derived store for whether any traffic light is warning
export const hasWarning = derived(trafficLights, ($lights) =>
  Object.values($lights).some((severity) => severity === 'warning')
);

// Derived store for whether any traffic light is info or warning
export const hasActivity = derived(trafficLights, ($lights) =>
  Object.values($lights).some((severity) => severity !== 'safe')
);

// Get the worst (highest priority) severity
function worstSeverity(a: Severity, b: Severity): Severity {
  const priority: Record<Severity, number> = { safe: 0, info: 1, warning: 2 };
  return priority[a] >= priority[b] ? a : b;
}

function detailsValue(entry: TransparencyLogEntry, key: string): unknown {
  return entry.details && typeof entry.details === 'object' ? entry.details[key] : undefined;
}

function stringDetail(entry: TransparencyLogEntry, keys: string[]): string {
  for (const key of keys) {
    const value = detailsValue(entry, key);
    if (typeof value === 'string') return value.toLowerCase();
  }
  return '';
}

function endpointLocation(entry: TransparencyLogEntry): 'local' | 'remote' | undefined {
  let location: 'local' | undefined;
  for (const key of ['url', 'endpoint', 'remote_endpoint', 'host']) {
    const value = detailsValue(entry, key);
    if (typeof value !== 'string' || !value.trim()) continue;
    try {
      const url = new URL(value.includes('://') ? value : `http://${value}`);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
      const host = url.hostname.toLowerCase().replace(/\.$/, '');
      if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' ||
          /^127\.\d+\.\d+\.\d+$/.test(host)) {
        location = 'local';
      } else {
        return 'remote';
      }
    } catch {
      // A missing/invalid endpoint does not prove that an operation was local.
    }
  }
  return location;
}

// The app makes no ComfyUI or cloud-provider calls today. The names below are
// a safety net: if such a call is ever added, the privacy light already warns.
function isExternalInference(entry: TransparencyLogEntry): boolean {
  // A local ComfyUI/compatible API remains private regardless of provider name.
  if (endpointLocation(entry) === 'local') return false;
  if (detailsValue(entry, 'external_inference') === true) return true;
  if (detailsValue(entry, 'remote_inference') === true) return true;
  // A custom hosted llama.cpp endpoint is external too. A plain `url` can
  // instead be a model-download reference on an otherwise local LLM row.
  if (entry.category === 'llm' && ['endpoint', 'remote_endpoint', 'host'].some((key) =>
    endpointLocation({ ...entry, details: { [key]: detailsValue(entry, key) } }) === 'remote'
  )) return true;

  const mode = stringDetail(entry, ['inference_mode', 'mode']);
  if (mode === 'remote' || mode === 'external') return true;

  const provider = stringDetail(entry, ['provider', 'model_provider', 'remote_provider']);
  if (/(openai|anthropic|comfyui|replicate|fal|stability|runpod|together|fireworks)/.test(provider)) {
    return true;
  }

  const endpoint = stringDetail(entry, ['endpoint', 'remote_endpoint', 'url']);
  return /(api\.openai\.com|api\.anthropic\.com|comfyui|replicate\.com|fal\.ai|runpod|together\.ai|fireworks\.ai)/.test(endpoint);
}

export function lightLabel(light: PrivacyLight): string {
  return light === 'external_inference' ? 'External Inference' : light[0].toUpperCase() + light.slice(1);
}

export function categoryLabel(category: Category): string {
  const labels: Record<Category, string> = {
    llm: 'LLM',
    disk_read: 'Disk',
    disk_write: 'Disk',
    network: 'Net',
    ink: 'Ink',
    system: 'Sys',
    scoring: 'Score',
    timer: 'Timer',
    metronome: 'Metro',
    qte: 'QTE',
    audio: 'Audio',
    memory: 'Mem',
    media: 'Media',
    hud: 'HUD',
    pacing: 'Pace',
    speech: 'Voice',
  };
  return labels[category] || category;
}

/**
 * Memory files (.mv2 stores + .embeddings.bin sidecars) are LOCAL-ONLY,
 * FOREVER: read only by this program, never transmitted. The app can't
 * upload files today, but a future game.js could try — any network entry
 * that references one is treated as a red-lamp privacy violation.
 */
function referencesMemoryFile(entry: TransparencyLogEntry): boolean {
  const haystack = `${entry.message} ${JSON.stringify(entry.details ?? {})}`.toLowerCase();
  return haystack.includes('.mv2') || haystack.includes('.embeddings.bin');
}

export function entryPrivacyLights(entry: TransparencyLogEntry): PrivacyLight[] {
  const lights = new Set<PrivacyLight>();

  if (entry.category === 'network') {
    lights.add('network');
    // Memory stores on the wire = privacy violation (see referencesMemoryFile).
    if (referencesMemoryFile(entry)) {
      lights.add('disk');
    }
  }

  if (entry.category === 'disk_read' || entry.category === 'disk_write') {
    lights.add('disk');
  }
  if (detailsValue(entry, 'disk_access') || detailsValue(entry, 'disk_operation')) {
    lights.add('disk');
  }
  if (detailsValue(entry, 'private_data_sent') === true || detailsValue(entry, 'model_data_sent') === true) {
    lights.add('network');
  }

  // Local disk activity declares its privacy impact separately from diagnostics.
  if (entry.category === 'memory') {
    const disk = stringDetail(entry, ['disk']);
    if (disk === 'read' || disk === 'write') {
      lights.add('disk');
    }
  }

  if ((entry.category === 'media' || entry.category === 'audio') && endpointLocation(entry) === 'remote') {
    lights.add('network');
  }

  if (isExternalInference(entry)) {
    lights.add('external_inference');
    lights.add('network');
  }

  return [...lights];
}

export function entryMatchesLight(entry: TransparencyLogEntry, light: PrivacyLight): boolean {
  return entryPrivacyLights(entry).includes(light);
}

/**
 * The ONE routine-deletion allowlist. Deletion is red by evidence-based
 * default; the sole exception is a save SLOT — `saves/<story>/<slot>.json`
 * with a slot name the backend's `validate_slot_name` would accept
 * (autosave, pre_rewind, slot_NN, checkpoint_<slug>). A slot is a bookmark,
 * not primary data, and its deletion is always intended behavior: the
 * user's ✕ on a slot row, or the autosave removed when a story completes.
 *
 * Deliberately NOT an emitter flag: the pane colors from evidence (the path
 * the deleting command attached), never from an emitter's own claim that a
 * deletion is fine — a "trusted" boolean would let any future command
 * green-wash destructive deletes by convention. Widening this policy means
 * editing THIS regex, in review, not adding a detail somewhere else.
 * Memory (.mv2), models, and story progress stay red even inside app data.
 */
const ROUTINE_SAVE_SLOT_DELETE_RE =
  /[\\/]saves[\\/][^\\/]+[\\/](?:autosave|pre_rewind|slot_\d{2}|checkpoint_[a-z0-9_]{1,40})\.json$/;

/**
 * Regenerable caches: deleting one costs a rebuild, never data — yellow, not
 * red (2026-10-04). Same evidence rule as the save-slot
 * allowlist: matched on the deleted file's PATH, never on an emitter flag.
 * Today only the retired image-search index (`<folder>/.clip_index.bin`),
 * removed once its vectors are carried over. Its replacement,
 * `image_vectors.bin`, is slow to make and is never deleted by the app.
 * Memory files (`.mv2`, `.mv2.idx`, `.embeddings.bin`) are deliberately NOT
 * here — they stay red. Widening this means editing THIS regex, in review.
 */
const REGENERABLE_CACHE_DELETE_RE = /[\\/]\.clip_index\.bin$/;

function isRegenerableCacheDeletion(entry: TransparencyLogEntry): boolean {
  const path = stringDetail(entry, ['path']);
  return path !== '' && REGENERABLE_CACHE_DELETE_RE.test(path);
}

function isRoutineSaveSlotDeletion(entry: TransparencyLogEntry): boolean {
  // stringDetail lowercases, which is harmless here: slot names are
  // lowercase by construction and the regex only inspects the path tail.
  const path = stringDetail(entry, ['path']);
  return path !== '' && ROUTINE_SAVE_SLOT_DELETE_RE.test(path);
}

/** One color contract for rows, filters, and session lights: ordinary local
 * activity is green; outside contact/access is yellow; exposure, unauthorized
 * access, and deletion are red — except the save-slot allowlist above, which
 * is matched on path evidence, never on emitter say-so.
 * Keep the original diagnostic severity in the log for inspection/export. */
export function entryPrivacySeverity(entry: TransparencyLogEntry): Severity {
  const diskAccess = stringDetail(entry, ['disk_access']);
  const isDelete = stringDetail(entry, ['disk_operation']) === 'delete';
  if (diskAccess === 'unauthorized') return 'warning';
  if (isDelete && isRegenerableCacheDeletion(entry)) return 'info';
  if (isDelete && !isRoutineSaveSlotDeletion(entry)) return 'warning';
  if (isExternalInference(entry)) return 'warning';
  const network = entryPrivacyLights(entry).includes('network');
  if (!network || endpointLocation(entry) === 'local') {
    return diskAccess === 'outside_intended' ? 'info' : 'safe';
  }
  if (referencesMemoryFile(entry) || detailsValue(entry, 'private_data_sent') === true ||
      detailsValue(entry, 'model_data_sent') === true) return 'warning';
  return 'info';
}

/** What the pane paints a row: the privacy color, raised to yellow for a media
 * row the emitter flagged as a warning (a file that can't be decoded or
 * described) — the user has something to act on. Privacy lights keep using
 * `entryPrivacySeverity`, so a skipped file never turns a disk/network lamp. */
export function entryDisplaySeverity(entry: TransparencyLogEntry): Severity {
  const privacy = entryPrivacySeverity(entry);
  if (entry.category === 'media' && entry.severity === 'warning') {
    return worstSeverity(privacy, 'info');
  }
  return privacy;
}

// Add a log entry to the store
export function addLogEntry(entry: TransparencyLogEntry): void {
  transparencyLogs.update((logs) => {
    const updated = [...logs, entry];
    // Keep only the last MAX_LOG_ENTRIES entries
    return updated.slice(-MAX_LOG_ENTRIES);
  });

  const affectedLights = entryPrivacyLights(entry);
  if (affectedLights.length > 0) {
    trafficLights.update((lights) => {
      const next = { ...lights };
      const lightSeverity = entryPrivacySeverity(entry);
      for (const light of affectedLights) {
        next[light] = worstSeverity(next[light], lightSeverity);
      }
      return next;
    });
  }
}

// Clear all log entries
export function clearLogs(): void {
  transparencyLogs.set([]);
}

// Reset traffic lights to safe
export function resetTrafficLights(): void {
  trafficLights.set(createSafeTrafficLights());
}

// Get logs filtered by category
export function getLogsByCategory(category: Category): TransparencyLogEntry[] {
  return get(transparencyLogs).filter((log) => log.category === category);
}

// Get logs filtered by displayed severity
export function getLogsBySeverity(severity: Severity): TransparencyLogEntry[] {
  return get(transparencyLogs).filter((log) => entryDisplaySeverity(log) === severity);
}

// Export logs as JSON string
export function exportLogs(): string {
  return JSON.stringify(get(transparencyLogs), null, 2);
}

// Unlisten function for cleanup
let unlistenFn: UnlistenFn | null = null;

/**
 * Initialize transparency event listener.
 * Call this once when the app starts (in +layout.svelte).
 */
export async function initTransparency(): Promise<void> {
  // Avoid double initialization
  if (unlistenFn) {
    return;
  }

  try {
    unlistenFn = await listen<TransparencyLogEntry>(TRANSPARENCY_LOG_EVENT, (event) => {
      addLogEntry(event.payload);
    });

    // Log that transparency system is active
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'system',
      severity: 'safe',
      source: 'transparency_store',
      message: 'Transparency system initialized',
      details: { max_entries: MAX_LOG_ENTRIES },
    });
  } catch (error) {
    console.error('Failed to initialize transparency listener:', error);
  }
}

/**
 * Stop listening to transparency events.
 * Call this when the app is being destroyed (cleanup).
 */
export async function stopTransparency(): Promise<void> {
  if (unlistenFn) {
    unlistenFn();
    unlistenFn = null;
  }
}
