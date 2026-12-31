import { describe, it, expect } from "vitest";
import { createSlotWordSource } from "./slotWordSource";
import { resolveSlotWord } from "$lib/pronounForms";
import type { CharacterDefinition } from "$lib/bridge";

function setup(opts: { override?: string; def?: Partial<CharacterDefinition> } = {}) {
  const vars: Record<string, unknown> = {};
  const warnings: string[] = [];
  let sheet: { name?: string; pronouns?: string } | null = { name: "Sam", pronouns: "he/him" };
  const source = createSlotWordSource({
    getSlot: (owner) =>
      owner === "vendor"
        ? {
            displayName: opts.override ?? "Sarah",
            override: opts.override ?? null,
            definition: { name: "Sarah", pronouns: "she/her", first_name: "Sarah", ...opts.def } as CharacterDefinition,
          }
        : null,
    getVar: (n) => vars[n],
    getSheet: () => sheet as never,
    warn: (m) => warnings.push(m),
  });
  return { source, vars, warnings, setSheet: (s: typeof sheet) => (sheet = s) };
}

describe("createSlotWordSource", () => {
  it("player: the story VAR beats the sheet, read on every call", () => {
    const { source, vars } = setup();
    expect(resolveSlotWord(source("player")!, "they")).toBe("he");
    vars._player_pronouns = "she/her";
    expect(resolveSlotWord(source("player")!, "they")).toBe("she");
  });

  it("player: nothing set → they/them", () => {
    const { source, setSheet } = setup();
    setSheet(null);
    expect(resolveSlotWord(source("player")!, "She")).toBe("They");
  });

  it("slot: the cast character's own fields", () => {
    const { source } = setup({ def: { pronouns: "he/him", first_name: "Jonah", last_name: "Reed" } });
    const id = source("vendor")!;
    expect(resolveSlotWord(id, "her")).toBe("his");
    expect(resolveSlotWord(id, "first_name")).toBe("Jonah");
    expect(resolveSlotWord(id, "last_name")).toBe("Reed");
  });

  it("slot: a display-name override wins for both name keys", () => {
    const { source } = setup({ override: "Jess" });
    expect(resolveSlotWord(source("vendor")!, "first_name")).toBe("Jess");
    expect(resolveSlotWord(source("vendor")!, "last_name")).toBe("Jess");
  });

  it("unknown slot → null (engine default takes over)", () => {
    expect(setup().source("guard")).toBeNull();
  });

  it("warns once per unusable value", () => {
    const { source, warnings } = setup({ def: { pronouns: "zhe/zhim" } });
    source("vendor");
    source("vendor");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/"vendor" pronouns "zhe\/zhim" is not a built-in set/);
  });
});
