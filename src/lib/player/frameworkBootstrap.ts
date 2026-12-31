// Framework bootstrap helpers for StoryPlayer (SPLIT-P3).
// Currently owns CLIP init; the timer/metronome/pacing/QTE manager
// init + teardown migrates here in the P5 split phase, once the text-reveal
// engine exposes isBusy() for the idle probes.

import { getClipStatus, loadClipModel, buildMediaIndex, type ClipStatus } from "$lib/bridge";
import { addLogEntry } from "$lib/stores/transparencyStore";

let clipLoadInFlight: Promise<ClipStatus> | null = null;

/**
 * Load the image-search model unless it is already loaded, sharing one load
 * between callers. The launcher starts it when the player opens a story or
 * presses Play, and the story load then joins that same load instead of
 * starting a second one (the Rust command does not guard against that: two
 * calls would each load the 1 GB model). Rejects when the model is not
 * installed.
 */
export function ensureClipModelLoaded(): Promise<ClipStatus> {
  if (clipLoadInFlight) return clipLoadInFlight;
  const load = (async () => {
    const status = await getClipStatus();
    return status.loaded ? status : await loadClipModel();
  })();
  clipLoadInFlight = load;
  const clear = () => {
    if (clipLoadInFlight === load) clipLoadInFlight = null;
  };
  load.then(clear, clear);
  return load;
}

/**
 * Initialize CLIP search: load model (if available) and build index for story media.
 * Non-blocking — story continues to work without CLIP.
 */
export async function initClipSearch(storyPath: string, characterPaths?: string[]): Promise<void> {
  // Already loaded from a previous story, loading since the launcher asked,
  // or loaded here from the default model directory.
  let status: ClipStatus;
  try {
    status = await ensureClipModelLoaded();
  } catch {
    // Model not installed — that's fine, CLIP search just won't be available
    return;
  }

  if (!status.loaded) return;

  // Build/load index for this story's media + character folders
  addLogEntry({
    timestamp: new Date().toISOString(),
    category: 'media',
    severity: 'safe',
    source: 'clip_init',
    message: `Indexing story ${storyPath} + ${characterPaths?.length ?? 0} character folders`,
    details: { storyPath, characterPaths },
  });
  // Returns once the rows already on disk are loaded; any photos still
  // missing a vector embed in the background (CPU), batch by batch, and
  // search sees them as they land. The story does not wait for that.
  const indexStatus = await buildMediaIndex(storyPath, characterPaths);
  console.log(`[CLIP] ${indexStatus.total_images} images searchable from ${indexStatus.folders_indexed} folders; ${indexStatus.new_images} embedding in the background`);
  addLogEntry({
    timestamp: new Date().toISOString(),
    category: 'media',
    severity: 'safe',
    source: 'clip_init',
    message: indexStatus.build_running
      ? `CLIP ready: ${indexStatus.total_images} images searchable now, ${indexStatus.new_images} indexing in the background`
      : `CLIP ready: ${indexStatus.total_images} images indexed`,
  });
}
