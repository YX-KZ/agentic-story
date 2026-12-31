/**
 * Outfit Selector
 *
 * Picks the best matching outfit id for a natural-language prompt.
 *
 * Why an LLM and not a keyword scorer:
 *   - Non-English prompts work natively ("vestido de boda" → formal).
 *   - Synonyms and conceptual matches ("dressy" / "elegant" / "for a wedding"
 *     → formal) all collapse to the right id without the character author
 *     having to enumerate every alias.
 *   - Outfit changes are rare (a few times per story, not per beat), and the
 *     candidate list is tiny (3–8 entries), so the cost is trivial.
 *
 * Slot policy (AGENTS.md §4):
 *   - Runs on slot 1 (helper / scoring / embedding-adjacent calls).
 *   - cachePrompt is FORCED false at the call site — outfit selection prompts
 *     change per character + per scene, so caching never hits anyway, and we
 *     don't want a future caller to silently flip it on.
 *   - Never slots 3+ (dialogue). llmSlotContract.test.ts guards this for
 *     every helper.
 */

import { simpleCompletion } from "$lib/bridge";
import { enumFormat, outfitRequestFormat } from "$lib/llmSchemas";
import { stripCodeFence } from "$lib/dialoguePrompt";
import type {
  OutfitConfig,
  OutfitItem,
  SeriesEntry,
  SeriesState,
  SeriesTransition,
} from "$lib/bridge";

/**
 * Slot reserved for outfit selection.
 * @see AGENTS.md §4
 */
const OUTFIT_SELECTION_SLOT = 1;
const OUTFIT_SELECTOR_MAX_TOKENS = 80;
const DEFAULT_TIMEOUT_MS = 8000;

export interface OutfitSelectionResult {
  /** Resolved outfit id, or null if no candidates / selector failed. */
  outfitId: string | null;
  /** One-sentence diagnostic, suitable for the transparency log. */
  reasoning: string;
  /** True if we fell back to the first candidate after exclusion. */
  fallback: boolean;
}

export interface OutfitSelectionOptions {
  /** Tokens to filter out (case-insensitive substring match against id, prompt, or any tag). */
  exclude?: string[];
  /** LLM timeout in ms. */
  timeout?: number;
}

const SYSTEM_PROMPT = `You select character outfits. Given a natural-language prompt and a list of available outfits with descriptions, pick the single best-matching outfit id.

Rules:
- Match by meaning, not literal keyword overlap. "Something formal worn to a wedding" maps to a "formal" or "business" outfit even if neither word appears in the prompt.
- Non-English prompts must be matched semantically.
- Synonyms count: "dressy", "elegant", "sharp" all match formal wear.
- If nothing fits, pick the closest reasonable option — do not invent ids.
- Respond with the id only, no other text. No quotes, no JSON, no explanation.`;

/**
 * Filter outfit candidates whose prompt or tags contain an excluded term.
 * Mirrors the case-insensitive substring behavior of media_not.
 */
function applyExclusions(items: OutfitItem[], exclude?: string[]): OutfitItem[] {
  if (!exclude || exclude.length === 0) return items;
  const lowered = exclude.map((t) => t.toLowerCase()).filter((t) => t.length > 0);
  if (lowered.length === 0) return items;

  return items.filter((item) => {
    const haystack = [
      item.id.toLowerCase(),
      (item.prompt ?? "").toLowerCase(),
      ...(item.tags ?? []).map((t) => t.toLowerCase()),
    ];
    return !lowered.some((term) => haystack.some((field) => field.includes(term)));
  });
}

/**
 * Select the best matching outfit id for a prompt.
 *
 * Returns null when the character has no outfits configured or every candidate
 * was excluded — in which case the caller should leave the active outfit
 * unchanged and log a warning.
 */
export async function selectOutfit(
  prompt: string,
  outfits: OutfitConfig | undefined,
  options?: OutfitSelectionOptions
): Promise<OutfitSelectionResult> {
  if (!outfits || !outfits.items || outfits.items.length === 0) {
    return {
      outfitId: null,
      reasoning: "Character has no outfits declared.",
      fallback: false,
    };
  }

  const candidates = applyExclusions(outfits.items, options?.exclude);
  if (candidates.length === 0) {
    return {
      outfitId: null,
      reasoning: "All candidates filtered out by exclusions.",
      fallback: false,
    };
  }

  // Special case: "default" string resets to the configured default.
  const trimmed = prompt.trim();
  if (trimmed.toLowerCase() === "default" && outfits.default) {
    const fallback = outfits.items.find((i) => i.id === outfits.default);
    if (fallback) {
      return {
        outfitId: fallback.id,
        reasoning: "Reset to character default outfit.",
        fallback: false,
      };
    }
  }

  // Exact-id fast path (1.6): a value that IS a candidate id — typically
  // `# outfit: $slot_request_outfit$` committing a # outfit_menu: /
  // # outfit_request: pick — resolves deterministically, no LLM.
  const exact = candidates.find((c) => c.id.toLowerCase() === trimmed.toLowerCase());
  if (exact) {
    return {
      outfitId: exact.id,
      reasoning: "Exact outfit id match.",
      fallback: false,
    };
  }

  // Build an id-first list. Numbering is intentionally omitted — local LLMs
  // frequently return the list number ("4") instead of the id ("armor").
  const list = candidates
    .map((c) => {
      const tags = c.tags && c.tags.length > 0 ? ` [${c.tags.join(", ")}]` : "";
      const identity = c.label?.trim() ? `${c.label.trim()} — ` : "";
      return `${c.id}: ${identity}${c.prompt}${tags}`;
    })
    .join("\n");

  const userPrompt = `Request: ${trimmed}\n\nOutfits:\n${list}\n\nReturn only the id (e.g. ${candidates.map((c) => c.id).join(", ")}).`;
  const timeoutMs = options?.timeout ?? DEFAULT_TIMEOUT_MS;

  console.log(
    `[OutfitSelector] prompt="${trimmed}" | candidates=[${candidates.map((c) => c.id).join(", ")}]`
  );
  console.log("[OutfitSelector] LLM input:\n", userPrompt);

  try {
    const response = await Promise.race([
      simpleCompletion(userPrompt, SYSTEM_PROMPT, 0.1, OUTFIT_SELECTOR_MAX_TOKENS, {
        idSlot: OUTFIT_SELECTION_SLOT,
        cachePrompt: false, // forced — see file header
        // One of the offered ids, quoted; the word scan below finds it.
        responseFormat: enumFormat("outfit_id", candidates.map((c) => c.id)),
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Outfit selector timed out")), timeoutMs)
      ),
    ]);

    console.log(`[OutfitSelector] raw response: "${response}"`);

    // Scan every word in the response for an exact id match.
    // Local LLMs often add extra text ("The best match is armor.") or return
    // the list number ("4") instead of the id. Scanning all words finds the
    // right id even when it isn't the first token.
    const responseWords = stripCodeFence(response)
      .toLowerCase()
      .split(/[\s\W]+/)
      .filter((w) => w.length > 0);
    console.log(`[OutfitSelector] response words: [${responseWords.join(", ")}]`);

    const matched = responseWords
      .map((word) => candidates.find((c) => c.id.toLowerCase() === word))
      .find(Boolean);

    if (matched) {
      console.log(`[OutfitSelector] → selected "${matched.id}"`);
      return {
        outfitId: matched.id,
        reasoning: `LLM selected "${matched.id}" for "${trimmed}".`,
        fallback: false,
      };
    }

    // No id found anywhere in response — fall back to the first candidate.
    console.warn(
      `[OutfitSelector] no matching id in response — falling back to "${candidates[0].id}"`
    );
    return {
      outfitId: candidates[0].id,
      reasoning: `No matching id in response "${response}"; falling back to "${candidates[0].id}".`,
      fallback: true,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`[OutfitSelector] error: ${reason} — falling back to "${candidates[0].id}"`);
    return {
      outfitId: candidates[0].id,
      reasoning: `Selector error (${reason}); falling back to "${candidates[0].id}".`,
      fallback: true,
    };
  }
}

// ── Outfit REQUEST — player asks, the LLM adjudicates ────────────────────────

/** Verdict of an `# outfit_request:`. `exact`/`substitute` carry an outfit to
 *  apply; `unresolved` means a responsible choice needs player clarification. */
export interface OutfitRequestResult {
  verdict: "exact" | "substitute" | "unresolved";
  /** Resolved outfit id to apply (null on `unresolved` / no candidates). */
  outfitId: string | null;
  /** The applied outfit's human-facing authored label ("" on `unresolved`). */
  label: string;
  /** One-sentence rationale — voiced on a substitute, used to guide clarification when unresolved. */
  reason: string;
  /** The chosen outfit's `fits` text (falling back to its prompt) — the same
   *  description the matcher searched and the menu shows; "" on `unresolved`.
   *  Feeds `<slot>_request_desc` (1.6) for confirmation beats. */
  desc: string;
  /** True when we fell back after a parse/timeout/error. */
  fallback: boolean;
  /** Diagnostic for the transparency log. */
  reasoning: string;
}

const REQUEST_SYSTEM_PROMPT = `You resolve a request that the story has ALREADY classified as belonging to this capability domain.

Treat the input as a valid request in this domain. Your only job is to resolve it against the available options or say that more detail is needed.

Given the request and a list of available options (each "id: description"), respond with a JSON object ONLY:
{"match": "exact" | "substitute" | "unresolved", "id": "<option id or empty>", "reason": "<one short sentence>"}

- "exact": The requested capability is directly available. Set id to that option's id; reason may be empty.
- "substitute": The exact request is unavailable, but an available option is a reasonable stand-in. Set id to the closest available option. The reason MUST briefly explain how the substitute addresses what was requested.
- "unresolved": You cannot responsibly identify the requested capability or choose a reasonable substitute from the available options. Set id to "". The reason MUST state what information is missing or why clarification is needed.

Rules:
- Do NOT return "unresolved" merely because the exact request is absent from the list. First look for a reasonable substitute.
- Do NOT invent an id or choose an option just to produce an answer. If more information would materially change the choice, return "unresolved".
- Match by meaning, not literal keyword overlap. Non-English requests are matched semantically.
- Respond with the JSON object only — no code fences, no extra text.`;

/** Extract the first {...} JSON object from a model response. */
function extractJsonObject(text: string): string | null {
  const stripped = stripCodeFence(text);
  const first = stripped.indexOf("{");
  const last = stripped.lastIndexOf("}");
  if (first === -1 || last === -1 || last < first) return null;
  return stripped.slice(first, last + 1);
}

/**
 * Resolve an already-classified free-text request against a character's
 * outfits. It distinguishes an `exact` hit from a `substitute` with a spoken
 * reason, and returns `unresolved` when choosing responsibly needs more detail.
 *
 * Runs on slot 1, cachePrompt forced false — same discipline as selectOutfit.
 * Never rejects: on empty candidates returns `unresolved`; on a
 * parse/timeout/error it falls back to scanning for any mentioned id
 * (→ substitute) else `unresolved`.
 */
export async function decideOutfitRequest(
  request: string,
  outfits: OutfitConfig | undefined,
  options?: OutfitSelectionOptions
): Promise<OutfitRequestResult> {
  const unresolvedResult = (
    reasoning: string,
    reason: string,
    fallback = false
  ): OutfitRequestResult => ({
    verdict: "unresolved",
    outfitId: null,
    label: "",
    reason: reason.trim(),
    desc: "",
    fallback,
    reasoning,
  });

  if (!outfits || !outfits.items || outfits.items.length === 0) {
    return unresolvedResult(
      "Character has no outfits declared.",
      "No available options were configured for this request."
    );
  }

  const candidates = applyExclusions(outfits.items, options?.exclude);
  if (candidates.length === 0) {
    return unresolvedResult(
      "All candidates filtered out by exclusions.",
      "No available option remains after the request's exclusions."
    );
  }

  const trimmed = request.trim();
  // Id-first candidate list. The `fits` routing hint (when present) is the
  // author's steer for which requests map here; fall back to the prompt.
  const list = candidates
    .map((c) => {
      const desc = c.fits && c.fits.trim().length > 0 ? c.fits : c.prompt;
      const tags = c.tags && c.tags.length > 0 ? ` [${c.tags.join(", ")}]` : "";
      return `${c.id}: ${resolveOutfitRequestLabel(c)} — matches ${desc}${tags}`;
    })
    .join("\n");

  const userPrompt = `Request: ${trimmed}\n\nOptions:\n${list}\n\nRespond with the JSON verdict.`;
  const timeoutMs = options?.timeout ?? DEFAULT_TIMEOUT_MS;

  const resolve = (id: string, verdict: "exact" | "substitute", reason: string, fallback: boolean): OutfitRequestResult => {
    const item = findOutfitItem(outfits, id);
    return {
      verdict,
      outfitId: id,
      label: item ? resolveOutfitRequestLabel(item) : "",
      reason: reason.trim(),
      desc: item ? resolveOutfitRequestDesc(item) : "",
      fallback,
      reasoning: `outfit_request "${trimmed}" → ${verdict} "${id}".`,
    };
  };

  // Last-ditch: find any candidate id mentioned anywhere in the response.
  const scanForId = (text: string): string | null => {
    const words = text.toLowerCase().split(/[\s\W]+/).filter((w) => w.length > 0);
    return words.map((w) => candidates.find((c) => c.id.toLowerCase() === w)?.id).find(Boolean) ?? null;
  };

  console.log(`[OutfitRequest] request="${trimmed}" | candidates=[${candidates.map((c) => c.id).join(", ")}]`);

  try {
    const response = await new Promise<string>((resolve, reject) => {
      const handle = setTimeout(() => reject(new Error("outfit_request timed out")), timeoutMs);
      simpleCompletion(userPrompt, REQUEST_SYSTEM_PROMPT, 0.1, 120, {
        idSlot: OUTFIT_SELECTION_SLOT,
        cachePrompt: false, // forced — see file header
        // match ∈ the three verdicts, id ∈ the offered outfits or "".
        responseFormat: outfitRequestFormat(candidates.map((c) => c.id)),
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
    console.log(`[OutfitRequest] raw response: "${response}"`);

    const json = extractJsonObject(response);
    if (json) {
      try {
        const parsed = JSON.parse(json) as { match?: string; id?: string; reason?: string };
        const match = (parsed.match ?? "").toLowerCase();
        const reason = typeof parsed.reason === "string" ? parsed.reason : "";
        const id = typeof parsed.id === "string" ? parsed.id.trim() : "";

        if (match === "unresolved") {
          return unresolvedResult(
            `outfit_request "${trimmed}" → unresolved.`,
            reason || "The request needs more detail before an available option can be chosen."
          );
        }
        if (match === "exact" || match === "substitute") {
          const valid = candidates.find((c) => c.id.toLowerCase() === id.toLowerCase());
          if (valid) return resolve(valid.id, match, reason, false);
          // Model gave a bogus id — try to recover one from the text.
          const scanned = scanForId(response);
          if (scanned) return resolve(scanned, "substitute", reason, true);
          return unresolvedResult(
            `outfit_request "${trimmed}" → ${match} with unknown id "${id}"; no id recovered.`,
            reason || "The requested option could not be matched to an available choice.",
            true
          );
        }
        // Unknown match value — fall through to id scan below.
      } catch {
        // JSON.parse failed — fall through to id scan below.
      }
    }

    // No usable JSON — if an id was mentioned, treat it as a substitute.
    const scanned = scanForId(response);
    if (scanned) return resolve(scanned, "substitute", "", true);
    return unresolvedResult(
      `outfit_request "${trimmed}": no verdict parsed; treated as unresolved.`,
      "The request could not be resolved confidently from the available options.",
      true
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return unresolvedResult(
      `outfit_request error (${reason}); treated as unresolved.`,
      "The request could not be resolved confidently from the available options.",
      true
    );
  }
}

/**
 * Resolve the short, speakable identity used by `# outfit_request:`.
 *
 * `prompt` deliberately does NOT participate: it describes media
 * ("person in a charcoal jacket, rain behind them"), not what the selected
 * option IS. Authors should provide `label`; humanizing the stable id keeps
 * older character files usable without leaking a visual prompt into dialogue.
 */
export function resolveOutfitRequestLabel(item: OutfitItem): string {
  const authored = item.label?.replace(/\s+/g, " ").trim();
  if (authored) return authored;

  const humanized = item.id.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!humanized) return "";
  return humanized.charAt(0).toUpperCase() + humanized.slice(1);
}

/**
 * Resolve the request-facing description of an outfit: the `fits` routing
 * hint when authored, else the visual prompt. This is the exact text
 * `# outfit_request:` matches against, the `# outfit_menu:` row description,
 * and the `<slot>_request_desc` VAR (1.6) — one resolver so what the player
 * sees and what the matcher searched never disagree.
 */
export function resolveOutfitRequestDesc(item: OutfitItem): string {
  const fits = item.fits?.trim();
  return fits && fits.length > 0 ? fits : item.prompt;
}

/**
 * Look up an outfit item by id within a config. Returns null if missing.
 */
export function findOutfitItem(
  outfits: OutfitConfig | undefined,
  id: string
): OutfitItem | null {
  if (!outfits || !outfits.items) return null;
  return outfits.items.find((i) => i.id === id) ?? null;
}

/** Type guard: a `series:` entry that is a state. */
export function isSeriesState(entry: SeriesEntry): entry is SeriesState {
  return "state" in entry;
}

/** Type guard: a `series:` entry that is a transition. */
export function isSeriesTransition(entry: SeriesEntry): entry is SeriesTransition {
  return "transition" in entry;
}

/**
 * The outfit's states in document order (transitions filtered out). After
 * load-time validation the k-th state carries `state: k`, so positional and
 * numbered lookups agree; helpers key on the explicit numbers.
 */
export function seriesStates(item: OutfitItem): SeriesState[] {
  return (item.series ?? []).filter(isSeriesState);
}

/**
 * The transition INTO the given state number, or null when the series jump-cuts
 * there (no transition entry). Keys on the explicit `transition:` number.
 */
export function findTransitionInto(
  item: OutfitItem,
  stateNumber: number
): SeriesTransition | null {
  return (
    (item.series ?? []).filter(isSeriesTransition).find((t) => t.transition === stateNumber) ??
    null
  );
}

/**
 * Resolve the folder path (relative to the character directory) for a given
 * outfit and 1-based state number. Per-state `folder:` override wins; series
 * default is `<base>/<N>`; plain outfits use the base folder.
 */
export function resolveOutfitFolder(
  item: OutfitItem,
  index1Based: number
): string {
  const baseFolder = item.folder ?? item.id;

  const states = seriesStates(item);
  if (states.length > 0) {
    const state = states.find((s) => s.state === index1Based);
    if (state?.folder) return state.folder;
    return `${baseFolder}/${index1Based}`;
  }

  return baseFolder;
}

/**
 * Resolve the folder path (relative to the character directory) for the
 * transition INTO the given state number. Explicit `folder:` override wins;
 * default is `<base>/t<N>`. Pure path computation — never checks the disk.
 */
export function resolveTransitionFolder(item: OutfitItem, intoState: number): string {
  const transition = findTransitionInto(item, intoState);
  if (transition?.folder) return transition.folder;
  return `${item.folder ?? item.id}/t${intoState}`;
}

/**
 * Resolve the active prompt label for a given outfit and 1-based state number.
 * For plain outfits, this is the outfit's prompt. For series outfits, the
 * per-state prompt is preferred; if missing, falls back to the outfit prompt.
 * (This is the `_outfit_label` VAR source — the human `label:` field is
 * diagnostics-only and never feeds it.)
 */
export function resolveOutfitLabel(item: OutfitItem, index1Based: number): string {
  const state = seriesStates(item).find((s) => s.state === index1Based);
  if (state?.prompt) return state.prompt;
  return item.prompt;
}

/**
 * Resolve the active beat_hint for a given outfit and 1-based state number.
 * Per-state beat_hint overrides the outfit-level default; returns undefined
 * if neither is set.
 */
export function resolveOutfitBeatHint(
  item: OutfitItem,
  index1Based: number
): string | undefined {
  const state = seriesStates(item).find((s) => s.state === index1Based);
  if (state?.beat_hint) return state.beat_hint;
  return item.beat_hint;
}

/**
 * State count for an outfit. Plain outfits = 1; series outfits = number of
 * STATE entries (transitions never count toward the series length).
 */
export function outfitCount(item: OutfitItem): number {
  const states = seriesStates(item);
  return states.length > 0 ? states.length : 1;
}
