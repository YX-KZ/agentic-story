import { describe, expect, it } from "vitest";
import { pickNext, pickPage, type NavBox } from "./spatialNav";

const box = (x: number, y: number, w = 100, h = 40): NavBox => ({ x, y, w, h });

describe("pickNext", () => {
  // A vertical list of full-width rows (the story list).
  const list = [box(0, 0, 600), box(0, 60, 600), box(0, 120, 600)];

  it("steps through a vertical list and stops at the edges", () => {
    expect(pickNext(list[0], list, "down")).toBe(1);
    expect(pickNext(list[1], list, "down")).toBe(2);
    expect(pickNext(list[2], list, "down")).toBe(-1); // no wrap
    expect(pickNext(list[1], list, "up")).toBe(0);
    expect(pickNext(list[0], list, "up")).toBe(-1);
    expect(pickNext(list[1], list, "left")).toBe(-1);
  });

  it("moves between side-by-side buttons (Continue / New Game)", () => {
    const cont = box(0, 0, 120);
    const fresh = box(140, 0, 120);
    expect(pickNext(cont, [cont, fresh], "right")).toBe(1);
    expect(pickNext(fresh, [cont, fresh], "left")).toBe(0);
  });

  it("prefers the aligned element below over a nearer off-axis one", () => {
    const from = box(0, 0);
    const alignedFar = box(0, 200);
    const offAxisNear = box(400, 60);
    expect(pickNext(from, [offAxisNear, alignedFar], "down")).toBe(1);
  });

  it("still reaches a lone off-axis element when nothing is aligned", () => {
    // New Game (right) → the only thing below is the left-aligned toggle.
    const newGame = box(140, 0, 120);
    const toggle = box(0, 80, 160);
    expect(pickNext(newGame, [toggle], "down")).toBe(0);
  });

  it("pickPage jumps ~a screenful along the neighbour chain, clamped at the end", () => {
    // 30 rows, 60px apart.
    const rows = Array.from({ length: 30 }, (_, i) => box(0, i * 60, 600));
    // Page of 400px from row 0 → first row ≥400px below = row 7 (420px).
    expect(pickPage(rows[0], rows, "down", 400)).toBe(7);
    // From near the end: stops at the last row instead of failing.
    expect(pickPage(rows[27], rows, "down", 400)).toBe(29);
    expect(pickPage(rows[29], rows, "down", 400)).toBe(-1);
    // Up works symmetrically.
    expect(pickPage(rows[10], rows, "up", 400)).toBe(3);
  });

  it("same-row siblings are not 'below' even with sub-pixel jitter", () => {
    const a = box(0, 0);
    const b = box(150, 0.5);
    expect(pickNext(a, [b], "down")).toBe(-1);
    expect(pickNext(a, [b], "right")).toBe(0);
  });
});
