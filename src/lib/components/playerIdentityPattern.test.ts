// Mounted interaction proof for the player-identity surface (I2+I3, the
// "a fixture is not an interaction proof" rule).
//
// Drives the real StoryPlayer through the real pipeline and pins the
// default-known contract:
//
//   1. Characters know the settings sheet BY DEFAULT — a story that
//      declares nothing greets the player as "James (he/him)". (Lazy
//      authoring must not produce a who-are-you moment every session.)
//   2. A story `# input_var: _player_name` capture overrides the sheet
//      from the same turn on (story cast > sheet).
//   3. A story that declares `_player_unknown = "all"` gets the anonymous
//      line — the sheet name never reaches the prompt — while the sheet
//      pronouns still inject (a name can be a secret; pronouns are not).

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

// Default story: declares NOTHING about identity except the capture target.
const DEFAULT_INK = `
/*
CHARACTERS:
  guide:
    description: A steady guide.
    default: guide
*/

VAR _player_name = ""

-> talk

=== talk ===
# speaker: guide
# max_exchanges: 12
# show_choices: always
# input_var: _player_name
# beat: Ask who they are.

+ [Finish] -> END
`;

// Denial story: the author says nobody here knows the player.
const UNKNOWN_INK = `
/*
CHARACTERS:
  guide:
    description: A steady guide.
    default: guide
*/

VAR _player_unknown = "all"

-> talk

=== talk ===
# speaker: guide
# max_exchanges: 12
# show_choices: always
# beat: Greet the stranger.

+ [Finish] -> END
`;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
const streamPrompts: string[] = [];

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
        const storyId = String(args?.id ?? "player_identity_default");
        return {
          id: storyId,
          path: `/${storyId}`,
          ink_path: `/${storyId}/${storyId}.ink`,
          ink_content: storyId === "player_identity_unknown" ? UNKNOWN_INK : DEFAULT_INK,
          media: [],
          metadata: {
            title: "Player Identity Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.3",
            schema_compatibility: { status: "supported", effective: "1.3" },
            tags: [],
            estimated_minutes: null,
            compatible_characters: [],
            content_warnings: [],
            direction: "Quiet.",
            game_engine: null,
            llm_url: null,
            llm_sha256: null,
          },
        };
      }
      case "get_character":
        return {
          id: "guide",
          path: "/characters/guide",
          definition_path: "/characters/guide/guide.toml",
          definition: { name: "Guide", personality: "A steady guide." },
          images: [],
        };
      case "get_current_settings":
        // The sheet the tests pin: known by default, denied by story opt-out.
        return {
          llm: { predictive_generation: false },
          ui: undefined,
          player: { name: "James", pronouns: "he/him" },
        };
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
      case "stream_completion": {
        const requestId = args?.requestId as string;
        streamPrompts.push(String(args?.prompt ?? ""));
        const reply = JSON.stringify({ dialogue: "Mm." });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 4,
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

async function typeAndSend(container: HTMLElement, text: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input.text-input");
  expect(input).not.toBeNull();
  await fireEvent.input(input!, { target: { value: text } });
  const send = container.querySelector<HTMLButtonElement>("button.send-button");
  expect(send).not.toBeNull();
  await waitFor(() => expect(send!.disabled).toBe(false), { timeout: 3000 });
  await fireEvent.click(send!);
}

describe("player identity (mounted)", () => {
  it(
    "greets by the sheet by default; # input_var: _player_name overrides same turn",
    { timeout: 40000 },
    async () => {
      streamPrompts.length = 0;
      const { container, unmount } = render(StoryPlayer, {
        storyId: "player_identity_default",
        characterId: "guide",
        onExit: vi.fn(),
      });

      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await waitFor(() => expect(streamPrompts.length).toBeGreaterThan(0), {
          timeout: 10000,
        });
        await waitFor(
          () => expect(container.querySelector("input.text-input")).not.toBeNull(),
          { timeout: 10000 }
        );

        // Default-known: the sheet reaches the very first prompt.
        const opening = streamPrompts[0];
        expect(opening).toContain("👤 The player: James (he/him)");
        expect(opening).not.toContain("name unknown to you");

        // The story collects its own casting; the VAR outranks the sheet.
        await typeAndSend(container, "Nova");
        await waitFor(
          () => expect(streamPrompts.some((p) => p.includes('🧑 Player: "Nova"'))).toBe(true),
          { timeout: 10000 }
        );

        const reply = streamPrompts.find((p) => p.includes('🧑 Player: "Nova"'))!;
        expect(reply).toContain("👤 The player: Nova (he/him)");
      } finally {
        unmount();
      }
    }
  );

  it(
    "a story that declares _player_unknown gets the anonymous line, pronouns intact",
    { timeout: 40000 },
    async () => {
      streamPrompts.length = 0;
      const { container, unmount } = render(StoryPlayer, {
        storyId: "player_identity_unknown",
        characterId: "guide",
        onExit: vi.fn(),
      });

      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await waitFor(() => expect(streamPrompts.length).toBeGreaterThan(0), {
          timeout: 10000,
        });

        const opening = streamPrompts[0];
        expect(opening).toContain("👤 The player: name unknown to you");
        expect(opening).toContain("(he/him)");
        expect(opening).not.toContain("James");
      } finally {
        unmount();
      }
    }
  );
});
