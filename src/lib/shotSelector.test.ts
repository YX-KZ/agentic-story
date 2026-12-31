import { describe, expect, it, vi, beforeEach } from "vitest";

// shotSelector calls the bridge (Tauri runtime); stub it so the pick logic is
// testable in node.
vi.mock("$lib/bridge", () => ({
  simpleCompletion: vi.fn(),
  embedRank: vi.fn(),
}));

import { simpleCompletion, embedRank } from "$lib/bridge";
import { selectShot, selectShotByEmbedding, type ShotCandidate } from "./shotSelector";

const CANDIDATES: ShotCandidate[] = [
  { path: "/c/routine/1/setup.png", filename: "setup.png", caption: "getting into position, calm, controlled" },
  { path: "/c/routine/1/mid.png", filename: "mid.png", caption: "mid-set, steady effort, focused" },
  { path: "/c/routine/1/strain.png", filename: "strain.png", caption: "straining, gritted teeth, final reps, exhausted" },
];

const mockReply = (text: string) => vi.mocked(simpleCompletion).mockResolvedValue(text);

describe("selectShot", () => {
  beforeEach(() => {
    vi.mocked(simpleCompletion).mockReset();
  });

  it("returns the numbered pick", async () => {
    mockReply("3");
    const r = await selectShot("last rep, don't you dare stop", CANDIDATES, { timeout: 200 });
    expect(r.path).toBe("/c/routine/1/strain.png");
    expect(r.index).toBe(2);
    // The grammar offered: just an integer in 1..N.
    const opts = vi.mocked(simpleCompletion).mock.calls[0][4] as { responseFormat?: { json_schema: { schema: unknown } } };
    expect(opts.responseFormat?.json_schema.schema).toEqual({ type: "integer", minimum: 1, maximum: CANDIDATES.length });
  });

  it("scans past chatter for an in-range number", async () => {
    mockReply("The best match is image 2.");
    const r = await selectShot("keep the tempo", CANDIDATES, { timeout: 200 });
    expect(r.index).toBe(1);
  });

  it("recovers a mentioned filename when no usable number appears", async () => {
    mockReply("I'd go with strain.png here.");
    const r = await selectShot("totally gassed", CANDIDATES, { timeout: 200 });
    expect(r.path).toBe("/c/routine/1/strain.png");
  });

  it("keeps the current image (null) when nothing parses", async () => {
    mockReply("hmm, unsure");
    const r = await selectShot("x", CANDIDATES, { timeout: 200 });
    expect(r.path).toBeNull();
    expect(r.index).toBe(-1);
  });

  it("ignores out-of-range numbers but still recovers by filename", async () => {
    mockReply("7 — though setup.png could work");
    const r = await selectShot("warming up", CANDIDATES, { timeout: 200 });
    expect(r.path).toBe("/c/routine/1/setup.png");
  });

  it("short-circuits a single-candidate pool without an LLM call", async () => {
    const r = await selectShot("anything", [CANDIDATES[0]]);
    expect(r.path).toBe("/c/routine/1/setup.png");
    expect(simpleCompletion).not.toHaveBeenCalled();
  });

  it("returns null for an empty pool without an LLM call", async () => {
    const r = await selectShot("anything", []);
    expect(r.path).toBeNull();
    expect(simpleCompletion).not.toHaveBeenCalled();
  });

  it("returns null for an empty query without an LLM call", async () => {
    const r = await selectShot("   ", CANDIDATES);
    expect(r.path).toBeNull();
    expect(simpleCompletion).not.toHaveBeenCalled();
  });
});

describe("selectShotByEmbedding", () => {
  beforeEach(() => {
    vi.mocked(embedRank).mockReset();
  });

  it("picks the highest-cosine candidate", async () => {
    vi.mocked(embedRank).mockResolvedValue([0.31, 0.44, 0.72]);
    const r = await selectShotByEmbedding("gritted teeth, one more rep", CANDIDATES);
    expect(r.path).toBe("/c/routine/1/strain.png");
    expect(r.index).toBe(2);
    expect(r.reasoning).toContain("0.720");
  });

  it("feeds captions to the ranker, filename stems for uncaptioned images", async () => {
    vi.mocked(embedRank).mockResolvedValue([0.5, 0.1]);
    const mixed: ShotCandidate[] = [
      { path: "/c/a.png", filename: "a.png", caption: "calm warm-up stretch" },
      { path: "/c/final_rep_grimace.png", filename: "final_rep_grimace.png", caption: "" },
    ];
    await selectShotByEmbedding("warming up", mixed);
    expect(embedRank).toHaveBeenCalledWith("warming up", [
      "calm warm-up stretch",
      "final rep grimace",
    ]);
  });

  it("short-circuits trivial pools without calling embedRank", async () => {
    expect((await selectShotByEmbedding("x", [])).path).toBeNull();
    expect((await selectShotByEmbedding("x", [CANDIDATES[0]])).path).toBe(CANDIDATES[0].path);
    expect((await selectShotByEmbedding("  ", CANDIDATES)).path).toBeNull();
    expect(embedRank).not.toHaveBeenCalled();
  });

  it("throws on a score-count mismatch (caller falls back to the LLM ranker)", async () => {
    vi.mocked(embedRank).mockResolvedValue([0.5]);
    await expect(selectShotByEmbedding("x", CANDIDATES)).rejects.toThrow("scores");
  });
});
