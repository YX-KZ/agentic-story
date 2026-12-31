/**
 * Video planner — the search door for `# media_type: video`.
 *
 * The CLIP/SigLIP index holds PHOTOS only (`discover_images` keeps
 * `crate::fs::is_image` files), and the VLM never describes videos, so a
 * `planMedia` search can never return a video. A video's searchable
 * representation is text: its sidecar (`clip.mp4.txt` / `clip.txt`, written
 * by hand — the same lazy `read_media_descriptions` read as photos) plus the
 * words of its filename. This planner ranks the in-scope videos against the
 * query with the local text embedder (`embed_rank`, the `# shot:` backend —
 * no LLM call, no slot), and degrades to a keyword overlap when the embedder
 * is unavailable.
 *
 * `media_not` terms: a video whose text contains a term as a whole word is
 * dropped (the deterministic stand-in for the photo path's LLM blocker); with
 * the embedder, every survivor is also penalised by its strongest term,
 * `score − 0.3 × similarity` (the photo description side's strength,
 * `TEXT_NEGATIVE_WEIGHT` in media_index.rs).
 *
 * Returns a `MediaPlannerResult` (`source: "text"`, `confidenceSource:
 * "text_similarity"`) so the media controller treats it exactly like a photo
 * search: same threshold check, same no-match broadening, same playlist seed.
 * Identity is the full path throughout.
 */

import { embedRank, readDescriptionMap, type StoryMedia } from "$lib/bridge";
import { addLogEntry } from "$lib/stores/transparencyStore";
import type { MediaPlannerResult } from "$lib/mediaPlanner";
import type { ValidCandidate } from "$lib/mediaPlaylist";

/** Videos returned as the result + playlist seed (the photo planner's top-k). */
const VIDEO_TOP_K = 7;
/** Most videos ranked per search (each costs one cached text embedding). */
export const VIDEO_POOL_CAP = 200;
/** `read_media_descriptions` accepts at most this many paths per call. */
const DESCRIPTION_BATCH = 64;
/** Text per video handed to the embedder (the index's description cap). */
const VIDEO_TEXT_MAX_CHARS = 1500;
/** `media_not` penalty strength — media_index.rs `TEXT_NEGATIVE_WEIGHT`. */
const TEXT_NEGATIVE_WEIGHT = 0.3;

export interface VideoPlanOptions {
  /** `media_not` terms (already split on commas). */
  exclude?: string[];
  topK?: number;
}

/** Filename words: "rainy_street-02.mp4" → "rainy street 02". */
export function filenameWords(filename: string): string {
  return filename
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The text a video is searched by: filename words, then its sidecar. */
export function videoSearchText(filename: string, description: string | undefined): string {
  const words = filenameWords(filename);
  const desc = (description ?? "").replace(/\s+/g, " ").trim();
  const text = desc ? `${words}. ${desc}` : words;
  return text.length > VIDEO_TEXT_MAX_CHARS ? text.slice(0, VIDEO_TEXT_MAX_CHARS) : text;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when `term` appears in `text` as a whole word/phrase (case-insensitive). */
export function containsTerm(text: string, term: string): boolean {
  const t = term.trim();
  if (!t) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(t)}($|[^\\p{L}\\p{N}])`, "iu").test(text);
}

/** Keyword fallback: the share of query words (3+ letters) found in the text. */
export function keywordScore(query: string, text: string): number {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
  if (terms.length === 0) return 0;
  const hits = terms.filter((w) => containsTerm(text, w)).length;
  return hits / terms.length;
}

function noMatch(reasoning: string, candidates: MediaPlannerResult["candidates"] = []): MediaPlannerResult {
  return {
    filename: null,
    path: null,
    confidence: 0,
    selectionConfidence: 0,
    confidenceSource: "none",
    reasoning,
    source: "none",
    candidates,
  };
}

/**
 * Rank `videos` (already scoped and type-filtered by the caller) for `query`.
 * Never throws: an embedder failure degrades to keyword overlap.
 */
export async function planVideoMedia(
  query: string,
  videos: StoryMedia[],
  options: VideoPlanOptions = {}
): Promise<MediaPlannerResult> {
  const pool = videos.filter((v) => v.media_type === "Video").slice(0, VIDEO_POOL_CAP);
  if (pool.length === 0) {
    return noMatch("No videos in the search scope (the image index holds photos only; videos are matched by their sidecar text and filename).");
  }

  // Lazy descriptions, as for photos: read only these videos' sidecars.
  const descriptions = new Map<string, string>();
  const withSidecar = pool.filter((v) => v.description_path).map((v) => v.path);
  for (let i = 0; i < withSidecar.length; i += DESCRIPTION_BATCH) {
    const read = await readDescriptionMap(withSidecar.slice(i, i + DESCRIPTION_BATCH));
    for (const [path, text] of read) descriptions.set(path, text);
  }
  const texts = pool.map((v) => videoSearchText(v.filename, descriptions.get(v.path)));

  const exclude = (options.exclude ?? []).map((t) => t.trim()).filter((t) => t.length > 0);
  const blocked = new Set<number>();
  texts.forEach((text, i) => {
    if (exclude.some((term) => containsTerm(text, term))) blocked.add(i);
  });

  let scores: number[];
  let method: "embedding" | "keyword";
  try {
    scores = await embedRank(query.trim(), texts);
    if (scores.length !== texts.length) {
      throw new Error(`embed_rank returned ${scores.length} scores for ${texts.length} texts`);
    }
    for (const term of exclude) {
      const neg = await embedRank(term, texts);
      neg.forEach((s, i) => {
        scores[i] = scores[i] - TEXT_NEGATIVE_WEIGHT * Math.max(0, s);
      });
    }
    method = "embedding";
  } catch (err) {
    console.warn("[VideoPlanner] text embedder unavailable — keyword match:", err);
    scores = texts.map((t) => keywordScore(query, t));
    method = "keyword";
  }

  const ranked = pool
    .map((video, i) => ({ video, i, score: scores[i] }))
    .filter((r) => !blocked.has(r.i))
    // A keyword score of 0 shares no word with the query — not a match.
    .filter((r) => method === "embedding" || r.score > 0)
    .sort((a, b) => b.score - a.score || a.video.filename.localeCompare(b.video.filename));

  const topK = options.topK ?? VIDEO_TOP_K;
  const top = ranked.slice(0, topK);
  const candidates = top.map((r) => ({
    filename: r.video.filename,
    path: r.video.path,
    similarity: parseFloat(r.score.toFixed(3)),
  }));

  addLogEntry({
    timestamp: new Date().toISOString(),
    category: "media",
    severity: method === "embedding" ? "safe" : "warning",
    source: "media_planner",
    message:
      `Video search for "${query}" ranked ${pool.length} video${pool.length === 1 ? "" : "s"} by ` +
      `${method === "embedding" ? "description/filename text (embedding)" : "keyword overlap (text embedder unavailable)"}` +
      `${blocked.size > 0 ? `; ${blocked.size} dropped by media_not` : ""}`,
    details: {
      query,
      method,
      exclude,
      pool: pool.length,
      described: descriptions.size,
      blocked: [...blocked].map((i) => pool[i].path),
      candidates,
    },
  });

  const best = top[0];
  if (!best) {
    return noMatch(
      blocked.size === pool.length
        ? "Every video in scope was excluded by media_not."
        : "No video's sidecar text or filename shares a word with the query (text embedder unavailable).",
      candidates
    );
  }

  const validCandidates: ValidCandidate[] = top.map((r) => {
    const c: ValidCandidate = { filename: r.video.filename, path: r.video.path, score: r.score };
    const d = descriptions.get(r.video.path);
    if (d) c.description = d;
    return c;
  });

  return {
    filename: best.video.filename,
    path: best.video.path,
    confidence: best.score,
    selectionConfidence: best.score,
    confidenceSource: "text_similarity",
    reasoning:
      `Best video by ${method === "embedding" ? "text similarity" : "keyword overlap"} ` +
      `(${best.score.toFixed(3)}) to "${query.trim()}"` +
      `${descriptions.has(best.video.path) ? "" : " — matched on the filename only (no sidecar)"}.`,
    source: "text",
    description: descriptions.get(best.video.path) ?? null,
    candidates,
    validCandidates,
  };
}
