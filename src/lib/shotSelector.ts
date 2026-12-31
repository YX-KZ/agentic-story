/**
 * Shot selector — picks the best IMAGE from the active outfit's captioned set
 * for the current story moment.
 *
 * `# shot: <hint>` matches an author-supplied visual hint; bare `# shot:`
 * matches the beat itself (and, for speaking beats, the character's just-
 * generated line — the deferred mode C path). The candidate pool is the
 * target character's active outfit-layer folder, so every candidate already
 * shares the outfit look — the pick keys on what DIFFERS between the images
 * (setup vs. mid-effort vs. straining), which is exactly the caption content.
 *
 * Slot policy (AGENTS.md §4):
 *   - Runs on slot 1 (helper / scoring / short calls) — never 3+, the
 *     dialogue slots (llmSlotContract.test.ts guards this).
 *   - cachePrompt is FORCED false — shot prompts change per beat.
 *
 * Failure policy: on no-parse / timeout / error the selector returns null and
 * the caller KEEPS the current image. A weak match is not a failure: there is
 * no minimum score, so the closest image wins even when none fits well.
 */

import { simpleCompletion, embedRank } from "$lib/bridge";
import { integerRangeFormat } from "$lib/llmSchemas";
import { stripCodeFence } from "$lib/dialoguePrompt";

/** Slot reserved for shot selection. @see AGENTS.md §4 */
const SHOT_SLOT = 1;
const SHOT_MAX_TOKENS = 40;
const DEFAULT_TIMEOUT_MS = 8000;
/** Cap per-candidate caption text fed to the ranker. */
const CAPTION_MAX_CHARS = 300;

export interface ShotCandidate {
  /** Absolute media path (StoryMedia.path) — the identity key. */
  path: string;
  /** Basename shown to the model alongside the caption. */
  filename: string;
  /** Raw sidecar caption text ("" when the image ships uncaptioned). */
  caption: string;
}

export interface ShotResult {
  /** Chosen candidate path, or null = keep the current image. */
  path: string | null;
  /** Index into the candidates array (−1 when path is null). */
  index: number;
  /** One-sentence diagnostic for the transparency log. */
  reasoning: string;
}

export interface ShotCallOptions {
  timeout?: number;
}

const SYSTEM_PROMPT = `You pick the single image that best fits the current story moment.

Given the moment and a numbered list of images (filename — caption), answer with the NUMBER of the best-fitting image.

Rules:
- Match the moment's tone, intensity, and action to the caption (and filename when there is no caption).
- The images all show the same character in the same context; judge what DIFFERS between them — pose, effort, expression, framing.
- Respond with the number only. No words, no punctuation.`;

/** Single-line, length-capped caption for the prompt list. */
function compactCaption(caption: string): string {
  const oneLine = caption.replace(/\s+/g, " ").trim();
  return oneLine.length > CAPTION_MAX_CHARS ? `${oneLine.slice(0, CAPTION_MAX_CHARS)}…` : oneLine;
}

/**
 * The exact text the embedding backend ranks for a candidate: its compacted
 * caption, or the filename stem when uncaptioned. Exported so a caller can
 * pre-warm `embed_rank`'s per-text cache with byte-identical strings
 * (`# media_per_line:` does, right after its search builds the pool).
 */
export function shotCandidateText(c: ShotCandidate): string {
  const cap = compactCaption(c.caption);
  return cap || c.filename.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ");
}

/** Trivial-pool short-circuit shared by both backends; null = proceed to rank. */
function trivialPick(query: string, candidates: ShotCandidate[]): ShotResult | null {
  if (candidates.length === 0) {
    return { path: null, index: -1, reasoning: "No candidate images in the shot pool." };
  }
  if (candidates.length === 1) {
    return { path: candidates[0].path, index: 0, reasoning: "Single candidate — no ranking needed." };
  }
  if (!query.trim()) {
    return { path: null, index: -1, reasoning: "Empty shot query — keeping current image." };
  }
  return null;
}

/**
 * Embedding backend (mode A): cosine-rank the query against each candidate's
 * caption (falling back to the filename stem for uncaptioned images) with the
 * local BGE embedder — no LLM call, near-instant. THROWS when the embedder is
 * unavailable; the caller degrades to the slot-1 LLM ranker (`selectShot`).
 */
export async function selectShotByEmbedding(
  query: string,
  candidates: ShotCandidate[]
): Promise<ShotResult> {
  const trivial = trivialPick(query, candidates);
  if (trivial) return trivial;

  const texts = candidates.map(shotCandidateText);

  const scores = await embedRank(query.trim(), texts); // throws → caller falls back
  if (scores.length !== candidates.length) {
    throw new Error(`embed_rank returned ${scores.length} scores for ${candidates.length} texts`);
  }

  let best = 0;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i] > scores[best]) best = i;
  }
  return {
    path: candidates[best].path,
    index: best,
    reasoning: `Embedding match #${best + 1} (${candidates[best].filename}, cos ${scores[best].toFixed(3)}) for "${query.trim()}".`,
  };
}

/**
 * Pick the candidate whose caption best matches `query`. Trivial pools skip
 * the LLM (0 → null, 1 → that image). Never rejects; null = keep current.
 */
export async function selectShot(
  query: string,
  candidates: ShotCandidate[],
  opts?: ShotCallOptions
): Promise<ShotResult> {
  const trivial = trivialPick(query, candidates);
  if (trivial) return trivial;

  const trimmed = query.trim();
  const list = candidates
    .map((c, i) => {
      const cap = compactCaption(c.caption);
      return `${i + 1}. ${c.filename}${cap ? ` — ${cap}` : ""}`;
    })
    .join("\n");
  const userPrompt = `Moment: ${trimmed}\n\nImages:\n${list}\n\nAnswer with the best image's number (1-${candidates.length}).`;
  const timeoutMs = opts?.timeout ?? DEFAULT_TIMEOUT_MS;

  console.log(`[Shot] query="${trimmed}" | ${candidates.length} candidates`);

  try {
    const response = await new Promise<string>((resolve, reject) => {
      const handle = setTimeout(() => reject(new Error("shot selector timed out")), timeoutMs);
      simpleCompletion(userPrompt, SYSTEM_PROMPT, 0.1, SHOT_MAX_TOKENS, {
        idSlot: SHOT_SLOT,
        cachePrompt: false, // forced — see file header
        // Just the number, in range; the token scan below reads it.
        responseFormat: integerRangeFormat("shot_number", 1, candidates.length),
      }).then(
        (r) => {
          clearTimeout(handle);
          resolve(r);
        },
        (e) => {
          clearTimeout(handle);
          reject(e);
        }
      );
    });
    console.log(`[Shot] raw response: "${response}"`);

    const cleaned = stripCodeFence(response);

    // 1) Scan tokens for an in-range number (models may echo "Image 3" etc.).
    const tokens = cleaned.split(/[\s\W]+/).filter((t) => t.length > 0);
    for (const token of tokens) {
      if (/^\d+$/.test(token)) {
        const n = parseInt(token, 10);
        if (n >= 1 && n <= candidates.length) {
          return {
            path: candidates[n - 1].path,
            index: n - 1,
            reasoning: `Picked #${n} (${candidates[n - 1].filename}) for "${trimmed}".`,
          };
        }
      }
    }

    // 2) Recovery: a mentioned filename (with or without extension).
    const lowered = cleaned.toLowerCase();
    const byName = candidates.findIndex((c) => {
      const base = c.filename.toLowerCase();
      const stem = base.replace(/\.[a-z0-9]+$/i, "");
      return lowered.includes(base) || (stem.length > 2 && lowered.includes(stem));
    });
    if (byName !== -1) {
      return {
        path: candidates[byName].path,
        index: byName,
        reasoning: `Recovered filename match #${byName + 1} (${candidates[byName].filename}) for "${trimmed}".`,
      };
    }

    return { path: null, index: -1, reasoning: `No usable pick in response "${response}" — keeping current image.` };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { path: null, index: -1, reasoning: `Shot selector error (${reason}) — keeping current image.` };
  }
}
