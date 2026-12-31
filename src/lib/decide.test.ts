import { describe, expect, it, vi, beforeEach } from "vitest";

// decide.ts calls the bridge (Tauri runtime); stub it so the classifier logic
// is testable in node.
vi.mock("$lib/bridge", () => ({
  simpleCompletion: vi.fn(),
}));

import { simpleCompletion } from "$lib/bridge";
import { decideCategory, withNoGoalLane, NO_GOAL_LABEL, type DecideOption } from "./decide";
import { parseOptionValue } from "./storyPlayerHelpers";

const OPTIONS: DecideOption[] = [
  { label: "harder", description: "wants more, push harder", divert: "high_intensity" },
  { label: "rest", description: "wants to stop, slow down, or is in pain" },
  { label: "switch", description: "names a different exercise", divert: "take_request" },
];

const mockReply = (text: string) => vi.mocked(simpleCompletion).mockResolvedValue(text);

describe("decideCategory", () => {
  // Braced body on purpose: `() => mock.mockReset()` RETURNS the mock, which
  // vitest treats as a cleanup callback and calls after the test — a phantom
  // mock invocation (and a hook hang if the implementation never settles).
  beforeEach(() => {
    vi.mocked(simpleCompletion).mockReset();
  });

  it("returns the label the model names", async () => {
    mockReply("switch");
    const r = await decideCategory("I want to do planks", OPTIONS, { timeout: 200 });
    expect(r.label).toBe("switch");
    expect(r.index).toBe(2);
    expect(r.fallback).toBe(false);
  });

  it("tells the classifier to distinguish conversation from shared topic words", async () => {
    mockReply("switch");
    await decideCategory("I want to do planks", OPTIONS, { timeout: 200 });

    const [, systemPrompt] = vi.mocked(simpleCompletion).mock.calls[0];
    expect(systemPrompt).toContain("communicative intent");
    expect(systemPrompt).toContain("question, comment, joke");
    expect(systemPrompt).toContain("chat, conversation, or catch-all lane");
  });

  it("scans past chatter for a single-token label", async () => {
    mockReply("The best fit here is rest.");
    const r = await decideCategory("my knee hurts", OPTIONS, { timeout: 200 });
    expect(r.label).toBe("rest");
    expect(r.fallback).toBe(false);
  });

  it("strips code fences", async () => {
    mockReply("```\nharder\n```");
    const r = await decideCategory("give me more", OPTIONS, { timeout: 200 });
    expect(r.label).toBe("harder");
  });

  it("offers a root-level enum of exactly the option labels and reads the quoted reply", async () => {
    // Under the grammar the label comes back as a JSON string literal.
    mockReply('"rest"');
    const r = await decideCategory("my knee hurts", OPTIONS, { timeout: 200 });
    expect(r.label).toBe("rest");
    expect(r.fallback).toBe(false);
    const opts = vi.mocked(simpleCompletion).mock.calls[0][4] as { responseFormat?: { json_schema: { schema: unknown } } };
    expect(opts.responseFormat?.json_schema.schema).toEqual({
      type: "string",
      enum: OPTIONS.map((o) => o.label),
    });
  });

  it("returns NO verdict (index -1) when no label matches — the fallback divert routes", async () => {
    mockReply("banana");
    const r = await decideCategory("???", OPTIONS, { timeout: 200 });
    expect(r.index).toBe(-1);
    expect(r.label).toBe("");
    expect(r.fallback).toBe(true);
  });

  it("returns NO verdict on a timeout/LLM failure — never guesses an option", async () => {
    // Timeout path (never-settling mock) rather than a mock rejection: a
    // rejecting vi.fn orphans tinyspy's internal result-recording chain,
    // which vitest reports as an unhandled error and fails the test on.
    // Both paths land in the same catch → index −1 semantics.
    vi.mocked(simpleCompletion).mockImplementation(() => new Promise<string>(() => {}));
    const r = await decideCategory("planks please", OPTIONS, { timeout: 50 });
    expect(r.index).toBe(-1);
    expect(r.fallback).toBe(true);
  });

  it("returns NO verdict for empty input without calling the LLM", async () => {
    const r = await decideCategory("   ", OPTIONS);
    expect(r.index).toBe(-1);
    expect(r.fallback).toBe(true);
    expect(simpleCompletion).not.toHaveBeenCalled();
  });

  it("returns index -1 and never calls the LLM with no options", async () => {
    const r = await decideCategory("x", []);
    expect(r.index).toBe(-1);
    expect(r.label).toBe("");
    expect(simpleCompletion).not.toHaveBeenCalled();
  });
});

// # on_reply: decide (conversation goals, 1.15): the same call, judged
// conservatively, with a lane for "no goal met".
describe("decideCategory — goals mode", () => {
  beforeEach(() => {
    vi.mocked(simpleCompletion).mockReset();
  });

  const GOALS: DecideOption[] = [
    { label: "buy", description: "says they want to buy something", divert: "shop" },
    { label: "praise", description: "says something nice about the store", divert: "praised" },
  ];

  it("adds a no-goal lane when every option is a goal", () => {
    const withLane = withNoGoalLane(GOALS);
    expect(withLane.map((o) => o.label)).toEqual(["buy", "praise", NO_GOAL_LABEL]);
    expect(withLane[2].divert).toBeUndefined();
    // The author's list is not mutated.
    expect(GOALS).toHaveLength(2);
  });

  it("keeps the author's own open-conversation option as the lane", () => {
    const authored = [...GOALS, { label: "chat", description: "anything else" }];
    expect(withNoGoalLane(authored)).toBe(authored);
  });

  it("never collides with an author label", () => {
    const authored = [{ label: NO_GOAL_LABEL, description: "refuses outright", divert: "refused" }];
    const labels = withNoGoalLane(authored).map((o) => o.label);
    expect(new Set(labels).size).toBe(2);
  });

  it("judges conservatively and shows the character's previous line", async () => {
    mockReply("no_goal");
    const options = withNoGoalLane(GOALS);
    const r = await decideCategory("sure, why not", options, {
      goals: true,
      context: "You want a hotdog or what?",
      timeout: 200,
    });
    expect(r.label).toBe(NO_GOAL_LABEL);
    expect(r.index).toBe(2);

    const [userPrompt, systemPrompt, , , callOpts] = vi.mocked(simpleCompletion).mock.calls[0];
    expect(systemPrompt).toContain("When in doubt, answer with the no-goal option");
    expect(systemPrompt).not.toContain("Always choose the closest option");
    expect(userPrompt).toContain("The character just said: You want a hotdog or what?");
    expect(userPrompt).toContain("Player's line: sure, why not");
    expect(userPrompt).toContain(`${NO_GOAL_LABEL}: none of the above is clearly met`);
    // Helper slot, no cache, and the reply can only be one of the labels.
    expect(callOpts).toMatchObject({ idSlot: 1, cachePrompt: false });
    expect(JSON.stringify(callOpts?.responseFormat)).toContain(NO_GOAL_LABEL);
  });

  it("the router prompt is untouched without goals mode", async () => {
    mockReply("buy");
    await decideCategory("one hotdog", GOALS, { context: "ignored", timeout: 200 });
    const [userPrompt, systemPrompt] = vi.mocked(simpleCompletion).mock.calls[0];
    expect(systemPrompt).toContain("Always choose the closest option");
    expect(userPrompt.startsWith("Input: one hotdog")).toBe(true);
    expect(userPrompt).not.toContain("ignored");
  });

  it("a judge failure is no verdict — the conversation carries on", async () => {
    vi.mocked(simpleCompletion).mockRejectedValue(new Error("server gone"));
    const r = await decideCategory("hello", withNoGoalLane(GOALS), { goals: true, timeout: 200 });
    expect(r.index).toBe(-1);
    expect(r.fallback).toBe(true);
  });
});

describe("parseOptionValue", () => {
  it("splits label, description, and a trailing divert", () => {
    expect(parseOptionValue("harder, wants more -> high_intensity")).toEqual({
      label: "harder",
      description: "wants more",
      divert: "high_intensity",
    });
  });

  it("parses an option with no divert", () => {
    expect(parseOptionValue("rest, wants to stop or slow down")).toEqual({
      label: "rest",
      description: "wants to stop or slow down",
      divert: undefined,
    });
  });

  it("keeps commas inside the description (only the first comma splits)", () => {
    const r = parseOptionValue("switch, planks, pushups, or squats -> take_request");
    expect(r?.label).toBe("switch");
    expect(r?.description).toBe("planks, pushups, or squats");
    expect(r?.divert).toBe("take_request");
  });

  it("tolerates a trailing comma before the divert", () => {
    const r = parseOptionValue("go, keep pushing, -> again");
    expect(r?.description).toBe("keep pushing");
    expect(r?.divert).toBe("again");
  });

  it("reuses the label as description when only a label is given", () => {
    expect(parseOptionValue("stop -> ending")).toEqual({
      label: "stop",
      description: "stop",
      divert: "ending",
    });
  });

  it("supports knot.stitch divert targets", () => {
    expect(parseOptionValue("go, do it -> scene.beat")?.divert).toBe("scene.beat");
  });

  it("returns null for an empty value", () => {
    expect(parseOptionValue("   ")).toBeNull();
    expect(parseOptionValue("-> only_divert")).toBeNull();
  });
});
