import { describe, it, expect, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { createPipelineTimer } from "./pipelineTimer";

/** Deterministic clock: each call to now() returns the next queued value. */
function makeClock(...ticks: number[]) {
  let i = 0;
  return () => {
    const v = ticks[Math.min(i, ticks.length - 1)];
    i++;
    return v;
  };
}

describe("createPipelineTimer", () => {
  beforeEach(() => {
    transparencyLogs.set([]);
  });

  it("records start/end steps with durations relative to pipeline start", () => {
    // start=100; startStep@110; endStep@130; finish@140
    const timer = createPipelineTimer("test", makeClock(100, 110, 130, 140));
    timer.startStep("llmCall");
    timer.endStep({ tokens: 42 });
    const result = timer.finish();

    expect(result.totalMs).toBe(40);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toMatchObject({
      name: "llmCall",
      startMs: 10,
      endMs: 30,
      durationMs: 20,
      meta: { tokens: 42 },
    });
  });

  it("auto-closes the previous step when a new one starts", () => {
    // start=0; startStep(a)@10; startStep(b)@25 (closes a@25, opens b@25... two now() calls); finish@40
    const timer = createPipelineTimer("test", makeClock(0, 10, 25, 25, 40, 40));
    timer.startStep("a");
    timer.startStep("b");
    const result = timer.finish();

    expect(result.steps.map(s => s.name)).toEqual(["a", "b"]);
    expect(result.steps[0].durationMs).toBe(15); // a: 10 → 25
    expect(result.steps[0].meta).toBeUndefined();
  });

  it("finish() closes a dangling open step", () => {
    const timer = createPipelineTimer("test", makeClock(0, 5, 30, 30));
    timer.startStep("open");
    const result = timer.finish();
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].name).toBe("open");
    expect(result.steps[0].endMs).toBe(30);
  });

  it("endStep without an open step is a no-op", () => {
    const timer = createPipelineTimer("test", makeClock(0, 10));
    timer.endStep();
    const result = timer.finish();
    expect(result.steps).toHaveLength(0);
  });

  it("timeAsync records overlapping spans without touching the open step", async () => {
    // start=0; open umbrella@5; spanA start@10; spanB start@12;
    // spanB end@30; spanA end@50; close umbrella@60; finish@60
    const timer = createPipelineTimer("test", makeClock(0, 5, 10, 12, 30, 50, 60, 60));
    timer.startStep("umbrella");
    let resolveA!: (v: string) => void;
    let resolveB!: (v: string) => void;
    const spanA = timer.timeAsync("a", new Promise<string>((r) => { resolveA = r; }));
    const spanB = timer.timeAsync("b", new Promise<string>((r) => { resolveB = r; }));
    resolveB("b-done");
    await expect(spanB).resolves.toBe("b-done");
    resolveA("a-done");
    await expect(spanA).resolves.toBe("a-done");
    timer.endStep();
    const result = timer.finish();

    // Spans record on settle (b before a); the umbrella step still closes
    // with its own full duration — spans never disturb the sequential cursor.
    expect(result.steps.map((s) => s.name)).toEqual(["b", "a", "umbrella"]);
    expect(result.steps.find((s) => s.name === "b")?.durationMs).toBe(18); // 12 → 30
    expect(result.steps.find((s) => s.name === "a")?.durationMs).toBe(40); // 10 → 50
    expect(result.steps.find((s) => s.name === "umbrella")?.durationMs).toBe(55); // 5 → 60
  });

  it("timeAsync records the span even when the promise rejects", async () => {
    const timer = createPipelineTimer("test", makeClock(0, 10, 35, 40));
    await expect(timer.timeAsync("boom", Promise.reject(new Error("x")))).rejects.toThrow("x");
    const result = timer.finish();
    expect(result.steps[0]).toMatchObject({ name: "boom", durationMs: 25 });
  });

  it("logs one transparency-pane entry with per-step durations on finish", () => {
    const timer = createPipelineTimer("myPipeline", makeClock(0, 0, 100, 250));
    timer.startStep("stage");
    timer.endStep({ cached: true });
    timer.finish();

    const entries = get(transparencyLogs);
    const timing = entries.filter(e => e.source === "timing");
    expect(timing).toHaveLength(1);
    expect(timing[0].category).toBe("llm");
    expect(timing[0].message).toBe("myPipeline: 250ms");
    expect(timing[0].details).toMatchObject({
      totalMs: 250,
      steps: { stage: { durationMs: 100, cached: true } },
    });
  });
});
