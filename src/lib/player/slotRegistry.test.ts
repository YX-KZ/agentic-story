import { describe, it, expect, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import {
  DialogueSlotRegistry,
  getSlotSnapshot,
  DIALOGUE_SLOT_BASE,
} from "./slotRegistry";
import type { SlotPlan, StreamDonePayload } from "$lib/bridge";

function makePlan(count: number, nParallel = 3 + count): SlotPlan {
  return {
    dialogue_slot_base: DIALOGUE_SLOT_BASE,
    dialogue_slot_count: count,
    n_parallel: nParallel,
    relaunched: false,
  } as SlotPlan;
}

function streamResult(partial: Partial<StreamDonePayload>): StreamDonePayload {
  return {
    text: "",
    durationMs: 0,
    ...partial,
  } as StreamDonePayload;
}

describe("DialogueSlotRegistry", () => {
  beforeEach(() => {
    transparencyLogs.set([]);
  });

  it("defaults unknown speakers to the base dialogue slot", () => {
    const reg = new DialogueSlotRegistry();
    expect(reg.slotFor("nobody")).toBe(DIALOGUE_SLOT_BASE);
    expect(reg.slotFor(undefined)).toBe(DIALOGUE_SLOT_BASE);
  });

  it("assigns dedicated slots in order and overflows onto the LAST slot", () => {
    const reg = new DialogueSlotRegistry();
    reg.plan = makePlan(2);
    const { dedicated, overflow, lastSlot, map } = reg.assignFromPlan(["a", "b", "c", "d"]);

    expect(dedicated).toEqual(["a", "b"]);
    expect(overflow).toEqual(["c", "d"]);
    expect(lastSlot).toBe(DIALOGUE_SLOT_BASE + 1);
    expect(map).toEqual({ a: 3, b: 4, c: 4, d: 4 });
    expect(reg.slotFor("a")).toBe(3);
    expect(reg.slotFor("c")).toBe(4);
    expect(reg.slotFor("d")).toBe(4);
  });

  it("throws when assigning without a plan", () => {
    const reg = new DialogueSlotRegistry();
    expect(() => reg.assignFromPlan(["a"])).toThrow();
  });

  it("logs a swap only when a shared slot changes characters", () => {
    const reg = new DialogueSlotRegistry();
    reg.markOccupant(4, "b");
    reg.noteUse("b", 4); // same occupant — no log
    expect(get(transparencyLogs).filter(e => e.source === "dialogue_slots")).toHaveLength(0);

    reg.noteUse("c", 4); // swap — logs the KV reprocess
    const swaps = get(transparencyLogs).filter(e => e.source === "dialogue_slots");
    expect(swaps).toHaveLength(1);
    expect(swaps[0].message).toContain("Slot 4 swap: b → c");
  });

  it("warns once when generation degrades vs baseline with many slots", () => {
    const reg = new DialogueSlotRegistry();
    reg.plan = makePlan(3, 6); // n_parallel > 4 required for the heuristic
    const fast = streamResult({ tokenCount: 100, durationMs: 1000, timeToFirstTokenMs: 0 }); // 10 ms/tok
    const slow = streamResult({ tokenCount: 100, durationMs: 30000, timeToFirstTokenMs: 0 }); // 300 ms/tok

    reg.logStreamDiagnostics(fast);
    reg.logStreamDiagnostics(fast);
    reg.logStreamDiagnostics(fast);
    expect(get(transparencyLogs).filter(e => e.severity === "warning")).toHaveLength(0);

    reg.logStreamDiagnostics(slow);
    reg.logStreamDiagnostics(slow);
    const warnings = get(transparencyLogs).filter(e => e.severity === "warning");
    expect(warnings).toHaveLength(1); // once per session, not per sample
    expect(warnings[0].message).toContain("lowering Characters Ready at Once");
  });
});

describe("getSlotSnapshot", () => {
  it("finds a slot by id in a /slots payload", () => {
    const slots = [{ id: 3, prompt_chars: 10 }, { id: 4, prompt_chars: 20 }];
    expect(getSlotSnapshot(slots, 4)?.prompt_chars).toBe(20);
    expect(getSlotSnapshot(slots, 9)).toBeUndefined();
    expect(getSlotSnapshot("not an array", 3)).toBeUndefined();
  });
});
