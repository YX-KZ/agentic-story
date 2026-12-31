/**
 * Pure helpers for the cyclable media playlist. Dependency-free (type-only
 * imports) so the playlist logic is unit-testable without the Tauri/bridge
 * runtime. The stateful cycling lives in StoryPlayer; the data transforms here.
 */
import type { ScoredEvaluation } from "./mediaPlanner";

/** One entry in a cyclable media playlist. */
export interface ValidCandidate {
  filename: string;
  path: string;
  score: number;
  /** Sidecar text the planner read for this candidate (absent = uncaptioned). */
  description?: string;
}

/**
 * The accepted (non-blocked) candidates from a planner run, ordered the same way
 * pickBestEvaluation chooses (positive_match desc, then CLIP similarity), mapped
 * to { filename, path, score }. The path comes straight off each evaluation (its
 * canonical key). Returns [] when nothing was accepted.
 *
 * `selectedPath` (the planner's actual pick) is hoisted to index 0 when given:
 * the pick can differ from the score sort (the LLM's explicit `selected` flag
 * wins ties and overrides), and cycling starts at playlist[0] — without the
 * hoist, the image shown first wouldn't be the one the LLM chose.
 */
export function buildValidCandidates(
  scoredEvaluations: ScoredEvaluation[],
  selectedPath?: string | null,
  descriptions?: Map<string, string>
): ValidCandidate[] {
  const accepted = scoredEvaluations.filter((e) => e.accepted);
  accepted.sort((a, b) => {
    const aPositive = a.evaluation.positive_match ?? -1;
    const bPositive = b.evaluation.positive_match ?? -1;
    if (bPositive !== aPositive) return bPositive - aPositive;
    if (b.clipSimilarity !== a.clipSimilarity) return b.clipSimilarity - a.clipSimilarity;
    return (b.rawSimilarity ?? b.clipSimilarity) - (a.rawSimilarity ?? a.clipSimilarity);
  });
  const candidates = accepted
    .map((e) => {
      const c: ValidCandidate = {
        filename: e.evaluation.filename,
        path: e.evaluation.path,
        score: e.evaluation.positive_match ?? e.clipSimilarity,
      };
      const description = descriptions?.get(e.evaluation.path);
      if (description) c.description = description;
      return c;
    })
    .filter((c) => c.path.length > 0);
  if (selectedPath) {
    const i = candidates.findIndex((c) => c.path === selectedPath);
    if (i > 0) {
      const [selected] = candidates.splice(i, 1);
      candidates.unshift(selected);
    }
  }
  return candidates;
}
