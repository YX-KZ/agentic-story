// Launcher progress helpers (character library phase 4) — pure functions
// over `get_story_progress` rows so the badge/Continue logic is unit-testable
// without mounting the route.

import type { StoryProgressEntry } from "$lib/bridge";

export type StoryBadge = { kind: "completed" | "in_progress" | "new"; label: string } | null;

/**
 * The ONE status badge a story row shows (simple-first launcher):
 * completed beats in-progress beats never-played; a story that was played
 * but neither finished nor left mid-run shows nothing.
 */
export function storyBadge(progress: StoryProgressEntry | undefined | null): StoryBadge {
  if (!progress) return { kind: "new", label: "New" };
  if (progress.times_completed > 0) return { kind: "completed", label: "✓ Completed" };
  if (progress.autosave) return { kind: "in_progress", label: "In progress" };
  if (progress.times_played === 0) return { kind: "new", label: "New" };
  return null;
}

/** The newest resumable run across all stories — drives the Continue card. */
export function newestInProgress(
  entries: StoryProgressEntry[]
): StoryProgressEntry | null {
  let best: StoryProgressEntry | null = null;
  for (const entry of entries) {
    if (!entry.autosave) continue;
    if (!best || entry.autosave.created_at > best.autosave!.created_at) {
      best = entry;
    }
  }
  return best;
}

/** Compact "2h ago" style label; falls back to the date for old saves. */
export function relativeTimeLabel(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const seconds = Math.floor((now.getTime() - then.getTime()) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return then.toLocaleDateString();
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return then.toLocaleDateString();
}
