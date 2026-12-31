import { describe, expect, it } from "vitest";
import { newestInProgress, relativeTimeLabel, storyBadge } from "./progress";
import type { SaveSlotMeta, StoryProgressEntry } from "$lib/bridge";

function meta(createdAt: string): SaveSlotMeta {
  return {
    slot: "autosave",
    character_ids: [],
    created_at: createdAt,
    playtime_seconds: 0,
    current_knot: null,
    model_name: null,
    size_bytes: 0,
    checkpoint_label: null,
  };
}

function entry(overrides: Partial<StoryProgressEntry>): StoryProgressEntry {
  return {
    story_id: "s",
    times_played: 0,
    times_completed: 0,
    last_played: null,
    autosave: null,
    save_count: 0,
    ...overrides,
  };
}

describe("storyBadge (the ONE tri-state badge)", () => {
  it("completed beats in-progress beats new", () => {
    expect(storyBadge(entry({ times_completed: 2, autosave: meta("2026-01-01") }))?.kind).toBe(
      "completed"
    );
    expect(storyBadge(entry({ autosave: meta("2026-01-01") }))?.kind).toBe("in_progress");
    expect(storyBadge(entry({}))?.kind).toBe("new");
    expect(storyBadge(undefined)?.kind).toBe("new");
  });

  it("played-but-not-finished-nor-mid-run shows nothing", () => {
    expect(storyBadge(entry({ times_played: 3 }))).toBeNull();
  });
});

describe("newestInProgress", () => {
  it("picks the newest autosave across stories, ignoring finished ones", () => {
    const rows = [
      entry({ story_id: "old", autosave: meta("2026-09-20T10:00:00Z") }),
      entry({ story_id: "done", times_completed: 1 }), // no autosave
      entry({ story_id: "new", autosave: meta("2026-09-22T10:00:00Z") }),
    ];
    expect(newestInProgress(rows)?.story_id).toBe("new");
    expect(newestInProgress([entry({})])).toBeNull();
  });
});

describe("relativeTimeLabel", () => {
  const now = new Date("2026-09-23T12:00:00Z");
  it("compact recency buckets", () => {
    expect(relativeTimeLabel("2026-09-23T11:59:40Z", now)).toBe("just now");
    expect(relativeTimeLabel("2026-09-23T11:20:00Z", now)).toBe("40m ago");
    expect(relativeTimeLabel("2026-09-23T09:00:00Z", now)).toBe("3h ago");
    expect(relativeTimeLabel("2026-09-21T12:00:00Z", now)).toBe("2d ago");
  });
});
