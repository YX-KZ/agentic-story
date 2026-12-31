import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("$lib/bridge", () => ({
  embedRank: vi.fn(),
  readDescriptionMap: vi.fn(),
}));

import { get } from "svelte/store";
import { embedRank, readDescriptionMap, type StoryMedia } from "$lib/bridge";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import {
  planVideoMedia,
  videoSearchText,
  filenameWords,
  containsTerm,
  keywordScore,
} from "./videoPlanner";

function media(path: string, media_type: string, sidecar = false): StoryMedia {
  return {
    filename: path.split("/").pop()!,
    path,
    description_path: sidecar ? `${path}.txt` : null,
    media_type,
  } as StoryMedia;
}

const SIDECARS: Record<string, string> = {
  "/s/media/clip_a.mp4": "Rain running down a window at night.",
  "/s/media/b.mp4": "A crowded beach on a sunny afternoon, children playing.",
};

/** Fake embedder: cosine = share of the query's words present in the text. */
function fakeRank(query: string, texts: string[]): number[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return texts.map((t) => words.filter((w) => t.toLowerCase().includes(w)).length / words.length);
}

beforeEach(() => {
  transparencyLogs.set([]);
  vi.mocked(embedRank).mockReset();
  vi.mocked(embedRank).mockImplementation(async (q, texts) => fakeRank(q, texts));
  vi.mocked(readDescriptionMap).mockReset();
  vi.mocked(readDescriptionMap).mockImplementation(async (paths: string[]) => {
    const m = new Map<string, string>();
    for (const p of paths) if (SIDECARS[p]) m.set(p, SIDECARS[p]);
    return m;
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("video search text helpers", () => {
  it("turns a filename into words and prefixes the sidecar", () => {
    expect(filenameWords("rainy_street-02.mp4")).toBe("rainy street 02");
    expect(videoSearchText("rainy_street.mp4", undefined)).toBe("rainy street");
    expect(videoSearchText("rainy_street.mp4", "Wet  cobbles\nat dusk.")).toBe("rainy street. Wet cobbles at dusk.");
    expect(videoSearchText("x.mp4", "a".repeat(5000)).length).toBe(1500);
  });

  it("matches exclusion terms as whole words only", () => {
    expect(containsTerm("children playing", "children")).toBe(true);
    expect(containsTerm("Children playing", "children")).toBe(true);
    expect(containsTerm("schoolchildren playing", "children")).toBe(false);
    expect(containsTerm("a night market", "night market")).toBe(true);
    expect(containsTerm("anything", "  ")).toBe(false);
  });

  it("keyword score is the share of 3+ letter query words present", () => {
    expect(keywordScore("rain at night", "Rain on a window at night")).toBe(1);
    expect(keywordScore("rain on beach", "rain window")).toBeCloseTo(1 / 2);
    expect(keywordScore("a b", "anything")).toBe(0);
  });
});

describe("planVideoMedia", () => {
  const pool = () => [
    media("/s/media/clip_a.mp4", "Video", true),
    media("/s/media/b.mp4", "Video", true),
    media("/s/media/rain_photo.jpg", "Image"), // never a candidate
    media("/s/media/rain_loop.webm", "Video"), // filename only
  ];

  it("ranks only videos, by sidecar + filename text, and returns a text-sourced result", async () => {
    const r = await planVideoMedia("rain window night", pool());
    expect(r.source).toBe("text");
    expect(r.confidenceSource).toBe("text_similarity");
    expect(r.path).toBe("/s/media/clip_a.mp4");
    expect(r.description).toBe(SIDECARS["/s/media/clip_a.mp4"]);
    const ranked = r.validCandidates!.map((c) => c.path);
    expect(ranked).not.toContain("/s/media/rain_photo.jpg");
    expect(ranked).toHaveLength(3);
    // Sidecars are read lazily, for the videos that have one.
    expect(vi.mocked(readDescriptionMap).mock.calls[0][0]).toEqual(["/s/media/clip_a.mp4", "/s/media/b.mp4"]);
    const log = get(transparencyLogs).find((e) => e.message.startsWith("Video search"));
    expect(log?.severity).toBe("safe");
  });

  it("matches a filename-only video", async () => {
    const r = await planVideoMedia("loop", pool());
    expect(r.path).toBe("/s/media/rain_loop.webm");
    expect(r.reasoning).toContain("filename only");
  });

  it("drops videos whose text names a media_not term", async () => {
    const r = await planVideoMedia("beach afternoon", pool(), { exclude: ["children"] });
    expect(r.validCandidates!.map((c) => c.path)).not.toContain("/s/media/b.mp4");
    const log = get(transparencyLogs).find((e) => e.message.startsWith("Video search"));
    expect(log?.message).toContain("1 dropped by media_not");
  });

  it("penalises survivors by their strongest media_not term", async () => {
    const plain = await planVideoMedia("rain", pool());
    // "wind" is not a whole word of clip_a's text (no block), but the fake
    // embedder scores it similar to "window" → 1 − 0.3 × 1 = 0.7 < rain_loop's 1.
    const penalised = await planVideoMedia("rain", pool(), { exclude: ["wind"] });
    expect(plain.path).toBe("/s/media/clip_a.mp4"); // tie on 1.0, filename order
    expect(penalised.path).toBe("/s/media/rain_loop.webm");
    expect(penalised.validCandidates!.map((c) => c.path)).toContain("/s/media/clip_a.mp4");
    expect(penalised.validCandidates!.find((c) => c.path === "/s/media/clip_a.mp4")!.score).toBeCloseTo(0.7);
  });

  it("degrades to keyword overlap when the embedder is unavailable", async () => {
    vi.mocked(embedRank).mockRejectedValue(new Error("embedder not loaded"));
    const r = await planVideoMedia("sunny beach", pool());
    expect(r.path).toBe("/s/media/b.mp4");
    const log = get(transparencyLogs).find((e) => e.message.startsWith("Video search"));
    expect(log?.severity).toBe("warning");
    expect(log?.message).toContain("keyword overlap");

    const none = await planVideoMedia("dragon", pool());
    expect(none.source).toBe("none");
    expect(none.path).toBeNull();
  });

  it("returns none when the scope holds no videos", async () => {
    const r = await planVideoMedia("rain", [media("/s/media/a.jpg", "Image")]);
    expect(r.source).toBe("none");
    expect(r.reasoning).toContain("No videos in the search scope");
    expect(embedRank).not.toHaveBeenCalled();
  });
});
