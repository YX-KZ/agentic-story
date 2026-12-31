/**
 * In-flight operation registry — what the frontend is waiting on, right now.
 *
 * Every bridge `invoke`, every LLM reply stream, and the player's own
 * long awaits (media pick, prompt assembly members, Ink async externals)
 * register here for exactly as long as they are pending. Nothing reads it on
 * the hot path; it exists so a stall report can name the await that never
 * came back (a Rust command that never answered, a promise nobody settles)
 * instead of leaving "it just stopped" with an idle llama-server.
 *
 * Dependency-free on purpose: bridge.ts and the player both import it.
 */

export type InFlightKind = "invoke" | "llm_stream" | "llm_speculation" | "player";

export interface InFlightOp {
  id: number;
  kind: InFlightKind;
  label: string;
  startedAt: number;
}

const ops = new Map<number, InFlightOp>();
let nextId = 1;

/** Register an operation; call the returned function exactly when it ends.
 *  Ending twice is harmless. */
export function beginInFlight(kind: InFlightKind, label: string): () => void {
  const id = nextId++;
  ops.set(id, { id, kind, label, startedAt: Date.now() });
  return () => {
    ops.delete(id);
  };
}

/** Track a promise for as long as it is pending (settles either way). */
export function trackInFlight<T>(kind: InFlightKind, label: string, work: Promise<T>): Promise<T> {
  const end = beginInFlight(kind, label);
  return work.finally(end);
}

/** Pending operations, oldest first. */
export function listInFlight(now: number = Date.now()): Array<InFlightOp & { ageMs: number }> {
  return [...ops.values()]
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((op) => ({ ...op, ageMs: now - op.startedAt }));
}

/** True while any non-speculative LLM stream is open. */
export function hasLlmStreamInFlight(): boolean {
  for (const op of ops.values()) if (op.kind === "llm_stream") return true;
  return false;
}

/** Test-only: forget everything. */
export function resetInFlightForTests(): void {
  ops.clear();
}
