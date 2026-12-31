// Mounted boundary test: CHARACTERS-block slots are materialized into
// story-owned folders at load and then handled like every other character.
//
// Before 2026-11-09 an inline slot (no default:, own description) was an
// in-memory "[inline]" character: no folder, no .mv2 (all recall fell back
// to story.mv2 with no witness filter), no persisted stats, local prompt.
// Now StoryPlayer asks the backend to render each such slot into
// stories/{story}/characters/{slot}/{slot}.toml ONCE (one ensure_story_cast
// call with every inline slot), resolves them through get_character like a
// folder character, and opens one memory store per character — so two
// block slots write to two separate .mv2 files.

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
  guide:
    description: A cheerful museum guide.
    temperature: 0.5
  vendor:
    description: A street-smart shopkeeper.
  detective:
    default: detective
*/

-> start

=== start ===
# speaker: guide
# max_exchanges: 0
# beat: Welcome the visitor.

+ [Leave] -> END
`;

const STORY_DIR = "/stories/museum";
const invokes: Array<{ cmd: string; args?: Record<string, unknown> }> = [];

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
    invokes.push({ cmd, args });
    switch (cmd) {
      case "get_story":
        return {
          id: "museum",
          path: STORY_DIR,
          ink_path: `${STORY_DIR}/museum.ink`,
          ink_content: FIXTURE_INK,
          media: [],
          metadata: {
            title: "Museum",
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
      case "ensure_story_cast": {
        const slots = (args?.slots as Array<{ slot: string }>) ?? [];
        return slots.map((s) => ({
          slot: s.slot,
          outcome: "created",
          path: `${STORY_DIR}/characters/${s.slot}/${s.slot}.toml`,
        }));
      }
      case "get_character": {
        const id = args?.id as string;
        // The library detective, and the two story-cast folders the backend
        // just generated. Anything else is "not found" like the real resolver.
        if (id === "detective") {
          return {
            id,
            path: "/characters/detective",
            definition_path: "/characters/detective/detective.toml",
            definition: { name: "Detective Vale", personality: "Sharp." },
            images: [],
          };
        }
        if (id === "guide" || id === "vendor") {
          return {
            id,
            path: `${STORY_DIR}/characters/${id}`,
            definition_path: `${STORY_DIR}/characters/${id}/${id}.toml`,
            definition: { name: id, personality: "Generated." },
            images: [],
          };
        }
        throw new Error(`Character not found: ${id}`);
      }
      case "get_current_settings":
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 3,
          n_parallel: 6,
          relaunched: false,
          max_character_slots: 4,
        };
      case "open_memory_session":
        return "session-1";
      case "stream_completion": {
        const requestId = args?.requestId as string;
        const text = JSON.stringify({ dialogue: "Welcome in." });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: text, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: text,
            tokenCount: 3,
            durationMs: 20,
            timeToFirstTokenMs: 5,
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

describe("CHARACTERS-block slots become story-owned characters (mounted)", () => {
  it("materializes every inline slot in one call and opens one memory store per character", { timeout: 30000 }, async () => {
    invokes.length = 0;
    const { container, unmount } = render(StoryPlayer, {
      storyId: "museum",
      characterIds: ["", "", ""],
      onExit: vi.fn(),
    });
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 10000 });
      await waitFor(() => expect(invokes.some((i) => i.cmd === "open_memory_session")).toBe(true), {
        timeout: 10000,
      });

      // One ensure_story_cast call, carrying exactly the two block-only
      // slots (the detective has a default: and is never generated).
      const ensure = invokes.filter((i) => i.cmd === "ensure_story_cast");
      expect(ensure).toHaveLength(1);
      expect(ensure[0].args?.storyId).toBe("museum");
      const sent = ensure[0].args?.slots as Array<Record<string, unknown>>;
      expect(sent.map((s) => s.slot)).toEqual(["guide", "vendor"]);
      expect(sent[0]).toMatchObject({ description: "A cheerful museum guide.", temperature: 0.5 });

      // It ran BEFORE the slots were resolved, and the generated slots were
      // then loaded through the ordinary resolver (story-scoped lookup).
      const firstEnsure = invokes.findIndex((i) => i.cmd === "ensure_story_cast");
      const firstGet = invokes.findIndex((i) => i.cmd === "get_character");
      expect(firstEnsure).toBeLessThan(firstGet);
      const gets = invokes.filter((i) => i.cmd === "get_character").map((i) => [i.args?.id, i.args?.storyId]);
      expect(gets).toEqual(
        expect.arrayContaining([
          ["guide", "museum"],
          ["vendor", "museum"],
          ["detective", "museum"],
        ])
      );

      // Every character — the two generated ones included — gets its own
      // memory store: three distinct (id, dir) pairs, none of them "[inline]".
      const open = invokes.find((i) => i.cmd === "open_memory_session")!;
      const dirs = open.args?.characterDirs as [string, string][];
      expect(dirs.map(([id]) => id).sort()).toEqual(["detective", "guide", "vendor"]);
      expect(Object.fromEntries(dirs)).toMatchObject({
        guide: `${STORY_DIR}/characters/guide`,
        vendor: `${STORY_DIR}/characters/vendor`,
        detective: "/characters/detective",
      });
      expect(dirs.some(([, dir]) => dir.includes("[inline]"))).toBe(false);
    } finally {
      unmount();
    }
  });
});
