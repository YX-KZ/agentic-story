// Mounted proof for the 1.11 timing-tag $var$ expansion (the
// conformance fixture only proves the engine expands the tag
// text; this proves the PLAYER acts on the expanded value).
//
// Shape is the workout-coach set: a story-computed tempo starts the
// metronome, a story-computed duration drives the passive gate that ends the
// set, and the exit knot stops the metronome. A bad computed BPM must surface
// in the Transparency Pane instead of silently doing nothing.
//
// The gate is the end-to-end check: had `$secs$` reached the timer
// unexpanded it would be read as an unknown preset and fall back to the
// default length, far past this test's timeout.

import { render, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";

// jsdom has no WebAudio; SoundPlayer.preloadBuiltins() must not sink the
// framework-init try/catch (that's where the timer/metronome managers live).
class FakeGain {
  gain = { value: 1 };
  connect() {}
}
class FakeAudioContext {
  destination = {};
  state = "running";
  currentTime = 0;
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

const TIMING_INK = `
VAR bpm = 0
VAR set_secs = 0
VAR broken_bpm = 0

-> set_one

=== set_one ===
~ bpm = 12 + 6
~ set_secs = 1
# metronome_bpm: $bpm$
# timer: $set_secs$ -> set_over
Row to the beat.

=== set_over ===
# metronome_stop
# metronome_bpm: $broken_bpm$
Set over.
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
          id: "timing_vars",
          path: "/timing_vars",
          ink_path: "/timing_vars/timing_vars.ink",
          ink_content: TIMING_INK,
          media: [],
          metadata: {
            title: "Timing Vars",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.11",
            schema_compatibility: { status: "supported", effective: "1.11" },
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
          definition: { name: "Host", personality: "A calm trainer." },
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

const metronomeMessages = () =>
  get(transparencyLogs)
    .filter((e) => e.category === "metronome")
    .map((e) => e.message);

describe("timing tags read $var$ (mounted, 1.11)", () => {
  it(
    "starts the metronome at the computed BPM, ends the set on the computed gate, warns on a bad BPM",
    { timeout: 20000 },
    async () => {
      transparencyLogs.set([]);
      const { container, unmount } = render(StoryPlayer, {
        storyId: "timing_vars",
        characterId: "host",
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(hasText(container, "Row to the beat.")()).toBe(true), {
          timeout: 10000,
        });
        await waitFor(
          () => expect(metronomeMessages()).toContain("Metronome started from Ink: 18 BPM"),
          { timeout: 5000 }
        );

        // The 1-second computed gate moves the story on by itself.
        await waitFor(() => expect(hasText(container, "Set over.")()).toBe(true), {
          timeout: 6000,
        });

        // A computed BPM of 0 is a story bug: visible, and nothing restarts.
        await waitFor(
          () =>
            expect(
              get(transparencyLogs).some(
                (e) =>
                  e.category === "metronome" &&
                  e.severity === "warning" &&
                  e.message.includes('"0" is not a positive number')
              )
            ).toBe(true),
          { timeout: 5000 }
        );
        expect(
          metronomeMessages().filter((m) => m.startsWith("Metronome started from Ink")),
        ).toEqual(["Metronome started from Ink: 18 BPM"]);
      } finally {
        unmount();
      }
    }
  );
});
