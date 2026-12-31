// Cancellable helper-generation lanes.
//
// THE frontend half of the interruption primitive (Rust half:
// `run_cancellable` in llm_commands.rs). A "lane" owns at most one
// in-flight cancellable LLM call for one subsystem — background memory
// compaction owns a lane, the wheel fill owns a lane — and anyone holding
// the lane can abort that call mid-flight so the GPU is free the moment a
// player decision needs it. Aggregate decode throughput is flat across
// slots, so helper work running beside a reply doesn't add throughput; it
// halves the reply's.
//
// The contract every lane user follows:
// - run(fn) passes fn a fresh request id; pass it to the bridge call
//   (simpleCompletion / compactMemories) so the backend registers it in the
//   cancel registry.
// - cancel() aborts whatever the lane is running. The bridge call then
//   REJECTS with the GENERATION_CANCELLED sentinel — check isCancellation(e)
//   and treat it as a postponement (re-queue, drop, or retry), never a
//   failure. The slot's KV cache survives, so a retry's prefill is cheap.

import { cancelGeneration, GENERATION_CANCELLED } from "$lib/bridge";

/** True when an error is the clean-abort sentinel, from either the
 *  cancellable-call path or a legacy message that embeds it. */
export function isCancellation(e: unknown): boolean {
  return String(e).includes(GENERATION_CANCELLED);
}

export interface CancellableLane {
  /** Run one cancellable call. `fn` MUST pass the id to the bridge call. */
  run<T>(fn: (requestId: string) => Promise<T>): Promise<T>;
  /** Abort the lane's in-flight call, if any. Safe to call anytime. */
  cancel(): void;
}

export function createCancellableLane(): CancellableLane {
  let activeId: string | null = null;
  return {
    async run<T>(fn: (requestId: string) => Promise<T>): Promise<T> {
      const id = crypto.randomUUID();
      activeId = id;
      try {
        return await fn(id);
      } finally {
        // A newer run may already own the lane — never clear its id.
        if (activeId === id) activeId = null;
      }
    },
    cancel(): void {
      if (activeId) {
        cancelGeneration(activeId);
        activeId = null;
      }
    },
  };
}
