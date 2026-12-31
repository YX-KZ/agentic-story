import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CompactedMemories, RawMoment } from "$lib/bridge";

// Mock the bridge so no Tauri IPC fires; each test configures the recall
// results it needs.
vi.mock("$lib/bridge", () => ({
  getMemoryTimeline: vi.fn(async () => []),
  recallMoments: vi.fn(async () => []),
  getSalientFrames: vi.fn(async () => []),
  expandSalientMoments: vi.fn(async () => []),
  generateSearchTerms: vi.fn(async () => []),
  compactMemories: vi.fn(async () => ({ said: [], heard: [], unattributed: [] })),
  getMemoryFact: vi.fn(async () => null),
  setMemoryFact: vi.fn(async () => 1),
  cancelGeneration: vi.fn(),
  GENERATION_CANCELLED: "generation-cancelled",
}));

// The real store, with addLogEntry wrapped so a test can count pane rows.
vi.mock("$lib/stores/transparencyStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$lib/stores/transparencyStore")>();
  return { ...actual, addLogEntry: vi.fn(actual.addLogEntry) };
});

import { addLogEntry } from "$lib/stores/transparencyStore";
import {
  recallMoments,
  compactMemories,
  getMemoryTimeline,
  getMemoryFact,
  setMemoryFact,
} from "$lib/bridge";
import {
  createMemoryRecall,
  spontaneousWindowFloorSec,
  type MemoryRecallCtx,
} from "./memoryRecall";

// Fixture base time: an hour ago, so every fixture frame sits inside the
// spontaneous-recall window of every memory stat (the windows are days).
// Window-specific tests set their own distant timestamps deliberately.
const T = Math.floor(Date.now() / 1000) - 3600;

function moment(frames: Array<Partial<RawMoment["frames"][number]>>): RawMoment {
  return {
    frames: frames.map((f) => ({
      speaker: null,
      text: "line",
      beat: null,
      internal: null,
      expression: null,
      timestamp: T,
      kind: "utterance",
      ...f,
    })),
    relevance: 0.9,
    center_timestamp: T,
  };
}

/** Two-channel compaction result. `said` = the character's own memories,
 *  `heard` = lines they only witnessed (see CompactedMemories). */
function compacted(said: string[] = [], heard: string[] = []): CompactedMemories {
  return { said, heard, unattributed: [] };
}

function makeCtx(overrides: Partial<MemoryRecallCtx> = {}): MemoryRecallCtx {
  return {
    getSessionId: () => "session-1",
    getSearchCutoff: () => Date.now(),
    effectiveScope: () => "open",
    getConversationHistory: () => [
      { role: "user", content: "do you remember the dragon?" },
      { role: "assistant", content: "vividly.", speaker: "guide" },
    ],
    getStoreId: () => "sarah",
    getCharacterForSpeaker: () => null,
    resolveSpeakerName: (slot, name) => name,
    getStoryId: () => "test_story",
    resolvePlayerCallName: async () => null,
    isGenerationIdle: () => true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(recallMoments).mockReset().mockResolvedValue([]);
  vi.mocked(compactMemories).mockReset().mockResolvedValue(compacted());
  vi.mocked(getMemoryTimeline).mockReset().mockResolvedValue([]);
  vi.mocked(getMemoryFact).mockReset().mockResolvedValue(null);
  vi.mocked(setMemoryFact).mockReset().mockResolvedValue(1);
});

describe("createMemoryRecall", () => {
  it("returns empty and skips all searches when scope is none", async () => {
    const memory = createMemoryRecall(makeCtx({ effectiveScope: () => "none" }));
    const result = await memory.retrievePreviousMemories("beat", "guide");
    expect(result).toBe("");
    expect(recallMoments).not.toHaveBeenCalled();
  });

  it("returns empty without an open session", async () => {
    const memory = createMemoryRecall(makeCtx({ getSessionId: () => null }));
    expect(await memory.retrievePreviousMemories("beat", "guide")).toBe("");
  });

  it("consumeDirectorsRecall returns empty when nothing is pinned", () => {
    const memory = createMemoryRecall(makeCtx());
    expect(memory.consumeDirectorsRecall()).toBe("");
  });

  it("pins authored memory events to the Director's-recall lane and clears on consume", async () => {
    const memory = createMemoryRecall(makeCtx());
    // The authored recall (semantic mode) returns one event frame + one utterance.
    vi.mocked(recallMoments).mockResolvedValue([
      moment([
        { kind: "event", text: "[Memory event] The vault was sealed.", timestamp: T + 50 },
        { kind: "utterance", text: "We stood outside it.", timestamp: T + 51 },
      ]),
    ]);
    memory.queueAuthoredRecall("the vault", "guide");
    await memory.retrievePreviousMemories("beat", "guide");

    const block = memory.consumeDirectorsRecall();
    expect(block).toContain("Director's recall");
    expect(block).toContain("The vault was sealed.");
    // Return-and-clear: the second consume sees nothing.
    expect(memory.consumeDirectorsRecall()).toBe("");
  });

  // The speculative assembler builds the next line's prompt while the player
  // idles. It used to take the queued recall, so the real line was generated
  // without it and the speculation never matched.
  describe("previewPreviousMemories (speculative assembly)", () => {
    const vaultRecall = () =>
      vi.mocked(recallMoments).mockResolvedValue([
        moment([
          { kind: "event", text: "[Memory event] The vault was sealed.", timestamp: T + 50 },
          { kind: "utterance", text: "We stood outside it.", timestamp: T + 51 },
        ]),
      ]);

    it("reads the queued authored recall and leaves it for the real line", async () => {
      const memory = createMemoryRecall(makeCtx());
      vaultRecall();
      memory.queueAuthoredRecall("the vault", "guide");

      const preview = await memory.previewPreviousMemories("beat", "guide");
      expect(preview.directorsRecall).toContain("The vault was sealed.");
      // The preview pinned nothing to the lane.
      expect(memory.consumeDirectorsRecall()).toBe("");

      await memory.retrievePreviousMemories("beat", "guide");
      expect(memory.consumeDirectorsRecall()).toContain("The vault was sealed.");
    });

    it("gives the same text the real line gets", async () => {
      const memory = createMemoryRecall(makeCtx());
      // The character has already spoken this session: no first-seen recall.
      await memory.retrievePreviousMemories("beat", "guide");
      vaultRecall();
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You stood outside the vault."]));
      memory.queueAuthoredRecall("the vault", "guide");

      const preview = await memory.previewPreviousMemories("beat", "guide");
      const live = await memory.retrievePreviousMemories("beat", "guide");

      expect(preview.memories).toContain("You stood outside the vault.");
      expect(preview.memories).toBe(live);
      expect(preview.directorsRecall).toBe(memory.consumeDirectorsRecall());
    });

    it("does not clear a block a real line has pinned and not yet consumed", async () => {
      const memory = createMemoryRecall(makeCtx());
      vaultRecall();
      memory.queueAuthoredRecall("the vault", "guide");
      await memory.retrievePreviousMemories("beat", "guide");

      const preview = await memory.previewPreviousMemories("another beat", "guide");
      expect(preview.directorsRecall).toBe("");
      expect(memory.consumeDirectorsRecall()).toContain("The vault was sealed.");
    });

    it("writes no Director's-recall row to the pane", async () => {
      const memory = createMemoryRecall(makeCtx());
      vaultRecall();
      memory.queueAuthoredRecall("the vault", "guide");
      const pinnedRows = () =>
        vi.mocked(addLogEntry).mock.calls.filter(([e]) => e.message.includes("Director's recall pinned")).length;
      const before = pinnedRows();

      await memory.previewPreviousMemories("beat", "guide");
      expect(pinnedRows()).toBe(before);
      await memory.retrievePreviousMemories("beat", "guide");
      expect(pinnedRows()).toBe(before + 1);
    });

    it("leaves the first-seen prefetch for the real line", async () => {
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You met them at the bridge."]));
      memory.prefetchFirstSeen("guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

      const preview = await memory.previewPreviousMemories("beat", "guide");
      expect(preview.memories).toContain("You met them at the bridge.");

      // The real line still gets the prefetched reunion recall, unchanged.
      vi.mocked(getMemoryTimeline).mockClear();
      vi.mocked(compactMemories).mockClear();
      const live = await memory.retrievePreviousMemories("beat", "guide");
      expect(live).toBe(preview.memories);
      expect(getMemoryTimeline).not.toHaveBeenCalled();
      expect(compactMemories).not.toHaveBeenCalled();
    });

    it("skips the inline first-seen recall when nothing was prefetched", async () => {
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You met them at the bridge."]));

      await memory.previewPreviousMemories("beat", "guide");
      // The real line still runs the reunion recall (it compacts).
      vi.mocked(compactMemories).mockClear();
      const live = await memory.retrievePreviousMemories("beat", "guide");
      expect(compactMemories).toHaveBeenCalled();
      expect(live).toContain("You met them at the bridge.");
    });
  });

  it("injects the no-memory note when an authored recall finds nothing", async () => {
    const memory = createMemoryRecall(makeCtx());
    memory.queueAuthoredRecall("the missing amulet", "guide");
    const result = await memory.retrievePreviousMemories("beat", "guide");
    expect(result).toContain('you have no memory of "the missing amulet"');
    expect(result).toContain("Do not invent one");
  });

  it("runs first-seen recall once per character until resetSession", async () => {
    const memory = createMemoryRecall(makeCtx());
    // First call for "guide" triggers the first-seen timeline searches.
    await memory.retrievePreviousMemories("beat", "guide");
    const firstSeenCalls = vi.mocked(getMemoryTimeline).mock.calls.length;
    expect(firstSeenCalls).toBeGreaterThan(0);

    // Second call: first-seen already consumed — no new timeline lookups
    // beyond the chronological fallback path (which also uses getMemoryTimeline,
    // so compare against a fresh baseline instead).
    vi.mocked(getMemoryTimeline).mockClear();
    await memory.retrievePreviousMemories("beat", "guide");
    const secondCalls = vi.mocked(getMemoryTimeline).mock.calls.length;

    memory.resetSession();
    vi.mocked(getMemoryTimeline).mockClear();
    await memory.retrievePreviousMemories("beat", "guide");
    const afterResetCalls = vi.mocked(getMemoryTimeline).mock.calls.length;
    // After reset the first-seen sweep (2 timeline searches) runs again.
    expect(afterResetCalls).toBeGreaterThan(secondCalls);
  });

  // The reunion recall is ~19s of LLM work on a 24B model and it needs
  // nothing from the player, so story load starts it and the first line
  // awaits a finished promise instead of paying for it.
  describe("first-seen prefetch", () => {
    it("serves the first retrieval without re-running the searches", async () => {
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You met them at the bridge."]));

      memory.prefetchFirstSeen("guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

      vi.mocked(getMemoryTimeline).mockClear();
      vi.mocked(compactMemories).mockClear();
      const result = await memory.retrievePreviousMemories("beat", "guide");

      expect(result).toContain("You met them at the bridge.");
      expect(getMemoryTimeline).not.toHaveBeenCalled();
      expect(compactMemories).not.toHaveBeenCalled();
    });

    it("belongs to one character — B never eats A's prefetch", async () => {
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You met them at the bridge."]));

      memory.prefetchFirstSeen("guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

      vi.mocked(getMemoryTimeline).mockClear();
      await memory.retrievePreviousMemories("beat", "vendor");
      expect(getMemoryTimeline).toHaveBeenCalled();
    });

    it("falls back to the inline path when the prefetch fails", async () => {
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(getMemoryTimeline).mockRejectedValueOnce(new Error("mv2 unreadable"));

      memory.prefetchFirstSeen("guide");
      vi.mocked(getMemoryTimeline).mockResolvedValue([]);

      // The rejection is swallowed, so the turn still resolves normally.
      await expect(memory.retrievePreviousMemories("beat", "guide")).resolves.toBeTypeOf("string");
    });

    it("waits for generation to go idle, and the consumer promotes a queued recall", async () => {
      let idle = false;
      const memory = createMemoryRecall(makeCtx({ isGenerationIdle: () => idle }));
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You met them at the bridge."]));

      // Generation busy: the prefetch queues but does not run.
      memory.prefetchFirstSeen("guide");
      await new Promise((r) => setTimeout(r, 20));
      expect(getMemoryTimeline).not.toHaveBeenCalled();

      // The reply that needs it promotes it — no waiting for idle.
      const result = await memory.retrievePreviousMemories("beat", "guide");
      expect(result).toContain("You met them at the bridge.");
      void idle;
    });

    // Field report: a save resumed just before a monologue. The speaker's
    // prefetch was still compacting when the tap opened the speech; the
    // monologue flagged streaming (busy) and the reply-start interrupt
    // cancelled the compaction. The cancelled recall re-queued behind the
    // idle gate — which the waiting monologue held shut forever.
    function cancellableCompactions() {
      const calls: Array<{ resolve: (v: CompactedMemories) => void; reject: (e: unknown) => void; requestId?: string }> = [];
      vi.mocked(compactMemories).mockImplementation(
        (_m, _b, _c, _s, _p, requestId) =>
          new Promise<CompactedMemories>((resolve, reject) => {
            calls.push({ resolve, reject, requestId });
          })
      );
      return calls;
    }

    it("a cancellation after promotion re-runs at once instead of waiting for idle", async () => {
      let idle = true;
      const memory = createMemoryRecall(makeCtx({ isGenerationIdle: () => idle }));
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      const calls = cancellableCompactions();

      // Idle at load: the prefetch starts compacting in the background lane.
      memory.prefetchFirstSeen("guide");
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].requestId).toBeTypeOf("string");

      // The monologue opens: busy, and its prompt awaits the prefetch.
      idle = false;
      const reply = memory.retrievePreviousMemories("beat", "guide");
      await new Promise((r) => setTimeout(r, 0));

      // The reply-start interrupt cancels the in-flight compaction.
      memory.interruptBackgroundWork();
      calls[0].reject(new Error("generation-cancelled"));

      // Re-run immediately — off the lane, never parked behind the idle gate.
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      expect(calls[1].requestId).toBeUndefined();
      calls[1].resolve(compacted(["You met them at the bridge."]));
      await expect(reply).resolves.toContain("You met them at the bridge.");
    });

    it("a recall cancelled before promotion runs uncancellable once the consumer promotes it", async () => {
      let idle = true;
      const memory = createMemoryRecall(makeCtx({ isGenerationIdle: () => idle }));
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      const calls = cancellableCompactions();

      memory.prefetchFirstSeen("guide");
      await vi.waitFor(() => expect(calls).toHaveLength(1));

      // Interrupt first (busy): the recall re-queues behind the idle gate.
      idle = false;
      memory.interruptBackgroundWork();
      calls[0].reject(new Error("generation-cancelled"));
      await new Promise((r) => setTimeout(r, 10));
      expect(calls).toHaveLength(1);

      // The consumer promotes it: it runs now, off the lane, and a further
      // interrupt cannot touch it.
      const reply = memory.retrievePreviousMemories("beat", "guide");
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      expect(calls[1].requestId).toBeUndefined();
      memory.interruptBackgroundWork();
      calls[1].resolve(compacted(["You met them at the bridge."]));
      await expect(reply).resolves.toContain("You met them at the bridge.");
    });

    it("is discarded by resetSession — a new session searches again", async () => {
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You met them at the bridge."]));

      memory.prefetchFirstSeen("guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

      memory.resetSession();
      vi.mocked(getMemoryTimeline).mockClear();
      await memory.retrievePreviousMemories("beat", "guide");
      expect(getMemoryTimeline).toHaveBeenCalled();
    });
  });

  it("compacts search results through the shared cache", async () => {
    const memory = createMemoryRecall(makeCtx());
    const found = [moment([{ kind: "utterance", text: "the dragon fell", timestamp: T + 10 }])];
    vi.mocked(recallMoments).mockResolvedValue(found);
    vi.mocked(compactMemories).mockResolvedValue(compacted(["You remember the dragon falling."]));

    // Seed seen-set so first-seen doesn't interfere; the background
    // compaction queued by the first search runs and fills the cache.
    await memory.retrievePreviousMemories("beat", "guide");
    await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());
    vi.mocked(compactMemories).mockClear();

    const result = await memory.retrievePreviousMemories("beat", "guide");
    expect(result).toContain("You remember the dragon falling.");
    // Same frames → compaction cache hit, no second LLM call.
    expect(compactMemories).not.toHaveBeenCalled();
  });

  // The per-exchange compaction is slot-2 LLM work measured at 23.7s inline.
  // A cache miss must not block the reply: this turn answers with the last
  // known block, and the fresh compaction lands for the next turn.
  describe("stale-while-recompact", () => {
    it("returns the last known block on a miss and the fresh one next turn", async () => {
      const memory = createMemoryRecall(makeCtx());

      // Turn 1 seeds "last known" through the first-seen path.
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You met them at the bridge."]));
      const first = await memory.retrievePreviousMemories("beat", "guide");
      expect(first).toContain("bridge");

      // Turn 2: search finds a NEW frame set (cache miss). The reply gets
      // the stale block immediately; compaction runs in the background.
      vi.mocked(recallMoments).mockResolvedValue([
        moment([{ kind: "utterance", text: "the dragon fell", timestamp: T + 500 }]),
      ]);
      vi.mocked(compactMemories).mockClear();
      vi.mocked(compactMemories).mockResolvedValue(compacted(["You remember the dragon falling."]));
      const second = await memory.retrievePreviousMemories("beat", "guide");
      expect(second).toContain("bridge"); // stale, instant
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

      // Turn 3: same frames → the background result is a cache hit.
      vi.mocked(compactMemories).mockClear();
      const third = await memory.retrievePreviousMemories("beat", "guide");
      expect(third).toContain("dragon falling");
      expect(compactMemories).not.toHaveBeenCalled();
    });
  });

  // The queue gates what STARTS; cancellation stops what is RUNNING. A
  // cancelled background compaction must re-queue itself, not vanish.
  it("re-queues a background compaction cancelled by a reply", async () => {
    const memory = createMemoryRecall(makeCtx());

    // Seed "last known" via first-seen.
    vi.mocked(getMemoryTimeline).mockResolvedValue([
      { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance" },
    ] as never);
    vi.mocked(compactMemories).mockResolvedValue(compacted(["You met them at the bridge."]));
    await memory.retrievePreviousMemories("beat", "guide");

    // New frames → background refresh. First attempt is cancelled mid-flight
    // (a reply took the GPU); the retry succeeds.
    vi.mocked(recallMoments).mockResolvedValue([
      moment([{ kind: "utterance", text: "the dragon fell", timestamp: T + 500 }]),
    ]);
    vi.mocked(compactMemories).mockReset();
    vi.mocked(compactMemories)
      .mockRejectedValueOnce(new Error("generation-cancelled"))
      .mockResolvedValue(compacted(["You remember the dragon falling."]));

    const stale = await memory.retrievePreviousMemories("beat", "guide");
    expect(stale).toContain("bridge");

    // Cancelled once, retried once — both calls observed, and the retry's
    // result is served on the next turn.
    await vi.waitFor(() => expect(vi.mocked(compactMemories).mock.calls.length).toBe(2));
    const third = await memory.retrievePreviousMemories("beat", "guide");
    expect(third).toContain("dragon falling");
  });

  // --- Spontaneous-recall windows -----------------------------------------
  // Spontaneous recall is windowed by the memory stat; cued recall (the
  // player's own message drives the query) reaches the full history.
  describe("recency windows", () => {
    it("scales the window floor with the memory stat, unlimited at photographic", () => {
      const now = 10_000_000;
      const day = 86_400;
      expect(spontaneousWindowFloorSec(1, now)).toBe(now - 3 * day);
      expect(spontaneousWindowFloorSec(2, now)).toBe(now - 3 * day);
      expect(spontaneousWindowFloorSec(3, now)).toBe(now - 14 * day);
      expect(spontaneousWindowFloorSec(4, now)).toBe(now - 14 * day);
      expect(spontaneousWindowFloorSec(5, now)).toBe(now - 45 * day);
      expect(spontaneousWindowFloorSec(6, now)).toBe(now - 45 * day);
      expect(spontaneousWindowFloorSec(7, now)).toBe(now - 180 * day);
      expect(spontaneousWindowFloorSec(8, now)).toBe(now - 180 * day);
      expect(spontaneousWindowFloorSec(9, now)).toBeUndefined();
      expect(spontaneousWindowFloorSec(10, now)).toBeUndefined();
    });

    it("windows spontaneous searches but never cued ones", async () => {
      const memory = createMemoryRecall(
        makeCtx({ getCharacterForSpeaker: () => ({ definition: { name: "Sarah", memory: 5 } }) as never })
      );
      vi.mocked(recallMoments).mockResolvedValue([
        moment([{ kind: "utterance", text: "hi", timestamp: T }]),
      ]);

      // Spontaneous: beat-driven, no player message this turn.
      await memory.retrievePreviousMemories("beat", "guide");
      // Signature: (..., beforeTs, scope, anchorSalientOnly, selfAnchorSpeaker, afterTimestamp)
      const spontaneous = vi.mocked(recallMoments).mock.calls.filter((c) => c[10] !== undefined);
      expect(spontaneous.length).toBeGreaterThan(0);
      const floor = spontaneous[0][10] as number;
      // Stat 5 → 45-day window.
      expect(Math.floor(Date.now() / 1000) - floor).toBeGreaterThanOrEqual(45 * 86_400 - 5);
      expect(Math.floor(Date.now() / 1000) - floor).toBeLessThanOrEqual(45 * 86_400 + 5);

      // Cued: the player brings something up — full history, no floor.
      vi.mocked(recallMoments).mockClear();
      await memory.retrievePreviousMemories("beat", "guide", "remember when we interrogated Bob?");
      for (const call of vi.mocked(recallMoments).mock.calls) {
        expect(call[10]).toBeUndefined();
      }
    });

    it("photographic characters search with no floor even spontaneously", async () => {
      const memory = createMemoryRecall(
        makeCtx({ getCharacterForSpeaker: () => ({ definition: { name: "Sarah", memory: 10 } }) as never })
      );
      vi.mocked(recallMoments).mockResolvedValue([
        moment([{ kind: "utterance", text: "hi", timestamp: T }]),
      ]);
      await memory.retrievePreviousMemories("beat", "guide");
      for (const call of vi.mocked(recallMoments).mock.calls) {
        expect(call[10]).toBeUndefined();
      }
    });

    it("first-seen no longer pulls the oldest-ever timeline", async () => {
      const memory = createMemoryRecall(makeCtx());
      await memory.retrievePreviousMemories("beat", "guide");
      // v2: exactly ONE first-seen timeline pull (limit 3, reverse=true —
      // the chronological fallback's limit-20 pull is a different path).
      // The oldest pull was the "2 years ago when we were new..." generator.
      const firstSeenPulls = vi
        .mocked(getMemoryTimeline)
        .mock.calls.filter((c) => c[2] === 3);
      expect(firstSeenPulls.length).toBe(1);
      expect(firstSeenPulls[0][4]).toBe(true); // reverse = newest
      // And the "first time we met" query is gone from the reunion search.
      for (const call of vi.mocked(recallMoments).mock.calls) {
        expect(call[3]).not.toContain("first time we met");
      }
    });
  });

  // --- Belief loop (player_known_as → player.known_as fact) ---------------
  describe("belief facts", () => {
    it("writes the fact when compaction reports a self-introduced name", async () => {
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(recallMoments).mockResolvedValue([
        moment([{ kind: "utterance", text: "Hey.", timestamp: T }]),
      ]);
      vi.mocked(compactMemories).mockResolvedValue({
        ...compacted(["The player introduced themselves as James."]),
        player_known_as: "James",
      });

      await memory.retrievePreviousMemories("beat", "guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

      await vi.waitFor(() =>
        expect(setMemoryFact).toHaveBeenCalledWith(
          "session-1",
          "sarah",
          "player",
          "known_as",
          "James"
        )
      );
    });

    it("skips the write when the belief is unchanged or the store is missing", async () => {
      // Same name already on file (case-insensitive) → no write.
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(getMemoryFact).mockResolvedValue("james");
      vi.mocked(recallMoments).mockResolvedValue([
        moment([{ kind: "utterance", text: "Hey.", timestamp: T }]),
      ]);
      vi.mocked(compactMemories).mockResolvedValue({
        ...compacted(["A thing."]),
        player_known_as: "James",
      });
      await memory.retrievePreviousMemories("beat", "guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 10));
      expect(setMemoryFact).not.toHaveBeenCalled();

      // Inline character (no store) → no write either.
      vi.mocked(compactMemories).mockClear();
      const inline = createMemoryRecall(makeCtx({ getStoreId: () => null }));
      await inline.retrievePreviousMemories("beat", "guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 10));
      expect(setMemoryFact).not.toHaveBeenCalled();
    });

    it("never writes without a reported name — the Vale case stays factless", async () => {
      // Compaction saw a misspoken vocative but (per the evidence rule)
      // emitted no player_known_as → nothing may be written.
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(recallMoments).mockResolvedValue([
        moment([
          {
            kind: "utterance",
            text: "Eight years on this block is no small feat, Sarah.",
            timestamp: T,
            speaker: "Detective Vale",
          },
        ]),
      ]);
      vi.mocked(compactMemories).mockResolvedValue(
        compacted(["You complimented the player on lasting eight years."])
      );
      await memory.retrievePreviousMemories("beat", "guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 10));
      expect(setMemoryFact).not.toHaveBeenCalled();
    });

    it("passes the character's current call-name as normalization context", async () => {
      const memory = createMemoryRecall(
        makeCtx({ resolvePlayerCallName: async () => "Nova" })
      );
      vi.mocked(recallMoments).mockResolvedValue([
        moment([{ kind: "utterance", text: "Hey.", timestamp: T }]),
      ]);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["A thing."]));

      await memory.retrievePreviousMemories("beat", "guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());
      // Signature: (..., requestId, currentStoryId, playerDisplayName)
      expect(vi.mocked(compactMemories).mock.calls[0][7]).toBe("Nova");
    });
  });

  it("passes the current story id to compaction for adventure labeling", async () => {
    const memory = createMemoryRecall(makeCtx());
    vi.mocked(getMemoryTimeline).mockResolvedValue([]);
    vi.mocked(recallMoments).mockResolvedValue([
      moment([{ kind: "utterance", text: "Hey.", timestamp: T + 10 }]),
    ]);
    vi.mocked(compactMemories).mockResolvedValue(compacted(["Summary."]));

    await memory.retrievePreviousMemories("beat", "guide");
    await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

    // Signature: (moments, beat, character, stat, playerMessage, requestId, currentStoryId)
    expect(vi.mocked(compactMemories).mock.calls[0][6]).toBe("test_story");
  });

  it("scrubs legacy knot paths and story titles out of outcome frames before compaction", async () => {
    const memory = createMemoryRecall(makeCtx());
    vi.mocked(getMemoryTimeline).mockResolvedValue([]);
    vi.mocked(recallMoments).mockResolvedValue([
      moment([
        {
          kind: "outcome",
          text: 'The player left the story "The New Guard" partway through, at "cell_a.first_meeting.0.38".',
          timestamp: T + 10,
        },
        // New-format outcome (title-free, humanized knot) must survive.
        { kind: "outcome", text: 'The player completed this adventure, reaching "escape".', timestamp: T + 11 },
        // Dialogue is never touched, even when it quotes a path-looking thing.
        { kind: "utterance", text: 'He said to meet at "dock_4.the_crane".', timestamp: T + 12 },
      ]),
    ]);
    vi.mocked(compactMemories).mockResolvedValue(compacted(["Summary."]));

    await memory.retrievePreviousMemories("beat", "guide");
    await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

    const sent = vi.mocked(compactMemories).mock.calls[0][0] as Array<{ frames: Array<{ text: string }> }>;
    const texts = sent.flatMap((m) => m.frames.map((f) => f.text));
    // Both legacy artifacts scrubbed: the engine pointer AND the quoted
    // title (a title carrying a character's name reads as a person).
    expect(texts[0]).toBe("The player left this adventure partway through.");
    expect(texts[1]).toBe('The player completed this adventure, reaching "escape".');
    expect(texts[2]).toBe('He said to meet at "dock_4.the_crane".');
  });

  it("scrubs legacy titled summaries and outcome titles to the adventure vocabulary", async () => {
    const memory = createMemoryRecall(makeCtx());
    vi.mocked(getMemoryTimeline).mockResolvedValue([]);
    vi.mocked(recallMoments).mockResolvedValue([
      moment([
        // Pre-2026-09 summary carried an `In "Title": ` prefix.
        {
          kind: "summary",
          text: 'In "Sarah\'s Corner": The player bartered for a hot dog and left owing money.',
          timestamp: T + 20,
        },
        // Pre-2026-09 completed outcome quoted the title.
        {
          kind: "outcome",
          text: 'The player completed the story "Dragon\'s Keep", reaching "escape".',
          timestamp: T + 21,
        },
        // Dialogue that *mentions* a story-like phrase is untouched.
        { kind: "utterance", text: 'She loved the story "Old Yeller".', timestamp: T + 22 },
      ]),
    ]);
    vi.mocked(compactMemories).mockResolvedValue(compacted(["Summary."]));

    await memory.retrievePreviousMemories("beat", "guide");
    await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

    const sent = vi.mocked(compactMemories).mock.calls[0][0] as Array<{ frames: Array<{ text: string }> }>;
    const texts = sent.flatMap((m) => m.frames.map((f) => f.text));
    expect(texts[0]).toBe("The player bartered for a hot dog and left owing money.");
    expect(texts[1]).toBe('The player completed this adventure, reaching "escape".');
    expect(texts[2]).toBe('She loved the story "Old Yeller".');
  });

  it("caps oversized moments before compaction (head + tail, middle dropped)", async () => {
    const memory = createMemoryRecall(makeCtx());
    // One 24-frame moment — the observed shape that made a 2k-token prompt.
    const frames = Array.from({ length: 24 }, (_, i) => ({
      kind: "utterance",
      text: `line ${i}`,
      timestamp: T + 1000 + i,
    }));
    vi.mocked(getMemoryTimeline).mockResolvedValue([]);
    vi.mocked(recallMoments)
      // First-seen greeting search finds the big moment too, so the
      // first-seen path exercises the cap directly.
      .mockResolvedValue([moment(frames)]);
    vi.mocked(compactMemories).mockResolvedValue(compacted(["Summary."]));

    await memory.retrievePreviousMemories("beat", "guide");
    await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

    const sent = vi.mocked(compactMemories).mock.calls[0][0];
    const sentFrames = sent.flatMap((m: { frames: unknown[] }) => m.frames) as Array<{ text: string }>;
    expect(sentFrames.length).toBe(12);
    // Head survives (how the encounter started), tail survives (recency).
    expect(sentFrames[0].text).toBe("line 0");
    expect(sentFrames[11].text).toBe("line 23");
  });

  // --- Self / other attribution ------------------------------------------
  // A character's .mv2 is witness-scoped: it holds lines other characters
  // spoke in their presence. Every read path out of it has to say WHO.
  describe("self/other attribution", () => {
    it("renders compacted memories in two labeled channels", async () => {
      const memory = createMemoryRecall(makeCtx());
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 1, search_text: "we met at the bridge", timestamp: T + 10, kind: "utterance", speaker: "Sarah" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(
        compacted(["You warned them off the bridge."], ["You heard Briggs call them a rookie."])
      );

      const result = await memory.retrievePreviousMemories("beat", "guide");
      expect(result).toContain("Things YOU said or did:");
      expect(result).toContain("You warned them off the bridge.");
      expect(result).toContain("Things you OVERHEARD — other people said these, NOT you:");
      expect(result).toContain("You heard Briggs call them a rookie.");
      expect(result).toContain("say who said it");
    });

    it("anchors the reunion search on the character's own lines, but never the per-exchange search", async () => {
      // The reunion is about this character's history with the player. The
      // per-exchange search must stay unfiltered — that is how the wire in
      // `the_new_guard` quotes a prisoner from an earlier shift.
      const memory = createMemoryRecall(
        makeCtx({ getCharacterForSpeaker: () => ({ definition: { name: "Sarah", memory: 7 } }) as never })
      );
      vi.mocked(recallMoments).mockResolvedValue([
        moment([{ kind: "utterance", text: "hello again", timestamp: T + 10, speaker: "Sarah" }]),
      ]);

      await memory.retrievePreviousMemories("beat", "guide");

      const calls = vi.mocked(recallMoments).mock.calls;
      const greeting = calls.find((c) => Array.isArray(c[3]) && c[3].includes("greeting hello meeting"));
      expect(greeting?.[9]).toBe("Sarah");
      for (const call of calls.filter((c) => c !== greeting)) {
        expect(call[9]).toBeUndefined();
      }
    });

    it("retries the reunion search unfiltered when the character has no lines of their own", async () => {
      const memory = createMemoryRecall(
        makeCtx({ getCharacterForSpeaker: () => ({ definition: { name: "Sarah", memory: 7 } }) as never })
      );
      // Self-anchored search finds nothing; the unfiltered retry does.
      vi.mocked(recallMoments)
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          moment([{ kind: "utterance", text: "overheard line", timestamp: T + 10, speaker: "Briggs" }]),
        ]);

      await memory.retrievePreviousMemories("beat", "guide");

      const greetingCalls = vi
        .mocked(recallMoments)
        .mock.calls.filter((c) => Array.isArray(c[3]) && c[3].includes("greeting hello meeting"));
      expect(greetingCalls.length).toBe(2);
      expect(greetingCalls[0][9]).toBe("Sarah");
      expect(greetingCalls[1][9]).toBeUndefined();
    });

    it("carries the timeline speaker into synthetic first-seen moments", async () => {
      // A hardcoded null here used to label a third character's line
      // "Player:" in the compaction prompt.
      const memory = createMemoryRecall(
        // Identity resolution: these frames already carry display names.
        makeCtx({ resolveSpeakerName: (slot) => slot })
      );
      // reverse=true returns newest-first; first-seen re-reverses to
      // chronological order before building synthetic moments.
      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 2, search_text: "who are you?", timestamp: T + 11, kind: "agentic:dialogue:input", speaker: null },
        { frame_id: 1, search_text: "sit down, kid", timestamp: T + 10, kind: "agentic:dialogue:utterance", speaker: "Briggs" },
      ] as never);
      vi.mocked(compactMemories).mockResolvedValue(compacted(["Summary."]));

      await memory.retrievePreviousMemories("beat", "guide");
      await vi.waitFor(() => expect(compactMemories).toHaveBeenCalled());

      const sent = vi.mocked(compactMemories).mock.calls[0][0];
      const frames = sent.flatMap((m) => m.frames);
      expect(frames[0].speaker).toBe("Briggs");
      expect(frames[0].kind).toBe("utterance"); // short label, not the raw kind
      expect(frames[1].speaker).toBeNull();
      expect(frames[1].kind).toBe("input");
    });

    it("attributes the chronological fallback per speaker", async () => {
      const memory = createMemoryRecall(
        makeCtx({
          getCharacterForSpeaker: () => ({ definition: { name: "Sarah", memory: 7 } }) as never,
          // Identity resolution: the frames already carry display names.
          resolveSpeakerName: (slot) => slot,
          getSearchCutoff: () => Date.now() + 60_000,
        })
      );
      // Consume the once-per-session first-seen path first (it finds nothing).
      await memory.retrievePreviousMemories("beat", "guide");

      vi.mocked(getMemoryTimeline).mockResolvedValue([
        { frame_id: 3, search_text: "sit down, kid", timestamp: T + 12, kind: "agentic:dialogue:utterance", speaker: "Briggs" },
        { frame_id: 2, search_text: "who are you?", timestamp: T + 11, kind: "agentic:dialogue:input", speaker: null },
        { frame_id: 1, search_text: "you again", timestamp: T + 10, kind: "agentic:dialogue:utterance", speaker: "Sarah" },
      ] as never);

      const result = await memory.retrievePreviousMemories("beat", "guide");
      expect(result).toContain(`🗨️ You (Sarah): "you again"`);
      expect(result).toContain(`👤 Player: "who are you?"`);
      expect(result).toContain(`🗨️ Briggs: "sit down, kid"`);
      expect(result).not.toContain(`🗨️ You (Sarah): "sit down, kid"`);
      expect(result).toContain("you only heard it");
    });
  });
});
