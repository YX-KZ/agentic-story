// P3.2b — mounted StoryPlayer smoke test.
//
// Renders the REAL component in jsdom with the Tauri layer mocked at the
// single choke point every bridge call funnels through (invoke/listen), and
// drives one real advance cycle: narration → pause tap → # hud_action: tag
// (HUD button in the DOM) → choice click → next knot. No LLM: the fixture
// story has no # beat:, so no completion endpoints are ever hit.

import { render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

// ── Tauri layer mocks (must precede the component import) ────────────────────

const invokeLog: string[] = [];

const FIXTURE_INK = `
-> intro

=== intro ===
# hud_action: look, Look Around, look_action
The rain hammers the tin roof.
...
A stranger waits under the awning.

* [Approach the stranger] -> meeting
* [Walk away] -> ending

=== look_action ===
~ hud_route("meeting")
-> DONE

=== meeting ===
You step closer.
...
The stranger nods once.
Nothing else happens tonight.
-> END

=== ending ===
You keep walking.
Nothing else happens tonight.
-> END
`;

const PAGED_INK = `
-> intro

=== intro ===
Coach Reyes keeps your shoulders level and asks you to breathe steadily while the last difficult seconds pass, then reminds you that careful form matters more than rushing through the finish.

+ [Done] -> ending

=== ending ===
Finished.
-> END
`;

let currentInk = FIXTURE_INK;
let restoreScrollHeight: (() => void) | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    invokeLog.push(cmd);
    switch (cmd) {
      case "get_story":
        return {
          id: "smoke",
          path: "/smoke",
          ink_path: "/smoke/smoke.ink",
          ink_content: currentInk,
          media: [],
          metadata: {
            title: "Smoke Test",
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
      // get_current_settings → null makes initAgenticStoryAPI throw inside its
      // try/catch: framework managers stay undefined (typewriter streaming, no
      // sound), which is exactly the minimal surface the smoke test wants.
      // get_clip_status → null likewise fails the (catch-wrapped) CLIP init.
      // Every other command is benign-null; unexpected ones stay visible in
      // invokeLog for debugging.
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import StoryPlayer from "./StoryPlayer.svelte";

// ── Drive helpers ────────────────────────────────────────────────────────────

function tap(container: HTMLElement): void {
  const player = container.querySelector<HTMLElement>("[data-story-player]");
  expect(player).not.toBeNull();
  player!.click();
}

/** Tap (skip streaming / advance) until `predicate` holds, or time out. */
async function tapUntil(container: HTMLElement, predicate: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  const timeline: string[] = [];
  while (!predicate()) {
    timeline.push(container.textContent ?? "");
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out tapping toward: ${what}\ntimeline:\n${timeline
          .filter((t, i) => i === 0 || t !== timeline[i - 1])
          .map((t) => JSON.stringify(t))
          .join("\n")}`
      );
    }
    tap(container);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

// ── The smoke test ───────────────────────────────────────────────────────────

describe("StoryPlayer mounted smoke test", () => {
  afterEach(() => {
    currentInk = FIXTURE_INK;
    restoreScrollHeight?.();
    restoreScrollHeight = null;
  });

  it("mounts, plays narration, renders a HUD tag, and takes a choice", { timeout: 30000 }, async () => {
    const onExit = vi.fn();
    const { container } = render(StoryPlayer, { storyId: "smoke", onExit });

    // Loading screen shows first, then the story compiles and playback starts.
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
      timeout: 5000,
    });
    expect(container.querySelector(".error-screen")).toBeNull();

    // First narration line streams in (typewriter); tap to fast-forward.
    await tapUntil(container, hasText(container, "The rain hammers the tin roof."), "first narration line");

    // The # hud_action: tag on the same segment rendered a real HUD button.
    await waitFor(() => expect(screen.getByText("Look Around")).toBeTruthy(), { timeout: 3000 });

    // Tap through the ... pause into the second segment.
    await tapUntil(container, hasText(container, "A stranger waits under the awning."), "second narration line");

    // The choice menu appears; take the first branch.
    await waitFor(
      () => expect(screen.getByText("Approach the stranger")).toBeTruthy(),
      { timeout: 3000 }
    );
    screen.getByText("Approach the stranger").click();

    // The chosen knot streams its first line and HOLDS at the mid-knot ...
    // pause (a pause directly before -> END would flip isEnd instead — the
    // engine has no content left — so the fixture keeps prose after it).
    await waitFor(() => expect(hasText(container, "You step closer.")()).toBe(true), {
      timeout: 3000,
    });

    // Tap through the rest to the end screen.
    await tapUntil(container, hasText(container, "The End"), "end screen");

    // Sanity: the mocked bridge actually served the story.
    expect(invokeLog).toContain("get_story");
  });

  it("keeps layout pages as one complete utterance", { timeout: 30000 }, async () => {
    currentInk = PAGED_INK;
    // Give the offscreen pagination probe deterministic layout in jsdom:
    // one 24px line for a glyph, then aggressive wrapping for longer text. The
    // real component still drives page holds/taps; only browser geometry is
    // substituted.
    const originalScrollHeight = Object.getOwnPropertyDescriptor(
      HTMLDivElement.prototype,
      "scrollHeight"
    );
    Object.defineProperty(HTMLDivElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLDivElement) {
        if (this.classList.contains("measure-probe")) {
          const chars = (this.textContent ?? "").length;
          return Math.max(24, chars * 5);
        }
        return 0;
      },
    });
    restoreScrollHeight = () => {
      if (originalScrollHeight) {
        Object.defineProperty(HTMLDivElement.prototype, "scrollHeight", originalScrollHeight);
      } else {
        delete (HTMLDivElement.prototype as unknown as Record<string, unknown>).scrollHeight;
      }
    };

    const { container } = render(StoryPlayer, { storyId: "paged", onExit: vi.fn() });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
      timeout: 5000,
    });

    await tapUntil(container, () => {
      return (container.textContent ?? "").includes("Done");
    }, "complete paged utterance");

    const boxText = container.querySelector(".text-box-scroll")?.textContent ?? "";
    for (const phrase of [
      "Coach Reyes keeps your shoulders level",
      "last difficult seconds pass",
      "careful form matters more than rushing through the finish",
    ]) {
      expect(boxText).toContain(phrase);
    }
    // Page seams are layout state, never transcript entries.
    expect(container.querySelectorAll(".prior-line")).toHaveLength(0);
  });
});
