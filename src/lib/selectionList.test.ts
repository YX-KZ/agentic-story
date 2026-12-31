import { describe, expect, it } from "vitest";
import { ensureVisibleScrollTop, moveIndex } from "./selectionList";

describe("moveIndex — wrapping list cursor", () => {
  it("moves within bounds", () => {
    expect(moveIndex(1, 1, 5)).toBe(2);
    expect(moveIndex(3, -2, 5)).toBe(1);
  });

  it("wraps in both directions", () => {
    expect(moveIndex(4, 1, 5)).toBe(0);
    expect(moveIndex(0, -1, 5)).toBe(4);
    expect(moveIndex(0, -7, 5)).toBe(3);
  });

  it("returns 0 for an empty list", () => {
    expect(moveIndex(3, 1, 0)).toBe(0);
  });
});

describe("ensureVisibleScrollTop", () => {
  // 10 rows of 40px in a 120px viewport (3 visible).
  it("keeps the scroll unchanged when the row is visible", () => {
    expect(ensureVisibleScrollTop(1, 40, 120, 0)).toBe(0);
  });

  it("scrolls down just enough when the row is below the viewport", () => {
    expect(ensureVisibleScrollTop(3, 40, 120, 0)).toBe(40); // row bottom 160 → top 40
  });

  it("scrolls up to the row top when the row is above the viewport", () => {
    expect(ensureVisibleScrollTop(0, 40, 120, 200)).toBe(0);
    expect(ensureVisibleScrollTop(2, 40, 120, 200)).toBe(80);
  });
});
