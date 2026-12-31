// Mounted planned-monologue proof (Agentic Ink 1.8; the monologuePattern
// harness). The player-facing contract — timed
// auto-play with no tap, a gap ignoring taps (shown as the standard timer;
// # timer_visible: false hides it), a verbatim mark printed
// exactly, no Interject box without a budget, and a # timer: divert
// mid-monologue landing in a plain conversation knot (no stuck state).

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

VAR _agentic_ink_schema = "2.0"

-> timed_room

=== timed_room ===
# speaker: detective
# type: monologue
# gap: 0.3
# mark: Open the case
# mark: "Exactly this line, verbatim."
# mark: Close the case
...
-> locked_room

=== locked_room ===
# speaker: detective
# type: monologue
# gap: 1
# timer_visible: false
# max_statements: 2
# beat: Two locked lines.
...
-> timer_room

=== timer_room ===
# speaker: detective
# type: monologue
# timer: 1 -> after_timer
# max_statements: 5
# beat: Five lines that never finish.
...
-> END

=== after_timer ===
# speaker: detective
# max_exchanges: 0
# beat: Back to conversation.
...
-> END
`;

// Interrogation: the goal (password) exits through # on_goal:, an insult is
// classified by `# on_interrupt: decide` and exits through its option, and
// anything else gets an acknowledgment and the speech RESUMES.
const INTERROGATION_INK = `
/*
CHARACTERS:
  detective:
    description: A theatrical detective.
    default: detective
*/

VAR _agentic_ink_schema = "2.0"
VAR outburst = ""

-> interrogation

=== interrogation ===
# speaker: detective
# type: monologue
# max_interrupts: 3
# goal: the player says the password nightingale
# on_goal: -> released
# input_var: outburst
# on_interrupt: decide
# option: insult, mocks or threatens the speaker -> death
# mark: Demand the password
# mark: Demand it again
# mark: Demand it a third time
...
-> END

=== released ===
Released into the night.
-> END

=== death ===
You said: {outburst}. You die.
-> END
`;

const STORIES: Record<string, string> = {
  monologue_plan_pattern: FIXTURE_INK,
  interrogation_pattern: INTERROGATION_INK,
};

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
      case "get_story": {
        const id = String(args?.id ?? "monologue_plan_pattern");
        return {
          id,
          path: `/${id}`,
          ink_path: `/${id}/${id}.ink`,
          ink_content: STORIES[id] ?? FIXTURE_INK,
          media: [],
          metadata: {
            title: "Monologue Plan Pattern",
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
      }
      case "simple_completion": {
        // Slot-1 helpers: the goal judge and the decide classifier.
        const prompt = String(args?.prompt ?? "");
        const system = String(args?.systemPrompt ?? "");
        if (system.includes("You judge whether a player's line meets a scene goal")) {
          return JSON.stringify({ goal_achieved: prompt.includes('Player\'s line: "nightingale"') });
        }
        if (system.includes("classify a player's input")) {
          return prompt.includes("you worm") ? "insult" : "";
        }
        return "";
      }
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
        const requestId = args?.requestId as string;
        const prompt = String(args?.prompt ?? "");
        let reply: string;
        if (prompt.includes("Open the case")) {
          reply = JSON.stringify({
            dialogue: "1. Opening the case now.\n2. The model's own version.\n3. Closing the case now.",
          });
        } else if (prompt.includes("Two locked lines")) {
          reply = JSON.stringify({ dialogue: "1. Locked line one.\n2. Locked line two." });
        } else if (prompt.includes("Five lines that never finish")) {
          reply = JSON.stringify({
            dialogue: "1. Never one.\n2. Never two.\n3. Never three.\n4. Never four.\n5. Never five.",
          });
        } else if (prompt.includes("Back to conversation")) {
          reply = JSON.stringify({ dialogue: "Back to conversation, then." });
        } else if (prompt.includes("Demand the password")) {
          reply = JSON.stringify({ dialogue: "1. The password. Now.\n2. I will not ask nicely twice.\n3. Last chance." });
        } else if (prompt.includes("🧑 Player interjected")) {
          reply = JSON.stringify({ dialogue: "Quiet. Let me finish." });
        } else {
          reply = JSON.stringify({ dialogue: "Unexpected streamed request." });
        }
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
import { fireEvent } from "@testing-library/svelte";

function tap(container: HTMLElement): void {
  const player = container.querySelector<HTMLElement>("[data-story-player]");
  expect(player).not.toBeNull();
  player!.click();
}

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

describe("planned monologue pattern (mounted)", () => {
  it(
    "auto-plays on the gap, prints verbatim marks exactly, locks taps, and survives a timer divert",
    { timeout: 40000 },
    async () => {
      const { container } = render(StoryPlayer, { storyId: "monologue_plan_pattern" });

      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
      expect(container.querySelector(".error-screen")).toBeNull();

      // ── timed_room: # gap: 0.3, three marks, the middle one verbatim ──
      await waitFor(() => expect(hasText(container, "Opening the case now.")()).toBe(true), { timeout: 5000 });
      // No budget → no Interject box at all.
      expect(container.querySelector(".input-area input.text-input")).toBeNull();
      expect(hasText(container, "The speaker continues uninterrupted")()).toBe(false);
      // Timed: the counter shows, but NOT "Click to continue".
      await waitFor(() => expect(container.querySelector(".statement-counter")?.textContent).toContain("1 / 3"), {
        timeout: 5000,
      });
      expect(hasText(container, "Click to continue")()).toBe(false);
      // The gap runs as a standard story timer: the usual docked timer bar
      // (# timer_position: bottom is the default) shows while the gate waits.
      await waitFor(() => expect(container.querySelector(".docked-timer-fill")).not.toBeNull(), { timeout: 5000 });

      // Statement 2 arrives WITHOUT a tap and is the authored verbatim line,
      // not the model's version.
      await waitFor(() => expect(hasText(container, "Exactly this line, verbatim.")()).toBe(true), { timeout: 5000 });
      // The counter never drops out while a line is on its way (no box jump):
      // sample the rail across the next statement's arrival.
      for (let i = 0; i < 8 && !hasText(container, "Closing the case now.")(); i++) {
        expect(container.querySelector(".statement-counter"), "counter must stay mounted").not.toBeNull();
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(hasText(container, "The model's own version.")()).toBe(false);
      await waitFor(() => expect(hasText(container, "Closing the case now.")()).toBe(true), { timeout: 5000 });

      // ── the `...` holds the last line: the gap no longer ends the speech;
      // it waits for the player's tap (well past one 0.3 s gap) ──
      await waitFor(() => expect(hasText(container, "Click to continue")()).toBe(true), { timeout: 5000 });
      await new Promise((r) => setTimeout(r, 700));
      expect(hasText(container, "Closing the case now.")()).toBe(true);
      expect(hasText(container, "Locked line one.")()).toBe(false);
      tap(container);

      // ── locked_room: the tap moved on, the next knot opens ──
      await waitFor(() => expect(hasText(container, "Locked line one.")()).toBe(true), { timeout: 8000 });
      // Earlier knot's lines are gone (knot change clears the box).
      expect(hasText(container, "Closing the case now.")()).toBe(false);
      // A tap during a gap does nothing (no `locked` needed — a timed
      // speech is never hurried): line two must not appear early.
      tap(container);
      tap(container);
      await new Promise((r) => setTimeout(r, 250));
      expect(hasText(container, "Locked line two.")()).toBe(false);
      // # timer_visible: false hides the gap's timer; the pacing is unchanged.
      expect(container.querySelector(".docked-timer-fill")).toBeNull();
      await waitFor(() => expect(hasText(container, "Locked line two.")()).toBe(true), { timeout: 5000 });
      // The last line holds for the tap here too.
      await waitFor(() => expect(hasText(container, "Click to continue")()).toBe(true), { timeout: 5000 });
      tap(container);

      // ── timer_room: a # timer: divert mid-monologue ──
      await waitFor(() => expect(hasText(container, "Never one.")()).toBe(true), { timeout: 8000 });
      await waitFor(() => expect(container.querySelector(".statement-counter")?.textContent).toContain("1 / 5"), {
        timeout: 5000,
      });
      // The timer yanks the story to a plain conversation knot: its beat
      // generates normally, and no monologue affordance survives.
      await waitFor(() => expect(hasText(container, "Back to conversation, then.")()).toBe(true), { timeout: 8000 });
      expect(container.querySelector(".statement-counter")).toBeNull();
      expect(hasText(container, "Never two.")()).toBe(false);
    }
  );
});

async function openInterrogation() {
  const { container } = render(StoryPlayer, { storyId: "interrogation_pattern" });
  await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
  expect(container.querySelector(".error-screen")).toBeNull();
  await waitFor(() => expect(hasText(container, "The password. Now.")()).toBe(true), { timeout: 5000 });
  const input = container.querySelector<HTMLInputElement>(".input-area input.text-input");
  const send = container.querySelector<HTMLButtonElement>(".input-area button.send-button");
  expect(input).not.toBeNull();
  expect(send?.textContent?.trim()).toBe("Interject");
  return { container, input: input!, send: send! };
}

async function interject(input: HTMLInputElement, send: HTMLButtonElement, text: string) {
  await fireEvent.input(input, { target: { value: text } });
  await waitFor(() => expect(send.disabled).toBe(false), { timeout: 5000 });
  await fireEvent.click(send);
}

describe("interrogation interjection lanes (mounted)", () => {
  it("the password meets # goal: and exits through # on_goal:", { timeout: 30000 }, async () => {
    const { container, input, send } = await openInterrogation();
    await interject(input, send, "nightingale");
    await waitFor(() => expect(hasText(container, "Released into the night.")()).toBe(true), { timeout: 8000 });
    expect(container.querySelector(".statement-counter")).toBeNull();
    expect(container.querySelector(".input-area")).toBeNull();
  });

  it("an insult is classified by on_interrupt: decide and exits through its option, with # input_var: set", { timeout: 30000 }, async () => {
    const { container, input, send } = await openInterrogation();
    await interject(input, send, "you worm");
    await waitFor(() => expect(hasText(container, "You said: you worm. You die.")()).toBe(true), { timeout: 8000 });
    expect(container.querySelector(".statement-counter")).toBeNull();
  });

  it("an unclassifiable line is acknowledged and the speech resumes at the next mark", { timeout: 30000 }, async () => {
    const { container, input, send } = await openInterrogation();
    await interject(input, send, "what time is it");
    await waitFor(() => expect(hasText(container, "Quiet. Let me finish.")()).toBe(true), { timeout: 8000 });
    // The speech is still on; the interrupted line stays in the transcript.
    expect(hasText(container, "The password. Now.")()).toBe(true);
    await waitFor(() => expect(container.querySelector(".statement-counter")?.textContent).toContain("1 / 3"), {
      timeout: 5000,
    });
    // Tap on: the next mark plays (the pre-generated remainder, unchanged).
    await waitFor(() => expect(hasText(container, "Click to continue")()).toBe(true), { timeout: 5000 });
    tap(container);
    await waitFor(() => expect(hasText(container, "I will not ask nicely twice.")()).toBe(true), { timeout: 8000 });
    expect(hasText(container, "Quiet. Let me finish.")()).toBe(true);
  });
});
