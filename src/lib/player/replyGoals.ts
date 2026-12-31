// # on_reply: decide — conversation goals (Agentic Ink 1.15).
//
// A conversation beat lists goals as # option: lines. Every line the player
// sends is judged against them BEFORE the character answers:
//
//   - a goal with `-> stitch` in the SAME knot is a DETOUR: the stitch plays
//     as the answer (its # stat:, # media:, # beat:), and when it diverts
//     back to the conversation's own stitch the conversation RESUMES — no
//     new opening line, the reply count carries on. To the player it is one
//     continuous talk; to the author each goal is a deliberate scene.
//   - a goal whose target is in ANOTHER knot ends the conversation.
//   - no goal met (or an option with no divert): the ordinary reply.
//
// This module holds the judge call and the two pure decisions (what gets
// parked, what counts as coming back). The state they act on — exchange
// count, scoring conversation, the pipeline's generation queue — stays in
// StoryPlayer: submitInput routes, advanceAndCollect resumes.

import { addLogEntry } from "$lib/stores/transparencyStore";
import { decideCategory, withNoGoalLane, type DecideOption } from "$lib/decide";
import { parseOptionValue, type ParsedDecideOption } from "$lib/storyPlayerHelpers";
import type { AttributedEntry } from "$lib/dialoguePrompt";
import type { DialogueBeatInfo } from "$lib/inkEngine";

/** A conversation set aside while a goal's stitch plays. */
export interface ParkedConversation {
  /** Flow label (knot or knot.stitch) of the step that declared the beat. */
  location: string | null;
  /** The conversation beat's text as it was when the line was routed. */
  beat: string;
  /** Replies used, INCLUDING the routed line. */
  exchangeCount: number;
  /** The routed line and who it was said to — answered normally if the
   *  stitch comes back without anyone speaking. */
  playerLine: string;
  target: string | undefined;
  /** Beats generated so far when the line was routed (did the detour speak?). */
  generationsAtRoute: number;
  /** The # llm_scoring: transcript so far (with the routed line), or null. */
  scoringConversation: AttributedEntry[] | null;
}

export interface ReplyGoalVerdict {
  /** The winning goal, when it has somewhere to go. Null = ordinary reply. */
  goal: DecideOption | null;
  /** Label the judge returned ("" for no verdict). */
  label: string;
}

/**
 * Judge one player line against the beat's goals. Never throws: no options,
 * a judge failure or a timeout all return "ordinary reply" — a conversation
 * must never soft-lock on its director.
 */
export async function judgeReplyGoal(
  playerLine: string,
  rawOptions: string[] | undefined,
  lastCharacterLine: string | undefined,
): Promise<ReplyGoalVerdict> {
  const authored = (rawOptions ?? [])
    .map(parseOptionValue)
    .filter((o): o is ParsedDecideOption => o !== null);
  if (authored.length === 0) {
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: "warning",
      source: "on_reply",
      message: "# on_reply: decide has no # option: lines — every line gets the ordinary reply",
      details: { line: playerLine },
    });
    return { goal: null, label: "" };
  }

  const options = withNoGoalLane(
    authored.map((o) => ({ label: o.label, description: o.description, divert: o.divert })),
  );
  const result = await decideCategory(playerLine, options, {
    goals: true,
    context: lastCharacterLine,
  });
  const chosen = result.index >= 0 ? options[result.index] : null;
  const goal = chosen?.divert ? chosen : null;

  addLogEntry({
    timestamp: new Date().toISOString(),
    category: "ink",
    severity: result.fallback ? "warning" : "safe",
    source: "on_reply",
    message: goal
      ? `Goal met: "${goal.label}" → ${goal.divert}`
      : chosen
        ? `No goal met ("${chosen.label}") — ordinary reply`
        : `No verdict on the goals — ordinary reply (${result.reasoning})`,
    details: { line: playerLine, options: options.map((o) => o.label), ...result },
  });

  return { goal, label: chosen?.label ?? "" };
}

/**
 * Is this beat step the parked conversation coming back? It must be a
 * conversation-goals beat again, and either at the same place or with the
 * same beat text. The place makes a `$var$` the detour changed inside the
 * beat still count as the same beat; the text covers a missing flow label
 * (a conversation restored from a save has none recorded).
 */
export function isParkedConversationBack(
  parked: ParkedConversation | null,
  beatInfo: DialogueBeatInfo,
  flowLabel: string | null,
): parked is ParkedConversation {
  if (!parked || !beatInfo.beat || !beatInfo.onReplyDecide) return false;
  if (parked.location && flowLabel && parked.location === flowLabel) return true;
  return parked.beat === beatInfo.beat;
}
