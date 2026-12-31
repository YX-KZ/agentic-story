import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("$lib/bridge", () => ({
  simpleCompletion: vi.fn(async () => "{}"),
}));

import { simpleCompletion } from "$lib/bridge";
import {
  parseScoringConfig,
  buildScoringPrompt,
  evaluateScore,
  createScoringShell,
  type ScoringShellCtx,
} from "./scoring";
import { LLM_SLOT_MEMORY_QUERY } from "./slotRegistry";
import type { StoryTags } from "$lib/inkTagRegistry";
import type { InkEngine } from "$lib/inkEngine";

const OPTS = { multiParty: false, displayNameFor: (s: string) => s.toUpperCase() };

beforeEach(() => {
  vi.mocked(simpleCompletion).mockReset();
});

describe("parseScoringConfig", () => {
  it("returns null without # llm_scoring: true or without hints", () => {
    expect(parseScoringConfig({} as StoryTags)).toBeNull();
    expect(parseScoringConfig({ llm_scoring: "true" } as StoryTags)).toBeNull();
    expect(parseScoringConfig({ llm_scoring: "true", score_hints: "  " } as StoryTags)).toBeNull();
  });

  it("parses the full tag surface with defaults", () => {
    const config = parseScoringConfig({
      llm_scoring: "true",
      score_hints: "+2 for kindness",
      score_range: "0-10",
      standing_target: "guide",
      score_hidden: "true",
      score_label: '"Trust"',
    } as StoryTags);
    expect(config).toMatchObject({
      enabled: true,
      hints: "+2 for kindness",
      scoreVar: "total_score",
      scoreRange: [0, 10],
      standingTarget: "guide",
      scoreHidden: true,
      scoreLabel: "Trust",
    });
  });

  it("warns and ignores a malformed score_range", () => {
    const config = parseScoringConfig({
      llm_scoring: "true",
      score_hints: "hints",
      score_range: "lots",
    } as StoryTags);
    expect(config?.scoreRange).toBeUndefined();
  });
});

describe("buildScoringPrompt", () => {
  const config = parseScoringConfig({ llm_scoring: "true", score_hints: "+1 per hidden truth" } as StoryTags)!;

  it("renders a single-party transcript with the speaker name", () => {
    const prompt = buildScoringPrompt(
      config,
      [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi", speaker: "guide" },
      ],
      "meet the guide",
      "Sarah",
      OPTS
    );
    expect(prompt).toContain("Player: hello");
    expect(prompt).toContain("Sarah: hi");
    expect(prompt).toContain("+1 per hidden truth");
    // hints mention "hidden" → hidden_scores field included
    expect(prompt).toContain("hidden_scores");
  });

  it("attributes multi-party lines with display names and addressees", () => {
    const prompt = buildScoringPrompt(
      config,
      [{ role: "assistant", content: "watch him", speaker: "briggs", addressee: "viktor" }],
      "beat",
      "Sarah",
      { multiParty: true, displayNameFor: (s) => s.toUpperCase() }
    );
    expect(prompt).toContain("BRIGGS (to VIKTOR): watch him");
  });

  it("includes target_standing only when standing_target is set", () => {
    expect(buildScoringPrompt(config, [], "b", "S", OPTS)).not.toContain("target_standing");
    const withTarget = { ...config, standingTarget: "guide" };
    expect(buildScoringPrompt(withTarget, [], "b", "S", OPTS)).toContain("target_standing");
  });

  it("# trait_observer alone asks for hidden_scores and explains them", () => {
    const plain = parseScoringConfig({ llm_scoring: "true", score_hints: "+2 for wit" } as StoryTags)!;
    expect(buildScoringPrompt(plain, [], "b", "S", OPTS)).not.toContain("hidden_scores");
    // The showcase shape: a rubric that never says "hidden", plus an observer.
    // Before this the field was keyword-gated and the tag could never fire.
    const observed = { ...plain, traitObserver: "guide" };
    const prompt = buildScoringPrompt(observed, [], "b", "S", OPTS);
    expect(prompt).toContain('"hidden_scores"');
    expect(prompt).toContain("personality traits the character noticed");
  });
});

describe("evaluateScore", () => {
  const config = parseScoringConfig({
    llm_scoring: "true",
    score_hints: "points",
    standing_target: "guide",
  } as StoryTags)!;

  it("parses a fenced JSON response and clamps target_standing to ±5", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue(
      '```json\n{"scores": {"points": 3, "target_standing": 9}, "reasoning": "good"}\n```'
    );
    const result = await evaluateScore(config, [], "beat", "Sarah", OPTS);
    expect(result.scores.points).toBe(3);
    expect(result.scores.target_standing).toBe(5);
    expect(result.reasoning).toBe("good");
    // Scoring runs on the shared judge slot with caching off, offering the
    // grammar for this config's shape (standing target on, no hidden scores).
    const opts = vi.mocked(simpleCompletion).mock.calls[0][4] as { responseFormat?: unknown };
    expect(opts).toMatchObject({
      idSlot: LLM_SLOT_MEMORY_QUERY,
      cachePrompt: false,
      responseFormat: expect.objectContaining({ type: "json_schema" }),
    });
    const offered = JSON.stringify(opts.responseFormat);
    expect(offered).toContain('"target_standing"');
    expect(offered).not.toContain('"hidden_scores"');
  });

  it("offers hidden_scores in the grammar when # trait_observer is set", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue('{"scores": {"points": 1}, "reasoning": "r"}');
    await evaluateScore({ ...config, standingTarget: undefined, traitObserver: "guide" }, [], "beat", "Sarah", OPTS);
    const opts = vi.mocked(simpleCompletion).mock.calls[0][4] as { responseFormat?: unknown };
    expect(JSON.stringify(opts.responseFormat)).toContain('"hidden_scores"');
  });

  it("returns the safe default on malformed output", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue("not json at all");
    const result = await evaluateScore(config, [], "beat", "Sarah", OPTS);
    expect(result.scores.points).toBe(0);
    expect(result.reasoning).toContain("Scoring failed");
  });

  it("returns the safe default when the LLM call throws", async () => {
    vi.mocked(simpleCompletion).mockRejectedValue(new Error("no model"));
    const result = await evaluateScore(config, [], "beat", "Sarah", OPTS);
    expect(result.scores.points).toBe(0);
  });
});

describe("createScoringShell", () => {
  function fakeEngine(vars: Record<string, number>) {
    return {
      getVariable: (name: string) => (name in vars ? vars[name] : null),
      setVariable: (name: string, v: unknown) => {
        vars[name] = v as number;
      },
    } as unknown as InkEngine;
  }

  function makeCtx(
    vars: Record<string, number>,
    overrides: Partial<ScoringShellCtx> = {}
  ): { ctx: ScoringShellCtx; statTags: string[]; flowStates: string[] } {
    const statTags: string[] = [];
    const flowStates: string[] = [];
    let applied = false;
    const ctx: ScoringShellCtx = {
      getEngine: () => fakeEngine(vars),
      processStatTag: async (tagValue) => {
        statTags.push(tagValue);
      },
      getScoringAppliedForBeat: () => applied,
      setScoringAppliedForBeat: (v) => {
        applied = v;
      },
      getDialogueBeat: () => ({ beat: "the beat" }),
      getCurrentTags: () => ({ speaker: "Sarah" }) as StoryTags,
      setFlowState: (s) => {
        flowStates.push(s);
      },
      getIsMultiPartyScene: () => false,
      getDisplayNameForSlot: (s) => s,
      ...overrides,
    };
    return { ctx, statTags, flowStates };
  }

  const config = parseScoringConfig({
    llm_scoring: "true",
    score_hints: "points",
    score_range: "0-10",
    standing_target: "guide",
    trait_observer: "watcher",
  } as StoryTags)!;

  it("clamps the score to score_range and writes last_score_change", async () => {
    const vars = { total_score: 9, last_score_change: 0 };
    const { ctx } = makeCtx(vars);
    const { applyScoringResult } = createScoringShell(ctx);

    await applyScoringResult(config, { scores: { points: 5 }, reasoning: "r" });

    expect(vars.total_score).toBe(10); // 9 + 5 clamped to range max
    expect(vars.last_score_change).toBe(5);
  });

  it("accumulates a custom score_var into total_score and skips undeclared vars", async () => {
    const vars = { round_score: 1, total_score: 4 };
    const { ctx } = makeCtx(vars);
    const { applyScoringResult } = createScoringShell(ctx);

    await applyScoringResult(
      { ...config, scoreVar: "round_score", scoreRange: undefined },
      { scores: { points: 2 }, reasoning: "r" }
    );
    expect(vars.round_score).toBe(3);
    expect(vars.total_score).toBe(6);

    // Undeclared score var: nothing written, no throw
    const bare: Record<string, number> = {};
    const { ctx: bareCtx } = makeCtx(bare);
    await createScoringShell(bareCtx).applyScoringResult(config, {
      scores: { points: 2 },
      reasoning: "r",
    });
    expect(bare).toEqual({});
  });

  it("routes standing and trait deltas through processStatTag with signs", async () => {
    const { ctx, statTags } = makeCtx({ total_score: 0 });
    const { applyScoringResult } = createScoringShell(ctx);

    await applyScoringResult(config, {
      scores: { points: 1, target_standing: 3 },
      hidden_scores: { honesty: -2, zero: 0 },
      reasoning: "r",
    });

    expect(statTags).toEqual(["guide, standing, +3", "watcher, honesty, -2"]);
  });

  it("evaluates once per beat, entering EVALUATING and applying the result", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue(
      '{"scores": {"points": 2}, "reasoning": "nice"}'
    );
    const vars = { total_score: 0 };
    const { ctx, flowStates } = makeCtx(vars);
    const { evaluateAndApplyScoring } = createScoringShell(ctx);

    await evaluateAndApplyScoring(config, [{ role: "user", content: "hi" }]);
    await evaluateAndApplyScoring(config, [{ role: "user", content: "hi" }]);

    expect(flowStates).toEqual(["EVALUATING"]); // latch blocks the second run
    expect(vars.total_score).toBe(2);
    expect(vi.mocked(simpleCompletion)).toHaveBeenCalledTimes(1);
  });

  it("names the speaker in the transcript by display name, not slot id", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue('{"scores": {"points": 0}, "reasoning": "r"}');
    const { ctx } = makeCtx(
      { total_score: 0 },
      {
        getCurrentTags: () => ({ speaker: "detective" }) as StoryTags,
        getDisplayNameForSlot: (s) => (s === "detective" ? "Detective Vale" : s),
      }
    );
    await createScoringShell(ctx).evaluateAndApplyScoring(config, [
      { role: "assistant", content: "I have a case.", speaker: "detective" },
      { role: "user", content: "Tell me." },
    ]);
    const prompt = vi.mocked(simpleCompletion).mock.calls[0][0];
    expect(prompt).toContain("Character: Detective Vale");
    expect(prompt).toContain("Detective Vale: I have a case.");
    expect(prompt).not.toContain("Character: detective");
  });
});
