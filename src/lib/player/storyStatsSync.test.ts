// Gate-split regression (character library phase 3): session bookkeeping
// (times_played / last_played) runs for EVERY story so the launcher's
// progress badges are knowable, while mirror resync + EXTERNAL handler
// registration stay gated on declared STORY_STATs (the preprocessor only
// injects the externals for those stories).

import { beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMock = vi.hoisted(() => ({
  storyStatSessionStart: vi.fn(async () => {}),
  storyStatLoadAll: vi.fn(async () => ({
    times_played: 1,
    times_died: 0,
    times_completed: 0,
    first_played: null,
    last_played: null,
    counters: {},
    texts: {},
    achievements: [],
    character_runs: {},
  })),
  storyStatSet: vi.fn(async () => 0),
  storyStatSetText: vi.fn(async () => ""),
  storyStatIncrement: vi.fn(async () => 0),
  storyStatUnlock: vi.fn(async () => false),
  storyStatHas: vi.fn(async () => false),
  storyStatRecordDeath: vi.fn(async () => 1),
  storyStatRecordCompletion: vi.fn(async () => 1),
}));

vi.mock("$lib/bridge", () => bridgeMock);

import { initStoryStats, recordCompletionStat } from "./storyStatsSync";
import type { InkEngine } from "$lib/inkEngine";

function makeEngine(declaredStats: string[]): {
  engine: InkEngine;
  registered: string[];
} {
  const registered: string[] = [];
  const engine = {
    getStoryStats: () => declaredStats,
    getStoryStatKinds: () => ({}),
    registerAsyncHandler: (name: string) => {
      registered.push(name);
    },
    getVariable: () => null,
    setVariable: () => {},
  } as unknown as InkEngine;
  return { engine, registered };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("initStoryStats gate split", () => {
  it("stat-less story: session start runs, no mirrors, no handlers", async () => {
    const { engine, registered } = makeEngine([]);
    await initStoryStats(engine, "plain_story", "sarah");

    expect(bridgeMock.storyStatSessionStart).toHaveBeenCalledWith("plain_story", "sarah");
    expect(bridgeMock.storyStatLoadAll).not.toHaveBeenCalled();
    expect(registered).toEqual([]);
  });

  it("declared stats: session start AND mirrors AND handlers", async () => {
    const { engine, registered } = makeEngine(["visits"]);
    await initStoryStats(engine, "stat_story", null);

    expect(bridgeMock.storyStatSessionStart).toHaveBeenCalledWith("stat_story", null);
    expect(bridgeMock.storyStatLoadAll).toHaveBeenCalled();
    expect(registered).toContain("story_stat_set");
    expect(registered).toContain("story_stat_increment");
  });
});

describe("recordCompletionStat", () => {
  it("routes through the atomic bridge command and never throws", async () => {
    await recordCompletionStat(null, "story_x", "sarah");
    expect(bridgeMock.storyStatRecordCompletion).toHaveBeenCalledWith("story_x", "sarah");

    // Failure path is swallowed (fire-and-forget at the END settle).
    bridgeMock.storyStatRecordCompletion.mockRejectedValueOnce(new Error("disk"));
    await expect(recordCompletionStat(null, "story_x", null)).resolves.toBeUndefined();
  });
});
