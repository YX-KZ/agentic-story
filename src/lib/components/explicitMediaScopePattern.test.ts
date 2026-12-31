// Mounted proof for scope-aware explicit files:
// `# media: front.png` resolves through the SAME scope ladder as a
// description search, so with two loaded characters that both ship a
// `front.png`, each speaker gets their own — through the real advance
// pipeline (StoryPlayer → mediaController → the slot/character ctx wiring),
// not just the controller unit. The rival's character is listed first in
// the library, so the old library-wide basename lookup would have shown the
// rival's picture for the host. The Tauri layer is mocked at invoke/listen,
// as in mediaTypePattern.test.ts.

import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

class FakeAudioContext {
  destination = {};
  state = "running";
  createGain() {
    return { gain: { value: 1 }, connect() {} };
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

const STORY = "/ems";
const HOST = "/chars/host";
const RIVAL = "/chars/rival";

const INK = `
/*
CHARACTERS:
  rival:
    description: A rival.
    default: rival
  host:
    description: The host.
    default: host
*/

-> intro

=== intro ===
# speaker: host
# media: front.png
"Welcome in."
+ [Next] -> rival_turn

=== rival_turn ===
# speaker: rival
# media: front.png
"Not so fast."
+ [Done] -> END
`;

const characterFor = (id: string, root: string, name: string) => ({
  id,
  path: root,
  definition_path: `${root}/${id}.toml`,
  definition: { name, personality: `${name}.` },
  images: [{ filename: "front.png", path: `${root}/front.png`, description_path: null }],
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case "get_story":
        return {
          id: "explicit_media_scope_pattern",
          path: STORY,
          ink_path: `${STORY}/explicit_media_scope_pattern.ink`,
          ink_content: INK,
          media: [],
          metadata: {
            title: "Explicit Media Scope Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: null,
            schema_compatibility: { status: "supported", effective: "1.0" },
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
      case "get_character":
        return args?.id === "rival"
          ? characterFor("rival", RIVAL, "Rival")
          : characterFor("host", HOST, "Host");
      case "get_current_settings":
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 2,
          n_parallel: 5,
          relaunched: false,
          max_character_slots: 4,
        };
      case "read_media_descriptions":
        return (args?.paths as string[]).map((p) => ({ path: p, description: null }));
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import StoryPlayer from "./StoryPlayer.svelte";

const findChoice = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button.choice-button")].find((b) =>
    (b.textContent ?? "").includes(label)
  );

async function clickChoice(container: HTMLElement, label: string): Promise<void> {
  for (let i = 0; i < 40 && !findChoice(container, label); i++) {
    container.querySelector<HTMLElement>("[data-story-player]")?.click();
    await new Promise((r) => setTimeout(r, 100));
  }
  const btn = findChoice(container, label);
  expect(btn, `choice "${label}"`).toBeDefined();
  btn!.click();
}

const imageSrc = (container: HTMLElement) =>
  container.querySelector<HTMLImageElement>(".media-layer img.background-image")?.getAttribute("src") ?? null;

describe("explicit filenames follow the speaker's scope (mounted)", () => {
  it("each speaker's # media: front.png shows their own front.png", { timeout: 30000 }, async () => {
    const { container, unmount } = render(StoryPlayer, {
      storyId: "explicit_media_scope_pattern",
      onExit: vi.fn(),
    });
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
      await waitFor(() => expect(imageSrc(container)).toBe(`asset://${HOST}/front.png`), { timeout: 5000 });

      await clickChoice(container, "Next");
      await waitFor(() => expect(imageSrc(container)).toBe(`asset://${RIVAL}/front.png`), { timeout: 5000 });
    } finally {
      unmount();
    }
  });
});
