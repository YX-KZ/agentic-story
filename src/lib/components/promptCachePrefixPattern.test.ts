// Mounted canary for the prompt STABILITY GRADIENT.
//
// llama.cpp reuses the longest common prefix of a slot's prompt. So the cost
// of a turn is decided by where the first *changed* byte falls: everything
// behind it re-prefills. A 767-token standing direction sitting after the
// per-beat Delivery text is re-read from scratch on every single turn.
//
// Measured before this ordering existed: 3,583 uncached of 4,565 tokens on
// turn two, ~25s of prefill on a 24B model, for a prompt whose first 81% had
// not changed at all.
//
// This test holds the gradient in place. It asserts the ORDER of the stable
// sections and, more importantly, that two consecutive replies in one scene
// share a byte-identical prefix through the Standing Direction. Reordering a
// section into a worse slot passes every unit test and silently costs seconds
// a turn — this is the only thing that catches it. It also pins the Agentic
// Ink 1.5 rule that story VARs are never broadcast into prompts.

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

// A standing direction long enough that re-prefilling it would be the whole
// cost of the turn — the shape the gradient exists to protect.
const STANDING = "You are working a long night shift and you never say so out loud.";

const CACHE_INK = `
/*
CHARACTERS:
  guide:
    description: A steady guide.
    default: guide
*/

VAR weather = "a wet night"
VAR said = ""

-> talk

=== talk ===
# speaker: guide
# direction_guide: ${STANDING}
# max_exchanges: 12
# show_choices: always
# input_var: said
# beat: Greet them once.

+ [Finish] -> END
`;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
const streamPrompts: string[] = [];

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
          id: "prompt_cache_prefix",
          path: "/prompt_cache_prefix",
          ink_path: "/prompt_cache_prefix/prompt_cache_prefix.ink",
          ink_content: CACHE_INK,
          media: [],
          metadata: {
            title: "Prompt Cache Prefix Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.3",
            schema_compatibility: { status: "supported", effective: "1.3" },
            tags: [],
            estimated_minutes: null,
            compatible_characters: [],
            content_warnings: [],
            direction: "Quiet, unhurried.",
            game_engine: null,
            llm_url: null,
            llm_sha256: null,
          },
        };
      case "get_character":
        return {
          id: "guide",
          path: "/characters/guide",
          definition_path: "/characters/guide/guide.toml",
          definition: { name: "Guide", personality: "A steady guide." },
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
        return "ok";
      case "stream_completion": {
        const requestId = args?.requestId as string;
        streamPrompts.push(String(args?.prompt ?? ""));
        const reply = JSON.stringify({ dialogue: "Mm." });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 4,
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

/** Longest shared leading run of two strings. */
function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i++;
  return i;
}

describe("prompt cache prefix (mounted)", () => {
  it(
    "orders sections most-stable first and keeps the prefix intact across a turn",
    { timeout: 40000 },
    async () => {
      streamPrompts.length = 0;
      const { container, unmount } = render(StoryPlayer, {
        storyId: "prompt_cache_prefix",
        characterId: "guide",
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

        await typeAndSend(container, "evening");
        await waitFor(
          () => expect(streamPrompts.some((p) => p.includes('🧑 Player: "evening"'))).toBe(true),
          { timeout: 10000 }
        );
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 10000 }
        );

        await typeAndSend(container, "cold out");
        await waitFor(
          () => expect(streamPrompts.some((p) => p.includes('🧑 Player: "cold out"'))).toBe(true),
          { timeout: 10000 }
        );

        const first = streamPrompts.find((p) => p.includes('🧑 Player: "evening"'))!;
        const second = streamPrompts.find((p) => p.includes('🧑 Player: "cold out"'))!;

        // The gradient itself. Every section named here is more stable than
        // the one after it; Delivery carries per-beat steering that changes
        // with the exchange count, which is why it sits behind the Standing
        // Direction — the most stable large block in the user message.
        // The 👤 identity block (I3) lives inside the Stats section — the
        // per-turn volatile zone AFTER the Delivery cache boundary — so
        // belief/VAR/sheet changes never invalidate the cached prefix.
        const order = [
          "Standing direction:",
          "🗣 Delivery:",
          "👤 The player:",
          "🎬 Scene Direction:",
          "🧑 Player:",
        ];
        for (const marker of order) expect(second).toContain(marker);
        for (let i = 1; i < order.length; i++) {
          expect(second.indexOf(order[i - 1])).toBeLessThan(second.indexOf(order[i]));
        }

        // The payoff: turn two reuses turn one's prompt up to at least the end
        // of the Standing Direction. Everything before that boundary is a
        // cache hit.
        const boundary = second.indexOf("🗣 Delivery:");
        expect(boundary).toBeGreaterThan(0);
        expect(commonPrefixLength(first, second)).toBeGreaterThanOrEqual(boundary);

        // And the block the gradient is protecting really is in there — a
        // prompt that dropped it would pass the prefix check vacuously.
        expect(second.slice(0, boundary)).toContain(STANDING);

        // Story variables are never broadcast (Agentic Ink 1.5): the fixture's
        // `weather` VAR must not surface anywhere, and there is no 🌐 Story
        // Context section at all. A variable reaches the LLM only where the
        // author writes it.
        expect(second).not.toContain("🌐 Story Context:");
        expect(second).not.toContain("weather=");

        // The # input_var: target holds a framework-written copy of the typed
        // text — the player's words appear only as the Player Message.
        expect(second).not.toContain("said=");
        expect(second).toContain('🧑 Player: "cold out"');
      } finally {
        unmount();
      }
    }
  );
});
