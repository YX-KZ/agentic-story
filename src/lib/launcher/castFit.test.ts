import { describe, expect, it } from "vitest";
import type { CharacterCapabilities, CharacterIndexEntry } from "$lib/bridge";
import type { CharacterSlotDefinition } from "$lib/inkPreprocessor";
import { describeRequirements, fitBadge, missingRequirements, sortForSlot } from "./castFit";

function character(
  id: string,
  caps: Partial<CharacterCapabilities> = {},
  extra: Partial<CharacterIndexEntry> = {}
): CharacterIndexEntry {
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    path: `/c/${id}`,
    tags: [],
    image_count: 0,
    capabilities: {
      outfit_count: 0,
      has_default_outfit: false,
      max_stages: 0,
      transitions_declared: false,
      transitions_with_images: false,
      ladders: [],
      ...caps,
    },
    ...extra,
  };
}

const bare = character("bare");
const dressed = character("dressed", { outfit_count: 2, max_stages: 1 });
const staged = character("staged", { outfit_count: 1, max_stages: 3, transitions_declared: true });
const full = character("full", {
  outfit_count: 1,
  max_stages: 4,
  transitions_declared: true,
  transitions_with_images: true,
});

const slot = (extra: Partial<CharacterSlotDefinition>): CharacterSlotDefinition => ({
  name: "hero",
  ...extra,
});

describe("missingRequirements", () => {
  it("a slot that asks for nothing fits everyone", () => {
    expect(missingRequirements(slot({}), bare)).toEqual([]);
    expect(missingRequirements(null, bare)).toEqual([]);
  });

  it("outfit", () => {
    const s = slot({ requires: ["outfit"] });
    expect(missingRequirements(s, bare)).toEqual(["outfit"]);
    expect(missingRequirements(s, dressed)).toEqual([]);
  });

  it("staged outfit and min stages", () => {
    const s = slot({ requires: ["outfit", "staged_outfit"], minStages: 4 });
    expect(missingRequirements(s, bare)).toEqual(["staged outfit"]);
    expect(missingRequirements(s, dressed)).toEqual(["staged outfit"]);
    expect(missingRequirements(s, staged)).toEqual(["4+ stages"]);
    expect(missingRequirements(s, full)).toEqual([]);
  });

  it("transitions distinguish undeclared from declared-without-images", () => {
    const s = slot({ requires: ["outfit", "staged_outfit", "transitions"] });
    expect(missingRequirements(s, bare)).toEqual(["staged outfit", "transitions"]);
    expect(missingRequirements(s, staged)).toEqual(["transition images"]);
    expect(missingRequirements(s, full)).toEqual([]);
  });

  it("a character without a capability summary is treated as having nothing", () => {
    const legacy = { ...bare, capabilities: undefined };
    expect(missingRequirements(slot({ requires: ["outfit"] }), legacy)).toEqual(["outfit"]);
  });
});

describe("describeRequirements / fitBadge", () => {
  it("phrases the highest level", () => {
    expect(describeRequirements(slot({}))).toBeNull();
    expect(describeRequirements(slot({ requires: ["outfit"] }))).toBe("Needs an outfit");
    expect(describeRequirements(slot({ requires: ["outfit", "staged_outfit"], minStages: 3 }))).toBe(
      "Needs a staged outfit (3+ stages)"
    );
    expect(describeRequirements(slot({ requires: ["outfit", "staged_outfit", "transitions"] }))).toBe(
      "Needs a staged outfit with transitions"
    );
  });

  it("badges only misfits", () => {
    expect(fitBadge([])).toBeUndefined();
    expect(fitBadge(["staged outfit", "transitions"])).toBe("Missing: staged outfit, transitions");
  });
});

describe("sortForSlot", () => {
  it("fits first, then compatible, then shared tags, then name; broken last", () => {
    const broken = character("aaa_broken", {}, { error: "bad toml" });
    const tagged = character("zed", { outfit_count: 1, max_stages: 1 }, { tags: ["Urban"] });
    const s = slot({ requires: ["outfit"], tags: ["urban"] });
    const order = sortForSlot([broken, bare, tagged, dressed, full], s, ["full"]).map((c) => c.id);
    expect(order).toEqual(["full", "zed", "dressed", "bare", "aaa_broken"]);
  });

  it("with no requirements it is a stable name sort", () => {
    expect(sortForSlot([staged, bare, full], null).map((c) => c.id)).toEqual(["bare", "full", "staged"]);
  });
});
