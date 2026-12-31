import { describe, expect, it } from "vitest";
import {
  characterReplyFormat,
  enumFormat,
  GOAL_JUDGE_FORMAT,
  integerRangeFormat,
  interjectionVerdictFormat,
  MONOLOGUE_PLAN_FORMAT,
  outfitRequestFormat,
  scoringFormat,
  wheelFillFormat,
  type JsonSchemaFormat,
} from "./llmSchemas";

type ObjectSchema = {
  type: string;
  additionalProperties?: unknown;
  properties: Record<string, Record<string, unknown>>;
  required: string[];
};

const schemaOf = (f: JsonSchemaFormat) => f.json_schema.schema as ObjectSchema;

/** Every object in a schema must be closed and have its required keys declared. */
function assertClosed(node: unknown, path = "root"): void {
  if (!node || typeof node !== "object") return;
  const n = node as Record<string, unknown>;
  if (n.type === "object" && n.properties) {
    expect(n.additionalProperties, `${path}.additionalProperties`).toBe(false);
    const props = Object.keys(n.properties as object);
    for (const r of n.required as string[]) expect(props, `${path}.required ${r}`).toContain(r);
    for (const [k, v] of Object.entries(n.properties as object)) assertClosed(v, `${path}.${k}`);
  }
  if (n.items) assertClosed(n.items, `${path}[]`);
  if (Array.isArray(n.anyOf)) n.anyOf.forEach((v, i) => assertClosed(v, `${path}.anyOf[${i}]`));
}

describe("llmSchemas — the response_format envelope", () => {
  it("wraps every schema the way llama.cpp and OpenAI-style servers read it", () => {
    for (const f of [characterReplyFormat(), GOAL_JUDGE_FORMAT, MONOLOGUE_PLAN_FORMAT]) {
      expect(f.type).toBe("json_schema");
      expect(typeof f.json_schema.name).toBe("string");
      expect(f.json_schema.strict).toBe(true);
      expect(schemaOf(f).type).toBe("object");
      assertClosed(f.json_schema.schema);
    }
  });
});

describe("characterReplyFormat", () => {
  it("declares dialogue FIRST so the live typewriter starts on the first spoken token", () => {
    expect(Object.keys(schemaOf(characterReplyFormat()).properties)).toEqual(["dialogue", "internal", "expression"]);
    expect(schemaOf(characterReplyFormat()).required).toEqual(["dialogue", "internal", "expression"]);
    // The spoken text is unbounded (a monologue's whole list rides in it);
    // the private fields are capped.
    expect(schemaOf(characterReplyFormat()).properties.dialogue).toEqual({ type: "string" });
    expect(schemaOf(characterReplyFormat()).properties.internal.maxLength).toBeGreaterThan(0);
  });

  it("puts goal_achieved second — before the private fields — only when asked", () => {
    const goal = schemaOf(characterReplyFormat({ goal: true }));
    expect(Object.keys(goal.properties)).toEqual(["dialogue", "goal_achieved", "internal", "expression"]);
    expect(goal.required).toContain("goal_achieved");
    expect(goal.properties.goal_achieved).toEqual({ type: "boolean" });
    expect(JSON.stringify(characterReplyFormat())).not.toContain("goal_achieved");
  });

  it("the monologue plan is the same reply shape under its own name", () => {
    expect(MONOLOGUE_PLAN_FORMAT.json_schema.name).toBe("monologue_plan");
    expect(MONOLOGUE_PLAN_FORMAT.json_schema.schema).toEqual(characterReplyFormat().json_schema.schema);
  });
});

describe("interjectionVerdictFormat", () => {
  it("limits `who` to the listed bystanders or null", () => {
    const s = schemaOf(interjectionVerdictFormat(["mara", "eddie"]));
    expect(Object.keys(s.properties)).toEqual(["interject", "who", "reason"]);
    expect(s.properties.who).toEqual({ anyOf: [{ type: "string", enum: ["mara", "eddie"] }, { type: "null" }] });
    assertClosed(s);
  });

  it("with nobody to interject, `who` can only be null", () => {
    expect(schemaOf(interjectionVerdictFormat([])).properties.who).toEqual({ type: "null" });
  });
});

describe("scoringFormat", () => {
  it("mirrors the dynamic prompt: points always, standing and hidden only when enabled", () => {
    const plain = schemaOf(scoringFormat({ standingTarget: false, hidden: false }));
    expect(Object.keys(plain.properties)).toEqual(["scores", "reasoning"]);
    const scores = plain.properties.scores as ObjectSchema;
    expect(Object.keys(scores.properties)).toEqual(["points"]);
    expect(scores.properties.points).toEqual({ type: "number" });

    const full = schemaOf(scoringFormat({ standingTarget: true, hidden: true }));
    expect(Object.keys(full.properties)).toEqual(["scores", "hidden_scores", "reasoning"]);
    const fullScores = full.properties.scores as ObjectSchema;
    expect(fullScores.properties.target_standing).toEqual({ type: "integer", minimum: -5, maximum: 5 });
    expect(fullScores.required).toEqual(["points", "target_standing"]);
    expect(full.properties.hidden_scores).toEqual({ type: "object", additionalProperties: { type: "number" } });
    assertClosed(plain);
  });
});

describe("wheelFillFormat", () => {
  const all = ["up", "down", "left", "right"] as const;

  it("enumerates exactly the offered positions and choice indexes, capped at their counts", () => {
    const s = schemaOf(wheelFillFormat({ positions: ["up", "left"], choiceIndexes: [0, 2], allPositions: all }));
    const fill = s.properties.fill as { items: ObjectSchema; maxItems: number };
    expect(fill.maxItems).toBe(2);
    expect(fill.items.properties.position).toEqual({ type: "string", enum: ["up", "left"] });
    expect(fill.items.properties.sentiment).toEqual({ type: "string", enum: ["agree", "disagree", "neutral"] });
    const choices = s.properties.choices as { items: ObjectSchema; maxItems: number };
    expect(choices.maxItems).toBe(2);
    expect(choices.items.properties.index).toEqual({ type: "integer", enum: [0, 2] });
    expect(choices.items.properties.position).toEqual({ type: "string", enum: [...all] });
    assertClosed(s);
  });

  it("an empty offer forces an empty array rather than an unsatisfiable enum", () => {
    const s = schemaOf(wheelFillFormat({ positions: [], choiceIndexes: [], allPositions: all }));
    expect(s.properties.fill).toEqual({ type: "array", maxItems: 0 });
    expect(s.properties.choices).toEqual({ type: "array", maxItems: 0 });
  });
});

describe("outfitRequestFormat", () => {
  it("limits the verdict to the three defined words and the id to the offered outfits or empty", () => {
    const s = schemaOf(outfitRequestFormat(["formal", "armor"]));
    expect(Object.keys(s.properties)).toEqual(["match", "id", "reason"]);
    expect(s.properties.match).toEqual({ type: "string", enum: ["exact", "substitute", "unresolved"] });
    expect(s.properties.id).toEqual({ type: "string", enum: ["formal", "armor", ""] });
    assertClosed(s);
  });
});

describe("bare-answer formats", () => {
  it("enumFormat is a root-level string enum of exactly the offered values", () => {
    const f = enumFormat("decide_label", ["rest", "train", "chat"]);
    expect(f.json_schema.name).toBe("decide_label");
    expect(f.json_schema.schema).toEqual({ type: "string", enum: ["rest", "train", "chat"] });
  });

  it("integerRangeFormat is a root-level bounded integer", () => {
    expect(integerRangeFormat("shot_number", 1, 4).json_schema.schema).toEqual({
      type: "integer",
      minimum: 1,
      maximum: 4,
    });
  });
});

describe("GOAL_JUDGE_FORMAT", () => {
  it("is the one boolean and nothing else", () => {
    expect(schemaOf(GOAL_JUDGE_FORMAT).properties).toEqual({ goal_achieved: { type: "boolean" } });
    expect(schemaOf(GOAL_JUDGE_FORMAT).required).toEqual(["goal_achieved"]);
  });
});
