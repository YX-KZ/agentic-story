// Dialogue-wheel LLM fill orchestration (SPLIT-P5b).
//
// Owns runWheelFill — the slot-1 call that realizes hints, invents say-lines,
// and places auto choices for the wheel (wheel P5c feature). The reactive
// pieces stay in StoryPlayer: the $derived assembly chain computes the fill
// key, the trigger $effect calls run(key), and the wheelFill/wheelFillInFlight
// $state (which feeds wheelDisplay) is written back through ctx setters.
// Slot 1, cachePrompt: false (slot contract). One attempt per key: failures
// fall back to concrete-segments-only, never retry-loop; a stale result
// simply never applies (the key no longer matches).

import { addLogEntry } from "$lib/stores/transparencyStore";
import {
  WHEEL_FILL_SYSTEM,
  buildWheelFillPrompt,
  parseWheelFill,
  type AttributedEntry,
} from "$lib/dialoguePrompt";
import { simpleCompletion } from "$lib/bridge";
import { wheelFillFormat } from "$lib/llmSchemas";
import { WHEEL_POSITION_KEYS } from "$lib/wheel";
import { createCancellableLane, isCancellation } from "$lib/cancellableLane";
import { LLM_SLOT_MEMORY_QUERY } from "$lib/player/slotRegistry";
import type { AssembledWheel, WheelFillResult, WheelSpec } from "$lib/wheel";
import type { DialogueBeatInfo } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";

// (No engine access here — the fill result flows back through ctx setters and
// applies via the component's wheelDisplay $derived.)
import type { ScoringConfig } from "$lib/player/scoring";

export interface WheelFillCtx {
  /** The current $derived wheel assembly (null when the wheel is hidden). */
  getWheelAssembly(): { spec: WheelSpec; assembled: AssembledWheel } | null;
  getDialogueBeat(): DialogueBeatInfo;
  getCurrentTags(): StoryTags;
  getScoringConfig(): ScoringConfig | null;
  getConversationHistory(): AttributedEntry[];
  getIsMultiPartyScene(): boolean;
  getDisplayNameForSlot(slotName: string): string;
  /** The player's active voice identity ("Nova (she/her) — …"), or "". */
  getPlayerVoiceIdentity(): string;
  // Markup-feeding reactive state — stays $state in StoryPlayer.
  setWheelFill(v: { key: string; result: WheelFillResult } | null): void;
  setWheelFillInFlight(v: boolean): void;
}

/**
 * Token budget for one fill reply, sized to what it was asked for. A fixed
 * 320 truncated full-wheel fills: 8 invented lines (a room whose choices are
 * hidden — `# show_choices: after_max` — leaves every slot to the LLM) at
 * ~40–60 tokens each with the JSON keys ran out mid-array, the reply failed
 * to parse, and the wheel rendered empty. Per line: the grammar's 160-char
 * text cap (~40 tokens) plus ~22 for `position`/`sentiment`/punctuation.
 */
export function wheelFillMaxTokens(lines: number, choices: number): number {
  return Math.max(320, 48 + 64 * lines + 16 * choices);
}

export function createWheelFill(ctx: WheelFillCtx) {
  // The fill's cancellable lane (see $lib/cancellableLane). The wheel decorates
  // the NEXT decision; the moment the player makes THIS one — types a line,
  // clicks a choice, leaves the scene — the fill is stale-by-definition and
  // its decode is stealing from the reply the player is now waiting on.
  const fillLane = createCancellableLane();

  async function runWheelFill(key: string): Promise<void> {
    const assembly = ctx.getWheelAssembly();
    if (!assembly) return;
    ctx.setWheelFillInFlight(true);
    const { spec, assembled } = assembly;
    const hints = assembled.segments
      .filter((s) => s.pendingFill)
      .map((s) => ({ position: s.position, hint: s.text }));
    const autoChoices = assembled.segments
      .filter((s) => s.autoPlaced && s.choiceIndex !== undefined)
      .map((s) => ({ index: s.choiceIndex!, text: s.text }));

    const dialogueBeat = ctx.getDialogueBeat();
    const currentTags = ctx.getCurrentTags();
    const prompt = buildWheelFillPrompt({
      axes: { x: spec.x, y: spec.y },
      mood: spec.mood,
      mode: spec.mode,
      topics: spec.topics,
      beat: dialogueBeat.beat ?? (typeof currentTags.beat === 'string' ? currentTags.beat : undefined),
      goal: dialogueBeat.goal ?? (typeof currentTags.goal === 'string' ? currentTags.goal : undefined),
      scoreHints: ctx.getScoringConfig()?.hints,
      recent: ctx.getConversationHistory(),
      multiParty: ctx.getIsMultiPartyScene(),
      displayNameFor: ctx.getDisplayNameForSlot,
      hints,
      choices: autoChoices,
      fillPositions: assembled.fillPositions,
      playerIdentity: ctx.getPlayerVoiceIdentity(),
    });
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: 'safe',
      source: 'wheel',
      message: `Wheel fill requested (slot ${LLM_SLOT_MEMORY_QUERY}): ${hints.length} hint(s) to realize, ${autoChoices.length} choice(s) to place, ${assembled.fillPositions.length} line(s) to invent`,
      details: { prompt },
    });

    // What the reply may legally contain — the grammar enumerates exactly
    // these, and the parser validates against the same lists.
    const valid = {
      positions: [...new Set([...assembled.fillPositions, ...hints.map((h) => h.position)])],
      choiceIndexes: autoChoices.map((c) => c.index),
    };

    try {
      const raw = await fillLane.run((requestId) =>
        simpleCompletion(prompt, WHEEL_FILL_SYSTEM, 0.7, wheelFillMaxTokens(valid.positions.length, valid.choiceIndexes.length), {
          idSlot: LLM_SLOT_MEMORY_QUERY,
          cachePrompt: false,
          requestId,
          responseFormat: wheelFillFormat({ ...valid, allPositions: WHEEL_POSITION_KEYS }),
        })
      );
      const parsed = parseWheelFill(raw, valid);
      ctx.setWheelFill({ key, result: parsed ?? { fill: [], choices: [] } });
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: parsed ? 'safe' : 'warning',
        source: 'wheel',
        message: parsed
          ? `Wheel fill ready: ${parsed.fill.map((f) => `${f.position}: "${f.text}"`).join(' — ') || 'no lines'}${parsed.choices.length > 0 ? `; placed ${parsed.choices.length} choice(s)` : ''}`
          : 'Wheel fill unparseable — wheel keeps its concrete segments (free text always available)',
        details: { raw },
      });
    } catch (e) {
      if (isCancellation(e)) {
        // The player decided — the fill is moot, not failed. Store NOTHING
        // for this key: if the same wheel is ever needed again (same knot,
        // same exchange), the trigger effect re-runs the fill once the
        // reply's generation settles; usually the key has moved on.
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'llm',
          severity: 'safe',
          source: 'wheel',
          message: 'Wheel fill cancelled — the player decided; GPU handed to the reply',
          details: { key },
        });
        return;
      }
      // No model / call failed: concrete segments only for this key.
      ctx.setWheelFill({ key, result: { fill: [], choices: [] } });
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'warning',
        source: 'wheel',
        message: `Wheel fill failed (${e instanceof Error ? e.message : String(e)}) — wheel keeps its concrete segments`,
        details: {},
      });
    } finally {
      ctx.setWheelFillInFlight(false);
    }
  }

  /** Abort the in-flight fill, if any — called at every decision point. */
  function cancelWheelFill(): void {
    fillLane.cancel();
  }

  return { runWheelFill, cancelWheelFill };
}

export type WheelFill = ReturnType<typeof createWheelFill>;
