// Mounted verification of the PARKED DECIDE authoring pattern (the project's
// live-test report, 2026-07-27): the demo's ask knot rendered as
// click-to-continue — the player was never given a text input, and the tap
// rode straight through the # decide router with an EMPTY capture, which the
// first-option fallback then misrouted into the injury flow.
//
// The load-bearing details this test pins:
//  1. The ask knot PARKS: # max_exchanges > N keeps the input open, a visible
//     `+` choice keeps the scene stable, and # after_exchanges: N -> router
//     hard-cuts to the router the moment the player's line lands — BEFORE any
//     reply generates (the routed destination's beat IS the response). NO
//     `...` before the router: a pause marker turns the ask into
//     click-to-continue and the router fires with an empty capture.
//  2. Taps at the parked ask do NOT advance past it — the free-text input
//     stays mounted (the regression).
//  3. # decide: routes the typed text by jumping to the winning # option:'s
//     divert; the $said$ capture is expanded at the router's flush, after
//     submitInput wrote it.
//  4. Chat is an explicit author-declared intent — it routes BACK to the hub,
//     whose beat answers the player and re-opens the input, so they can just
//     keep talking and then route. The fallback remains only for classifier
//     failures, not ordinary conversation.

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

const DECIDE_INK = `
VAR said = ""
VAR just_finished = false

-> ask

// The real hub shape: a PARKED conversation beat (max_exchanges > cut,
// # after_exchanges: 1 routes each line). Chat routes back to the SAME knot,
// whose beat answers the player (their line is in Recent Exchanges) and
// re-opens the input — no separate banter scene, no double-talk. Uses the
// NATURAL authoring form deliberately: # after_exchanges: in the knot HEAD,
// with a multi-branch conditional # beat: block that emits the beat on a
// separate content step. The engine must carry the head-step after_exchanges
// onto that conditional beat (pendingAfterExchanges) or the hard cut silently
// never fires and the coach just chats back (live field report).
=== ask ===
# speaker: coach
# max_exchanges: 12
# after_exchanges: 1 -> route_it
# show_choices: always
# input_var: said
{
    - just_finished:
        # beat: Recap the set, then ask what's next.
    - else:
        # beat: Answer what they just said ($said$) if anything, then ask what they want to hit next.
}
~ just_finished = false
+ [You call it, coach] -> coach_lane

=== route_it ===
# decide: $said$
# option: workout, names an exercise or muscle group -> workout_lane
# option: chat, asks a question, comments, jokes, or talks without requesting an exercise -> ask
-> ask             // classifier failure → safe fallback to the conversational hub

=== workout_lane ===
Training locked in: {said}
-> END

=== coach_lane ===
Coach decides.
-> END
`;

const ASK_LINE = JSON.stringify({ dialogue: "What do you want to hit next?" });
const BANTER_LINE = JSON.stringify({ dialogue: "Ha — you're a machine. Now, back to it." });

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
          id: "decide_routing",
          path: "/decide_routing",
          ink_path: "/decide_routing/decide_routing.ink",
          ink_content: DECIDE_INK,
          media: [],
          metadata: {
            title: "Decide Routing Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: null,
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
          definition: { name: "Coach", personality: "A direct trainer." },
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
        // The hub beat carries the player's line ($said$) in its direction —
        // when they chatted "you're a machine", the coach answers it; on a
        // fresh entry (said empty) it's the plain ask.
        const reply = String(args?.prompt ?? "").includes("you're a machine") ? BANTER_LINE : ASK_LINE;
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
        // The # decide classifier prompt asks for a label. Exercise names route
        // to workout; conversation routes through the explicit chat option.
        const prompt = String(args?.prompt ?? "");
        if (prompt.includes("Return only the label")) {
          return prompt.includes("planks") ? "workout" : "chat";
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

async function typeAndSend(container: HTMLElement, text: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input.text-input");
  expect(input).not.toBeNull();
  await fireEvent.input(input!, { target: { value: text } });
  const send = container.querySelector<HTMLButtonElement>("button.send-button");
  expect(send).not.toBeNull();
  await waitFor(() => expect(send!.disabled).toBe(false), { timeout: 3000 });
  await fireEvent.click(send!);
}

describe("parked decide routing pattern (mounted)", () => {
  it(
    "ask parks with a live input, taps can't skip it, typed text routes via # decide",
    { timeout: 40000 },
    async () => {
      const { container, unmount } = render(StoryPlayer, {
        storyId: "decide_routing",
        characterId: "coach",
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });

        // 1. The ask beat generates and the scene PARKS: choice + free text
        //    (both render at the stable point, after the stream settles).
        await waitFor(
          () => expect(hasText(container, "What do you want to hit next?")()).toBe(true),
          { timeout: 10000 }
        );
        await waitFor(() => expect(hasText(container, "You call it, coach")()).toBe(true), {
          timeout: 5000,
        });
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 5000 }
        );

        // 2. THE REGRESSION: taps must not ride past the parked ask into the
        //    router (which would fire # decide with an empty capture).
        for (let i = 0; i < 4; i++) {
          tap(container);
          await new Promise((r) => setTimeout(r, 80));
        }
        expect(hasText(container, "you're a machine")()).toBe(false);
        expect(hasText(container, "Training locked in")()).toBe(false);
        expect(container.querySelector("input.text-input")).not.toBeNull();

        // 3. Typing routes: capture → after_exchanges hard cut (no reply) →
        //    # decide on the fresh $said$ → jump to the workout lane, which
        //    reads the same capture in prose.
        await typeAndSend(container, "planks please");
        await waitFor(
          () => expect(hasText(container, "Training locked in: planks please")()).toBe(true),
          { timeout: 10000 }
        );
      } finally {
        unmount();
      }
    }
  );

  it(
    "chat loops back to the hub — the coach answers, the input re-opens, then a real ask routes",
    { timeout: 40000 },
    async () => {
      const { container, unmount } = render(StoryPlayer, {
        storyId: "decide_routing",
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

        // Chatter (not an exercise) → the explicit chat option loops back to
        // the hub, whose beat answers the player in character.
        await typeAndSend(container, "you're a machine, coach");
        await waitFor(() => expect(hasText(container, "you're a machine")()).toBe(true), {
          timeout: 10000,
        });

        // THE POINT: after answering, the hub re-opens the input — the player
        // keeps talking without being kicked into a menu.
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 5000 }
        );

        // And a real exercise from the looped-back hub still routes.
        await typeAndSend(container, "planks now");
        await waitFor(
          () => expect(hasText(container, "Training locked in: planks now")()).toBe(true),
          { timeout: 10000 }
        );
      } finally {
        unmount();
      }
    }
  );
});
