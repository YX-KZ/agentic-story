// Mounted regression for a HUD action whose sandboxed knot does
// ~ hud_route("router") into a logic-only router (hud tags + RANDOM divert):
// the destination beat must generate whether the press lands mid-stream,
// mid-reveal or after the previous beat settled. Written for a 2026-11-30
// release-build report (dialogue stopped after "Story moved to <router>",
// llama-server idle). This shape did NOT reproduce it; the stall watchdog
// (player/stallWatchdog.ts) is what will name the cause next time.

import { render, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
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

const INK = `
VAR light = 0
VAR has_started = 0
VAR light_duration = 0

-> play_red

=== play_red ===
# speaker: host
# max_exchanges: 0
# hud_action: complete, I completed, complete_action
# beat: Tell the player how many pieces are left.
...
+ [Wait] -> play_red

=== complete_action ===
~ hud_route("play_green_router")
-> DONE

=== play_green_router ===
# hud_action: complete, I completed, complete_action
# hud_action: brk, Need a Break, break_action
# hud_cooldown: brk, 120, No — [time]s left
~ light = 1
~ has_started = 1
~ temp _roll = RANDOM(1, 100)
{ _roll <= 50:
    ~ light_duration = 8
    -> green_8
- else:
    ~ light_duration = 16
    -> green_16
}

=== break_action ===
-> DONE

=== green_8 ===
# speaker: host
# max_exchanges: 0
# beat: Shout green light, eight seconds.
...
+ [Stop] -> END

=== green_16 ===
# speaker: host
# max_exchanges: 0
# beat: Shout green light, sixteen seconds.
...
+ [Stop] -> END
`;

// The story the mocked get_story serves; a test may swap the action knot.
let storyInk = INK;
const withActionKnot = (body: string) =>
  INK.replace('~ hud_route("play_green_router")\n-> DONE', body);

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
function emitEvent(name: string, payload: unknown) {
  for (const cb of eventListeners.get(name) ?? []) cb({ payload });
}

// Per-call stream delay (ms) so a test can hold the first beat mid-stream.
let streamDelays: number[] = [];
const streamCalls: string[] = [];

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
          id: "hud_race",
          path: "/hud_race",
          ink_path: "/hud_race/hud_race.ink",
          ink_content: storyInk,
          media: [],
          metadata: {
            title: "HUD race",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "2.0",
            schema_compatibility: { status: "supported", effective: "2.0" },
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
          definition: { name: "Host", personality: "A game host." },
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
        const n = streamCalls.length;
        streamCalls.push(String(args?.prompt ?? args?.userMessage ?? ""));
        const delay = streamDelays[n] ?? 50;
        const text = `Line number ${n + 1} from the host, spoken aloud for the player.`;
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: `{"dialogue":"${text}`, tokenIndex: 0 });
        }, 10);
        setTimeout(() => {
          emitEvent("llm-stream-done", {
            requestId,
            fullText: `{"dialogue":"${text}"}`,
            tokenCount: 12,
            durationMs: delay,
            timeToFirstTokenMs: 10,
          });
        }, delay);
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
import { transparencyLogs } from "$lib/stores/transparencyStore";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function messages(): string[] {
  return get(transparencyLogs).map((e) => e.message);
}

function hudButton(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    (b.textContent ?? "").includes(label)
  );
}

async function run(pressAt: "mid-stream" | "mid-reveal" | "settled") {
  transparencyLogs.set([]);
  streamCalls.length = 0;
  streamDelays = pressAt === "mid-stream" ? [1500] : [50];
  const { container, unmount } = render(StoryPlayer, {
    storyId: "hud_race",
    characterId: "host",
    onExit: vi.fn(),
  });
  try {
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(streamCalls.length).toBe(1), { timeout: 8000 });
    await waitFor(() => expect(hudButton(container, "I completed")).toBeTruthy(), { timeout: 8000 });
    if (pressAt === "mid-stream") {
      await sleep(200);
    } else if (pressAt === "mid-reveal") {
      await waitFor(() => expect(messages().some((m) => m.startsWith("Response:"))).toBe(true), {
        timeout: 8000,
      });
    } else {
      // The beat's `...` holds for a tap: the reply is fully shown and settled.
      await waitFor(
        () => expect(container.textContent ?? "").toContain("Click to continue"),
        { timeout: 15000 }
      );
      await sleep(300);
    }
    hudButton(container, "I completed")!.click();
    try {
      await waitFor(() => expect(streamCalls.length).toBe(2), { timeout: 8000 });
    } catch (e) {
      const flow = messages().filter((m) => /Story moved|HUD|Request|Response|cancel/i.test(m));
      throw new Error(`no second generation (press ${pressAt}); log:\n${flow.join("\n")}`);
    }
    const flow = messages().filter((m) => m.startsWith("Story moved to"));
    expect(flow.some((m) => m.startsWith("Story moved to green_"))).toBe(true);
    // Logged once the routed beat has played. Unmounting earlier leaves its
    // generation running into the next test, whose log it then writes to.
    await waitFor(() => expect(messages().some((m) => m.startsWith("HUD action fired"))).toBe(true), {
      timeout: 15000,
    });
  } finally {
    unmount();
  }
}

describe("HUD route into a logic-only router (tester repro)", () => {
  it("press after the beat settled", { timeout: 40000 }, () => run("settled"));
  it("press while the reply is still revealing", { timeout: 40000 }, () => run("mid-reveal"));
  it("press while the reply is still streaming", { timeout: 40000 }, () => run("mid-stream"));
});

// The interrupted reply's walk resumes a few microtasks after its reveal ends.
// If the action knot is on the engine at that moment, the walk must wait: it
// used to read the knot's `-> DONE` as the end of the story and drop the route.
// One exact step lost it, so every step around the resume is pressed at.
describe("a HUD press as the interrupted walk resumes", () => {
  it.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "keeps the route when pressed %i microtasks after the reply",
    { timeout: 40000 },
    async (steps) => {
      transparencyLogs.set([]);
      streamCalls.length = 0;
      streamDelays = [];
      const { container, unmount } = render(StoryPlayer, {
        storyId: "hud_race",
        characterId: "host",
        onExit: vi.fn(),
      });
      let pressed = false;
      // "Response:" is logged when the reveal is done, just before the walk resumes.
      const unsubscribe = transparencyLogs.subscribe((logs) => {
        if (pressed || !logs.some((e) => e.message.startsWith("Response:"))) return;
        pressed = true;
        void (async () => {
          for (let i = 0; i < steps; i++) await null;
          hudButton(container, "I completed")!.click();
        })();
      });
      try {
        await waitFor(() => expect(streamCalls.length).toBe(2), { timeout: 8000 });
        await waitFor(() => expect(messages().some((m) => m.startsWith("HUD action fired"))).toBe(true), {
          timeout: 15000,
        });
      } finally {
        unsubscribe();
        unmount();
      }
    }
  );
});

// The button sits inside the click-to-advance area, and the action knot runs on
// the story's own engine: a press that also counts as a tap walks the story
// through the action knot.
describe("a HUD press is not a tap on the story", () => {
  async function pressAtPause(actionKnot: string, during?: (player: HTMLElement) => Promise<void>) {
    transparencyLogs.set([]);
    streamCalls.length = 0;
    streamDelays = [];
    storyInk = withActionKnot(actionKnot);
    const view = render(StoryPlayer, { storyId: "hud_race", characterId: "host", onExit: vi.fn() });
    const { container } = view;
    await waitFor(() => expect(container.textContent ?? "").toContain("Click to continue"), {
      timeout: 15000,
    });
    await sleep(300);
    hudButton(container, "I completed")!.click();
    await during?.(container.querySelector<HTMLElement>("[data-story-player]")!);
    await waitFor(() => expect(messages().some((m) => m.startsWith("HUD action fired"))).toBe(true), {
      timeout: 15000,
    });
    await sleep(300);
    storyInk = INK;
    return view;
  }

  // Still on the pause of whichever beat is up: no choice reached, HUD intact.
  function expectHeldAtPause(container: HTMLElement) {
    expect(container.textContent ?? "").toContain("Click to continue");
    expect(container.querySelectorAll(".choice-button")).toHaveLength(0);
    expect(hudButton(container, "I completed")).toBeTruthy();
  }

  it("leaves the pause in place", { timeout: 40000 }, async () => {
    const { container, unmount } = await pressAtPause("~ light = 1\n-> DONE");
    expectHeldAtPause(container);
    unmount();
  });

  it("keeps the story when the action knot waits", { timeout: 40000 }, async () => {
    const { container, unmount } = await pressAtPause(
      '~ pacing_pause(1)\n~ hud_route("play_green_router")\n-> DONE'
    );
    expect(streamCalls.length).toBe(2);
    expectHeldAtPause(container);
    unmount();
  });

  it("ignores a tap on the story while the action knot waits", { timeout: 40000 }, async () => {
    const { container, unmount } = await pressAtPause(
      '~ pacing_pause(1)\n~ hud_route("play_green_router")\n-> DONE',
      async (player) => {
        await sleep(200);
        player.click();
      }
    );
    expect(streamCalls.length).toBe(2);
    expectHeldAtPause(container);
    unmount();
  });
});
