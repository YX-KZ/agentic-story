/**
 * Push-to-talk dictation — hold a button, speak, release.
 *
 * Owns the hold state machine and all three hold surfaces (microphone button,
 * keyboard key, gamepad trigger). Transcription happens in the `speech-bridge`
 * sidecar via macOS 26's on-device SpeechAnalyzer; this module never touches
 * audio itself.
 *
 * Deliberately a plain module with its own window listeners rather than logic
 * threaded through StoryPlayer's keydown handler — same shape as
 * HudActionBar.svelte, and it keeps the surfaces testable without mounting a
 * component.
 */

import { get, writable, derived } from "svelte/store";
import {
  isTauriRuntime,
  listenSpeechEvents,
  speechPrepare,
  speechProbe,
  speechShutdown,
  speechStart,
  speechStop,
  type SpeechCapability,
} from "./bridge";
import { addLogEntry } from "./stores/transparencyStore";
import { voiceAutoSend } from "./uiSettings";
import { bindGlobal } from "./input/controllerInput";

export type DictationState =
  | "unavailable"
  | "idle"
  | "preparing"
  | "listening"
  | "finalizing";

/**
 * How long to wait after release for the corrected final transcript before
 * falling back to the last provisional text.
 *
 * Volatile results arrive almost as soon as they're spoken, but the corrected
 * final lands a beat after release — auto-send has to wait for it or it sends
 * the rough guess. If the engine stalls, sending slightly-rough text beats
 * hanging the turn or dropping the utterance entirely.
 */
export const FINALIZE_TIMEOUT_MS = 1500;

/** Below this, warn that dictation competes with the loaded model for RAM. */
export const LOW_MEMORY_MB = 16 * 1024;

/**
 * How long a transcript may wait for the turn to reopen before it stops being
 * auto-sent and becomes a draft instead.
 *
 * Long enough to cover a character finishing their line (the usual reason the
 * turn is briefly closed); short enough that it can't fire into a scene the
 * player has since moved past.
 */
export const PENDING_SUBMIT_MAX_AGE_MS = 15_000;

export const dictationState = writable<DictationState>("unavailable");
export const dictationPartial = writable<string>("");
export const dictationCapability = writable<SpeechCapability | null>(null);

/** True only when we can promise the transcription never leaves the machine. */
export const dictationOnDevice = derived(
  dictationCapability,
  ($capability) => $capability?.onDevice === true,
);

/** Show the microphone at all. */
export const dictationAvailable = derived(
  [dictationCapability, dictationState],
  ([$capability, $state]) =>
    $capability?.available === true && $state !== "unavailable",
);

/**
 * True from press until the transcript is delivered.
 *
 * The conversation input area must stay mounted for this whole window. It is
 * gated on `waitingForInput`, which can flip to false *while the player is
 * still speaking* (the story advances, a timer fires) — and when it does, the
 * text box, the microphone button and the live transcript all unmount
 * mid-sentence. Same idea as the existing `conversationInputReserved` flag,
 * which keeps the box mounted while a reply is in flight.
 */
export const dictationActive = derived(
  dictationState,
  ($state) =>
    $state === "listening" || $state === "finalizing" || $state === "preparing",
);

/** Machines where dictation's ~0.5–1 GB will contend with a loaded model. */
export const dictationLowMemory = derived(
  dictationCapability,
  ($capability) =>
    $capability !== null &&
    $capability.totalMemoryMb > 0 &&
    $capability.totalMemoryMb < LOW_MEMORY_MB,
);

/**
 * What the transcript should do when it arrives.
 *
 * Supplied by StoryPlayer so this module doesn't reach into story flow. The
 * `waitingForInput` split is load-bearing — see `deliver()`.
 */
export interface DictationSink {
  /** What the input box holds right now — speech is appended to it. */
  getText: () => string;
  /** Put text in the input box (always happens, even when we can't send). */
  setText: (text: string) => void;
  /** Whether the story is actually ready to accept a turn right now. */
  canSubmit: () => boolean;
  /** Send it as a real turn. */
  submit: (text: string) => void;
}

/**
 * Frontend-side pane entry. The mic open/close pair and the transcript itself
 * are logged from Rust (where the microphone actually lives); these cover the
 * routing decisions Rust can't see.
 */
function log(
  message: string,
  details: Record<string, unknown> = {},
  severity: "safe" | "info" = "safe",
): void {
  addLogEntry({
    timestamp: new Date().toISOString(),
    category: "speech",
    severity,
    source: "dictation",
    message,
    details,
  });
}

/**
 * Sink ownership is a stack so modal inputs can take over and hand back.
 *
 * StoryPlayer installs the conversation sink for the session; DialogueTextInput
 * pushes its own while an async `dialogue_text()` prompt is up and pops it on
 * close. Top of stack wins, which matches what the player sees on screen.
 */
const sinkStack: DictationSink[] = [];
/**
 * A finished transcript waiting for its input box and/or for the story to
 * accept input again. `placed` = it is already in a box; a transcript that
 * finished while NO box was on screen (a loading screen) is put into the next
 * one that appears. `send` = auto-send it when the turn opens (false when
 * auto-send is off: it only needs placing).
 */
let pendingSubmit: { text: string; at: number; placed: boolean; send: boolean } | null = null;
let unlistenEvents: (() => void) | null = null;
let finalizeTimer: ReturnType<typeof setTimeout> | null = null;
let lastPartial = "";
/** The microphone hold is live (started, not yet released). */
let holding = false;
/**
 * The player's button/key is DOWN. Usually the same as `holding`, but a press
 * that lands while dictation isn't ready yet (warming up, still finalizing the
 * previous line) is queued here and starts the moment it is ready — if the
 * button is still down then.
 */
let wantHold = false;
/** Released; the transcript hasn't been delivered yet. */
let awaitingFinal = false;
/**
 * When the last delivery was a SILENT one (the finalize timeout fired with no
 * words) — a real final that arrives late (a slow mic start) is still
 * delivered within this window instead of being dropped.
 */
let silentDeliveryAt = 0;
const LATE_FINAL_WINDOW_MS = 10_000;
/**
 * The sink that owned the box when the hold began, and what its box held then.
 * Speech is appended to that draft so the player can type part of a line and
 * speak the rest. If a different sink takes over mid-hold (a modal prompt
 * opened), its box starts from empty — the old draft belongs to the old box.
 */
let holdSink: DictationSink | null = null;
let baseText = "";

function currentSink(): DictationSink | null {
  return sinkStack.length > 0 ? sinkStack[sinkStack.length - 1] : null;
}

/** The draft from before the hold plus what has been spoken, for `sink`. */
function composeWithDraft(sink: DictationSink, spoken: string): string {
  const base = sink === holdSink ? baseText : "";
  const words = spoken.trim();
  if (!base) return words;
  if (!words) return base;
  return `${base} ${words}`;
}

/** Push a sink and get back its disposer. Safe to call from an `$effect`. */
export function pushDictationSink(next: DictationSink): () => void {
  sinkStack.push(next);
  // A transcript that finished while no box was on screen lands in the first
  // box that appears — spoken during a loading screen, it is still the
  // player's next line, not lost.
  if (pendingSubmit && !pendingSubmit.placed) {
    const draft = next.getText().trim();
    next.setText(draft ? `${draft} ${pendingSubmit.text}` : pendingSubmit.text);
    pendingSubmit.placed = true;
    if (!pendingSubmit.send) pendingSubmit = null;
    log("Held transcript placed in the input box that just appeared");
  }
  return () => {
    const index = sinkStack.lastIndexOf(next);
    if (index !== -1) sinkStack.splice(index, 1);
  };
}

// ── Delivery ─────────────────────────────────────────────────────────────────

function clearFinalizeTimer(): void {
  if (finalizeTimer !== null) {
    clearTimeout(finalizeTimer);
    finalizeTimer = null;
  }
}

/**
 * Show a provisional transcript in the box while the player is still speaking.
 *
 * The box is the one place the player looks, so the words land there live
 * (appended to any typed draft) rather than on a separate preview line. The
 * input is read-only for the hold, so streaming can't fight their typing.
 */
function showPartial(text: string): void {
  // Only inside a hold (or its finalize window): a straggler arriving after
  // delivery must not overwrite the delivered line or the player's edits.
  if (!holding && get(dictationState) !== "finalizing") return;
  const sink = currentSink();
  if (sink) sink.setText(composeWithDraft(sink, text));
}

/**
 * Route a finished transcript.
 *
 * Always fills the box. With auto-send on (`ui.voice_auto_send`, the default)
 * it also sends — but only when the story is actually waiting for input. That
 * split matters: `submitInput()` early-returns when `waitingForInput` is
 * false, so a transcript spoken a beat too early would vanish without a trace.
 * Filling the box unconditionally means it survives and becomes sendable the
 * moment the turn opens. With auto-send off the line simply stays in the box
 * for the player to edit and send themselves.
 */
function deliver(text: string): void {
  clearFinalizeTimer();
  awaitingFinal = false;
  dictationPartial.set("");
  dictationState.set("idle");
  try {
    route(text);
  } finally {
    // A press that came in while this line was finalizing starts now.
    maybeStartQueued();
  }
}

function route(text: string): void {
  const sink = currentSink();
  const trimmed = text.trim();
  if (!trimmed) {
    // Released without speaking. Put back whatever was typed before the hold
    // and do nothing else — never burn an exchange on silence.
    if (sink) sink.setText(composeWithDraft(sink, ""));
    holdSink = null;
    baseText = "";
    silentDeliveryAt = Date.now();
    log("Released with no speech detected — nothing sent");
    return;
  }
  silentDeliveryAt = 0;

  const full = sink ? composeWithDraft(sink, trimmed) : trimmed;
  holdSink = null;
  baseText = "";
  sink?.setText(full);

  if (!get(voiceAutoSend)) {
    if (!sink) {
      // No box on screen (a loading screen): keep the line for the next box.
      pendingSubmit = { text: full, at: Date.now(), placed: false, send: false };
      log("Transcript kept for the next input box (auto-send off)", { chars: full.length });
      return;
    }
    log("Transcript left in the box for editing (auto-send off)", {
      chars: full.length,
    });
    return;
  }

  if (sink?.canSubmit()) {
    sink.submit(full);
    return;
  }

  // The turn isn't open. This is the COMMON case, not an edge case: finalizing
  // takes a moment, and the story often takes its turn back while the player
  // is still speaking. Hold the transcript and send it the instant the turn
  // reopens (`flushPendingDictation`), rather than silently leaving a draft the
  // player thinks was sent.
  pendingSubmit = { text: full, at: Date.now(), placed: sink !== null, send: true };
  console.log(
    "[dictation] turn not open — holding transcript until it reopens",
  );
  log("Transcript held — will send when the story takes input again", {
    chars: full.length,
  });
}

/**
 * Send a transcript that arrived while the story wasn't accepting input.
 *
 * Called by the owner when the input turn opens. Deliberately time-limited:
 * auto-sending a line the player spoke a minute ago, into a scene that has
 * since moved on, would put words in their mouth. Past the window it stays in
 * the box as a draft they can send or clear.
 *
 * Sends what the box holds NOW, not the original transcript: the line sat
 * there in plain view while it was held, and a correction the player typed in
 * the meantime is what they mean to say.
 */
export function flushPendingDictation(): void {
  if (pendingSubmit === null || !pendingSubmit.send) return;

  const sink = currentSink();
  if (!sink?.canSubmit()) return;

  const { text, at } = pendingSubmit;
  pendingSubmit = null;

  if (Date.now() - at > PENDING_SUBMIT_MAX_AGE_MS) {
    console.log("[dictation] held transcript went stale — leaving it as a draft");
    log("Held transcript expired — left in the box as a draft", {
      ageMs: Date.now() - at,
    });
    return;
  }

  const current = sink.getText().trim();
  if (!current) {
    // The player cleared the box while the line was held — they withdrew it.
    log("Held transcript withdrawn — the box was cleared before the turn reopened");
    return;
  }
  if (current !== text) {
    log("Held transcript was edited before sending", { chars: current.length });
  }
  console.log(`[dictation] turn reopened — sending held transcript: "${current}"`);
  sink.submit(current);
}

/** Drop any held transcript (scene change, dictation disabled). */
export function clearPendingDictation(): void {
  pendingSubmit = null;
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

/**
 * Probe capability and, if dictation is possible, warm the engine.
 *
 * Called when voice input is enabled and at story load. Warming ahead of the
 * first hold is what makes press→listening instant.
 */
export async function initDictation(): Promise<void> {
  if (!isTauriRuntime()) {
    dictationState.set("unavailable");
    return;
  }

  try {
    const capability = await speechProbe();
    dictationCapability.set(capability);
    console.log("[dictation] capability:", capability);

    if (!capability.available) {
      console.warn(
        `[dictation] unavailable: ${capability.reason ?? "no reason given"}`,
      );
      dictationState.set("unavailable");
      return;
    }

    if (unlistenEvents === null) {
      unlistenEvents = await listenSpeechEvents({
        onState: (payload) => {
          // The PLAYER'S hold decides the state; the sidecar's events only
          // confirm it. A mic that is slow to open (seconds, under load) can
          // report "listening" / "finalizing" AFTER the release was handled
          // and the line delivered — taking those at face value stranded the
          // box on "Listening…" forever (no hold left to end it).
          switch (payload.state) {
            case "listening":
              if (holding) {
                dictationState.set("listening");
              } else {
                // The mic opened after the player let go: make sure it closes
                // (the stop may have raced the start), and keep our state.
                console.log("[dictation] mic opened after release — closing it");
                void speechStop().catch(() => {});
              }
              break;
            case "finalizing":
              if (holding || awaitingFinal) dictationState.set("finalizing");
              break;
            case "preparing":
              if (!holding && !awaitingFinal) dictationState.set("preparing");
              break;
            case "idle":
              // Don't clobber `finalizing` — the sidecar emits an idle state
              // alongside the final transcript, and `deliver()` owns that
              // transition. Otherwise the spinner would vanish early.
              if (!awaitingFinal && !holding) {
                dictationState.set("idle");
                maybeStartQueued();
              }
              break;
          }
        },
        onPartial: (text) => {
          lastPartial = text;
          dictationPartial.set(text);
          showPartial(text);
          console.log(`[dictation] partial: "${text}"`);
        },
        onFinal: (text) => {
          console.log(
            `[dictation] final: "${text}" (${text.trim().length} chars)`,
          );
          if (awaitingFinal) {
            deliver(text);
            return;
          }
          // A final with no release waiting for it: the finalize timeout
          // already delivered silence (a slow mic start). Real words that
          // arrive late are still the player's line — deliver them, unless a
          // new hold is already under way.
          if (
            !holding &&
            text.trim() &&
            silentDeliveryAt > 0 &&
            Date.now() - silentDeliveryAt < LATE_FINAL_WINDOW_MS
          ) {
            log("Late transcript delivered (the microphone was slow to start)");
            deliver(text);
          }
        },
        onLog: (message) => {
          // Sidecar diagnostics mirrored into the browser console so the whole
          // arc of a hold is readable in one place.
          console.log(`[speech-bridge] ${message}`);
        },
        onError: (code, message) => {
          console.warn(`[dictation] ${code}: ${message}`);
          clearFinalizeTimer();
          holding = false;
          awaitingFinal = false;
          wantHold = false;
          // Put the pre-hold draft back — half a provisional sentence from a
          // failed engine is not something the player said.
          const sink = currentSink();
          if (sink && sink === holdSink) sink.setText(baseText);
          holdSink = null;
          baseText = "";
          dictationPartial.set("");
          // A failed engine must not leave a microphone button that looks live.
          dictationState.set(code === "mic_denied" ? "unavailable" : "idle");
          log(`Dictation error: ${code}`, { code, message }, "info");
        },
      });
    }

    dictationState.set("preparing");
    await speechPrepare(capability.locale || undefined);
    dictationState.set("idle");
    // A press made while the engine was warming up starts now.
    maybeStartQueued();
  } catch (e) {
    console.warn("[dictation] init failed:", e);
    dictationState.set("unavailable");
  }
}

/** Tear down listeners and kill the sidecar (voice disabled, or app teardown). */
export async function disposeDictation(): Promise<void> {
  clearFinalizeTimer();
  holding = false;
  awaitingFinal = false;
  wantHold = false;
  unlistenEvents?.();
  unlistenEvents = null;
  dictationPartial.set("");
  dictationState.set("unavailable");
  if (isTauriRuntime()) {
    try {
      await speechShutdown();
    } catch {
      // Already gone; nothing owns the microphone either way.
    }
  }
}

// ── Press / release ──────────────────────────────────────────────────────────

/**
 * Begin recording. Idempotent — a repeat keydown while held is ignored.
 *
 * A press while dictation isn't ready (the engine still warming up, or the
 * previous line still finalizing) is QUEUED, not dropped: it starts the
 * moment dictation is ready if the button is still down, and its transcript
 * goes to the next input like any other line.
 */
export async function beginDictation(): Promise<void> {
  if (holding) {
    console.log("[dictation] press ignored — already holding");
    return;
  }
  const state = get(dictationState);
  if (state === "unavailable") {
    console.log("[dictation] press ignored — dictation is unavailable");
    return;
  }
  wantHold = true;
  if (state !== "idle") {
    console.log(`[dictation] press queued — state is "${state}", starts when ready`);
    log("Dictation press queued — the microphone opens as soon as it's ready");
    return;
  }
  await startHold();
}

/** A queued press whose button is still down starts once we're idle. */
function maybeStartQueued(): void {
  if (wantHold && !holding && !awaitingFinal && get(dictationState) === "idle") {
    void startHold();
  }
}

async function startHold(): Promise<void> {
  console.log("[dictation] press → starting");
  holding = true;
  lastPartial = "";
  dictationPartial.set("");
  holdSink = currentSink();
  baseText = holdSink?.getText().trim() ?? "";
  try {
    await speechStart();
  } catch (e) {
    console.warn("[dictation] start failed:", e);
    holding = false;
    wantHold = false;
    holdSink = null;
    baseText = "";
    dictationState.set("idle");
  }
}

/**
 * Stop recording and wait for the corrected transcript.
 *
 * Safe to call unmatched (a keyup with no keydown, a pointercancel after the
 * button already released) — that's why it checks `holding` rather than state.
 */
export async function endDictation(): Promise<void> {
  const queued = wantHold;
  wantHold = false;
  if (!holding) {
    console.log(
      queued
        ? "[dictation] released before the microphone was ready — nothing recorded"
        : "[dictation] release ignored — was not holding",
    );
    return;
  }
  holding = false;
  awaitingFinal = true;

  console.log("[dictation] release → finalizing");
  dictationState.set("finalizing");
  try {
    await speechStop();
  } catch (e) {
    console.warn("[dictation] stop failed:", e);
  }

  clearFinalizeTimer();
  finalizeTimer = setTimeout(() => {
    finalizeTimer = null;
    // The engine didn't finalize in time. Send the last provisional text
    // rather than silently dropping what the player said.
    log(
      "Finalize timed out — used the last provisional transcript",
      { timeoutMs: FINALIZE_TIMEOUT_MS },
      "info",
    );
    deliver(lastPartial);
  }, FINALIZE_TIMEOUT_MS);
}

/** Exposed for tests and for surfaces that need to know if a hold is live. */
export function isHolding(): boolean {
  return holding;
}

// ── Hold surfaces ────────────────────────────────────────────────────────────

/**
 * Default keyboard hold key: Right Option.
 *
 * It has to work *while the text input is focused* — that's exactly when a
 * player would dictate — which rules out bare letters. A modifier held alone
 * inserts no characters and collides with none of the existing bindings
 * (Space = hide UI, Enter = submit, Escape = skip). Not Right Control:
 * Apple keyboards don't have one.
 */
export const DICTATION_KEY_CODE = "AltRight";

/** Gamepad L2 — the virtual controller's host-only PTT button (never
 *  claimable, never pages a list). */
export const DICTATION_PAD_BUTTON = "PTT" as const;

function onKeyDown(event: KeyboardEvent): void {
  if (event.code !== DICTATION_KEY_CODE) return;
  if (event.repeat) return;
  void beginDictation();
}

function onKeyUp(event: KeyboardEvent): void {
  if (event.code !== DICTATION_KEY_CODE) return;
  void endDictation();
}

/**
 * Releasing focus mid-hold (cmd-tab, clicking away) must stop the recording —
 * otherwise the keyup never arrives and the microphone stays open.
 */
function onWindowBlur(): void {
  if (holding) void endDictation();
}

/**
 * Attach the keyboard and gamepad surfaces. Returns a disposer.
 *
 * The microphone button wires itself directly to begin/endDictation via
 * pointer events, so it isn't handled here.
 */
export function attachDictationSurfaces(): () => void {
  if (typeof window === "undefined") return () => {};

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onWindowBlur);
  // L2 is a host global on the one virtual controller: press opens the
  // mic, release closes it (a release always follows its press, even if the
  // binding goes away mid-hold).
  const unbindPad = bindGlobal({
    button: DICTATION_PAD_BUTTON,
    onPress: () => void beginDictation(),
    onRelease: () => void endDictation(),
  });

  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("blur", onWindowBlur);
    unbindPad();
    // A hold in flight when the surfaces go away still has to close the mic.
    if (holding) void endDictation();
  };
}

/** Test seam: reset module-level state between cases. */
export function __resetDictationForTests(): void {
  clearFinalizeTimer();
  holding = false;
  lastPartial = "";
  holdSink = null;
  baseText = "";
  wantHold = false;
  awaitingFinal = false;
  silentDeliveryAt = 0;
  sinkStack.length = 0;
  pendingSubmit = null;
  unlistenEvents = null;
  dictationState.set("unavailable");
  dictationPartial.set("");
  dictationCapability.set(null);
}
