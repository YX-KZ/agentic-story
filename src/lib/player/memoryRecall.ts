// Memory Recall v3 pipeline for StoryPlayer (SPLIT-P4).
// Owns the retrieval-side state (first-seen tracking, authored-recall queue,
// director's-recall block, compaction cache) and the full blocking recall
// pipeline. Session identity (id, start time, exchange timestamps) and the
// write-side gates stay in StoryPlayer and arrive through ctx accessors.
// Behavior and transparency-log payloads are identical to the pre-extraction
// component code.

import {
  getMemoryTimeline,
  recallMoments,
  getSalientFrames,
  expandSalientMoments,
  generateSearchTerms,
  compactMemories,
  getMemoryFact,
  setMemoryFact,
  type CompactedMemories,
  type MomentFrame,
  type RawMoment,
  type TimelineInfo,
  type Character,
} from "$lib/bridge";
import { createCancellableLane, isCancellation } from "$lib/cancellableLane";
import {
  dedupeMomentsByFrame,
  splitEventFramesFromMoments,
  formatDirectorsRecall,
  splitIntoClauses,
  extractRecallTerms,
  formatCompactedMemories,
  formatRawMomentsForGreeting,
  type RecalledEvent,
} from "$lib/storyPlayerHelpers";
import { compressForPrompt, type AttributedEntry } from "$lib/dialoguePrompt";
import { addLogEntry } from "$lib/stores/transparencyStore";

// === Spontaneous-recall recency windows ====================================
// Spontaneous recall (the reunion greeting, beat-driven background search
// with no player message) only reaches back a memory-stat-scaled window —
// a character shouldn't open with "hey, 2 years ago when we were new you
// said...". Cued recall (the player brings something up) has NO window: a
// direct cue reaches the full history, and the compaction fidelity rubric
// decides how garbled it comes back. Authored salient (`# memory_event`)
// frames are windowless by design — the author's "this character remembers
// this, period" channel. Retrieval finally matches what the fidelity rubric
// pretends: before this, we retrieved years-old chitchat and asked the
// prose to blur it.
const WINDOW_DAYS_FRAGMENTARY = 3; // stat 1-2
const WINDOW_DAYS_HAZY = 14; // stat 3-4
const WINDOW_DAYS_AVERAGE = 45; // stat 5-6
const WINDOW_DAYS_SHARP = 180; // stat 7-8
// stat 9-10 (photographic): no window.

/** The oldest timestamp (unix seconds) spontaneous recall may reach for a
 *  character of this memory stat, or undefined for photographic (no floor). */
export function spontaneousWindowFloorSec(
  memoryStat: number,
  nowSec: number
): number | undefined {
  const days =
    memoryStat <= 2
      ? WINDOW_DAYS_FRAGMENTARY
      : memoryStat <= 4
        ? WINDOW_DAYS_HAZY
        : memoryStat <= 6
          ? WINDOW_DAYS_AVERAGE
          : memoryStat <= 8
            ? WINDOW_DAYS_SHARP
            : null;
  return days === null ? undefined : nowSec - days * 86_400;
}

export interface MemoryRecallCtx {
  /** Active memory session id, or null before open / after close. */
  getSessionId(): string | null;
  /** Hot-context cutoff timestamp in ms (see StoryPlayer getMemorySearchCutoff). */
  getSearchCutoff(): number;
  /** Effective recall scope for the current scene ("none" suppresses recall). */
  effectiveScope(): string;
  getConversationHistory(): AttributedEntry[];
  /** Slot/character name → character store id (null for inline characters). */
  getStoreId(speakerId?: string): string | null;
  getCharacterForSpeaker(speaker?: string): Character | null;
  /** Slot speaker name → character display name (for compaction prompts). */
  resolveSpeakerName(slotName: string, targetCharName: string): string;
  /** The story being played NOW — compaction labels moments stamped in a
   *  different story "another adventure" against this. */
  getStoryId(): string;
  /** What the speaking character currently CALLS the player (belief >
   *  _player_* VARs > granted sheet), or null. Rides the compaction prompt
   *  as normalization context. Must never throw. */
  resolvePlayerCallName(speakerId: string): Promise<string | null>;
  /**
   * True when no dialogue is generating or streaming. Gates the background
   * memory queue: aggregate decode throughput is flat (~21 tok/s on the
   * measured M1 Ultra) no matter how many slots are busy, so a compaction
   * running beside a reply doesn't add work — it slows the reply down.
   */
  isGenerationIdle(): boolean;
}

export function createMemoryRecall(ctx: MemoryRecallCtx) {
  // === MEMORY RECALL: retrieval-side state =================================
  // Characters seen this session (first-seen recall runs once per character).
  let seenCharactersThisSession = new Set<string>();
  // Re-entrancy guard for first-seen recall: seenCharactersThisSession is
  // only marked AFTER the recall resolves, so concurrent pipeline runs need
  // this to keep the reunion recall once-per-session.
  const firstSeenInFlight = new Set<string>();
  // The authored # memory_recall: fetch queued for this beat's generation.
  let pendingMemoryRecall: { label: string; promise: Promise<RawMoment[]> } | null = null;
  // Author-voiced memory events pinned verbatim for the NEXT prompt assembly.
  let directorsRecallBlock: string | null = null;
  // Session-scoped compaction cache: same (or near-same) frames → same summary.
  let compactionCache: { character: string; timestamps: Set<number>; result: string }[] = [];
  // The most recent formatted memories block per character — the
  // stale-while-revalidate value a turn falls back to while a fresh
  // compaction runs in the background.
  const lastMemoriesByCharacter = new Map<string, string>();
  // First-seen recall queued at story load, awaited on first use. The
  // background queue starts it when its turn comes; the consumer calls
  // `promote` (idempotent) when the reply is actively waiting on it — that
  // runs a still-queued recall at once and makes it uncancellable.
  const firstSeenPrefetch = new Map<string, { promise: Promise<string>; promote: () => void }>();

  // === Background slot-2 work queue ========================================
  // Compaction is slot-2 LLM work. Because decode throughput is flat, running
  // it beside live dialogue makes BOTH slower — measured: four first-seen
  // prefetches fired together at story load took 106s/141s each while
  // fighting the opening beat, and the reply they were meant to speed up
  // waited 42s. So: one task at a time, and only while generation is idle.
  const backgroundQueue: { key: string; run: () => Promise<void> }[] = [];
  let backgroundBusy = false;
  let backgroundTimer: ReturnType<typeof setTimeout> | null = null;

  function pumpBackground(): void {
    if (backgroundBusy || backgroundQueue.length === 0) return;
    if (!ctx.isGenerationIdle()) {
      // Re-check shortly; a reply is streaming and owns the GPU.
      if (!backgroundTimer) {
        backgroundTimer = setTimeout(() => {
          backgroundTimer = null;
          pumpBackground();
        }, 1_000);
      }
      return;
    }
    backgroundBusy = true;
    const task = backgroundQueue.shift()!;
    task
      .run()
      .catch((e) => console.warn(`[Memory] Background task ${task.key} failed:`, e))
      .finally(() => {
        backgroundBusy = false;
        pumpBackground();
      });
  }

  /** Queue (or replace — latest wins) a background task by key. */
  function enqueueBackground(key: string, run: () => Promise<void>): void {
    const existing = backgroundQueue.findIndex((t) => t.key === key);
    if (existing >= 0) backgroundQueue.splice(existing, 1);
    backgroundQueue.push({ key, run });
    pumpBackground();
  }

  // Compaction prompt bound. Search windows merge into surprisingly large
  // moments (observed: one 24-frame moment ≈ a 2k-token prompt that took 23s
  // inline). Head frames keep how the encounter started, tail frames carry
  // recency; the middle is what compaction exists to discard anyway.
  const MAX_FRAMES_PER_MOMENT = 12;
  const TRIM_HEAD_FRAMES = 3;

  // Outcome frames written before 2026-08-27 carry raw Ink pointers —
  // `at "cell_a.first_meeting.0.38"` — and compaction was faithfully turning
  // them into character-voiced "memories" of engine internals. The writer is
  // fixed, but .mv2 frames are forever: scrub the quoted path (recognized by
  // its dots/underscores) at read time. New frames say `near "cell a"`,
  // which this pattern deliberately leaves alone.
  const LEGACY_KNOT_PATH = /,?\s*\b(?:at|near)\s+["'][^"']*[._][^"']*["']/g;

  // Outcome/summary frames written before 2026-09-12 quote the story TITLE —
  // `left the story "Sarah's Corner"` / `In "Dragon's Keep": …` — and a title
  // containing a character's name reads as a PERSON to the compaction LLM
  // (observed: a character concluded the player WAS the title's namesake).
  // The writers are title-free now, but old frames are forever: rewrite to
  // the canonical "this adventure" vocabulary at read time. Double quotes
  // only — that's the writers' exact output, and titles legitimately contain
  // apostrophes ("Sarah's Corner") that a ["'] class would trip over.
  const LEGACY_STORY_TITLE = /\bthe story\s+"[^"]*"/g;
  const LEGACY_SUMMARY_PREFIX = /^In\s+"[^"]*":\s*/;

  /** Read-time scrub for wording that legacy writers baked into frames. */
  function scrubLegacyFrame(f: MomentFrame): MomentFrame {
    // (No .test() guards — a /g regex is stateful across calls.)
    if (f.kind === "outcome") {
      return {
        ...f,
        text: f.text
          .replace(LEGACY_KNOT_PATH, "")
          .replace(LEGACY_STORY_TITLE, "this adventure"),
      };
    }
    if (f.kind === "summary") {
      return { ...f, text: f.text.replace(LEGACY_SUMMARY_PREFIX, "") };
    }
    return f;
  }

  function trimMomentsForCompaction(moments: RawMoment[]): RawMoment[] {
    return moments.map((m) => {
      const frames = (
        m.frames.length <= MAX_FRAMES_PER_MOMENT
          ? m.frames
          : [
              ...m.frames.slice(0, TRIM_HEAD_FRAMES),
              ...m.frames.slice(TRIM_HEAD_FRAMES - MAX_FRAMES_PER_MOMENT),
            ]
      ).map(scrubLegacyFrame);
      return { ...m, frames };
    });
  }

  /**
   * Find a cached compaction for this character whose frames differ by ≤4
   * AND actually overlap.
   *
   * Both conditions are load-bearing. Keyed by character: the tolerance is
   * loose enough that a 1-frame entry and an unrelated 3-frame query differ
   * by exactly 4, so without the key one character's summary can be served to
   * another. Requiring overlap: two DISJOINT tiny sets (one old frame vs one
   * new frame) also differ by ≤4 — the tolerance exists for "the same window
   * grew by a couple frames", and a grown window always shares frames with
   * its ancestor.
   */
  function findCachedCompaction(moments: RawMoment[], character: string): string | null {
    const frameTs = new Set(moments.flatMap(m => m.frames.map(f => f.timestamp)));
    if (frameTs.size === 0) return null;
    for (const entry of compactionCache) {
      if (entry.character !== character) continue;
      // Count frames in either set but not both (symmetric difference)
      let diffCount = 0;
      let overlap = 0;
      for (const ts of frameTs) {
        if (entry.timestamps.has(ts)) overlap++;
        else diffCount++;
      }
      for (const ts of entry.timestamps) {
        if (!frameTs.has(ts)) diffCount++;
      }
      if (diffCount <= 4 && overlap > 0) return entry.result;
    }
    return null;
  }

  /** Store a compaction result for future reuse. */
  function cacheCompaction(moments: RawMoment[], character: string, result: string): void {
    const timestamps = new Set(moments.flatMap(m => m.frames.map(f => f.timestamp)));
    compactionCache.push({ character, timestamps, result });
  }

  /** Cache-only probe: the formatted block if these moments were already
   *  compacted for this character (frame-trimmed the same way), else null. */
  function cachedCompactionFor(moments: RawMoment[], characterName: string): string | null {
    return findCachedCompaction(trimMomentsForCompaction(moments), characterName);
  }

  // The background compaction's cancellable lane (see $lib/cancellableLane):
  // at most one slot-2 call in flight, abortable the moment a reply needs
  // the GPU. interruptBackgroundWork() cancels it.
  const compactionLane = createCancellableLane();

  /**
   * Write the compaction's belief channel (`player_known_as`) as the
   * `player.known_as` fact in the speaker's character store. Fire-and-forget:
   * the belief feeds NEXT generations' identity resolution, never this turn.
   * Skips inline characters (no store), unchanged names, and empty results.
   * The Rust `set_memory_fact` command logs the write to the Transparency
   * Pane (Rule 5).
   */
  async function maybeWriteBelief(
    speakerId: string | undefined,
    knownAs: string | null | undefined
  ): Promise<void> {
    const name = knownAs?.trim();
    if (!name || !speakerId) return;
    const sessionId = ctx.getSessionId();
    const storeId = ctx.getStoreId(speakerId);
    if (!sessionId || !storeId) return;
    try {
      const current = await getMemoryFact(sessionId, storeId, "player", "known_as");
      if (current && current.trim().toLowerCase() === name.toLowerCase()) return;
      await setMemoryFact(sessionId, storeId, "player", "known_as", name);
      console.log(`[Memory] Belief updated: ${storeId} now knows the player as "${name}"`);
    } catch (e) {
      console.warn(`[Memory] Belief write failed for ${storeId}:`, e);
    }
  }

  /**
   * Run LLM compaction on raw moments and return formatted prompt section.
   * Returns empty string on failure or empty results (graceful degradation) —
   * EXCEPT a cancellation when `background`, which rethrows so the caller can
   * re-queue the work instead of losing it.
   *
   * `speakerId` (the slot) enables the belief loop: the character's current
   * call-name for the player rides the prompt as normalization context, and
   * a `player_known_as` in the result (the player introduced themselves)
   * writes back as that character's `player.known_as` fact.
   */
  async function compactAndFormat(
    moments: RawMoment[],
    beatText: string,
    characterName: string,
    memoryStat: number,
    playerMessage: string = "",
    background = false,
    speakerId?: string
  ): Promise<string> {
    if (moments.length === 0) return "";
    moments = trimMomentsForCompaction(moments);

    // Map slot speaker names (e.g., "guide", "vendor") to the character name
    // so the compaction LLM sees "Sarah: ..." instead of "guide: ..." in its prompt.
    // Frames from a character's store are primarily their own speech or player speech.
    const resolvedMoments = moments.map(m => ({
      ...m,
      frames: m.frames.map(f => ({
        ...f,
        speaker: f.speaker ? ctx.resolveSpeakerName(f.speaker, characterName) : null,
      })),
    }));

    // Debug: log what raw moments we're sending to compaction
    const totalFrames = resolvedMoments.reduce((sum, m) => sum + m.frames.length, 0);
    console.groupCollapsed(`[Memory] Compaction input: ${resolvedMoments.length} moments, ${totalFrames} frames, memory=${memoryStat}/10, character="${characterName}"`);
    for (const m of resolvedMoments) {
      for (const f of m.frames) {
        console.log(`[${f.timestamp}] ${f.speaker ?? "Player"}: ${f.text.slice(0, 120)}`);
      }
    }
    console.groupEnd();

    // Check if we've already compacted these (or very similar) frames this session.
    // Uses original moments for fingerprinting (timestamps are the same pre/post resolve).
    const cached = findCachedCompaction(moments, characterName);
    if (cached) {
      console.log(`[Memory] Compaction cache hit (≤4 frames differ) — reusing previous summary`);
      lastMemoriesByCharacter.set(characterName, cached);
      return cached;
    }

    try {
      const startMs = performance.now();
      // Background compactions run through the lane: a reply that starts
      // while one is decoding takes the GPU back (interruptBackgroundWork).
      const storyId = ctx.getStoryId();
      // Normalization context: what this character already calls the player.
      // With it, the compactor stops being a name-resolver — a stray
      // vocative demotes from "evidence" to "something said".
      const playerName = speakerId
        ? await ctx.resolvePlayerCallName(speakerId).catch(() => null)
        : null;
      const statements = background
        ? await compactionLane.run((requestId) =>
            compactMemories(resolvedMoments, beatText, characterName, memoryStat, playerMessage, requestId, storyId, playerName ?? undefined)
          )
        : await compactMemories(resolvedMoments, beatText, characterName, memoryStat, playerMessage, undefined, storyId, playerName ?? undefined);
      const durationMs = Math.round(performance.now() - startMs);
      const total =
        statements.said.length + statements.heard.length + statements.unattributed.length;
      console.groupCollapsed(
        `[Memory] Compaction output: ${statements.said.length} said / ` +
          `${statements.heard.length} heard in ${durationMs}ms`
      );
      for (const s of statements.said) console.log(`→ said: "${s}"`);
      for (const s of statements.heard) console.log(`→ heard: "${s}"`);
      for (const s of statements.unattributed) console.log(`→ unattributed: "${s}"`);
      console.groupEnd();

      // Belief loop: the player introduced themselves in these moments.
      void maybeWriteBelief(speakerId, statements.player_known_as);
      if (total === 0) {
        console.warn("[Memory] Compaction returned EMPTY — check transparency pane for LLM response details");
      }
      const result = formatCompactedMemories(statements);
      cacheCompaction(moments, characterName, result);
      if (result) lastMemoriesByCharacter.set(characterName, result);
      return result;
    } catch (e) {
      if (background && isCancellation(e)) throw e;
      console.error("[Memory] Compaction THREW:", e);
      return "";
    }
  }

  /**
   * First-seen blocking recall: when a character first appears in a session,
   * run 3 parallel searches to get foundational context (oldest memory, newest
   * memory, greeting pattern). This blocks, but it's hidden behind KV cache
   * warmup time so the cost is effectively free.
   *
   * Returns raw moments for compaction, or empty array if no prior memories.
   */
  async function retrieveFirstSeenMemories(
    speakerId: string,
    memoryStat: number,
    scope: string,
    speakerName: string
  ): Promise<RawMoment[]> {
    const memorySessionId = ctx.getSessionId();
    if (!memorySessionId) return [];

    const charStoreId = ctx.getStoreId(speakerId);
    // Pick ONE store. Every cast member has a folder and its own .mv2 (a
    // CHARACTERS-block slot is materialized into one at load), so "story" is
    // only the path for a speaker that is in no slot. Never check both —
    // story.mv2 is the session log (END transcript), the
    // character .mv2 is memory.
    const storeTarget = charStoreId ?? "story";

    const beforeTs = Math.floor(ctx.getSearchCutoff() / 1000);
    // The reunion is SPONTANEOUS recall — windowed by the memory stat. The
    // oldest-ever pull and the "first time we met" query are gone with it:
    // they were the "2 years ago when we were new..." generators. A first
    // meeting resurfaces only inside the window, via an authored
    // `# memory_event`, or when the player cues it (cued recall has no
    // window — see performMemorySearch).
    const floorSec = spontaneousWindowFloorSec(
      memoryStat,
      Math.floor(Date.now() / 1000)
    );
    const inWindow = (ts: number) => floorSec === undefined || ts >= floorSec;

    console.log("[Memory] First-seen blocking recall for:", speakerId);
    const startTime = performance.now();

    try {
      // Run 3 parallel searches: newest dialogue, greeting pattern, and the
      // salient channel (memory events / outcomes / past-story summaries by
      // kind — non-semantic, so "you won last time" surfaces even when the
      // greeting says nothing searchable). Salient anchors expand to the
      // dialogue said around them (tight radius — this is a greeting).
      const [newestResult, greetingResult, salientResult] = await Promise.all([
        // Newest memory: the most recent things that were SAID (windowed
        // below). Button clicks are left out before the limit — the tail of a
        // store is often nothing but menu labels, and a reunion that quoted
        // "Return to hub" back as the player's last words is the bug.
        getMemoryTimeline(memorySessionId, storeTarget, 3, "agentic:dialogue:", true, scope, true)
          .catch(() => [] as TimelineInfo[]),
        // Greeting/semantic: search for greeting patterns within the window.
        // Anchored on what this character LIVED (selfAnchorSpeaker): a
        // reunion is about their own history with the player, and a
        // witness-scoped store is mostly other people's conversations — left
        // unfiltered, a line the character merely overheard wins the reunion
        // slot and gets retold as their own first meeting. Overheard lines
        // still ride along in each moment's expansion window. Falls back to
        // an unfiltered search when the character has nothing of their own.
        recallMoments(
          memorySessionId, storeTarget, charStoreId,
          ["greeting hello meeting"],
          3, 2, beforeTs, scope, undefined, speakerName, floorSec
        )
          .then((moments) =>
            moments.length > 0
              ? moments
              : recallMoments(
                  memorySessionId, storeTarget, charStoreId,
                  ["greeting hello meeting"],
                  3, 2, beforeTs, scope, undefined, undefined, floorSec
                )
          )
          .catch(() => [] as RawMoment[]),
        // Salient: per-kind balanced fetch (3 events, 1 outcome, 1 summary),
        // cross-story by default (scope "open"), expanded to anchor + nearby
        // dialogue. Per-kind matters: one automatic outcome per session would
        // otherwise bury every authored memory event within a few plays.
        // Windows: events are windowless (the author's channel), the outcome
        // is same-story-gated server-side, summaries obey the window (an
        // old adventure fades like the dialogue it summarized).
        Promise.all([
          getSalientFrames(memorySessionId, storeTarget, 3, ["agentic:memory:event"], scope).catch(() => [] as TimelineInfo[]),
          getSalientFrames(memorySessionId, storeTarget, 1, ["agentic:memory:outcome"], scope).catch(() => [] as TimelineInfo[]),
          getSalientFrames(memorySessionId, storeTarget, 1, ["agentic:memory:summary"], scope)
            .then((summaries) => summaries.filter((s) => inWindow(s.timestamp)))
            .catch(() => [] as TimelineInfo[]),
        ])
          .then(([events, outcomes, summaries]) => {
            const frames = [...events, ...outcomes, ...summaries];
            return frames.length > 0
              ? expandSalientMoments(
                  memorySessionId!, storeTarget, charStoreId,
                  frames.map((f) => f.frame_id), 2, scope
                )
              : ([] as RawMoment[]);
          })
          .catch(() => [] as RawMoment[]),
      ]);

      // Filter timeline entries to before this session AND inside the window
      const newestEntries = [...newestResult]
        .reverse()
        .filter(e => e.timestamp < beforeTs && inWindow(e.timestamp));

      const hasAnyMemory = newestEntries.length > 0
        || greetingResult.length > 0 || salientResult.length > 0;
      if (!hasAnyMemory) return [];

      const durationMs = Math.round(performance.now() - startTime);
      console.log(`[Memory] First-seen recall found memories in ${durationMs}ms from ${storeTarget}`);

      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'memory',
        severity: 'safe',
        source: 'memory_first_seen',
        message: `First-seen recall for ${speakerId}: ${newestEntries.length} newest, ${greetingResult.length} greeting, ${salientResult.length} salient moments (window ${floorSec === undefined ? "unlimited" : "memory-stat scaled"}, ${durationMs}ms)`,
        details: { speaker: speakerId, store: storeTarget, durationMs, salientMoments: salientResult.length, windowFloorSec: floorSec ?? null }
      });

      // Semantic greeting moments and/or salient moments: return merged,
      // salient first so its anchors survive dedup.
      if (greetingResult.length > 0 || salientResult.length > 0) {
        return dedupeMomentsByFrame([...salientResult, ...greetingResult]);
      }

      // Convert timeline entries to synthetic RawMoment[] for compaction.
      // The entry's speaker rides along: a hardcoded null used to label every
      // one of these "Player:", so a third character's line from a
      // witness-scoped store arrived at compaction as something the player
      // said. Kind is mapped to the short MomentFrame label so the salient
      // checks downstream can match it.
      const syntheticMoments: RawMoment[] = [];
      const allEntries = newestEntries.slice(0, 3);
      const shortKind = (kind: string | null): string => {
        switch (kind) {
          case "agentic:dialogue:input": return "input";
          case "agentic:dialogue:utterance": return "utterance";
          case "agentic:dialogue:narration": return "narration";
          case "agentic:memory:event": return "event";
          case "agentic:memory:outcome": return "outcome";
          case "agentic:memory:summary": return "summary";
          default: return "utterance";
        }
      };
      for (const entry of allEntries) {
        if (!entry.search_text) continue;
        syntheticMoments.push({
          frames: [{
            speaker: entry.speaker
              ? ctx.resolveSpeakerName(entry.speaker, speakerName)
              : null,
            text: entry.search_text,
            beat: null,
            internal: null,
            expression: null,
            timestamp: entry.timestamp,
            kind: shortKind(entry.kind),
            // Provenance rides along so compaction can label a moment from
            // a different story "another adventure".
            story_id: entry.story_id,
          }],
          relevance: 0.5,
          center_timestamp: entry.timestamp,
        });
      }
      return syntheticMoments;
    } catch (e) {
      console.warn(`[Memory] First-seen recall failed for ${storeTarget}:`, e);
    }

    return [];
  }

  /**
   * The whole first-seen reunion recall: search, compact, format. Returns the
   * finished prompt block, or "" when the character has no prior memories.
   *
   * Shared by the load-time prefetch and the inline path so the two can never
   * drift — a prefetched result has to be exactly what the inline path would
   * have produced, or prefetching would silently change what characters
   * remember.
   */
  async function runFirstSeenRecall(
    speakerId: string,
    memoryStat: number,
    speakerName: string,
    scope: string,
    authoredMoments: RawMoment[],
    background = false
  ): Promise<string> {
    const firstSeenRaw = await retrieveFirstSeenMemories(speakerId, memoryStat, scope, speakerName);
    // Authored # memory_recall: merges ahead so its anchors survive dedup.
    const moments = dedupeMomentsByFrame([...authoredMoments, ...firstSeenRaw]);
    console.log(`[Memory] First-seen returned ${moments.length} moments for ${speakerId}`);
    if (moments.length === 0) return "";

    // A greeting-specific direction, not the current beat text — the beat
    // might be unrelated to the memories, which makes compaction return
    // empty. Note "(2)": the old wording ("their name if you learned it")
    // was an extraction ORDER — with the only name in evidence being a
    // misspoken vocative, the compactor obliged and rekeyed the player to
    // it. The name may come only from the player's own lines.
    const greetingDirection =
      `You are seeing this person again. From the memories below, summarize: ` +
      `(1) the strongest recent thing between you — something you did, felt, ` +
      `or promised, ` +
      `(2) the name the player gave you, if any — never a name you or anyone ` +
      `else merely used, ` +
      `(3) any deliberately recorded memory ([Memory event] lines) — those ` +
      `matter regardless of age, ` +
      `(4) if an [Outcome] line is present, how your last session in this ` +
      `story ended, ` +
      `(5) anything notable you OVERHEARD someone else say — as something ` +
      `you witnessed them say, never as your own words. ` +
      `Memories marked "another adventure" shape how you feel about the ` +
      `player, not what is happening here.`;
    const result = await compactAndFormat(moments, greetingDirection, speakerName, memoryStat, "", background, speakerId);
    console.log(`[Memory] First-seen compaction result: ${result.length} chars → ${result ? "HAS CONTENT" : "EMPTY"}`);
    if (result) return result;

    // Compaction returned empty despite having moments — inject raw moments
    // directly as a fallback. This bypasses Slot 2 entirely (handles cold-cache).
    console.warn("[Memory] First-seen compaction empty — using raw moment fallback");
    return formatRawMomentsForGreeting(moments, speakerName, memoryStat, ctx.getStoryId());
  }

  /**
   * Queue a character's first-seen recall, to be awaited on their first line.
   * Fire-and-forget.
   *
   * This is a ~19-second job on a 24B model (four memory searches, then a
   * compaction call that prefills ~900 tokens and decodes ~140), and it used
   * to run inline on the character's first reply — the single largest item in
   * a measured 50s turn. It runs through the background queue: one at a time,
   * only while generation is idle. (The first version fired all characters'
   * recalls concurrently at load; they fought the opening beat for a flat
   * decode budget and the reply waited 42s on a queue of half-done
   * compactions.) A recall the reply is actively waiting on is promoted —
   * the consumer calls `start` directly.
   *
   * Call AFTER resetSession(), which clears the map and the queue.
   */
  function prefetchFirstSeen(speakerId: string): void {
    if (!speakerId || firstSeenPrefetch.has(speakerId)) return;
    const sessionAtQueue = ctx.getSessionId();
    if (!sessionAtQueue) return;
    const scope = ctx.effectiveScope();
    if (scope === "none") return;
    if (seenCharactersThisSession.has(speakerId)) return;

    const charDef = ctx.getCharacterForSpeaker(speakerId)?.definition;
    const memoryStat = charDef?.memory ?? 7;
    if (memoryStat === 0) return;
    const speakerName = charDef?.name ?? speakerId;

    let started = false;
    // A consumer is awaiting this recall: it IS the reply's critical path now,
    // not background work. A promoted run goes off the lane (nothing can
    // cancel it), and a cancellation that raced the promotion re-runs it at
    // once. Re-queueing it would deadlock: the queue waits for generation to
    // go idle, and the generation that is busy is the one waiting on this
    // promise (a monologue opened on resume while the prefetch was still
    // compacting froze exactly so).
    let promoted = false;
    let resolveResult!: (v: string) => void;
    const promise = new Promise<string>((res) => {
      resolveResult = res;
    });
    const start = () => {
      if (started) return;
      started = true;
      // The session this recall was queued for may have closed (story exit,
      // memory clear) before its turn came — resolve empty, never search a
      // different session's stores.
      if (ctx.getSessionId() !== sessionAtQueue) {
        resolveResult("");
        return;
      }
      runFirstSeenRecall(speakerId, memoryStat, speakerName, scope, [], !promoted)
        .then((result) => {
          if (result) lastMemoriesByCharacter.set(speakerName, result);
          resolveResult(result);
        })
        .catch((e) => {
          if (isCancellation(e)) {
            started = false;
            if (promoted) {
              // A reply is already waiting on it: run again now (slot 2's KV
              // survived the cancel, so the prefill is mostly cached).
              start();
              return;
            }
            // A reply took the GPU back mid-compaction. The promise stays
            // pending: re-arm and re-queue, so it either runs at the next
            // idle window or immediately when a consumer promotes it.
            enqueueBackground(`first-seen:${speakerId}`, () => {
              start();
              return promise.then(() => {});
            });
            return;
          }
          // A failed prefetch must never poison the turn that consumes it:
          // "" makes the consumer fall through to the normal pipeline, as if
          // no prefetch had been started.
          console.warn(`[Memory] First-seen prefetch failed for ${speakerId}:`, e);
          resolveResult("");
        });
    };

    const promote = () => {
      promoted = true;
      start();
    };
    firstSeenPrefetch.set(speakerId, { promise, promote });
    enqueueBackground(`first-seen:${speakerId}`, () => {
      start();
      return promise.then(() => {});
    });
  }

  /**
   * The per-exchange compaction, off the critical path.
   *
   * A cache hit (same or near-same frames as a previous compaction for this
   * character) returns the finished block instantly — within a scene the
   * frame set grows by ~2 per exchange, so consecutive turns hit. On a miss,
   * a fresh compaction is queued for the idle time AFTER the reply, and THIS
   * turn answers with the character's last known memories block. Measured
   * cost of the old blocking behavior: 23.7s on the first typed reply of a
   * scene, for memories that were one exchange fresher than what this
   * returns. The hot context is in Recent Exchanges either way.
   */
  function staleWhileRecompact(
    moments: RawMoment[],
    beatText: string,
    characterName: string,
    memoryStat: number,
    playerMessage: string,
    speakerId?: string
  ): string {
    const cached = cachedCompactionFor(moments, characterName);
    if (cached) {
      lastMemoriesByCharacter.set(characterName, cached);
      return cached;
    }

    const sessionAtQueue = ctx.getSessionId();
    const refresh = async (): Promise<void> => {
      if (ctx.getSessionId() !== sessionAtQueue) return;
      try {
        const result = await compactAndFormat(moments, beatText, characterName, memoryStat, playerMessage, true, speakerId);
        console.log(
          `[Memory] Background compaction for ${characterName}: ${result.length} chars → ` +
            `${result ? "ready for next turn" : "EMPTY"}`
        );
      } catch (e) {
        if (isCancellation(e)) {
          // A reply took the GPU back — put the work back in line. Slot 2's
          // KV survives cancellation, so the re-run's prefill is mostly free.
          console.log(`[Memory] Background compaction for ${characterName} cancelled by a reply — re-queued`);
          enqueueBackground(`compaction:${characterName}`, refresh);
          return;
        }
        throw e;
      }
    };
    enqueueBackground(`compaction:${characterName}`, refresh);

    const stale = lastMemoriesByCharacter.get(characterName) ?? "";
    console.log(
      `[Memory] Compaction cache miss for ${characterName} — queued refresh, ` +
        (stale ? "using last known memories this turn" : "no prior block; replying without memories")
    );
    return stale;
  }

  /**
   * Perform a blocking memory search for the current exchange.
   * Uses a KV-safe keyword query first, then falls back to Slot 1 LLM queries if needed.
   * Returns novel moments or null if nothing found.
   */
  async function performMemorySearch(
    beatContext: string,
    speakerId: string | undefined,
    playerQuery: string | undefined,
    scope: string
  ): Promise<RawMoment[] | null> {
    const memorySessionId = ctx.getSessionId();
    if (!memorySessionId) return null;

    const sessionId = memorySessionId;
    const charStoreId = ctx.getStoreId(speakerId);
    // Pick ONE store: character .mv2 if character exists, story .mv2 otherwise.
    const storeTarget = charStoreId ?? "story";

    // Get the latest character message for search term generation context
    const conversationHistory = ctx.getConversationHistory();
    const latestCharMsg = conversationHistory
      .filter(h => h.role === "assistant")
      .slice(-1)[0]?.content ?? "";
    const latestPlayerMsg = playerQuery?.trim()
      || conversationHistory.filter(h => h.role === "user").slice(-1)[0]?.content
      || "";

    // Guard: don't search if there's no actual conversation content.
    // Beat text alone produces garbage search terms like ["open-ended conversation"].
    if (!latestCharMsg && !latestPlayerMsg) {
      console.log("[Memory] Skipping memory search — no conversation content yet");
      return null;
    }

    // Spontaneous vs cued: a search driven by the player's own message
    // (cued) reaches the FULL history — "remember when we interrogated
    // Bob?" must land however old it is; the fidelity rubric decides how
    // garbled it comes back. A beat-driven background search with no player
    // message (spontaneous) is windowed by the memory stat.
    const cued = !!playerQuery?.trim();
    const speakerMemoryStat = ctx.getCharacterForSpeaker(speakerId)?.definition?.memory ?? 7;
    const floorSec = cued
      ? undefined
      : spontaneousWindowFloorSec(speakerMemoryStat, Math.floor(Date.now() / 1000));

    try {
      const runSemanticSearch = async (
        queries: string[],
        source: string
      ): Promise<RawMoment[] | null> => {
        try {
          const moments = await recallMoments(
            sessionId,
            storeTarget,
            charStoreId,
            queries,
            5,           // context_radius
            3,           // max_moments
            Math.floor(ctx.getSearchCutoff() / 1000),
            scope,
            undefined,
            undefined,
            floorSec
          );
          if (moments.length > 0) {
              console.log("[Memory] Memory search complete:", moments.length, "moments from", storeTarget);
              addLogEntry({
                timestamp: new Date().toISOString(),
                category: 'memory',
                severity: 'safe',
                source,
                message: `Found ${moments.length} moments for current exchange`,
                details: { queries, store: storeTarget, momentCount: moments.length }
              });
              return moments;
          }
        } catch (e) {
          console.warn(`[Memory] Memory search failed for ${storeTarget}:`, e);
        }

        return null;
      };

      // Step 1: KV-safe keyword query (no Slot 1 LLM call on the hot path)
      // Split player message into focused clauses for better embedding matches
      const playerClauses = splitIntoClauses(latestPlayerMsg);

      // Build query list: clauses first, keyword fallback if clauses are empty
      const keywordQueries: string[] = [];
      if (playerClauses.length > 0) {
        keywordQueries.push(...playerClauses);
      } else {
        // Fallback for very short or filler messages ("haha yeah")
        const querySeed = [latestPlayerMsg, latestCharMsg, beatContext]
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
            .join(" ");
        if (!querySeed) return null;
        const keywordTerms = extractRecallTerms(querySeed);
        if (keywordTerms.length > 0) {
          keywordQueries.push(keywordTerms.join(" "));
        } else {
          keywordQueries.push(compressForPrompt(querySeed, 200));
        }
      }
      console.log("[Memory] KV-safe keyword query:", keywordQueries);

      const keywordResult = await runSemanticSearch(
        keywordQueries,
        "memory_recall_v2_keyword"
      );
      if (keywordResult) return keywordResult;

      // Step 2: LLM query generation fallback (Slot 1) when keyword search misses.
      let llmQueries: string[] = [];
      try {
        llmQueries = await generateSearchTerms(
          latestCharMsg.slice(0, 200),
          latestPlayerMsg.slice(0, 200),
          beatContext.slice(0, 200)
        );
        if (llmQueries.length > 0) {
          console.log("[Memory] LLM search terms fallback (slot 1):", llmQueries);
        }
      } catch (e) {
        console.warn("[Memory] Search term generation fallback failed:", e);
      }

      if (llmQueries.length > 0) {
        const normKeyword = keywordQueries.join(" ").toLowerCase().trim();
        const normLlm = llmQueries.join(" ").toLowerCase().trim();
        if (normLlm !== normKeyword) {
          const llmResult = await runSemanticSearch(
            llmQueries,
            "memory_recall_v2_llm_fallback"
          );
          if (llmResult) return llmResult;
        }
      }
    } catch (e) {
      console.warn("[Memory] Memory search failed:", e);
    }

    return null;
  }

  /**
   * Fetch the authored `# memory_recall:` channel for a beat. Only salient
   * frames (events/outcomes/summaries) can anchor a result; the surrounding
   * dialogue rides along via window expansion ("we defeated the dragon, and
   * then you said New York Knicks…"). Modes:
   * - `outcome`: the latest session outcome + playthrough summary
   * - `event`: the single latest authored `# memory_event:` note ONLY — no
   *   outcomes, no summaries, no embeddings, no older notes. The
   *   deterministic "last thing in the memory box" pull: with several notes
   *   pinned, the model picked whichever it liked and an older stamp could
   *   outvoice the newest. (Beware free queries here: "the note the player
   *   left" embeds almost identically to the automatic "the player left the
   *   story" outcomes.)
   * - `random`: one random salient memory (drawn from a per-kind balanced
   *   pool, so session-outcome spam can't dominate surprise callbacks)
   * - anything else: semantic query with `anchorSalientOnly`
   * The this-story/any-story limiter is the effective `# memory_scope:`.
   *
   * Memory-event frames in the result are later split OUT of compaction and
   * pinned verbatim via the Director's-recall prompt lane (author-voiced
   * text is exactly what the author wants said); outcome/summary frames
   * always compact into character voice (they're engine/LLM-voiced
   * bookkeeping).
   */
  async function fetchAuthoredRecall(value: string, speaker?: string): Promise<RawMoment[]> {
    const memorySessionId = ctx.getSessionId();
    if (!memorySessionId) return [];
    const scope = ctx.effectiveScope();
    if (scope === "none") return [];

    const charStoreId = ctx.getStoreId(speaker);
    const storeTarget = charStoreId ?? "story";
    const mode = value.toLowerCase();

    let moments: RawMoment[] = [];
    try {
      if (mode === "outcome") {
        const frames = await getSalientFrames(
          memorySessionId, storeTarget, 3,
          ["agentic:memory:outcome", "agentic:memory:summary"], scope
        );
        if (frames.length > 0) {
          moments = await expandSalientMoments(
            memorySessionId, storeTarget, charStoreId,
            frames.map((f) => f.frame_id), 5, scope
          );
        }
      } else if (mode === "event") {
        const frames = await getSalientFrames(
          memorySessionId, storeTarget, 1,
          ["agentic:memory:event"], scope
        );
        if (frames.length > 0) {
          moments = await expandSalientMoments(
            memorySessionId, storeTarget, charStoreId,
            frames.map((f) => f.frame_id), 2, scope
          );
        }
      } else if (mode === "random") {
        // Per-kind pool: without this, one automatic outcome per session
        // quickly outnumbers everything and "random" stops surprising.
        const [ev, oc, su] = await Promise.all([
          getSalientFrames(memorySessionId, storeTarget, 5, ["agentic:memory:event"], scope).catch(() => [] as TimelineInfo[]),
          getSalientFrames(memorySessionId, storeTarget, 5, ["agentic:memory:outcome"], scope).catch(() => [] as TimelineInfo[]),
          getSalientFrames(memorySessionId, storeTarget, 5, ["agentic:memory:summary"], scope).catch(() => [] as TimelineInfo[]),
        ]);
        const pool = [...ev, ...oc, ...su];
        if (pool.length > 0) {
          const pick = pool[Math.floor(Math.random() * pool.length)];
          moments = await expandSalientMoments(
            memorySessionId, storeTarget, charStoreId, [pick.frame_id], 5, scope
          );
        }
      } else {
        moments = await recallMoments(
          memorySessionId, storeTarget, charStoreId, [value],
          5, 3, undefined, scope, /* anchorSalientOnly */ true
        );
      }
    } catch (e) {
      console.warn(`[Memory] # memory_recall: "${value}" failed:`, e);
    }

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'memory',
      severity: 'safe',
      source: 'memory_recall',
      message: `Authored recall "${value}" → ${moments.length} moment(s) from ${storeTarget} store`,
      details: {
        query: value,
        mode: mode === "outcome" || mode === "random" || mode === "event" ? mode : "semantic",
        store: storeTarget,
        scope,
        momentCount: moments.length,
      },
    });
    return moments;
  }

  /**
   * Retrieve previous session memories using blocking LLM-driven recall.
   * Consumes any pending authored `# memory_recall:` fetch for this beat and
   * threads it into the pipeline (merged + deduped, ONE compaction). An
   * authored recall that finds nothing injects an explicit "no memory — do
   * not invent one" direction so the beat still plays sensibly.
   */
  async function retrievePreviousMemories(
    beatContext?: string,
    speakerId?: string,
    playerQuery?: string
  ): Promise<string> {
    const { memories, directorsRecall } = await resolveRecall(
      beatContext, speakerId, playerQuery, true
    );
    directorsRecallBlock = directorsRecall || null;
    return memories;
  }

  /**
   * The recall for one prompt assembly: the Previous Memories block and the
   * Director's-recall block.
   *
   * `consume` is true for a line the player will see: the queued authored
   * recall and the first-seen reunion recall are taken, once. It is false for
   * the speculative assembler, which must build the same prompt and change
   * nothing: it reads the queued recall and the first-seen prefetch and
   * leaves both for the real line. (It used to take them, so the real line
   * was generated without the author's recall.)
   */
  async function resolveRecall(
    beatContext: string | undefined,
    speakerId: string | undefined,
    playerQuery: string | undefined,
    consume: boolean
  ): Promise<{ memories: string; directorsRecall: string }> {
    // Consume the authored-recall channel FIRST — even when recall is gated
    // off below, a stale pending fetch must not leak into a later beat.
    let authoredMoments: RawMoment[] = [];
    let authoredRequested = false;
    let authoredLabel = "";
    if (pendingMemoryRecall) {
      const pending = pendingMemoryRecall;
      if (consume) pendingMemoryRecall = null;
      // Under scope "none" (cutscenes) the authored channel is suppressed
      // like every other memory feature — discard silently. Same for memory
      // stat 0: the author's recall never beats "no memory at all".
      const speakerMemoryStat = speakerId
        ? (ctx.getCharacterForSpeaker(speakerId)?.definition?.memory ?? 7)
        : 7;
      if (ctx.effectiveScope() !== "none" && speakerMemoryStat !== 0) {
        authoredRequested = true;
        authoredLabel = pending.label;
        authoredMoments = await pending.promise.catch(() => []);
      }
    }

    // Kind-split: authored MEMORY EVENTS are author-voiced — they bypass
    // compaction and pin verbatim via the Director's-recall prompt section
    // (adjacent to the 🎬 Scene Direction, NOT the 🧠 background pile whose
    // "do not dump" framing would suppress them). Outcome/summary anchors
    // and dialogue windows stay in the normal pipeline and get compacted
    // into character voice.
    let recalledEvents: RecalledEvent[] = [];
    if (authoredMoments.length > 0) {
      const split = splitEventFramesFromMoments(authoredMoments);
      authoredMoments = split.moments;
      recalledEvents = split.events;
    }
    const directorsRecall = formatDirectorsRecall(recalledEvents) || "";
    if (consume && recalledEvents.length > 0) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'memory',
        severity: 'safe',
        source: 'memory_recall',
        message: `Director's recall pinned ${recalledEvents.length} memory event(s) verbatim for this beat`,
        details: { events: recalledEvents.map((e) => e.text) },
      });
    }

    const base = await retrievePreviousMemoriesInner(
      beatContext, speakerId, playerQuery, authoredMoments, consume
    );

    let memories = base;
    if (authoredRequested && authoredMoments.length === 0 && recalledEvents.length === 0) {
      const isReserved =
        authoredLabel === "outcome" || authoredLabel === "random" || authoredLabel === "event";
      const subject = isReserved
        ? "how things went with this person before"
        : `"${authoredLabel}"`;
      const note =
        `(Memory check: you have no memory of ${subject}. ` +
        `Do not invent one — react naturally, with honesty or curiosity.)`;
      memories = base ? `${note}\n\n${base}` : note;
    }
    return { memories, directorsRecall };
  }

  /**
   * Memory Recall v3 pipeline (behind the authored-recall wrapper above):
   * 1. First-seen blocking recall (foundational context on first appearance)
   * 2. KV-safe keyword semantic search for this exchange
   * 3. Slot 1 LLM query fallback if keyword search misses
   * 4. Fall back to chronological if semantic search finds nothing
   * `authoredMoments` (the # memory_recall: channel) merges ahead of each
   * stage's results so its anchors survive dedup.
   */
  async function retrievePreviousMemoriesInner(
    beatContext?: string,
    speakerId?: string,
    playerQuery?: string,
    authoredMoments: RawMoment[] = [],
    consume = true
  ): Promise<string> {
    const memorySessionId = ctx.getSessionId();
    if (!memorySessionId) return "";

    // Capture the recall scope ONCE for this pipeline run — sticky tags can
    // change across the awaits below.
    const scope = ctx.effectiveScope();
    if (scope === "none") return "";

    // Read character's memory stat and name BEFORE the try so the catch-path
    // chronological fallback below can still reference speakerName. These are
    // pure in-memory lookups and never throw.
    const charDef = speakerId ? ctx.getCharacterForSpeaker(speakerId)?.definition : null;
    const memoryStat = charDef?.memory ?? 7; // default 7/10
    const speakerName = charDef?.name ?? speakerId ?? "Character";

    // Gate: memory = 0 means no memories at all
    if (memoryStat === 0) return "";

    try {
      const effectiveBeat = beatContext ?? "";
      const conversationHistory = ctx.getConversationHistory();
      const effectivePlayerMsg = playerQuery?.trim()
        || conversationHistory.filter(h => h.role === "user").slice(-1)[0]?.content
        || "";

      // 3. First-seen recall: the once-per-session reunion context for a
      //    character the player hasn't spoken to yet this session. Normally
      //    already done — prefetchFirstSeen runs it at story load, behind the
      //    loading screen — but a character who joins mid-story, or a story
      //    that skipped the prefetch, still runs it inline here.
      if (speakerId && !seenCharactersThisSession.has(speakerId) && !firstSeenInFlight.has(speakerId)) {
        // An authored # memory_recall: has anchors the load-time prefetch
        // could not have known about, so it always re-runs the recall.
        const prefetched = authoredMoments.length === 0 ? firstSeenPrefetch.get(speakerId) : undefined;
        if (prefetched) {
          // A preview reads the prefetch and leaves it for the real line.
          if (consume) {
            firstSeenPrefetch.delete(speakerId);
            seenCharactersThisSession.add(speakerId);
          }
          // Promote: if the recall is still waiting in the background queue,
          // run it NOW — the reply is blocked on it, so there is nothing more
          // important for the GPU to do. Idempotent when already running; a
          // promoted recall can no longer be parked behind the idle gate.
          prefetched.promote();
          const result = await prefetched.promise;
          console.log(`[Memory] First-seen prefetch consumed for ${speakerId}: ${result.length} chars`);
          if (result) return result;
          // Prefetch found nothing (or failed) — fall through to the normal pipeline.
        } else if (consume) {
          firstSeenInFlight.add(speakerId);
          let firstSeen = "";
          try {
            firstSeen = await runFirstSeenRecall(speakerId, memoryStat, speakerName, scope, authoredMoments);
            // Mark consumed only AFTER the recall actually ran — a failure on
            // this path must not burn the once-per-session reunion moment.
            seenCharactersThisSession.add(speakerId);
          } finally {
            firstSeenInFlight.delete(speakerId);
          }
          if (firstSeen) return firstSeen;
          // No prior memories — fall through to normal pipeline (generic greeting)
        }
        // A preview with no prefetch skips the inline recall: it is a
        // compaction call that belongs to the real line. The speculation
        // then misses its key and the real line runs the recall.
      }

      // 4. Blocking LLM-driven search for THIS exchange.
      //    Generates search terms via Slot 1, then runs semantic search.
      //    Blocks until results are available so they inform the current response.
      const searchRaw = await performMemorySearch(effectiveBeat, speakerId, playerQuery, scope);
      const searchResults = dedupeMomentsByFrame([...authoredMoments, ...(searchRaw ?? [])]);
      console.log(`[Memory] Search returned ${searchResults.length} moments (${authoredMoments.length} authored)`);
      if (searchResults.length > 0) {
        // An authored # memory_recall: must inform THIS line — the author
        // demanded it. Only that path still blocks on compaction.
        if (authoredMoments.length > 0) {
          const result = await compactAndFormat(searchResults, effectiveBeat, speakerName, memoryStat, effectivePlayerMsg, false, speakerId);
          console.log(`[Memory] Search compaction result: ${result.length} chars → ${result ? "HAS CONTENT" : "EMPTY"}`);
          return result;
        }
        return staleWhileRecompact(searchResults, effectiveBeat, speakerName, memoryStat, effectivePlayerMsg, speakerId);
      }

      // 5. LLM search returned nothing — fall back to synchronous keyword recall.
      const MAX_QUERY_LEN = 200;
      const truncate = (s: string) => s.length > MAX_QUERY_LEN ? s.slice(0, MAX_QUERY_LEN) : s;

      const latestUserMessage = conversationHistory
        .filter(h => h.role === "user")
        .slice(-1)[0]?.content;

      const querySeed = (playerQuery?.trim() || latestUserMessage?.trim() || beatContext?.trim());
      if (!querySeed) {
        // Nothing to search with — but an authored recall alone still plays.
        if (authoredMoments.length > 0) {
          return compactAndFormat(authoredMoments, effectiveBeat, speakerName, memoryStat, effectivePlayerMsg, false, speakerId);
        }
        return "";
      }

      const queries: string[] = [truncate(querySeed)];
      const queryTerms = extractRecallTerms(querySeed);
      if (queryTerms.length > 0) {
        const keywordQuery = truncate(queryTerms.join(" "));
        if (keywordQuery && keywordQuery !== queries[0]) {
          queries.push(keywordQuery);
        }
      }

      console.log("[Memory] Synchronous recall queries:", queries);

      const charStoreId = ctx.getStoreId(speakerId);
      // Pick ONE store: character .mv2 if character exists, story .mv2 otherwise.
      const storeTarget = charStoreId ?? "story";

      // Same spontaneous/cued rule as performMemorySearch: only a search
      // driven by the player's own message escapes the memory-stat window.
      const syncFloorSec = playerQuery?.trim()
        ? undefined
        : spontaneousWindowFloorSec(memoryStat, Math.floor(Date.now() / 1000));

      const maxMoments = 3;
      let moments: RawMoment[] = [];

      try {
        const candidate = await recallMoments(
          memorySessionId,
          storeTarget,
          charStoreId,
          queries,
          5,
          maxMoments,
          Math.floor(ctx.getSearchCutoff() / 1000),
          scope,
          undefined,
          undefined,
          syncFloorSec
        );
        if (candidate.length > 0) {
          moments = candidate;
        }
      } catch (e) {
        console.warn(`[Memory] Moment recall failed for ${storeTarget} store:`, e);
      }

      moments = dedupeMomentsByFrame([...authoredMoments, ...moments]);
      if (moments.length === 0) {
        return retrievePreviousMemoriesChronological(speakerId, speakerName, scope, syncFloorSec);
      }

      if (authoredMoments.length > 0) {
        return compactAndFormat(moments, effectiveBeat, speakerName, memoryStat, effectivePlayerMsg, false, speakerId);
      }
      return staleWhileRecompact(moments, effectiveBeat, speakerName, memoryStat, effectivePlayerMsg, speakerId);
    } catch (e) {
      console.warn("[Memory] Moment recall failed, falling back to chronological:", e);
    }

    // Fallback: chronological timeline (no embedding model required)
    return retrievePreviousMemoriesChronological(speakerId, speakerName, scope);
  }

  /**
   * Chronological fallback for memory retrieval.
   * Searches character store for cross-story memory, falls back to story store.
   * `floorSec` is the spontaneous-recall window (undefined = no floor).
   */
  async function retrievePreviousMemoriesChronological(
    speakerId?: string,
    speakerName: string = "Character",
    scope: string = "open",
    floorSec?: number
  ): Promise<string> {
    const memorySessionId = ctx.getSessionId();
    if (!memorySessionId) return "";

    try {
      // Pick ONE store: character .mv2 if character exists, story .mv2 otherwise.
      const charStoreId = ctx.getStoreId(speakerId);
      const storeTarget = charStoreId ?? "story";

      // Spoken lines only: this fallback quotes every entry back as speech,
      // and a clicked menu label was never said.
      const timeline = await getMemoryTimeline(
        memorySessionId,
        storeTarget,
        20,
        "agentic:dialogue:",
        true,
        scope,
        true
      );

      if (timeline.length === 0) return "";

      const previousEntries = [...timeline]
        .reverse()
        .filter(entry => entry.timestamp * 1000 < ctx.getSearchCutoff())
        .filter(entry => floorSec === undefined || entry.timestamp >= floorSec);

      if (previousEntries.length === 0) return "";

      // Attribute per entry. This store is witness-scoped, so labeling every
      // non-input line "You" (as this used to) hands the character other
      // people's words as their own.
      const lines: string[] = [];
      let sawOther = false;
      for (const entry of previousEntries) {
        if (!entry.search_text) continue;
        const clipped = compressForPrompt(entry.search_text, 180);
        if (!clipped) continue;

        if (entry.kind === "agentic:dialogue:input") {
          lines.push(`👤 Player: "${clipped}"`);
        } else if (!entry.speaker) {
          // A non-input frame with no speaker: narration, or a legacy frame
          // written without the tag. Claim nothing about who said it.
          lines.push(`🗨️ "${clipped}"`);
        } else {
          const who = ctx.resolveSpeakerName(entry.speaker, speakerName);
          if (who.trim().toLowerCase() === speakerName.trim().toLowerCase()) {
            lines.push(`🗨️ You (${speakerName}): "${clipped}"`);
          } else {
            lines.push(`🗨️ ${who}: "${clipped}"`);
            sawOther = true;
          }
        }

        if (lines.length >= 10) break;
      }

      if (lines.length === 0) return "";

      const legend = sawOther
        ? `"🗨️ You" = what you said. "👤 Player" = what they said.\n` +
          `"🗨️ <name>" = what someone else said in front of you — you only heard it.\n`
        : `"🗨️ You" = what you said. "👤 Player" = what they said.\n`;

      return (
        "🧠 Your Memories (from past sessions — things YOU remember):\n" +
        legend +
        "\n" +
        lines.join("\n") +
        "\n\nPRIORITY: Follow the 🎬 Scene Direction first. Memories are background — only reference one if it fits the moment naturally.\n" +
        "Do NOT recap or reference memories in greetings, hellos, or goodbyes unless the player brings it up.\n" +
        (sawOther
          ? "Never repeat a \"🗨️ <name>\" line as your own words or your own experience.\n"
          : "") +
        "If the player asks something your memories answer, USE your memories. Otherwise, do not volunteer them.\n"
      );
    } catch (e) {
      console.warn("[Memory] Failed to retrieve previous memories:", e);
      return "";
    }
  }

  return {
    retrievePreviousMemories,
    prefetchFirstSeen,

    /**
     * What `retrievePreviousMemories` + `consumeDirectorsRecall` would give
     * the next real line, without taking anything: the queued authored
     * recall, the Director's-recall lane and the first-seen recall all stay
     * for that line. For the speculative assembler only.
     */
    previewPreviousMemories(
      beatContext?: string,
      speakerId?: string
    ): Promise<{ memories: string; directorsRecall: string }> {
      return resolveRecall(beatContext, speakerId, undefined, false);
    },

    /**
     * A reply just started generating: take the GPU back from any background
     * compaction. The cancelled work re-queues itself (KV survives, so its
     * re-run prefill is mostly cached). Without this, a 30s compaction that
     * started during idle time halves the decode speed of a reply that
     * arrives 5 seconds in — the queue can gate what it STARTS, but only
     * cancellation stops what is already running.
     */
    interruptBackgroundWork(): void {
      compactionLane.cancel();
    },

    /**
     * Queue the authored `# memory_recall:` fetch for this beat's generation
     * (fires immediately; retrievePreviousMemories consumes it).
     */
    queueAuthoredRecall(label: string, speaker?: string): void {
      pendingMemoryRecall = {
        label,
        promise: fetchAuthoredRecall(label, speaker),
      };
    },

    /**
     * Return-and-clear the Director's-recall block for prompt assembly.
     * Real lines only: the speculative assembler reads the block through
     * `previewPreviousMemories` and never calls this.
     */
    consumeDirectorsRecall(): string {
      const block = directorsRecallBlock ?? "";
      directorsRecallBlock = null;
      return block;
    },

    /** Knot change: a pinned recall belongs to its own knot's beat. */
    clearDirectorsRecall(): void {
      directorsRecallBlock = null;
    },

    /** Session open: reset every per-session retrieval structure. */
    resetSession(): void {
      seenCharactersThisSession = new Set();
      compactionCache = [];
      lastMemoriesByCharacter.clear();
      firstSeenInFlight.clear();
      // Prefetches and queued background work belong to the session that
      // started them — their searches ran against the old session's cutoff.
      // (A task already RUNNING re-checks the session id itself.) Callers
      // must call prefetchFirstSeen AFTER this, never before.
      firstSeenPrefetch.clear();
      backgroundQueue.length = 0;
      if (backgroundTimer) {
        clearTimeout(backgroundTimer);
        backgroundTimer = null;
      }
      pendingMemoryRecall = null;
      directorsRecallBlock = null;
    },
  };
}

export type MemoryRecall = ReturnType<typeof createMemoryRecall>;
