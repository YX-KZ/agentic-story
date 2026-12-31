// Mounted proof for the showcase's Outfit Menu exhibit
// (stories/_showcase/wings/outfits.ink), played from the SHIPPED story with
// only the opening divert pointed at the exhibit's door.
//
// The trainer's default character is Coach Workout's own cast member, so most
// players meet a stand-in without outfits first. It pins both visits:
//   - the stand-in: the how-to text shows at once, nothing is generated, and
//     no wardrobe is offered;
//   - a trainer with outfits: the door puts on their default outfit without an
//     LLM call and shows it, the menu lists every outfit, a pick is on screen
//     as soon as it is made and stays up through the next talk, "Never mind"
//     brings the earlier one back, and leaving clears the screen.
// The Outfit Transitions exhibit next door shows the worn state in each scene.
// The branches are pinned headless in showcase.test.ts; here the real
// # outfit: handler has to run before the next knot reads trainer_outfit.

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readStory } from "$lib/conformance/walk";

class FakeGain {
  gain = { value: 1 };
  connect() {}
}
class FakeAudioContext {
  destination = {};
  state = "running";
  createGain() {
    return new FakeGain();
  }
  decodeAudioData() {
    return Promise.reject(new Error("no audio in jsdom"));
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}
(globalThis as Record<string, unknown>).AudioContext = FakeAudioContext;

const showcase = readStory("_showcase");
let door = "outfit_menu_enter";

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
function emitEvent(name: string, payload: unknown) {
  for (const cb of eventListeners.get(name) ?? []) cb({ payload });
}

/** Has the player added the trainer's default character to their library? */
let trainerAdded = false;
let outfitSelectorCalls = 0;
const streamPrompts: string[] = [];

const TRAINER_OUTFITS = {
  default: "warmup",
  items: [
    { id: "warmup", label: "Warm-up", prompt: "mid stretch in a bright gym", fits: "stretching" },
    { id: "planks", label: "Plank hold", prompt: "forearm plank on the gym floor", fits: "core work" },
    {
      id: "rowing",
      label: "Rowing",
      prompt: "on a rowing machine",
      fits: "cardio",
      series: [
        { state: 1, label: "steady", prompt: "steady pace" },
        { transition: 2, label: "water break", prompts: ["drinking water"] },
        { state: 2, label: "harder", prompt: "pushed pace" },
      ],
    },
  ],
};

// Two pictures per outfit: a stray extra # media_next would show the second.
const TRAINER_IMAGES = ["warmup/a", "warmup/b", "planks/a", "planks/b", "rowing/1/a", "rowing/t2/a", "rowing/2/a"].map((p) => ({
  filename: `${p.split("/").pop()}.jpeg`,
  path: `/characters/reyes_mendez_coach/${p}.jpeg`,
  description_path: null,
}));

/** The gallery's own picture: showing it for the stand-in trainer would be wrong. */
const GALLERY_IMAGE = {
  filename: "park.jpeg",
  path: "/_showcase/media/park.jpeg",
  description_path: null,
  media_type: "Image",
};

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: Listener) => {
    if (!eventListeners.has(name)) eventListeners.set(name, new Set());
    eventListeners.get(name)!.add(cb);
    return () => eventListeners.get(name)!.delete(cb);
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case "get_story":
        return {
          id: "_showcase",
          path: "/_showcase",
          ink_path: "/_showcase/_showcase.ink",
          ink_content: showcase.source.replace(/^-> start$/m, `-> ${door}`),
          includes: showcase.includes.files,
          media: [GALLERY_IMAGE],
          metadata: {
            title: "The Ink Gallery",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "2.0",
            schema_compatibility: { status: "supported", effective: "2.0" },
            tags: [],
            estimated_minutes: null,
            compatible_characters: [],
            content_warnings: [],
            direction: null,
            game_engine: null,
            llm_url: null,
            llm_sha256: null,
          },
        };
      case "get_character": {
        const id = String(args?.id ?? "guide");
        const isTrainer = id === "reyes_mendez_coach";
        if (isTrainer && !trainerAdded) throw new Error(`Character not found: ${id}`);
        return {
          id,
          path: `/characters/${id}`,
          definition_path: `/characters/${id}/${id}.toml`,
          definition: { name: id, personality: "Friendly.", ...(isTrainer ? { outfit: TRAINER_OUTFITS } : {}) },
          images: isTrainer ? TRAINER_IMAGES : [],
        };
      }
      case "get_current_settings":
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 4,
          n_parallel: 7,
          relaunched: false,
          max_character_slots: 4,
        };
      case "simple_completion":
        if (String(args?.systemPrompt ?? "").includes("select character outfits")) outfitSelectorCalls++;
        return "ok";
      case "stream_completion": {
        const requestId = args?.requestId as string;
        streamPrompts.push(String(args?.prompt ?? ""));
        const reply = JSON.stringify({ dialogue: "A line." });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 3,
            durationMs: 20,
            timeToFirstTokenMs: 5,
          });
        }, 20);
        return null;
      }
      case "story_stat_load_all":
        return { times_played: 1, times_died: 0, times_completed: 0, first_played: null, last_played: null };
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const choices = (c: HTMLElement) => [...c.querySelectorAll<HTMLButtonElement>("button.choice-button")];
const choiceLabels = (c: HTMLElement) => choices(c).map((b) => norm(b.textContent));
const storyText = (c: HTMLElement) => norm(c.querySelector(".text-box-scroll")?.textContent);

/** Tap past `...` pauses and the typewriter until `label` is a choice. */
async function tapUntilChoice(c: HTMLElement, label: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!choiceLabels(c).includes(label)) {
    if (Date.now() > deadline) {
      throw new Error(`no choice "${label}"; choices ${JSON.stringify(choiceLabels(c))}; text "${storyText(c)}"`);
    }
    c.querySelector<HTMLElement>("[data-story-player]")!.click();
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function choose(c: HTMLElement, label: string): Promise<void> {
  await tapUntilChoice(c, label);
  await fireEvent.click(choices(c).find((b) => norm(b.textContent) === label)!);
}

/** The picture on screen, as a path inside the trainer's folder; null = none. */
const picture = (c: HTMLElement) =>
  c
    .querySelector<HTMLImageElement>(".media-layer img.background-image")
    ?.getAttribute("src")
    ?.replace("asset:///characters/reyes_mendez_coach/", "") ?? null;

/** A new game with the story's default cast (no launcher picks). */
async function mountAtDoor(knot = "outfit_menu_enter") {
  door = knot;
  expect(showcase.source).toMatch(/^-> start$/m);
  const view = render(StoryPlayer, { storyId: "_showcase", characterIds: ["", "", "", ""], onExit: vi.fn() });
  await waitFor(() => expect(view.container.querySelector(".loading")).toBeNull(), { timeout: 10000 });
  expect(view.container.querySelector(".error-screen")).toBeNull();
  return view;
}

describe("showcase Outfit Menu exhibit (mounted, shipped story)", () => {
  beforeEach(() => {
    outfitSelectorCalls = 0;
    streamPrompts.length = 0;
  });

  it("the stand-in trainer: the how-to shows at once, with nothing generated", { timeout: 30000 }, async () => {
    trainerAdded = false;
    const { container: c, unmount } = await mountAtDoor();
    try {
      await tapUntilChoice(c, "Back to the media wing");
      expect(storyText(c)).toContain("This trainer has no outfits to browse");
      expect(storyText(c)).toContain("Then start a New Game here");
      expect(choiceLabels(c)).toEqual(["Back to the media wing"]);
      expect(streamPrompts).toEqual([]);
      expect(picture(c)).toBeNull();
    } finally {
      unmount();
    }
  });

  it("a trainer with outfits: the picture follows what they wear, scene to scene", { timeout: 60000 }, async () => {
    trainerAdded = true;
    const { container: c, unmount } = await mountAtDoor();
    const rows = () => [...c.querySelectorAll<HTMLButtonElement>("button.selection-row")];
    const openMenu = async () => {
      await choose(c, "Open the wardrobe");
      await waitFor(() => expect(rows()).toHaveLength(3), { timeout: 10000 });
    };
    try {
      // The door put on the default outfit and shows it, also behind the menu.
      await tapUntilChoice(c, "Open the wardrobe");
      expect(picture(c)).toBe("warmup/a.jpeg");
      await openMenu();
      expect(picture(c)).toBe("warmup/a.jpeg");
      expect(rows()[0].textContent).toContain("Warm-up");
      expect(rows()[1].textContent).toContain("Plank hold");
      expect(rows()[0].classList.contains("highlighted")).toBe(true);

      // The pick is on screen before the player decides.
      await fireEvent.keyDown(window, { key: "ArrowDown" });
      await fireEvent.keyDown(window, { key: "Enter" });
      await tapUntilChoice(c, "Wear it");
      expect(picture(c)).toBe("planks/a.jpeg");

      // "Never mind" brings the earlier outfit back.
      await choose(c, "Never mind");
      await tapUntilChoice(c, "Back to the wardrobe");
      expect(picture(c)).toBe("warmup/a.jpeg");

      // Worn: the same picture stays for the next talk and back at the wardrobe.
      await choose(c, "Back to the wardrobe");
      await openMenu();
      expect(rows()[0].classList.contains("highlighted")).toBe(true);
      await fireEvent.keyDown(window, { key: "ArrowDown" });
      await fireEvent.keyDown(window, { key: "Enter" });
      await choose(c, "Wear it");
      await tapUntilChoice(c, "Back to the wardrobe");
      expect(picture(c)).toBe("planks/a.jpeg");
      await choose(c, "Back to the wardrobe");
      await openMenu();
      expect(picture(c)).toBe("planks/a.jpeg");
      expect(rows()[1].classList.contains("highlighted")).toBe(true);
      await fireEvent.keyDown(window, { key: "Enter" });
      await choose(c, "Wear it");

      // Out of the exhibit: the trainer's picture does not follow.
      await choose(c, "Back to the media wing");
      await tapUntilChoice(c, "See outfit transitions");
      expect(picture(c)).toBeNull();
      expect(outfitSelectorCalls).toBe(0);
    } finally {
      unmount();
    }
  });
});

describe("showcase Outfit Transitions exhibit (mounted, shipped story)", () => {
  it.each([
    { who: "a trainer with a rowing series", added: true, first: "rowing/1/a.jpeg", last: "rowing/2/a.jpeg" },
    { who: "the stand-in trainer", added: false, first: null, last: null },
  ])("$who: first and last scene show the worn state", { timeout: 40000 }, async ({ added, first, last }) => {
    trainerAdded = added;
    streamPrompts.length = 0;
    const { container: c, unmount } = await mountAtDoor("outfit_transition_enter");
    try {
      await tapUntilChoice(c, "Call a water break");
      expect(picture(c)).toBe(first);
      expect(streamPrompts.some((p) => p.includes("on the rowing machine at a steady"))).toBe(true);
      // Reyes plays the transition; for the stand-in its knot is skipped.
      await choose(c, "Call a water break");
      if (added) await waitFor(() => expect(picture(c)).toBe("rowing/t2/a.jpeg"), { timeout: 5000 });
      await tapUntilChoice(c, "Back to the media wing");
      expect(picture(c)).toBe(last);
      expect(streamPrompts.some((p) => p.includes("You are rowing harder now"))).toBe(true);
    } finally {
      unmount();
    }
  });
});
