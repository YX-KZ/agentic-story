// Mounted monologue-pattern proof (the wordWheelSmoke/outfitRequest harness).
//
// Guards the showcase's Monologue Room structure: a tags-only stitch where
// # type: monologue + # max_statements + # beat: ride the "..." pause line,
// followed by choices. The pause handler must route that beat into
// MULTI-STATEMENT monologue mode (tap-through, statement counter, interject
// input) — not the batch single-shot path — and after the last statement the
// flow must land on the choices with the final statement STILL on screen
// (never a cleared, empty text box).

import { fireEvent, render, waitFor } from "@testing-library/svelte";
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
# max_interrupts: 3
# beat: Deliver a short monologue about patience.
...
+ [Next room] -> next_room
+ [Back to menu] -> next_room

=== next_room ===
You move on.
-> END
`;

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
          id: "monologue_pattern",
          path: "/monologue_pattern",
          ink_path: "/monologue_pattern/monologue_pattern.ink",
          ink_content: FIXTURE_INK,
          media: [],
          metadata: {
            title: "Monologue Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.3",
            schema_compatibility: { status: "supported", effective: "1.3" },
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
      case "stream_completion": {
        // ONE plan stream carries all three statements as a numbered list
        // inside the dialogue envelope (statement 1 types live as it decodes);
        // an interrupt acknowledgment streams the same way — the
        // conversation-reply mechanics.
        const requestId = args?.requestId as string;
        const prompt = String(args?.prompt ?? "");
        const reply = prompt.includes("🗣 MONOLOGUE · 3 statements")
          ? JSON.stringify({
              dialogue:
                "1. First point: patience wins.\n2. Second point: the truth surfaces.\n3. Third point: the case closes.",
            })
          : prompt.includes("🧑 Player interjected")
            ? JSON.stringify({ dialogue: "Hold that thought—I'm nearly done." })
            : JSON.stringify({ dialogue: "Unexpected streamed request." });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 8,
            durationMs: 20,
            timeToFirstTokenMs: 5,
          });
        }, 20);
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

async function tapUntil(
  container: HTMLElement,
  predicate: () => boolean,
  what: string
): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out tapping toward: ${what}\nlast: ${JSON.stringify(container.textContent)}`);
    }
    tap(container);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

describe("monologue-on-pause pattern (mounted)", () => {
  it(
    "runs the tags-on-'...' beat as a real monologue and keeps the last statement under the choices",
    { timeout: 30000 },
    async () => {
      const { container } = render(StoryPlayer, { storyId: "monologue_pattern" });

      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
        timeout: 5000,
      });
      expect(container.querySelector(".error-screen")).toBeNull();

      // Statement 1 auto-displays from the monologue init (no tap needed) —
      // the batch path would instead have played ONE long reply with no
      // counter and no interject input.
      await waitFor(() => expect(hasText(container, "First point: patience wins.")()).toBe(true), {
        timeout: 5000,
      });

      // Monologue affordances are up: statement counter + interject input.
      // The input is the STANDARD input area / text-input / send-button —
      // the monologue is not a separate visual system (no dashed variants).
      await waitFor(
        () => {
          const counter = container.querySelector(".statement-counter");
          expect(counter).not.toBeNull();
          expect(counter!.textContent).toContain("1 / 3");
        },
        { timeout: 5000 }
      );
      const interject = container.querySelector<HTMLInputElement>(".input-area input.text-input");
      expect(interject).not.toBeNull();
      const interjectSend = container.querySelector<HTMLButtonElement>(".input-area button.send-button");
      expect(interjectSend?.textContent?.trim()).toBe("Interject");
      expect(container.querySelector(".interrupt-input-area")).toBeNull();
      expect(container.querySelector(".choice-button.interrupt")).toBeNull();

      // Tap through to statement 2 (already decoded by the one plan stream).
      // The counter is up from the start now, so wait for the real "line is
      // done" signal — the continue prompt — before tapping. (A tap during
      // the typewriter only fills the line.)
      await waitFor(() => expect(hasText(container, "Click to continue")()).toBe(true), { timeout: 5000 });
      tap(container);
      await waitFor(() => expect(hasText(container, "Second point: the truth surfaces.")()).toBe(true), {
        timeout: 5000,
      });
      await waitFor(
        () => expect(container.querySelector(".statement-counter")?.textContent).toContain("2 / 3"),
        { timeout: 5000 }
      );

      // Statements APPEND to the scrollable in-scene stack (within-knot rule):
      // statement 1 stays on screen while statement 2 reveals beneath it.
      expect(hasText(container, "First point: patience wins.")()).toBe(true);

      // INTERJECT mid-monologue: the acknowledgment streams into the same
      // box, and the whole exchange stays part of the one large statement.
      await fireEvent.input(interject!, { target: { value: "what about the key?" } });
      await waitFor(() => expect(interjectSend!.disabled).toBe(false), { timeout: 5000 });
      await fireEvent.click(interjectSend!);
      await waitFor(() => expect(hasText(container, "Hold that thought—I'm nearly done.")()).toBe(true), {
        timeout: 5000,
      });
      // The interrupted statement is still on screen above the acknowledgment.
      expect(hasText(container, "Second point: the truth surfaces.")()).toBe(true);

      // Click through: statement 3 reveals and the acknowledgment REMAINS in
      // the transcript — the interjection reads as part of the monologue.
      // (Tapping loops because continue re-arms ~500ms after the ack.)
      await tapUntil(container, hasText(container, "Third point: the case closes."), "statement 3");
      expect(hasText(container, "Hold that thought—I'm nearly done.")()).toBe(true);
      expect(hasText(container, "Second point: the truth surfaces.")()).toBe(true);

      // Tap through the end of the monologue: flow lands on the choices with
      // the WHOLE monologue (statements + acknowledgment) still on screen —
      // nothing clears within the knot, and the monologue is exempt from the
      // conversation history cap so it reads as one large statement.
      // (Loop: a tap may land as a typewriter skip first — a human taps again.)
      await tapUntil(
        container,
        () => container.querySelector(".choices") !== null,
        "choices after the monologue"
      );
      expect(container.querySelector(".statement-counter")).toBeNull();
      expect(hasText(container, "First point: patience wins.")()).toBe(true);
      expect(hasText(container, "Second point: the truth surfaces.")()).toBe(true);
      expect(hasText(container, "Hold that thought—I'm nearly done.")()).toBe(true);
      expect(hasText(container, "Third point: the case closes.")()).toBe(true);
      const buttons = Array.from(container.querySelectorAll(".choices .choice-button"));
      expect(buttons.map((b) => b.textContent?.trim())).toEqual(["Next room", "Back to menu"]);
      // Monologue affordances dismounted with the mode.
      expect(container.querySelector(".input-area")).toBeNull();

      // The choices are real: picking one advances the story.
      (buttons[0] as HTMLElement).click();
      await waitFor(() => expect(hasText(container, "You move on.")()).toBe(true), {
        timeout: 5000,
      });
    }
  );
});
