// Mounted proof: a multi-file story (INCLUDE) through the real StoryPlayer.
//
// `get_story` (Rust) resolves, checks and reads the included files and hands
// them over next to the main file; the player passes them to the engine,
// which merges them. What a player must see:
//   - a story whose main file INCLUDEs a chapter plays the chapter's knot;
//   - an INCLUDE the loader refused stops the story on the error screen with
//     the reason and the line, and nothing of the story plays.
// The engine never opens a file, so the mocked `get_story` below is the whole
// input: this is the frontend half of the contract.

import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

// jsdom has no WebAudio; SoundPlayer.preloadBuiltins() must not sink the
// framework-init try/catch (mirrors pauseMarkerClear.test.ts).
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

const MAIN_INK = `VAR visits = 0
INCLUDE chapters/vault.ink

-> lobby

=== lobby ===
The lobby is in the main file.
-> vault
`;

const VAULT_INK = `VAR vault_open = true

=== vault ===
The vault is in an included file.
...
-> END
`;

const STORIES: Record<string, object> = {
  include_ok: {
    ink_content: MAIN_INK,
    includes: [{ path: "chapters/vault.ink", line: 2, content: VAULT_INK }],
  },
  // What Rust returns for `INCLUDE ../secrets/vault.ink`: a code, no file.
  include_refused: {
    ink_content: MAIN_INK.replace("chapters/vault.ink", "../secrets/vault.ink"),
    include_problems: [
      {
        code: "include-parent",
        severity: "error",
        line: 2,
        path: "../secrets/vault.ink",
        file: null,
        detail: null,
        other_line: null,
      },
    ],
  },
};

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
  invoke: vi.fn(async (cmd: string, args?: { id?: string }) => {
    switch (cmd) {
      case "get_story": {
        const id = args?.id ?? "";
        return {
          id,
          path: `/${id}`,
          ink_path: `/${id}/${id}.ink`,
          content_hash: "blake3:test",
          media: [],
          metadata: {
            title: "Include Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: null,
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
          ...STORIES[id],
        };
      }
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

const text = (container: HTMLElement) => container.textContent ?? "";

describe("multi-file story (mounted)", () => {
  it("plays a knot that lives in an included file", { timeout: 30000 }, async () => {
    const { container, unmount } = render(StoryPlayer, { storyId: "include_ok", onExit: vi.fn() });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

    await waitFor(() => expect(text(container)).toContain("The vault is in an included file."), {
      timeout: 10000,
    });
    expect(text(container)).toContain("The lobby is in the main file.");
    // The INCLUDE line is a directive, never story text.
    expect(text(container)).not.toContain("INCLUDE");

    unmount();
  });

  it("stops on the error screen when the loader refused an INCLUDE", { timeout: 30000 }, async () => {
    const { container, unmount } = render(StoryPlayer, { storyId: "include_refused", onExit: vi.fn() });

    await waitFor(
      () =>
        expect(text(container)).toContain(
          'line 2: INCLUDE ../secrets/vault.ink: ".." isn\'t allowed. An included file must be inside this story\'s folder.',
        ),
      { timeout: 10000 },
    );
    // Nothing of the story played.
    expect(text(container)).not.toContain("The lobby is in the main file.");

    unmount();
  });
});
