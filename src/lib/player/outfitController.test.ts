import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("$lib/outfitSelector", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$lib/outfitSelector")>();
  return {
    ...actual,
    selectOutfit: vi.fn(async () => ({
      outfitId: null,
      fallback: false,
      reasoning: "no pick",
    })),
    decideOutfitRequest: vi.fn(async () => ({
      verdict: "unresolved",
      outfitId: null,
      label: "",
      reason: "unclear",
      desc: "",
      fallback: false,
      reasoning: "unclear",
    })),
  };
});

import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { selectOutfit, decideOutfitRequest } from "$lib/outfitSelector";
import { createOutfitController, type OutfitControllerCtx } from "./outfitController";
import type { Character, StoryMedia } from "$lib/bridge";
import type { InkEngine } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";

const COACH = {
  id: "coach",
  path: "/chars/coach",
  definition: {
    name: "Coach",
    outfit: {
      default: "tracksuit",
      items: [
        { id: "tracksuit", label: "Tracksuit", prompt: "a red tracksuit" },
        {
          id: "planks",
          label: "Walkout planks",
          prompt: "walkout planks",
          series: [
            { state: 1, prompt: "standing tall" },
            { transition: 2, beat_hint: "you are mid-walkout — strained" },
            { state: 2, prompt: "plank hold" },
          ],
        },
      ],
    },
  },
} as unknown as Character;

function img(path: string): StoryMedia {
  return {
    filename: path.split("/").pop()!,
    path,
    description_path: null,
    media_type: "Image",
  };
}

function makeEngine(vars: Record<string, unknown> = {}) {
  return {
    vars,
    getVariable: vi.fn((name: string) => (name in vars ? vars[name] : null)),
    setVariable: vi.fn((name: string, value: unknown) => {
      vars[name] = value;
    }),
    jumpToKnot: vi.fn(),
  };
}

function makeHarness(opts: {
  vars?: Record<string, unknown>;
  images?: StoryMedia[];
  slots?: Record<string, { definition: Character | null }>;
} = {}) {
  const engine = makeEngine(opts.vars ?? {});
  const port = {
    setMediaPlaylist: vi.fn(),
    displayMediaItem: vi.fn(),
    setLastLoadedStickyMedia: vi.fn(),
    setActiveTransitionHint: vi.fn(),
  };
  const ctx: OutfitControllerCtx = {
    getEngine: () => engine as unknown as InkEngine,
    getMediaServiceInstance: () => ({
      getImages: () => opts.images ?? [],
      getAllMediaFiles: () => opts.images ?? [],
      getDisplayUrl: (p: string) => `asset://${p}`,
    }),
    getCharacterSlots: () => ({ slots: opts.slots ?? { coach: { definition: COACH } } }),
    setActiveTransitionHint: port.setActiveTransitionHint,
    setMediaPlaylist: port.setMediaPlaylist,
    displayMediaItem: port.displayMediaItem,
    setLastLoadedStickyMedia: port.setLastLoadedStickyMedia,
  };
  return { ctx, engine, port };
}

beforeEach(() => {
  transparencyLogs.set([]);
  vi.mocked(selectOutfit).mockReset();
  vi.mocked(selectOutfit).mockResolvedValue({
    outfitId: null,
    fallback: false,
    reasoning: "no pick",
  } as never);
  vi.mocked(decideOutfitRequest).mockReset();
  vi.mocked(decideOutfitRequest).mockResolvedValue({
    verdict: "unresolved",
    outfitId: null,
    label: "",
    reason: "unclear",
    desc: "",
    fallback: false,
    reasoning: "unclear",
  } as never);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

function logMessages(): string[] {
  return get(transparencyLogs).map((e) => e.message);
}

describe("resolveOutfitSlot", () => {
  it("resolves outfit_for first, then speaker, then the sole slot", () => {
    const h = makeHarness();
    const o = createOutfitController(h.ctx);
    expect(o.resolveOutfitSlot("coach", undefined)?.slotName).toBe("coach");
    expect(o.resolveOutfitSlot(undefined, "coach")?.slotName).toBe("coach");
    // Sole-slot fallback keeps outfit tags working in logic-only knots.
    expect(o.resolveOutfitSlot(undefined, undefined)?.slotName).toBe("coach");
  });

  it("returns null for an unknown slot", () => {
    const h = makeHarness();
    expect(createOutfitController(h.ctx).resolveOutfitSlot("nobody", undefined)).toBeNull();
  });
});

describe("initializeOutfitForSlot", () => {
  it("writes <slot>_name and nothing else", () => {
    const h = makeHarness();
    createOutfitController(h.ctx).initializeOutfitForSlot("coach", COACH);
    expect(h.engine.vars["coach_name"]).toBe("Coach");
    expect(h.engine.setVariable).toHaveBeenCalledTimes(1);
  });
});

describe("processOutfitTag", () => {
  it("applies the selector's pick: writes the outfit VARs and resets the media playlist", async () => {
    vi.mocked(selectOutfit).mockResolvedValue({
      outfitId: "tracksuit",
      fallback: false,
      reasoning: "matches",
    } as never);
    const h = makeHarness();
    await createOutfitController(h.ctx).processOutfitTag("something sporty", "coach", undefined, undefined);

    expect(h.engine.vars["coach_outfit"]).toBe("tracksuit");
    expect(h.engine.vars["coach_outfit_label"]).toBe("a red tracksuit");
    expect(h.engine.vars["coach_outfit_folder"]).toBe("/chars/coach/tracksuit");
    expect(h.engine.vars["coach_outfit_index"]).toBe(1);
    expect(h.engine.vars["coach_outfit_count"]).toBe(1);
    // Layer folder changed (un-worn → tracksuit) → playlist + sticky latch reset.
    expect(h.port.setMediaPlaylist).toHaveBeenCalledWith([]);
    expect(h.port.setLastLoadedStickyMedia).toHaveBeenCalledWith(null);
    expect(logMessages().some((m) => m.includes('coach → outfit "tracksuit"'))).toBe(true);
  });

  it('"none" un-wears the slot without an LLM call', async () => {
    const h = makeHarness({ vars: { coach_outfit_folder: "/chars/coach/tracksuit" } });
    await createOutfitController(h.ctx).processOutfitTag("none", "coach", undefined, undefined);
    expect(selectOutfit).not.toHaveBeenCalled();
    expect(h.engine.vars["coach_outfit"]).toBe("");
    expect(h.port.setMediaPlaylist).toHaveBeenCalledWith([]);
    expect(logMessages().some((m) => m.includes("outfit cleared (none)"))).toBe(true);
  });

  it("warns and skips when no target slot resolves", async () => {
    const h = makeHarness({ slots: { coach: { definition: COACH }, viktor: { definition: COACH } } });
    await createOutfitController(h.ctx).processOutfitTag("anything", undefined, undefined, undefined);
    expect(selectOutfit).not.toHaveBeenCalled();
    expect(logMessages().some((m) => m.includes("# outfit: ignored: no target slot"))).toBe(true);
  });
});

describe("processOutfitSeriesTag", () => {
  it("steps the active series (+1) and writes the clamped index VARs", () => {
    const h = makeHarness({
      vars: { coach_outfit: "planks", coach_outfit_index: 1 },
    });
    createOutfitController(h.ctx).processOutfitSeriesTag("+1", "coach", undefined);
    expect(h.engine.vars["coach_outfit_index"]).toBe(2);
    expect(h.engine.vars["coach_outfit_at_end"]).toBe(true);
    expect(logMessages().some((m) => m.includes("coach.planks: index 1 → 2"))).toBe(true);
  });

  it("no-ops with a pane note on a non-series outfit", () => {
    const h = makeHarness({
      vars: { coach_outfit: "tracksuit", coach_outfit_index: 1 },
    });
    createOutfitController(h.ctx).processOutfitSeriesTag("+1", "coach", undefined);
    expect(logMessages().some((m) => m.includes('outfit "tracksuit" on slot "coach" is not a series'))).toBe(true);
  });
});

describe("processOutfitTransitionTag", () => {
  const TAGS: StoryTags = {
    outfit_transition: "true",
    speaker: "coach",
    _transition_exit: "after_transition",
  } as StoryTags;

  it("plays: advances the index, shows an edge image, and installs the beat hint", () => {
    const edge = img("/chars/coach/planks/t2/mid.png");
    const h = makeHarness({
      vars: { coach_outfit: "planks", coach_outfit_index: 1 },
      images: [edge, img("/chars/coach/planks/1/a.png")],
    });
    const outcome = createOutfitController(h.ctx).processOutfitTransitionTag(TAGS, "walkout");

    expect(outcome).toBe("played");
    expect(h.engine.vars["coach_outfit_index"]).toBe(2);
    expect(h.port.displayMediaItem).toHaveBeenCalledWith(edge);
    expect(h.port.setActiveTransitionHint).toHaveBeenCalledWith({
      slot: "coach",
      hint: "you are mid-walkout — strained",
    });
    expect(h.engine.jumpToKnot).not.toHaveBeenCalled();
  });

  it("skips to the stamped exit when already at the final state", () => {
    const h = makeHarness({
      vars: { coach_outfit: "planks", coach_outfit_index: 2 },
      images: [img("/chars/coach/planks/t2/mid.png")],
    });
    const outcome = createOutfitController(h.ctx).processOutfitTransitionTag(TAGS, "walkout");
    expect(outcome).toBe("skipped");
    expect(h.engine.jumpToKnot).toHaveBeenCalledWith("after_transition");
    expect(logMessages().some((m) => m.includes("Skipped ==walkout== → ==after_transition=="))).toBe(true);
  });

  it("fails open (plays anyway) when a skip has no stamped exit", () => {
    const h = makeHarness({
      vars: { coach_outfit: "tracksuit", coach_outfit_index: 1 },
    });
    const outcome = createOutfitController(h.ctx).processOutfitTransitionTag(
      { outfit_transition: "true", speaker: "coach" } as StoryTags,
      "walkout"
    );
    expect(outcome).toBe("ignored");
    expect(h.engine.jumpToKnot).not.toHaveBeenCalled();
    expect(logMessages().some((m) => m.includes("no stamped exit divert, so it plays anyway"))).toBe(true);
  });
});

describe("processOutfitRequestTag", () => {
  // The request VARs only write when declared — predeclare them like the
  // preprocessor does.
  const REQUEST_VARS = {
    coach_request_outcome: "",
    coach_request_outfit: "",
    coach_request_label: "",
    coach_request_reason: "",
    coach_request_desc: "",
  };

  it("substitute verdict writes the request VARs and auto-applies the outfit", async () => {
    vi.mocked(decideOutfitRequest).mockResolvedValue({
      verdict: "substitute",
      outfitId: "planks",
      label: "Walkout planks",
      reason: "Closest match to the request.",
      desc: "walkout planks",
      fallback: false,
      reasoning: "planks fit",
    } as never);
    const h = makeHarness({ vars: { ...REQUEST_VARS } });
    const jumped = await createOutfitController(h.ctx).processOutfitRequestTag({
      outfit_request: "let's do planks",
      speaker: "coach",
    } as StoryTags);

    expect(jumped).toBe(false);
    expect(h.engine.vars["coach_request_outcome"]).toBe("substitute");
    expect(h.engine.vars["coach_request_outfit"]).toBe("planks");
    expect(h.engine.vars["coach_request_label"]).toBe("Walkout planks");
    expect(h.engine.vars["coach_outfit"]).toBe("planks"); // auto-applied
    expect(h.engine.jumpToKnot).not.toHaveBeenCalled();
  });

  it("unresolved verdict jumps to # on_unresolved: and applies nothing", async () => {
    const h = makeHarness({ vars: { ...REQUEST_VARS } });
    const jumped = await createOutfitController(h.ctx).processOutfitRequestTag({
      outfit_request: "do the impossible",
      speaker: "coach",
      on_unresolved: "-> clarify",
    } as StoryTags);

    expect(jumped).toBe(true);
    expect(h.engine.vars["coach_request_outcome"]).toBe("unresolved");
    expect(h.engine.vars["coach_outfit"]).toBeUndefined();
    expect(h.engine.jumpToKnot).toHaveBeenCalledWith("clarify");
  });

  it("an empty request skips the LLM and takes the clarification lane", async () => {
    const h = makeHarness({ vars: { ...REQUEST_VARS } });
    const jumped = await createOutfitController(h.ctx).processOutfitRequestTag({
      outfit_request: "   ",
      speaker: "coach",
      on_unresolved: "clarify",
    } as StoryTags);
    expect(decideOutfitRequest).not.toHaveBeenCalled();
    expect(jumped).toBe(true);
    expect(h.engine.vars["coach_request_outcome"]).toBe("unresolved");
  });
});

describe("processOutfitMenuTag", () => {
  const MENU_VARS = {
    coach_request_outcome: "",
    coach_request_outfit: "",
    coach_request_label: "",
    coach_request_reason: "",
    coach_request_desc: "",
  };

  it("writes the pick to the request VARs WITHOUT applying, no LLM involved", async () => {
    const h = makeHarness({
      vars: { ...MENU_VARS, coach_outfit: "" },
      images: [img("/chars/coach/tracksuit/red.jpg")],
    });
    const controller = createOutfitController(h.ctx);
    const done = controller.processOutfitMenuTag({
      outfit_menu: "Pick a look",
      outfit_menu_for: "coach",
    } as StoryTags);

    // The overlay request is pending — resolve it like the component would.
    const { pendingSelectionMenu, resolveSelectionMenu } = await import(
      "$lib/stores/selectionMenuStore"
    );
    const pending = get(pendingSelectionMenu);
    expect(pending?.title).toBe("Pick a look");
    expect(pending?.options.map((o) => o.id)).toEqual(["tracksuit", "planks"]);
    expect(pending?.options[0].thumbnailUrl).toBe("asset:///chars/coach/tracksuit/red.jpg");
    resolveSelectionMenu("planks");
    await done;

    expect(h.engine.vars["coach_request_outcome"]).toBe("exact");
    expect(h.engine.vars["coach_request_outfit"]).toBe("planks");
    expect(h.engine.vars["coach_request_label"]).toBe("Walkout planks");
    expect(h.engine.vars["coach_request_desc"]).toBe("walkout planks");
    expect(h.engine.vars["coach_outfit"]).toBe(""); // NOT applied
    expect(selectOutfit).not.toHaveBeenCalled();
    expect(decideOutfitRequest).not.toHaveBeenCalled();
    expect(logMessages().some((m) => m.includes('player picked "planks"'))).toBe(true);
  });

  it("a store reset while parked resolves null and writes nothing", async () => {
    const h = makeHarness({ vars: { ...MENU_VARS } });
    const done = createOutfitController(h.ctx).processOutfitMenuTag({
      outfit_menu: "",
      speaker: "coach",
    } as StoryTags);
    const { resetSelectionMenuStore } = await import("$lib/stores/selectionMenuStore");
    resetSelectionMenuStore();
    await done;
    expect(h.engine.vars["coach_request_outcome"]).toBe("");
  });

  it("warns and skips when the character declares no outfits", async () => {
    const bare = { ...COACH, definition: { name: "Bare" } } as unknown as Character;
    const h = makeHarness({ slots: { bare: { definition: bare } } });
    await createOutfitController(h.ctx).processOutfitMenuTag({
      outfit_menu: "Pick",
      outfit_menu_for: "bare",
    } as StoryTags);
    expect(logMessages().some((m) => m.includes("declares no outfits"))).toBe(true);
  });
});

describe("getActiveOutfitFolderForSlot", () => {
  it("returns the folder VAR when set, null when empty/unset", () => {
    const h = makeHarness({ vars: { coach_outfit_folder: "/chars/coach/tracksuit" } });
    const o = createOutfitController(h.ctx);
    expect(o.getActiveOutfitFolderForSlot("coach")).toBe("/chars/coach/tracksuit");
    expect(o.getActiveOutfitFolderForSlot("viktor")).toBeNull();
  });
});
