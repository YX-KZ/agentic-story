/**
 * Speculation cache-key tests: the key must be stable for identical inputs
 * and diverge for ANY input change — that property is what makes speculative
 * pre-generation safe (a stale speculation can never be consumed).
 */

import { describe, it, expect } from "vitest";
import { fnv1a, speculationKey } from "./speculation";

describe("fnv1a", () => {
  it("is deterministic and format-stable", () => {
    expect(fnv1a("hello")).toBe(fnv1a("hello"));
    expect(fnv1a("hello")).toMatch(/^[0-9a-f]{8}$/);
    expect(fnv1a("")).toMatch(/^[0-9a-f]{8}$/);
  });

  it("differs for different inputs", () => {
    expect(fnv1a("hello")).not.toBe(fnv1a("hello ")); // trailing space matters
    expect(fnv1a("a")).not.toBe(fnv1a("b"));
  });
});

describe("speculationKey", () => {
  const base = () => speculationKey("system prompt", "user prompt", 3, 0.7, 400);

  it("is stable across calls with identical inputs", () => {
    expect(base()).toBe(base());
  });

  it("diverges when any component changes", () => {
    expect(speculationKey("system prompt!", "user prompt", 3, 0.7, 400)).not.toBe(base());
    expect(speculationKey("system prompt", "user prompt!", 3, 0.7, 400)).not.toBe(base());
    expect(speculationKey("system prompt", "user prompt", 4, 0.7, 400)).not.toBe(base());
    expect(speculationKey("system prompt", "user prompt", 3, 0.8, 400)).not.toBe(base());
    expect(speculationKey("system prompt", "user prompt", 3, 0.7, 500)).not.toBe(base());
  });

  it("guards section boundaries (no concatenation ambiguity)", () => {
    // "ab" + "c" must not collide with "a" + "bc"
    expect(speculationKey("ab", "c", 3, 0.7, 400)).not.toBe(speculationKey("a", "bc", 3, 0.7, 400));
  });

  it("treats undefined slot distinctly from slot 0", () => {
    expect(speculationKey("s", "u", undefined, 0.7, 400)).not.toBe(speculationKey("s", "u", 0, 0.7, 400));
  });
});
