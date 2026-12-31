// Mounted regression for the conversation input layout reservation.
//
// A fresh conversation beat may expose its current-scene choices while the
// character is still generating. The text input must arrive in that same
// frame, accept a draft, and keep the same DOM node through LLM completion;
// only submission waits for the actual input turn.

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
-> ask_next

=== ask_next ===
# speaker: coach
# max_exchanges: 12
# show_choices: always
# beat: Welcome the player and ask what they want to do next.

+ [You call it, coach] -> picked
+ [That's enough for today] -> done

=== picked ===
The coach chooses the next exercise.
-> END

=== done ===
The workout ends.
-> END
`;

const GENERATED_REPLY = JSON.stringify({
  dialogue: "Good to see you. Where do you want to start?",
});

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
let pendingRequestId: string | null = null;

function emitEvent(name: string, payload: unknown): void {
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
          id: "conversation_input_stability",
          path: "/conversation_input_stability",
          ink_path: "/conversation_input_stability/story.ink",
          ink_content: FIXTURE_INK,
          media: [],
          metadata: {
            title: "Conversation Input Stability",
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
          id: "coach",
          path: "/characters/coach",
          definition_path: "/characters/coach/coach.toml",
          definition: {
            name: "Coach Reyes",
            personality: "Warm, direct, and encouraging.",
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
      case "stream_completion":
        pendingRequestId = args?.requestId as string;
        return null;
      case "simple_completion":
        return "ok";
      default:
        return null;
    }
  }),
  convertFileSrc: (path: string) => `asset://${path}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

describe("conversation input layout stability", () => {
  it(
    "mounts with live choices, preserves a draft, and enables Send only after wrap-up",
    { timeout: 30000 },
    async () => {
      pendingRequestId = null;
      const { container, unmount } = render(StoryPlayer, {
        storyId: "conversation_input_stability",
        characterId: "coach",
        onExit: vi.fn(),
      });

      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await waitFor(() => expect(pendingRequestId).not.toBeNull(), {
          timeout: 5000,
        });

        // The choices and reserved field share the first trustworthy
        // live-generation frame. No LLM token has been delivered yet.
        await waitFor(
          () => {
            expect(container.textContent).toContain("You call it, coach");
            expect(container.querySelector("input.text-input")).not.toBeNull();
          },
          { timeout: 5000 },
        );
        expect(container.textContent).not.toContain("Where do you want to start?");

        const reservedInput = container.querySelector<HTMLInputElement>("input.text-input")!;
        const send = container.querySelector<HTMLButtonElement>("button.send-button")!;
        expect(send.disabled).toBe(true);
        expect(send.dataset.turnReady).toBe("false");

        await fireEvent.input(reservedInput, { target: { value: "Let's work legs" } });
        expect(reservedInput.value).toBe("Let's work legs");
        expect(send.disabled).toBe(true);

        const requestId = pendingRequestId!;
        emitEvent("llm-stream-token", {
          requestId,
          token: GENERATED_REPLY,
          tokenIndex: 0,
        });
        emitEvent("llm-stream-done", {
          requestId,
          fullText: GENERATED_REPLY,
          tokenCount: 10,
          durationMs: 50,
          timeToFirstTokenMs: 20,
        });

        await waitFor(
          () => expect(container.textContent).toContain("Where do you want to start?"),
          { timeout: 10000 },
        );
        await waitFor(() => expect(send.dataset.turnReady).toBe("true"), { timeout: 5000 });
        expect(send.disabled).toBe(false);

        // Reserved -> ready is a state handoff, not an unmount/remount.
        expect(container.querySelector("input.text-input")).toBe(reservedInput);
        expect(reservedInput.value).toBe("Let's work legs");

        // No invisible status row may sit between the dialogue and choices.
        // The standard .text-layer gap is the only spacing in a stable turn.
        expect(container.querySelector(".status-rail")).toBeNull();
        const textLayer = container.querySelector(".text-layer")!;
        const flowChildren = [...textLayer.children];
        const boxIndex = flowChildren.findIndex((child) => child.classList.contains("text-box-main"));
        const choicesIndex = flowChildren.findIndex((child) => child.classList.contains("choices"));
        expect(choicesIndex).toBe(boxIndex + 1);
      } finally {
        unmount();
      }
    },
  );
});
