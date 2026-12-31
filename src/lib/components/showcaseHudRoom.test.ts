// Mounted proof for the showcase HUD Room (stories/_showcase/wings/hud.ink),
// played from the SHIPPED story: the real _showcase.ink and its wings, with
// only the opening divert pointed at the room (the pattern of the showcase
// case in saveRoundTrip.test.ts). Regenerated every run, so it tracks the
// room as it changes.
//
// The room is a loop whose way out is a HUD button. It pins the lesson the
// room teaches:
//   - Count a Lap (action knot ending in -> DONE) STAYS: the toast shows, the
//     VAR change is kept, the player is still in the loop with its buttons;
//   - Leave the Track (~ hud_route + -> DONE) and Finish Line (direct -> knot)
//     both LEAVE the loop;
//   - every way out runs # hud_clear: true, so no button follows the visitor
//     back to the hub.
// The structure (door, loop, endings) is pinned headless in showcase.test.ts.

import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import { readStory } from "$lib/conformance/walk";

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

// The showcase is a multi-file story: the main file plus its wings. The
// opening divert is in the main file; the room is in a wing.
const showcase = readStory("_showcase");
const ROOM_INK = showcase.source.replace(/^-> start$/m, "-> hud_room");

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
function emitEvent(name: string, payload: unknown) {
  for (const cb of eventListeners.get(name) ?? []) cb({ payload });
}

/** Every generation request. The room is static prose: there should be none. */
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
          id: "_showcase",
          path: "/_showcase",
          ink_path: "/_showcase/_showcase.ink",
          ink_content: ROOM_INK,
          includes: showcase.includes.files,
          media: [],
          metadata: {
            title: "The Ink Gallery",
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
      case "get_character": {
        const id = String(args?.id ?? "guide");
        return {
          id,
          path: `/characters/${id}`,
          definition_path: `/characters/${id}/${id}.toml`,
          definition: { name: id, personality: "Friendly." },
          images: [],
        };
      }
      case "get_current_settings":
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 4,
          n_parallel: 7,
          relaunched: false,
          max_character_slots: 4,
        };
      case "stream_completion": {
        const requestId = args?.requestId as string;
        streamCalls.push(String(args?.prompt ?? ""));
        const reply = JSON.stringify({ dialogue: "A line." });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 3,
            durationMs: 20,
            timeToFirstTokenMs: 5,
          });
        }, 20);
        return null;
      }
      case "story_stat_load_all":
        return { times_played: 1, times_died: 0, times_completed: 0, first_played: null, last_played: null };
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

function hudIds(c: HTMLElement): string[] {
  return [...c.querySelectorAll("button[data-hud-id]")].map((b) => b.getAttribute("data-hud-id")!);
}
function choiceLabels(c: HTMLElement): string[] {
  return [...c.querySelectorAll("button.choice-button")].map((b) => norm(b.textContent));
}
function storyText(c: HTMLElement): string {
  return norm(c.querySelector(".text-box-scroll")?.textContent);
}

/** Tap the story area (past `...` pauses and the typewriter) until `label` is a choice. */
async function tapUntilChoice(c: HTMLElement, label: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!choiceLabels(c).includes(label)) {
    if (Date.now() > deadline) {
      throw new Error(`no choice "${label}"; choices ${JSON.stringify(choiceLabels(c))}; text "${storyText(c)}"`);
    }
    c.querySelector<HTMLElement>("[data-story-player]")!.click();
    await sleep(200);
  }
  await sleep(150);
}

function clickChoice(c: HTMLElement, label: string): void {
  const button = [...c.querySelectorAll<HTMLButtonElement>("button.choice-button")].find(
    (b) => norm(b.textContent) === label,
  );
  if (!button) throw new Error(`choice "${label}" not on screen: ${JSON.stringify(choiceLabels(c))}`);
  button.click();
}

function press(c: HTMLElement, id: string): void {
  const button = c.querySelector<HTMLButtonElement>(`button[data-hud-id="${id}"]`);
  if (!button) throw new Error(`HUD button "${id}" not on screen: ${JSON.stringify(hudIds(c))}`);
  button.click();
}

const ALL_BUTTONS = ["tally", "leave", "finish"];

describe("showcase HUD Room (mounted, shipped story)", () => {
  it(
    "Count a Lap stays and keeps the VAR; Leave the Track and Finish Line leave the loop; no button reaches the hub",
    { timeout: 60000 },
    async () => {
      expect(showcase.includes.problems).toEqual([]);
      expect(ROOM_INK).toMatch(/^-> hud_room$/m);

      const { container: c, unmount } = render(StoryPlayer, {
        storyId: "_showcase",
        characterIds: ["guide", "aria_vale_base", "sarah_baker_base", "reyes_mendez_coach"],
        onExit: vi.fn(),
      });
      try {
        await waitFor(() => expect(c.querySelector(".loading")).toBeNull(), { timeout: 10000 });
        expect(c.querySelector(".error-screen")).toBeNull();
        await waitFor(() => expect(hudIds(c)).toEqual(ALL_BUTTONS), { timeout: 10000 });
        await tapUntilChoice(c, "Keep going");
        expect(storyText(c)).toContain("Laps counted: 0.");

        // 1. Count a Lap — STAYS. The toast reads the new count, the loop's
        //    choices and all three buttons are still there.
        press(c, "tally");
        await waitFor(
          () => expect([...c.querySelectorAll(".hud-toast")].map((t) => norm(t.textContent))).toContain(
            "Lap counted. That makes 1.",
          ),
          { timeout: 5000 },
        );
        await sleep(300);
        expect(choiceLabels(c)).toEqual(["Keep going", "Back to the hub"]);
        expect(hudIds(c)).toEqual(ALL_BUTTONS);
        // The VAR change was kept: the next lap prints it.
        clickChoice(c, "Keep going");
        await tapUntilChoice(c, "Keep going");
        expect(storyText(c)).toContain("Laps counted: 1.");
        expect(hudIds(c)).toEqual(ALL_BUTTONS);

        // 2. Leave the Track — hud_route, then -> DONE: LEAVES the loop, and
        //    the exit knot's # hud_clear removes the buttons.
        press(c, "leave");
        await waitFor(() => expect(storyText(c)).toContain("You step off the track after 1 lap."), {
          timeout: 8000,
        });
        await tapUntilChoice(c, "Back on the track");
        expect(choiceLabels(c)).not.toContain("Keep going");
        expect(hudIds(c)).toEqual([]);

        // Back in: the door declares the buttons again and resets the count.
        clickChoice(c, "Back on the track");
        await waitFor(() => expect(hudIds(c)).toEqual(ALL_BUTTONS), { timeout: 8000 });
        await tapUntilChoice(c, "Keep going");
        expect(storyText(c)).toContain("Laps counted: 0.");

        // 3. Finish Line — the direct -> knot form: LEAVES the loop too.
        press(c, "finish");
        await waitFor(() => expect(storyText(c)).toContain("You sprint over the finish line after 0 laps."), {
          timeout: 8000,
        });
        await tapUntilChoice(c, "Back to the hub");
        expect(choiceLabels(c)).not.toContain("Keep going");
        expect(hudIds(c)).toEqual([]);

        // Back at the hub: no HUD button followed the visitor.
        clickChoice(c, "Back to the hub");
        await tapUntilChoice(c, "HUD Room - Buttons That Stay or Leave");
        expect(storyText(c)).toContain("wings.");
        expect(hudIds(c)).toEqual([]);

        // The room's plain choice exit clears them too.
        clickChoice(c, "HUD Room - Buttons That Stay or Leave");
        await waitFor(() => expect(hudIds(c)).toEqual(ALL_BUTTONS), { timeout: 8000 });
        await tapUntilChoice(c, "Back to the hub");
        clickChoice(c, "Back to the hub");
        await tapUntilChoice(c, "HUD Room - Buttons That Stay or Leave");
        expect(hudIds(c)).toEqual([]);

        // Static prose throughout: the room never asked for a generation.
        expect(streamCalls).toEqual([]);
      } finally {
        unmount();
      }
    },
  );
});
