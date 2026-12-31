// Stall watchdog: the player shows a "thinking" indicator, but no reply is
// streaming. Seconds of that is normal (media pick, memory recall, prompt
// assembly). Tens of seconds is a stuck await or a flag nobody cleared, and in
// a release build nothing else would leave a trace: llama-server sits idle and
// the pane just stops. The report names what is still pending (from the
// in-flight registry) plus a snapshot of the player state, so a tester's
// pasted pane is enough to find the await that never came back.
//
// "Nothing pending" is itself a finding: the indicator is up because a state
// flag was left set, not because anything is still running.

import { addLogEntry } from "$lib/stores/transparencyStore";
import { hasLlmStreamInFlight, listInFlight } from "$lib/inFlight";

export interface StallWatchdogCtx {
  /** What the player sees as the app working ("Host is thinking",
   *  "Setting the scene", "Thinking..."), or null when nothing is shown. */
  waitingLabel(): string | null;
  /** Plain-value snapshot of the player state for the report's details. */
  snapshot(): Record<string, unknown>;
  /** Defaults to the in-flight registry: any non-speculative LLM stream. */
  replyStreaming?: () => boolean;
  now?: () => number;
}

/** Report at 20 s, again at 60 s, then every 5 min while it lasts. */
export const STALL_REPORT_AT_MS = [20_000, 60_000];
export const STALL_REPEAT_MS = 300_000;
const MAX_LISTED = 12;

export function createStallWatchdog(ctx: StallWatchdogCtx) {
  const now = ctx.now ?? (() => Date.now());
  const replyStreaming = ctx.replyStreaming ?? hasLlmStreamInFlight;
  let since: number | null = null;
  let reports = 0;
  let firstLabel = "";

  function nextDueMs(): number {
    if (reports < STALL_REPORT_AT_MS.length) return STALL_REPORT_AT_MS[reports];
    const last = STALL_REPORT_AT_MS[STALL_REPORT_AT_MS.length - 1];
    return last + (reports - STALL_REPORT_AT_MS.length + 1) * STALL_REPEAT_MS;
  }

  function report(label: string, stalledMs: number): void {
    // Registry ages are wall-clock (its entries are stamped with Date.now).
    const pending = listInFlight().filter((op) => op.kind !== "llm_speculation");
    const listed = pending.slice(0, MAX_LISTED).map(
      (op) => `${op.kind === "invoke" ? "backend " : ""}${op.label} (${(op.ageMs / 1000).toFixed(1)}s)`,
    );
    const secs = Math.round(stalledMs / 1000);
    const waitingOn = listed.length > 0
      ? `waiting on: ${listed.join(", ")}${pending.length > MAX_LISTED ? `, +${pending.length - MAX_LISTED} more` : ""}`
      : "nothing is pending — a state flag was left set";
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "system",
      severity: "warning",
      source: "stall_watchdog",
      message: `Stalled: "${label}" for ${secs}s with no reply streaming — ${waitingOn}`,
      details: {
        stalledMs: Math.round(stalledMs),
        shown: label,
        firstShown: firstLabel,
        pending: pending.map((op) => ({ kind: op.kind, label: op.label, ageMs: Math.round(op.ageMs) })),
        state: ctx.snapshot(),
      },
    });
  }

  /** Call about once a second. */
  function tick(): void {
    const label = ctx.waitingLabel();
    const stalled = label !== null && !replyStreaming();
    const t = now();
    if (!stalled) {
      if (since !== null && reports > 0) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: "system",
          severity: "info",
          source: "stall_watchdog",
          message: `Stall cleared after ${Math.round((t - since) / 1000)}s (${label === null ? "indicator gone" : "reply streaming"})`,
          details: { stalledMs: Math.round(t - since), firstShown: firstLabel },
        });
      }
      since = null;
      reports = 0;
      return;
    }
    if (since === null) {
      since = t;
      firstLabel = label;
      return;
    }
    const stalledMs = t - since;
    if (stalledMs >= nextDueMs()) {
      report(label, stalledMs);
      reports++;
    }
  }

  return { tick };
}
