/**
 * Video loop decision logic.
 *
 * Pulled out of StoryPlayer so it can be unit-tested in isolation (the playback
 * handlers that call it depend on a live <video> element and component state).
 *
 * `# media_loop:` accepts:
 *   - `true`  → loop forever (infinite)
 *   - integer → play that many times TOTAL, then stop
 *   - false   → play once (no loop)
 *
 * `videoLoopMode` holds the parsed value (`true` | number | `false`).
 * `videoLoopCount` counts how many times we have replayed so far (starts at 0).
 *
 * A counted loop of N means N total plays = 1 initial play + (N - 1) replays, so
 * we keep replaying while `videoLoopCount < videoLoopMode - 1`. The same rule
 * drives both the segment loop (rewind at `media_end`) and the whole-file loop
 * (replay on the native `ended` event), so they stay consistent.
 */
export function shouldLoopVideo(
  videoLoopMode: boolean | number,
  videoLoopCount: number,
): boolean {
  if (videoLoopMode === true) return true; // infinite
  if (typeof videoLoopMode === "number") {
    return videoLoopCount < videoLoopMode - 1;
  }
  return false; // false / play once
}
