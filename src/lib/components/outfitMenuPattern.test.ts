// Mounted interaction proof for # outfit_menu: (Agentic Ink 1.6) — the
// evidence that the menu is actually PLAYER-reachable:
// the SelectionList dialog mounts, keyboard and touch both drive a pick,
// the pick lands in the <slot>_request_* VARs WITHOUT applying, the authored
// confirmation beat speaks the expanded label/desc, and the
// `# outfit: $<slot>_request_outfit$` commit resolves via the exact-id fast
// path with NO LLM selector call. Also locks the mandatory-pick contract:
// Escape does not dismiss, and the story does not advance under the dialog.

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

const MENU_INK = `
/*
CHARACTERS:
  dresser:
    description: A wardrobe attendant.
    default: dresser
*/

-> intro

=== intro ===
# speaker: dresser
# max_exchanges: 0
# beat: Offer to open the wardrobe.
...
+ [Open the wardrobe] -> open_menu

=== open_menu ===
# outfit_menu: Pick a look
# outfit_menu_for: dresser
-> confirm

=== confirm ===
# speaker: dresser
# max_exchanges: 0
# beat: Hold it up to the light — this is the $dresser_request_label$, $dresser_request_desc$. Ask if they want it.
...
+ [Wear it] -> commit
+ [Never mind] -> declined

=== commit ===
# speaker: dresser
# outfit: $dresser_request_outfit$
# max_exchanges: 0
# beat: Show off the $dresser_request_label$ with a spin.
...
+ [Done] -> END

=== declined ===
The outfit goes back on the rack, nothing changes.
-> END
`;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
const streamPrompts: string[] = [];
let outfitSelectorCalls = 0;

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
          id: "outfit_menu_pattern",
          path: "/outfit_menu_pattern",
          ink_path: "/outfit_menu_pattern/outfit_menu_pattern.ink",
          ink_content: MENU_INK,
          media: [],
          metadata: {
            title: "Outfit Menu Pattern",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.6",
            schema_compatibility: { status: "supported", effective: "1.6" },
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
          id: "dresser",
          path: "/characters/dresser",
          definition_path: "/characters/dresser/dresser.toml",
          definition: {
            name: "Wren",
            personality: "A wardrobe attendant.",
            outfit: {
              items: [
                {
                  id: "gown",
                  label: "Evening gown",
                  prompt: "floor-length silk gown under warm light",
                  fits: "formal events, galas, dressed up",
                },
                {
                  id: "raincoat",
                  label: "Storm raincoat",
                  prompt: "bright yellow raincoat, hood up",
                  fits: "rain, storms, bad weather",
                },
              ],
            },
          },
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
        if (String(args?.systemPrompt ?? "").includes("select character outfits")) {
          outfitSelectorCalls++;
          return "gown";
        }
        return "ok";
      case "stream_completion": {
        const requestId = args?.requestId as string;
        const prompt = String(args?.prompt ?? "");
        streamPrompts.push(prompt);
        const reply = prompt.includes("Hold it up to the light")
          ? JSON.stringify({ dialogue: "This one? Say the word and it is yours." })
          : prompt.includes("with a spin")
            ? JSON.stringify({ dialogue: "There — a perfect fit." })
            : JSON.stringify({ dialogue: "Shall we open the wardrobe?" });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 8,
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

const findChoice = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button.choice-button")].find(
    (b) => (b.textContent ?? "").includes(label)
  );

/** Tap through any `...` pause until the labeled choice is on screen, then click it. */
async function clickChoice(container: HTMLElement, label: string): Promise<void> {
  for (let i = 0; i < 40 && !findChoice(container, label); i++) {
    container.querySelector<HTMLElement>("[data-story-player]")?.click();
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const btn = findChoice(container, label);
  expect(btn, `choice "${label}"`).toBeDefined();
  await fireEvent.click(btn!);
}

function menuDialog(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
}

describe("outfit menu pattern (mounted)", () => {
  it(
    "keyboard: dialog opens, Escape can't dismiss, ArrowDown+Enter picks, commit is LLM-free",
    { timeout: 40000 },
    async () => {
      streamPrompts.length = 0;
      outfitSelectorCalls = 0;
      const { container, unmount } = render(StoryPlayer, {
        storyId: "outfit_menu_pattern",
        characterId: "dresser",
        onExit: vi.fn(),
      });

      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await clickChoice(container, "Open the wardrobe");

        // The SelectionList dialog mounts with one row per outfit.
        await waitFor(() => expect(menuDialog(container)).not.toBeNull(), { timeout: 10000 });
        const rows = container.querySelectorAll("button.selection-row");
        expect(rows.length).toBe(2);
        expect(rows[0].textContent).toContain("Evening gown");
        expect(rows[1].textContent).toContain("Storm raincoat");
        // fits text is the row description.
        expect(rows[1].textContent).toContain("rain, storms, bad weather");

        // Mandatory pick: Escape does not dismiss.
        await fireEvent.keyDown(window, { key: "Escape" });
        expect(menuDialog(container)).not.toBeNull();

        // ArrowDown highlights row 2; Enter commits it. The story was parked
        // the whole time — no story advance happened under the dialog.
        await fireEvent.keyDown(window, { key: "ArrowDown" });
        await fireEvent.keyDown(window, { key: "Enter" });
        await waitFor(() => expect(menuDialog(container)).toBeNull(), { timeout: 5000 });

        // The confirmation beat speaks the expanded label + desc (VARs read
        // in the NEXT knot, so the values are the fresh pick).
        await waitFor(
          () =>
            expect(streamPrompts.some((p) => p.includes("Hold it up to the light"))).toBe(true),
          { timeout: 10000 }
        );
        const confirmPrompt = streamPrompts.find((p) => p.includes("Hold it up to the light"))!;
        expect(confirmPrompt).toContain("Storm raincoat");
        expect(confirmPrompt).toContain("rain, storms, bad weather");

        // Menu never applies: no Current-visual-state block yet.
        expect(confirmPrompt).not.toContain("bright yellow raincoat, hood up");

        // Commit via # outfit: $dresser_request_outfit$ — the exact-id fast
        // path resolves it deterministically with NO selector LLM call.
        await clickChoice(container, "Wear it");
        await waitFor(
          () => expect(streamPrompts.some((p) => p.includes("with a spin"))).toBe(true),
          { timeout: 10000 }
        );
        expect(outfitSelectorCalls).toBe(0);

        // Now the outfit IS applied: the commit beat's prompt carries the
        // outfit's visual prompt as the current visual state.
        const commitPrompt = streamPrompts.find((p) => p.includes("with a spin"))!;
        expect(commitPrompt).toContain("bright yellow raincoat, hood up");
      } finally {
        unmount();
      }
    }
  );

  it(
    "touch: first tap highlights, second tap commits; the decline path applies nothing",
    { timeout: 40000 },
    async () => {
      streamPrompts.length = 0;
      outfitSelectorCalls = 0;
      const { container, unmount } = render(StoryPlayer, {
        storyId: "outfit_menu_pattern",
        characterId: "dresser",
        onExit: vi.fn(),
      });

      try {
        await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
          timeout: 5000,
        });
        await clickChoice(container, "Open the wardrobe");
        await waitFor(() => expect(menuDialog(container)).not.toBeNull(), { timeout: 10000 });

        const rows = container.querySelectorAll<HTMLButtonElement>("button.selection-row");
        // First touch tap on a non-highlighted row only highlights it…
        await fireEvent.pointerUp(rows[1], { pointerType: "touch" });
        expect(menuDialog(container)).not.toBeNull();
        expect(rows[1].classList.contains("highlighted")).toBe(true);
        // …the second tap on the highlighted row commits.
        await fireEvent.pointerUp(rows[1], { pointerType: "touch" });
        await waitFor(() => expect(menuDialog(container)).toBeNull(), { timeout: 5000 });

        // Decline on the confirmation page — the authored cancel path.
        await clickChoice(container, "Never mind");
        await waitFor(
          () =>
            expect((container.textContent ?? "").includes("nothing changes")).toBe(true),
          { timeout: 10000 }
        );
        // Nothing was applied and no selector ran at any point.
        expect(outfitSelectorCalls).toBe(0);
      } finally {
        unmount();
      }
    }
  );
});
