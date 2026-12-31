// Mounted regression for "multi-`...` pause markers scroll instead of clearing
// the screen" (2026-07-13).
//
// Our custom Ink lets a single stitch hold several `...` pause markers between
// prose lines. Each `...` must PAUSE, CLEAR the whole screen, and show the next
// line ALONE — the player taps through them one window at a time.
//
// Commit d4bc05c ("Fluid within-knot dialogue: knot clears, stitch appends")
// made same-knot advances APPEND to a kept `priorUtterances` stack. That is
// correct for genuine stitch-to-stitch moves, but a multi-`...` run lives in
// ONE stitch (never a knot change), so the knot-change clear never fires and
// each `...` resume wrongly appended — the lines piled up in a scroll.
//
// The fix arms `clearStackOnPauseResume` in the `...` handler (only when the
// tap will re-enter advanceStory) and consumes it at the advance-start stack
// decision to clear instead of stack. This test drives the real mounted
// component: it taps through `one / ... / two / ... / three` and asserts that
// each new line stands ALONE (no kept `.prior-line`, prior text gone).
//
// Second case (2026-11-03): a `...` with tag lines above it (every beat pause
// — Ink attaches those tags to the `...`) followed by CHOICES. Ink only builds
// the choices one Continue past such a pause line, so
// the pause still waits for a tap — and the clear used to fire on that tap, wiping the segment and
// leaving the buttons in an empty box. The clear is now deferred to the next
// segment's first content; a tap that only surfaces the choices keeps the
// line on screen with the buttons beneath.

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

// jsdom has no WebAudio; SoundPlayer.preloadBuiltins() must not sink the
// framework-init try/catch (mirrors timerStitchRepro.test.ts).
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

// ── Fixture ──────────────────────────────────────────────────────────────────

// Three narration lines in ONE stitch, separated by `...` pauses.
const PAUSE_INK = `
-> scene

=== scene ===
one
...
two
...
three
...
-> END
`;

// Two `...` segments in one stitch, the last one followed by a menu. The tag
// line above the last `...` is load-bearing: it gives the pause the shape
// every beat pause has (Ink attaches the tags to the `...`), and that is what
// makes Ink build the choices one Continue LATER — the case that waits for a tap. (A
// bare `...` has its choices ready at the pause and shows them with no tap.)
const PAUSE_CHOICES_INK = `
-> scene

=== scene ===
one
...
two
# no_memory: true
...
+ [Alpha] -> done
+ [Beta] -> done

=== done ===
finished
-> END
`;

let storyInk = PAUSE_INK;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: Listener) => {
    if (!eventListeners.has(name)) eventListeners.set(name, new Set());
    eventListeners.get(name)!.add(cb);
    return () => eventListeners.get(name)!.delete(cb);
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    switch (cmd) {
      case "get_story":
        return {
          id: "pause_repro",
          path: "/pause_repro",
          ink_path: "/pause_repro/pause_repro.ink",
          ink_content: storyInk,
          media: [],
          metadata: {
            title: "Pause Marker Repro",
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
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

const hasText = (container: HTMLElement, text: string) =>
  (container.textContent ?? "").includes(text);

// Wait until `text` is on screen and streaming has settled (no cursor), then
// tap the story surface to advance past the `...` pause.
async function tapThrough(container: HTMLElement, expected: string) {
  await waitFor(() => expect(hasText(container, expected)).toBe(true), { timeout: 10000 });
  await waitFor(() => expect(container.querySelector(".cursor")).toBeNull(), { timeout: 10000 });
  await fireEvent.click(container.querySelector("[data-story-player]")!);
}

describe("multi-`...` pause markers clear the screen (mounted)", () => {
  it("shows each `...` segment ALONE — no kept stack pile-up", { timeout: 30000 }, async () => {
    const { container, unmount } = render(StoryPlayer, { storyId: "pause_repro", onExit: vi.fn() });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

    // First segment: "one" alone.
    await waitFor(() => expect(hasText(container, "one")).toBe(true), { timeout: 10000 });
    expect(container.querySelectorAll(".prior-line").length).toBe(0);

    // Tap past the first `...` → "two". The regression: "one" would still be
    // kept as a `.prior-line` above "two". The fix clears the stack.
    await tapThrough(container, "one");
    await waitFor(() => expect(hasText(container, "two")).toBe(true), { timeout: 10000 });
    expect(container.querySelectorAll(".prior-line").length).toBe(0);
    expect(hasText(container, "one")).toBe(false);

    // Tap past the second `...` → "three", again alone.
    await tapThrough(container, "two");
    await waitFor(() => expect(hasText(container, "three")).toBe(true), { timeout: 10000 });
    expect(container.querySelectorAll(".prior-line").length).toBe(0);
    expect(hasText(container, "two")).toBe(false);

    unmount();
  });

  it("keeps the last segment on screen when the `...` is followed by choices", { timeout: 30000 }, async () => {
    storyInk = PAUSE_CHOICES_INK;
    const { container, unmount } = render(StoryPlayer, { storyId: "pause_repro", onExit: vi.fn() });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

    // A pause before prose still clears: "two" stands alone.
    await tapThrough(container, "one");
    await waitFor(() => expect(hasText(container, "two")).toBe(true), { timeout: 10000 });
    expect(hasText(container, "one")).toBe(false);
    expect(container.querySelector(".choice-button")).toBeNull();

    // The tap past the last `...` surfaces the menu. The regression: "two"
    // vanished and the buttons rendered in an empty box.
    await tapThrough(container, "two");
    await waitFor(() => expect(container.querySelectorAll(".choice-button").length).toBe(2), { timeout: 10000 });
    expect(hasText(container, "two")).toBe(true);
    expect(hasText(container, "one")).toBe(false);

    unmount();
    storyInk = PAUSE_INK;
  });
});
