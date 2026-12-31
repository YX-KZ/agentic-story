/**
 * LLM-based Media Selection
 *
 * Replaces keyword scoring with LLM semantic matching for media queries.
 * Falls back to keyword scorer (calculateMatchScore) on LLM failure.
 */

import { simpleCompletion } from "$lib/bridge";
import type { StoryMedia } from "$lib/bridge";
import { stripCodeFence } from "$lib/dialoguePrompt";
import { calculateMatchScore } from "$lib/mediaService";

/** What the selector sees — just an id and description, no display URLs or paths */
export interface MediaCandidate {
  id: string;          // filename (stable identifier)
  description: string; // full sidecar .txt content
}

/** What the selector returns */
export interface MediaSelectionResult {
  match: string | null;  // filename of best match, or null
  confidence: number;    // 0.0 to 1.0
  reasoning: string;     // one-sentence explanation
}

/** Optional configuration */
export interface MediaSelectionOptions {
  exclude?: string[];    // from media_not tag
  timeout?: number;      // ms, default 10000
}

/** Helper slot — never 3+ (dialogue). @see AGENTS.md §4 */
const MEDIA_SELECTION_SLOT = 1;
const MEDIA_SELECTOR_MAX_TOKENS = 200;

const SYSTEM_PROMPT = `You are a media selector for an interactive story. Given a search query and available media files with descriptions, pick the single best matching file.

Rules:
- The query defines what is desired — select the candidate that best matches the QUERY
- Judge by semantic meaning, not just keyword overlap
- "a happy person" matches a smiling portrait even if "happy" isn't in the description
- If the query asks for a specific framing or composition (e.g., "cropped head", "body only"), select images that HAVE that attribute
- Do not invent constraints that are not in the query
- Reject candidates whose descriptions explicitly contradict the query
- Respect exclusions — if the query excludes something, that content must score near 0.0
- Confidence: 1.0 = perfect match, 0.0 = completely wrong
- If nothing is a reasonable match, return match as null
- Keep reasoning to one short sentence only
- Do not mention alternatives
- Do not repeat the query
- Return ONLY valid JSON, no other text

Output format (use these exact keys):
{"match": "filename.jpg", "confidence": 0.85, "reasoning": "One sentence explanation."}`;

/**
 * Select the best media match using LLM semantic understanding.
 * Falls back to keyword scoring on any failure.
 */
export async function selectMedia(
  query: string,
  candidates: MediaCandidate[],
  options?: MediaSelectionOptions
): Promise<MediaSelectionResult> {
  // 0 candidates — skip LLM entirely
  if (candidates.length === 0) {
    return { match: null, confidence: 0, reasoning: "No candidates available." };
  }

  const timeoutMs = options?.timeout ?? 10000;

  // Build JSON input for the LLM
  const input = {
    query,
    exclude: options?.exclude ?? [],
    candidates: candidates.map(c => ({ id: c.id, description: c.description })),
  };

  const userPrompt = "```json\n" + JSON.stringify(input, null, 2) + "\n```";

  console.log("[LLM Media] Prompt:", userPrompt);

  try {
    // Race the LLM call against a timeout
    const response = await Promise.race([
      simpleCompletion(userPrompt, SYSTEM_PROMPT, 0.1, MEDIA_SELECTOR_MAX_TOKENS, {
        idSlot: MEDIA_SELECTION_SLOT,
        cachePrompt: false,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("LLM media selection timed out")), timeoutMs)
      ),
    ]);

    console.log("[LLM Media] Response:", response);

    // Strip code fences if present, then parse JSON
    const cleaned = extractJsonObject(response);

    const parsed = JSON.parse(cleaned);

    // Validate the response shape
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("LLM returned non-object");
    }

    // Accept "match" (expected) or "id" (common LLM mistake — echoes input key)
    const matchId: string | null = parsed.match ?? parsed.id ?? null;
    const confidence: number = typeof parsed.confidence === "number" ? parsed.confidence : 0;
    const reasoning: string = typeof parsed.reasoning === "string" ? parsed.reasoning : "";

    // If LLM returned a match, verify it exists in the candidate list
    if (matchId !== null) {
      const exists = candidates.some(c => c.id === matchId);
      if (!exists) {
        console.warn("[LLM Media] LLM returned unknown filename:", matchId);
        return { match: null, confidence: 0, reasoning: "LLM returned a filename not in candidates." };
      }
    }

    return { match: matchId, confidence, reasoning };
  } catch (err) {
    // Fallback to keyword scorer
    const reason = err instanceof Error ? err.message : String(err);
    console.warn("[LLM Media] Falling back to keyword scorer:", reason);

    return keywordFallback(query, candidates, options?.exclude, reason);
  }
}

function extractJsonObject(text: string): string {
  const cleaned = stripCodeFence(text);

  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    return cleaned.slice(start, end + 1);
  }
  return cleaned;
}

/**
 * Keyword-based fallback using calculateMatchScore from mediaService.
 * Returns the best scoring candidate, or null if none score > 0.
 */
function keywordFallback(
  query: string,
  candidates: MediaCandidate[],
  exclude?: string[],
  failureReason?: string,
): MediaSelectionResult {
  // Build minimal StoryMedia objects for the keyword scorer
  let best: { id: string; score: number } | null = null;

  for (const c of candidates) {
    const fakeMedia: StoryMedia = {
      filename: c.id,
      path: "",
      description_path: null,
      media_type: "Image",
    };

    let score = calculateMatchScore(query, fakeMedia);

    // Apply exclusion penalty
    if (exclude && exclude.length > 0) {
      const descLower = (c.description ?? "").toLowerCase();
      const fnameLower = c.id.toLowerCase();
      for (const term of exclude) {
        if (descLower.includes(term.toLowerCase()) || fnameLower.includes(term.toLowerCase())) {
          score = 0;
          break;
        }
      }
    }

    if (best === null || score > best.score) {
      best = { id: c.id, score };
    }
  }

  if (best && best.score > 0) {
    return {
      match: best.id,
      confidence: Math.min(best.score / 100, 1.0), // normalize keyword score to 0-1
      reasoning: `Keyword fallback (${failureReason ?? "unknown error"}).`,
    };
  }

  return {
    match: null,
    confidence: 0,
    reasoning: `No keyword match found (${failureReason ?? "unknown error"}).`,
  };
}
