/**
 * streamCompletion / StreamHandle.cancel() unit tests.
 *
 * Mocks the Tauri invoke/listen layer: `listen` captures handlers per event
 * name so tests can push llm-stream-* events; `invoke` records calls. Covers
 * the generation-abort contract: cancel() invokes cancel_generation, the
 * terminal done event carries `cancelled: true`, and the fallback timer
 * synthesizes a cancelled done if the backend never answers.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type Handler = (event: { payload: unknown }) => void;

const listeners = new Map<string, Handler[]>();
const invokeCalls: Array<{ cmd: string; args: Record<string, unknown> | undefined }> = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    invokeCalls.push({ cmd, args });
    // The stall path probes engine health before failing the stream.
    if (cmd === "check_llm_health") return Promise.resolve(true);
    return Promise.resolve();
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: Handler) => {
    const list = listeners.get(event) ?? [];
    list.push(handler);
    listeners.set(event, list);
    return Promise.resolve(() => {
      const current = listeners.get(event) ?? [];
      const idx = current.indexOf(handler);
      if (idx >= 0) current.splice(idx, 1);
    });
  },
}));

import { streamCompletion, type StreamDonePayload } from "./bridge";

function emit(event: string, payload: unknown) {
  for (const handler of [...(listeners.get(event) ?? [])]) {
    handler({ payload });
  }
}

beforeEach(() => {
  listeners.clear();
  invokeCalls.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("streamCompletion", () => {
  it("invokes stream_completion with a request id and streams tokens", async () => {
    const stream = await streamCompletion("prompt", "system", 0.7, 100, { idSlot: 3, cachePrompt: true });

    const call = invokeCalls.find(c => c.cmd === "stream_completion");
    expect(call).toBeDefined();
    expect(call!.args!.requestId).toBe(stream.requestId);
    expect(call!.args!.idSlot).toBe(3);

    const tokens: string[] = [];
    stream.onToken(t => tokens.push(t));
    emit("llm-stream-token", { requestId: stream.requestId, token: "hel", tokenIndex: 0 });
    emit("llm-stream-token", { requestId: stream.requestId, token: "lo", tokenIndex: 1 });
    // Foreign request ids are ignored
    emit("llm-stream-token", { requestId: "other", token: "nope", tokenIndex: 0 });
    expect(tokens).toEqual(["hel", "lo"]);
  });

  it("cancel() invokes cancel_generation and the cancelled done event resolves onDone", async () => {
    const stream = await streamCompletion("prompt");

    const done = new Promise<StreamDonePayload>(resolve => stream.onDone(resolve));
    stream.cancel();

    const cancelCall = invokeCalls.find(c => c.cmd === "cancel_generation");
    expect(cancelCall).toBeDefined();
    expect(cancelCall!.args!.requestId).toBe(stream.requestId);

    // Backend answers with the terminal done event, cancelled flagged
    emit("llm-stream-done", {
      requestId: stream.requestId,
      cancelled: true,
      fullText: "partial tex",
      tokenCount: 4,
      durationMs: 812,
    });

    const result = await done;
    expect(result.cancelled).toBe(true);
    expect(result.fullText).toBe("partial tex");

    // Listeners are torn down after the terminal event
    expect(listeners.get("llm-stream-done") ?? []).toHaveLength(0);
    expect(listeners.get("llm-stream-token") ?? []).toHaveLength(0);
  });

  it("cancel() after completion is a no-op", async () => {
    const stream = await streamCompletion("prompt");
    stream.onDone(() => {});
    emit("llm-stream-done", { requestId: stream.requestId, fullText: "done", tokenCount: 1, durationMs: 5 });

    stream.cancel();
    expect(invokeCalls.some(c => c.cmd === "cancel_generation")).toBe(false);
  });

  // A cold 3.5k-token prefill on a 24B model runs ~25s before the first token,
  // and queued helper calls push that further out. Slowness must read as
  // status, never as failure — the old 30s hard timeout threw away
  // generations that llama-server went on to complete successfully.
  it("reports a slow notice instead of failing when the prefill runs past 30s", async () => {
    const stream = await streamCompletion("prompt");
    const notices: string[] = [];
    const errors: string[] = [];
    stream.onSlow(n => notices.push(n.message));
    stream.onError(e => errors.push(e));
    const done = new Promise<StreamDonePayload>(resolve => stream.onDone(resolve));

    // Prefill heartbeats: the engine is working, just not emitting tokens yet.
    for (let processed = 512; processed <= 3072; processed += 512) {
      vi.advanceTimersByTime(6_000);
      emit("llm-stream-progress", {
        requestId: stream.requestId,
        phase: "prefill",
        promptTokensTotal: 3584,
        promptTokensProcessed: processed,
        promptTokensCached: 1027,
        reasoningTokenCount: 0,
        elapsedMs: processed * 7,
      });
    }

    expect(errors).toHaveLength(0);
    // First notice lands at the 30s mark with the prefill position of that
    // moment; it then repeats, tracking the count forward.
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("2,048 of 3,584 tokens (57%)");
    vi.advanceTimersByTime(10_000);
    expect(notices).toHaveLength(2);
    expect(notices[1]).toContain("3,072 of 3,584 tokens (85%)");

    // ...and the generation the old timeout would have discarded still lands.
    emit("llm-stream-done", {
      requestId: stream.requestId,
      fullText: '{"dialogue": "New face. Name."}',
      tokenCount: 46,
      durationMs: 27_268,
    });
    const result = await done;
    expect(result.fullText).toContain("New face");
    expect(errors).toHaveLength(0);
  });

  it("fails only after a long silence with no heartbeat, naming the engine state", async () => {
    const stream = await streamCompletion("prompt");
    const errors: string[] = [];
    const notices: Array<{ stalled: boolean }> = [];
    stream.onSlow(n => notices.push({ stalled: n.stalled }));
    stream.onError(e => errors.push(e));

    // Well past the old 30s cutoff, still no error.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(errors).toHaveLength(0);
    expect(notices.some(n => n.stalled)).toBe(false);

    // Nothing at all for three minutes: now the stream is declared dead, with
    // llama-server's own health folded into the message.
    await vi.advanceTimersByTimeAsync(70_000);
    expect(notices.some(n => n.stalled)).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Stream stalled");
    expect(errors[0]).toContain("llama-server is up but produced no output");
    expect(invokeCalls.some(c => c.cmd === "check_llm_health")).toBe(true);
  });

  it("cancel() synthesizes a cancelled done if the backend never answers", async () => {
    const stream = await streamCompletion("prompt");
    const done = new Promise<StreamDonePayload>(resolve => stream.onDone(resolve));

    stream.cancel();
    vi.advanceTimersByTime(3_100);

    const result = await done;
    expect(result.cancelled).toBe(true);
    expect(result.fullText).toBe("");
  });
});
