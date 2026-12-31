// Mounted interaction proof for the generic # outfit_request: prompt contract.
//
// A selected outfit may represent clothing, an action, a pose, a role, or any
// other authored state. The short character-authored label is authoritative;
// the visual prompt and rejected request must not become competing actions.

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

const REQUEST_INK = `
/*
CHARACTERS:
  coach:
    description: A direct trainer.
    default: coach
*/

VAR said = ""

-> ask

=== ask ===
# speaker: coach
# max_exchanges: 12
# after_exchanges: 1 -> take_request
# show_choices: always
# input_var: said
# beat: Ask what action they want next.

+ [Finish] -> END

=== take_request ===
# outfit_request: $said$
# on_unresolved: -> clarify
-> explain

=== explain ===
# speaker: coach
# max_exchanges: 0
# beat: Move them to the authored selection $coach_request_label$ instead. Keep the transition loose.
...
~ said = ""
-> follow_up

=== clarify ===
# speaker: coach
# max_exchanges: 12
# after_exchanges: 1 -> take_request
# show_choices: always
# input_var: said
# beat: The request "$said$" could not be resolved: $coach_request_reason$. Ask one short clarifying question.

+ [Finish] -> END

=== follow_up ===
# speaker: coach
# max_exchanges: 0
# beat: Continue naturally with the selected option. Keep the direction loose.
...
-> END
`;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
const streamPrompts: string[] = [];
let selectorReply = JSON.stringify({
  match: "substitute",
  id: "walkouts",
  reason: "Walkout planks are the closest available mobility action.",
});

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
          id: "outfit_request_prompt",
          path: "/outfit_request_prompt",
          ink_path: "/outfit_request_prompt/outfit_request_prompt.ink",
          ink_content: REQUEST_INK,
          media: [],
          metadata: {
            title: "Outfit Request Prompt Pattern",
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
          id: "coach",
          path: "/characters/coach",
          definition_path: "/characters/coach/coach.toml",
          definition: {
            name: "Coach",
            personality: "A direct trainer.",
            outfit: {
              default: "walkouts",
              items: [
                {
                  id: "walkouts",
                  label: "Walkout planks",
                  prompt: "coach walking hands forward into a high plank on a gym mat",
                  fits: "yoga, downward dog, dynamic stretching, floor mobility",
                },
              ],
            },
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
      case "simple_completion":
        if (String(args?.systemPrompt ?? "").includes("available options")) {
          return selectorReply;
        }
        return "ok";
      case "stream_completion": {
        const requestId = args?.requestId as string;
        const prompt = String(args?.prompt ?? "");
        streamPrompts.push(prompt);
        const reply = prompt.includes("Ask one short clarifying question")
          ? JSON.stringify({ dialogue: "Strength, cardio, or core? Give me one target." })
          : prompt.includes("Continue naturally")
          ? JSON.stringify({ dialogue: "Keep the walkouts controlled and steady." })
          : prompt.includes("Move them to")
            ? JSON.stringify({ dialogue: "Walkout planks. Hinge, plant your hands, and walk forward." })
            : JSON.stringify({ dialogue: "What do you want to do next?" });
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

async function typeAndSend(container: HTMLElement, text: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input.text-input");
  expect(input).not.toBeNull();
  await fireEvent.input(input!, { target: { value: text } });
  const send = container.querySelector<HTMLButtonElement>("button.send-button");
  expect(send).not.toBeNull();
  await waitFor(() => expect(send!.disabled).toBe(false), { timeout: 3000 });
  await fireEvent.click(send!);
}

describe("outfit request prompt contract (mounted)", () => {
  it(
    "makes the authored label authoritative and drops the rejected request after the handoff",
    { timeout: 40000 },
    async () => {
      streamPrompts.length = 0;
      selectorReply = JSON.stringify({
        match: "substitute",
        id: "walkouts",
        reason: "Walkout planks are the closest available mobility action.",
      });
      const { container, unmount } = render(StoryPlayer, {
        storyId: "outfit_request_prompt",
        characterId: "coach",
        onExit: vi.fn(),
      });

      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 10000 }
        );

        await typeAndSend(container, "let's do downward dog");

        await waitFor(
          () => expect(streamPrompts.some((p) => p.includes("Move them to"))).toBe(true),
          { timeout: 10000 }
        );
        const explanation = streamPrompts.find((p) => p.includes("Move them to"))!;
        expect(explanation).toContain("🎯 Active Authored Selection — AUTHORITATIVE");
        expect(explanation).toContain("Selected option: Walkout planks");
        expect(explanation).toContain("Result: Substitute");
        expect(explanation).not.toContain("coach_outfit_folder=");
        expect(explanation.indexOf("Active Authored Selection")).toBeLessThan(
          explanation.indexOf("🎬 Scene Direction:")
        );

        await waitFor(
          () => expect((container.textContent ?? "").includes("Walkout planks")).toBe(true),
          { timeout: 10000 }
        );
        const player = container.querySelector<HTMLElement>("[data-story-player]")!;
        for (
          let i = 0;
          i < 20 && !streamPrompts.some((p) => p.includes("Continue naturally"));
          i++
        ) {
          player.click();
          await new Promise((resolve) => setTimeout(resolve, 100));
        }

        await waitFor(
          () => expect(streamPrompts.some((p) => p.includes("Continue naturally"))).toBe(true),
          { timeout: 10000 }
        );
        const followUp = streamPrompts.find((p) => p.includes("Continue naturally"))!;
        expect(followUp).toContain("Selected option: Walkout planks");
        expect(followUp).not.toContain("downward dog");
        expect(followUp).not.toContain("coach_request_reason=");
      } finally {
        unmount();
      }
    }
  );

  it(
    "routes unresolved requests to an authored clarification beat and reopens input",
    { timeout: 40000 },
    async () => {
      streamPrompts.length = 0;
      selectorReply = JSON.stringify({
        match: "unresolved",
        id: "",
        reason: "The request does not identify a movement or training goal.",
      });
      const { container, unmount } = render(StoryPlayer, {
        storyId: "outfit_request_prompt",
        characterId: "coach",
        onExit: vi.fn(),
      });

      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 10000 }
        );

        await typeAndSend(container, "do an exercise");

        await waitFor(
          () => expect((container.textContent ?? "").includes("Strength, cardio, or core?")).toBe(true),
          { timeout: 10000 }
        );
        expect(streamPrompts.some((p) => p.includes("Move them to"))).toBe(false);
        expect(streamPrompts.find((p) => p.includes("Ask one short clarifying question"))).toContain(
          "The request does not identify a movement or training goal."
        );
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 5000 }
        );
      } finally {
        unmount();
      }
    }
  );
});
