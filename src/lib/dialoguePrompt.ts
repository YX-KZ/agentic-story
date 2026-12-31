/**
 * Dialogue prompt assembly — pure helpers shared by every dialogue generator
 * in StoryPlayer (beat generation, response-to-input, and bystander
 * interjections).
 *
 * Assembly only: streaming, JSON parsing, and goal handling stay in
 * StoryPlayer. Keeping this module pure makes the prompt format unit-testable
 * (see dialoguePrompt.test.ts) and guarantees all callers render conversation
 * history identically — which matters for KV-cache prefix stability.
 */

import {
  WHEEL_POSITION_KEYS,
  type WheelFillResult,
  type WheelPosition,
  type WheelSentiment,
} from "./wheel";

/** One conversation-history entry, attributed for multi-party scenes. */
export interface AttributedEntry {
  role: "user" | "assistant" | "system" | string;
  content: string;
  /** Ink slot name of the character who spoke (assistant lines). */
  speaker?: string;
  /** Ink slot name (or "player") the line was directed at. */
  addressee?: string;
  /** How a "user" line was entered: a typed message vs a menu choice. */
  inputMode?: "choice" | "text";
  /**
   * True when a "user" choice selection changed the scene (navigation). These
   * render as a player action ("👤 (action) …") rather than quoted speech, so
   * the model doesn't read a menu label as something the player said aloud.
   */
  navigation?: boolean;
  /**
   * Ink slot names present when this line was recorded — a snapshot of the
   * addressable cast. Used to scope Recent Exchanges so a character only sees
   * lines they witnessed (see formatRecentExchanges `witnessSlot`).
   *   - undefined → legacy/unstamped: always shown.
   *   - []        → nobody present (cast-less scene/marker): hidden from all.
   * Distinct from memory-store witnesses (computeWitnessList in witnesses.ts),
   * which are character IDs + "player", not slot names.
   */
  witnessSlots?: string[];
  /**
   * The speaker's private thought on this line (the reply's `internal` field;
   * assistant lines only). Rendered ONLY into that same character's own next
   * prompt — under their most recent own line, as "💭 You are thinking: …" — so the mood
   * behind a line carries into the next one. Never shown to another character,
   * the interjection judge, wheel fill, scoring, or memoryRecall's formatter.
   * Persists in saves as an optional-additive field (SAVE_VERSION unchanged).
   */
  internal?: string;
}

export interface PromptSectionDiagnostic {
  name: string;
  included: boolean;
  chars: number;
  approxTokens: number;
}

/** A named prompt section; empty text means "excluded" in diagnostics. */
export interface PromptSection {
  name: string;
  text: string;
}

/** Maximum entries kept in a conversation history (sliding window). */
export const MAX_CONVERSATION_HISTORY = 35;

/** Shared section 1 of every dialogue prompt. */
export const PRIORITY_FRAMING =
  "🎯 Your job: follow the 🎬 Scene Direction below. That is your script for this moment. " +
  "If you have 🧠 Memories, use them naturally — reference past events, names, and details when they fit the conversation. " +
  "Do not list or recap all your memories at once.\n\n";

/**
 * Shared final section: the JSON format reminder. This is the ONE place the
 * reply shape is requested per turn (the system prompt's OUTPUT FORMAT teaches
 * the same fields once, cached). `dialogue` must stay first — the stream parser
 * reveals it as it decodes and drops everything after its closing quote.
 *
 * `goal_achieved` is requested only when the beat has `# goal:` (typed-reply
 * path). It goes SECOND: it is the one field whose loss changes flow, and a
 * truncated tail falls to the extractDialogue fallback where it silently stays
 * false — so it must not sit behind the free-text `internal`.
 */
export function jsonReminder(opts: { goal: boolean }): string {
  const goalField = opts.goal ? '"goal_achieved": true/false, ' : "";
  return (
    "\n\n⚠️ Respond with JSON only: " +
    `{"dialogue": "your reply", ${goalField}"internal": "your private thought", "expression": "emotion"}`
  );
}

/** The no-goal reminder — beats, interjections, and goal-less replies. */
export const JSON_REMINDER = jsonReminder({ goal: false });

/**
 * The player's turn budget for this conversation: `# max_exchanges:` capped by
 * an `# after_exchanges:` cut (whose Nth line cuts away without a reply).
 * null = unlimited (`infinite` and no cut).
 */
export function playerTurnLimit(maxExchanges: number, afterExchangesCount?: number): number | null {
  const cut = afterExchangesCount && afterExchangesCount > 0 ? afterExchangesCount : null;
  if (maxExchanges === -1) return cut;
  return cut === null ? maxExchanges : Math.min(maxExchanges, cut);
}

/**
 * `# exchanges_aware: true` (1.13): tell the character how many tries the
 * player has left in this conversation, as PRIVATE pacing — the beat decides
 * whether the count is voiced ("clock's ticking — one more shot"). Placed late
 * in the message (after Recent Exchanges) because it changes every turn and
 * must not break the KV-cached prefix. Empty when the tag is off or the
 * conversation is unlimited.
 *
 * `exchangeCount` = player lines already sent in this scene (a typed reply is
 * generated AFTER its line is counted; a beat's opener sees 0).
 */
export function buildExchangesLeftSection(opts: {
  aware: boolean;
  maxExchanges: number;
  afterExchangesCount?: number;
  exchangeCount: number;
}): string {
  if (!opts.aware) return "";
  const limit = playerTurnLimit(opts.maxExchanges, opts.afterExchangesCount);
  if (limit === null || limit <= 0) return "";
  const tries = (n: number) => `${n} ${n === 1 ? "try" : "tries"}`;
  const note = " Private pacing note: only mention the count if the 🎬 Scene Direction asks you to.";
  const used = Math.max(0, opts.exchangeCount);
  const left = Math.max(0, limit - used);
  let line: string;
  if (used === 0) {
    line = `The player gets ${tries(limit)} in this conversation.`;
  } else if (left > 0) {
    line = `The player has used ${used} of ${tries(limit)}; ${left} left after this reply.`;
  } else {
    line = `That was the player's last try (${used} of ${limit}).`;
  }
  return `⏳ Tries: ${line}${note}\n\n`;
}

/**
 * The goal-evaluation rubric — ONE copy shared by the typed-reply path
 * (conversationReply.ts, inline in its GoalEval block) and the monologue
 * interjection judge (player/monologuePlan.ts). Byte-identical text in both
 * so the two paths grade the same player line the same way.
 */
export const GOAL_EVAL_RULES =
  `\nCRITICAL: player must EXPRESS intent, not just mention related words.` +
  `\n- ASKING about the goal is NOT achieving it ("what's your goal?" = false)` +
  `\n- QUESTIONING or being uncertain is NOT achieving it ("should we proceed?" = false)` +
  `\n- Only AFFIRMATIVE statements count ("let's move on" = true, "I want to proceed" = true, "yes, continue" = true)` +
  `\n\nSet goal_achieved: true ONLY if the player clearly expresses the intent. When in doubt, set false.`;

/**
 * Teaches the `internal` field and the "💭 You are thinking:" carry-over line.
 * Appended to every character's SYSTEM prompt via getCharacterPromptForSpeaker
 * (next to STYLE_MARKUP_SYSTEM) so inline AND TOML characters get it, taught
 * once and cached. The line itself is emitted by formatRecentExchanges under
 * the character's most recent own line only.
 */
export const INTERNAL_CARRY_SYSTEM =
  "\n\n## Your private thoughts\n" +
  'Your reply\'s "internal" field is ONE short sentence: what you privately think or feel about ' +
  "the line you just said. Nobody hears it. In 🗒 Recent Exchanges, the line \"💭 You are thinking: …\" " +
  "under your latest line is that private thought — it is your state of mind right now. Let it drive " +
  "how you speak next (if you were angry or afraid, you still are unless something has changed), " +
  "and never say the thought aloud.";

/**
 * Delivery-markup instruction appended to every character's SYSTEM prompt (the
 * "master prompt") via getCharacterPromptForSpeaker — so it is taught once,
 * cached with the prompt, and consistent for warm + generate. Teaches the three
 * built-in voices and restricts them to spoken dialogue only (never narration/
 * descriptions/actions). Custom styles are author-applied, never model-emitted.
 * See textMarkup.ts.
 */
export const STYLE_MARKUP_SYSTEM =
  "\n\n## Delivery markup (spoken dialogue ONLY)\n" +
  "Inside your spoken words you may mark how a line is delivered — and ONLY inside spoken " +
  "dialogue, never in narration, scene descriptions, stage directions, or actions:\n" +
  "- If you are yelling or shouting, wrap those words in double exclamation marks: !!LIKE THIS!!\n" +
  "- If you are whispering or speaking softly or scared, wrap them in double parentheses: ((like this))\n" +
  "- To call out an important name or key term, wrap it in double square brackets: [[like this]]\n" +
  "Hug the words — no spaces just inside the marks. Use this sparingly, only when it fits; " +
  "if a line is normal speech, write it plainly with no marks.";

/** Normalize whitespace and cap text for prompt injection. */
export function compressForPrompt(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, maxChars) + "...";
}

/** Rough token heuristic for quick diagnostics in UI logs. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface RecentExchangesOptions {
  /** Slot name of the character being prompted ("You (Name)" marking). */
  selfSlot?: string;
  /** ≥2 addressable characters in the scene → attributed rendering. */
  multiParty: boolean;
  /** Slot name → display name. Defaults to identity. */
  displayNameFor?: (slot: string) => string;
  /** Number of trailing entries to include (default 6). */
  limit?: number;
  /**
   * Slot name of the character being prompted. When set, entries whose
   * `witnessSlots` is defined and excludes this slot are dropped BEFORE the
   * trailing-`limit` slice — so the character only sees lines they witnessed
   * (no cross-scene / other-room leakage). Omit (e.g. the interjection judge)
   * to keep the full, unfiltered window.
   */
  witnessSlot?: string;
}

/**
 * Render the trailing conversation history for the Recent Exchanges section.
 *
 * Single-party scenes use the legacy role-only format (byte-identical to the
 * pre-multi-character implementation, so existing stories keep their KV-cache
 * prefixes and prompt shape):
 *
 *   👤 "Who runs the card game?"
 *   🗨️ "Ask Vasquez, not me."
 *
 * Multi-party scenes attribute every line so the prompted character can tell
 * who said what to whom:
 *
 *   👤 Player (to Briggs): "Who runs the card game?"
 *   🗨️ You (Briggs): "Ask Vasquez, not me."
 *   🗨️ Vasquez: "Maybe I do."
 *
 * The prompted character's MOST RECENT own line (and only that one) carries
 * its recorded private thought, on its own line beneath, when `selfSlot` is given:
 *
 *   🗨️ You (Briggs): "Ask Vasquez, not me."
 *   💭 You are thinking: He's hiding something.
 *
 * Another character's thought never renders here (knowledge isolation), and
 * callers without `selfSlot` (interjection judge, wheel fill) never see any.
 * Output is byte-identical to the plain form when no thought is recorded.
 *
 * Returns "" when there is no history.
 */
export function formatRecentExchanges(
  history: AttributedEntry[],
  opts: RecentExchangesOptions
): string {
  const limit = opts.limit ?? 6;
  // Witness scoping first, then the trailing window: a character only sees
  // lines they were present for. Unstamped (undefined) entries are always
  // visible for back-compat; explicitly empty witnessSlots are seen by nobody.
  const scoped =
    opts.witnessSlot === undefined
      ? history
      : history.filter(
          (h) => h.witnessSlots === undefined || h.witnessSlots.includes(opts.witnessSlot!)
        );
  const recent = scoped.slice(-limit);
  if (recent.length === 0) return "";

  const nameFor = opts.displayNameFor ?? ((slot: string) => slot);

  // The one own line that carries its private thought: the prompted
  // character's most recent assistant entry in the window that has one.
  // Older own lines render plain even when they recorded a thought.
  let thoughtIndex = -1;
  if (opts.selfSlot !== undefined) {
    for (let i = recent.length - 1; i >= 0; i--) {
      const h = recent[i];
      if (h.role === "assistant" && h.speaker === opts.selfSlot) {
        if (h.internal && h.internal.trim()) thoughtIndex = i;
        break;
      }
    }
  }
  // Rendered as its own line right under the quote, addressed to the model in
  // the second person: a bracketed tag on the quote line was easy to skim past
  // (for the model and for anyone reading the pane).
  const thoughtSuffix = (i: number): string =>
    i === thoughtIndex
      ? `\n  💭 You are thinking: ${compressForPrompt(recent[i].internal!, 120)}`
      : "";

  return recent
    .map((h, i) => {
      if (h.role === "system") return h.content; // Scene markers pass through as-is

      // A navigation choice (a menu selection that moved the player to a new
      // scene) reads as an action, not quoted speech.
      if (h.role === "user" && h.navigation) {
        const text = compressForPrompt(h.content, 140);
        return opts.multiParty ? `  👤 Player (action): ${text}` : `  👤 (action) ${text}`;
      }

      if (!opts.multiParty) {
        // Legacy format — keep byte-identical for single-party scenes.
        if (h.role === "user") return `  👤 "${compressForPrompt(h.content, 140)}"`;
        return `  🗨️ "${compressForPrompt(h.content, 140)}"${thoughtSuffix(i)}`;
      }

      const toSuffix =
        h.addressee && h.addressee !== "player" ? ` (to ${nameFor(h.addressee)})` : "";
      if (h.role === "user") {
        return `  👤 Player${toSuffix}: "${compressForPrompt(h.content, 140)}"`;
      }
      const who = h.speaker
        ? h.speaker === opts.selfSlot
          ? `You (${nameFor(h.speaker)})`
          : nameFor(h.speaker)
        : "Unknown";
      return `  🗨️ ${who}${toSuffix}: "${compressForPrompt(h.content, 140)}"${thoughtSuffix(i)}`;
    })
    .join("\n");
}

// NOTE: there is deliberately no "dump the story variables" section here.
// A variable reaches the LLM only where the author writes it: {var} in prose,
// $var$ in a beat/tag, or a _direction_<slot> standing brief (promptSections).
// The old 🌐 Story Context broadcast leaked per-character secrets to every
// speaker and was removed in Agentic Ink 1.5.

/**
 * Build the high-authority identity block for an active `# outfit_request:`
 * selection. The authored label can name clothing, an action, a pose, a role,
 * or any other state represented by an outfit; it is deliberately separate
 * from the outfit's visual media prompt.
 *
 * Stale request results are suppressed when another outfit has since become
 * active. The reason is omitted here on purpose: authors can voice it once via
 * `<slot>_request_reason`, while later beats keep only the winning identity.
 */
export function buildActiveSelectionSection(
  storyVars: Record<string, unknown>,
  speakerSlot: string | undefined
): string {
  if (!speakerSlot) return "";

  const outcome = storyVars[`${speakerSlot}_request_outcome`];
  const selectedId = storyVars[`${speakerSlot}_request_outfit`];
  const selectedLabel = storyVars[`${speakerSlot}_request_label`];
  const activeId = storyVars[`${speakerSlot}_outfit`];

  if (
    (outcome !== "exact" && outcome !== "substitute") ||
    typeof selectedId !== "string" ||
    selectedId === "" ||
    activeId !== selectedId ||
    typeof selectedLabel !== "string" ||
    selectedLabel.trim() === ""
  ) {
    return "";
  }

  const label = compressForPrompt(selectedLabel, 120);
  const outcomeLine =
    outcome === "substitute"
      ? "Result: Substitute — this selected option replaces the earlier request."
      : "Result: Exact match.";

  return (
    "🎯 Active Authored Selection — AUTHORITATIVE\n" +
    `Selected option: ${label}\n` +
    `${outcomeLine}\n` +
    "Treat the selected option as what is active now. Its label may name clothing, an action, a pose, a role, or another state. " +
    "Do not replace it with a visual description or infer a different option from memories or recent dialogue.\n\n"
  );
}

/**
 * Concatenate prompt sections in order and produce the per-section
 * diagnostics consumed by logPromptDiagnostics. Sections with empty text are
 * recorded as excluded.
 */
export function assembleDialoguePrompt(sections: PromptSection[]): {
  prompt: string;
  diagnostics: PromptSectionDiagnostic[];
} {
  let prompt = "";
  const diagnostics: PromptSectionDiagnostic[] = [];
  for (const section of sections) {
    const included = section.text.length > 0;
    if (included) prompt += section.text;
    diagnostics.push({
      name: section.name,
      included,
      chars: included ? section.text.length : 0,
      approxTokens: included ? estimateTokens(section.text) : 0,
    });
  }
  return { prompt, diagnostics };
}

// ============================================================================
// Bystander interjections — judge prompt + verdict parsing
// ============================================================================

export interface InterjectionBystander {
  /** Ink slot name (the judge answers with this). */
  slot: string;
  displayName: string;
  // PUBLIC slot description from the CHARACTERS block comment — never the
  // definition's personality or memories. Knowledge isolation holds at the judge.
  description?: string;
  /** Effective topics: scene tag # interjection_topics_<slot>: overrides the
   *  character definition's interjection_topics. */
  topics: string[];
}

/** Fixed system prompt for the interjection judge (slot 1, tiny, fast). */
export const INTERJECTION_JUDGE_SYSTEM =
  "You decide whether a bystander interjects in a conversation they are overhearing. " +
  "Interject ONLY if a bystander is directly mentioned or addressed, or the exchange " +
  "clearly touches one of their listed topics. Silence is the default — when unsure, do not interject. " +
  'Reply with JSON only: {"interject": true/false, "who": "<slot name or null>", "reason": "<one short sentence>"}';

/**
 * Build the user prompt for the interjection judge. Inputs are public only:
 * the just-witnessed exchange (already attributed) and the bystanders' block
 * descriptions + topics.
 */
export function buildInterjectionJudgePrompt(args: {
  lastExchange: AttributedEntry[];
  bystanders: InterjectionBystander[];
  displayNameFor?: (slot: string) => string;
}): string {
  const exchangeText = formatRecentExchanges(args.lastExchange, {
    multiParty: true,
    displayNameFor: args.displayNameFor,
    limit: args.lastExchange.length,
  });
  const bystanderLines = args.bystanders
    .map((b) => {
      let line = `- ${b.slot} (${b.displayName})`;
      if (b.description) line += `: ${b.description}`;
      if (b.topics.length > 0) line += ` Topics: ${b.topics.join(", ")}`;
      return line;
    })
    .join("\n");
  return `Bystanders:\n${bystanderLines}\n\nThe exchange they just overheard:\n${exchangeText}\n\nShould anyone interject? JSON only.`;
}

export interface InterjectionVerdict {
  interject: boolean;
  who?: string;
  reason?: string;
}

/**
 * Strip markdown code fences (with any language tag) and surrounding
 * whitespace from an LLM response; return the trimmed payload. The single
 * shared fence stripper — every LLM-JSON parse site routes through this.
 */
export function stripCodeFence(text: string): string {
  return text
    .replace(/^```(?:[a-zA-Z0-9_-]+)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
}

/**
 * A bare-answer helper under a root-level string grammar gets its word back
 * as a JSON string literal (`"rest"`). Strip one pair of wrapping quotes and
 * the escapes inside; anything else passes through untouched.
 */
export function unquoteJsonString(text: string): string {
  const t = text.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return t;
}

/**
 * Parse the judge's reply. Defaults to silence on ANY failure (malformed
 * JSON, hallucinated slot name, missing fields) — a broken judge must never
 * break the conversation flow.
 */
export function parseInterjectionVerdict(
  raw: string,
  validSlots: string[]
): InterjectionVerdict {
  const silence: InterjectionVerdict = { interject: false };
  try {
    const cleaned = stripCodeFence(raw);
    const parsed = JSON.parse(cleaned);
    if (!parsed || parsed.interject !== true) return silence;
    if (typeof parsed.who !== "string" || !validSlots.includes(parsed.who)) {
      return silence;
    }
    return {
      interject: true,
      who: parsed.who,
      reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
    };
  } catch {
    return silence;
  }
}

// ── Dialogue-wheel fill (Agentic Ink 1.2, UI buildout P5c) ──────────────────

/** What the wheel fill needs from the scene. All context is PUBLIC, already-
 *  revealed material (no Ink look-ahead). */
export interface WheelFillRequest {
  axes: { x?: readonly [string, string]; y?: readonly [string, string] };
  mood?: string;
  mode?: string;
  topics?: string[];
  /** The scene direction (# beat:) the character is currently playing. */
  beat?: string;
  goal?: string;
  scoreHints?: string;
  recent: AttributedEntry[];
  multiParty: boolean;
  displayNameFor?: (slot: string) => string;
  /** Unquoted authored hints to realize, in the player's voice. */
  hints: Array<{ position: string; hint: string }>;
  /** Auto-placed scene-moving choices the model may relocate semantically. */
  choices: Array<{ index: number; text: string }>;
  /** Free positions to invent say-lines for. */
  fillPositions: string[];
  /** The player's active identity ("Nova (she/her) — a void-fleet captain")
   *  so invented lines speak in persona. "" / undefined = no identity set. */
  playerIdentity?: string;
}

/** Fixed system prompt for the wheel fill (slot 1, small, fast). */
export const WHEEL_FILL_SYSTEM =
  "You write the PLAYER's possible next lines for a radial response wheel in an interactive story. " +
  "Each line is first-person, under 15 words, natural spoken dialogue matching its wheel position's meaning on the axes. " +
  "Use ONLY information already revealed in the context — never invent plot facts. " +
  'Reply with JSON only: {"fill": [{"position": "<position>", "text": "<line>", "sentiment": "agree|disagree|neutral"}], ' +
  '"choices": [{"index": <number>, "position": "<position>"}]}';

/** Human-readable axis meaning for one position (for the fill prompt). */
function positionMeaning(
  position: string,
  axes: WheelFillRequest["axes"]
): string {
  const [xNeg, xPos] = axes.x ?? ["disagree", "agree"];
  const [yNeg, yPos] = axes.y ?? ["rude", "polite"];
  switch (position) {
    case "right": return xPos;
    case "left": return xNeg;
    case "up": return yPos;
    case "down": return yNeg;
    case "up_right": return `${xPos} + ${yPos}`;
    case "up_left": return `${xNeg} + ${yPos}`;
    case "down_right": return `${xPos} + ${yNeg}`;
    case "down_left": return `${xNeg} + ${yNeg}`;
    default: return position;
  }
}

/**
 * Build the user prompt for the wheel fill. Three tasks in one call:
 * realize authored hints, place unpinned choices on the axes, invent lines
 * for the remaining positions.
 */
export function buildWheelFillPrompt(args: WheelFillRequest): string {
  const [xNeg, xPos] = args.axes.x ?? ["disagree", "agree"];
  const [yNeg, yPos] = args.axes.y ?? ["rude", "polite"];
  const lines: string[] = [];

  lines.push(`Axes: X = ${xNeg} (left) ↔ ${xPos} (right); Y = ${yNeg} (bottom) ↔ ${yPos} (top).`);
  if (args.playerIdentity) lines.push(`Player identity (write in this voice): ${args.playerIdentity}`);
  if (args.mood) lines.push(`Mood: ${args.mood}`);
  if (args.mode) lines.push(`Question type: ${args.mode}`);
  if (args.topics && args.topics.length > 0) lines.push(`Topics worth raising: ${args.topics.join(", ")}`);
  if (args.beat) lines.push(`Scene direction: ${compressForPrompt(args.beat, 300)}`);
  if (args.goal) lines.push(`Conversation goal: ${compressForPrompt(args.goal, 200)}`);
  if (args.scoreHints) lines.push(`Scoring rubric: ${compressForPrompt(args.scoreHints, 200)}`);

  const recentText = formatRecentExchanges(args.recent, {
    multiParty: args.multiParty,
    displayNameFor: args.displayNameFor,
    limit: 10,
  });
  if (recentText) lines.push(`Recent exchanges:\n${recentText}`);

  if (args.hints.length > 0) {
    lines.push(
      "Write the player's line for each authored hint (keep the hint's intent, position's meaning in parentheses):\n" +
        args.hints
          .map((h) => `- ${h.position} (${positionMeaning(h.position, args.axes)}): ${h.hint}`)
          .join("\n")
    );
  }
  if (args.choices.length > 0 && args.fillPositions.length > 0) {
    lines.push(
      "Assign each numbered story action to the position whose meaning fits it best (available positions listed below):\n" +
        args.choices.map((c) => `- index ${c.index}: "${c.text}"`).join("\n")
    );
  }
  if (args.fillPositions.length > 0) {
    lines.push(
      "Invent one player line for each remaining position:\n" +
        args.fillPositions
          .map((p) => `- ${p} (${positionMeaning(p, args.axes)})`)
          .join("\n")
    );
  }
  lines.push("JSON only.");
  return lines.join("\n\n");
}

/**
 * Parse the fill reply. Returns null on unparseable JSON (the wheel keeps
 * its concrete segments); individually invalid entries are dropped. The
 * caller supplies the sets the model was allowed to touch.
 */
export function parseWheelFill(
  raw: string,
  valid: { positions: string[]; choiceIndexes: number[] }
): WheelFillResult | null {
  const positionSet = new Set(valid.positions);
  const indexSet = new Set(valid.choiceIndexes);
  const knownPositions = new Set<string>(WHEEL_POSITION_KEYS);
  const sentiments = new Set(["agree", "disagree", "neutral"]);
  try {
    const cleaned = stripCodeFence(raw);
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== "object") return null;

    const fill: WheelFillResult["fill"] = [];
    const seenPositions = new Set<string>();
    if (Array.isArray(parsed.fill)) {
      for (const entry of parsed.fill) {
        if (!entry || typeof entry.position !== "string" || typeof entry.text !== "string") continue;
        const position = entry.position.trim().toLowerCase();
        const text = entry.text.trim();
        if (!positionSet.has(position) || seenPositions.has(position) || !text) continue;
        if (!knownPositions.has(position)) continue;
        seenPositions.add(position);
        fill.push({
          position: position as WheelPosition,
          text,
          sentiment: sentiments.has(entry.sentiment)
            ? (entry.sentiment as WheelSentiment)
            : undefined,
        });
      }
    }

    const choices: WheelFillResult["choices"] = [];
    const seenIndexes = new Set<number>();
    if (Array.isArray(parsed.choices)) {
      for (const entry of parsed.choices) {
        if (!entry || typeof entry.index !== "number" || typeof entry.position !== "string") continue;
        const position = entry.position.trim().toLowerCase();
        if (!indexSet.has(entry.index) || seenIndexes.has(entry.index)) continue;
        if (!knownPositions.has(position)) continue;
        seenIndexes.add(entry.index);
        choices.push({ index: entry.index, position: position as WheelPosition });
      }
    }

    return { fill, choices };
  } catch {
    return null;
  }
}

/**
 * Per-dialogue-type generation instruction + token budget. Drives both the
 * beat prompt's Delivery section and the stream's maxTokens.
 * (Moved from StoryPlayer.svelte — SPLIT-P1.)
 */
export function getDialogueTypeConfig(
  dialogueType: string | undefined,
  characterName: string
): { instruction: string; maxTokens: number } {
  switch (dialogueType) {
    // NOTE: no "monologue" case — a monologue-typed beat never reaches the
    // beat-prompt pipeline. It always routes to the multi-statement
    // subsystem ($lib/player/monologue), which builds its own per-statement
    // prompts; the old single-shot "3-5 paragraphs" instruction here was
    // dead code (and the bad behavior when routing ever missed).
    case "confession":
      return {
        instruction: `Generate a confession/revelation for ${characterName}. This is important information being revealed. Write 2-4 paragraphs with emotional weight.`,
        maxTokens: 1500,
      };
    case "teaching":
      return {
        instruction: `Generate teaching dialogue for ${characterName}. Explain clearly and check for understanding. Write 2-3 paragraphs.`,
        maxTokens: 1200,
      };
    case "banter":
      return {
        instruction: `Generate quick, punchy banter for ${characterName}. Keep it short, witty, and fast-paced. 1-2 sentences max.`,
        maxTokens: 200,
      };
    case "interview":
      return {
        instruction: `Generate an interview response for ${characterName}. Answer what was asked without volunteering extra information. 2-4 sentences.`,
        maxTokens: 400,
      };
    case "conversation":
    default:
      return {
        instruction: `Generate dialogue for ${characterName}. Stay in character. Keep response under 3 sentences.`,
        maxTokens: 800,
      };
  }
}
