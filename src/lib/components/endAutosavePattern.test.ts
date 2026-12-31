// Mounted regression for the finished-game autosave bug (SAVE-END-1):
// a story reaching END must DELETE its autosave and never write one at the
// END settle — so the launcher's "Continue?" gate (any non-empty listing)
// stays truthful. And a LEGACY finished-game autosave (written before the
// fix; three existed in the wild) must self-heal on its one resumed mount:
// the END shutdown deletes it WITHOUT re-crediting record_story_completion.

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

const END_INK = `
-> room

=== room ===
A quiet room with one door.
+ [Leave] -> outro

=== outro ===
The door closes behind you.
-> END
`;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();

/** Ordered invoke log (save_snapshot entries carry their slot). */
const opLog: string[] = [];
/** Per-test: what load_snapshot returns for the autosave slot. */
let autosavePayload: string | null = null;

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: Listener) => {
    if (!eventListeners.has(name)) eventListeners.set(name, new Set());
    eventListeners.get(name)!.add(cb);
    return () => eventListeners.get(name)!.delete(cb);
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    opLog.push(cmd === "save_snapshot" ? `save_snapshot:${String(args?.slot ?? "")}` : cmd);
    switch (cmd) {
      case "get_story":
        return {
          id: "end_autosave_pattern",
          path: "/end_autosave_pattern",
          ink_path: "/end_autosave_pattern/end_autosave_pattern.ink",
          ink_content: END_INK,
          media: [],
          metadata: {
            title: "End Autosave Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.0",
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
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 1,
          n_parallel: 4,
          relaunched: false,
          max_character_slots: 4,
        };
      case "save_snapshot":
        return {
          slot: String(args?.slot ?? ""),
          character_ids: [],
          created_at: new Date().toISOString(),
          playtime_seconds: 0,
          current_knot: null,
          model_name: null,
          size_bytes: 0,
          checkpoint_label: null,
        };
      case "load_snapshot":
        return autosavePayload;
      case "list_saves":
        return [];
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";
import { InkEngine } from "$lib/inkEngine";

const findChoice = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button.choice-button")].find(
    (b) => (b.textContent ?? "").includes(label)
  );

async function clickChoice(container: HTMLElement, label: string): Promise<void> {
  for (let i = 0; i < 40 && !findChoice(container, label); i++) {
    container.querySelector<HTMLElement>("[data-story-player]")?.click();
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const btn = findChoice(container, label);
  expect(btn, `choice "${label}"`).toBeDefined();
  await fireEvent.click(btn!);
}

/** Serialize the story's END position — a byte-honest legacy finished-game
 *  autosave, the shape the pre-fix builds left on disk. */
async function buildEndStateSnapshot(): Promise<string> {
  const engine = new InkEngine();
  expect(engine.loadFromSource(END_INK)).toBe(true);
  for (let i = 0; i < 20 && !engine.isAtEnd(); i++) {
    const content = await engine.continueAsync();
    if (!content.canContinue && content.choices.length > 0) engine.choose(0);
    if (content.isEnd) break;
  }
  expect(engine.isAtEnd()).toBe(true);
  return JSON.stringify({
    save_version: "1",
    created_at: "2026-09-01T12:00:00Z",
    playtime_seconds: 60,
    story_id: "end_autosave_pattern",
    character_selections: {},
    primary_character_id: null,
    current_knot: "outro",
    ink_state: engine.getState(),
    conversation_history: [],
    timers: [],
    media: { current_path: null, persistent: false },
    conversation: null,
    presentation: null,
    memory_session_id: null,
    engine_info: { model_name: null, n_parallel: null, per_slot_ctx: null },
  });
}

describe("end-of-story autosave (mounted)", () => {
  it(
    "finishing a story deletes the autosave, writes none at END, credits once",
    { timeout: 40000 },
    async () => {
      opLog.length = 0;
      autosavePayload = null;
      const { container, unmount } = render(StoryPlayer, {
        storyId: "end_autosave_pattern",
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await clickChoice(container, "Leave");
        await waitFor(() => expect(container.textContent).toContain("The End"), {
          timeout: 10000,
        });
        // Let fire-and-forget settle-path writes land before asserting.
        await new Promise((resolve) => setTimeout(resolve, 400));

        // Completion credited exactly once, autosave deleted, and nothing
        // wrote an autosave AT or AFTER the END settle (the deletion marks
        // the END shutdown in the log).
        expect(opLog.filter((op) => op === "record_story_completion")).toHaveLength(1);
        // The stats.yaml completion bump (launcher "completed" badge) fires
        // exactly once beside the model credit — and no death record.
        expect(opLog.filter((op) => op === "story_stat_record_completion")).toHaveLength(1);
        expect(opLog).not.toContain("story_stat_record_death");
        const deleteAt = opLog.indexOf("delete_save");
        expect(deleteAt).toBeGreaterThanOrEqual(0);
        expect(opLog.filter((op) => op === "delete_save")).toHaveLength(1);
        expect(opLog.slice(deleteAt)).not.toContain("save_snapshot:autosave");
        const creditAt = opLog.indexOf("record_story_completion");
        expect(opLog.slice(creditAt)).not.toContain("save_snapshot:autosave");
      } finally {
        unmount();
      }
    }
  );

  it(
    "a legacy END-state autosave self-heals on resume: deleted, never re-credited",
    { timeout: 40000 },
    async () => {
      opLog.length = 0;
      autosavePayload = await buildEndStateSnapshot();
      const { container, unmount } = render(StoryPlayer, {
        storyId: "end_autosave_pattern",
        resumeSlot: "autosave",
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        // The restored position IS the end — the end screen shows...
        await waitFor(() => expect(container.textContent).toContain("The End"), {
          timeout: 10000,
        });
        await new Promise((resolve) => setTimeout(resolve, 400));

        // ...the stale file is cleaned up (next launch won't prompt)...
        expect(opLog.filter((op) => op === "delete_save")).toHaveLength(1);
        // ...and this mount played nothing: no double completion credit, no
        // fresh autosave of the END state.
        expect(opLog).not.toContain("record_story_completion");
        expect(opLog).not.toContain("story_stat_record_completion");
        expect(opLog).not.toContain("save_snapshot:autosave");
      } finally {
        unmount();
      }
    }
  );
});
