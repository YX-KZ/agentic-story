// Mounted interaction proof for # checkpoint: (Agentic Ink 1.7) — the
// evidence that checkpoints actually happen in play: the
// first quiescent settle at/after the tag silently writes the
// checkpoint_<slug> slot (label riding in the payload, NO visible UI), and a
// remount from that slot restores the settled screen — the chapter-select
// resume the Continue dialog and the death screen's Continue button both
// drive.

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

const CHECKPOINT_INK = `
-> chapter_one

=== chapter_one ===
# checkpoint: Chapter One
The road out of the valley begins at a rusted gate.
+ [Walk on] -> camp

=== camp ===
Night falls at the camp.
+ [Sleep] -> END
`;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();

/** In-memory slot store: save_snapshot writes land here; load_snapshot and
 *  list_saves read from it — the same contract the Rust backend keeps. */
const savedPayloads = new Map<string, string>();
const savedOrder: string[] = [];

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
          id: "checkpoint_pattern",
          path: "/checkpoint_pattern",
          ink_path: "/checkpoint_pattern/checkpoint_pattern.ink",
          ink_content: CHECKPOINT_INK,
          media: [],
          metadata: {
            title: "Checkpoint Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.7",
            schema_compatibility: { status: "supported", effective: "1.7" },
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
      case "save_snapshot": {
        const slot = String(args?.slot ?? "");
        savedPayloads.set(slot, String(args?.snapshotJson ?? ""));
        savedOrder.push(slot);
        return {
          slot,
          character_ids: [],
          created_at: new Date().toISOString(),
          playtime_seconds: 0,
          current_knot: null,
          model_name: null,
          size_bytes: 0,
          checkpoint_label: null,
        };
      }
      case "load_snapshot":
        return savedPayloads.get(String(args?.slot ?? "")) ?? null;
      case "list_saves":
        return [];
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

describe("checkpoint pattern (mounted)", () => {
  it(
    "writes checkpoint_chapter_one silently at the settle, and a remount from it restores the scene",
    { timeout: 40000 },
    async () => {
      savedPayloads.clear();
      savedOrder.length = 0;

      // ── Play: reaching the tag writes the slot with no visible UI. ──
      const first = render(StoryPlayer, {
        storyId: "checkpoint_pattern",
        onExit: vi.fn(),
      });
      try {
        await waitFor(
          () => expect(first.container.querySelector(".loading")).toBeNull(),
          { timeout: 5000 }
        );
        await waitFor(() => expect(savedOrder).toContain("checkpoint_chapter_one"), {
          timeout: 10000,
        });

        // Silent by contract: no dialog, no death screen — just the story.
        expect(first.container.querySelector('[role="dialog"]')).toBeNull();

        // The payload carries the authored label and the settled scene.
        const payload = JSON.parse(savedPayloads.get("checkpoint_chapter_one")!);
        expect(payload.checkpoint_label).toBe("Chapter One");
        expect(payload.story_id).toBe("checkpoint_pattern");
        expect(payload.save_version).toBe("1");

        // The regular autosave still runs beside it (checkpoints are a
        // separate slot family, not a replacement).
        expect(savedOrder).toContain("autosave");
      } finally {
        first.unmount();
      }

      // ── Resume: mounting from the checkpoint restores the settled screen. ──
      const second = render(StoryPlayer, {
        storyId: "checkpoint_pattern",
        resumeSlot: "checkpoint_chapter_one",
        onExit: vi.fn(),
      });
      try {
        await waitFor(
          () => expect(second.container.querySelector(".loading")).toBeNull(),
          { timeout: 5000 }
        );
        await waitFor(
          () =>
            expect(second.container.textContent).toContain(
              "The road out of the valley begins at a rusted gate."
            ),
          { timeout: 10000 }
        );
        const choices = [
          ...second.container.querySelectorAll<HTMLButtonElement>("button.choice-button"),
        ].map((b) => (b.textContent ?? "").trim());
        expect(choices.some((c) => c.includes("Walk on"))).toBe(true);
      } finally {
        second.unmount();
      }
    }
  );
});
