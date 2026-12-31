// Mounted breakout-button proof (the monologuePattern harness).
//
// A choice that shares the monologue's segment (the tags ride the choices,
// no `...`) is a BREAKOUT button: it is on screen for the WHOLE speech —
// while statement 1 is still generating, while lines type, between lines —
// and a pick ends the speech on the spot, whatever it was doing. The hidden
// `+ []` fallthrough is never shown; it is taken when the speech ends.
// (Choices after a `...` are the other shape: they appear once the speech
// ends — monologuePattern.test.ts.)

import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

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

const FIXTURE_INK = `
/*
CHARACTERS:
  detective:
    description: A theatrical detective.
    default: detective
*/

-> monologue_room

=== monologue_room ===
# speaker: detective
# type: monologue
# max_statements: 3
# beat: Deliver a short monologue about patience.
+ [Walk away] -> walked_out
+ [] -> after_speech

= after_speech
The speech is over.
-> END

=== walked_out ===
You walk out mid-sentence.
-> END
`;

/** How long the mocked plan stream takes to deliver (per test). */
let planDelayMs = 20;
const cancelled: string[] = [];
const streamsStarted: string[] = [];

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();

function emitEvent(name: string, payload: unknown) {
  for (const cb of eventListeners.get(name) ?? []) cb({ payload });
}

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
          id: "monologue_breakout",
          path: "/monologue_breakout",
          ink_path: "/monologue_breakout/monologue_breakout.ink",
          ink_content: FIXTURE_INK,
          media: [],
          metadata: {
            title: "Monologue Breakout",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.8",
            schema_compatibility: { status: "supported", effective: "1.8" },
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
          id: "detective",
          path: "/characters/detective",
          definition_path: "/characters/detective/detective.toml",
          definition: {
            name: "Detective Vale",
            personality: "A theatrical detective.",
          },
          images: [],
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
      case "cancel_generation":
        cancelled.push(String(args?.requestId ?? ""));
        return null;
      case "stream_completion": {
        const requestId = args?.requestId as string;
        streamsStarted.push(requestId);
        const reply = JSON.stringify({
          dialogue:
            "1. First point: patience wins.\n2. Second point: the truth surfaces.\n3. Third point: the case closes.",
        });
        // A cancelled request still "finishes" late here — the breakout must
        // ignore it (dead session), never type it into the next scene.
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 8,
            durationMs: planDelayMs,
            timeToFirstTokenMs: 5,
          });
        }, planDelayMs);
        return null;
      }
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

function tap(container: HTMLElement): void {
  const player = container.querySelector<HTMLElement>("[data-story-player]");
  expect(player).not.toBeNull();
  player!.click();
}

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

const buttonLabels = (container: HTMLElement) =>
  Array.from(container.querySelectorAll(".choices .choice-button")).map((b) => b.textContent?.trim());

async function mounted() {
  const view = render(StoryPlayer, { storyId: "monologue_breakout" });
  await waitFor(() => expect(view.container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
  expect(view.container.querySelector(".error-screen")).toBeNull();
  return view;
}

describe("monologue breakout buttons (mounted)", () => {
  it(
    "shows the button while statement 1 is still generating, and a pick ends the speech on the spot",
    { timeout: 30000 },
    async () => {
      planDelayMs = 1500;
      cancelled.length = 0;
      streamsStarted.length = 0;
      const { container, unmount } = await mounted();

      // The plan is decoding and the speech has not produced a word yet, but
      // the monologue is up (counter) and the breakout button is already on
      // screen — only the visible choice; the hidden fallthrough never renders.
      await waitFor(() => expect(container.querySelector(".statement-counter")).not.toBeNull(), {
        timeout: 5000,
      });
      await waitFor(() => expect(streamsStarted.length).toBe(1), { timeout: 5000 });
      expect(hasText(container, "First point")()).toBe(false);
      expect(buttonLabels(container)).toEqual(["Walk away"]);

      (container.querySelector(".choices .choice-button") as HTMLElement).click();

      // The pick walks the story (never stuck behind the opening walk) and
      // the plan stream was really cancelled.
      await waitFor(() => expect(hasText(container, "You walk out mid-sentence.")()).toBe(true), {
        timeout: 5000,
      });
      expect(cancelled).toContain(streamsStarted[0]);
      expect(container.querySelector(".statement-counter")).toBeNull();

      // The cancelled stream's late reply never reaches the box.
      await new Promise((r) => setTimeout(r, planDelayMs + 300));
      expect(hasText(container, "First point")()).toBe(false);
      expect(hasText(container, "You walk out mid-sentence.")()).toBe(true);
      unmount();
    }
  );

  it(
    "keeps the button up through every line and takes the hidden fallthrough at the end",
    { timeout: 30000 },
    async () => {
      planDelayMs = 20;
      const { container, unmount } = await mounted();
      await waitFor(() => expect(container.querySelector(".statement-counter")).not.toBeNull(), {
        timeout: 5000,
      });

      for (const line of [
        "First point: patience wins.",
        "Second point: the truth surfaces.",
        "Third point: the case closes.",
      ]) {
        // Tap toward the line (a tap may only fill a typing line first).
        const deadline = Date.now() + 5000;
        while (!hasText(container, line)()) {
          expect(Date.now()).toBeLessThan(deadline);
          // The button is up the whole time — while lines generate and type.
          expect(buttonLabels(container)).toEqual(["Walk away"]);
          if (hasText(container, "Click to continue")()) tap(container);
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(buttonLabels(container)).toEqual(["Walk away"]);
      }

      // Natural end: the tap after the last line takes the hidden `+ []`.
      const deadline = Date.now() + 5000;
      while (!hasText(container, "The speech is over.")()) {
        expect(Date.now()).toBeLessThan(deadline);
        tap(container);
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(hasText(container, "You walk out mid-sentence.")()).toBe(false);
      expect(container.querySelector(".statement-counter")).toBeNull();
      expect(buttonLabels(container)).toEqual([]);
      unmount();
    }
  );
});
