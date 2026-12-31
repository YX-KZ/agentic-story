// Mounted: the app's one controller navigator reaches the HUD action buttons
// from the choices and during a click-to-continue pause, and A fires the lit
// one.
//
// Real StoryPlayer in jsdom (wordWheelSmoke pattern) with a fake standard-
// mapping gamepad behind navigator.getGamepads, and the shared jsdom layout
// stub (elements stack in DOM order — the HUD rail renders before the text
// layer, so it sits ABOVE the choices). Pins the play-root behavior: the
// first D-pad press lands on the first choice (data-pad-default), the HUD is
// a spatial neighbour, A on a lit button clicks it, A with nothing lit
// advances the story.

import { render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FIXTURE_INK = `
-> crossroads

=== crossroads ===
# hud_action: shout, Shout, -> shouted
The wind picks up.
...
You stand at the crossroads.
* [Go left]
    -> went_left
* [Go right]
    -> went_right

=== went_left ===
You went left.
-> END

=== went_right ===
You went right.
-> END

=== shouted ===
You shout into the night.
-> END
`;

// A QTE: the D-pad must reach QteManager.handleInput (raw claim while a QTE
// runs), not the HUD/choices beneath.
const QTE_INK = `
-> start

=== start ===
# hud_action: shout, Shout, -> shouted
The blade swings at your head.
~ qte_prompt("U", 8, "hit")
-> check

=== check ===
{ qte_success:
    -> dodged
}
-> hit

=== dodged ===
You duck under the blade.
-> END

=== hit ===
The blade catches you.
-> END

=== shouted ===
You shout into the night.
-> END
`;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: { id?: string }) => {
    // Framework systems (timer/QTE) init from settings; defaults suffice.
    if (cmd === "get_current_settings") return {};
    // The Save/Load dialog lists slots on open; the real command always
    // returns an array, never the catch-all null below.
    if (cmd === "list_saves") return [];
    if (cmd === "get_story") {
      const qte = args?.id === "qtepad";
      return {
        id: qte ? "qtepad" : "hudpad",
        path: qte ? "/qtepad" : "/hudpad",
        ink_path: qte ? "/qtepad/qtepad.ink" : "/hudpad/hudpad.ink",
        ink_content: qte ? QTE_INK : FIXTURE_INK,
        media: [],
        metadata: {
          title: "HUD Pad Test",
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
    }
    return null;
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import StoryPlayer from "./StoryPlayer.svelte";
import { stubLayout } from "$lib/input/testLayout";

// ── Fake gamepad (standard mapping) ──────────────────────────────────────────

const BTN_A = 0;
const BTN_B = 1;
const BTN_MENU = 9;
const BTN_VIEW = 8;
const DPAD_UP = 12;
const DPAD_DOWN = 13;
const pressed = new Set<number>();
const pad = {
  get buttons() {
    return Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.has(i), value: pressed.has(i) ? 1 : 0 }));
  },
  axes: [0, 0, 0, 0],
};
const originalGetGamepads = (navigator as Navigator & { getGamepads?: unknown }).getGamepads;

beforeEach(() => {
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [pad] });
  stubLayout();
});
afterEach(() => {
  vi.restoreAllMocks();
  pressed.clear();
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: originalGetGamepads });
});

// A press lasts one polled frame down and one up, counted in frames and not
// milliseconds: on a busy machine a release timer can run after the hold-repeat
// delay, and one press moves the focus twice.
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

async function press(button: number): Promise<void> {
  pressed.add(button);
  await frame();
  pressed.delete(button);
  await frame();
}

async function tapUntil(container: HTMLElement, predicate: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out tapping toward: ${what}`);
    container.querySelector<HTMLElement>("[data-story-player]")!.click();
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe("D-pad from the choices to the HUD", () => {
  it("lands on the first choice, steps up to the HUD, and A fires its action", { timeout: 30000 }, async () => {
    const { container } = render(StoryPlayer, { storyId: "hudpad" });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

    await tapUntil(container, () => container.querySelectorAll(".choice-button").length === 2, "choices");
    const hud = container.querySelector<HTMLElement>('.hud-rail .hud-btn[data-hud-id="shout"]');
    expect(hud).not.toBeNull();

    // First press lights the first choice (the play root's default landing);
    // the HUD sits above the choices, so UP reaches it.
    await press(DPAD_DOWN);
    await waitFor(() => expect(container.querySelectorAll(".choice-button")[0].classList.contains("pad-focus")).toBe(true));
    await press(DPAD_UP);
    await waitFor(() => expect(hud!.classList.contains("pad-focus")).toBe(true));
    expect(container.querySelector(".choice-button.pad-focus")).toBeNull();

    await press(BTN_A);
    await waitFor(() => expect(container.textContent ?? "").toContain("You shout into the night."), {
      timeout: 5000,
    });
    expect(container.textContent ?? "").not.toContain("You went");
  });

  // No choice list on screen — a `...` click-to-continue pause. HUD actions
  // must still be reachable: the claim holds while HUD buttons are up, the
  // first D-pad press lights the first HUD button, A fires it. Before that,
  // A is still the pause's advance.
  it("reaches the HUD during a click-to-continue pause, with no choices", { timeout: 30000 }, async () => {
    const { container } = render(StoryPlayer, { storyId: "hudpad" });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

    await tapUntil(container, () => container.querySelector(".continue-prompt") !== null, "continue pause");
    expect(container.querySelectorAll(".choice-button")).toHaveLength(0);
    const hud = container.querySelector<HTMLElement>('.hud-rail .hud-btn[data-hud-id="shout"]');
    expect(hud).not.toBeNull();

    await press(DPAD_DOWN);
    await waitFor(() => expect(hud!.classList.contains("pad-focus")).toBe(true));

    await press(BTN_A);
    await waitFor(() => expect(container.textContent ?? "").toContain("You shout into the night."), {
      timeout: 5000,
    });
    expect(container.textContent ?? "").not.toContain("You stand at the crossroads.");
  });
});

describe("every play surface is reachable", () => {
  it("MENU opens the ≡ menu, the D-pad + A open Save/Load, B closes it", { timeout: 30000 }, async () => {
    const { container } = render(StoryPlayer, { storyId: "hudpad" });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
    await tapUntil(container, () => container.querySelector(".continue-prompt") !== null, "continue pause");

    await press(BTN_MENU);
    const menu = await waitFor(() => {
      const m = container.querySelector('[role="menu"]');
      expect(m).not.toBeNull();
      return m!;
    });
    // The menu is the topmost modal: the navigator traps to it.
    await press(DPAD_DOWN);
    await waitFor(() => expect(menu.querySelector(".pad-focus")).not.toBeNull());
    const saveLoad = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((b) =>
      /save/i.test(b.textContent ?? ""),
    );
    expect(saveLoad).toBeDefined();
    while (!saveLoad!.classList.contains("pad-focus")) await press(DPAD_DOWN);
    await press(BTN_A);
    await waitFor(() => expect(container.querySelector('.confirm-overlay [role="dialog"]')).not.toBeNull());
    expect(container.querySelector('[role="menu"]')).toBeNull();

    // B presses the dialog's data-pad-back (Close).
    await press(BTN_B);
    await waitFor(() => expect(container.querySelector('.confirm-overlay [role="dialog"]')).toBeNull());
  });

  it("A with nothing lit advances; the end screen lands on Exit and A exits", { timeout: 30000 }, async () => {
    const onExit = vi.fn();
    const { container } = render(StoryPlayer, { storyId: "hudpad", onExit, onEndExit: onExit });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
    await tapUntil(container, () => container.querySelectorAll(".choice-button").length === 2, "choices");

    // Pick a choice with the pad, then keep pressing A (nothing lit →
    // tap-to-advance) until the end screen appears.
    await press(DPAD_DOWN);
    await press(BTN_A);
    const deadline = Date.now() + 8000;
    while (!container.querySelector(".end-screen")) {
      if (Date.now() > deadline) throw new Error("end screen never appeared");
      await press(BTN_A);
    }
    const exit = container.querySelector<HTMLElement>(".end-screen button")!;
    await waitFor(() => expect(exit.classList.contains("pad-focus")).toBe(true));
    await press(BTN_A);
    await waitFor(() => expect(onExit).toHaveBeenCalled());
  });

  it("a QTE takes the pad: D-pad up answers the prompt, not the HUD", { timeout: 30000 }, async () => {
    const { container } = render(StoryPlayer, { storyId: "qtepad" });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
    await tapUntil(container, () => container.querySelector(".qte-overlay") !== null, "QTE overlay");

    await press(DPAD_UP);
    await waitFor(() => expect(container.textContent ?? "").toContain("You duck under the blade."), {
      timeout: 5000,
    });
    expect(container.querySelector(".hud-btn.pad-focus")).toBeNull();
    expect(container.textContent ?? "").not.toContain("You shout into the night.");
  });

  it("View / Share toggles hide-UI, like Space", { timeout: 30000 }, async () => {
    const { container } = render(StoryPlayer, { storyId: "hudpad" });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
    await tapUntil(container, () => container.querySelector(".continue-prompt") !== null, "continue pause");

    await press(BTN_VIEW);
    await waitFor(() => expect(container.querySelector(".story-player.is-ui-hidden")).not.toBeNull());
    await press(BTN_VIEW);
    await waitFor(() => expect(container.querySelector(".story-player.is-ui-hidden")).toBeNull());
  });
});
