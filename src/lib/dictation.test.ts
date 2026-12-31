/**
 * Push-to-talk dictation state machine.
 *
 * The bridge is mocked — these cover the routing decisions, not the sidecar:
 * what happens on release, when auto-send is allowed, and the failure paths
 * that could otherwise strand an open microphone.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";

const speechStart = vi.fn(async () => {});
const speechStop = vi.fn(async () => {});
const speechPrepare = vi.fn(async () => {});
const speechShutdown = vi.fn(async () => {});
const speechProbe = vi.fn();
const listenSpeechEvents = vi.fn();

vi.mock("./bridge", () => ({
  isTauriRuntime: () => true,
  speechStart: (...args: unknown[]) => speechStart(...(args as [])),
  speechStop: (...args: unknown[]) => speechStop(...(args as [])),
  speechPrepare: (...args: unknown[]) => speechPrepare(...(args as [])),
  speechShutdown: (...args: unknown[]) => speechShutdown(...(args as [])),
  speechProbe: () => speechProbe(),
  listenSpeechEvents: (handlers: unknown) => listenSpeechEvents(handlers),
}));

vi.mock("./stores/transparencyStore", () => ({
  addLogEntry: vi.fn(),
}));

import {
  __resetDictationForTests,
  beginDictation,
  clearPendingDictation,
  dictationActive,
  dictationAvailable,
  flushPendingDictation,
  PENDING_SUBMIT_MAX_AGE_MS,
  dictationCapability,
  dictationLowMemory,
  dictationOnDevice,
  dictationPartial,
  dictationState,
  endDictation,
  FINALIZE_TIMEOUT_MS,
  initDictation,
  isHolding,
  pushDictationSink,
  attachDictationSurfaces,
  DICTATION_KEY_CODE,
} from "./dictation";
import { voiceAutoSend } from "./uiSettings";

/** Handlers captured from listenSpeechEvents so tests can drive the sidecar. */
let captured: {
  onState?: (p: { state: string }) => void;
  onPartial?: (t: string) => void;
  onFinal?: (t: string) => void;
  onError?: (code: string, message: string) => void;
} = {};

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

function makeSink() {
  return {
    text: "",
    submitted: [] as string[],
    ready: true,
    getText() {
      return this.text;
    },
    setText(t: string) {
      this.text = t;
    },
    canSubmit() {
      return this.ready;
    },
    submit(t: string) {
      this.submitted.push(t);
    },
  };
}

async function initReady() {
  speechProbe.mockResolvedValue({ ...CAPABLE });
  await initDictation();
}

beforeEach(() => {
  vi.useFakeTimers();
  __resetDictationForTests();
  voiceAutoSend.set(true);
  captured = {};
  speechStart.mockClear();
  speechStop.mockClear();
  speechPrepare.mockClear();
  speechShutdown.mockClear();
  listenSpeechEvents.mockReset();
  listenSpeechEvents.mockImplementation(async (handlers: typeof captured) => {
    captured = handlers;
    return () => {};
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("capability gating", () => {
  it("stays unavailable and never opens the mic when the model isn't local", async () => {
    speechProbe.mockResolvedValue({
      ...CAPABLE,
      available: false,
      onDevice: false,
      installed: false,
      assetStatus: "unsupported",
      reason: "No on-device speech model for this locale",
    });
    await initDictation();

    expect(get(dictationState)).toBe("unavailable");
    expect(get(dictationAvailable)).toBe(false);
    expect(get(dictationOnDevice)).toBe(false);

    await beginDictation();
    expect(speechStart).not.toHaveBeenCalled();
  });

  it("reports idle and on-device once prepared", async () => {
    await initReady();
    expect(get(dictationState)).toBe("idle");
    expect(get(dictationAvailable)).toBe(true);
    expect(get(dictationOnDevice)).toBe(true);
    expect(speechPrepare).toHaveBeenCalledWith("en-US");
  });

  it("flags low-memory machines but still allows dictation", async () => {
    speechProbe.mockResolvedValue({ ...CAPABLE, totalMemoryMb: 8192 });
    await initDictation();
    expect(get(dictationLowMemory)).toBe(true);
    expect(get(dictationAvailable)).toBe(true);
  });

  it("survives a probe that throws", async () => {
    speechProbe.mockRejectedValue(new Error("sidecar missing"));
    await initDictation();
    expect(get(dictationState)).toBe("unavailable");
  });
});

describe("hold → release → deliver", () => {
  it("fills the box and auto-sends when the story is taking a turn", async () => {
    await initReady();
    const sink = makeSink();
    pushDictationSink(sink);

    await beginDictation();
    expect(speechStart).toHaveBeenCalledTimes(1);
    captured.onState?.({ state: "listening" });
    expect(get(dictationState)).toBe("listening");

    captured.onPartial?.("i tell him to back");
    expect(get(dictationPartial)).toBe("i tell him to back");

    await endDictation();
    expect(speechStop).toHaveBeenCalledTimes(1);
    expect(get(dictationState)).toBe("finalizing");

    captured.onFinal?.("I tell him to back off.");

    expect(sink.text).toBe("I tell him to back off.");
    expect(sink.submitted).toEqual(["I tell him to back off."]);
    expect(get(dictationState)).toBe("idle");
    expect(get(dictationPartial)).toBe("");
  });

  /**
   * The load-bearing guard: submitInput() early-returns when the story isn't
   * waiting, so without this the transcript would vanish silently.
   */
  it("fills the box WITHOUT sending when the story isn't ready", async () => {
    await initReady();
    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("spoken too early");

    expect(sink.text).toBe("spoken too early");
    expect(sink.submitted).toEqual([]);
  });

  /**
   * The reported bug. Finalizing takes a beat, and the story often takes its
   * turn back while the player is still speaking — so a transcript arriving
   * into a closed turn is the NORMAL case. It used to sit in the box looking
   * sent; now it goes the moment the turn reopens.
   */
  it("sends a held transcript as soon as the turn reopens", async () => {
    await initReady();
    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("tell me more about the stale sausage");
    expect(sink.submitted).toEqual([]);

    // The character finishes; the turn comes back.
    sink.ready = true;
    flushPendingDictation();

    expect(sink.submitted).toEqual(["tell me more about the stale sausage"]);
  });

  it("only sends a held transcript once", async () => {
    await initReady();
    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("once only");

    sink.ready = true;
    flushPendingDictation();
    flushPendingDictation();
    flushPendingDictation();

    expect(sink.submitted).toEqual(["once only"]);
  });

  it("does nothing when flushed with no held transcript", async () => {
    await initReady();
    const sink = makeSink();
    pushDictationSink(sink);

    flushPendingDictation();
    expect(sink.submitted).toEqual([]);
  });

  /** Auto-sending a line into a scene that has moved on puts words in the
   *  player's mouth. Past the window it stays a draft. */
  it("leaves a stale held transcript as a draft instead of sending it", async () => {
    await initReady();
    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("spoken a long time ago");

    await vi.advanceTimersByTimeAsync(PENDING_SUBMIT_MAX_AGE_MS + 1000);
    sink.ready = true;
    flushPendingDictation();

    expect(sink.submitted).toEqual([]);
    expect(sink.text).toBe("spoken a long time ago");
  });

  it("drops a held transcript when the scene changes", async () => {
    await initReady();
    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("belongs to the old scene");

    clearPendingDictation();
    sink.ready = true;
    flushPendingDictation();

    expect(sink.submitted).toEqual([]);
  });

  it("marks dictation active from press until the transcript lands", async () => {
    await initReady();
    pushDictationSink(makeSink());
    expect(get(dictationActive)).toBe(false);

    await beginDictation();
    captured.onState?.({ state: "listening" });
    expect(get(dictationActive)).toBe(true);

    await endDictation();
    expect(get(dictationActive)).toBe(true); // still finalizing — box must stay

    captured.onFinal?.("done");
    expect(get(dictationActive)).toBe(false);
  });

  it("does nothing on a silent release — never burns an exchange", async () => {
    await initReady();
    const sink = makeSink();
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("   ");

    expect(sink.text).toBe("");
    expect(sink.submitted).toEqual([]);
    expect(get(dictationState)).toBe("idle");
  });

  it("falls back to the last provisional text when finalize times out", async () => {
    await initReady();
    const sink = makeSink();
    pushDictationSink(sink);

    await beginDictation();
    captured.onPartial?.("back off");
    await endDictation();

    expect(sink.submitted).toEqual([]);
    await vi.advanceTimersByTimeAsync(FINALIZE_TIMEOUT_MS + 10);

    expect(sink.submitted).toEqual(["back off"]);
    expect(get(dictationState)).toBe("idle");
  });

  it("does not double-deliver when the final beats the timeout", async () => {
    await initReady();
    const sink = makeSink();
    pushDictationSink(sink);

    await beginDictation();
    captured.onPartial?.("rough");
    await endDictation();
    captured.onFinal?.("polished");

    await vi.advanceTimersByTimeAsync(FINALIZE_TIMEOUT_MS * 2);
    expect(sink.submitted).toEqual(["polished"]);
  });

  it("keeps the spinner up while finalizing even if the sidecar reports idle", async () => {
    await initReady();
    pushDictationSink(makeSink());

    await beginDictation();
    await endDictation();
    expect(get(dictationState)).toBe("finalizing");

    captured.onState?.({ state: "idle" });
    expect(get(dictationState)).toBe("finalizing");
  });
});

describe("live transcript in the box", () => {
  it("streams each provisional result into the box while the key is held", async () => {
    await initReady();
    const sink = makeSink();
    pushDictationSink(sink);

    await beginDictation();
    captured.onState?.({ state: "listening" });
    captured.onPartial?.("tell me");
    expect(sink.text).toBe("tell me");
    captured.onPartial?.("tell me about the");
    expect(sink.text).toBe("tell me about the");
    expect(sink.submitted).toEqual([]);

    await endDictation();
    captured.onFinal?.("Tell me about the key.");
    expect(sink.text).toBe("Tell me about the key.");
    expect(sink.submitted).toEqual(["Tell me about the key."]);
  });

  it("appends speech to a typed draft instead of replacing it", async () => {
    await initReady();
    const sink = makeSink();
    sink.text = "Okay, ";
    pushDictationSink(sink);

    await beginDictation();
    captured.onPartial?.("where were");
    expect(sink.text).toBe("Okay, where were");

    await endDictation();
    captured.onFinal?.("where were you last night?");
    expect(sink.submitted).toEqual(["Okay, where were you last night?"]);
  });

  it("puts the typed draft back on a silent release", async () => {
    await initReady();
    const sink = makeSink();
    sink.text = "half a thought";
    pushDictationSink(sink);

    await beginDictation();
    captured.onPartial?.("um");
    await endDictation();
    captured.onFinal?.("  ");

    expect(sink.text).toBe("half a thought");
    expect(sink.submitted).toEqual([]);
  });

  it("puts the typed draft back when the engine errors mid-hold", async () => {
    await initReady();
    const sink = makeSink();
    sink.text = "draft";
    pushDictationSink(sink);

    await beginDictation();
    captured.onPartial?.("something half");
    captured.onError?.("engine_failed", "boom");

    expect(sink.text).toBe("draft");
  });

  it("ignores a straggling partial after the transcript was delivered", async () => {
    await initReady();
    const sink = makeSink();
    sink.ready = false;
    voiceAutoSend.set(false);
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("final words");
    sink.text = "final words, edited";
    captured.onPartial?.("final wor");

    expect(sink.text).toBe("final words, edited");
  });
});

describe("auto-send off (ui.voice_auto_send = false)", () => {
  it("leaves the transcript in the box to edit and never sends it", async () => {
    await initReady();
    voiceAutoSend.set(false);
    const sink = makeSink();
    pushDictationSink(sink);

    await beginDictation();
    captured.onPartial?.("back of");
    await endDictation();
    captured.onFinal?.("Back off.");

    expect(sink.text).toBe("Back off.");
    expect(sink.submitted).toEqual([]);
    expect(get(dictationState)).toBe("idle");
  });

  it("does not hold the line for later either — the player sends it", async () => {
    await initReady();
    voiceAutoSend.set(false);
    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("not yet");

    sink.ready = true;
    flushPendingDictation();
    expect(sink.submitted).toEqual([]);
    expect(sink.text).toBe("not yet");
  });
});

describe("held transcript sends what the box holds", () => {
  it("sends the player's edit made while the line was held", async () => {
    await initReady();
    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("tell me about the sausage");
    sink.text = "tell me about the stale sausage";

    sink.ready = true;
    flushPendingDictation();
    expect(sink.submitted).toEqual(["tell me about the stale sausage"]);
  });

  it("sends nothing when the player cleared the box while it was held", async () => {
    await initReady();
    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    captured.onFinal?.("never mind");
    sink.text = "";

    sink.ready = true;
    flushPendingDictation();
    expect(sink.submitted).toEqual([]);
  });
});

describe("failure and edge paths", () => {
  it("ignores a repeat press while already holding", async () => {
    await initReady();
    await beginDictation();
    await beginDictation();
    expect(speechStart).toHaveBeenCalledTimes(1);
  });

  it("ignores an unmatched release", async () => {
    await initReady();
    await endDictation();
    expect(speechStop).not.toHaveBeenCalled();
    expect(get(dictationState)).toBe("idle");
  });

  it("clears the hold when start fails, so the mic can't get stuck", async () => {
    await initReady();
    speechStart.mockRejectedValueOnce(new Error("no mic"));

    await beginDictation();
    expect(isHolding()).toBe(false);
    expect(get(dictationState)).toBe("idle");
  });

  it("goes unavailable when the microphone is denied", async () => {
    await initReady();
    await beginDictation();
    captured.onError?.("mic_denied", "Microphone access was not granted");

    expect(get(dictationState)).toBe("unavailable");
    expect(isHolding()).toBe(false);
  });

  it("recovers to idle on a non-permission error", async () => {
    await initReady();
    await beginDictation();
    captured.onError?.("results_failed", "stream broke");

    expect(get(dictationState)).toBe("idle");
    expect(get(dictationPartial)).toBe("");
  });
});

/**
 * The reported soft lock (2026-11-21): L2 tapped while a screen was loading.
 * The microphone took ~1.7 s to open, longer than the finalize timeout, so the
 * release was already handled and silence delivered when the sidecar's
 * "listening" / "finalizing" events finally arrived — and they put the state
 * back to listening/finalizing with no hold left to ever end it ("Listening…"
 * forever, the input area pinned open).
 */
describe("a slow microphone never strands the state", () => {
  it("ignores late listening/finalizing events after the line was delivered, and closes the mic", async () => {
    await initReady();
    pushDictationSink(makeSink());

    await beginDictation();
    await endDictation(); // quick tap: released before the mic opened
    vi.advanceTimersByTime(FINALIZE_TIMEOUT_MS + 10); // silence delivered
    expect(get(dictationState)).toBe("idle");
    speechStop.mockClear();

    captured.onState?.({ state: "listening" }); // the mic finally opens
    captured.onState?.({ state: "finalizing" }); // …and closes
    expect(get(dictationState)).toBe("idle");
    expect(get(dictationActive)).toBe(false);
    expect(speechStop).toHaveBeenCalled(); // the late-opened mic is closed

    // And the next press still works.
    await beginDictation();
    expect(speechStart).toHaveBeenCalledTimes(2);
  });

  it("delivers real words that finalize late instead of dropping them", async () => {
    await initReady();
    const sink = makeSink();
    pushDictationSink(sink);

    await beginDictation();
    await endDictation();
    vi.advanceTimersByTime(FINALIZE_TIMEOUT_MS + 10); // timed out: silence
    expect(sink.submitted).toEqual([]);

    captured.onFinal?.("I've got your money.");
    expect(sink.submitted).toEqual(["I've got your money."]);
  });
});

/**
 * "If we trigger the mic it's buffered for the next output": a press that
 * lands before dictation is ready is queued, and a line that finishes with no
 * input box on screen goes into the next box that appears.
 */
describe("presses and lines buffered for the next input", () => {
  it("queues a press made while the engine is warming up and starts it when ready", async () => {
    speechProbe.mockResolvedValue({ ...CAPABLE });
    let finishPrepare: () => void = () => {};
    speechPrepare.mockImplementationOnce(() => new Promise<void>((r) => (finishPrepare = r)));
    const init = initDictation();
    await vi.waitFor(() => expect(get(dictationState)).toBe("preparing"));

    await beginDictation(); // pressed during the loading screen
    expect(speechStart).not.toHaveBeenCalled();

    finishPrepare();
    await init;
    expect(speechStart).toHaveBeenCalledTimes(1); // still held → recording starts
  });

  it("drops a queued press released before dictation was ready — nothing recorded", async () => {
    speechProbe.mockResolvedValue({ ...CAPABLE });
    let finishPrepare: () => void = () => {};
    speechPrepare.mockImplementationOnce(() => new Promise<void>((r) => (finishPrepare = r)));
    const init = initDictation();
    await vi.waitFor(() => expect(get(dictationState)).toBe("preparing"));

    await beginDictation();
    await endDictation();
    finishPrepare();
    await init;
    expect(speechStart).not.toHaveBeenCalled();
    expect(get(dictationState)).toBe("idle");
  });

  it("queues a press made while the previous line is still finalizing", async () => {
    await initReady();
    pushDictationSink(makeSink());
    await beginDictation();
    await endDictation();
    await beginDictation(); // pressed again before the first line landed
    expect(speechStart).toHaveBeenCalledTimes(1);

    captured.onFinal?.("first line");
    expect(speechStart).toHaveBeenCalledTimes(2);
  });

  it("puts a line spoken with no input box on screen into the next box, then sends it", async () => {
    await initReady();
    await beginDictation(); // a loading screen: no sink yet
    await endDictation();
    captured.onFinal?.("Hey Sarah, I've got it.");

    const sink = makeSink();
    sink.ready = false;
    pushDictationSink(sink); // the conversation box appears
    expect(sink.text).toBe("Hey Sarah, I've got it.");

    sink.ready = true; // the turn opens
    flushPendingDictation();
    expect(sink.submitted).toEqual(["Hey Sarah, I've got it."]);
  });

  it("with auto-send off, a line spoken with no box still lands in the next box (unsent)", async () => {
    voiceAutoSend.set(false);
    await initReady();
    await beginDictation();
    await endDictation();
    captured.onFinal?.("a draft");

    const sink = makeSink();
    pushDictationSink(sink);
    expect(sink.text).toBe("a draft");
    flushPendingDictation();
    expect(sink.submitted).toEqual([]);
  });
});

describe("keyboard surface", () => {
  it("holds on the dictation key and releases on keyup", async () => {
    await initReady();
    const detach = attachDictationSurfaces();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: DICTATION_KEY_CODE }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(speechStart).toHaveBeenCalledTimes(1);

    window.dispatchEvent(
      new KeyboardEvent("keyup", { code: DICTATION_KEY_CODE }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(speechStop).toHaveBeenCalledTimes(1);

    detach();
  });

  it("ignores other keys and auto-repeat", async () => {
    await initReady();
    const detach = attachDictationSurfaces();

    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA" }));
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: DICTATION_KEY_CODE, repeat: true }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(speechStart).not.toHaveBeenCalled();

    detach();
  });

  /** Cmd-tabbing mid-hold must not leave the microphone open. */
  it("stops recording when the window loses focus mid-hold", async () => {
    await initReady();
    const detach = attachDictationSurfaces();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: DICTATION_KEY_CODE }),
    );
    await vi.advanceTimersByTimeAsync(0);

    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(0);
    expect(speechStop).toHaveBeenCalledTimes(1);

    detach();
  });

  it("closes an in-flight hold when the surfaces detach", async () => {
    await initReady();
    const detach = attachDictationSurfaces();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: DICTATION_KEY_CODE }),
    );
    await vi.advanceTimersByTimeAsync(0);

    detach();
    await vi.advanceTimersByTimeAsync(0);
    expect(speechStop).toHaveBeenCalledTimes(1);
  });

  it("detaches cleanly so a later keydown does nothing", async () => {
    await initReady();
    const detach = attachDictationSurfaces();
    detach();
    speechStart.mockClear();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: DICTATION_KEY_CODE }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(speechStart).not.toHaveBeenCalled();
  });
});
