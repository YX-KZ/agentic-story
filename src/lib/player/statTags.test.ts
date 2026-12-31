import { describe, it, expect, vi, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import {
  statActivity,
  resetStatActivity,
  currentCharacterSlots,
  updateCharacterSlots,
} from "$lib/stores/gameStateStore";

// Mock the bridge so no Tauri IPC fires; each test configures the stat
// update result it needs.
vi.mock("$lib/bridge", () => ({
  updateCharacterStat: vi.fn(async () => ({ new_value: 0 })),
}));

import { updateCharacterStat } from "$lib/bridge";
import { createStatTags, type StatSlot, type StatSlotsState } from "./statTags";

function makeSlot(overrides: Partial<StatSlot> = {}): StatSlot {
  return {
    characterId: "sarah",
    definition: null,
    stats: { standing: 0, willing: 0, familiar: 0 },
    ...overrides,
  };
}

function makeState(slots: Record<string, StatSlot>): StatSlotsState {
  return { slots };
}

function warnings() {
  return get(transparencyLogs).filter(
    (e) => e.source === "character_slots" && e.severity === "warning"
  );
}

beforeEach(() => {
  transparencyLogs.set([]);
  resetStatActivity();
  vi.mocked(updateCharacterStat).mockReset().mockResolvedValue({ new_value: 0 } as never);
});

describe("resolveSlot / getCharacterStat", () => {
  it("resolves by slot name, character id, and display name", () => {
    const state = makeState({
      vendor: makeSlot({ characterId: "sarah", displayName: "Detective Noir" }),
    });
    const { resolveSlot } = createStatTags({ getCharacterSlots: () => state, getStoryId: () => "test_story" });

    expect(resolveSlot("vendor")).toBe(state.slots.vendor);
    expect(resolveSlot("sarah")).toBe(state.slots.vendor);
    expect(resolveSlot("Detective Noir")).toBe(state.slots.vendor);
    expect(resolveSlot("nobody")).toBeUndefined();
  });

  it("falls back to the definition name when no display override exists", () => {
    const state = makeState({
      vendor: makeSlot({
        definition: { definition: { name: "Sarah" } } as never,
      }),
    });
    const { resolveSlot } = createStatTags({ getCharacterSlots: () => state, getStoryId: () => "test_story" });
    expect(resolveSlot("Sarah")).toBe(state.slots.vendor);
  });

  it("returns the stat and records the read for the Transparency Pane", () => {
    const state = makeState({ vendor: makeSlot({ stats: { standing: 42 } }) });
    const { getCharacterStat } = createStatTags({ getCharacterSlots: () => state, getStoryId: () => "test_story" });

    expect(getCharacterStat("vendor", "standing")).toBe(42);
    expect(getCharacterStat("vendor", "unset")).toBe(0);
    expect(get(statActivity).vendor?.standing?.reads).toBe(1);
  });

  it("returns 0 for an unknown slot but still records the read", () => {
    const { getCharacterStat } = createStatTags({ getCharacterSlots: () => makeState({}), getStoryId: () => "test_story" });
    expect(getCharacterStat("ghost", "standing")).toBe(0);
    expect(get(statActivity).ghost?.standing?.reads).toBe(1);
  });
});

describe("processStatTag", () => {
  it("warns and ignores a malformed tag", async () => {
    const { processStatTag } = createStatTags({ getCharacterSlots: () => makeState({}), getStoryId: () => "test_story" });
    await processStatTag("not a stat tag");
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0].message).toContain("bad format");
  });

  it("warns and ignores an unknown slot", async () => {
    const { processStatTag } = createStatTags({ getCharacterSlots: () => makeState({}), getStoryId: () => "test_story" });
    await processStatTag("ghost, standing, +5");
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0].message).toContain('unknown character slot "ghost"');
  });

  it("routes user-owned slots through the bridge and syncs the result", async () => {
    const state = makeState({
      vendor: makeSlot({ characterId: "sarah", stats: { standing: 10 } }),
    });
    updateCharacterSlots(state as never); // seed the store so updateSlotStats syncs
    vi.mocked(updateCharacterStat).mockResolvedValue({ new_value: 15 } as never);
    const { processStatTag } = createStatTags({ getCharacterSlots: () => state, getStoryId: () => "test_story" });

    await processStatTag("vendor, standing, +5");

    expect(updateCharacterStat).toHaveBeenCalledWith(
      "sarah",
      "standing",
      5,
      false,
      "test_story"
    );
    expect(state.slots.vendor.stats.standing).toBe(15);
    expect(get(statActivity).vendor?.standing?.writes).toBe(1);
    expect(get(currentCharacterSlots).slots.vendor?.stats?.standing).toBe(15);
  });

  it("falls back to a clamped local update when the bridge fails", async () => {
    const state = makeState({
      vendor: makeSlot({ characterId: "sarah", stats: { standing: 98 } }),
    });
    vi.mocked(updateCharacterStat).mockRejectedValue(new Error("no backend"));
    const { processStatTag } = createStatTags({ getCharacterSlots: () => state, getStoryId: () => "test_story" });

    await processStatTag("vendor, standing, +50");

    expect(state.slots.vendor.stats.standing).toBe(100); // clamped to ±100
  });

  it("applies a slot with no character id locally with a transparency entry", async () => {
    const state = makeState({
      vendor: makeSlot({ characterId: "", stats: { standing: 0 } }),
    });
    const { processStatTag } = createStatTags({ getCharacterSlots: () => state, getStoryId: () => "test_story" });

    await processStatTag("vendor, standing, =25");

    expect(updateCharacterStat).not.toHaveBeenCalled();
    expect(state.slots.vendor.stats.standing).toBe(25);
    const safe = get(transparencyLogs).filter(
      (e) => e.source === "character_slots" && e.severity === "safe"
    );
    expect(safe).toHaveLength(1);
    expect(safe[0].message).toContain("vendor.standing =25 -> 25");
  });
});

describe("bindSlotFunctions", () => {
  it("binds standing/willing/familiar/stat externals that read live slot state", () => {
    const state = makeState({
      vendor: makeSlot({ stats: { standing: 7, willing: -3, familiar: 2, luck: 9 } }),
    });
    const bound: Record<string, (...args: unknown[]) => unknown> = {};
    const fakeEngine = {
      bindExternalFunction(name: string, fn: (...args: unknown[]) => unknown) {
        bound[name] = fn;
      },
    };
    const { bindSlotFunctions } = createStatTags({ getCharacterSlots: () => state, getStoryId: () => "test_story" });

    bindSlotFunctions(fakeEngine as never);

    expect(Object.keys(bound).sort()).toEqual(["familiar", "standing", "stat", "willing"]);
    expect(bound.standing("vendor")).toBe(7);
    expect(bound.willing("vendor")).toBe(-3);
    expect(bound.familiar("vendor")).toBe(2);
    expect(bound.stat("vendor", "luck")).toBe(9);
  });
});
