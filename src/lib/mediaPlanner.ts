/**
 * Media Planner — CLIP retrieval + two-pass LLM refinement.
 *
 * Flow:
 * 1. CLIP search (CPU, instant) → broad candidate pool
 * 2. Sidecar read for those candidates only (lazy descriptions, 2026-10-03:
 *    nothing reads every `.txt` at story/character load)
 * 3. Blocker pass (GPU, slot 1) → semantic exclude filtering
 * 4. Ranker pass (GPU, slot 1) → best positive match among survivors
 *
 * Falls back to CLIP-only ranking if the LLM is unavailable, invalid, or times out.
 */

import {
  searchMedia,
  getClipStatus,
  simpleCompletion,
  readDescriptionMap,
  type ClipSearchResult,
} from "$lib/bridge";
import type { MediaCandidate } from "$lib/llmMediaSelector";
import { stripCodeFence } from "$lib/dialoguePrompt";
import { pathInAllowedFolders } from "$lib/mediaService";
import { addLogEntry } from "$lib/stores/transparencyStore";
import { buildValidCandidates, type ValidCandidate } from "./mediaPlaylist";

export interface MediaPlannerResult {
  filename: string | null;
  path: string | null;
  confidence: number;
  selectionConfidence: number;
  /** `text_similarity` = a `# media_type: video` search (see videoPlanner.ts). */
  confidenceSource: "clip_similarity" | "llm_positive_match" | "text_similarity" | "none";
  reasoning: string;
  /** `text` = videos ranked by description/filename text (videoPlanner.ts) —
   *  the image index holds photos only. */
  source: "clip+llm" | "clip-only" | "text" | "none";
  /**
   * Sidecar text of the selected media, read lazily for the CLIP candidates
   * (null when the match has no sidecar or nothing matched). Feeds
   * `last_media_description` so the character can describe what is shown.
   */
  description?: string | null;
  /**
   * True when the pipeline failed because LLM-echoed labels could not be
   * resolved back to candidate paths (even via basename fallback) — a
   * round-trip failure, not "nothing fits". Callers should keep the current
   * media rather than clearing it.
   */
  matchUnresolved?: boolean;
  /** Top CLIP candidates with similarity scores (for debugging/transparency) */
  candidates?: {
    filename: string;
    path: string;
    similarity: number;
    rawSimilarity?: number;
    negativeSimilarity?: number;
    negativePenalty?: number;
  }[];
  /**
   * The accepted (non-blocked) candidates in selection order — the media that
   * survived CLIP + the LLM blocker. Powers the cyclable media playlist
   * (media_next / media_prev). The first entry is the selected match.
   */
  validCandidates?: ValidCandidate[];
}

export interface CandidateEvaluation {
  /** Full path — the correlation key. */
  path: string;
  /** Bare filename — for display only. */
  filename: string;
  blocked: boolean;
  block_reasons: string[];
  block_evidence: string[];
  positive_match: number | null;
  blocker_notes: string;
  ranker_notes: string;
  blocker_skipped: boolean;
  ranker_skipped: boolean;
}

export interface BlockerCandidateEvaluation {
  /** Full path — the correlation key (resolved from the LLM's echoed label). */
  path: string;
  /** Bare filename — for display only. */
  filename: string;
  blocked: boolean;
  block_reasons: string[];
  block_evidence: string[];
  notes: string;
  skipped?: boolean;
}

interface RankerCandidateEvaluation {
  /** Full path — the correlation key (resolved from the LLM's echoed label). */
  path: string;
  /** Bare filename — for display only. */
  filename: string;
  positive_match: number | null;
  notes: string;
  skipped?: boolean;
}

export interface BlockerLlmResponse {
  reasoning?: string;
  evaluations?: BlockerCandidateEvaluation[];
}

export interface RankerLlmResponse {
  match?: string | null;
  /** True when the LLM named a match but its label failed to resolve to any
   *  candidate path (round-trip failure — distinct from "no match"). */
  matchUnresolved?: boolean;
  reasoning?: string;
  evaluations?: RankerCandidateEvaluation[];
}

export interface ScoredEvaluation {
  evaluation: CandidateEvaluation;
  clipSimilarity: number;
  rawSimilarity?: number;
  negativeSimilarity?: number;
  negativePenalty?: number;
  accepted: boolean;
  selected: boolean;
}

/** Pipeline phase names for progress tracking. */
export type MediaPlannerPhase =
  | "clip_search"
  | "description_read"
  | "blocker_prompt"
  | "blocker_inference"
  | "blocker_parse"
  | "ranker_prompt"
  | "ranker_inference"
  | "ranker_parse"
  | "scoring"
  | "done";

/** Timing record for a completed phase. */
export interface PhaseTiming {
  phase: MediaPlannerPhase;
  startMs: number;
  endMs: number;
  durationMs: number;
}

/** Captures intermediate pipeline data for debugging/inspection without changing behavior. */
export interface MediaPlannerTrace {
  clipResults: ClipSearchResult[];
  blockerPrompt: string | null;
  blockerRawResponse: string | null;
  blockerParsed: BlockerLlmResponse | null;
  rankerPrompt: string | null;
  rankerRawResponse: string | null;
  rankerParsed: RankerLlmResponse | null;
  evaluations: ScoredEvaluation[] | null;
  /** Timing for each completed phase. */
  phases: PhaseTiming[];
  /** Total wall-clock time in ms (set when pipeline finishes). */
  totalMs: number | null;
  /** Called when a new phase starts — use for live progress UI. */
  onPhase?: (phase: MediaPlannerPhase) => void;
  /** Called when CLIP results are available (before LLM passes). */
  onClipResults?: (results: ClipSearchResult[]) => void;
  /** Called when blocker pass completes — provides set of blocked filenames. */
  onBlockerDone?: (blocked: Set<string>) => void;
  /** Called when ranker pass completes — provides scored evaluations. */
  onRankerDone?: (evaluations: ScoredEvaluation[]) => void;
}

/** Create a fresh trace object with empty defaults. */
export function createMediaPlannerTrace(
  onPhase?: (phase: MediaPlannerPhase) => void
): MediaPlannerTrace {
  return {
    clipResults: [],
    blockerPrompt: null,
    blockerRawResponse: null,
    blockerParsed: null,
    rankerPrompt: null,
    rankerRawResponse: null,
    rankerParsed: null,
    evaluations: null,
    phases: [],
    totalMs: null,
    onPhase,
  };
}

export interface MediaPlannerOptions {
  /** Negative query for CLIP (e.g., "animals with humans") */
  negative?: string;
  /** Exclusion terms for LLM */
  exclude?: string[];
  /**
   * Candidate descriptions keyed by full path — a **test/tool override**.
   * When absent (the player's path) the planner reads the CLIP top-k's
   * sidecars itself via `readDescriptionMap` (lazy descriptions).
   */
  candidates?: MediaCandidate[];
  /** How many CLIP hits to fetch and consider (default 7, DEFAULT_TOP_K) */
  topK?: number;
  /**
   * Pool mode (`# media_count:` / `# media_per_line:`): return the surviving
   * CLIP hits in score order as the playlist and make NO ranker call — the
   * ranker's fixed output budget can't evaluate 30 candidates, and a per-line
   * reaction pick replaces its choice on the first line anyway. The blocker
   * still runs when `exclude` terms are given.
   */
  poolOnly?: boolean;
  /** Scene context for LLM (beat description, mood, etc.) */
  sceneContext?: string;
  /** LLM timeout in ms (default 30000) */
  timeout?: number;
  /** Restrict CLIP results to these folder paths. Undefined = search all. */
  allowedFolders?: string[];
  /** Skip LLM refinement, use CLIP ranking only */
  clipOnly?: boolean;
  /**
   * `false` = image-only search for this call. Hybrid (image + description)
   * is always on otherwise; this is the Media Search Tester's debug A/B arm
   * and is honoured in development builds only.
   */
  hybrid?: boolean;
  /**
   * `media_not` strength on the image side / description side for this call
   * (Media Search Tester sliders; honoured in development builds only).
   */
  negativeWeight?: number;
  textNegativeWeight?: number;
  /** Description weight in the hybrid fusion (tester slider; dev builds only). */
  textRrfWeight?: number;
  /** Optional trace collector — captures intermediate pipeline data without changing behavior */
  trace?: MediaPlannerTrace;
}

/** Helper: begin a phase, notify callback, return a function to end it. */
function phaseTracker(trace: MediaPlannerTrace | undefined) {
  const pipelineStart = performance.now();
  return {
    start(phase: MediaPlannerPhase): () => void {
      if (!trace) return () => {};
      const startMs = performance.now();
      trace.onPhase?.(phase);
      return () => {
        const endMs = performance.now();
        trace.phases.push({
          phase,
          startMs: startMs - pipelineStart,
          endMs: endMs - pipelineStart,
          durationMs: endMs - startMs,
        });
      };
    },
    finish() {
      if (trace) {
        trace.totalMs = performance.now() - pipelineStart;
        trace.onPhase?.("done");
      }
    },
  };
}

const DEFAULT_TOP_K = 7;
const DEFAULT_MAIN_PLANNER_TIMEOUT_MS = 30_000;
/** Pool mode: the blocker evaluates every kept hit, so its wall-clock budget
 *  grows with the pool (30 candidates ≈ 90 s on the min-spec 26B). */
const POOL_BLOCKER_MS_PER_CANDIDATE = 3_000;
const DEFAULT_CLIP_FALLBACK_THRESHOLD = 0.11;
const PLANNER_DESCRIPTION_MAX_CHARS = 700;
/**
 * Helper slot (short uncached calls). Never 3+: those are the characters'
 * dialogue slots, and an uncached planner prompt there evicts that
 * character's cached system prompt. @see AGENTS.md §4
 */
const MEDIA_SELECTION_SLOT = 1;
const BLOCKER_TOKENS_PER_CANDIDATE = 150;
const BLOCKER_BASE_TOKENS = 100;
const RANKER_MAX_TOKENS = 500;

const BLOCKER_SYSTEM = `You decide which candidates to exclude. Read each candidate's description carefully. Think semantically — synonyms and closely related concepts count (e.g. "grin", "smile", "beaming" all mean the same thing). Block if the description conveys an excluded concept, even in different words. block_evidence must quote the relevant phrase from the description. If nothing in the description relates to an excluded concept, set blocked to false.

Set "filename" to the candidate's exact identifier as listed — copy it verbatim, including any folder path (e.g. "outfit/01/front.jpg").

Return minified JSON:
{"reasoning":"short summary","evaluations":[{"filename":"outfit/01/front.jpg","blocked":false,"block_reasons":[],"block_evidence":[],"notes":"short note"}]}`;

const RANKER_SYSTEM = `You are a media ranker. Your job is ONLY to pick the best remaining candidate for the positive query.

Use the Query semantically:
- Treat paraphrases and normal user wording variations as equivalent when reasonable.
- Score how well each candidate matches the positive request using the full 0.0-1.0 range.
- Do not reconsider exclude terms. The listed candidates already passed the blocker stage.
- Pick the best candidate even if no option is perfect.
- Return match as an empty string only if none of the candidates are plausibly relevant.
- "match" and each "filename" must be a candidate's exact identifier as listed — copy it verbatim, including any folder path (e.g. "outfit/01/front.jpg").
- IMPORTANT: Keep all text fields extremely brief. "notes" must be under 15 words. "reasoning" must be one sentence.

Return minified JSON on one line with this exact shape:
{"match":"outfit/01/front.jpg","reasoning":"short reason","evaluations":[{"filename":"outfit/01/front.jpg","positive_match":0.72,"notes":"short note"}]}`;

const BLOCKER_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "media_blocker_response",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        reasoning: { type: "string", maxLength: 150 },
        evaluations: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              filename: { type: "string", maxLength: 120 },
              blocked: { type: "boolean" },
              block_reasons: {
                type: "array",
                items: { type: "string", maxLength: 80 },
                maxItems: 3,
              },
              block_evidence: {
                type: "array",
                items: { type: "string", maxLength: 80 },
                maxItems: 3,
              },
              notes: { type: "string", maxLength: 100 },
            },
            required: [
              "filename",
              "blocked",
              "block_reasons",
              "block_evidence",
              "notes",
            ],
          },
        },
      },
      required: ["reasoning", "evaluations"],
    },
  },
} as const;

const RANKER_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "media_ranker_response",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        match: { type: "string", maxLength: 120 },
        reasoning: { type: "string", maxLength: 150 },
        evaluations: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              filename: { type: "string", maxLength: 120 },
              positive_match: {
                type: "number",
                minimum: 0,
                maximum: 1,
              },
              notes: { type: "string", maxLength: 100 },
            },
            required: ["filename", "positive_match", "notes"],
          },
        },
      },
      required: ["match", "reasoning", "evaluations"],
    },
  },
} as const;

/** Bare filename from a path: "a/b/c.png" → "c.png". */
function basenameOf(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

/**
 * Build short, unique, human-readable labels for a set of unique candidate
 * paths by stripping their longest common directory prefix.
 *
 * The full path is the canonical correlation key everywhere in the planner; the
 * label is only what the media-selection LLM is shown and echoes back. Stripping
 * the shared prefix keeps labels short (so they fit the response schema and a
 * small local model reproduces them reliably) while staying unique — e.g.
 * `outfit/01/front.png` vs `outfit/02/front.png` instead of two bare `front.png`.
 */
function compactLabels(paths: string[]): {
  labelByPath: Map<string, string>;
  pathByLabel: Map<string, string>;
} {
  const norm = paths.map((p) => p.replace(/\\/g, "/"));
  let prefixLen = 0;
  if (norm.length > 0) {
    let prefix = norm[0];
    for (const p of norm.slice(1)) {
      let i = 0;
      while (i < prefix.length && i < p.length && prefix[i] === p[i]) i++;
      prefix = prefix.slice(0, i);
    }
    const cut = prefix.lastIndexOf("/");
    prefixLen = cut >= 0 ? cut + 1 : 0;
  }
  const labelByPath = new Map<string, string>();
  const pathByLabel = new Map<string, string>();
  paths.forEach((orig, i) => {
    let label = norm[i].slice(prefixLen) || norm[i];
    // Guard against an unlikely label collision after prefix stripping.
    if (pathByLabel.has(label)) label = norm[i];
    labelByPath.set(orig, label);
    pathByLabel.set(label, orig);
  });
  return { labelByPath, pathByLabel };
}

/**
 * Build the resolver from an LLM-echoed label back to the canonical full path.
 *
 * Exact label lookup first. On a miss, a **unique-basename fallback**: small
 * local models sometimes echo just the filename, flip separators, or drop the
 * label's folder prefix — if exactly one candidate shares the basename, that's
 * unambiguous. Anything still unresolved (unknown or ambiguous) returns null,
 * and every fallback/miss is recorded in `notes` so the caller can log a
 * Transparency warning instead of silently dropping the LLM's answer.
 */
export function makeLabelResolver(pathByLabel: Map<string, string>): {
  resolve: (label: unknown) => string | null;
  notes: string[];
} {
  const notes: string[] = [];
  const resolve = (label: unknown): string | null => {
    if (typeof label !== "string") return null;
    const trimmed = label.trim();
    if (trimmed === "" || trimmed.toLowerCase() === "none") return null;
    const exact = pathByLabel.get(trimmed);
    if (exact) return exact;

    const wanted = trimmed.replace(/\\/g, "/").split("/").pop() ?? trimmed;
    const matches: string[] = [];
    for (const path of pathByLabel.values()) {
      const base = path.replace(/\\/g, "/").split("/").pop();
      if (base === wanted && !matches.includes(path)) matches.push(path);
    }
    if (matches.length === 1) {
      notes.push(`label "${trimmed}" resolved by basename fallback → ${matches[0]}`);
      return matches[0];
    }
    notes.push(
      matches.length === 0
        ? `label "${trimmed}" did not match any candidate — dropped`
        : `label "${trimmed}" is ambiguous (${matches.length} candidates share the basename) — dropped`
    );
    return null;
  };
  return { resolve, notes };
}

/**
 * The planner's vector-search step on its own (no LLM passes): same folder
 * scope, top-K and overrides as `planMedia`. The Media Search Tester re-runs
 * it live while its media_not strength sliders move.
 */
export async function searchCandidates(
  query: string,
  options?: MediaPlannerOptions
): Promise<ClipSearchResult[]> {
  const topK = options?.topK ?? DEFAULT_TOP_K;
  const folders =
    options?.allowedFolders && options.allowedFolders.length > 0 ? options.allowedFolders : undefined;
  // The tester's overrides (hybrid A/B, negative strengths) are only passed
  // when set; otherwise the backend follows the setting and shipped values.
  const overridden =
    options?.hybrid !== undefined ||
    options?.negativeWeight !== undefined ||
    options?.textNegativeWeight !== undefined ||
    options?.textRrfWeight !== undefined;
  return overridden
    ? searchMedia(
        query,
        options?.negative,
        topK,
        folders,
        options?.hybrid,
        options?.negativeWeight,
        options?.textNegativeWeight,
        options?.textRrfWeight
      )
    : searchMedia(query, options?.negative, topK, folders);
}

/**
 * Select the best media for a query using CLIP + optional LLM refinement.
 */
export async function planMedia(
  query: string,
  options?: MediaPlannerOptions
): Promise<MediaPlannerResult> {
  // The folder restriction is applied inside the Rust search (rows scored
  // only under `allowedFolders`), so the top-K is always in scope and a
  // small outfit folder never comes back empty after filtering.
  const topK = options?.topK ?? DEFAULT_TOP_K;
  const timeoutMs =
    options?.timeout ??
    (options?.poolOnly
      ? Math.max(DEFAULT_MAIN_PLANNER_TIMEOUT_MS, POOL_BLOCKER_MS_PER_CANDIDATE * topK)
      : DEFAULT_MAIN_PLANNER_TIMEOUT_MS);
  const excludeTerms = normalizeExcludeTerms(options?.exclude);
  const candidateMap = new Map(
    (options?.candidates ?? []).map((candidate) => [candidate.id, candidate.description])
  );
  const pt = phaseTracker(options?.trace);

  let clipAvailable = false;
  try {
    const status = await getClipStatus();
    clipAvailable = status.loaded;
  } catch {
    clipAvailable = false;
  }

  if (!clipAvailable) {
    pt.finish();
    return noClipAvailable();
  }

  // Step 1: CLIP search
  const endClip = pt.start("clip_search");
  let clipResults: ClipSearchResult[];
  try {
    clipResults = await searchCandidates(query, options);
  } catch (err) {
    console.warn("[MediaPlanner] CLIP search failed:", err);
    endClip();
    pt.finish();
    return noClipAvailable();
  }
  endClip();

  if (options?.trace) {
    options.trace.clipResults = [...clipResults];
    options.trace.onClipResults?.(options.trace.clipResults);
  }

  // Short, unique labels shown to the LLM; full path stays the canonical key.
  const { labelByPath, pathByLabel } = compactLabels(clipResults.map((r) => r.path));
  const { resolve: resolvePath, notes: labelResolutionNotes } =
    makeLabelResolver(pathByLabel);

  const candidateSummary = clipResults.map((r) => ({
    filename: r.filename,
    path: r.path,
    similarity: parseFloat(r.similarity.toFixed(3)),
    rawSimilarity:
      typeof r.raw_similarity === "number"
        ? parseFloat(r.raw_similarity.toFixed(3))
        : undefined,
    negativeSimilarity:
      typeof r.negative_similarity === "number"
        ? parseFloat(r.negative_similarity.toFixed(3))
        : undefined,
    negativePenalty:
      typeof r.negative_penalty === "number"
        ? parseFloat(r.negative_penalty.toFixed(3))
        : undefined,
    // Hybrid retrieval only: why this photo made the cut.
    fusedScore:
      typeof r.fused_score === "number" ? parseFloat(r.fused_score.toFixed(4)) : undefined,
    clipRank: r.clip_rank,
    textRank: r.text_rank,
  }));

  addLogEntry({
    timestamp: new Date().toISOString(),
    category: "media",
    severity: "safe",
    source: "media_planner",
    message: `CLIP search for "${query}" returned ${clipResults.length} candidates`,
    details: {
      query,
      negative: options?.negative,
      exclude: excludeTerms,
      topK,
      candidates: candidateSummary,
    },
  });

  if (clipResults.length === 0) {
    pt.finish();
    return {
      filename: null,
      path: null,
      confidence: 0,
      selectionConfidence: 0,
      confidenceSource: "none",
      reasoning: "No images found in media index.",
      source: "none",
      candidates: [],
    };
  }

  // Lazy descriptions: story/character loads no longer read every sidecar;
  // fetch the top-k's now (one bridge call, at most 64 paths). The LLM passes
  // and the result's `description` come from this map.
  if (!options?.candidates) {
    const endRead = pt.start("description_read");
    const read = await readDescriptionMap(clipResults.map((r) => r.path));
    for (const [path, description] of read) candidateMap.set(path, description);
    endRead();
  }

  if (options?.clipOnly) {
    pt.finish();
    return clipOnlyResult(clipResults[0], candidateSummary, candidateMap);
  }

  let blockerParsed: BlockerLlmResponse | null = null;
  let blockerReasoning = "";
  let blockerEvaluations = buildDefaultBlockerEvaluations(clipResults);
  let survivorResults = [...clipResults];

  if (excludeTerms.length > 0) {
    try {
      const endPromptBuild = pt.start("blocker_prompt");
      const blockerPrompt = buildBlockerPrompt(
        clipResults,
        candidateMap,
        excludeTerms,
        options?.sceneContext,
        labelByPath
      );
      if (options?.trace) options.trace.blockerPrompt = blockerPrompt;
      endPromptBuild();

      const endInference = pt.start("blocker_inference");
      const blockerResponse = await runPlannerCompletion(
        blockerPrompt,
        BLOCKER_SYSTEM,
        BLOCKER_BASE_TOKENS + clipResults.length * BLOCKER_TOKENS_PER_CANDIDATE,
        timeoutMs,
        BLOCKER_RESPONSE_FORMAT
      );
      endInference();

      if (options?.trace) options.trace.blockerRawResponse = blockerResponse;

      const endParse = pt.start("blocker_parse");
      const cleaned = extractJsonObject(blockerResponse);
      blockerParsed = parseBlockerResponse(cleaned, resolvePath);
      blockerReasoning = blockerParsed.reasoning ?? "";
      if (options?.trace) options.trace.blockerParsed = blockerParsed;
      endParse();

      blockerEvaluations = mergeBlockerEvaluations(
        clipResults,
        blockerParsed.evaluations ?? []
      );
      survivorResults = clipResults.filter((result) => {
        const evaluation = blockerEvaluations.get(result.path);
        return !evaluation?.blocked;
      });

      // Notify UI of blocked filenames
      const blockedSet = new Set(
        clipResults
          .filter((r) => blockerEvaluations.get(r.path)?.blocked)
          .map((r) => r.filename)
      );
      options?.trace?.onBlockerDone?.(blockedSet);

      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "media",
        severity: "safe",
        source: "media_planner",
        message: `Blocker pass kept ${survivorResults.length}/${clipResults.length} candidates`,
        details: {
          query,
          exclude: excludeTerms,
          reasoning: blockerReasoning,
          evaluations: Array.from(blockerEvaluations.values()),
          rawResponse: cleaned,
        },
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn("[MediaPlanner] Blocker pass failed:", reason);
      pt.finish();
      // Pool mode keeps its playlist (unfiltered, like the single-pick
      // fallback below keeps the unfiltered top hit) rather than collapsing
      // to one image.
      if (options?.poolOnly) {
        return clipPoolResult(
          clipResults,
          candidateSummary,
          candidateMap,
          `blocker pass failed, exclusions not applied: ${reason}`
        );
      }
      return clipFallbackResult(
        clipResults,
        candidateSummary,
        `CLIP-only (blocker pass failed: ${reason})`,
        candidateMap
      );
    }
  }

  if (survivorResults.length === 0) {
    const scoredEvaluations = scoreEvaluations(
      clipResults,
      blockerEvaluations,
      buildDefaultRankerEvaluations([]),
      null
    );
    if (options?.trace) options.trace.evaluations = scoredEvaluations;
    pt.finish();
    return {
      filename: null,
      path: null,
      confidence: 0,
      selectionConfidence: 0,
      confidenceSource: "none",
      reasoning:
        blockerReasoning || "Every retrieved candidate was blocked by the exclude terms.",
      source: "none",
      candidates: candidateSummary,
    };
  }

  // Pool mode: the caller wants the CLIP-ordered survivors as a playlist, not
  // one LLM-judged pick (see MediaPlannerOptions.poolOnly).
  if (options?.poolOnly) {
    const pooled = clipPoolResult(survivorResults, candidateSummary, candidateMap, blockerReasoning);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "media",
      severity: "safe",
      source: "media_planner",
      message: `CLIP pool for "${query}": ${survivorResults.length} kept in score order (no ranker call)`,
      details: {
        query,
        exclude: excludeTerms,
        kept: survivorResults.map((r) => r.filename),
        blockerReasoning: blockerReasoning || null,
      },
    });
    pt.finish();
    return pooled;
  }

  let rankerParsed: RankerLlmResponse | null = null;
  let rankerReasoning = "";
  let rankerEvaluations = buildDefaultRankerEvaluations(survivorResults);

  try {
    const endPromptBuild = pt.start("ranker_prompt");
    const rankerPrompt = buildRankerPrompt(
      query,
      survivorResults,
      candidateMap,
      options?.sceneContext,
      labelByPath
    );
    if (options?.trace) options.trace.rankerPrompt = rankerPrompt;
    endPromptBuild();

    const endInference = pt.start("ranker_inference");
    const rankerResponse = await runPlannerCompletion(
      rankerPrompt,
      RANKER_SYSTEM,
      RANKER_MAX_TOKENS,
      timeoutMs,
      RANKER_RESPONSE_FORMAT
    );
    endInference();

    if (options?.trace) options.trace.rankerRawResponse = rankerResponse;

    const endParse = pt.start("ranker_parse");
    const cleaned = extractJsonObject(rankerResponse);
    rankerParsed = parseRankerResponse(cleaned, resolvePath);
    rankerReasoning = rankerParsed.reasoning ?? "";
    if (options?.trace) options.trace.rankerParsed = rankerParsed;
    endParse();

    rankerEvaluations = mergeRankerEvaluations(
      survivorResults,
      rankerParsed.evaluations ?? []
    );

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "media",
      severity: "safe",
      source: "media_planner",
      message: `Ranker pass evaluated ${survivorResults.length} surviving candidates`,
      details: {
        query,
        reasoning: rankerReasoning,
        match: rankerParsed.match ?? null,
        evaluations: Array.from(rankerEvaluations.values()),
        rawResponse: cleaned,
      },
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn("[MediaPlanner] Ranker pass failed:", reason);
    pt.finish();
    return clipFallbackResult(
      survivorResults,
      candidateSummary,
      `CLIP-only (ranker pass failed: ${reason})`,
      candidateMap
    );
  }

  const endScoring = pt.start("scoring");
  const scoredEvaluations = scoreEvaluations(
    clipResults,
    blockerEvaluations,
    rankerEvaluations,
    rankerParsed?.match ?? null
  );
  if (options?.trace) {
    options.trace.evaluations = scoredEvaluations;
    options.trace.onRankerDone?.(scoredEvaluations);
  }

  const best = pickBestEvaluation(scoredEvaluations);
  endScoring();

  const finalReasoning =
    rankerReasoning ||
    best?.evaluation.ranker_notes ||
    best?.evaluation.blocker_notes ||
    "LLM selected the best non-blocked candidate.";

  addLogEntry({
    timestamp: new Date().toISOString(),
    category: "media",
    severity: "safe",
    source: "media_planner",
    message: `LLM selected "${best?.evaluation.filename ?? null}" (confidence: ${(best?.clipSimilarity ?? 0).toFixed(2)}) — ${finalReasoning}`,
    details: {
      query,
      exclude: excludeTerms,
      match: best?.evaluation.filename ?? null,
      llmMatch: rankerParsed?.match ?? null,
      confidence: best?.clipSimilarity ?? 0,
      reasoning: finalReasoning,
      evaluations: scoredEvaluations,
    },
  });

  // Label round-trip problems (basename fallbacks, dropped labels) are author-
  // visible: silent drops used to clear the background with no trace.
  if (labelResolutionNotes.length > 0) {
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "media",
      severity: "warning",
      source: "media_planner",
      message: `LLM label round-trip needed fallbacks for "${query}": ${labelResolutionNotes.join("; ")}`,
      details: { query, notes: labelResolutionNotes },
    });
  }

  if (best) {
    const found = clipResults.find((r) => r.path === best.evaluation.path);
    if (found) {
      pt.finish();
      return {
        filename: found.filename,
        path: found.path,
        confidence: best.clipSimilarity,
        selectionConfidence: best.evaluation.positive_match ?? best.clipSimilarity,
        confidenceSource:
          best.evaluation.positive_match !== null
            ? "llm_positive_match"
            : "clip_similarity",
        reasoning: finalReasoning,
        source: "clip+llm",
        description: candidateMap.get(found.path) ?? null,
        candidates: candidateSummary,
        validCandidates: buildValidCandidates(scoredEvaluations, best.evaluation.path, candidateMap),
      };
    }
  }

  pt.finish();
  return {
    filename: null,
    path: null,
    confidence: 0,
    selectionConfidence: 0,
    confidenceSource: "none",
    reasoning: finalReasoning || "No candidate satisfied the ranking constraints.",
    source: "none",
    candidates: candidateSummary,
    matchUnresolved: rankerParsed?.matchUnresolved === true,
  };
}

function normalizeExcludeTerms(exclude?: string[]): string[] {
  return (exclude ?? []).map((term) => term.trim()).filter((term) => term.length > 0);
}

async function runPlannerCompletion(
  prompt: string,
  systemPrompt: string,
  maxTokens: number,
  timeoutMs: number,
  responseFormat: unknown
): Promise<string> {
  return Promise.race([
    simpleCompletion(prompt, systemPrompt, 0.1, maxTokens, {
      idSlot: MEDIA_SELECTION_SLOT,
      cachePrompt: false,
      responseFormat,
    }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Media planner LLM timed out")), timeoutMs)
    ),
  ]);
}

/** Build the blocker prompt with CLIP candidates and sidecars. */
function buildBlockerPrompt(
  results: ClipSearchResult[],
  candidateMap: Map<string, string>,
  excludeTerms: string[],
  sceneContext: string | undefined,
  labelByPath: Map<string, string>
): string {
  const lines: string[] = [];

  if (sceneContext) {
    lines.push(`Scene: ${sceneContext}`);
    lines.push("");
  }

  lines.push(`Exclude: ${excludeTerms.join(", ")}`);
  lines.push("");
  lines.push("Instructions:");
  lines.push("- Evaluate each candidate independently from its sidecar only.");
  lines.push(
    "- A candidate is blocked ONLY if the sidecar clearly indicates an excluded concept or a close paraphrase of it. The opposite of an excluded concept is NOT a match (e.g., Exclude 'Indoors' blocks indoor scenes but keeps outdoor scenes)."
  );
  lines.push("- Do not rank positive query relevance in this pass.");
  lines.push("- Return an evaluation object for every candidate listed.");
  lines.push("");
  lines.push("Candidates:");
  appendPromptCandidates(lines, results, candidateMap, labelByPath);

  return lines.join("\n");
}

/** Build the ranking prompt with surviving CLIP candidates and sidecars. */
function buildRankerPrompt(
  query: string,
  results: ClipSearchResult[],
  candidateMap: Map<string, string>,
  sceneContext: string | undefined,
  labelByPath: Map<string, string>
): string {
  const lines: string[] = [];

  if (sceneContext) {
    lines.push(`Scene: ${sceneContext}`);
    lines.push("");
  }

  lines.push(`Query: ${query}`);
  lines.push("");
  lines.push("Instructions:");
  lines.push("- Evaluate each candidate independently from its sidecar only.");
  lines.push("- Score how well each candidate matches the query semantics.");
  lines.push("- Use the full 0.0-1.0 range and spread scores across candidates.");
  lines.push("- Pick the best candidate even if none are perfect.");
  lines.push("- Return an evaluation object for every candidate listed.");
  lines.push("");
  lines.push("Candidates:");
  appendPromptCandidates(lines, results, candidateMap, labelByPath);

  return lines.join("\n");
}

function appendPromptCandidates(
  lines: string[],
  results: ClipSearchResult[],
  candidateMap: Map<string, string>,
  labelByPath: Map<string, string>
) {
  for (const result of results) {
    const label = labelByPath.get(result.path) ?? result.filename;
    const description = candidateMap.get(result.path)?.trim();
    lines.push(`- ${label}`);
    if (description) {
      lines.push(
        `  Description: ${truncateForPrompt(description, PLANNER_DESCRIPTION_MAX_CHARS)}`
      );
    } else {
      lines.push("  Description: No sidecar description available.");
    }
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

/** Resolves an LLM-echoed candidate label back to its canonical full path. */
type ResolvePath = (label: unknown) => string | null;

function parseBlockerResponse(text: string, resolve: ResolvePath): BlockerLlmResponse {
  const parsed = JSON.parse(text) as BlockerLlmResponse;
  return {
    reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning : "",
    evaluations: Array.isArray(parsed.evaluations)
      ? parsed.evaluations
          .map((e) => normalizeBlockerEvaluation(e, resolve))
          .filter(
            (evaluation): evaluation is BlockerCandidateEvaluation =>
              evaluation !== null
          )
      : [],
  };
}

function parseRankerResponse(text: string, resolve: ResolvePath): RankerLlmResponse {
  const parsed = JSON.parse(text) as RankerLlmResponse;
  const rawMatch = typeof parsed.match === "string" ? parsed.match.trim() : "";
  const resolvedMatch = resolve(parsed.match);
  return {
    match: resolvedMatch,
    matchUnresolved:
      rawMatch !== "" && rawMatch.toLowerCase() !== "none" && resolvedMatch === null,
    reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning : "",
    evaluations: Array.isArray(parsed.evaluations)
      ? parsed.evaluations
          .map((e) => normalizeRankerEvaluation(e, resolve))
          .filter(
            (evaluation): evaluation is RankerCandidateEvaluation => evaluation !== null
          )
      : [],
  };
}

function normalizeBlockerEvaluation(
  value: unknown,
  resolve: ResolvePath
): BlockerCandidateEvaluation | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const path = resolve(record.filename);
  if (!path) return null;

  return {
    path,
    filename: basenameOf(path),
    blocked: record.blocked === true,
    block_reasons: normalizeStringArray(record.block_reasons),
    block_evidence: normalizeStringArray(record.block_evidence),
    notes: typeof record.notes === "string" ? record.notes : "",
  };
}

function normalizeRankerEvaluation(
  value: unknown,
  resolve: ResolvePath
): RankerCandidateEvaluation | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const path = resolve(record.filename);
  if (!path) return null;

  return {
    path,
    filename: basenameOf(path),
    positive_match: normalizePositiveMatch(record.positive_match),
    notes: typeof record.notes === "string" ? record.notes : "",
  };
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function normalizePositiveMatch(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

function buildDefaultBlockerEvaluations(
  results: ClipSearchResult[]
): Map<string, BlockerCandidateEvaluation> {
  return new Map(
    results.map((result) => [
      result.path,
      {
        path: result.path,
        filename: result.filename,
        blocked: false,
        block_reasons: [],
        block_evidence: [],
        notes: "",
        skipped: false,
      },
    ])
  );
}

function buildDefaultRankerEvaluations(
  results: ClipSearchResult[]
): Map<string, RankerCandidateEvaluation> {
  return new Map(
    results.map((result) => [
      result.path,
      {
        path: result.path,
        filename: result.filename,
        positive_match: null,
        notes: "",
        skipped: false,
      },
    ])
  );
}

function mergeBlockerEvaluations(
  results: ClipSearchResult[],
  evaluations: BlockerCandidateEvaluation[]
): Map<string, BlockerCandidateEvaluation> {
  const evaluationMap = new Map(evaluations.map((evaluation) => [evaluation.path, evaluation]));

  return new Map(
    results.map((result) => [
      result.path,
      evaluationMap.get(result.path) ?? {
        path: result.path,
        filename: result.filename,
        blocked: false,
        block_reasons: [],
        block_evidence: [],
        notes: "No blocker evaluation returned for this candidate.",
        skipped: true,
      },
    ])
  );
}

function mergeRankerEvaluations(
  results: ClipSearchResult[],
  evaluations: RankerCandidateEvaluation[]
): Map<string, RankerCandidateEvaluation> {
  const evaluationMap = new Map(evaluations.map((evaluation) => [evaluation.path, evaluation]));

  return new Map(
    results.map((result) => [
      result.path,
      evaluationMap.get(result.path) ?? {
        path: result.path,
        filename: result.filename,
        positive_match: null,
        notes: "No ranker evaluation returned for this candidate.",
        skipped: true,
      },
    ])
  );
}

function scoreEvaluations(
  results: ClipSearchResult[],
  blockerEvaluations: Map<string, BlockerCandidateEvaluation>,
  rankerEvaluations: Map<string, RankerCandidateEvaluation>,
  selectedPath: string | null
): ScoredEvaluation[] {
  return results.map((result) => {
    const blocker = blockerEvaluations.get(result.path) ?? {
      path: result.path,
      filename: result.filename,
      blocked: false,
      block_reasons: [],
      block_evidence: [],
      notes: "No blocker evaluation returned for this candidate.",
      skipped: true,
    };
    const ranker = rankerEvaluations.get(result.path) ?? {
      path: result.path,
      filename: result.filename,
      positive_match: null,
      notes: "No ranker evaluation returned for this candidate.",
      skipped: true,
    };
    const blockerSkipped = blocker.skipped === true;
    const rankerSkipped = ranker.skipped === true;
    const selected = selectedPath === result.path;
    const accepted = !blocker.blocked && (selected || (ranker.positive_match ?? 0) > 0);

    return {
      evaluation: {
        path: result.path,
        filename: result.filename,
        blocked: blocker.blocked,
        block_reasons: blocker.block_reasons,
        block_evidence: blocker.block_evidence,
        positive_match: ranker.positive_match,
        blocker_notes: blocker.notes,
        ranker_notes: ranker.notes,
        blocker_skipped: blockerSkipped,
        ranker_skipped: rankerSkipped,
      },
      clipSimilarity: result.similarity,
      rawSimilarity: result.raw_similarity,
      negativeSimilarity: result.negative_similarity,
      negativePenalty: result.negative_penalty,
      accepted,
      selected,
    };
  });
}

function pickBestEvaluation(scoredEvaluations: ScoredEvaluation[]): ScoredEvaluation | null {
  const explicitlySelected = scoredEvaluations.find(
    (evaluation) => evaluation.selected && evaluation.accepted
  );
  if (explicitlySelected) return explicitlySelected;

  const accepted = scoredEvaluations.filter((evaluation) => evaluation.accepted);
  if (accepted.length === 0) return null;

  accepted.sort((a, b) => {
    const aPositive = a.evaluation.positive_match ?? -1;
    const bPositive = b.evaluation.positive_match ?? -1;
    if (bPositive !== aPositive) return bPositive - aPositive;
    if (b.clipSimilarity !== a.clipSimilarity) return b.clipSimilarity - a.clipSimilarity;
    return (b.rawSimilarity ?? b.clipSimilarity) - (a.rawSimilarity ?? a.clipSimilarity);
  });

  return accepted[0];
}

function clipOnlyResult(
  top: ClipSearchResult,
  candidates: MediaPlannerResult["candidates"],
  descriptions: Map<string, string>
): MediaPlannerResult {
  return {
    filename: top.filename,
    path: top.path,
    confidence: top.similarity,
    selectionConfidence: top.similarity,
    confidenceSource: "clip_similarity",
    reasoning:
      typeof top.negative_penalty === "number"
        ? `CLIP top match (score: ${top.similarity.toFixed(3)}, raw: ${(top.raw_similarity ?? top.similarity).toFixed(3)}, penalty: ${top.negative_penalty.toFixed(3)})`
        : `CLIP top match (raw: ${(top.raw_similarity ?? top.similarity).toFixed(3)})`,
    source: "clip-only",
    description: descriptions.get(top.path) ?? null,
    candidates,
  };
}

/**
 * Pool mode result: every surviving CLIP hit, in score order, as the playlist.
 * Index 0 (the top hit) is what shows first; nothing is hoisted because no LLM
 * picked anything.
 */
function clipPoolResult(
  survivors: ClipSearchResult[],
  candidates: MediaPlannerResult["candidates"],
  descriptions: Map<string, string>,
  blockerReasoning: string
): MediaPlannerResult {
  const top = survivors[0];
  if (!top) {
    return {
      filename: null,
      path: null,
      confidence: 0,
      selectionConfidence: 0,
      confidenceSource: "none",
      reasoning: blockerReasoning || "No candidate survived the CLIP search.",
      source: "none",
      candidates,
    };
  }
  const validCandidates: ValidCandidate[] = survivors.map((r) => {
    const c: ValidCandidate = { filename: r.filename, path: r.path, score: r.similarity };
    const description = descriptions.get(r.path);
    if (description) c.description = description;
    return c;
  });
  return {
    filename: top.filename,
    path: top.path,
    confidence: top.similarity,
    selectionConfidence: top.similarity,
    confidenceSource: "clip_similarity",
    reasoning: `CLIP pool (${survivors.length} kept, no ranker)${blockerReasoning ? ` — ${blockerReasoning}` : ""}`,
    source: "clip-only",
    description: descriptions.get(top.path) ?? null,
    candidates,
    validCandidates,
  };
}

function clipFallbackResult(
  results: ClipSearchResult[],
  candidates: MediaPlannerResult["candidates"],
  reasoning: string,
  descriptions: Map<string, string>
): MediaPlannerResult {
  const top = results[0];
  if (!top || top.similarity < DEFAULT_CLIP_FALLBACK_THRESHOLD) {
    return {
      filename: null,
      path: null,
      confidence: 0,
      selectionConfidence: 0,
      confidenceSource: "none",
      reasoning: reasoning.replace(/^CLIP-only/, "No confident media match"),
      source: "none",
      candidates,
    };
  }

  return {
    filename: top.filename,
    path: top.path,
    confidence: top.similarity,
    selectionConfidence: top.similarity,
    confidenceSource: "clip_similarity",
    reasoning,
    source: "clip-only",
    description: descriptions.get(top.path) ?? null,
    candidates,
  };
}

function truncateForPrompt(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 3)}...`;
}

function noClipAvailable(): MediaPlannerResult {
  console.warn("[MediaPlanner] CLIP not loaded; media planning skipped");
  return {
    filename: null,
    path: null,
    confidence: 0,
    selectionConfidence: 0,
    confidenceSource: "none",
    reasoning: "CLIP model not loaded.",
    source: "none",
  };
}
