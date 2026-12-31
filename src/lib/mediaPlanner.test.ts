import { describe, expect, it, vi } from "vitest";

// mediaPlanner pulls in the bridge (Tauri runtime) and the transparency store;
// stub both so the pure helpers are testable in node.
vi.mock("$lib/bridge", () => ({
  searchMedia: vi.fn(),
  getClipStatus: vi.fn(),
  simpleCompletion: vi.fn(),
  readDescriptionMap: vi.fn(async () => new Map<string, string>()),
}));
vi.mock("$lib/stores/transparencyStore", () => ({
  addLogEntry: vi.fn(),
}));

import { getClipStatus, searchMedia, readDescriptionMap, simpleCompletion } from "$lib/bridge";
import { makeLabelResolver, planMedia } from "./mediaPlanner";
import { DIALOGUE_SLOT_BASE } from "./player/slotRegistry";

describe("planMedia — LLM slot contract", () => {
  it("runs the blocker and ranker passes on a helper slot, never a character's dialogue slot", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockResolvedValue([
      { filename: "a.jpg", path: "/char/a.jpg", folder: "/char", similarity: 0.3 },
      { filename: "b.jpg", path: "/char/b.jpg", folder: "/char", similarity: 0.2 },
    ]);
    vi.mocked(simpleCompletion).mockReset();
    vi.mocked(simpleCompletion).mockResolvedValue("{}");

    // An exclude term forces the blocker pass; the ranker always runs.
    await planMedia("woman looking away", { exclude: ["hat"] });

    const calls = vi.mocked(simpleCompletion).mock.calls;
    expect(calls.length).toBe(2);
    for (const call of calls) {
      const options = call[4] as { idSlot?: number; cachePrompt?: boolean; responseFormat?: { type?: string } };
      expect(options.idSlot).toBeDefined();
      expect(options.idSlot!).toBeLessThan(DIALOGUE_SLOT_BASE);
      expect(options.cachePrompt).toBe(false);
      // Both planner passes offer their JSON schema as the grammar.
      expect(options.responseFormat?.type).toBe("json_schema");
    }
  });
});

describe("planMedia — lazy descriptions", () => {
  it("reads the CLIP top-k's sidecars and reports the match's description", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockResolvedValue([
      { filename: "a.jpg", path: "/char/a.jpg", folder: "/char", similarity: 0.3 },
      { filename: "b.jpg", path: "/char/b.jpg", folder: "/char", similarity: 0.2 },
    ]);
    vi.mocked(readDescriptionMap).mockResolvedValueOnce(
      new Map([["/char/a.jpg", "woman looking off to one side\n\nportrait, outdoors"]])
    );
    const result = await planMedia("woman looking away", { clipOnly: true });
    expect(readDescriptionMap).toHaveBeenLastCalledWith(["/char/a.jpg", "/char/b.jpg"]);
    expect(result.path).toBe("/char/a.jpg");
    expect(result.description).toBe("woman looking off to one side\n\nportrait, outdoors");
  });

  it("does not touch the bridge for descriptions when the caller supplies candidates (tool override)", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockResolvedValue([
      { filename: "a.jpg", path: "/char/a.jpg", folder: "/char", similarity: 0.3 },
    ]);
    vi.mocked(readDescriptionMap).mockClear();
    const result = await planMedia("a portrait", {
      clipOnly: true,
      candidates: [{ id: "/char/a.jpg", description: "supplied" }],
    });
    expect(readDescriptionMap).not.toHaveBeenCalled();
    expect(result.description).toBe("supplied");
  });

  it("asks for nothing when CLIP returns nothing", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockResolvedValue([]);
    vi.mocked(readDescriptionMap).mockClear();
    await planMedia("nothing", { clipOnly: true });
    expect(readDescriptionMap).not.toHaveBeenCalled();
  });
});

describe("planMedia — folder scoping lives in the backend search", () => {
  it("passes allowedFolders to searchMedia as folderPrefixes with the default top-7 and keeps every hit", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockResolvedValue([
      { filename: "a.jpg", path: "/char/outfit/casual/a.jpg", folder: "/char", similarity: 0.3 },
      { filename: "b.jpg", path: "/char/outfit/casual/b.jpg", folder: "/char", similarity: 0.2 },
    ]);
    const result = await planMedia("laughing on the beach", {
      allowedFolders: ["/char/outfit/casual"],
      clipOnly: true,
    });
    expect(searchMedia).toHaveBeenCalledWith("laughing on the beach", undefined, 7, ["/char/outfit/casual"]);
    expect(result.path).toBe("/char/outfit/casual/a.jpg");
  });

  it("searches every indexed row when no folder restriction is given", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockResolvedValue([]);
    await planMedia("a sunset", { clipOnly: true });
    expect(searchMedia).toHaveBeenLastCalledWith("a sunset", undefined, 7, undefined);
  });
});

function resolverFor(entries: Record<string, string>) {
  return makeLabelResolver(new Map(Object.entries(entries)));
}

describe("makeLabelResolver — LLM label round-trip", () => {
  const CANDIDATES = {
    "outfit/01/front.png": "/char/outfit/01/front.png",
    "outfit/02/front.png": "/char/outfit/02/front.png",
    "beach.jpg": "/story/media/beach.jpg",
  };

  it("resolves exact labels", () => {
    const { resolve, notes } = resolverFor(CANDIDATES);
    expect(resolve("outfit/01/front.png")).toBe("/char/outfit/01/front.png");
    expect(resolve("  beach.jpg ")).toBe("/story/media/beach.jpg");
    expect(notes).toEqual([]);
  });

  it("falls back to a unique basename match with a note", () => {
    const { resolve, notes } = resolverFor(CANDIDATES);
    // The LLM echoed just the filename of a uniquely-named candidate.
    expect(resolve("beach.jpg")).toBe("/story/media/beach.jpg"); // exact, no note
    const { resolve: r2, notes: n2 } = resolverFor({
      "close_ups/intro/dawn.png": "/story/media/close_ups/intro/dawn.png",
      "beach.jpg": "/story/media/beach.jpg",
    });
    expect(r2("dawn.png")).toBe("/story/media/close_ups/intro/dawn.png");
    expect(n2).toHaveLength(1);
    expect(n2[0]).toContain("basename fallback");
  });

  it("refuses ambiguous basenames (two outfits named front.png)", () => {
    const { resolve, notes } = resolverFor(CANDIDATES);
    expect(resolve("front.png")).toBeNull();
    expect(notes[0]).toContain("ambiguous");
  });

  it("returns null with a note for unknown labels", () => {
    const { resolve, notes } = resolverFor(CANDIDATES);
    expect(resolve("sunset.png")).toBeNull();
    expect(notes[0]).toContain("did not match");
  });

  it("treats none/empty/non-string as no-match without noise", () => {
    const { resolve, notes } = resolverFor(CANDIDATES);
    expect(resolve("none")).toBeNull();
    expect(resolve("")).toBeNull();
    expect(resolve(null)).toBeNull();
    expect(resolve(42)).toBeNull();
    expect(notes).toEqual([]);
  });

  it("handles Windows-style separators in echoed labels", () => {
    const { resolve } = resolverFor({
      "close_ups/dawn.png": "/story/media/close_ups/dawn.png",
    });
    expect(resolve("close_ups\\dawn.png")).toBe("/story/media/close_ups/dawn.png");
  });
});

describe("planMedia — pool mode (# media_count: / # media_per_line:, 1.16)", () => {
  const hits = [
    { filename: "a.jpg", path: "/char/a.jpg", folder: "/char", similarity: 0.3 },
    { filename: "b.jpg", path: "/char/b.jpg", folder: "/char", similarity: 0.25 },
    { filename: "c.jpg", path: "/char/c.jpg", folder: "/char", similarity: 0.2 },
  ];

  it("keeps every CLIP hit in score order as the playlist and makes NO LLM call", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockReset().mockResolvedValue(hits);
    vi.mocked(simpleCompletion).mockReset();

    const result = await planMedia("waist-up portrait", { poolOnly: true, topK: 30 });

    expect(searchMedia).toHaveBeenCalledWith("waist-up portrait", undefined, 30, undefined);
    expect(simpleCompletion).not.toHaveBeenCalled();
    expect(result.path).toBe("/char/a.jpg");
    expect(result.source).toBe("clip-only");
    expect(result.validCandidates?.map((c) => c.path)).toEqual(["/char/a.jpg", "/char/b.jpg", "/char/c.jpg"]);
  });

  it("still runs the exclusion pass for # media_not: — one call, the ranker stays off", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockReset().mockResolvedValue(hits);
    vi.mocked(simpleCompletion).mockReset().mockResolvedValue(
      '{"reasoning":"b wears a hat","evaluations":[{"filename":"b.jpg","blocked":true,"block_reasons":["hat"],"block_evidence":["cap"],"notes":""}]}'
    );

    const result = await planMedia("waist-up portrait", { poolOnly: true, topK: 30, exclude: ["hat"] });

    expect(simpleCompletion).toHaveBeenCalledTimes(1);
    expect(result.validCandidates?.map((c) => c.path)).toEqual(["/char/a.jpg", "/char/c.jpg"]);
    expect(result.path).toBe("/char/a.jpg");
  });

  it("keeps the unfiltered pool when the exclusion pass fails (never collapses to one image)", async () => {
    vi.mocked(getClipStatus).mockResolvedValue({ loaded: true, model_dir: "/m", embedding_dim: 1152 });
    vi.mocked(searchMedia).mockReset().mockResolvedValue(hits);
    vi.mocked(simpleCompletion).mockReset().mockRejectedValue(new Error("timeout"));

    const result = await planMedia("waist-up portrait", { poolOnly: true, exclude: ["hat"] });

    expect(result.validCandidates).toHaveLength(3);
    expect(result.reasoning).toContain("exclusions not applied");
  });
});
