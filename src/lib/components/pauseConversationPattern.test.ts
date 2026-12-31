// Mounted interaction proof for Agentic Ink 1.13: a `...` right after a
// CONVERSATION beat no longer cancels the conversation. (Before 1.13 the
// pause made the beat speak once and wait for a tap — the input never
// opened and the judge never ran: Sarah asked for a poem and the player
// could never recite it.)
//
// What this pins, through the real StoryPlayer:
//  1. The beat's opener speaks, then the INPUT OPENS with a Continue ▸
//     control beside Send and a "2 replies left" counter.
//  2. # exchanges_aware: puts the player's turn budget in the prompt
//     ("⏳ Tries:") — the opener and every reply.
//  3. Continue ▸ ends the conversation early: the judge scores what was said,
//     then the walk moves past the `...` and the box CLEARS (like every `...`).
//  4. Running out of replies closes the input and the `...` WAITS for a tap
//     (the last reply stays readable); the tap moves on and clears.
//  5. A tap on the story area also ends it — but clicks inside the input
//     row never do.
// Engine-level tag lock: src/lib/conformance/pauseConversation.test.ts.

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

const PAUSE_INK = `
VAR poem_score = 0
-> challenge

=== challenge ===
# speaker: vendor
# max_exchanges: 2
# exchanges_aware: true
# llm_scoring: true
# score_var: poem_score
# score_hints: +5 a real poem, 0 no attempt.
# beat: Challenge them to a poem. Tell them they get two tries.
...
{ poem_score >= 3:
    The vendor nods slowly.
- else:
    The vendor shrugs.
}
-> END
`;

const OPENER = "Tell you what, recite me a poem. Two tries.";
const STALL_REPLY = JSON.stringify({ dialogue: "Yep, right now. Clock is ticking." });
const POEM_REPLY = JSON.stringify({ dialogue: "Hmm..." });
const JUDGE = JSON.stringify({ scores: { points: 5 }, reasoning: "A real poem." });

const prompts: string[] = [];
const judgeCalls: string[] = [];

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
          id: "pause_conversation",
          path: "/pause_conversation",
          ink_path: "/pause_conversation/pause_conversation.ink",
          ink_content: PAUSE_INK,
          media: [],
          metadata: {
            title: "Pause Conversation Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.13",
            schema_compatibility: { status: "supported", effective: "1.13" },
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
          id: "vendor",
          path: "/characters/vendor",
          definition_path: "/characters/vendor/vendor.toml",
          definition: { name: "Vendor", personality: "A quick-talking street vendor." },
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
        const requestId = args?.requestId as string;
        const prompt = String(args?.prompt ?? "");
        prompts.push(prompt);
        // The latest player line rides the 🧑 Player section of a reply.
        const reply = prompt.includes('🧑 Player: "roses are red')
          ? POEM_REPLY
          : prompt.includes('🧑 Player: "right now?')
            ? STALL_REPLY
            : OPENER;
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 5,
            durationMs: 40,
            timeToFirstTokenMs: 10,
          });
        }, 40);
        return null;
      }
      case "simple_completion": {
        const prompt = String(args?.prompt ?? "");
        if (prompt.startsWith("You are a scoring evaluator")) {
          judgeCalls.push(prompt);
          return JUDGE;
        }
        return "ok";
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

function tap(container: HTMLElement): void {
  const player = container.querySelector<HTMLElement>("[data-story-player]");
  expect(player).not.toBeNull();
  player!.click();
}

async function tapUntil(container: HTMLElement, predicate: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out tapping toward: ${what}\nlast: ${JSON.stringify(container.textContent)}`);
    }
    tap(container);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function typeAndSend(container: HTMLElement, text: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input.text-input");
  expect(input).not.toBeNull();
  await fireEvent.input(input!, { target: { value: text } });
  const send = container.querySelector<HTMLButtonElement>("button.send-button");
  expect(send).not.toBeNull();
  await waitFor(() => expect(send!.disabled).toBe(false), { timeout: 3000 });
  await fireEvent.click(send!);
}

const continueButton = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>("button.continue-button");
const counterText = (container: HTMLElement) =>
  container.querySelector(".exchange-counter")?.textContent?.trim() ?? null;

async function mountAndReachInput() {
  prompts.length = 0;
  judgeCalls.length = 0;
  const view = render(StoryPlayer, { storyId: "pause_conversation", characterId: "vendor", onExit: vi.fn() });
  const { container } = view;
  await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
  await waitFor(() => expect(hasText(container, "recite me a poem")()).toBe(true), { timeout: 10000 });
  // The input opens (the pause did NOT cancel the conversation) and Continue
  // sits beside Send, live once the opener has finished.
  await waitFor(() => expect(container.querySelector("input.text-input")).not.toBeNull(), { timeout: 5000 });
  await waitFor(() => expect(continueButton(container)?.disabled).toBe(false), { timeout: 5000 });
  return view;
}

describe("a `...` after a conversation beat (mounted, Agentic Ink 1.13)", () => {
  it("opens the input with Continue ▸; Continue scores, moves past the pause and clears the box", { timeout: 40000 }, async () => {
    const { container, unmount } = await mountAndReachInput();
    try {
      // The budget is explicit: in the UI and (exchanges_aware) in the prompt.
      expect(counterText(container)).toBe("2 replies left");
      expect(prompts[0]).toContain("⏳ Tries: The player gets 2 tries in this conversation.");

      // Clicking INTO the input row never ends the conversation.
      await fireEvent.click(container.querySelector("input.text-input")!);
      await new Promise((r) => setTimeout(r, 200));
      expect(container.querySelector("input.text-input")).not.toBeNull();
      expect(hasText(container, "The vendor")()).toBe(false);

      // A stall gets a reply that knows the clock; the counter counts down.
      await typeAndSend(container, "right now?");
      await waitFor(() => expect(hasText(container, "Clock is ticking")()).toBe(true), { timeout: 10000 });
      expect(prompts.at(-1)).toContain("⏳ Tries: The player has used 1 of 2 tries; 1 left after this reply.");
      await waitFor(() => expect(counterText(container)).toBe("Last reply"), { timeout: 5000 });
      await waitFor(() => expect(continueButton(container)?.disabled).toBe(false), { timeout: 5000 });

      // Continue ▸: the judge scores what was said, then the story moves past
      // the `...` — the narration reads the score, the box shows it alone.
      await fireEvent.click(continueButton(container)!);
      await waitFor(() => expect(hasText(container, "The vendor nods slowly.")()).toBe(true), { timeout: 10000 });
      expect(judgeCalls).toHaveLength(1);
      expect(judgeCalls[0]).toContain("right now?");
      expect(hasText(container, "recite me a poem")()).toBe(false);
      expect(hasText(container, "Clock is ticking")()).toBe(false);
      expect(continueButton(container)).toBeNull();
    } finally {
      unmount();
    }
  });

  it("out of replies: the input closes and the `...` waits for a tap (last reply readable)", { timeout: 40000 }, async () => {
    const { container, unmount } = await mountAndReachInput();
    try {
      await typeAndSend(container, "right now?");
      await waitFor(() => expect(hasText(container, "Clock is ticking")()).toBe(true), { timeout: 10000 });
      await waitFor(() => expect(continueButton(container)?.disabled).toBe(false), { timeout: 5000 });
      await typeAndSend(container, "roses are red, your cart is the best");
      await waitFor(() => expect(hasText(container, "Hmm...")()).toBe(true), { timeout: 10000 });

      // Settled: input gone, judge ran, the story has NOT moved on by itself.
      await waitFor(() => expect(container.querySelector("input.text-input")).toBeNull(), { timeout: 5000 });
      await waitFor(() => expect(judgeCalls).toHaveLength(1), { timeout: 5000 });
      await new Promise((r) => setTimeout(r, 800));
      expect(hasText(container, "The vendor nods slowly.")()).toBe(false);
      expect(hasText(container, "Hmm...")()).toBe(true);

      // The tap moves on and clears, like every `...`.
      await tapUntil(container, hasText(container, "The vendor nods slowly."), "past the pause");
      expect(hasText(container, "Hmm...")()).toBe(false);
    } finally {
      unmount();
    }
  });

  it("a tap on the story area ends the conversation like Continue ▸", { timeout: 40000 }, async () => {
    const { container, unmount } = await mountAndReachInput();
    try {
      tap(container);
      // Nothing was said: the judge has no transcript to score, the default
      // score stands, and the walk moves past the pause.
      await waitFor(() => expect(hasText(container, "The vendor shrugs.")()).toBe(true), { timeout: 10000 });
      expect(judgeCalls).toHaveLength(0);
      expect(hasText(container, "recite me a poem")()).toBe(false);
    } finally {
      unmount();
    }
  });
});
