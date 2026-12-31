// Mounted verification of the RULES-BRIEFING Q&A authoring pattern
// (project ask, 2026-07-19): a # beat: condenses the rules into a list,
// an AUTHORED "Any questions?" line appends beneath the generated list (no
// LLM, no screen clear), and the player then has BOTH a skip button and an
// open conversation — typed questions get individualized answers (response
// beat), typing "no" fires goal detection and auto-advances.
//
// The load-bearing authoring details this test pins:
//  1. The opener beat lives in the knot HEADER with # max_exchanges: 0 and
//     NO `...` pause before the divert into the stitch. That collects the
//     header beat AND the stitch's conversation beat in ONE pipeline walk,
//     which parks the stitch's beat as the RESPONSE beat — the host speaks
//     once (the list) and then only ever answers; no unprompted second line.
//     (A `...` there plays the beat as "its own moment" and ARMS THE STACK
//     CLEAR on resume — that is the "stitch clears the screen" trap.)
//  2. "Any questions?" is quoted prose written AFTER the header beat's tags:
//     document-order playout queues it and a tap APPENDS it under the
//     generated list (same knot = same scrollable stack, never a clear).
//  3. The stitch carries # max_exchanges / # show_choices: always / # goal /
//     # goal_choice + the fallback button. Goal fires on a clear "no".

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

// jsdom has no WebAudio (same shim as timerStitchRepro).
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

const RULES_INK = `
-> rules_room

=== rules_room ===
# speaker: host
# max_exchanges: 0
# beat: Lay out the house rules as a short numbered list the player can skim in seconds.
"Any questions?"
-> qa

= qa
# max_exchanges: 8
# show_choices: always
# goal: the player says they have no questions or is ready to start
# goal_choice: [No questions — deal me in]
# beat: The player may ask about the house rules you just listed. Answer each question specifically and briefly. If they seem satisfied, invite them to start.

+ [No questions — deal me in] -> game_start

=== game_start ===
The first round begins.
-> END
`;

const RULES_LIST = "House rules: one card per turn, no table talk, highest total wins.";
const TIE_ANSWER = JSON.stringify({
  dialogue: "Good question — a tie splits the pot.",
  goal_achieved: false,
});
const DECLINE_REPLY = JSON.stringify({
  dialogue: "Then let's play.",
  goal_achieved: true,
});

const warnings: string[] = [];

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
          id: "rules_qa",
          path: "/rules_qa",
          ink_path: "/rules_qa/rules_qa.ink",
          ink_content: RULES_INK,
          media: [],
          metadata: {
            title: "Rules QA Pattern",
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
          definition: { name: "Host", personality: "A crisp game-show host." },
          images: [],
        };
      case "get_current_settings":
        // predictive_generation OFF: single-choice speculation would fire
        // extra stream_completion calls and muddy the canned routing.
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
        // Latest player line wins: the decline only appears in the final
        // prompt; the tie question also rides later history, so check the
        // decline first, then the question, then default to the opener beat.
        const reply = prompt.includes("all clear")
          ? DECLINE_REPLY
          : prompt.includes("on a tie")
            ? TIE_ANSWER
            : RULES_LIST;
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
      case "simple_completion":
        return "ok";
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

async function tapUntil(
  container: HTMLElement,
  predicate: () => boolean,
  what: string
): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out tapping toward: ${what}\nlast: ${JSON.stringify(container.textContent)}`
      );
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

describe("rules-briefing Q&A pattern (mounted)", () => {
  it(
    "list generates, 'Any questions?' appends, button + open Q&A both live, goal advances",
    { timeout: 40000 },
    async () => {
      warnings.length = 0;
      const warnSpy = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
        warnings.push(a.map(String).join(" "));
      });

      const { container, unmount } = render(StoryPlayer, {
        storyId: "rules_qa",
        characterId: "host",
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });

        // 1. The opener beat generates the condensed rules list.
        await waitFor(() => expect(hasText(container, "no table talk")()).toBe(true), {
          timeout: 10000,
        });

        // 2. Tapping appends the authored line UNDER the list — the list
        //    must still be on screen (same-knot stack, no clear). The quote
        //    marks are the AUTHORING signal (speaker attribution) and are
        //    stripped on display.
        await tapUntil(container, hasText(container, "Any questions?"), "authored follow-up");
        expect(hasText(container, '"Any questions?"')()).toBe(false);
        expect(hasText(container, "no table talk")()).toBe(true);

        // 3. BOTH affordances live: the skip button and the free-text input.
        expect(hasText(container, "No questions — deal me in")()).toBe(true);
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 5000 }
        );

        // 4. A typed question gets an individualized answer (response beat),
        //    everything still appending — no clear, input stays open.
        await typeAndSend(container, "What happens on a tie?");
        await waitFor(() => expect(hasText(container, "splits the pot")()).toBe(true), {
          timeout: 10000,
        });
        expect(hasText(container, "no table talk")()).toBe(true);
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 5000 }
        );

        // 5. A clear "no" fires goal detection: the goal-completing reply
        //    plays and PAUSES (readable), then the next tap fires the
        //    deferred choice and the story advances (new knot = fresh screen).
        await typeAndSend(container, "nope, all clear");
        await waitFor(() => expect(hasText(container, "Then let's play.")()).toBe(true), {
          timeout: 10000,
        });
        await tapUntil(container, hasText(container, "The first round begins."), "goal advance");

        const runDry = warnings.filter((w) => w.includes("ran out of content"));
        expect(runDry).toEqual([]);
      } finally {
        warnSpy.mockRestore();
        unmount();
      }
    }
  );
});
