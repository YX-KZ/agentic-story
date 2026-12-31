// Mounted verification of `# timer_idle:` — the silence clock (2026-07-20).
//
// The semantics under test (the refined spec):
//  - RESETS to full when the player types in the input (oninput) and is
//    PINNED at full while the character generates / output reveals — so a
//    fast-flowing conversation is never interrupted.
//  - PAUSES (holds its value, no reset) while hidden-UI / full-picture mode
//    is active; resumes where it was on return.
//  - Fires only after N seconds of TRUE silence, diverting to the author's
//    stitch (same-knot append) whose beat generates the silence-break line.
//  - Honors the shared sticky timer tags (# timer_visible:) and state
//    controls (# timer_stop), and the # timer_scope: override.

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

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

// A conversation whose only autonomous exit is the silence clock. The
// [Move on] button doubles as the manual fallback (recommended authoring).
// The destination mirrors the showcase shape — a beat + "..." pause — which
// once leaked a literal "..." line into the kept stack (the marker rode
// currentText into generateDialogue's same-knot stackCurrentUtterance).
const CHAT_INK = `
-> chat_room

=== chat_room ===
# speaker: host
# max_exchanges: 8
# show_choices: always
# timer_idle: 2 -> moved_on
# beat: Chat with the player about the quiet lounge.

+ [Move on] -> moved_on

= moved_on
# max_exchanges: 0
# beat: Notice the silence and wrap up in one line.
...
Moved on to the next stage.
-> END
`;

// Same scene with the silence meter hidden (sticky # timer_visible:).
const NOVIS_INK = CHAT_INK.replace(
  "# timer_idle: 2 -> moved_on",
  "# timer_visible: false\n# timer_idle: 2 -> moved_on"
);

// # timer_scope: story keeps the idle timer alive across the stitch move so
// the # timer_stop in the destination is what kills it (stitch-scope default
// would retire it on arrival and prove nothing).
const STOP_INK = `
-> stop_room

=== stop_room ===
# speaker: host
# max_exchanges: 8
# show_choices: always
# timer_scope: story
# timer_idle: 2 -> stop_moved
# beat: Chat with the player.

+ [Silence the clock] -> quiet

= quiet
# timer_stop
The clock is dead.
+ [Wait around] -> quiet

= stop_moved
The silence won.
-> END
`;

let currentInk = CHAT_INK;
let llmDelayMs = 300;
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
          id: "timer_idle_pattern",
          path: "/timer_idle_pattern",
          ink_path: "/timer_idle_pattern/timer_idle_pattern.ink",
          ink_content: currentInk,
          media: [],
          metadata: {
            title: "Idle Timer Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.2",
            schema_compatibility: { status: "supported", effective: "1.2" },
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
          definition: { name: "Host", personality: "A calm lounge host." },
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
        const reply = prompt.includes("Notice the silence")
          ? "Still there? Moving right along."
          : prompt.includes("quiet in here")
            ? JSON.stringify({ dialogue: "A quiet room is a safe room.", goal_achieved: false })
            : "Welcome to the lounge; chat as long as you like.";
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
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
import { uiHidden } from "$lib/stores/uiVisibilityStore";

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function typeInto(container: HTMLElement, text: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input.text-input");
  expect(input).not.toBeNull();
  await fireEvent.input(input!, { target: { value: text } });
}

async function send(container: HTMLElement): Promise<void> {
  const btn = container.querySelector<HTMLButtonElement>("button.send-button");
  expect(btn).not.toBeNull();
  await waitFor(() => expect(btn!.disabled).toBe(false), { timeout: 3000 });
  await fireEvent.click(btn!);
}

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

/** Every rendered dialogue paragraph, trimmed — for asserting control tokens
 *  like the "..." pause marker never render as content. */
function dialogueParas(container: HTMLElement): string[] {
  return [...container.querySelectorAll(".dialogue .para")].map((p) =>
    (p.textContent ?? "").trim()
  );
}

function clickButtonWithText(container: HTMLElement, text: string): void {
  const btn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    (b.textContent ?? "").includes(text)
  );
  expect(btn, `button "${text}"`).toBeDefined();
  btn!.click();
}

async function mountAndAwaitOpener(ink: string, delayMs = 300) {
  currentInk = ink;
  llmDelayMs = delayMs;
  warnings.length = 0;
  const rendered = render(StoryPlayer, { storyId: "timer_idle_pattern", characterId: "host", onExit: vi.fn() });
  await waitFor(() => expect(rendered.container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
  await waitFor(() => expect(hasText(rendered.container, "Welcome to the lounge")()).toBe(true), {
    timeout: 10000,
  });
  // The input now reserves its layout during generation. Timer assertions
  // need the actual idle/input stop, not merely the early draft surface.
  await waitFor(() => {
    const sendButton = rendered.container.querySelector<HTMLButtonElement>("button.send-button");
    expect(sendButton).not.toBeNull();
    expect(sendButton!.dataset.turnReady).toBe("true");
  }, { timeout: 5000 });
  return rendered;
}

afterEach(() => {
  uiHidden.set(false);
});

describe("timer_idle — the silence clock (mounted)", () => {
  it(
    "typing keeps the scene, a slow reply pins the clock, true silence diverts and appends",
    { timeout: 40000 },
    async () => {
      const { container, unmount } = await mountAndAwaitOpener(CHAT_INK);
      try {
        // The silence meter renders by default (docked bottom bar).
        await waitFor(
          () => expect(container.querySelector(".docked-timer-track")).not.toBeNull(),
          { timeout: 3000 }
        );

        // (a) Keep "typing" for well past the 2s idle duration — each
        // keystroke resets the clock, so the scene must not advance.
        for (let i = 1; i <= 6; i++) {
          await typeInto(container, "thinking".slice(0, i));
          await sleep(600);
        }
        expect(hasText(container, "Moved on to the next stage.")()).toBe(false);

        // (b) Submit a question with a SLOW reply (3s > 2s idle): while the
        // character generates, the clock is pinned — no divert mid-reply.
        llmDelayMs = 3000;
        await typeInto(container, "why is it so quiet in here?");
        await send(container);
        await sleep(2500); // mid-generation, past the idle duration
        expect(hasText(container, "Still there? Moving right along.")()).toBe(false);
        await waitFor(() => expect(hasText(container, "A quiet room is a safe room.")()).toBe(true), {
          timeout: 10000,
        });

        // (c) Now go truly silent: the clock runs out, diverts, and the
        // destination's beat generates the silence-break line at its "..."
        // pause. Same-knot stitch: the conversation stays on screen.
        await waitFor(() => expect(hasText(container, "Still there? Moving right along.")()).toBe(true), {
          timeout: 10000,
        });
        expect(hasText(container, "A quiet room is a safe room.")()).toBe(true);
        // The "..." pause marker is a control token — it must never render
        // as a dialogue line (it once leaked into the kept stack here).
        expect(dialogueParas(container)).not.toContain("...");

        // Tap through the pause: the authored closing prose plays.
        await tapUntil(container, hasText(container, "Moved on to the next stage."), "closing prose");
        expect(dialogueParas(container)).not.toContain("...");

        const runDry = warnings.filter((w) => w.includes("ran out of content"));
        expect(runDry).toEqual([]);
      } finally {
        unmount();
      }
    }
  );

  it("hidden-UI pauses the clock and resumes it without resetting", { timeout: 30000 }, async () => {
    const { container, unmount } = await mountAndAwaitOpener(CHAT_INK);
    try {
      // Hide the UI immediately: the clock freezes (holds its value).
      uiHidden.set(true);
      await sleep(3000); // well past the 2s idle duration
      expect(hasText(container, "Still there? Moving right along.")()).toBe(false);

      // Unhide: the countdown continues from where it was and fires.
      uiHidden.set(false);
      await waitFor(() => expect(hasText(container, "Still there? Moving right along.")()).toBe(true), {
        timeout: 4000,
      });
    } finally {
      unmount();
    }
  });

  it("# timer_visible: false hides the meter but the clock still fires", { timeout: 30000 }, async () => {
    const { container, unmount } = await mountAndAwaitOpener(NOVIS_INK);
    try {
      expect(container.querySelector(".docked-timer-track")).toBeNull();
      expect(container.querySelector(".timer-overlay")).toBeNull();
      await waitFor(() => expect(hasText(container, "Still there? Moving right along.")()).toBe(true), {
        timeout: 6000,
      });
    } finally {
      unmount();
    }
  });

  it("# timer_stop kills a story-scoped idle timer (scope override honored)", { timeout: 30000 }, async () => {
    const { container, unmount } = await mountAndAwaitOpener(STOP_INK);
    try {
      clickButtonWithText(container, "Silence the clock");
      await waitFor(() => expect(hasText(container, "The clock is dead.")()).toBe(true), {
        timeout: 5000,
      });
      await sleep(3000); // past the idle duration — the stopped clock stays dead
      expect(hasText(container, "The silence won.")()).toBe(false);
    } finally {
      unmount();
    }
  });
});
