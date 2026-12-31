// Mounted proof that an image pick never leaves a blank wait. The # media:
// resolve runs in the tag effects, BEFORE the beat's generation — so the
// "[name] is thinking" label must already name the segment's speaker while
// the pick is in flight (the speaker is known from the segment's own tags; no
// look-ahead needed). A narration-only segment has nobody thinking and shows
// "Setting the scene" instead. The pick is held open by a
// read_media_descriptions call that never resolves, so the assertions run
// mid-pick. Tauri is mocked at invoke/listen, as in
// explicitMediaScopePattern.test.ts.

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

const STORY = "/mpt";
const HOST = "/chars/host";

const SPEAKING_INK = `
/*
CHARACTERS:
  host:
    description: The host.
    default: host
*/

-> intro

=== intro ===
# media: front.png
# speaker: host
# max_exchanges: 0
# beat: Say hello.
...
-> END
`;

const NARRATION_INK = `
/*
CHARACTERS:
  host:
    description: The host.
    default: host
*/

-> intro

=== intro ===
# media: front.png
The street is quiet.
-> END
`;

let currentInk = SPEAKING_INK;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    switch (cmd) {
      case "get_story":
        return {
          id: "media_pick_thinking",
          path: STORY,
          ink_path: `${STORY}/media_pick_thinking.ink`,
          ink_content: currentInk,
          media: [],
          metadata: {
            title: "Media Pick Thinking",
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
        return {
          id: "host",
          path: HOST,
          definition_path: `${HOST}/host.toml`,
          definition: { name: "Host", personality: "Host." },
          images: [{ filename: "front.png", path: `${HOST}/front.png`, description_path: `${HOST}/front.txt` }],
        };
      case "get_current_settings":
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 1,
          n_parallel: 4,
          relaunched: false,
          max_character_slots: 4,
        };
      case "read_media_descriptions":
        // Hold the pick open for the whole test.
        return new Promise(() => {});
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

const textLayer = (container: HTMLElement) => container.querySelector(".text-layer")?.textContent ?? "";

describe("image pick shows a thinking label (mounted)", () => {
  it("names the beat's speaker while the image is picked", { timeout: 15000 }, async () => {
    currentInk = SPEAKING_INK;
    const { container, unmount } = render(StoryPlayer, { storyId: "media_pick_thinking", onExit: vi.fn() });
    try {
      await waitFor(() => expect(textLayer(container)).toContain("Host is thinking"), { timeout: 5000 });
    } finally {
      unmount();
    }
  });

  it("narration-only pick reads 'Setting the scene', not a speaker", { timeout: 15000 }, async () => {
    currentInk = NARRATION_INK;
    const { container, unmount } = render(StoryPlayer, { storyId: "media_pick_thinking", onExit: vi.fn() });
    try {
      await waitFor(() => expect(textLayer(container)).toContain("Setting the scene"), { timeout: 5000 });
      expect(textLayer(container)).not.toContain("is thinking");
    } finally {
      unmount();
    }
  });
});
