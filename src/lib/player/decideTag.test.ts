import { describe, it, expect, vi, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";

// Mock the classifier so no LLM call fires; each test configures the verdict.
vi.mock("$lib/decide", () => ({
  decideCategory: vi.fn(async () => ({ index: -1, label: "", fallback: false, reasoning: "" })),
}));

import { decideCategory } from "$lib/decide";
import { createDecideTag } from "./decideTag";
import type { InkEngine } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";

function fakeEngine(vars: Record<string, unknown> = {}) {
  const jumps: string[] = [];
  const engine = {
    getVariable: (name: string) => (name in vars ? vars[name] : null),
    setVariable: (name: string, v: unknown) => {
      vars[name] = v;
    },
    jumpToKnot: (knot: string) => {
      jumps.push(knot);
    },
  } as unknown as InkEngine;
  return { engine, vars, jumps };
}

function decideLogs(severity?: string) {
  return get(transparencyLogs).filter(
    (e) => e.source === "decide" && (!severity || e.severity === severity)
  );
}

beforeEach(() => {
  transparencyLogs.set([]);
  vi.mocked(decideCategory)
    .mockReset()
    .mockResolvedValue({ index: -1, label: "", fallback: false, reasoning: "none" });
});

describe("processDecideTag", () => {
  it("warns and skips when the beat has no # option: lines", async () => {
    const { engine } = fakeEngine();
    const { processDecideTag } = createDecideTag({ getEngine: () => engine });

    const redirected = await processDecideTag({ decide: "kick the door" } as StoryTags);

    expect(redirected).toBe(false);
    expect(decideCategory).not.toHaveBeenCalled();
    expect(decideLogs("warning")[0].message).toContain("no # option: lines");
  });

  it("takes the knot's fallback divert (no jump) when there is no verdict", async () => {
    const { engine, jumps } = fakeEngine();
    const { processDecideTag } = createDecideTag({ getEngine: () => engine });

    const redirected = await processDecideTag({
      decide: "",
      _options: ["fight, violent response -> brawl"],
    } as never);

    expect(redirected).toBe(false);
    expect(jumps).toEqual([]);
    expect(decideLogs("warning")[0].message).toContain("no verdict");
  });

  it("jumps to the winning option's divert and records the label in decide_var", async () => {
    const { engine, vars, jumps } = fakeEngine({ last_choice: "" });
    vi.mocked(decideCategory).mockResolvedValue({
      index: 1,
      label: "flee",
      fallback: false,
      reasoning: "input suggests running",
    });
    const { processDecideTag } = createDecideTag({ getEngine: () => engine });

    const redirected = await processDecideTag({
      decide: "run away!",
      decide_var: "last_choice",
      _options: ["fight, violent response -> brawl", "flee, retreat -> escape"],
    } as never);

    expect(redirected).toBe(true);
    expect(jumps).toEqual(["escape"]);
    expect(vars.last_choice).toBe("flee");
    expect(decideLogs("safe")[0].message).toContain('"flee"');
  });

  it("leaves an undeclared decide_var untouched and returns false without a divert", async () => {
    const { engine, vars, jumps } = fakeEngine();
    vi.mocked(decideCategory).mockResolvedValue({
      index: 0,
      label: "fight",
      fallback: true,
      reasoning: "default",
    });
    const { processDecideTag } = createDecideTag({ getEngine: () => engine });

    const redirected = await processDecideTag({
      decide: "swing",
      decide_var: "undeclared_var",
      _options: ["fight, violent response"],
    } as never);

    expect(redirected).toBe(false); // no divert on the option
    expect(jumps).toEqual([]);
    expect("undeclared_var" in vars).toBe(false);
  });
});
