// Mounted regression: `~ pacing_pause(seconds)` is a wait BETWEEN lines
// (2026-11-13).
//
// The showcase Timing Wing reads
//     The guide pauses dramatically.
//     ~ pacing_pause(2)
//     ...and then continues.
//     ...
// and showed no pause: advanceAndCollect held plain prose in accumulatedText
// until the next stable point, and only flushed it before an async external
// when beats were pending. So the 2 s ran with the first line still unshown,
// then both lines landed together. The fix flushes the held prose before a
// pacing_pause resolves; the line after the pause stacks beneath it (same
// knot = same scrollable stack).
//
// Also pins the unit: Ink time is seconds, decimals allowed (1.5 → 1500 ms).

import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

// jsdom has no WebAudio; SoundPlayer.preloadBuiltins() must not sink the
// framework-init try/catch (mirrors pauseMarkerClear.test.ts) — the pacing
// controller is created in that same init.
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

const PAUSE_SECONDS = 1.5;

const PACING_INK = `
-> scene

=== scene ===
The guide pauses dramatically.
~ pacing_pause(${PAUSE_SECONDS})
And then continues.
...
-> END
`;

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
          id: "pacing_repro",
          path: "/pacing_repro",
          ink_path: "/pacing_repro/pacing_repro.ink",
          ink_content: PACING_INK,
          media: [],
          metadata: {
            title: "Pacing Pause Repro",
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

describe("~ pacing_pause(seconds) (mounted)", () => {
  it("shows the line before the pause, waits the seconds, then stacks the next line", { timeout: 30000 }, async () => {
    const { container, unmount } = render(StoryPlayer, { storyId: "pacing_repro", onExit: vi.fn() });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

    // The regression: nothing new showed until the pause was over.
    await waitFor(() => expect(hasText(container, "The guide pauses dramatically.")).toBe(true), {
      timeout: 10000,
    });
    const shownAt = performance.now();
    expect(hasText(container, "And then continues.")).toBe(false);

    await waitFor(() => expect(hasText(container, "And then continues.")).toBe(true), { timeout: 10000 });
    const gapMs = performance.now() - shownAt;
    // Seconds, not milliseconds: 1.5 holds ~1500 ms (small slack for timer jitter).
    expect(gapMs).toBeGreaterThanOrEqual(PAUSE_SECONDS * 1000 - 100);
    expect(gapMs).toBeLessThan(PAUSE_SECONDS * 1000 + 3000);

    // Same knot: the first line stays on screen above the second.
    expect(hasText(container, "The guide pauses dramatically.")).toBe(true);

    unmount();
  });
});
