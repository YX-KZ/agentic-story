/**
 * Active story memory store
 *
 * StoryPlayer publishes a handle here while a memory session is open, so the
 * Settings panel can clear the story currently being played along with the
 * others (a story that isn't open is cleared straight through the bridge). The `clear` callback lives in StoryPlayer (the authoritative owner of
 * story flow) so it can close the live session, delete the .mv2 files, and
 * reopen a fresh session without desyncing player state.
 */

import { writable } from 'svelte/store';

export interface ActiveStoryMemory {
  /** Folder name of the story being played. */
  storyId: string;
  /**
   * Close the live session, delete this story's memory files, and reopen a
   * fresh session. Resolves with the number of files removed.
   */
  clear: () => Promise<number>;
}

/** Set while a story memory session is open; null otherwise. */
export const activeStoryMemory = writable<ActiveStoryMemory | null>(null);
