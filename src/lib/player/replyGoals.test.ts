// Unit tests for the conversation-goals helpers ($lib/player/replyGoals,
// Agentic Ink 1.15). The interaction is proven mounted in
// src/lib/components/replyGoalsPattern.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$lib/bridge", () => ({
  simpleCompletion: vi.fn(),
}));
const logged: { message: string; severity: string; source: string }[] = [];
vi.mock("$lib/stores/transparencyStore", () => ({
  addLogEntry: (e: { message: string; severity: string; source: string }) => logged.push(e),
}));

import { simpleCompletion } from "$lib/bridge";
import { isParkedConversationBack, judgeReplyGoal, type ParkedConversation } from "./replyGoals";

const OPTIONS = [
  "buy, says they want to buy something -> shop",
  "praise, says something nice about the store -> praised",
];

const parked = (over: Partial<ParkedConversation> = {}): ParkedConversation => ({
  location: "counter.chat",
  beat: "Make small talk.",
  exchangeCount: 2,
  playerLine: "I love this store",
  target: "vendor",
  generationsAtRoute: 3,
  scoringConversation: null,
  ...over,
});

beforeEach(() => {
  vi.mocked(simpleCompletion).mockReset();
  logged.length = 0;
});

describe("judgeReplyGoal", () => {
  it("returns the goal that has somewhere to go", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue("praise");
    const verdict = await judgeReplyGoal("I love this store", OPTIONS, "What can I get you?");
    expect(verdict.goal).toMatchObject({ label: "praise", divert: "praised" });
    expect(logged.at(-1)).toMatchObject({ source: "on_reply", severity: "safe" });
    expect(logged.at(-1)!.message).toContain("praised");
  });

  it("the added no-goal lane means an ordinary reply", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue("no_goal");
    const verdict = await judgeReplyGoal("nice weather", OPTIONS, undefined);
    expect(verdict.goal).toBeNull();
    expect(verdict.label).toBe("no_goal");
    // The judge was offered the lane.
    expect(String(vi.mocked(simpleCompletion).mock.calls[0][0])).toContain("no_goal:");
  });

  it("an author's own divert-less option is the lane, and never routes", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue("chat");
    const verdict = await judgeReplyGoal("nice weather", [...OPTIONS, "chat, anything else"], undefined);
    expect(verdict.goal).toBeNull();
    expect(verdict.label).toBe("chat");
    expect(String(vi.mocked(simpleCompletion).mock.calls[0][0])).not.toContain("no_goal");
  });

  it("a judge failure is an ordinary reply, logged as a warning", async () => {
    vi.mocked(simpleCompletion).mockRejectedValue(new Error("server gone"));
    const verdict = await judgeReplyGoal("hello", OPTIONS, undefined);
    expect(verdict.goal).toBeNull();
    expect(logged.at(-1)).toMatchObject({ source: "on_reply", severity: "warning" });
  });

  it("no options: nothing is judged", async () => {
    const verdict = await judgeReplyGoal("hello", [], undefined);
    expect(verdict.goal).toBeNull();
    expect(simpleCompletion).not.toHaveBeenCalled();
    expect(logged.at(-1)!.message).toContain("no # option: lines");
  });
});

describe("isParkedConversationBack", () => {
  const beat = { beat: "Make small talk.", onReplyDecide: true };

  it("the same place is the conversation coming back", () => {
    expect(isParkedConversationBack(parked(), beat, "counter.chat")).toBe(true);
  });

  it("still the same beat when the detour changed a $var$ inside it", () => {
    const changed = { beat: "Make small talk. Cola is three dollars.", onReplyDecide: true };
    expect(isParkedConversationBack(parked(), changed, "counter.chat")).toBe(true);
  });

  it("the same beat text counts when no place was recorded", () => {
    expect(isParkedConversationBack(parked({ location: null }), beat, "counter.chat")).toBe(true);
    expect(isParkedConversationBack(parked(), beat, null)).toBe(true);
  });

  it("the detour's own beat is not the conversation, wherever the flow label points", () => {
    const reaction = { beat: "Show a little pride." };
    expect(isParkedConversationBack(parked(), reaction, "counter.chat")).toBe(false);
  });

  it("a different goals conversation elsewhere is not it", () => {
    const other = { beat: "Argue about the price.", onReplyDecide: true };
    expect(isParkedConversationBack(parked(), other, "counter.haggle")).toBe(false);
  });

  it("nothing parked, nothing back", () => {
    expect(isParkedConversationBack(null, beat, "counter.chat")).toBe(false);
  });
});
