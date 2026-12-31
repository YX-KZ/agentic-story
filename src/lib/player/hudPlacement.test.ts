import { describe, expect, it } from "vitest";

import {
  fitRowFontSize,
  resolveHudPlacement,
  type HudPlacementInput,
  type HudRect,
} from "./hudPlacement";

// A 1000×800 container; the column is 140×120 at x=16; the text column is
// centred 800 wide (x 100..900), so it overlaps the bar horizontally.
const COLUMN = { x: 16, w: 140, h: 120 };
const GAP = 12;
const TOP_INSET = 70;

function box(y: number, h: number, x = 100, w = 800): HudRect {
  return { x, y, w, h };
}

function input(over: Partial<HudPlacementInput> = {}): HudPlacementInput {
  return {
    containerH: 800,
    compact: false,
    column: COLUMN,
    obstacles: [],
    topInset: TOP_INSET,
    gap: GAP,
    current: null,
    frozen: false,
    ...over,
  };
}

describe("resolveHudPlacement", () => {
  it("starts as a vertically centred column when nothing is in the way", () => {
    // A short text layer at the bottom never reaches the middle.
    const r = resolveHudPlacement(input({ obstacles: [box(650, 130)] }));
    expect(r).toEqual({ mode: "column", top: 340, pending: false });
  });

  it("pushes the column up to clear the text layer it actually touches", () => {
    const r = resolveHudPlacement(input({ obstacles: [box(380, 400)] }));
    expect(r.mode).toBe("column");
    expect(r.top).toBe(380 - GAP - COLUMN.h);
  });

  it("does not move when the text column is clear of the bar horizontally", () => {
    // Wide screen: the centred text column starts well right of the bar.
    const r = resolveHudPlacement(input({ obstacles: [box(200, 580, 560, 800)] }));
    expect(r).toEqual({ mode: "column", top: 340, pending: false });
  });

  it("stays pushed up when the text layer shrinks again (the ratchet)", () => {
    const pushed = resolveHudPlacement(input({ obstacles: [box(380, 400)] }));
    const later = resolveHudPlacement(input({ obstacles: [box(650, 130)], current: pushed }));
    expect(later).toEqual({ ...pushed, pending: false });
  });

  it("creeps further up when a later scene needs more room", () => {
    const pushed = resolveHudPlacement(input({ obstacles: [box(380, 400)] }));
    const higher = resolveHudPlacement(input({ obstacles: [box(300, 480)], current: pushed }));
    expect(higher.top).toBe(300 - GAP - COLUMN.h);
    expect(higher.top).toBeLessThan(pushed.top);
  });

  it("becomes one top row when the column can't fit above the text", () => {
    const r = resolveHudPlacement(input({ obstacles: [box(150, 630)] }));
    expect(r).toEqual({ mode: "top-row", top: 0, pending: false });
  });

  it("keeps the top row once there, even with room again, until a fresh resolve", () => {
    const row = resolveHudPlacement(input({ obstacles: [box(150, 630)] }));
    const roomy = resolveHudPlacement(input({ obstacles: [box(650, 130)], current: row }));
    expect(roomy.mode).toBe("top-row");
    // A resize resolves fresh (current: null) → back to the centred column.
    const resized = resolveHudPlacement(input({ obstacles: [box(650, 130)], current: null }));
    expect(resized).toEqual({ mode: "column", top: 340, pending: false });
  });

  it("defers a move while the bar is frozen (hovered, held, or D-pad lit)", () => {
    const centred = resolveHudPlacement(input());
    const blocked = resolveHudPlacement(
      input({ obstacles: [box(380, 400)], current: centred, frozen: true }),
    );
    expect(blocked).toEqual({ ...centred, pending: true });
    const released = resolveHudPlacement(input({ obstacles: [box(380, 400)], current: centred }));
    expect(released.top).toBe(380 - GAP - COLUMN.h);
  });

  it("applies a fresh resolve even while frozen (a resize is deliberate)", () => {
    const r = resolveHudPlacement(input({ obstacles: [box(380, 400)], frozen: true }));
    expect(r.pending).toBe(false);
    expect(r.top).toBe(380 - GAP - COLUMN.h);
  });

  it("clears pieces stacked above the first one it hits", () => {
    // Choices at 420, a separate text box above them at 330.
    const r = resolveHudPlacement(input({ obstacles: [box(420, 360), box(330, 80)] }));
    expect(r.top).toBe(330 - GAP - COLUMN.h);
  });

  it("ignores zero-size obstacles (unmounted / hidden pieces)", () => {
    const r = resolveHudPlacement(input({ obstacles: [box(300, 0)] }));
    expect(r.top).toBe(340);
  });

  it("always uses the bottom row when compact", () => {
    expect(resolveHudPlacement(input({ compact: true })).mode).toBe("bottom-row");
    const pushed = resolveHudPlacement(input({ obstacles: [box(380, 400)] }));
    expect(resolveHudPlacement(input({ compact: true, current: pushed })).mode).toBe("bottom-row");
  });
});

describe("fitRowFontSize", () => {
  it("keeps the base size when every label fits", () => {
    expect(fitRowFontSize([60, 40, 80], [100, 100, 100], 14)).toBe(14);
  });

  it("shrinks every label to the one size the longest needs", () => {
    // 120px natural in a 100px slot → 14 × 100/120 ≈ 11.67 → half-pixel step 11.5.
    expect(fitRowFontSize([60, 120], [100, 100], 14)).toBe(11.5);
  });

  it("never goes below the floor (CSS ellipsizes past it)", () => {
    expect(fitRowFontSize([300], [100], 14)).toBe(11);
    expect(fitRowFontSize([300], [100], 14, 9)).toBe(9);
  });

  it("ignores unmeasured labels", () => {
    expect(fitRowFontSize([0, 50], [100, 0], 13)).toBe(13);
  });
});
