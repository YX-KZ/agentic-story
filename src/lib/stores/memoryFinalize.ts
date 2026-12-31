/**
 * Pending END/quit memory finalization handle.
 *
 * finalize_memory_session runs entirely in Rust (outcome write → Slot 2
 * playthrough summary → SessionEnd), so it survives StoryPlayer unmounting —
 * but the NEXT story must not open its memory session while the previous
 * one is still summarizing (Slot 2 contention, and the new story's reunion
 * recall should see the fresh summary). StoryPlayer registers the finalize
 * promise here on END/quit and awaits it (30s cap, mirroring the Rust-side
 * LLM timeout) before opening the next session.
 *
 * Module-level on purpose: the promise must outlive the component instance.
 */

let pending: Promise<void> | null = null;

/** Register an in-flight finalize. Errors are swallowed — finalization is
 *  best-effort and must never block the next story past the cap. */
export function trackMemoryFinalize(p: Promise<void>): void {
  const wrapped = p
    .catch(() => {})
    .finally(() => {
      if (pending === wrapped) pending = null;
    });
  pending = wrapped;
}

/**
 * Wait for any in-flight finalize, capped at `timeoutMs` (default 30s) in
 * case the llama instance crashed or is writing forever. Resolves
 * immediately when nothing is pending. Returns how long it actually waited
 * (ms) so callers can surface a "saving memories" note.
 */
export async function awaitMemoryFinalize(timeoutMs = 30_000): Promise<number> {
  if (!pending) return 0;
  const start = performance.now();
  await Promise.race([
    pending,
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
  return performance.now() - start;
}
