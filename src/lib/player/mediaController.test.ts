import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("$lib/mediaPlanner", () => ({
  planMedia: vi.fn(async () => ({
    source: "none",
    filename: "",
    path: "",
    confidence: 0,
    selectionConfidence: 0,
    confidenceSource: "none",
    reasoning: "no candidates",
    candidates: [],
    validCandidates: [],
  })),
}));
vi.mock("$lib/videoPlanner", () => ({
  planVideoMedia: vi.fn(async () => ({
    source: "none",
    filename: null,
    path: null,
    confidence: 0,
    selectionConfidence: 0,
    confidenceSource: "none",
    reasoning: "No videos in the search scope.",
    candidates: [],
  })),
}));
vi.mock("$lib/shotSelector", () => ({
  selectShot: vi.fn(async () => ({ path: null, index: -1, reasoning: "llm fallback" })),
  selectShotByEmbedding: vi.fn(async () => ({ path: null, index: -1, reasoning: "no pick" })),
}));

import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { planMedia } from "$lib/mediaPlanner";
import { planVideoMedia } from "$lib/videoPlanner";
import { selectShotByEmbedding } from "$lib/shotSelector";
import { createMediaController, type MediaControllerCtx } from "./mediaController";
import type { MediaService } from "$lib/mediaService";
import type { Character, StoryMedia, Story } from "$lib/bridge";
import type { InkEngine } from "$lib/inkEngine";
import type { MediaFailure } from "./mediaFailure";

function img(path: string): StoryMedia {
  return {
    filename: path.split("/").pop()!,
    path,
    description_path: null,
    media_type: "Image",
  };
}

function vid(path: string): StoryMedia {
  return { ...img(path), media_type: "Video" };
}

function aud(path: string): StoryMedia {
  return { ...img(path), media_type: "Audio" };
}

function makeEngine(vars: Record<string, unknown> = {}) {
  return {
    vars,
    setVariable: vi.fn((name: string, value: unknown) => {
      vars[name] = value;
    }),
    getVariable: vi.fn((name: string) => vars[name] ?? null),
  };
}

interface HarnessOpts {
  images?: StoryMedia[];
  outfitFolder?: string | null;
  /** Current `# speaker:` slot (default "guide", which has no character). */
  speaker?: string;
  /** Loaded slots → character root folder. */
  characters?: Record<string, string>;
  /** Per-slot worn outfit layer (overrides `outfitFolder` for that slot). */
  outfitFolders?: Record<string, string>;
}

function makeHarness(opts: HarnessOpts = {}) {
  const images = opts.images ?? [];
  const chars = Object.fromEntries(
    Object.entries(opts.characters ?? {}).map(([slot, path]) => [slot, { path } as unknown as Character])
  );
  const engine = makeEngine();
  const state = {
    currentImage: null as string | null,
    currentVideo: null as string | null,
    mediaFailure: null as MediaFailure | null,
    previousImage: null as string | null,
    currentTransition: null as string | null,
    videoStartTime: null as number | null,
    videoEndTime: null as number | null,
    videoLoopMode: false as boolean | number,
    videoLoopCount: 0,
    currentEffect: null as string | null,
    currentFit: "contain",
    mediaNaturalW: null as number | null,
    mediaNaturalH: null as number | null,
    persistentMedia: false,
    mediaPlaylist: [] as StoryMedia[],
    mediaPlaylistIndex: 0,
    lastLoadedStickyMedia: "sticky-value" as string | null,
    pipelineEpoch: 0,
  };
  const mediaService = {
    getDisplayUrl: (p: string) => `display://${p}`,
    getImages: () => images,
    findByPath: (p: string) => images.find((m) => m.path === p) ?? null,
    preloadLikely: vi.fn(async () => {}),
  } as unknown as MediaService;

  const ctx: MediaControllerCtx = {
    getEngine: () => engine as unknown as InkEngine,
    getStory: () => ({ path: "/stories/test" } as unknown as Story),
    getMediaServiceInstance: () => mediaService,
    getCharacterSlots: () => ({
      slots: Object.fromEntries(Object.entries(chars).map(([slot, definition]) => [slot, { definition }])),
    }),
    getCharacter: () => null,
    getCurrentTags: () => ({ speaker: opts.speaker ?? "guide" }),
    getDialogueBeat: () => ({ beat: "scene beat" }),
    getPipelineEpoch: () => state.pipelineEpoch,
    getCharacterForSpeaker: (slot?: string) => (slot ? chars[slot] ?? null : null),
    getActiveOutfitFolderForSlot: (slot: string) => opts.outfitFolders?.[slot] ?? opts.outfitFolder ?? null,
    resolveOutfitSlot: () => null,
    getCurrentImage: () => state.currentImage,
    setCurrentImage: (v) => { state.currentImage = v; },
    getCurrentVideo: () => state.currentVideo,
    setCurrentVideo: (v) => { state.currentVideo = v; },
    setMediaFailure: (v) => { state.mediaFailure = v; },
    setPreviousImage: (v) => { state.previousImage = v; },
    setCurrentTransition: (v) => { state.currentTransition = v; },
    getVideoStartTime: () => state.videoStartTime,
    setVideoStartTime: (v) => { state.videoStartTime = v; },
    getVideoEndTime: () => state.videoEndTime,
    setVideoEndTime: (v) => { state.videoEndTime = v; },
    getVideoLoopMode: () => state.videoLoopMode,
    setVideoLoopMode: (v) => { state.videoLoopMode = v; },
    getVideoLoopCount: () => state.videoLoopCount,
    setVideoLoopCount: (v) => { state.videoLoopCount = v; },
    getVideoElement: () => null,
    setCurrentEffect: (v) => { state.currentEffect = v; },
    getCurrentFit: () => state.currentFit,
    setCurrentFit: (v) => { state.currentFit = v; },
    getMediaNaturalW: () => state.mediaNaturalW,
    setMediaNaturalW: (v) => { state.mediaNaturalW = v; },
    getMediaNaturalH: () => state.mediaNaturalH,
    setMediaNaturalH: (v) => { state.mediaNaturalH = v; },
    getTextPlacement: () => "overlay",
    setTextPlacement: () => {},
    getSideColumnPx: () => null,
    setSideColumnPx: () => {},
    getLetterboxBandPx: () => null,
    setLetterboxBandPx: () => {},
    getPlacementPin: () => null,
    getPlayerEl: () => null,
    getPersistentMedia: () => state.persistentMedia,
    setPersistentMedia: (v) => { state.persistentMedia = v; },
    getMediaPlaylist: () => state.mediaPlaylist,
    setMediaPlaylistItems: (v) => { state.mediaPlaylist = v; },
    getMediaPlaylistIndex: () => state.mediaPlaylistIndex,
    setMediaPlaylistIndex: (v) => { state.mediaPlaylistIndex = v; },
    setLastLoadedStickyMedia: (v) => { state.lastLoadedStickyMedia = v; },
    reconcileTextCapacityAfterResize: () => {},
    refreshBackdrops: () => {},
  };
  return { ctx, state, engine, mediaService };
}

beforeEach(() => {
  transparencyLogs.set([]);
  vi.mocked(planMedia).mockReset();
  vi.mocked(planMedia).mockResolvedValue({
    source: "none",
    filename: "",
    path: "",
    confidence: 0,
    selectionConfidence: 0,
    confidenceSource: "none",
    reasoning: "no candidates",
    candidates: [],
    validCandidates: [],
  } as never);
  vi.mocked(planVideoMedia).mockReset();
  vi.mocked(planVideoMedia).mockResolvedValue({
    source: "none",
    filename: null,
    path: null,
    confidence: 0,
    selectionConfidence: 0,
    confidenceSource: "none",
    reasoning: "No videos in the search scope.",
    candidates: [],
  } as never);
  vi.mocked(selectShotByEmbedding).mockReset();
  vi.mocked(selectShotByEmbedding).mockResolvedValue({
    path: null,
    index: -1,
    reasoning: "no pick",
  } as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("playlist", () => {
  it("setMediaPlaylist resets the cursor and publishes count/index vars", () => {
    const h = makeHarness();
    const m = createMediaController(h.ctx);
    m.setMediaPlaylist([img("a.png"), img("b.png")]);
    expect(h.state.mediaPlaylist).toHaveLength(2);
    expect(h.state.mediaPlaylistIndex).toBe(0);
    expect(h.engine.vars["media_playlist_count"]).toBe(2);
    expect(h.engine.vars["media_playlist_index"]).toBe(1);

    m.setMediaPlaylist([]);
    expect(h.engine.vars["media_playlist_count"]).toBe(0);
    expect(h.engine.vars["media_playlist_index"]).toBe(0);
  });

  it("displayMediaItem swaps image/video and writes playlist-sourced result vars", () => {
    const h = makeHarness();
    const m = createMediaController(h.ctx);
    m.displayMediaItem(img("looks/one.png"));
    expect(h.state.currentImage).toBe("display://looks/one.png");
    expect(h.state.currentVideo).toBeNull();
    expect(h.engine.vars["last_media_path"]).toBe("display://looks/one.png");
    expect(h.engine.vars["last_media_source"]).toBe("playlist");

    m.displayMediaItem({ ...img("clips/two.mp4"), media_type: "Video" });
    expect(h.state.currentImage).toBeNull();
    expect(h.state.currentVideo).toBe("display://clips/two.mp4");
  });

  it("cycleMedia builds the outfit-folder default playlist, shows the FIRST image fresh, then advances", () => {
    const pics = [img("char/outfit/01/a.png"), img("char/outfit/01/b.png")];
    const h = makeHarness({ images: pics, outfitFolder: "char/outfit/01" });
    const m = createMediaController(h.ctx);

    m.cycleMedia(1); // fresh build → shows index 0, not 1
    expect(h.state.currentImage).toBe("display://char/outfit/01/a.png");

    m.cycleMedia(1); // now advances
    expect(h.state.currentImage).toBe("display://char/outfit/01/b.png");

    // Knot change empties the playlist; the persistent folder cursor resumes.
    m.clearMediaState();
    m.cycleMedia(1);
    expect(h.state.currentImage).toBe("display://char/outfit/01/a.png");
  });

  it("cycleMedia with no indexed images warns instead of displaying", () => {
    const h = makeHarness({ images: [] });
    createMediaController(h.ctx).cycleMedia(1);
    expect(h.state.currentImage).toBeNull();
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((med) => med.includes("# media_next: no indexed images"))).toBe(true);
  });

  it("randomMedia picks from the pool and avoids the empty-pool crash", () => {
    const pics = [img("s/a.png")];
    const h = makeHarness({ images: pics });
    createMediaController(h.ctx).randomMedia();
    expect(h.state.currentImage).toBe("display://s/a.png");
  });
});

describe("clearMediaState vs clearNow (deliberate divergence)", () => {
  it("clearMediaState honors persistentMedia but always re-arms the sticky latch", () => {
    const h = makeHarness();
    const m = createMediaController(h.ctx);
    h.state.currentImage = "display://x.png";
    h.state.persistentMedia = true;
    m.clearMediaState();
    expect(h.state.lastLoadedStickyMedia).toBeNull();
    expect(h.state.currentImage).toBe("display://x.png"); // persistent → kept

    h.state.persistentMedia = false;
    h.state.currentFit = "cover";
    h.state.mediaNaturalW = 800;
    m.clearMediaState();
    expect(h.state.currentImage).toBeNull();
    expect(h.state.currentFit).toBe("contain");
    expect(h.state.mediaNaturalW).toBeNull();
    expect(h.engine.vars["last_media_source"]).toBe("none");
  });

  it("clearNow ignores persistentMedia and keeps latch/fit/naturals", () => {
    const h = makeHarness();
    const m = createMediaController(h.ctx);
    h.state.currentImage = "display://x.png";
    h.state.persistentMedia = true;
    h.state.currentFit = "cover";
    h.state.mediaNaturalW = 800;
    m.clearNow();
    expect(h.state.currentImage).toBeNull();          // cleared despite persistent
    expect(h.state.lastLoadedStickyMedia).toBe("sticky-value"); // latch untouched
    expect(h.state.currentFit).toBe("cover");          // fit untouched
    expect(h.state.mediaNaturalW).toBe(800);           // naturals untouched
  });
});

describe("resolveAndApplyMedia", () => {
  it("resolves an exact filename without CLIP and seeds a 1-item playlist", async () => {
    const pics = [img("/stories/test/media/dock.png")];
    const h = makeHarness({ images: pics });
    const m = createMediaController(h.ctx);
    await m.resolveAndApplyMedia("dock.png", {});
    expect(planMedia).not.toHaveBeenCalled();
    expect(h.state.currentImage).toBe("display:///stories/test/media/dock.png");
    expect(h.engine.vars["last_media_source"]).toBe("exact");
    expect(h.state.mediaPlaylist).toHaveLength(1);
  });

  it("routes a semantic query through the planner and applies the pick + effect", async () => {
    const pics = [img("media/sunset.png")];
    vi.mocked(planMedia).mockResolvedValue({
      source: "llm",
      filename: "sunset.png",
      path: "media/sunset.png",
      confidence: 0.9,
      selectionConfidence: 0.9,
      confidenceSource: "llm",
      reasoning: "matches",
      candidates: [{ filename: "sunset.png", similarity: 0.9 }],
      validCandidates: [{ path: "media/sunset.png" }],
    } as never);
    const h = makeHarness({ images: pics });
    const m = createMediaController(h.ctx);
    await m.resolveAndApplyMedia("a warm sunset", { effect: "sepia" });
    expect(planMedia).toHaveBeenCalled();
    expect(h.state.currentImage).toBe("display://media/sunset.png");
    expect(h.state.currentEffect).toBe("sepia(0.8)");
    expect(h.engine.vars["last_media_filename"]).toBe("sunset.png");
    expect(h.state.mediaPlaylist).toHaveLength(1);
  });

  it("stacks an effect list with strengths into one CSS filter and reports dropped effects", async () => {
    const pics = [img("media/old.png")];
    const h = makeHarness({ images: pics });
    const m = createMediaController(h.ctx);
    await m.resolveAndApplyMedia("old.png", { effect: "grayscale blur(1px)" });
    expect(h.state.currentImage).toBe("display://media/old.png");
    expect(h.state.currentEffect).toBe("grayscale(1) blur(1px)");

    // A later fire with no effect tag clears the filter (per-fire option).
    await m.resolveAndApplyMedia("old.png", {});
    expect(h.state.currentEffect).toBeNull();

    // Unknown names are dropped (warning row), the readable part still applies.
    transparencyLogs.set([]);
    await m.resolveAndApplyMedia("old.png", { effect: "vignette sepia" });
    expect(h.state.currentEffect).toBe("sepia(0.8)");
    const warning = get(transparencyLogs).find((e) => e.message.includes("# media_effect:"));
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toContain("vignette");
  });

  it("clears media and playlist on a true no-match", async () => {
    const h = makeHarness({ images: [img("media/a.png")] });
    h.state.currentImage = "display://media/a.png";
    const m = createMediaController(h.ctx);
    await m.resolveAndApplyMedia("nothing like this", {});
    expect(h.state.currentImage).toBeNull();
    expect(h.engine.vars["last_media_source"]).toBe("none");
    expect(h.state.mediaPlaylist).toHaveLength(0);
    // A semantic miss is the quiet placeholder, not a failure notice.
    expect(h.state.mediaFailure).toBeNull();
  });

  it("shows a Can't find notice when a named file is missing", async () => {
    const h = makeHarness({ images: [img("media/a.png")] });
    await createMediaController(h.ctx).resolveAndApplyMedia("gone.png", {});
    expect(h.state.currentImage).toBeNull();
    expect(h.state.mediaFailure?.title).toBe("Can't find gone.png");
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((msg) => msg.startsWith("Can't find gone.png"))).toBe(true);
  });

  it("shows a Can't decode notice for an unsupported format instead of searching", async () => {
    const h = makeHarness({ images: [img("media/a.png")] });
    h.state.currentImage = "display://media/a.png";
    await createMediaController(h.ctx).resolveAndApplyMedia("scans/page.TIFF", {});
    expect(planMedia).not.toHaveBeenCalled();
    expect(h.state.currentImage).toBeNull();
    expect(h.state.mediaFailure?.title).toBe("Can't decode page.TIFF");
    expect(h.state.mediaFailure?.detail).toContain(".tiff isn't a supported format");
  });

  it("a successful resolve clears a previous failure notice", async () => {
    const h = makeHarness({ images: [img("/stories/test/media/dock.png")] });
    const m = createMediaController(h.ctx);
    await m.resolveAndApplyMedia("gone.png", {});
    expect(h.state.mediaFailure).not.toBeNull();
    await m.resolveAndApplyMedia("dock.png", {});
    expect(h.state.mediaFailure).toBeNull();
    expect(h.state.currentImage).toBe("display:///stories/test/media/dock.png");
  });
});

describe("decode failures from the web view", () => {
  const fakeEl = (tagName: string, src: string, extra: Record<string, unknown> = {}) =>
    ({ tagName, currentSrc: src, src, getAttribute: () => src, ...extra });

  it("an <img> error replaces the image with Can't decode <file>", () => {
    const h = makeHarness();
    h.state.currentImage = "display://media/photo.webp";
    const m = createMediaController(h.ctx);
    m.handleMediaError({ target: fakeEl("IMG", "display://media/photo.webp") } as unknown as Event);
    expect(h.state.currentImage).toBeNull();
    expect(h.state.mediaFailure?.title).toBe("Can't decode photo.webp");
    expect(h.state.mediaNaturalW).toBeNull();
  });

  it("a <video> error carries the web view's own message", () => {
    const h = makeHarness();
    h.state.currentVideo = "display://media/clip.mov";
    const m = createMediaController(h.ctx);
    const error = { code: 4, message: "DEMUXER_ERROR_NO_SUPPORTED_STREAMS" };
    m.handleMediaError({ target: fakeEl("VIDEO", "display://media/clip.mov", { error }) } as unknown as Event);
    expect(h.state.currentVideo).toBeNull();
    expect(h.state.mediaFailure?.title).toBe("Can't decode clip.mov");
    expect(h.state.mediaFailure?.detail).toContain("DEMUXER_ERROR_NO_SUPPORTED_STREAMS");
  });

  it("a video whose track can't be decoded (0×0 metadata) is a failure, not black", () => {
    const h = makeHarness();
    h.state.currentVideo = "display://media/hevc.mp4";
    const m = createMediaController(h.ctx);
    m.handleVideoLoadedMetadata({
      target: fakeEl("VIDEO", "display://media/hevc.mp4", { videoWidth: 0, videoHeight: 0 }),
    } as unknown as Event);
    expect(h.state.currentVideo).toBeNull();
    expect(h.state.mediaFailure?.title).toBe("Can't decode hevc.mp4");
  });

  it("knot change and clear_media() drop the notice", () => {
    const h = makeHarness();
    const m = createMediaController(h.ctx);
    m.handleMediaError({ target: fakeEl("IMG", "display://media/x.png") } as unknown as Event);
    m.clearMediaState();
    expect(h.state.mediaFailure).toBeNull();
    m.handleMediaError({ target: fakeEl("IMG", "display://media/x.png") } as unknown as Event);
    m.clearNow();
    expect(h.state.mediaFailure).toBeNull();
  });
});

describe("resolveAndApplyMedia — planner round-trip", () => {
  it("keeps the current media on an LLM label round-trip failure", async () => {
    vi.mocked(planMedia).mockResolvedValue({
      source: "none",
      filename: "",
      path: "",
      confidence: 0,
      selectionConfidence: 0,
      confidenceSource: "none",
      reasoning: "label round-trip failed",
      candidates: [],
      validCandidates: [],
      matchUnresolved: true,
    } as never);
    const h = makeHarness({ images: [img("media/a.png")] });
    h.state.currentImage = "display://media/a.png";
    await createMediaController(h.ctx).resolveAndApplyMedia("something", {});
    expect(h.state.currentImage).toBe("display://media/a.png");
  });
});

describe("resolveShot", () => {
  it("displays the embedding pick from the outfit folder", async () => {
    const pics = [img("char/outfit/01/smile.png")];
    vi.mocked(selectShotByEmbedding).mockResolvedValue({
      path: "char/outfit/01/smile.png",
      index: 0,
      reasoning: "best",
    } as never);
    const h = makeHarness({ images: pics, outfitFolder: "char/outfit/01" });
    await createMediaController(h.ctx).resolveShot("a warm smile", "guide");
    expect(h.state.currentImage).toBe("display://char/outfit/01/smile.png");
  });

  it("drops a stale deferred pick when the pipeline epoch moved on", async () => {
    const pics = [img("char/outfit/01/smile.png")];
    vi.mocked(selectShotByEmbedding).mockImplementation(async () => {
      h.state.pipelineEpoch = 5; // pipeline moved on mid-selection
      return { path: "char/outfit/01/smile.png", index: 0, reasoning: "best" } as never;
    });
    const h = makeHarness({ images: pics, outfitFolder: "char/outfit/01" });
    await createMediaController(h.ctx).resolveShot("a warm smile", "guide", 0);
    expect(h.state.currentImage).toBeNull();
  });

  it("warns and returns when no outfit or character folder exists", async () => {
    const h = makeHarness({ images: [], outfitFolder: null });
    await createMediaController(h.ctx).resolveShot("anything", "guide");
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((med) => med.includes("# shot: ignored"))).toBe(true);
  });
});

describe("# media_type: constrains search outcome and playlist", () => {
  // Harness scope: speaker "guide" with no character → story media/ only.
  const S = "/stories/test/media";
  const library = () => [
    img(`${S}/rain.jpg`),
    vid(`${S}/rain.mp4`),
    vid(`${S}/bars.mp4`),
    aud(`${S}/theme.mp3`),
    vid("/elsewhere/out_of_scope.mp4"),
  ];

  it("video routes to the video planner with only in-scope videos, shows a video, seeds a video-only playlist", async () => {
    vi.mocked(planVideoMedia).mockResolvedValue({
      source: "text",
      filename: "rain.mp4",
      path: `${S}/rain.mp4`,
      confidence: 0.71,
      selectionConfidence: 0.71,
      confidenceSource: "text_similarity",
      reasoning: "Best video by text similarity.",
      description: "Rain on a window.",
      candidates: [{ filename: "rain.mp4", path: `${S}/rain.mp4`, similarity: 0.71 }],
      validCandidates: [
        { filename: "rain.mp4", path: `${S}/rain.mp4`, score: 0.71 },
        // A wrongly-kinded entry must never reach the playlist.
        { filename: "rain.jpg", path: `${S}/rain.jpg`, score: 0.5 },
        { filename: "bars.mp4", path: `${S}/bars.mp4`, score: 0.4 },
      ],
    } as never);
    const h = makeHarness({ images: library() });
    await createMediaController(h.ctx).resolveAndApplyMedia("rain", { type: "video" });

    expect(planMedia).not.toHaveBeenCalled();
    const passed = vi.mocked(planVideoMedia).mock.calls[0][1] as StoryMedia[];
    expect(passed.map((m) => m.path).sort()).toEqual([`${S}/bars.mp4`, `${S}/rain.mp4`]);
    expect(h.state.currentVideo).toBe(`display://${S}/rain.mp4`);
    expect(h.state.currentImage).toBeNull();
    expect(h.state.mediaPlaylist.map((m) => m.filename)).toEqual(["rain.mp4", "bars.mp4"]);
    expect(h.engine.vars["last_media_source"]).toBe("text");
    expect(h.engine.vars["last_media_score_source"]).toBe("text_similarity");
    expect(h.engine.vars["last_media_description"]).toBe("Rain on a window.");
  });

  it("video with no match shows the placeholder (never an image) and says why", async () => {
    const h = makeHarness({ images: library() });
    h.state.currentImage = `display://${S}/rain.jpg`;
    await createMediaController(h.ctx).resolveAndApplyMedia("a dragon", { type: "video" });
    expect(h.state.currentImage).toBeNull();
    expect(h.state.currentVideo).toBeNull();
    expect(h.state.mediaPlaylist).toHaveLength(0);
    const warn = get(transparencyLogs).find((e) => e.source === "media_type");
    expect(warn?.severity).toBe("warning");
    expect(warn?.message).toContain("# media_type: video — no video shown for \"a dragon\"");
  });

  it("video with no videos in scope logs that the scope holds none", async () => {
    const h = makeHarness({ images: [img(`${S}/rain.jpg`)] });
    await createMediaController(h.ctx).resolveAndApplyMedia("rain", { type: "video" });
    const warn = get(transparencyLogs).find((e) => e.source === "media_type");
    expect(warn?.message).toContain("no videos in the search scope");
  });

  it("a video below media_threshold is rejected with the reason", async () => {
    vi.mocked(planVideoMedia).mockResolvedValue({
      source: "text",
      filename: "rain.mp4",
      path: `${S}/rain.mp4`,
      confidence: 0.41,
      selectionConfidence: 0.41,
      confidenceSource: "text_similarity",
      reasoning: "Best video.",
      candidates: [],
      validCandidates: [{ filename: "rain.mp4", path: `${S}/rain.mp4`, score: 0.41 }],
    } as never);
    const h = makeHarness({ images: library() });
    await createMediaController(h.ctx).resolveAndApplyMedia("rain", { type: "video", threshold: 0.6 });
    expect(h.state.currentVideo).toBeNull();
    const warn = get(transparencyLogs).find((e) => e.source === "media_type");
    expect(warn?.message).toContain("below media_threshold 0.6");
  });

  it("photo never shows an off-library video pick from the planner", async () => {
    vi.mocked(planMedia).mockResolvedValue({
      source: "clip+llm",
      filename: "out_of_scope.mp4",
      path: "/elsewhere/out_of_scope.mp4",
      confidence: 0.3,
      selectionConfidence: 0.3,
      confidenceSource: "clip_similarity",
      reasoning: "picked",
      candidates: [],
      validCandidates: [],
    } as never);
    const h = makeHarness({ images: [img(`${S}/rain.jpg`)] });
    await createMediaController(h.ctx).resolveAndApplyMedia("rain", { type: "photo" });
    expect(planVideoMedia).not.toHaveBeenCalled();
    expect(h.state.currentVideo).toBeNull();
    expect(h.state.currentImage).toBeNull();
    expect(get(transparencyLogs).some((e) => e.source === "media_type")).toBe(true);
  });

  it("untyped searches still go to the image planner (any = default)", async () => {
    const h = makeHarness({ images: library() });
    await createMediaController(h.ctx).resolveAndApplyMedia("rain", { type: "any" });
    expect(planMedia).toHaveBeenCalled();
    expect(planVideoMedia).not.toHaveBeenCalled();
    expect(get(transparencyLogs).some((e) => e.source === "media_type")).toBe(false);
  });

  it("the folder-default playlist never holds audio, and video restricts it to videos", () => {
    const h = makeHarness({ images: library() });
    const m = createMediaController(h.ctx);
    m.cycleMedia(1);
    expect(h.state.mediaPlaylist.map((x) => x.filename)).toEqual(["bars.mp4", "rain.jpg", "rain.mp4"]);

    m.clearMediaState();
    m.cycleMedia(1, "video");
    expect(h.state.mediaPlaylist.map((x) => x.filename)).toEqual(["bars.mp4", "rain.mp4"]);
    expect(h.state.currentVideo).toBe(`display://${S}/bars.mp4`);
    m.cycleMedia(1, "video");
    expect(h.state.currentVideo).toBe(`display://${S}/rain.mp4`);

    m.clearMediaState();
    m.randomMedia("photo");
    expect(h.state.mediaPlaylist.map((x) => x.filename)).toEqual(["rain.jpg"]);
    expect(h.state.currentImage).toBe(`display://${S}/rain.jpg`);
  });

  it("a typed directive narrows a mixed search playlist, starting on its first match", () => {
    const h = makeHarness({ images: library() });
    const m = createMediaController(h.ctx);
    m.setMediaPlaylist([img(`${S}/rain.jpg`), vid(`${S}/rain.mp4`), vid(`${S}/bars.mp4`)]);
    m.cycleMedia(1, "video");
    expect(h.state.mediaPlaylist.map((x) => x.filename)).toEqual(["rain.mp4", "bars.mp4"]);
    expect(h.state.currentVideo).toBe(`display://${S}/rain.mp4`);
    m.cycleMedia(1); // untyped next keeps cycling the narrowed pool
    expect(h.state.currentVideo).toBe(`display://${S}/bars.mp4`);
  });

  it("a typed directive with nothing of its kind warns about that kind", () => {
    const h = makeHarness({ images: [img(`${S}/rain.jpg`)] });
    createMediaController(h.ctx).randomMedia("video");
    expect(h.state.currentImage).toBeNull();
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((msg) => msg.includes("# media_random: no indexed videos") && msg.includes("# media_type: video"))).toBe(true);
  });
});

describe("explicit files resolve through the scope ladder", () => {
  const S = "/stories/test";
  const HOST = "/chars/host";
  const OUTFIT = `${HOST}/outfit/01`;
  const RIVAL = "/chars/rival";
  // Rival listed first: the old library-wide basename lookup showed this one.
  const library = () => [
    img(`${RIVAL}/front.png`),
    img(`${HOST}/front.png`),
    img(`${OUTFIT}/front.png`),
    img(`${HOST}/outfit/02/side.png`),
    img(`${RIVAL}/only_rival.png`),
    img(`${S}/media/cart.jpg`),
    img(`${HOST}/poses/a.png`),
    img(`${RIVAL}/poses/a.png`),
    img(`${RIVAL}/workout/02.jpg`),
  ];
  const hostHarness = (extra: Partial<HarnessOpts> = {}) =>
    makeHarness({
      images: library(),
      speaker: "host",
      characters: { host: HOST, rival: RIVAL },
      outfitFolders: { host: OUTFIT },
      ...extra,
    });
  const fileLogs = () => get(transparencyLogs).filter((e) => e.source === "media_file");

  it("the speaker's outfit-layer front.png beats another loaded character's, logged green as tier 1", async () => {
    const h = hostHarness();
    await createMediaController(h.ctx).resolveAndApplyMedia("front.png", {});
    expect(planMedia).not.toHaveBeenCalled();
    expect(h.state.currentImage).toBe(`display://${OUTFIT}/front.png`);
    expect(h.engine.vars["last_media_source"]).toBe("exact");
    const [row] = fileLogs();
    expect(row.severity).toBe("safe");
    expect(row.message).toContain("tier 1");
  });

  it("the rival speaking gets the rival's front.png", async () => {
    const h = hostHarness({ speaker: "rival" });
    await createMediaController(h.ctx).resolveAndApplyMedia("front.png", {});
    expect(h.state.currentImage).toBe(`display://${RIVAL}/front.png`);
  });

  it("a file in another outfit of the speaker resolves in tier 2", async () => {
    const h = hostHarness();
    await createMediaController(h.ctx).resolveAndApplyMedia("side.png", {});
    expect(h.state.currentImage).toBe(`display://${HOST}/outfit/02/side.png`);
    expect(fileLogs()[0].message).toContain("tier 2");
  });

  it("a file only in another character's folder is shown with a yellow 'found outside scope' warning", async () => {
    const h = hostHarness();
    await createMediaController(h.ctx).resolveAndApplyMedia("only_rival.png", {});
    expect(h.state.currentImage).toBe(`display://${RIVAL}/only_rival.png`);
    const [row] = fileLogs();
    expect(row.severity).toBe("warning");
    expect(row.message).toContain("found outside scope");
    expect(row.message).toContain(`${RIVAL}/only_rival.png`);
  });

  it("duplicates within a tier log a warning naming the winner and the others", async () => {
    const h = hostHarness({ outfitFolders: {} }); // un-dressed: tier 1 = whole host + story
    await createMediaController(h.ctx).resolveAndApplyMedia("front.png", {});
    expect(h.state.currentImage).toBe(`display://${HOST}/front.png`); // shallowest
    const dup = fileLogs().find((e) => e.severity === "warning");
    expect(dup?.message).toContain("matches 2 files");
    expect(dup?.message).toContain(`showing ${HOST}/front.png`);
    expect(dup?.message).toContain(`${OUTFIT}/front.png`);
  });

  it("a '/' path tries the story first, then the speaker's character folder", async () => {
    const h = hostHarness();
    const m = createMediaController(h.ctx);
    await m.resolveAndApplyMedia("media/cart.jpg", {});
    expect(h.state.currentImage).toBe(`display://${S}/media/cart.jpg`);
    await m.resolveAndApplyMedia("poses/a.png", {});
    expect(h.state.currentImage).toBe(`display://${HOST}/poses/a.png`);
    expect(fileLogs().at(-1)?.message).toContain("under the character folder");
  });

  it("a '/' path that only suffix-matches an unrelated character folder is Can't find", async () => {
    const h = hostHarness();
    await createMediaController(h.ctx).resolveAndApplyMedia("workout/02.jpg", {});
    expect(h.state.currentImage).toBeNull();
    expect(h.state.mediaFailure?.title).toBe("Can't find 02.jpg");
  });

  it("# media_from: <slot> redirects a path's character step to that slot's character", async () => {
    const h = hostHarness();
    await createMediaController(h.ctx).resolveAndApplyMedia("poses/a.png", { from: "rival" });
    expect(h.state.currentImage).toBe(`display://${RIVAL}/poses/a.png`);
  });

  it("# media_from: story skips the character step", async () => {
    const h = hostHarness();
    await createMediaController(h.ctx).resolveAndApplyMedia("poses/a.png", { from: "story" });
    expect(h.state.currentImage).toBeNull();
    expect(h.state.mediaFailure?.title).toBe("Can't find a.png");
  });
});

describe("description search: a pick below media_threshold broadens to tier 2", () => {
  const S = "/stories/test";
  const HOST = "/chars/host";
  const OUTFIT = `${HOST}/outfit/01`;
  const pick = (path: string, confidence: number) => ({
    source: "clip+llm",
    filename: path.split("/").pop()!,
    path,
    confidence,
    selectionConfidence: confidence,
    confidenceSource: "clip_similarity",
    reasoning: "picked",
    candidates: [],
    validCandidates: [{ path }],
  });
  const harness = () =>
    makeHarness({
      images: [img(`${OUTFIT}/portrait.png`), img(`${HOST}/outfit/02/park.png`), img(`${S}/media/x.png`)],
      speaker: "host",
      characters: { host: HOST },
      outfitFolders: { host: OUTFIT },
    });

  it("tier-1 pick below threshold → tier-2 pass above threshold is shown", async () => {
    vi.mocked(planMedia)
      .mockResolvedValueOnce(pick(`${OUTFIT}/portrait.png`, 0.12) as never)
      .mockResolvedValueOnce(pick(`${HOST}/outfit/02/park.png`, 0.31) as never);
    const h = harness();
    await createMediaController(h.ctx).resolveAndApplyMedia("a sunset over a park", { threshold: 0.2 });
    expect(planMedia).toHaveBeenCalledTimes(2);
    expect(vi.mocked(planMedia).mock.calls[0][1]?.allowedFolders).toEqual([OUTFIT, S]);
    expect(vi.mocked(planMedia).mock.calls[1][1]?.allowedFolders).toEqual([HOST, S]);
    expect(h.state.currentImage).toBe(`display://${HOST}/outfit/02/park.png`);
    const messages = get(transparencyLogs).map((e) => e.message);
    expect(messages.some((msg) => msg.includes("below media_threshold 0.2 — broadening"))).toBe(true);
  });

  it("tier 2 also below threshold → quiet placeholder, broadened only once", async () => {
    vi.mocked(planMedia)
      .mockResolvedValueOnce(pick(`${OUTFIT}/portrait.png`, 0.12) as never)
      .mockResolvedValueOnce(pick(`${HOST}/outfit/02/park.png`, 0.15) as never);
    const h = harness();
    await createMediaController(h.ctx).resolveAndApplyMedia("a sunset over a park", { threshold: 0.2 });
    expect(planMedia).toHaveBeenCalledTimes(2);
    expect(h.state.currentImage).toBeNull();
    expect(h.state.mediaFailure).toBeNull();
  });

  it("a tier-1 pick above threshold is shown without a second pass", async () => {
    vi.mocked(planMedia).mockResolvedValueOnce(pick(`${OUTFIT}/portrait.png`, 0.3) as never);
    const h = harness();
    await createMediaController(h.ctx).resolveAndApplyMedia("a portrait", { threshold: 0.2 });
    expect(planMedia).toHaveBeenCalledTimes(1);
    expect(h.state.currentImage).toBe(`display://${OUTFIT}/portrait.png`);
  });

  it("video search: a tier-1 clip below threshold broadens to tier 2 the same way", async () => {
    const clip = (path: string, confidence: number) => ({ ...pick(path, confidence), source: "text", confidenceSource: "text_similarity" });
    vi.mocked(planVideoMedia)
      .mockResolvedValueOnce(clip(`${S}/media/rain.mp4`, 0.4) as never)
      .mockResolvedValueOnce(clip(`${HOST}/clips/storm.mp4`, 0.8) as never);
    const h = makeHarness({
      images: [vid(`${S}/media/rain.mp4`), vid(`${HOST}/clips/storm.mp4`)],
      speaker: "host",
      characters: { host: HOST },
      outfitFolders: { host: OUTFIT },
    });
    await createMediaController(h.ctx).resolveAndApplyMedia("a storm", { type: "video", threshold: 0.6 });
    expect(planVideoMedia).toHaveBeenCalledTimes(2);
    expect(h.state.currentVideo).toBe(`display://${HOST}/clips/storm.mp4`);
  });
});

describe("# media_per_line: — reactToLine (1.16)", () => {
  const pics = [img("char/angry.jpeg"), img("char/happy.jpeg"), img("char/looks_away.jpeg")];
  const tick = () => new Promise((r) => setTimeout(r, 0));

  function perLineHarness() {
    const h = makeHarness({ images: pics, speaker: "guest", characters: { guest: "char" } });
    h.ctx.getCurrentTags = () => ({ speaker: "guest", media_per_line: "true" });
    return h;
  }

  it("does nothing when the knot does not carry the tag", async () => {
    const h = makeHarness({ images: pics, speaker: "guest", characters: { guest: "char" } });
    createMediaController(h.ctx).reactToLine("guest", "Fine.", { expression: "angry" }, 0);
    await tick();
    expect(selectShotByEmbedding).not.toHaveBeenCalled();
  });

  it("matches expression + private thought against the live # media: playlist", async () => {
    const h = perLineHarness();
    const m = createMediaController(h.ctx);
    m.setMediaPlaylist([pics[0], pics[2]]); // the search kept two of the three
    vi.mocked(selectShotByEmbedding).mockResolvedValue({
      path: "char/looks_away.jpeg",
      index: 1,
      reasoning: "",
    } as never);

    m.reactToLine("guest", "Whatever.", { expression: "evasive", internal: "she's dodging the question" }, 0);

    await vi.waitFor(() => expect(selectShotByEmbedding).toHaveBeenCalled());
    const [query, candidates] = vi.mocked(selectShotByEmbedding).mock.calls[0];
    expect(query).toBe("evasive — she's dodging the question");
    expect(candidates.map((c) => c.path)).toEqual(["char/angry.jpeg", "char/looks_away.jpeg"]);
    await vi.waitFor(() => expect(h.state.currentImage).toBe("display://char/looks_away.jpeg"));
    // One-shot swap: the playlist itself is untouched.
    expect(h.state.mediaPlaylist).toHaveLength(2);
    const row = get(transparencyLogs).find((e) => e.source === "media_per_line");
    expect(row?.details).toMatchObject({ poolSource: "playlist" });
  });

  it("falls back to the speaker's folder with no search playlist, and to the spoken line with no reaction", async () => {
    const h = perLineHarness();
    const m = createMediaController(h.ctx);
    vi.mocked(selectShotByEmbedding).mockResolvedValue({ path: "char/happy.jpeg", index: 1, reasoning: "" } as never);

    m.reactToLine("guest", "Good to see you.", {}, 0);

    await vi.waitFor(() => expect(selectShotByEmbedding).toHaveBeenCalled());
    const [query, candidates] = vi.mocked(selectShotByEmbedding).mock.calls[0];
    expect(query).toBe("Good to see you.");
    expect(candidates).toHaveLength(3);
    await vi.waitFor(() => expect(h.state.currentImage).toBe("display://char/happy.jpeg"));
    const row = get(transparencyLogs).find((e) => e.source === "media_per_line");
    expect(row?.details).toMatchObject({ poolSource: "folder" });
  });

  it("drops the pick when the pipeline moved on while the matcher ran", async () => {
    const h = perLineHarness();
    const m = createMediaController(h.ctx);
    m.setMediaPlaylist(pics);
    vi.mocked(selectShotByEmbedding).mockImplementation(async () => {
      h.state.pipelineEpoch = 7;
      return { path: "char/angry.jpeg", index: 0, reasoning: "" };
    });

    m.reactToLine("guest", "Hmph.", { expression: "angry" }, 0);

    await vi.waitFor(() => expect(selectShotByEmbedding).toHaveBeenCalled());
    await tick();
    expect(h.state.currentImage).toBeNull();
  });
});
