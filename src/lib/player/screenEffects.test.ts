import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createScreenEffects, type ScreenFlashState } from "./screenEffects";

function makeEffects() {
  let screenFlash: ScreenFlashState | null = null;
  const effects = createScreenEffects({
    getScreenFlash: () => screenFlash,
    setScreenFlash: (v) => {
      screenFlash = v;
    },
  });
  return { effects, getFlash: () => screenFlash };
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div class="story-player"></div>';
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("triggerScreenFlash", () => {
  it("sets the flash state with an incrementing key and clears after the duration", () => {
    const { effects, getFlash } = makeEffects();

    effects.triggerScreenFlash("#ff0000", 200);
    expect(getFlash()).toMatchObject({ color: "#ff0000", durationMs: 200, key: 1 });

    effects.triggerScreenFlash("#00ff00", 200);
    expect(getFlash()?.key).toBe(2); // retrigger bumps the key for the {#key} block

    vi.advanceTimersByTime(200 + 50);
    expect(getFlash()).toBeNull();
  });

  it("clamps the duration into the 50–5000ms window", () => {
    const { effects, getFlash } = makeEffects();
    effects.triggerScreenFlash("#fff", 999999);
    expect(getFlash()?.durationMs).toBe(5000);
  });
});

describe("triggerScreenShake", () => {
  it("applies the shake class + CSS vars and removes the class after the duration", () => {
    const { effects } = makeEffects();
    const el = document.querySelector(".story-player") as HTMLElement;

    effects.triggerScreenShake(1, 400);

    expect(el.classList.contains("screen-effect-shake")).toBe(true);
    expect(el.style.getPropertyValue("--screen-shake-amp")).toBe("14.0px");
    expect(el.style.getPropertyValue("--screen-shake-duration")).toBe("400ms");

    vi.advanceTimersByTime(400 + 50);
    expect(el.classList.contains("screen-effect-shake")).toBe(false);
  });
});

describe("destroy", () => {
  it("cancels pending timeouts so nothing fires after teardown", () => {
    const { effects, getFlash } = makeEffects();

    effects.triggerScreenFlash("#fff", 200);
    effects.destroy();
    vi.advanceTimersByTime(10_000);

    // The clear timeout was cancelled: the state stays as the component left it.
    expect(getFlash()).not.toBeNull();
  });
});
