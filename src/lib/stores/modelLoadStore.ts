import { derived, writable } from 'svelte/store';
import { getModelLoadStatus, isTauriRuntime, onModelLoadProgress, type ModelLoadProgress } from '$lib/bridge';
import type { UnlistenFn } from '@tauri-apps/api/event';

export const activeModelLoad = writable<ModelLoadProgress | null>(null);

/** The load the blocking dialog covers — background loads (image indexing,
 *  a story's model loaded ahead of Play) report elsewhere, and a quiet load
 *  is the story launch, which the story loading screen reports. */
export const blockingModelLoad = derived(activeModelLoad, (load) =>
  load?.background || load?.quiet ? null : load
);

/** A load in flight that the blocking dialog does NOT cover. The story
 *  loading screen offers Cancel for it, since nothing else does. */
export const unattendedModelLoad = derived(activeModelLoad, (load) =>
  load && (load.background || load.quiet) ? load : null
);

export function modelLoadLabel(progress: ModelLoadProgress): string {
  if (progress.phase === 'loading') return `Loading ${progress.modelName}`;
  if (progress.phase === 'verifying') return 'Checking the model';
  return 'Starting the AI engine';
}

let unlisten: UnlistenFn | null = null;
let generation = 0;

export async function initModelLoads(): Promise<void> {
  if (!isTauriRuntime() || unlisten) return;
  const ownGeneration = ++generation;
  let events = 0;
  const stop = await onModelLoadProgress((progress) => {
    if (generation !== ownGeneration) return;
    events++;
    activeModelLoad.update((current) => {
      if (progress.phase === 'finished' || progress.phase === 'cancelled') {
        return current?.loadId === progress.loadId ? null : current;
      }
      return progress;
    });
  });
  if (generation !== ownGeneration) { stop(); return; }
  unlisten = stop;
  const beforeRead = events;
  const current = await getModelLoadStatus();
  // Catch dev auto-loads started before the webview subscribed, without
  // allowing a stale snapshot to resurrect an already-finished load.
  if (generation === ownGeneration && events === beforeRead) activeModelLoad.set(current);
}

export function stopModelLoads(): void {
  generation++;
  unlisten?.();
  unlisten = null;
  activeModelLoad.set(null);
}
