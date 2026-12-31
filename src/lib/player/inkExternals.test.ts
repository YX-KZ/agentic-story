import { describe, it, expect, vi } from "vitest";
import { registerInkExternals, type InkExternalCtx } from "./inkExternals";
import type { InkEngine } from "$lib/inkEngine";

// Mock the Tauri-backed store so requestDialogueInput never touches IPC.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

type Handler = (...args: unknown[]) => Promise<unknown>;

/** Minimal engine stub: records registered handlers, answers tag/var reads. */
function makeEngineStub() {
  const handlers = new Map<string, Handler>();
  const vars = new Map<string, unknown>();
  const jumps: string[] = [];
  const stub = {
    registerAsyncHandler: (name: string, fn: Handler) => { handlers.set(name, fn); },
    getCurrentTags: () => ({}),
    clearTagsByPrefix: () => {},
    clearSceneHolds: () => {},
    setVariable: (name: string, value: unknown) => { vars.set(name, value); },
    getVariable: (name: string) => vars.get(name) ?? null,
    jumpToKnot: (knot: string) => { jumps.push(knot); },
  };
  return { stub: stub as unknown as InkEngine, handlers, vars, jumps };
}

function makeCtx(overrides: Partial<Record<string, unknown>> = {}): InkExternalCtx & {
  calls: string[];
  pendingRoute: { value: string | null };
} {
  const calls: string[] = [];
  const pendingRoute: { value: string | null } = { value: null };
  return {
    calls,
    pendingRoute,
    media: {
      resolveAndApply: async (source: string) => { calls.push(`media:${source}`); },
      clearNow: () => calls.push("clearNow"),
      cycle: (d: number) => calls.push(`cycle:${d}`),
      random: () => calls.push("random"),
    },
    hud: {
      isActionInFlight: () => (overrides.hudInFlight as boolean) ?? false,
      getPendingRoute: () => pendingRoute.value,
      setPendingRoute: (r: string) => { pendingRoute.value = r; },
    },
    fw: {
      getTimer: () => null,
      getMetronome: () => null,
      getPacing: () => null,
      getQte: () => null,
      getSound: () => null,
    },
    fx: {
      shake: (i: unknown, d: unknown) => calls.push(`shake:${i}:${d}`),
      flash: (c: unknown, d: unknown) => calls.push(`flash:${c}:${d}`),
    },
    pipeline: {
      disarmTimerDestination: (r: string) => calls.push(`disarm:${r}`),
      invalidateSpeculation: (r: string) => calls.push(`invalidate:${r}`),
    },
  };
}

// The 1.x EXTERNAL surface wired by registerInkExternals. It only
// grows (AGENTS.md §1): removing a name here is a breaking change.
const EXPECTED_EXTERNALS = [
  "dialogue_text",
  "media",
  "media_video",
  "clear_media",
  "media_next",
  "media_prev",
  "media_random",
  "hud_route",
  "timer_cancel",
  "timer_pause",
  "timer_resume",
  "timer_stop",
  "metronome_set_bpm",
  "metronome_stop",
  "pacing_pause",
  "pacing_speed",
  "screen_shake",
  "screen_flash",
  "qte_prompt",
  "qte_sequence",
  "qte_mash",
  "qte_choice",
];

describe("registerInkExternals", () => {
  it("registers the full framework EXTERNAL surface", () => {
    const { stub, handlers } = makeEngineStub();
    registerInkExternals(stub, makeCtx());
    for (const name of EXPECTED_EXTERNALS) {
      expect(handlers.has(name), `missing EXTERNAL: ${name}`).toBe(true);
    }
    expect(handlers.size).toBe(EXPECTED_EXTERNALS.length);
  });

  it("routes media externals through the shared ctx callbacks", async () => {
    const { stub, handlers } = makeEngineStub();
    const ctx = makeCtx();
    registerInkExternals(stub, ctx);

    await handlers.get("media")!("street corner");
    await handlers.get("clear_media")!();
    await handlers.get("media_next")!();
    await handlers.get("media_prev")!();
    await handlers.get("media_random")!();

    expect(ctx.calls).toEqual([
      "media:street corner",
      "clearNow",
      "cycle:1",
      "cycle:-1",
      "random",
    ]);
  });

  it("media_next/prev/random pass a # media_type: set before the call", async () => {
    const { stub, handlers } = makeEngineStub();
    (stub as unknown as { getCurrentTags: () => Record<string, string> }).getCurrentTags = () => ({
      media_type: "video",
    });
    const seen: unknown[] = [];
    const ctx = makeCtx();
    ctx.media.cycle = (d: number, t?: string | null) => { seen.push(`cycle:${d}:${t}`); };
    ctx.media.random = (t?: string | null) => { seen.push(`random:${t}`); };
    registerInkExternals(stub, ctx);
    await handlers.get("media_next")!();
    await handlers.get("media_prev")!();
    await handlers.get("media_random")!();
    expect(seen).toEqual(["cycle:1:video", "cycle:-1:video", "random:video"]);
  });

  it("media() with a non-string or empty source is a no-op", async () => {
    const { stub, handlers } = makeEngineStub();
    const ctx = makeCtx();
    registerInkExternals(stub, ctx);
    await handlers.get("media")!("");
    await handlers.get("media")!(undefined);
    expect(ctx.calls).toEqual([]);
  });

  it("media_video() forces type video over a # media_type: and consumes the options", async () => {
    const { stub, handlers } = makeEngineStub();
    let tags: Record<string, string> = { media_type: "photo", media_loop: "3" };
    const cleared: string[] = [];
    const s = stub as unknown as {
      getCurrentTags: () => Record<string, string>;
      clearTagsByPrefix: (p: string) => void;
    };
    s.getCurrentTags = () => tags;
    s.clearTagsByPrefix = (p: string) => { cleared.push(p); tags = {}; };
    const seen: Array<{ source: string; type: unknown; loop: unknown }> = [];
    const ctx = makeCtx();
    ctx.media.resolveAndApply = async (source: string, opts) => {
      seen.push({ source, type: opts.type, loop: opts.loop });
    };
    registerInkExternals(stub, ctx);

    await handlers.get("media_video")!("a short looping clip");
    expect(seen).toEqual([{ source: "a short looping clip", type: "video", loop: "3" }]);
    expect(cleared).toEqual(["media_"]);

    // media() itself still honors the tag as written (no override).
    tags = { media_type: "photo" };
    await handlers.get("media")!("a street");
    expect(seen[1]).toMatchObject({ source: "a street", type: "photo" });
  });

  it("media_video() with a non-string or empty source is a no-op", async () => {
    const { stub, handlers } = makeEngineStub();
    const ctx = makeCtx();
    registerInkExternals(stub, ctx);
    await handlers.get("media_video")!("");
    await handlers.get("media_video")!(undefined);
    expect(ctx.calls).toEqual([]);
  });

  it("hud_route stores the first route only, and only during a HUD action", async () => {
    const { stub, handlers } = makeEngineStub();
    const outside = makeCtx();
    registerInkExternals(stub, outside);
    await handlers.get("hud_route")!("-> somewhere");
    expect(outside.pendingRoute.value).toBeNull();

    const { stub: stub2, handlers: handlers2 } = makeEngineStub();
    const inside = makeCtx({ hudInFlight: true });
    registerInkExternals(stub2, inside);
    await handlers2.get("hud_route")!("-> first_target");
    await handlers2.get("hud_route")!("-> second_target");
    expect(inside.pendingRoute.value).toBe("first_target");
  });

  it("screen effects fire through ctx.fx and resolve immediately", async () => {
    const { stub, handlers } = makeEngineStub();
    const ctx = makeCtx();
    registerInkExternals(stub, ctx);
    await expect(handlers.get("screen_shake")!(0.5, 400)).resolves.toBe("");
    await expect(handlers.get("screen_flash")!("red", 150)).resolves.toBe("");
    expect(ctx.calls).toEqual(["shake:0.5:400", "flash:red:150"]);
  });

  it("pacing_pause takes SECONDS (decimals allowed) and waits that many ms", async () => {
    const { stub, handlers } = makeEngineStub();
    const ctx = makeCtx();
    const waited: number[] = [];
    ctx.fw.getPacing = () => ({ pause: async (ms: number) => { waited.push(ms); } }) as never;
    registerInkExternals(stub, ctx);
    await handlers.get("pacing_pause")!(2);
    await handlers.get("pacing_pause")!(1.5);
    await handlers.get("pacing_pause")!("0.25");
    // Not a positive number of seconds: ignored (logged), never a wait.
    await handlers.get("pacing_pause")!("long");
    await handlers.get("pacing_pause")!(0);
    await handlers.get("pacing_pause")!(undefined);
    expect(waited).toEqual([2000, 1500, 250]);
  });

  it("timer externals disarm the destination and invalidate speculation", async () => {
    const { stub, handlers } = makeEngineStub();
    const ctx = makeCtx();
    registerInkExternals(stub, ctx);
    await handlers.get("timer_cancel")!();
    await handlers.get("timer_stop")!();
    expect(ctx.calls).toEqual([
      "disarm:timer_cancel()",
      "invalidate:timer cancelled",
      "disarm:timer_stop()",
      "invalidate:timers stopped",
    ]);
  });

  it("qte externals are no-ops without a QTE manager", async () => {
    const { stub, handlers, jumps, vars } = makeEngineStub();
    registerInkExternals(stub, makeCtx());
    await handlers.get("qte_prompt")!("confirm", "short", "-> fail_knot");
    expect(jumps).toEqual([]);
    expect(vars.size).toBe(0);
  });
});
