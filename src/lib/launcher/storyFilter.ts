// Launcher story filter (Played / Unplayed / All) — pure functions over the
// story index + `get_story_progress` rows, so the tab logic is unit-testable
// without mounting the route (same pattern as progress.ts).
//
// Sample stories are the ones whose folder starts with `_` (the showcase and
// the shipped shape samples). Most players don't want them in their list, so
// they appear only under All.

import type { StoryIndexEntry, StoryProgressEntry } from "$lib/bridge";

export type StoryFilter = "played" | "unplayed" | "all";

export const STORY_FILTERS: readonly { id: StoryFilter; label: string }[] = [
  { id: "played", label: "Played" },
  { id: "unplayed", label: "Unplayed" },
  { id: "all", label: "All" },
];

export const DEFAULT_STORY_FILTER: StoryFilter = "unplayed";

/** Settings value → filter; anything unknown falls back to the default. */
export function parseStoryFilter(value: string | null | undefined): StoryFilter {
  return value === "played" || value === "unplayed" || value === "all"
    ? value
    : DEFAULT_STORY_FILTER;
}

/** A shipped sample: the folder name starts with `_`. */
export function isSampleStory(id: string): boolean {
  return id.startsWith("_");
}

/** Started at least once, or has any save. */
export function hasBeenPlayed(progress: StoryProgressEntry | undefined | null): boolean {
  return !!progress && (progress.times_played > 0 || progress.save_count > 0);
}

function byTitle(a: StoryIndexEntry, b: StoryIndexEntry): number {
  return (a.title || a.id).localeCompare(b.title || b.id);
}

/**
 * The stories one tab shows, in display order:
 * - Played: your stories you've started, most recently played first.
 * - Unplayed: your stories you haven't started, by title.
 * - All: every story by title, with the samples grouped after yours.
 */
export function filterStories(
  stories: readonly StoryIndexEntry[],
  progressById: ReadonlyMap<string, StoryProgressEntry>,
  filter: StoryFilter
): StoryIndexEntry[] {
  if (filter === "all") {
    const own = stories.filter((s) => !isSampleStory(s.id)).sort(byTitle);
    const samples = stories.filter((s) => isSampleStory(s.id)).sort(byTitle);
    return [...own, ...samples];
  }
  const own = stories.filter((s) => !isSampleStory(s.id));
  if (filter === "unplayed") {
    return own.filter((s) => !hasBeenPlayed(progressById.get(s.id))).sort(byTitle);
  }
  const lastPlayed = (s: StoryIndexEntry) => progressById.get(s.id)?.last_played ?? "";
  return own
    .filter((s) => hasBeenPlayed(progressById.get(s.id)))
    .sort((a, b) => lastPlayed(b).localeCompare(lastPlayed(a)) || byTitle(a, b));
}

/** How many stories each tab would show (for the tab labels). */
export function storyFilterCounts(
  stories: readonly StoryIndexEntry[],
  progressById: ReadonlyMap<string, StoryProgressEntry>
): Record<StoryFilter, number> {
  let played = 0;
  let unplayed = 0;
  for (const s of stories) {
    if (isSampleStory(s.id)) continue;
    if (hasBeenPlayed(progressById.get(s.id))) played++;
    else unplayed++;
  }
  return { played, unplayed, all: stories.length };
}

/**
 * The tab to land on: the saved one, or All when that tab would be empty (a
 * first install has only samples, so Unplayed is blank). Not for a tab the
 * player clicks: an empty one then shows its own message.
 */
export function landingStoryFilter(
  saved: StoryFilter,
  stories: readonly StoryIndexEntry[],
  progressById: ReadonlyMap<string, StoryProgressEntry>
): StoryFilter {
  return storyFilterCounts(stories, progressById)[saved] > 0 ? saved : "all";
}
