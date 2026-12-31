import { describe, expect, it } from "vitest";
import {
  filterStories,
  hasBeenPlayed,
  isSampleStory,
  landingStoryFilter,
  parseStoryFilter,
  storyFilterCounts,
} from "./storyFilter";
import type { StoryIndexEntry, StoryProgressEntry } from "$lib/bridge";

function story(id: string, title = id): StoryIndexEntry {
  return { id, title } as StoryIndexEntry;
}

function progress(story_id: string, overrides: Partial<StoryProgressEntry> = {}): StoryProgressEntry {
  return {
    story_id,
    times_played: 0,
    times_completed: 0,
    last_played: null,
    autosave: null,
    save_count: 0,
    ...overrides,
  };
}

const STORIES = [
  story("_showcase", "The Ink Gallery"),
  story("_debrief", "Debrief"),
  story("noir", "Noir"),
  story("heist", "Heist"),
  story("attic", "Attic"),
];

const PROGRESS = new Map<string, StoryProgressEntry>([
  ["noir", progress("noir", { times_played: 2, last_played: "2026-09-01T00:00:00Z" })],
  ["heist", progress("heist", { times_played: 1, last_played: "2026-09-20T00:00:00Z" })],
  // Played a sample: still a sample, still only under All.
  ["_debrief", progress("_debrief", { times_played: 5, last_played: "2026-09-24T00:00:00Z" })],
  // A row with zero plays is not "played".
  ["attic", progress("attic")],
]);

const ids = (list: StoryIndexEntry[]) => list.map((s) => s.id);

describe("story filter", () => {
  it("marks _ folders as samples", () => {
    expect(isSampleStory("_showcase")).toBe(true);
    expect(isSampleStory("noir")).toBe(false);
  });

  it("played means started or saved", () => {
    expect(hasBeenPlayed(undefined)).toBe(false);
    expect(hasBeenPlayed(progress("x"))).toBe(false);
    expect(hasBeenPlayed(progress("x", { times_played: 1 }))).toBe(true);
    expect(hasBeenPlayed(progress("x", { save_count: 1 }))).toBe(true);
  });

  it("Played: own stories only, most recent first", () => {
    expect(ids(filterStories(STORIES, PROGRESS, "played"))).toEqual(["heist", "noir"]);
  });

  it("Unplayed: own stories only, by title", () => {
    expect(ids(filterStories(STORIES, PROGRESS, "unplayed"))).toEqual(["attic"]);
  });

  it("All: everything, own stories first, then samples", () => {
    expect(ids(filterStories(STORIES, PROGRESS, "all"))).toEqual([
      "attic",
      "heist",
      "noir",
      "_debrief",
      "_showcase",
    ]);
  });

  it("counts each tab", () => {
    expect(storyFilterCounts(STORIES, PROGRESS)).toEqual({ played: 2, unplayed: 1, all: 5 });
  });

  it("lands on the saved tab, or All when that tab is empty", () => {
    expect(landingStoryFilter("unplayed", STORIES, PROGRESS)).toBe("unplayed");
    expect(landingStoryFilter("played", STORIES, PROGRESS)).toBe("played");
    expect(landingStoryFilter("all", STORIES, PROGRESS)).toBe("all");
    // First install: only samples.
    const samples = STORIES.filter((s) => isSampleStory(s.id));
    expect(landingStoryFilter("unplayed", samples, new Map())).toBe("all");
    // Every own story has been played.
    const allPlayed = STORIES.filter((s) => s.id !== "attic");
    expect(landingStoryFilter("unplayed", allPlayed, PROGRESS)).toBe("all");
  });

  it("parses the saved setting, defaulting to Unplayed", () => {
    expect(parseStoryFilter("all")).toBe("all");
    expect(parseStoryFilter(undefined)).toBe("unplayed");
    expect(parseStoryFilter("bogus")).toBe("unplayed");
  });
});
