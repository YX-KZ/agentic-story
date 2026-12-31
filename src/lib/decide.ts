/**
 * Decision classifier — the general sibling of the outfit selector.
 *
 * `# decide:` routes a natural-language input (usually the player's typed
 * request) into one of N author-declared `# option:` branches. The LLM picks
 * the option whose description best fits the input's intent; the StoryPlayer
 * handler then jumps to that option's `-> knot` divert (and/or records the
 * label in `# decide_var:`).
 *
 * Slot policy (AGENTS.md §4):
 *   - Runs on slot 1 (helper / scoring / short calls), same as outfitSelector.
 *   - cachePrompt is FORCED false at the call site — decision prompts change
 *     per beat, so caching never hits, and we don't want a future caller to
 *     silently flip it on.
 *
 * @see src/lib/outfitSelector.ts — the outfit-specific sibling this mirrors.
 */

import { simpleCompletion } from "$lib/bridge";
import { enumFormat } from "$lib/llmSchemas";
import { stripCodeFence, unquoteJsonString } from "$lib/dialoguePrompt";

/** Slot reserved for decision classification. @see AGENTS.md §4 */
const DECIDE_SLOT = 1;
const DECIDE_MAX_TOKENS = 80;
const DEFAULT_TIMEOUT_MS = 8000;

export interface DecideOption {
  /** The label the LLM returns and the author branches on / routes by. */
  label: string;
  /** Natural-language guidance: when this option should win. */
  description: string;
  /** Optional divert target the decide handler jumps to when this option wins. */
  divert?: string;
}

export interface DecideResult {
  /**
   * Index into the options array of the chosen option. −1 = no verdict
   * (empty input / no options / no label in the response / timeout / error) —
   * the handler then does NOT jump and the knot's own fallback divert routes.
   */
  index: number;
  /** The chosen option's label ("" when index is −1). */
  label: string;
  /** True when the classifier failed to produce a verdict (index −1 from a failure, not from empty options). */
  fallback: boolean;
  /** One-sentence diagnostic, suitable for the transparency log. */
  reasoning: string;
}

export interface DecideCallOptions {
  /** LLM timeout in ms. */
  timeout?: number;
  /**
   * `# on_reply: decide` (conversation goals): the options are goals the
   * story listens for while the player talks freely, so the judge is
   * CONSERVATIVE — a goal wins only when the line clearly does what its
   * description says; everything else is the no-goal lane. (The default
   * router prompt always picks the closest option.)
   */
  goals?: boolean;
  /** What the character said last — lets "sure, why not" resolve against the
   *  question it answers. Only used with `goals`. */
  context?: string;
}

const SYSTEM_PROMPT = `You classify a player's input into exactly one labeled option.

Given the input and a list of options (each "label: description"), pick the single label whose description best fits the input's INTENT.

Rules:
- Match by meaning, not literal keyword overlap.
- First distinguish communicative intent: a request or command is different from a question, comment, joke, or other conversation even when they share topic words.
- If the options include a chat, conversation, or catch-all lane, use it when no more specific intent actually fits.
- Non-English input must be matched semantically.
- Always choose the closest option, even when the fit is loose.
- Respond with the label only — no quotes, no punctuation, no explanation.`;

const GOALS_SYSTEM_PROMPT = `You watch a conversation between a player and a character. The story is listening for certain goals. Decide whether the player's latest line meets one of them.

Given the line and a list of options (each "label: description"), answer with the label of the goal the line CLEARLY meets.

Rules:
- Match by meaning, not literal keyword overlap. Non-English lines are matched semantically.
- A goal is met only when the line itself does what the description says. Mentioning the topic, asking about it in passing, joking, or hesitating does not meet a goal unless the description says so.
- Use the character's previous line only to understand short answers ("sure", "that one", "no way").
- If more than one goal is met, pick the one the line is mainly about.
- If no goal is clearly met, answer with the no-goal option. When in doubt, answer with the no-goal option.
- Respond with the label only — no quotes, no punctuation, no explanation.`;

/** Label of the lane added for "no goal met" when the author declared no
 *  divert-less option of their own. */
export const NO_GOAL_LABEL = "no_goal";

/**
 * `# on_reply: decide` — the goal list a conversation line is judged
 * against. An option WITHOUT a divert is the author's own open-conversation
 * lane; when there is none, one is appended, because a list of goals only
 * (compliment / insult / buy) would otherwise force every line into one of
 * them. Returned alongside: how many of the options are the author's.
 */
export function withNoGoalLane(options: DecideOption[]): DecideOption[] {
  if (options.some((o) => !o.divert)) return options;
  let label = NO_GOAL_LABEL;
  while (options.some((o) => o.label.toLowerCase() === label)) label += "_";
  return [
    ...options,
    {
      label,
      description:
        "none of the above is clearly met — ordinary conversation, a question, a comment, a joke, anything else",
    },
  ];
}

/**
 * Classify `input` into one of `options`. Returns the chosen index/label.
 * Never rejects: empty input, an empty option set, a no-label response,
 * timeout, and errors all return index −1 — NO verdict. The handler treats −1
 * as "don't jump", so the knot's own fallback divert (the authored no-match
 * lane) routes. Deliberately NOT first-option fallback: a guessed route sends
 * the player somewhere an author chose for a different intent (live-tested:
 * an empty input classified as "workout" cascaded into the injury flow).
 */
export async function decideCategory(
  input: string,
  options: DecideOption[],
  opts?: DecideCallOptions
): Promise<DecideResult> {
  if (options.length === 0) {
    return { index: -1, label: "", fallback: false, reasoning: "No # option: declared." };
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return {
      index: -1,
      label: "",
      fallback: true,
      reasoning: "Empty input — nothing to classify; taking the fallback divert.",
    };
  }
  const list = options.map((o) => `${o.label}: ${o.description}`).join("\n");
  const labels = options.map((o) => o.label).join(", ");
  const context = opts?.goals ? opts.context?.trim() : "";
  const userPrompt = opts?.goals
    ? `${context ? `The character just said: ${context}\n\n` : ""}Player's line: ${trimmed}\n\nOptions:\n${list}\n\nReturn only the label (one of: ${labels}).`
    : `Input: ${trimmed}\n\nOptions:\n${list}\n\nReturn only the label (e.g. ${labels}).`;
  const systemPrompt = opts?.goals ? GOALS_SYSTEM_PROMPT : SYSTEM_PROMPT;
  const timeoutMs = opts?.timeout ?? DEFAULT_TIMEOUT_MS;

  console.log(`[Decide] input="${trimmed}" | options=[${labels}]`);

  try {
    const response = await new Promise<string>((resolve, reject) => {
      const handle = setTimeout(() => reject(new Error("decide timed out")), timeoutMs);
      simpleCompletion(userPrompt, systemPrompt, 0.1, DECIDE_MAX_TOKENS, {
        idSlot: DECIDE_SLOT,
        cachePrompt: false, // forced — see file header
        // The reply can only be one of the labels (the prompt already says
        // "always choose the closest"; no option means "none").
        responseFormat: enumFormat("decide_label", options.map((o) => o.label)),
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

    // Under the grammar the label arrives as a JSON string literal.
    const cleaned = unquoteJsonString(stripCodeFence(response)).toLowerCase();
    console.log(`[Decide] raw response: "${response}"`);

    // 1) Exact whole-response match (covers multi-word labels returned verbatim).
    const exact = options.findIndex((o) => o.label.toLowerCase() === cleaned);
    if (exact !== -1) {
      return {
        index: exact,
        label: options[exact].label,
        fallback: false,
        reasoning: `Chose "${options[exact].label}" for "${trimmed}".`,
      };
    }

    // 2) Scan every word for an exact single-token label match. Local models
    //    often echo extra text ("The best fit is rest."); scanning finds the
    //    label even when it isn't the first token.
    const words = cleaned.split(/[\s\W]+/).filter((w) => w.length > 0);
    for (const word of words) {
      const idx = options.findIndex((o) => o.label.toLowerCase() === word);
      if (idx !== -1) {
        return {
          index: idx,
          label: options[idx].label,
          fallback: false,
          reasoning: `Chose "${options[idx].label}" for "${trimmed}".`,
        };
      }
    }

    // 3) No label found anywhere — no verdict; the fallback divert routes.
    console.warn(`[Decide] no label in response — taking the fallback divert`);
    return {
      index: -1,
      label: "",
      fallback: true,
      reasoning: `No label in response "${response}" — taking the fallback divert.`,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`[Decide] error: ${reason} — taking the fallback divert`);
    return {
      index: -1,
      label: "",
      fallback: true,
      reasoning: `decide error (${reason}) — taking the fallback divert.`,
    };
  }
}
