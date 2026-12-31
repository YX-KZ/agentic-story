// Llama-server dialogue-slot bookkeeping for StoryPlayer (SPLIT-P4).
// Pure client-side accounting of the LLM slot contract:
// slot 0 scratch, 1 memory-query/judge/scoring, 2 compaction, 3+ dialogue —
// one dedicated slot per story character, sized at story load ONLY.
// The registry never talks to llama-server itself; setupDialogueSlots in
// StoryPlayer owns the (relaunch-capable, story-load-only) pool sizing and
// records the result here.

import { addLogEntry } from "$lib/stores/transparencyStore";
import type { SlotPlan, StreamDonePayload } from "$lib/bridge";

// First dialogue slot. Each story character gets a dedicated llama-server
// slot (3, 4, 5, ...) assigned by setupDialogueSlots() at story load so
// their system prompt stays KV-cached for the whole session. Characters
// beyond the settings cap share the last slot.
export const DIALOGUE_SLOT_BASE = 3;
export const LLM_SLOT_MEMORY_QUERY = 1;

export interface LlmSlotSnapshot {
  id?: number;
  id_task?: number | null;
  is_processing?: boolean | null;
  prompt_chars?: number | null;
  prompt_preview?: string | null;
  generated_chars?: number | null;
  cache_prompt?: boolean | null;
  return_progress?: boolean | null;
}

/** Find one slot's snapshot in a llama-server /slots payload. */
export function getSlotSnapshot(slots: unknown, slotId: number): LlmSlotSnapshot | undefined {
  if (!Array.isArray(slots)) {
    return undefined;
  }

  return slots.find((slot): slot is LlmSlotSnapshot => {
    return Boolean(slot && typeof slot === 'object' && (slot as LlmSlotSnapshot).id === slotId);
  });
}

export class DialogueSlotRegistry {
  /** ink slot name -> llama-server slot id (built once at story load) */
  private map: Record<string, number> = {};
  plan: SlotPlan | null = null;
  /**
   * Which character's system prompt currently occupies each dialogue slot.
   * On dedicated slots this never changes after warm-up; on a shared overflow
   * slot it flags the (expensive) full-reprocess swaps for the transparency pane.
   */
  private occupant: Record<number, string> = {};

  // Slow-multi-character heuristic: generation speed (ms/token, excluding
  // prefill) is sampled per dialogue stream; if it degrades badly vs the
  // session's early baseline while extra character slots are active, suggest
  // lowering max_character_slots. One warning per session.
  private msPerTokenSamples: number[] = [];
  private slowMultiCharWarned = false;

  slotFor(speaker?: string): number {
    if (speaker && speaker in this.map) {
      return this.map[speaker];
    }
    return DIALOGUE_SLOT_BASE;
  }

  /** Track slot occupancy; log when a shared slot swaps characters (KV reprocess). */
  noteUse(speaker: string | undefined, slot: number): void {
    const name = speaker ?? "(default)";
    const occupant = this.occupant[slot];
    if (occupant && occupant !== name) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'info',
        source: 'dialogue_slots',
        message: `Slot ${slot} swap: ${occupant} → ${name} (full prompt reprocess)`,
        details: { slot, from: occupant, to: name },
      });
    }
    this.occupant[slot] = name;
  }

  /** Record a warmed slot's occupant without the swap check (initial prefill). */
  markOccupant(slot: number, name: string): void {
    this.occupant[slot] = name;
  }

  /**
   * Build the character → slot map from the active plan: the first
   * `dialogue_slot_count` characters get dedicated slots, the rest share the
   * last one. Returns the dedicated/overflow split for the caller's warm-up
   * and transparency logging.
   */
  assignFromPlan(slotNames: string[]): { dedicated: string[]; overflow: string[]; lastSlot: number; map: Record<string, number> } {
    if (!this.plan) throw new Error("assignFromPlan requires a slot plan");
    const { dialogue_slot_base: base, dialogue_slot_count: count } = this.plan;
    const lastSlot = base + count - 1;
    this.map = {};
    for (let i = 0; i < slotNames.length; i++) {
      this.map[slotNames[i]] = i < count ? base + i : lastSlot;
    }
    return {
      dedicated: slotNames.slice(0, count),
      overflow: slotNames.slice(count),
      lastSlot,
      map: { ...this.map },
    };
  }

  private checkDialogueGenerationSpeed(result: StreamDonePayload): void {
    if (!result.tokenCount || result.tokenCount < 20) return; // too short to measure
    const genMs = result.durationMs - (result.timeToFirstTokenMs ?? 0);
    if (genMs <= 0) return;
    const msPerToken = genMs / result.tokenCount;
    this.msPerTokenSamples.push(msPerToken);

    const BASELINE_SAMPLES = 3;
    if (this.slowMultiCharWarned) return;
    if (this.msPerTokenSamples.length <= BASELINE_SAMPLES) return;
    if (!this.plan || this.plan.n_parallel <= 4) return;

    const baseline =
      this.msPerTokenSamples.slice(0, BASELINE_SAMPLES).reduce((a, b) => a + b, 0) /
      BASELINE_SAMPLES;
    if (baseline > 0 && msPerToken > baseline * 2.5) {
      this.slowMultiCharWarned = true;
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'warning',
        source: 'dialogue_slots',
        message:
          `Generation is slowing down with this many characters (${Math.round(msPerToken)} ms/token vs ` +
          `${Math.round(baseline)} ms/token earlier). Consider lowering Characters Ready at Once in Settings → Data → AI Models → Advanced ` +
          `(takes effect the next time you start a story).`,
        details: {
          msPerToken: Math.round(msPerToken),
          baselineMsPerToken: Math.round(baseline),
          nParallel: this.plan.n_parallel,
          samples: this.msPerTokenSamples.length,
        },
      });
    }
  }

  logStreamDiagnostics(result: StreamDonePayload): void {
    const kv = result.kvCache;
    const cacheInfo = kv
      ? `, cache: ${Math.round(kv.cacheHitRate * 100)}% (${kv.promptTokensCached}/${kv.promptTokensTotal}), promptEval: ${kv.promptTokensEvaluated}`
      : '';
    const slotInfo = result.idSlot !== undefined
      ? `, slot: ${result.idSlot}, cachePrompt: ${result.cachePrompt}`
      : '';

    console.log(`[Streaming] TTFT: ${result.timeToFirstTokenMs}ms, tokens: ${result.tokenCount}, total: ${result.durationMs}ms${cacheInfo}${slotInfo}`);

    this.checkDialogueGenerationSpeed(result);

    const requestedSlot = result.idSlot ?? DIALOGUE_SLOT_BASE;
    const beforeSlot = getSlotSnapshot(result.slotsBefore, requestedSlot);
    const afterSlot = getSlotSnapshot(result.slotsAfter, requestedSlot);

    if (beforeSlot || afterSlot) {
      console.log(`[Streaming] Slot ${requestedSlot} summary:`, {
        beforePromptChars: beforeSlot?.prompt_chars,
        beforeProcessing: beforeSlot?.is_processing,
        beforeCachePrompt: beforeSlot?.cache_prompt,
        beforePreview: beforeSlot?.prompt_preview,
        afterPromptChars: afterSlot?.prompt_chars,
        afterProcessing: afterSlot?.is_processing,
        afterCachePrompt: afterSlot?.cache_prompt,
        afterPreview: afterSlot?.prompt_preview,
      });
    }

    if (result.slotsBefore !== undefined || result.slotsAfter !== undefined) {
      console.log('[Streaming] Slot snapshots JSON:', JSON.stringify({
        before: result.slotsBefore,
        after: result.slotsAfter,
      }, null, 2));
    }
  }
}
