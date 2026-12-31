// JSON schemas offered as llama.cpp `response_format` on structured LLM calls.
//
// One module so every call site declares the shape its parser expects in one
// place, next to the rules the llama.cpp converter needs:
//   - keys are emitted in `properties` declaration order (required ones in
//     order), so the key the live parser streams (`dialogue`) is declared FIRST;
//   - `additionalProperties: false` everywhere — a free key is a place for the
//     model to wander;
//   - bounds stay small (`maxLength`, `maxItems`) — the grammar builder expands
//     them into repetition rules, and `minItems == maxItems` for fixed arrays.
//
// A format is OFFERED, never forced: the Rust gate (`llm::structured`) drops it
// when `settings.llm.json_grammar` is off, and the lenient parsers stay as the
// fallback for truncation, cancellation and that switch. The grammar masks each
// sampled token, so streaming is unaffected (measured 2026-11-03). The media
// planner's schemas predate this module and live in `mediaPlanner.ts`.

export interface JsonSchemaFormat {
  type: "json_schema";
  json_schema: {
    name: string;
    /** Read by OpenAI-style servers; llama.cpp ignores it. */
    strict: true;
    schema: Record<string, unknown>;
  };
}

export function jsonSchemaFormat(name: string, schema: Record<string, unknown>): JsonSchemaFormat {
  return { type: "json_schema", json_schema: { name, strict: true, schema } };
}

/**
 * A character's spoken reply: `{dialogue, [goal_achieved], internal, expression}`
 * — the shape `jsonReminder()` in dialoguePrompt.ts describes and
 * `createDialogueStreamParser` / `extractDialogue` parse. `dialogue` is first
 * so the live typewriter starts on the first token of speech; `goal_achieved`
 * sits second (before the private fields) when a `# goal:` is being judged.
 *
 * `dialogue` has no length bound: a planned monologue carries its whole
 * numbered list in it. The private fields are capped — the grammar closes the
 * string at the cap, which is harmless for text nobody hears.
 */
export function characterReplyFormat(opts: { goal?: boolean; name?: string } = {}): JsonSchemaFormat {
  const properties: Record<string, unknown> = { dialogue: { type: "string" } };
  const required = ["dialogue"];
  if (opts.goal) {
    properties.goal_achieved = { type: "boolean" };
    required.push("goal_achieved");
  }
  properties.internal = { type: "string", maxLength: 200 };
  properties.expression = { type: "string", maxLength: 40 };
  required.push("internal", "expression");
  return jsonSchemaFormat(opts.name ?? (opts.goal ? "character_reply_goal" : "character_reply"), {
    type: "object",
    additionalProperties: false,
    properties,
    required,
  });
}

/** The planned-monologue stream: a reply whose `dialogue` is the numbered list. */
export const MONOLOGUE_PLAN_FORMAT = characterReplyFormat({ name: "monologue_plan" });

// ── Helper calls (slot 1) ───────────────────────────────────────────────────

/** The monologue interjection goal judge: `{goal_achieved}` and nothing else. */
export const GOAL_JUDGE_FORMAT = jsonSchemaFormat("goal_judge", {
  type: "object",
  additionalProperties: false,
  properties: { goal_achieved: { type: "boolean" } },
  required: ["goal_achieved"],
});

/**
 * The interjection judge: `{interject, who, reason}` where `who` can only be
 * one of the bystanders the prompt listed (or null for silence) — the enum
 * makes an invented name impossible, which `parseInterjectionVerdict` would
 * otherwise have to reject.
 */
export function interjectionVerdictFormat(validSlots: string[]): JsonSchemaFormat {
  return jsonSchemaFormat("interjection_verdict", {
    type: "object",
    additionalProperties: false,
    properties: {
      interject: { type: "boolean" },
      who: validSlots.length > 0
        ? { anyOf: [{ type: "string", enum: validSlots }, { type: "null" }] }
        : { type: "null" },
      reason: { type: "string", maxLength: 120 },
    },
    required: ["interject", "who", "reason"],
  });
}

/**
 * `# llm_scoring:` — the same dynamic shape `buildScoringPrompt` prints:
 * `scores.points` always, `scores.target_standing` only with a standing
 * target, `hidden_scores` only when the writer's hints mention "hidden".
 * `points` stays a plain number: the writer sets the point values.
 */
export function scoringFormat(opts: { standingTarget: boolean; hidden: boolean }): JsonSchemaFormat {
  const scoreProps: Record<string, unknown> = { points: { type: "number" } };
  const scoreRequired = ["points"];
  if (opts.standingTarget) {
    scoreProps.target_standing = { type: "integer", minimum: -5, maximum: 5 };
    scoreRequired.push("target_standing");
  }
  const properties: Record<string, unknown> = {
    scores: { type: "object", additionalProperties: false, properties: scoreProps, required: scoreRequired },
  };
  const required = ["scores"];
  if (opts.hidden) {
    properties.hidden_scores = { type: "object", additionalProperties: { type: "number" } };
    required.push("hidden_scores");
  }
  properties.reasoning = { type: "string", maxLength: 160 };
  required.push("reasoning");
  return jsonSchemaFormat("scoring", { type: "object", additionalProperties: false, properties, required });
}

/**
 * The dialogue-wheel fill: `fill` holds at most one line per position still
 * to fill, `choices` places at most each auto-placed choice once — positions
 * and indexes are enums of exactly what the prompt offered, so the parser's
 * "unknown position / index" rejections cannot trigger. An empty offer makes
 * the matching array `[]` by construction.
 */
export function wheelFillFormat(opts: {
  positions: string[];
  choiceIndexes: number[];
  allPositions: readonly string[];
}): JsonSchemaFormat {
  const fillItems: Record<string, unknown> = {
    type: "object",
    additionalProperties: false,
    properties: {
      position: { type: "string", enum: opts.positions },
      text: { type: "string", maxLength: 160 },
      sentiment: { type: "string", enum: ["agree", "disagree", "neutral"] },
    },
    required: ["position", "text", "sentiment"],
  };
  const choiceItems: Record<string, unknown> = {
    type: "object",
    additionalProperties: false,
    properties: {
      index: { type: "integer", enum: opts.choiceIndexes },
      position: { type: "string", enum: [...opts.allPositions] },
    },
    required: ["index", "position"],
  };
  return jsonSchemaFormat("wheel_fill", {
    type: "object",
    additionalProperties: false,
    properties: {
      fill: opts.positions.length > 0
        ? { type: "array", items: fillItems, maxItems: opts.positions.length }
        : { type: "array", maxItems: 0 },
      choices: opts.choiceIndexes.length > 0
        ? { type: "array", items: choiceItems, maxItems: opts.choiceIndexes.length }
        : { type: "array", maxItems: 0 },
    },
    required: ["fill", "choices"],
  });
}

// ── Bare answers ────────────────────────────────────────────────────────────
// Some helpers want ONE word or number, not an object. A root-level schema
// makes the whole reply that literal (as JSON: `"rest"` / `3`), so the
// handler's word scan always finds its answer. All three prompts already say
// "always pick the closest option" — none has a semantic "none" — so the enum
// changes no meaning; it only removes the failure.

/** A root-level string enum: the reply is exactly one of `values`, quoted. */
export function enumFormat(name: string, values: string[]): JsonSchemaFormat {
  return jsonSchemaFormat(name, { type: "string", enum: values });
}

/** A root-level integer in `[min, max]`: the reply is just the number. */
export function integerRangeFormat(name: string, min: number, max: number): JsonSchemaFormat {
  return jsonSchemaFormat(name, { type: "integer", minimum: min, maximum: max });
}

/**
 * `# outfit_request:` resolution: `match` is one of the three verdicts the
 * prompt defines, `id` one of the offered outfit ids or "" (unresolved).
 */
export function outfitRequestFormat(candidateIds: string[]): JsonSchemaFormat {
  return jsonSchemaFormat("outfit_request", {
    type: "object",
    additionalProperties: false,
    properties: {
      match: { type: "string", enum: ["exact", "substitute", "unresolved"] },
      id: { type: "string", enum: [...candidateIds, ""] },
      reason: { type: "string", maxLength: 160 },
    },
    required: ["match", "id", "reason"],
  });
}
