// Mounted verification of the string STORY_STAT capture pattern (Agentic Ink
// 1.4): a dialogue_text() prompt captures free text, ~ STORY_STAT.set()
// persists it through the story_stat_set_text bridge command, the mirror VAR
// interpolates it into prose in the same session, and a later session
// hydrates the mirror from disk so the story can branch on it with no typing.
//
// Deliberately LLM-free (no # beat:) — tag-level $STORY_STAT.x$ expansion is
// locked by stories/conformance_string_stat_test/. This test pins the
// player-facing input loop the feature exists for.

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

// jsdom has no WebAudio (same shim as rulesQAPattern).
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

const CAPTURE_INK = `
STORY_STAT greatest_fear = ""

-> intake

=== intake ===
{ STORY_STAT.greatest_fear != "": -> returning }
~ temp fear = dialogue_text("What is your greatest fear?")
{ fear == "":
    ~ fear = "the unknown"
}
~ STORY_STAT.set("greatest_fear", fear)
You fear {STORY_STAT.greatest_fear}.
-> END

=== returning ===
You once said {STORY_STAT.greatest_fear}. It is still waiting.
-> END
`;

// Per-test knobs for the invoke mock (reset in each test).
let statsOnDisk: Record<string, unknown> = {};
const setTextCalls: Array<{ name: string; value: string }> = [];

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();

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
          id: "string_stat_capture",
          path: "/string_stat_capture",
          ink_path: "/string_stat_capture/string_stat_capture.ink",
          ink_content: CAPTURE_INK,
          media: [],
          metadata: {
            title: "String Stat Capture",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.4",
            schema_compatibility: { status: "supported", effective: "1.4" },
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
      case "get_current_settings":
        return { llm: { predictive_generation: false }, ui: undefined };
      case "story_stat_load_all":
        return {
          times_played: 1,
          times_died: 0,
          times_completed: 0,
          first_played: null,
          last_played: null,
          ...statsOnDisk,
        };
      case "story_stat_set_text": {
        const name = String(args?.name);
        const value = String(args?.value);
        setTextCalls.push({ name, value });
        // The real backend trims + caps and returns the stored value.
        return value.trim();
      }
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

describe("string STORY_STAT capture (mounted, 1.4)", () => {
  it(
    "captures typed text via dialogue_text, persists it through story_stat_set_text, interpolates in prose",
    { timeout: 30000 },
    async () => {
      statsOnDisk = {};
      setTextCalls.length = 0;

      const { container, unmount } = render(StoryPlayer, {
        storyId: "string_stat_capture",
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });

        // dialogue_text() suspends Ink and raises the text prompt.
        await waitFor(
          () =>
            expect(
              container.querySelector(".dialogue-text-input input.text-field")
            ).not.toBeNull(),
          { timeout: 10000 }
        );
        expect(hasText(container, "What is your greatest fear?")()).toBe(true);

        const field = container.querySelector<HTMLInputElement>(
          ".dialogue-text-input input.text-field"
        )!;
        await fireEvent.input(field, { target: { value: "spiders" } });
        const submit = container.querySelector<HTMLButtonElement>(
          ".dialogue-text-input button.submit-button"
        )!;
        await waitFor(() => expect(submit.disabled).toBe(false), { timeout: 3000 });
        await fireEvent.click(submit);

        // The .set() routed through the text bridge command with the raw
        // capture, and the mirror interpolates in the very next prose line.
        await waitFor(() => expect(hasText(container, "You fear spiders.")()).toBe(true), {
          timeout: 10000,
        });
        expect(setTextCalls).toEqual([{ name: "greatest_fear", value: "spiders" }]);
      } finally {
        unmount();
      }
    }
  );

  it(
    "hydrates the mirror from disk on a later session and branches with no typing",
    { timeout: 30000 },
    async () => {
      statsOnDisk = { texts: { greatest_fear: "spiders" } };
      setTextCalls.length = 0;

      const { container, unmount } = render(StoryPlayer, {
        storyId: "string_stat_capture",
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });

        // The returning branch fires off the hydrated mirror — no prompt.
        await waitFor(
          () => expect(hasText(container, "You once said spiders.")()).toBe(true),
          { timeout: 10000 }
        );
        expect(container.querySelector(".dialogue-text-input input.text-field")).toBeNull();
        expect(setTextCalls).toEqual([]);
      } finally {
        unmount();
      }
    }
  );
});
