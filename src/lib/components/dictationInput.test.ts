// Mounted tests for the microphone button.
//
// The button is the one dictation surface with real DOM behaviour worth
// pinning: it must not render when we can't promise on-device transcription,
// it must stop recording when the pointer is released anywhere (not just over
// the button), and it must not leak clicks into the story-advance handler that
// wraps the text layer.

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

const speechStart = vi.fn(async () => {});
const speechStop = vi.fn(async () => {});

vi.mock("$lib/bridge", () => ({
  isTauriRuntime: () => true,
  speechStart: () => speechStart(),
  speechStop: () => speechStop(),
  speechPrepare: vi.fn(async () => {}),
  speechShutdown: vi.fn(async () => {}),
  speechProbe: vi.fn(async () => ({
    available: true,
    onDevice: true,
    supported: true,
    installed: true,
    locale: "en-US",
    assetStatus: "installed",
    reason: null,
    totalMemoryMb: 65536,
  })),
  listenSpeechEvents: vi.fn(async () => () => {}),
}));

vi.mock("$lib/stores/transparencyStore", () => ({
  addLogEntry: vi.fn(),
}));

import DictationButton from "./DictationButton.svelte";
import {
  __resetDictationForTests,
  dictationCapability,
  dictationState,
  isHolding,
} from "$lib/dictation";

const CAPABLE = {
  available: true,
  onDevice: true,
  supported: true,
  installed: true,
  locale: "en-US",
  assetStatus: "installed",
  reason: null,
  totalMemoryMb: 65536,
};

/** jsdom doesn't implement pointer capture; the component calls it. */
function stubPointerCapture(button: HTMLElement) {
  const held = new Set<number>();
  Object.assign(button, {
    setPointerCapture: (id: number) => held.add(id),
    releasePointerCapture: (id: number) => held.delete(id),
    hasPointerCapture: (id: number) => held.has(id),
  });
}

function ready() {
  dictationCapability.set({ ...CAPABLE });
  dictationState.set("idle");
}

beforeEach(() => {
  __resetDictationForTests();
  speechStart.mockClear();
  speechStop.mockClear();
});

describe("microphone button visibility", () => {
  it("does not render when dictation is unavailable", () => {
    dictationCapability.set({
      ...CAPABLE,
      available: false,
      onDevice: false,
      reason: "Dictation needs macOS 26 or later",
    });
    dictationState.set("unavailable");

    const { container } = render(DictationButton);
    expect(container.querySelector(".mic-button")).toBeNull();
  });

  /** We never show a microphone we can't promise is local. */
  it("does not render when the engine can't confirm on-device transcription", () => {
    dictationCapability.set({
      ...CAPABLE,
      available: false,
      onDevice: false,
      installed: false,
      assetStatus: "unsupported",
    });
    dictationState.set("unavailable");

    const { container } = render(DictationButton);
    expect(container.querySelector(".mic-button")).toBeNull();
  });

  it("renders and advertises on-device once capable", () => {
    ready();
    const { container } = render(DictationButton);
    const button = container.querySelector(".mic-button") as HTMLElement;

    expect(button).not.toBeNull();
    expect(button.getAttribute("title")).toContain("On-device");
    expect(button.getAttribute("aria-label")).toBe("Hold to speak");
  });
});

describe("hold behaviour", () => {
  it("records on pointerdown and stops on pointerup", async () => {
    ready();
    const { container } = render(DictationButton);
    const button = container.querySelector(".mic-button") as HTMLElement;
    stubPointerCapture(button);

    await fireEvent.pointerDown(button, { pointerId: 1 });
    await waitFor(() => expect(speechStart).toHaveBeenCalledTimes(1));

    dictationState.set("listening");
    await fireEvent.pointerUp(button, { pointerId: 1 });
    await waitFor(() => expect(speechStop).toHaveBeenCalledTimes(1));
  });

  /**
   * Dragging off the button mid-hold must still close the microphone —
   * pointer capture is what routes the release back here.
   */
  it("stops when the pointer is cancelled away from the button", async () => {
    ready();
    const { container } = render(DictationButton);
    const button = container.querySelector(".mic-button") as HTMLElement;
    stubPointerCapture(button);

    await fireEvent.pointerDown(button, { pointerId: 7 });
    await waitFor(() => expect(isHolding()).toBe(true));

    await fireEvent.pointerCancel(button, { pointerId: 7 });
    await waitFor(() => expect(speechStop).toHaveBeenCalledTimes(1));
  });

  it("does not start when disabled by the story", async () => {
    ready();
    const { container } = render(DictationButton, { props: { disabled: true } });
    const button = container.querySelector(".mic-button") as HTMLElement;
    stubPointerCapture(button);

    await fireEvent.pointerDown(button, { pointerId: 1 });
    expect(speechStart).not.toHaveBeenCalled();
  });

  /**
   * The press must preventDefault: without it the browser steals focus from
   * the text input and starts a text selection, which turns a hold-and-drag
   * into a highlight instead of a recording.
   *
   * (Click-swallowing so a press can't also advance the story is handled by
   * `onclick={(e) => e.stopPropagation()}`, the same pattern the surrounding
   * inputs use at TextLayer.svelte:243 and :338. It isn't asserted here
   * because Svelte 5 delegates events — a native listener in a test fires
   * before the delegated handler, so it can't observe the real behaviour.)
   */
  it("prevents default on press so a hold-drag doesn't select text", async () => {
    ready();
    const { container } = render(DictationButton);
    const button = container.querySelector(".mic-button") as HTMLElement;
    stubPointerCapture(button);

    const event = new PointerEvent("pointerdown", {
      pointerId: 1,
      bubbles: true,
      cancelable: true,
    });
    button.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });
});

describe("state presentation", () => {
  it("shows a live indicator while listening", async () => {
    ready();
    const { container } = render(DictationButton);

    dictationState.set("listening");
    await waitFor(() => {
      const button = container.querySelector(".mic-button") as HTMLElement;
      expect(button.classList.contains("listening")).toBe(true);
      expect(container.querySelector(".pulse")).not.toBeNull();
      expect(button.getAttribute("aria-label")).toBe(
        "Recording — release to send",
      );
    });
  });

  it("shows a spinner while finalizing, not a microphone", async () => {
    ready();
    const { container } = render(DictationButton);

    dictationState.set("finalizing");
    await waitFor(() => {
      expect(container.querySelector(".spinner")).not.toBeNull();
      expect(container.querySelector(".glyph")).toBeNull();
      expect(get(dictationState)).toBe("finalizing");
    });
  });

  it("disables itself while the engine is preparing", async () => {
    ready();
    const { container } = render(DictationButton);

    dictationState.set("preparing");
    await waitFor(() => {
      const button = container.querySelector(".mic-button") as HTMLButtonElement;
      expect(button.disabled).toBe(true);
    });
  });
});
