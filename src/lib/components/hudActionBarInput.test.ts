// P5d — HUD action bar keyboard ownership.
//
// The word wheel and the HUD bar both bind bare digits on `window`, and the
// wheel shows every enabled HUD action as a segment anyway. Before this gate,
// pressing "1" with both mounted fired BOTH: the wheel confirmed segment 1
// immediately while the bar started its 200ms hold. stopPropagation() in the
// wheel doesn't help — it doesn't stop a sibling listener on the same target.
//
// So the bar hands the digits over via `inputSuppressed`, which StoryPlayer
// drives from `wheelVisible` (MOUNTED, not open) — WordWheel's listener is live
// for its whole lifetime, so a collapsed wheel double-fired too.

import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

import HudActionBar from "./HudActionBar.svelte";

const BASE = {
  direct: false,
  enabled: true,
  usesRemaining: null,
  usesMax: null,
  cooldownSec: null,
  cooldownMessage: null,
  cooldownRemainingMs: 0,
};
const ACTIONS = [
  { ...BASE, id: "look", label: "Look around", targetKnot: "look_knot" },
  { ...BASE, id: "wait", label: "Wait", targetKnot: "wait_knot" },
];

/** The bar confirms on a 200ms HOLD, so a press must be held then released. */
async function holdDigit(key: string, ms = 260): Promise<void> {
  window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  await new Promise((r) => setTimeout(r, ms));
  window.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
}

describe("HudActionBar keyboard gate", () => {
  it("fires the matching action on a held digit when it owns the keys", async () => {
    const onActivate = vi.fn();
    render(HudActionBar, { actions: ACTIONS, inFlight: false, onActivate });

    await holdDigit("1");
    await waitFor(() => expect(onActivate).toHaveBeenCalledWith("look", "key"));
  });

  it("ignores digits entirely while the wheel owns them", async () => {
    const onActivate = vi.fn();
    render(HudActionBar, {
      actions: ACTIONS,
      inFlight: false,
      onActivate,
      inputSuppressed: true,
    });

    await holdDigit("1");
    await holdDigit("2");
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("cancels an in-flight hold when the wheel takes over mid-press", async () => {
    const onActivate = vi.fn();
    const { rerender } = render(HudActionBar, {
      actions: ACTIONS,
      inFlight: false,
      onActivate,
    });

    // Press, then hand the keys over before the 200ms hold completes.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    await rerender({ actions: ACTIONS, inFlight: false, onActivate, inputSuppressed: true });

    // The hold must not land after suppression.
    await new Promise((r) => setTimeout(r, 300));
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("still renders its buttons while suppressed — only the KEYS move", async () => {
    // Suppression is keyboard-only; the visual fade is CSS
    // (.story-player.wheel-open in overlay-system.css) and mouse/touch keep
    // working, which matters for a HUD action the wheel had no room for.
    const onActivate = vi.fn();
    const { container } = render(HudActionBar, {
      actions: ACTIONS,
      inFlight: false,
      onActivate,
      inputSuppressed: true,
    });

    const buttons = container.querySelectorAll(".hud-btn");
    expect(buttons).toHaveLength(2);
    (buttons[0] as HTMLElement).click();
    await waitFor(() => expect(onActivate).toHaveBeenCalledWith("look", "click"));
  });
});

// Alt/Option + digit: the chord that works while typing,
// which is most of the time in a conversation scene. Matched on `code` —
// macOS Option+1 reports key "¡".
describe("HudActionBar Alt+digit chord", () => {
  function chord(code: string, key: string, target: EventTarget = window): KeyboardEvent {
    const e = new KeyboardEvent("keydown", { key, code, altKey: true, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  }

  it("fires at once while a text field has focus, and swallows the keystroke", () => {
    const onActivate = vi.fn();
    render(HudActionBar, { actions: ACTIONS, inFlight: false, onActivate });
    const field = document.createElement("textarea");
    document.body.appendChild(field);
    field.focus();

    const e = chord("Digit2", "2", field);
    expect(onActivate).toHaveBeenCalledWith("wait", "chord");
    expect(e.defaultPrevented).toBe(true);
    field.remove();
  });

  it("matches the physical key, so macOS Option+1 (key '¡') still fires", () => {
    const onActivate = vi.fn();
    render(HudActionBar, { actions: ACTIONS, inFlight: false, onActivate });
    chord("Digit1", "¡");
    expect(onActivate).toHaveBeenCalledWith("look", "chord");
  });

  it("stays live while the wheel owns the bare digits", () => {
    const onActivate = vi.fn();
    render(HudActionBar, { actions: ACTIONS, inFlight: false, onActivate, inputSuppressed: true });
    chord("Digit1", "1");
    expect(onActivate).toHaveBeenCalledWith("look", "chord");
  });

  it("is ignored while the bar isn't interactive", () => {
    const onActivate = vi.fn();
    render(HudActionBar, {
      actions: ACTIONS,
      inFlight: false,
      onActivate,
      inputSuppressed: true,
      chordSuppressed: true,
    });
    const e = chord("Digit1", "1");
    expect(onActivate).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("ignores digits past the last action and Ctrl+Alt (AltGr) chords", () => {
    const onActivate = vi.fn();
    render(HudActionBar, { actions: ACTIONS, inFlight: false, onActivate });
    expect(chord("Digit5", "5").defaultPrevented).toBe(false);
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "1", code: "Digit1", altKey: true, ctrlKey: true, bubbles: true }),
    );
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("a bare digit typed into a field still does nothing", async () => {
    const onActivate = vi.fn();
    render(HudActionBar, { actions: ACTIONS, inFlight: false, onActivate });
    const field = document.createElement("input");
    document.body.appendChild(field);
    field.focus();
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "1", code: "Digit1", bubbles: true }));
    await new Promise((r) => setTimeout(r, 260));
    expect(onActivate).not.toHaveBeenCalled();
    field.remove();
  });
});

describe("HudActionBar placement modes", () => {
  it("renders plain focusable buttons the controller navigator can reach", () => {
    const { container } = render(HudActionBar, {
      actions: ACTIONS,
      inFlight: false,
      onActivate: vi.fn(),
    });
    const buttons = container.querySelectorAll("button.hud-btn");
    expect(buttons).toHaveLength(2);
    expect((buttons[1] as HTMLElement).dataset.hudId).toBe("wait");
    expect(container.querySelector("[data-pad-skip]")).toBeNull();
  });

  it("drops the key hint on the phone's bottom row", () => {
    const { container } = render(HudActionBar, {
      actions: ACTIONS,
      inFlight: false,
      onActivate: vi.fn(),
      mode: "bottom-row",
    });
    expect(container.querySelector(".hud-action-bar.mode-bottom-row")).not.toBeNull();
    expect(container.querySelectorAll(".hud-btn-key")).toHaveLength(0);
  });
});

// 1.17 cooldowns — the bar only REPORTS presses; the HUD gate decides. A
// cooling button must therefore still report (so the gate can refuse with the
// message), on every input path alike.
describe("HudActionBar cooldown", () => {
  const COOLING = [
    { ...BASE, id: "flip", label: "Flip", targetKnot: "flip_knot", cooldownSec: 10, cooldownRemainingMs: 4000 },
  ];

  it("draws the sweep from the fill and keeps the label readable", () => {
    const { container } = render(HudActionBar, { actions: COOLING, inFlight: false, onActivate: vi.fn() });
    const btn = container.querySelector("button.hud-btn") as HTMLElement;
    expect(btn.classList.contains("cooling")).toBe(true);
    // 4 s left of 10 → 60% recharged.
    expect(btn.style.getPropertyValue("--cooldown-fill")).toBe("0.6");
    expect(btn.getAttribute("aria-label")).toContain("available in 4.0 seconds");
  });

  it("a click on a cooling button still goes to the gate", () => {
    const onActivate = vi.fn();
    const { container } = render(HudActionBar, { actions: COOLING, inFlight: false, onActivate });
    (container.querySelector("button.hud-btn") as HTMLElement).click();
    expect(onActivate).toHaveBeenCalledWith("flip", "click");
  });

  it("a digit press on a cooling button reports at once (no hold ring to wait out)", () => {
    const onActivate = vi.fn();
    render(HudActionBar, { actions: COOLING, inFlight: false, onActivate });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "1", bubbles: true }));
    expect(onActivate).toHaveBeenCalledWith("flip", "key");
  });

  it("shows the gate's refusal inside the pressed button, counting down live", async () => {
    const { container, rerender } = render(HudActionBar, {
      actions: COOLING,
      inFlight: false,
      onActivate: vi.fn(),
      rejection: { id: "flip", message: "available in 4.0 seconds", n: 1 },
    });
    await waitFor(() => expect(container.querySelector(".hud-btn-feedback")?.textContent).toBe("available in 4.0 seconds"));

    // The clock moves on while the message is up: it follows the live time.
    await rerender({
      actions: [{ ...COOLING[0], cooldownRemainingMs: 2500 }],
      inFlight: false,
      onActivate: vi.fn(),
      rejection: { id: "flip", message: "available in 4.0 seconds", n: 1 },
    });
    expect(container.querySelector(".hud-btn-feedback")?.textContent).toBe("available in 2.5 seconds");
  });

  it("a ready button has no sweep", () => {
    const { container } = render(HudActionBar, { actions: ACTIONS, inFlight: false, onActivate: vi.fn() });
    expect(container.querySelector("button.hud-btn.cooling")).toBeNull();
  });
});
