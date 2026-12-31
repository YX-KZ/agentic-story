import { describe, expect, it } from "vitest";
import {
  HOLD_FAST_INTERVAL_MS,
  HOLD_FAST_START_MS,
  HOLD_SECOND_STEP_MS,
  HOLD_TURBO_AFTER_MS,
  HOLD_TURBO_INTERVAL_MS,
  holdStep,
  initialHoldState,
  isRepeating,
  padHeldDirection,
  padHeldPage,
  type HoldRepeatState,
} from "./holdRepeat";

/** Simulate holding `dir` from t=0 to `untilMs` at 60fps; return step times. */
function holdTimeline(untilMs: number): number[] {
  let s: HoldRepeatState<"down"> = initialHoldState();
  const fired: number[] = [];
  for (let t = 0; t <= untilMs; t += 1000 / 60) {
    const r = holdStep(s, "down", t);
    s = r.state;
    if (r.fire) fired.push(Math.round(t));
  }
  return fired;
}

describe("holdStep — the app-wide hold-to-repeat curve", () => {
  it("a short tap steps exactly once", () => {
    expect(holdTimeline(120)).toEqual([0]); // a normal ~60–120ms tap
  });

  it("holding briefly buffers exactly one more step", () => {
    const steps = holdTimeline(HOLD_FAST_START_MS - 20);
    expect(steps).toHaveLength(2);
    expect(steps[1]).toBeGreaterThanOrEqual(HOLD_SECOND_STEP_MS);
  });

  it("past the threshold it repeats fast, then faster (turbo)", () => {
    const steps = holdTimeline(2000);
    // Third step starts the fast repeat at ~FAST_START.
    expect(steps[2]).toBeGreaterThanOrEqual(HOLD_FAST_START_MS);
    expect(steps[2]).toBeLessThan(HOLD_FAST_START_MS + 20);
    // Fast phase spacing ≈ FAST_INTERVAL (frame-quantized).
    const fastGap = steps[4] - steps[3];
    expect(fastGap).toBeGreaterThanOrEqual(HOLD_FAST_INTERVAL_MS);
    expect(fastGap).toBeLessThan(HOLD_FAST_INTERVAL_MS + 20);
    // Turbo phase is denser than fast.
    const turbo = steps.filter((t) => t > HOLD_TURBO_AFTER_MS + 100);
    const turboGap = turbo[2] - turbo[1];
    expect(turboGap).toBeLessThan(fastGap);
    expect(turboGap).toBeLessThan(HOLD_TURBO_INTERVAL_MS + 20);
    // A 2s hold moves a long list a LOT (vs 1 + 12 on the old 400/130 curve).
    expect(steps.length).toBeGreaterThan(40);
  });

  it("release resets; a direction change is a fresh press", () => {
    let r = holdStep(initialHoldState<string>(), "down", 0);
    r = holdStep(r.state, null, 50);
    expect(r.fire).toBe(false);
    r = holdStep(r.state, "down", 60);
    expect(r.fire).toBe(true); // fresh press, no waiting
    r = holdStep(r.state, "up", 70);
    expect(r.fire).toBe(true); // reversal = fresh press
    expect(isRepeating(r.state)).toBe(false);
  });

  it("isRepeating is false on the press, true on repeats", () => {
    let r = holdStep(initialHoldState<string>(), "down", 0);
    expect(isRepeating(r.state)).toBe(false);
    r = holdStep(r.state, "down", HOLD_SECOND_STEP_MS);
    expect(r.fire).toBe(true);
    expect(isRepeating(r.state)).toBe(true);
  });
});

function pad(pressed: number[] = [], axes: number[] = [0, 0, 0, 0]) {
  const buttons = Array.from({ length: 16 }, (_, i) => ({
    pressed: pressed.includes(i),
    value: pressed.includes(i) ? 1 : 0,
    touched: false,
  }));
  return { buttons, axes } as unknown as Gamepad;
}

describe("padHeldDirection — one way to read a pad", () => {
  it("D-pad wins over the stick", () => {
    expect(padHeldDirection(pad([12], [0, 0.9]))).toBe("up");
  });

  it("stick: dead zone, dominant axis only", () => {
    expect(padHeldDirection(pad([], [0.2, 0.2]))).toBeNull();
    expect(padHeldDirection(pad([], [0.5, 0.9]))).toBe("down");
    expect(padHeldDirection(pad([], [-0.9, 0.5]))).toBe("left");
  });

  it("vertical mode ignores left/right entirely", () => {
    expect(padHeldDirection(pad([14]), { axes: "vertical" })).toBeNull();
    expect(padHeldDirection(pad([], [0.9, 0]), { axes: "vertical" })).toBeNull();
    expect(padHeldDirection(pad([], [0.9, 0.5]), { axes: "vertical" })).toBe("down");
  });

  it("stick: false reads the D-pad only (the word wheel owns the stick)", () => {
    expect(padHeldDirection(pad([], [0, 0.9]), { stick: false })).toBeNull();
    expect(padHeldDirection(pad([], [-0.9, 0]), { stick: false })).toBeNull();
    expect(padHeldDirection(pad([13]), { stick: false })).toBe("down");
    expect(padHeldDirection(pad([14], [0, 0.9]), { stick: false })).toBe("left");
  });
});

describe("padHeldPage — bumpers page", () => {
  it("left bumper pages up, right bumper pages down", () => {
    expect(padHeldPage(pad([4]))).toBe("up"); // LB
    expect(padHeldPage(pad([5]))).toBe("down"); // RB
    expect(padHeldPage(pad([]))).toBeNull();
  });

  it("triggers never page: LT is push-to-talk, RT is reserved", () => {
    expect(padHeldPage(pad([6]))).toBeNull(); // LT
    expect(padHeldPage(pad([7]))).toBeNull(); // RT
  });
});
