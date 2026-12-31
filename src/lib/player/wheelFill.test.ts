import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("$lib/bridge", () => ({
  simpleCompletion: vi.fn(async () => "{}"),
  cancelGeneration: vi.fn(),
  GENERATION_CANCELLED: "generation-cancelled",
}));

import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { simpleCompletion } from "$lib/bridge";
import { LLM_SLOT_MEMORY_QUERY } from "./slotRegistry";
import { createWheelFill, wheelFillMaxTokens, type WheelFillCtx } from "./wheelFill";
import type { AssembledWheel, WheelFillResult, WheelSpec } from "$lib/wheel";

const SPEC: WheelSpec = {
  x: ["Back off", "Press"],
  y: ["Guarded", "Open"],
  positions: {},
  mood: "tense",
  mode: "interrogation",
  topics: ["the warehouse"],
};

function makeAssembly(assembled: Partial<AssembledWheel>): { spec: WheelSpec; assembled: AssembledWheel } {
  return {
    spec: SPEC,
    assembled: { segments: [], fillPositions: [], warnings: [], ...assembled },
  };
}

interface Harness {
  ctx: WheelFillCtx;
  state: { wheelFill: { key: string; result: WheelFillResult } | null; inFlight: boolean[] };
}

function makeHarness(assembly: ReturnType<typeof makeAssembly> | null): Harness {
  const state: Harness["state"] = { wheelFill: null, inFlight: [] };
  const ctx: WheelFillCtx = {
    getWheelAssembly: () => assembly,
    getDialogueBeat: () => ({ beat: "press about the warehouse", goal: "get the address" }),
    getCurrentTags: () => ({}),
    getScoringConfig: () => null,
    getConversationHistory: () => [{ role: "user", content: "Talk." }],
    getIsMultiPartyScene: () => false,
    getDisplayNameForSlot: (s) => s,
    getPlayerVoiceIdentity: () => "",
    setWheelFill: (v) => { state.wheelFill = v; },
    setWheelFillInFlight: (v) => { state.inFlight.push(v); },
  };
  return { ctx, state };
}

beforeEach(() => {
  vi.mocked(simpleCompletion).mockReset();
  transparencyLogs.set([]);
});

describe("runWheelFill", () => {
  it("no-ops when the wheel assembly is gone", async () => {
    const { ctx, state } = makeHarness(null);
    await createWheelFill(ctx).runWheelFill("key1");
    expect(simpleCompletion).not.toHaveBeenCalled();
    expect(state.inFlight).toHaveLength(0);
  });

  it("builds the prompt from hints/auto choices/fill positions and pins slot 1 with cachePrompt off", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue(
      JSON.stringify({ fill: [{ position: "up", text: "Where is it?" }], choices: [] })
    );
    const assembly = makeAssembly({
      segments: [
        { position: "right", kind: "say", text: "ask about the docks", source: "hint", pendingFill: true },
        { position: "left", kind: "choice", text: "Leave", source: "choice", choiceIndex: 0, autoPlaced: true },
      ],
      fillPositions: ["up"],
    });
    const { ctx, state } = makeHarness(assembly);
    await createWheelFill(ctx).runWheelFill("key1");

    expect(simpleCompletion).toHaveBeenCalledTimes(1);
    const [prompt, system, temperature, maxTokens, opts] = vi.mocked(simpleCompletion).mock.calls[0];
    expect(prompt).toContain("ask about the docks");
    expect(prompt).toContain("Leave");
    expect(prompt).toContain("press about the warehouse");
    expect(typeof system).toBe("string");
    expect(temperature).toBe(0.7);
    expect(maxTokens).toBe(320);
    expect(opts).toEqual({
      idSlot: LLM_SLOT_MEMORY_QUERY,
      cachePrompt: false,
      // The lane's cancel id — what makes the fill abortable at decision time.
      requestId: expect.any(String),
      // The grammar: positions/indexes are enums of exactly what was offered.
      responseFormat: expect.objectContaining({ type: "json_schema" }),
    });
    const offered = JSON.stringify((opts as { responseFormat: unknown }).responseFormat);
    expect(offered).toContain('"fill"');
    expect(offered).toContain('"choices"');

    expect(state.wheelFill?.key).toBe("key1");
    expect(state.wheelFill?.result.fill).toEqual([{ position: "up", text: "Where is it?" }]);
    expect(state.inFlight).toEqual([true, false]);
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((m) => m.includes("Wheel fill requested"))).toBe(true);
    expect(messages.some((m) => m.includes("Wheel fill ready"))).toBe(true);
  });

  // Regression: a room with no choices on the wheel (`# show_choices:
  // after_max`) asks for all 8 lines; the old fixed 320-token cap cut the
  // JSON mid-array, it failed to parse, and the wheel rendered empty.
  it("sizes max_tokens to a full 8-line wheel so the reply isn't truncated", async () => {
    const all = ["right", "down", "left", "up", "up_right", "down_right", "down_left", "up_left"] as const;
    vi.mocked(simpleCompletion).mockResolvedValue(JSON.stringify({ fill: [], choices: [] }));
    const { ctx } = makeHarness(makeAssembly({ fillPositions: [...all] }));
    await createWheelFill(ctx).runWheelFill("key-full");

    const maxTokens = vi.mocked(simpleCompletion).mock.calls[0][3];
    expect(maxTokens).toBe(wheelFillMaxTokens(8, 0));
    // 8 lines x (160-char text cap + JSON keys) must fit.
    expect(maxTokens).toBeGreaterThanOrEqual(8 * 60);
  });

  it("stores an empty fill under the key when the response is unparseable", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue("not json at all");
    const { ctx, state } = makeHarness(makeAssembly({ fillPositions: ["up"] }));
    await createWheelFill(ctx).runWheelFill("key2");

    expect(state.wheelFill).toEqual({ key: "key2", result: { fill: [], choices: [] } });
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((m) => m.includes("Wheel fill unparseable"))).toBe(true);
    expect(state.inFlight).toEqual([true, false]);
  });

  it("falls back to concrete segments and clears in-flight when the call throws", async () => {
    vi.mocked(simpleCompletion).mockRejectedValue(new Error("no model"));
    const { ctx, state } = makeHarness(makeAssembly({ fillPositions: ["up"] }));
    await createWheelFill(ctx).runWheelFill("key3");

    expect(state.wheelFill).toEqual({ key: "key3", result: { fill: [], choices: [] } });
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((m) => m.includes("Wheel fill failed (no model)"))).toBe(true);
    expect(state.inFlight).toEqual([true, false]);
  });

  // The player decided; the fill decorating the decision they just made is
  // moot. Cancellation must store NOTHING (a stored empty result would pin
  // the key to concrete-segments-only) and must not read as a failure.
  it("cancelWheelFill aborts cleanly: no result stored, no failure logged", async () => {
    let rejectCall!: (e: Error) => void;
    vi.mocked(simpleCompletion).mockImplementation(
      (_p, _s, _t, _m, options) =>
        new Promise((_res, rej) => {
          expect(options?.requestId).toBeTruthy(); // the lane must register it
          rejectCall = rej;
        })
    );
    const { ctx, state } = makeHarness(makeAssembly({ fillPositions: ["up"] }));
    const wheelFill = createWheelFill(ctx);
    const running = wheelFill.runWheelFill("key4");

    wheelFill.cancelWheelFill();
    // The backend answers the cancel by rejecting with the sentinel.
    rejectCall(new Error("generation-cancelled"));
    await running;

    expect(state.wheelFill).toBeNull();
    expect(state.inFlight).toEqual([true, false]);
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((m) => m.includes("Wheel fill cancelled"))).toBe(true);
    expect(messages.some((m) => m.includes("Wheel fill failed"))).toBe(false);
  });
});
