// Player identity resolution (I3) — the layer order, the default-known
// sheet with the `_player_unknown` denial switch, the leak rules (a DENIED
// sheet name must NEVER reach the prompt), the ask-nudge tiers, and the
// wheel's player-voice line.

import { describe, expect, it } from "vitest";
import {
  askNudge,
  buildIdentityLines,
  characterKnowsSheet,
  playerVoiceIdentity,
  resolvePlayerIdentity,
} from "./playerIdentity";

const noVars = () => undefined;
const vars =
  (map: Record<string, string>) =>
  (name: string): unknown =>
    map[name];

describe("resolvePlayerIdentity", () => {
  it("is fully anonymous with nothing set", () => {
    const id = resolvePlayerIdentity({ sheet: null, getVar: noVars, belief: null, slotName: "guide" });
    expect(id.callName).toBeNull();
    expect(id.nameSource).toBeNull();
    expect(id.pronouns).toBeNull();
    expect(id.persona).toBeNull();
  });

  it("injects the sheet BY DEFAULT — a story that declares nothing greets by name", () => {
    const id = resolvePlayerIdentity({
      sheet: { name: "James", pronouns: "he/him", persona: "a retired detective" },
      getVar: noVars,
      belief: null,
      slotName: "guide",
    });
    expect(id.callName).toBe("James");
    expect(id.nameSource).toBe("sheet");
    expect(id.pronouns).toBe("he/him");
    expect(id.persona).toBe("a retired detective");
    expect(buildIdentityLines(id)).toContain("James (he/him) — a retired detective.");
  });

  it("_player_unknown denies the sheet per slot or with 'all' — pronouns still inject", () => {
    const sheet = { name: "James", pronouns: "he/him", persona: "a retired detective" };
    const denied = resolvePlayerIdentity({
      sheet,
      getVar: vars({ _player_unknown: "guide, warden" }),
      belief: null,
      slotName: "guide",
    });
    expect(denied.callName).toBeNull();
    expect(denied.pronouns).toBe("he/him"); // a name can be a secret; pronouns are not
    expect(denied.persona).toBeNull(); // sheet persona follows the sheet-name gate
    // The rendered block must not leak the denied sheet name anywhere.
    expect(buildIdentityLines(denied)).not.toContain("James");
    expect(buildIdentityLines(denied)).toContain("name unknown to you");
    expect(buildIdentityLines(denied)).toContain("(he/him)");

    // A slot NOT in the list still knows the sheet.
    const unlisted = resolvePlayerIdentity({
      sheet,
      getVar: vars({ _player_unknown: "guide, warden" }),
      belief: null,
      slotName: "vendor",
    });
    expect(unlisted.callName).toBe("James");

    const nobody = resolvePlayerIdentity({
      sheet,
      getVar: vars({ _player_unknown: "all" }),
      belief: null,
      slotName: "vendor",
    });
    expect(nobody.callName).toBeNull();
  });

  it("_player_known re-grants over a denial — the abduction shape", () => {
    const sheet = { name: "James", pronouns: "he/him" };
    const getVar = vars({ _player_unknown: "all", _player_known: "stalker" });
    const stalker = resolvePlayerIdentity({ sheet, getVar, belief: null, slotName: "stalker" });
    expect(stalker.callName).toBe("James");
    expect(stalker.nameSource).toBe("sheet");
    const bystander = resolvePlayerIdentity({ sheet, getVar, belief: null, slotName: "guide" });
    expect(bystander.callName).toBeNull();
  });

  it("story VARs force-cast over the sheet, per field", () => {
    const id = resolvePlayerIdentity({
      sheet: { name: "James", pronouns: "he/him", persona: "a regular person" },
      getVar: vars({ _player_name: "Star-Captain Nova", _player_pronouns: "she/her" }),
      belief: null,
      slotName: "guide",
    });
    expect(id.callName).toBe("Star-Captain Nova");
    expect(id.nameSource).toBe("story");
    expect(id.pronouns).toBe("she/her");
    // No story persona → the sheet persona shows (sheet known by default).
    expect(id.persona).toBe("a regular person");
  });

  it("an established belief outranks everything for the address", () => {
    const id = resolvePlayerIdentity({
      sheet: { name: "James", pronouns: "he/him" },
      getVar: vars({ _player_name: "Bobby" }),
      belief: "Bob",
      slotName: "guide",
    });
    expect(id.callName).toBe("Bob");
    expect(id.nameSource).toBe("belief");
    expect(id.truthName).toBe("Bobby"); // story > sheet for the truth layer
    const lines = buildIdentityLines(id);
    expect(lines).toContain('You know them as "Bob"');
    expect(lines).toContain("If they correct you, believe them.");
  });

  it("belief matching the truth name renders one clean line", () => {
    const id = resolvePlayerIdentity({
      sheet: { name: "James" },
      getVar: noVars,
      belief: "james",
      slotName: "guide",
    });
    const lines = buildIdentityLines(id);
    expect(lines).toContain("James");
    expect(lines).not.toContain("You know them as");
  });

  it("a belief unlocks the sheet persona even under a denial (they presented themselves)", () => {
    const id = resolvePlayerIdentity({
      sheet: { name: "James", persona: "a retired detective" },
      getVar: vars({ _player_unknown: "all" }),
      belief: "James",
      slotName: "guide",
    });
    expect(id.callName).toBe("James"); // being told is being told
    expect(id.persona).toBe("a retired detective");
  });
});

describe("characterKnowsSheet", () => {
  it("defaults to known; unknown denies; known re-grants; tokens trim + case-fold", () => {
    expect(characterKnowsSheet(null, null, "guide")).toBe(true); // the default
    expect(characterKnowsSheet(null, "Guide , WARDEN", "guide")).toBe(false);
    expect(characterKnowsSheet(null, "guide", "warden")).toBe(true);
    expect(characterKnowsSheet(null, "all", "anyone")).toBe(false);
    expect(characterKnowsSheet("guide", "all", "guide")).toBe(true); // re-grant wins
    expect(characterKnowsSheet("all", "all", "anyone")).toBe(true);
    // "all" applies even when no slot name is in scope; a slot LIST can't.
    expect(characterKnowsSheet(null, "all", undefined)).toBe(false);
    expect(characterKnowsSheet(null, "guide", undefined)).toBe(true);
  });
});

describe("askNudge", () => {
  it("is silent when the name is known or the character barely knows them", () => {
    expect(askNudge(50, 50, true)).toBe("");
    expect(askNudge(5, 50, false)).toBe("");
  });
  it("scales desire with familiar × willing", () => {
    expect(askNudge(12, 5, false)).toContain("starting to feel odd");
    expect(askNudge(30, 25, false)).toContain("Make a point of asking");
    expect(askNudge(30, -10, false)).toContain("don't much care");
  });
});

describe("playerVoiceIdentity (wheel)", () => {
  it("speaks as the active identity — grants never apply to the player themself", () => {
    expect(
      playerVoiceIdentity({ name: "James", pronouns: "he/him", persona: "a regular person" }, noVars)
    ).toBe("James (he/him) — a regular person");
    // Story cast wins per field.
    expect(
      playerVoiceIdentity(
        { name: "James" },
        vars({ _player_name: "Nova", _player_persona: "a void-fleet captain" })
      )
    ).toBe("Nova — a void-fleet captain");
    expect(playerVoiceIdentity(null, noVars)).toBe("");
  });
});
