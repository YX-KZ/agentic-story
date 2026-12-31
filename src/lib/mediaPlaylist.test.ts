import { describe, expect, it } from "vitest";
import { buildValidCandidates } from "./mediaPlaylist";
import type { ScoredEvaluation } from "./mediaPlanner";

function evalFor(
  filename: string,
  opts: {
    blocked: boolean;
    positive: number | null;
    clip: number;
    selected?: boolean;
    path?: string;
  }
): ScoredEvaluation {
  return {
    evaluation: {
      path: opts.path ?? `/m/${filename}`,
      filename,
      blocked: opts.blocked,
      block_reasons: [],
      block_evidence: [],
      positive_match: opts.positive,
      blocker_notes: "",
      ranker_notes: "",
      blocker_skipped: false,
      ranker_skipped: false,
    },
    clipSimilarity: opts.clip,
    accepted: !opts.blocked && (opts.selected || (opts.positive ?? 0) > 0),
    selected: opts.selected ?? false,
  };
}

describe("buildValidCandidates — ordered playlist seed", () => {
  it("keeps only accepted (non-blocked) candidates, ordered by positive_match", () => {
    const scored = [
      evalFor("a.jpg", { blocked: false, positive: 0.6, clip: 0.9 }),
      evalFor("b.jpg", { blocked: true, positive: null, clip: 0.8 }), // blocked → dropped
      evalFor("c.jpg", { blocked: false, positive: 0.9, clip: 0.7 }),
    ];
    const valid = buildValidCandidates(scored);
    expect(valid.map((v) => v.filename)).toEqual(["c.jpg", "a.jpg"]); // 0.9 before 0.6
    expect(valid[0]).toMatchObject({ filename: "c.jpg", path: "/m/c.jpg", score: 0.9 });
  });

  it("returns [] when everything is blocked", () => {
    const scored = [
      evalFor("a.jpg", { blocked: true, positive: null, clip: 0.9 }),
      evalFor("b.jpg", { blocked: true, positive: null, clip: 0.8 }),
    ];
    expect(buildValidCandidates(scored)).toEqual([]);
  });

  it("drops candidates with no resolvable path", () => {
    const scored = [
      evalFor("ghost.jpg", { blocked: false, positive: 0.5, clip: 0.5, path: "" }),
    ];
    expect(buildValidCandidates(scored)).toEqual([]);
  });

  it("hoists the planner's selected item to index 0 (cycling starts on it)", () => {
    // The LLM's explicit `selected` pick has a LOWER score than c.jpg — the
    // sort alone would put it second, but playback must start on the pick.
    const scored = [
      evalFor("a.jpg", { blocked: false, positive: 0.6, clip: 0.9, selected: true }),
      evalFor("c.jpg", { blocked: false, positive: 0.9, clip: 0.7 }),
    ];
    const valid = buildValidCandidates(scored, "/m/a.jpg");
    expect(valid.map((v) => v.filename)).toEqual(["a.jpg", "c.jpg"]);
    // Without a selectedPath the score order is unchanged.
    expect(buildValidCandidates(scored).map((v) => v.filename)).toEqual(["c.jpg", "a.jpg"]);
    // An unknown selectedPath is a no-op.
    expect(buildValidCandidates(scored, "/m/zzz.jpg").map((v) => v.filename)).toEqual(["c.jpg", "a.jpg"]);
  });

  it("keeps same-basename candidates as distinct entries by path", () => {
    // Two outfit images both named front.png in different folders.
    const scored = [
      evalFor("front.png", {
        blocked: false,
        positive: 0.8,
        clip: 0.7,
        path: "/char/outfit/01/front.png",
      }),
      evalFor("front.png", {
        blocked: false,
        positive: 0.5,
        clip: 0.6,
        path: "/char/outfit/02/front.png",
      }),
    ];
    const valid = buildValidCandidates(scored);
    expect(valid).toHaveLength(2);
    expect(valid.map((v) => v.path)).toEqual([
      "/char/outfit/01/front.png",
      "/char/outfit/02/front.png",
    ]);
  });
});
