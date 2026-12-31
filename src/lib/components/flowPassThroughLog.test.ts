// Mounted regression for the Transparency Pane flow log (2026-07-20 report:
// "divert to a stitch shows only the knot"). A logic-only routing stitch
// (tags/logic + divert) is entered and left inside a single Continue(), so it
// never rests in any pointer sample — before the fix the pane logged only the
// final destination and the stitch the author actually diverted to was
// invisible. The engine now records every named container execution moves
// through (Story.visitedContentPathsThisContinue, drained per segment into
// StoryContent.namedPathsTraversed) and StoryPlayer logs ridden-through
// locations as "Story moved to X (pass-through)" — while scene bookkeeping
// (stack clears, timer scoping) stays keyed to where the flow RESTS.

import { render, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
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

// The choice diverts to waypoint.router — a logic-only stitch that flips a
// VAR and routes onward to dest_room. The pane must show the router as a
// pass-through hop between intro and dest_room; the untouched sibling stitch
// (waypoint.landing) must never appear.
const ROUTER_INK = `
VAR took_router = false

-> intro

=== intro ===
# speaker: host
# max_exchanges: 0
Intro line.

+ [Go] -> waypoint.router

=== waypoint ===
= landing
Never shown.
-> END
= router
# max_exchanges: 0
~ took_router = true
-> dest_room

=== dest_room ===
# max_exchanges: 0
Arrived at the destination.
-> END
`;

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
          id: "flow_passthrough",
          path: "/flow_passthrough",
          ink_path: "/flow_passthrough/flow_passthrough.ink",
          ink_content: ROUTER_INK,
          media: [],
          metadata: {
            title: "Flow Pass-Through",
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
        setTimeout(() => {
          emitEvent("llm-stream-done", {
            requestId,
            fullText: "A generated line.",
            tokenCount: 4,
            durationMs: 40,
            timeToFirstTokenMs: 10,
          });
        }, 50);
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

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

function flowEntries(): string[] {
  return get(transparencyLogs)
    .filter((e) => e.message.startsWith("Story moved to"))
    .map((e) => e.message);
}

describe("Transparency flow log — pass-through stitches (mounted)", () => {
  it(
    "a divert through a logic-only router stitch names the stitch in the pane",
    { timeout: 20000 },
    async () => {
      transparencyLogs.set([]);
      const { container, unmount } = render(StoryPlayer, {
        storyId: "flow_passthrough",
        characterId: "host",
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await waitFor(() => expect(hasText(container, "Intro line.")()).toBe(true), {
          timeout: 10000,
        });
        await waitFor(
          () =>
            expect(
              [...container.querySelectorAll<HTMLButtonElement>("button")].some((b) =>
                (b.textContent ?? "").includes("Go")
              )
            ).toBe(true),
          { timeout: 8000 }
        );
        const goButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
          (b) => (b.textContent ?? "").includes("Go")
        );
        goButton!.click();
        await waitFor(
          () => expect(hasText(container, "Arrived at the destination.")()).toBe(true),
          { timeout: 8000 }
        );

        const entries = flowEntries();
        // The router the author diverted to is visible as a pass-through hop,
        // ordered between the source and the destination it routed to.
        expect(entries).toEqual([
          "Story moved to intro",
          "Story moved to waypoint.router (pass-through)",
          "Story moved to dest_room",
        ]);
      } finally {
        unmount();
      }
    }
  );
});
