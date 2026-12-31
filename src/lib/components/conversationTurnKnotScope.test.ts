// Mounted regressions: the text input appears only where the player can
// actually talk (showcase Small Talk Room field report, 2026-11-09).
//
// Two independent leaks, each of which put "Type your response..." under a
// speak-once (# max_exchanges: 0) line:
//
//  1. A new # beat: reset forced isPastMaxExchanges = false AFTER it had been
//     recomputed from the scene's settings. A speak-once beat is past max at
//     zero exchanges, so its generation reserved the conversation input
//     (conversationInputReserved) and the box showed until the line finished
//     — on EVERY speak-once beat that followed a different beat, conversation
//     room or not ("speak-once beats ...").
//  2. The conversation stable point opens the player's turn (waitingForInput)
//     and speak-once stable points never touch it, so a conversation room's
//     turn rode into the next knots until the knot-change reset cleared it
//     ("closes on leaving ...", "talked to max ...").
//
// The poll records every 10 ms the text input is mounted, tagged by phase.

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

const viaConversation = `
-> conv

=== conv ===
# speaker: host
# type: conversation
# max_exchanges: 3
# show_choices: always
# after_exchanges: 5 -> conv_timeout
# wheel_y: Cold, Warm
# wheel_x: Idle, Onward
# beat: Chat about the museum.

+ [Back to wing] -> wing

= conv_timeout
# speaker: host
# max_exchanges: 0
# beat: Apologize.
...
-> wing

=== wing ===
# speaker: host
# max_exchanges: 0
# beat: Welcome to the wing.

+ [Small Talk Room] -> small
+ [Conversation Room] -> conv

=== small ===
# timer_visible: false
# timer: chatter
# timer_duration: 2
# timer_fail: -> chatter_a
# speaker: host
# max_exchanges: 0
# beat: Offer tea or coffee.

+ [Decide] -> done
+ [Back to wing] -> wing

= chatter_a
# timer: chatter
# timer_duration: 2
# timer_fail: -> chatter_b
# speaker: host
# max_exchanges: 0
# beat: Chatter about numbers.

+ [Decide] -> done
+ [Back to wing] -> wing

= chatter_b
# timer: chatter
# timer_duration: 2
# timer_fail: -> chatter_a
# speaker: host
# max_exchanges: 0
# beat: Chatter about animals.

+ [Decide] -> done
+ [Back to wing] -> wing

=== done ===
Done.
-> END
`;

// The showcase Conversation Room's shape: choices hidden until the exchange
// budget is spent, so the player must talk to max before backing out.
const afterMaxConversation = viaConversation.replace("# show_choices: always", "# show_choices: after_max");

// The same rooms with no conversation ever opened: leak 1 in isolation.
const speakOnlyStart = viaConversation.replace("-> conv\n", "-> wing\n");

// The sample Sarah's Corner path (field report 2026-11-16): a scored
// conversation, a speak-once verdict with "...", then a speak-once greeting
// whose beat sits inside nested conditionals, diverting into a menu knot with
// NO speaker and NO beat. The walk crosses into the menu before the greeting
// generates, and the knot-change reset restores the DEFAULT settings
// (conversation, 3 exchanges) — so the greeting's generation reserved the
// input (leak 1's shape) and the stable point then opened a free-text turn
// in a knot that has nobody to talk to. (Without the nested conditionals the
// greeting's own step already reports the menu knot, and the leak hides.)
const greetingThenMenu = `
-> challenge

=== challenge ===
# speaker: host
# type: conversation
# max_exchanges: 2
# beat: Lay down a challenge.

The host lets the moment hang.

-> check

=== check ===
{ true:
    -> forgiven
- else:
    -> greeting
}

=== forgiven ===
# speaker: host
# max_exchanges: 0
# beat: Wipe the tab.
...
-> greeting

=== greeting ===
{ false:
    # speaker: host
    # max_exchanges: 0
    # beat: Greet warmly.
- else:
    { false:
        # speaker: host
        # max_exchanges: 0
        # beat: Greet coldly.
    - else:
        # speaker: host
        # max_exchanges: 0
        # beat: Greet the player.
    }
}

-> menu

=== menu ===
* [Nice place] -> done
* [Show me what you got] -> done

=== done ===
Done.
-> END
`;

let currentInk = viaConversation;
const llmDelayMs = 300;
let replyCounter = 0;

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
          id: "small_talk_leak",
          path: "/small_talk_leak",
          ink_path: "/small_talk_leak/story.ink",
          ink_content: currentInk,
          media: [],
          metadata: {
            title: "Small Talk Leak",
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
          path: "/characters/host",
          definition_path: "/characters/host/host.toml",
          definition: { name: "Host", personality: "A friendly guide." },
          images: [],
        };
      case "get_current_settings":
        return { llm: { predictive_generation: true }, ui: undefined };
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
        const text = JSON.stringify({ dialogue: `Generated line ${++replyCounter}.` });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: text, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: text,
            tokenCount: 5,
            durationMs: 40,
            timeToFirstTokenMs: 10,
          });
        }, llmDelayMs);
        return null;
      }
      case "simple_completion":
        return "ok";
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

function clickChoice(container: HTMLElement, label: string) {
  const btn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  if (!btn) throw new Error(`no button ${label}: ${container.textContent}`);
  return fireEvent.click(btn);
}

type Phase = "conv" | "wing" | "small";

/** Mounts the story and polls for the text input, tagged by phase. */
function mountAndWatch(ink: string) {
  currentInk = ink;
  const view = render(StoryPlayer, { storyId: "small_talk_leak", characterId: "host", onExit: vi.fn() });
  const state = { phase: "conv" as Phase, sightings: {} as Partial<Record<Phase, number>> };
  const poll = setInterval(() => {
    if (view.container.querySelector("input.text-input")) {
      state.sightings[state.phase] = (state.sightings[state.phase] ?? 0) + 1;
    }
  }, 10);
  const done = () => {
    clearInterval(poll);
    view.unmount();
    currentInk = viaConversation;
  };
  return { container: view.container, state, done };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wing menu -> Small Talk Room, then sit through the opening line and two
 *  2s chatter rotations (each a fresh speak-once beat generating). */
async function enterSmallTalk(container: HTMLElement, state: { phase: Phase }) {
  await waitFor(() => expect(container.textContent).toContain("Small Talk Room"), { timeout: 10000 });
  await pause(800);
  state.phase = "small";
  await clickChoice(container, "Small Talk Room");
  await pause(5000);
  expect(container.textContent).toContain("Decide");
}

describe("text input shows only where the player can talk (mounted)", () => {
  it("speak-once beats never reserve the input while they generate", { timeout: 60000 }, async () => {
    const { container, state, done } = mountAndWatch(speakOnlyStart);
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
      state.phase = "wing";
      await enterSmallTalk(container, state);
      expect(state.sightings).toEqual({});
    } finally {
      done();
    }
  });

  it("a choices-only knot after a nested speak-once greeting opens no input",{ timeout: 60000 }, async () => {
    const { container, state, done } = mountAndWatch(greetingThenMenu);
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
      for (let i = 0; i < 2; i++) {
        await waitFor(
          () => expect(container.querySelector<HTMLButtonElement>("button.send-button")?.dataset.turnReady).toBe("true"),
          { timeout: 10000 },
        );
        const input = container.querySelector<HTMLInputElement>("input.text-input")!;
        await fireEvent.input(input, { target: { value: `Line ${i + 1}` } });
        await fireEvent.click(container.querySelector<HTMLButtonElement>("button.send-button")!);
      }
      // The conversation is over once its post-beat narration shows.
      await waitFor(() => expect(container.textContent).toContain("lets the moment hang"), { timeout: 10000 });
      state.phase = "wing";
      // Tap through the narration, the speak-once verdict and its "...".
      const player = container.querySelector<HTMLElement>("[data-story-player]")!;
      for (let i = 0; i < 12 && !container.textContent?.includes("Nice place"); i++) {
        await pause(700);
        await fireEvent.click(player);
      }
      await waitFor(() => expect(container.textContent).toContain("Nice place"), { timeout: 10000 });
      state.phase = "small";
      await pause(1500);
      expect(container.textContent).toContain("Generated line");
      expect(state.sightings.conv ?? 0).toBeGreaterThan(0);
      expect(state.sightings.wing ?? 0).toBe(0);
      expect(state.sightings.small ?? 0).toBe(0);
    } finally {
      done();
    }
  });

  it("closes the turn on leaving the conversation room", { timeout: 60000 }, async () => {
    const { container, state, done } = mountAndWatch(viaConversation);
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
      await waitFor(() => expect(container.textContent).toContain("Back to wing"), { timeout: 10000 });
      await pause(800);
      state.phase = "wing";
      await clickChoice(container, "Back to wing");
      await enterSmallTalk(container, state);
      // The conversation turn really was open (the leak's precondition)...
      expect(state.sightings.conv ?? 0).toBeGreaterThan(0);
      // ...and closed with its knot: never in the menu, never in the chatter.
      expect(state.sightings.wing ?? 0).toBe(0);
      expect(state.sightings.small ?? 0).toBe(0);
    } finally {
      done();
    }
  });

  it("talked to max, then out: no input in the menu or the small talk room", { timeout: 60000 }, async () => {
    const { container, state, done } = mountAndWatch(afterMaxConversation);
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
      for (let i = 0; i < 3; i++) {
        await waitFor(
          () => expect(container.querySelector<HTMLButtonElement>("button.send-button")?.dataset.turnReady).toBe("true"),
          { timeout: 10000 },
        );
        const input = container.querySelector<HTMLInputElement>("input.text-input")!;
        await fireEvent.input(input, { target: { value: `Line ${i + 1}` } });
        await fireEvent.click(container.querySelector<HTMLButtonElement>("button.send-button")!);
      }
      await waitFor(() => expect(container.textContent).toContain("Back to wing"), { timeout: 10000 });
      await pause(800);
      state.phase = "wing";
      await clickChoice(container, "Back to wing");
      await enterSmallTalk(container, state);
      expect(state.sightings.conv ?? 0).toBeGreaterThan(0);
      expect(state.sightings.wing ?? 0).toBe(0);
      expect(state.sightings.small ?? 0).toBe(0);
    } finally {
      done();
    }
  });
});
