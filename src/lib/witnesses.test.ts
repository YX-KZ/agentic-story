import { describe, expect, it } from "vitest";
import { computeWitnessList } from "./witnesses";

const SLOTS: Record<string, string> = {
  guard: "test_guard",
  prisoner_a: "test_prisoner_a",
};

function resolveKnown(token: string): string | null {
  if (SLOTS[token]) return SLOTS[token];
  if (Object.values(SLOTS).includes(token)) return token;
  return null;
}

describe("computeWitnessList", () => {
  it("always includes the player", () => {
    expect(computeWitnessList(undefined, undefined, resolveKnown)).toEqual(["player"]);
  });

  it("resolves the speaker through known slots", () => {
    expect(computeWitnessList(undefined, "guard", resolveKnown)).toEqual(["player", "test_guard"]);
  });

  it("keeps an unknown speaker as-is (historical behavior)", () => {
    expect(computeWitnessList(undefined, "narrator_x", resolveKnown)).toEqual([
      "player",
      "narrator_x",
    ]);
  });

  it("adds known room tokens, resolving slot names to character ids", () => {
    expect(computeWitnessList(["guard", "prisoner_a"], undefined, resolveKnown)).toEqual([
      "player",
      "test_guard",
      "test_prisoner_a",
    ]);
  });

  it("skips empty and whitespace room tokens", () => {
    expect(computeWitnessList(["", "  ", "guard"], undefined, resolveKnown)).toEqual([
      "player",
      "test_guard",
    ]);
  });

  it("skips unknown room tokens and reports them", () => {
    const unknown: string[] = [];
    const witnesses = computeWitnessList(
      ["guard", "hq"],
      undefined,
      resolveKnown,
      (token) => unknown.push(token),
    );
    expect(witnesses).toEqual(["player", "test_guard"]);
    expect(unknown).toEqual(["hq"]);
  });

  it("accepts a direct character id room token", () => {
    expect(computeWitnessList(["test_prisoner_a"], undefined, resolveKnown)).toEqual([
      "player",
      "test_prisoner_a",
    ]);
  });

  it("dedupes speaker also present in the room", () => {
    expect(computeWitnessList(["guard"], "guard", resolveKnown)).toEqual([
      "player",
      "test_guard",
    ]);
  });
});
