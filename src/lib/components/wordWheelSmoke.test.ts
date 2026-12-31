// P5b/P5c — mounted word-wheel smoke test (the storyPlayerSmoke.test.ts
// pattern).
//
// Renders the REAL StoryPlayer in jsdom with the Tauri layer mocked, flips
// the user's input method to `wheel`, and drives a conversation wait with no
// dialogue LLM: the fixture has a # beat: but no characters, so beat
// generation bails (warn) and the flow still lands on waitingForInput —
// exactly where the wheel mounts. The mocked `simple_completion` serves a
// canned wheel fill, so the P5c pipeline runs for real. Verifies: quoted
// verbatim positions render, the LLM fill realizes the authored hint and
// invents say-lines (slot-1 call -> parseWheelFill -> applyWheelFill), a
// # wheel_slot:-pinned Ink choice renders as a scene-moving segment, and
// selecting it fires the real choice (story advances).

import { render, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

// ── Tauri layer mocks (must precede the component import) ────────────────────

const FIXTURE_INK = `
/*
WHEELS:
  interrogate:
    x: Refuse, Accept
    y: Cold, Warm
    down: "I'm done talking."
    up: soften them up
*/

-> offer

=== offer ===
The broker slides a contract across the table.
-> pitch

=== pitch ===
# wheel: interrogate
# beat: The broker makes an offer.

* [Take the stairs down # wheel_slot: down_left]
    -> stairs

=== stairs ===
You take the stairs down into the dark.
-> END
`;

// Canned slot-1 wheel fill: realizes the authored "up" hint and invents two
// more lines (both targets the StoryPlayer effect requested).
const CANNED_FILL = JSON.stringify({
  fill: [
    { position: "up", text: "Hey, easy. I'm listening.", sentiment: "agree" },
    { position: "right", text: "Deal.", sentiment: "agree" },
    { position: "left", text: "Not a chance.", sentiment: "disagree" },
  ],
  choices: [],
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    switch (cmd) {
      case "get_story":
        return {
          id: "wheelsmoke",
          path: "/wheelsmoke",
          ink_path: "/wheelsmoke/wheelsmoke.ink",
          ink_content: FIXTURE_INK,
          media: [],
          metadata: {
            title: "Wheel Smoke Test",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: "1.2",
            schema_compatibility: { status: "supported", effective: "1.2" },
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
      case "simple_completion":
        return CANNED_FILL;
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
import { userInputMethod } from "$lib/uiSettings";

// ── Drive helpers (storyPlayerSmoke pattern) ─────────────────────────────────

function tap(container: HTMLElement): void {
  const player = container.querySelector<HTMLElement>("[data-story-player]");
  expect(player).not.toBeNull();
  player!.click();
}

async function tapUntil(
  container: HTMLElement,
  predicate: () => boolean,
  what: string
): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out tapping toward: ${what}\nlast: ${JSON.stringify(container.textContent)}`);
    }
    tap(container);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

afterEach(() => {
  userInputMethod.set("text");
});

// ── The smoke test ───────────────────────────────────────────────────────────

describe("WordWheel mounted smoke test", () => {
  it(
    "mounts the wheel at input time, applies the LLM fill, and fires a pinned-choice segment",
    { timeout: 30000 },
    async () => {
      userInputMethod.set("wheel");
      const { container } = render(StoryPlayer, { storyId: "wheelsmoke" });

      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), {
        timeout: 5000,
      });
      expect(container.querySelector(".error-screen")).toBeNull();

      // Stream the narration, then tap into the beat knot. The beat's
      // generation bails (no character loaded — warns), and the flow still
      // lands on waitingForInput, where the wheel mounts.
      await tapUntil(container, hasText(container, "slides a contract"), "narration line");
      await tapUntil(
        container,
        () => container.querySelector(".word-wheel") !== null,
        "word wheel mount"
      );

      // Quoted verbatim position renders as a say segment immediately…
      const quoted = container.querySelector(`[aria-label="I'm done talking."]`);
      expect(quoted).not.toBeNull();
      expect(quoted!.classList.contains("kind-say")).toBe(true);

      // …and the LLM fill lands (canned simple_completion): the authored
      // hint realizes in place and invented lines appear (P5c end-to-end:
      // build prompt -> slot-1 call -> parse -> applyWheelFill).
      await waitFor(
        () =>
          expect(
            container.querySelector('[aria-label="Hey, easy. I\'m listening."]')
          ).not.toBeNull(),
        { timeout: 5000 }
      );
      const invented = container.querySelector('[aria-label="Deal."]');
      expect(invented).not.toBeNull();
      expect(invented!.classList.contains("kind-say")).toBe(true);

      // …and the # wheel_slot:-pinned Ink choice is a scene-moving segment.
      const pinned = container.querySelector('[aria-label="Take the stairs down"]');
      expect(pinned).not.toBeNull();
      expect(pinned!.classList.contains("kind-choice")).toBe(true);

      // P5d: the label is WRAPPED, not truncated. The aria-label carries the
      // full 20-char line (the old shortLabel() cut at 16), and the drawn text
      // is one <text> of <tspan> lines rather than a single truncated run.
      expect(pinned!.getAttribute("aria-label")).toBe("Take the stairs down");

      // First click expands the collapsed wheel; second confirms the segment.
      (pinned as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));

      // P5d layering: opening puts `.wheel-open` on the player,
      // which is what fades the HUD tier out of the wheel's way, and raises a
      // scrim so nothing behind it competes for attention.
      await waitFor(() => {
        expect(container.querySelector(".story-player.wheel-open")).not.toBeNull();
        expect(container.querySelector(".wheel-scrim")).not.toBeNull();
      });

      const labelText = container.querySelector(".segment-label");
      expect(labelText).not.toBeNull();
      expect(labelText!.querySelectorAll("tspan").length).toBeGreaterThanOrEqual(1);

      (pinned as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));

      // The real Ink choice fired: the story advanced to the target knot.
      await waitFor(() => expect(hasText(container, "stairs down into the dark")()).toBe(true), {
        timeout: 5000,
      });
      // …and the wheel dismounts with the input wait. Not instant: the end
      // state is applied only after the final line's reveal completes (the
      // shutdown must never cut off in-flight streaming), so poll for it.
      await waitFor(() => expect(container.querySelector(".word-wheel")).toBeNull(), {
        timeout: 5000,
      });
      // …taking the scrim and the HUD-suppression class with it. An unmount
      // mid-open must never strand `.wheel-open` and leave the HUD tier
      // permanently faded (WordWheel's effect teardown reports open=false).
      expect(container.querySelector(".wheel-scrim")).toBeNull();
      expect(container.querySelector(".story-player.wheel-open")).toBeNull();
    }
  );
});
