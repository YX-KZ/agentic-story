import { describe, expect, it } from "vitest";
import {
  LOAD_STEP_LABELS,
  createStoryLoadTracker,
  initialLoadSteps,
  storyEngineSlots,
  type LoadSteps,
} from "./storyLoad";

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe("story load tracker", () => {
  it("lets steps overlap: the engine can load while the story compiles", () => {
    const c = clock();
    const seen: LoadSteps[] = [];
    const load = createStoryLoadTracker({ now: c.now, onChange: (s) => seen.push(s) });

    load.begin("engine");
    load.begin("story");
    expect(load.steps()).toMatchObject({ engine: "active", story: "active", characters: "pending" });

    c.advance(120);
    load.done("story");
    expect(load.steps()).toMatchObject({ engine: "active", story: "done" });

    c.advance(9000);
    load.done("engine");

    const summary = load.summary();
    expect(summary.details.steps.story).toEqual({ startMs: 0, durationMs: 120 });
    expect(summary.details.steps.engine).toEqual({ startMs: 0, durationMs: 9120 });
    // Every change was published as a copy, never the live object.
    expect(seen).toHaveLength(4);
    expect(seen[0]).not.toBe(seen[1]);
  });

  it("measures from the Play press when the origin is given", () => {
    const c = clock(5000);
    // Play was pressed 2 s before the player mounted.
    const load = createStoryLoadTracker({ now: c.now, originMs: 3000 });
    load.begin("story");
    c.advance(100);
    load.done("story");
    c.advance(400);

    const summary = load.summary();
    expect(summary.totalMs).toBe(2500);
    expect(summary.message).toBe("Story ready in 2.5 s");
    expect(summary.details.steps.story).toEqual({ startMs: 2000, durationMs: 100 });
  });

  it("ignores repeated begin and done, and ticks a step that never began", () => {
    const c = clock();
    const load = createStoryLoadTracker({ now: c.now });
    load.begin("memories");
    c.advance(50);
    load.begin("memories"); // a second announcement must not move the start
    c.advance(50);
    load.done("memories");
    load.done("memories");
    load.done("save"); // never began: an instant step
    load.begin("save"); // already done: stays done

    const { spans } = load.summary();
    expect(spans.filter((s) => s.name === "memories")).toEqual([
      { name: "memories", startMs: 0, durationMs: 100 },
    ]);
    expect(spans.find((s) => s.name === "save")?.durationMs).toBe(0);
    expect(load.steps().save).toBe("done");
  });

  it("times a span even when the work fails", async () => {
    const c = clock();
    const load = createStoryLoadTracker({ now: c.now });
    await expect(
      load.span("compile", async () => {
        c.advance(80);
        throw new Error("compile failed");
      })
    ).rejects.toThrow("compile failed");
    expect(load.summary().details.steps.compile).toEqual({ startMs: 0, durationMs: 80 });
  });

  it("lists spans in the order they started", async () => {
    const c = clock();
    const load = createStoryLoadTracker({ now: c.now });
    load.begin("engine");
    c.advance(10);
    await load.span("compile", () => { c.advance(90); });
    load.done("engine");
    expect(load.summary().spans.map((s) => s.name)).toEqual(["engine", "compile"]);
  });

  it("has a label for every step and starts with all of them pending", () => {
    const steps = initialLoadSteps();
    expect(LOAD_STEP_LABELS.map((s) => s.id).sort()).toEqual(Object.keys(steps).sort());
    expect(new Set(Object.values(steps))).toEqual(new Set(["pending"]));
  });
});

describe("storyEngineSlots", () => {
  // Must match ensure_dialogue_slots in Rust: 3 + clamp(cast, 1, cap).
  it("is 3 infrastructure slots plus the cast, capped", () => {
    expect(storyEngineSlots(1, 4)).toBe(4);
    expect(storyEngineSlots(2, 4)).toBe(5);
    expect(storyEngineSlots(4, 4)).toBe(7);
    expect(storyEngineSlots(9, 4)).toBe(7);
  });

  it("never goes below one dialogue slot", () => {
    expect(storyEngineSlots(0, 4)).toBe(4);
    expect(storyEngineSlots(3, 0)).toBe(4);
    expect(storyEngineSlots(Number.NaN, Number.NaN)).toBe(4);
  });
});
