import { describe, it, expect, vi, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { createInkTimerTag, startInkGapTimer, type InkTimerTagCtx } from "./inkTimerTag";
import { TimerManager as RealTimerManager, type TimerManager, type TimerOptions, type TimerHandle } from "$lib/timer";
import type { InkEngine, StoryChoice } from "$lib/inkEngine";

function fakeEngine(overrides: Partial<Record<string, unknown>> = {}) {
  const jumps: string[] = [];
  const holds: Array<{ key: string; label: string }> = [];
  const engine = {
    getCurrentTags: () => ({}),
    getCurrentStitchPath: () => "scene.moment",
    jumpToKnot: (knot: string) => {
      jumps.push(knot);
    },
    acquireSceneHold: (key: string, label: string) => {
      holds.push({ key, label });
    },
    ...overrides,
  } as unknown as InkEngine;
  return { engine, jumps, holds };
}

function fakeManager(createResult: "handle" | "null" = "handle") {
  const created: TimerOptions[] = [];
  let started = 0;
  const manager = {
    create: (options: TimerOptions): TimerHandle | null => {
      created.push(options);
      if (createResult === "null") return null;
      return {
        id: `t${created.length}`,
        start: () => {
          started++;
        },
      } as unknown as TimerHandle;
    },
  } as unknown as TimerManager;
  return { manager, created, startedCount: () => started };
}

interface Harness {
  ctx: InkTimerTagCtx;
  calls: string[];
  armed: Array<{ destination: string; name: string }>;
  advanceResolve: () => void;
}

function makeCtx(
  engine: InkEngine | null,
  manager: TimerManager | null,
  overrides: Partial<InkTimerTagCtx> = {}
): Harness {
  const calls: string[] = [];
  const armed: Array<{ destination: string; name: string }> = [];
  let advanceResolve: () => void = () => {};
  const ctx: InkTimerTagCtx = {
    getTimerManager: () => manager,
    getEngine: () => engine,
    getSoundPlayer: () => null,
    getCurrentKnot: () => "the_knot",
    supersedeActivePipeline: (reason) => calls.push(`supersede:${reason}`),
    disarmTimerDestination: (reason) => calls.push(`disarm:${reason}`),
    stackCurrentUtterance: () => calls.push("stack"),
    setSameKnotContinuation: (v) => calls.push(`sameKnot:${v}`),
    getPriorUtterancesCount: () => 1,
    getChoices: () => [{ text: "stay" }] as unknown as StoryChoice[],
    setHeldChoices: () => calls.push("holdChoices"),
    advanceAndCollect: () =>
      new Promise<void>((resolve) => {
        calls.push("advance");
        advanceResolve = resolve;
      }),
    maybeStartSpeculation: () => calls.push("speculate"),
    setArmedTimer: (destination, name) => armed.push({ destination, name }),
    ...overrides,
  };
  return { ctx, calls, armed, advanceResolve: () => advanceResolve() };
}

beforeEach(() => {
  transparencyLogs.set([]);
});

describe("createInkTimerFromTag", () => {
  it("creates a knot-scoped auto-named passive gate, arms speculation, and holds the scene", () => {
    const { engine, holds } = fakeEngine();
    const { manager, created, startedCount } = fakeManager();
    const { ctx, armed } = makeCtx(engine, manager);
    const { createInkTimerFromTag } = createInkTimerTag(ctx);

    createInkTimerFromTag("10 -> next_scene", { idle: false });

    expect(created[0]).toMatchObject({
      name: "__timer_gate_0",
      duration: 10_000, // seconds → ms
      scope: "knot",
      ownerPath: "the_knot",
      idle: false,
    });
    expect(startedCount()).toBe(1);
    expect(holds).toEqual([{ key: "timer:t1", label: "__timer_gate_0 -> next_scene" }]);
    expect(armed).toEqual([{ destination: "next_scene", name: "__timer_gate_0" }]);
  });

  it("warns and creates nothing for # timer_idle: without the gate form", () => {
    const { engine } = fakeEngine();
    const { manager, created } = fakeManager();
    const { ctx } = makeCtx(engine, manager);
    const { createInkTimerFromTag } = createInkTimerTag(ctx);

    createInkTimerFromTag("silence_clock", { idle: true });

    expect(created).toEqual([]);
    const warnings = get(transparencyLogs).filter(
      (e) => e.category === "timer" && e.severity === "warning"
    );
    expect(warnings[0].message).toContain("# timer_idle: needs the gate form");
  });

  it("defaults idle gates to stitch scope with the stitch as owner", () => {
    const { engine } = fakeEngine();
    const { manager, created } = fakeManager();
    const { ctx } = makeCtx(engine, manager);
    const { createInkTimerFromTag } = createInkTimerTag(ctx);

    createInkTimerFromTag("8 -> idle_rotation", { idle: true });

    expect(created[0]).toMatchObject({
      name: "__timer_idle_0",
      scope: "stitch",
      ownerPath: "scene.moment",
      idle: true,
    });
  });

  it("honors sticky appearance/scope tags and # timer_fail: on a named timer", () => {
    const { engine } = fakeEngine({
      getCurrentTags: () => ({
        timer_style: "arc",
        timer_scope: "story",
        timer_urgency: "pulse",
        timer_position: "top",
        timer_visible: "false",
        timer_warning: "3",
      }),
    });
    const { manager, created } = fakeManager();
    const { ctx, armed } = makeCtx(engine, manager);
    const { createInkTimerFromTag } = createInkTimerTag(ctx);

    createInkTimerFromTag("bomb", { idle: false, timerDuration: "20", timerFail: "-> boom" });

    expect(created[0]).toMatchObject({
      name: "bomb",
      duration: 20_000,
      scope: "story",
      style: "arc",
      position: "top",
      urgency: "pulse",
      visible: false,
      warningAt: 3000,
    });
    expect(armed).toEqual([{ destination: "boom", name: "bomb" }]);
  });

  it("onComplete supersedes, keeps the interrupted line, jumps, then advances and re-speculates", async () => {
    const { engine, jumps } = fakeEngine();
    const { manager, created } = fakeManager();
    const harness = makeCtx(engine, manager);
    const { createInkTimerFromTag } = createInkTimerTag(harness.ctx);

    createInkTimerFromTag("5 -> timeout_scene", { idle: false });
    created[0].onComplete!();

    expect(harness.calls.slice(0, 5)).toEqual([
      "supersede:timer fired -> timeout_scene",
      "disarm:timer fired",
      "stack",
      "sameKnot:true",
      "holdChoices",
    ]);
    expect(jumps).toEqual(["timeout_scene"]);
    expect(harness.calls).toContain("advance");
    harness.advanceResolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.calls[harness.calls.length - 1]).toBe("speculate");
  });

  it("arms nothing and takes no hold when the manager rejects the duration", () => {
    const { engine, holds } = fakeEngine();
    const { manager } = fakeManager("null");
    const { ctx, armed } = makeCtx(engine, manager);
    const { createInkTimerFromTag } = createInkTimerTag(ctx);

    createInkTimerFromTag("nonsense -> somewhere", { idle: false });

    expect(holds).toEqual([]);
    expect(armed).toEqual([]);
  });
});


describe("startInkGapTimer (monologue # gap: as a standard timer)", () => {
  it("creates a knot-scoped story timer taking a number as MILLISECONDS", () => {
    const manager = new RealTimerManager();
    const t = startInkGapTimer({ timerManager: manager, tags: {}, delay: 2000, ownerKnot: "room", onDone: () => {} });
    const [state] = manager.getActiveTimers();
    expect(state.durationMs).toBe(2000);
    expect(state.scope).toBe("knot");
    expect(state.ownerPath).toBe("room");
    expect(state.visible).toBe(true);
    expect(state.running).toBe(true);
    t.cancel();
    expect(manager.getActiveTimers()).toHaveLength(0);
    manager.destroy();
  });

  it("resolves a preset against the player's range and honours # timer_visible: false", () => {
    const manager = new RealTimerManager({
      ranges: {
        very_short: { min: 2.3, max: 2.5 }, short: { min: 8, max: 15 }, medium: { min: 15, max: 30 },
        long: { min: 30, max: 70 }, very_long: { min: 60, max: 120 }, marathon: { min: 150, max: 400 },
      },
      pause_on_blur: false,
    });
    startInkGapTimer({ timerManager: manager, tags: { timer_visible: "false", timer_style: "arc" }, delay: "very_short", ownerKnot: "room", onDone: () => {} });
    const [state] = manager.getActiveTimers();
    expect(state.durationMs).toBeGreaterThanOrEqual(2300);
    expect(state.durationMs).toBeLessThanOrEqual(2500);
    expect(state.visible).toBe(false);
    expect(state.style).toBe("arc");
    manager.destroy();
  });

  it("falls back to a silent setTimeout without a manager (preset drawn from the defaults)", () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    startInkGapTimer({ timerManager: null, tags: {}, delay: "very_short", ownerKnot: null, onDone });
    vi.advanceTimersByTime(900);
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2200);
    expect(onDone).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
