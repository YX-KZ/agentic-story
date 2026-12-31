import { describe, it, expect, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { createPromptSections, logPromptDiagnostics, type PromptSectionsCtx } from "./promptSections";
import type { Character } from "$lib/bridge";
import type { RosterSlot } from "./characterRoster";

function makeCharacter(definition: Record<string, unknown>): Character {
  return {
    id: "sarah",
    path: "/characters/sarah",
    images: [],
    definition: { name: "Sarah", ...definition },
  } as unknown as Character;
}

const LADDER = [
  { from: -100, text: "openly hostile" },
  { from: 0, text: "neutral" },
  { from: 50, text: "warm" },
];

function makeCtx(overrides: Partial<PromptSectionsCtx> = {}): PromptSectionsCtx {
  const slot: RosterSlot = {
    slotName: "guide",
    characterId: "sarah",
    definition: makeCharacter({ standing: LADDER, willing: LADDER }),
    stats: { standing: 60, willing: 10 },
  };
  return {
    getCharacterSlots: () => ({ slots: { guide: slot } }),
    getEngine: () => null,
    getCurrentTags: () => ({}),
    ...overrides,
  };
}

function fakeEngine(vars: Record<string, unknown>) {
  return { getVariable: (name: string) => vars[name] ?? null } as never;
}

beforeEach(() => {
  transparencyLogs.set([]);
});

describe("getStandingDirection", () => {
  it("formats the # direction_<slot>: text and returns empty otherwise", () => {
    const { getStandingDirection } = createPromptSections(
      makeCtx({ getCurrentTags: () => ({ direction_guide: "warm up slowly" }) })
    );
    expect(getStandingDirection("guide")).toContain("Standing direction: warm up slowly");
    expect(getStandingDirection("other")).toBe("");
    expect(getStandingDirection()).toBe("");
  });
});

describe("getStandingDirection — story-scoped _direction_<slot> VAR (Agentic Ink 1.5)", () => {
  // The VAR layer needs expandVariables for $var$ parity with the tag path.
  const engineWithVars = (vars: Record<string, unknown>) =>
    ({
      getVariable: (name: string) => vars[name] ?? null,
      expandVariables: (text: string) =>
        text.replace(/\$(\w+)\$/g, (match, name) =>
          typeof vars[name] === "string" || typeof vars[name] === "number" ? String(vars[name]) : match
        ),
    }) as never;

  it("falls back to the _direction_<slot> VAR when no knot tag is present", () => {
    const { getStandingDirection } = createPromptSections(
      makeCtx({ getEngine: () => engineWithVars({ _direction_guide: "you are secretly the killer" }) })
    );
    expect(getStandingDirection("guide")).toContain("Standing direction: you are secretly the killer");
  });

  it("only resolves the SPEAKING slot's brief — another slot gets nothing", () => {
    const { getStandingDirection } = createPromptSections(
      makeCtx({ getEngine: () => engineWithVars({ _direction_guide: "you are secretly the killer" }) })
    );
    expect(getStandingDirection("bystander")).toBe("");
  });

  it("prefers the # direction_<slot>: knot tag while present, and reverts to the VAR when it clears", () => {
    let tags: Record<string, string> = { direction_guide: "THE MASK IS OFF - reveal everything" };
    const { getStandingDirection } = createPromptSections(
      makeCtx({
        getEngine: () => engineWithVars({ _direction_guide: "keep the secret" }),
        getCurrentTags: () => tags,
      })
    );
    expect(getStandingDirection("guide")).toContain("THE MASK IS OFF");
    expect(getStandingDirection("guide")).not.toContain("keep the secret");

    // Knot change clears the sticky tag — the story-scoped VAR takes back over.
    tags = {};
    expect(getStandingDirection("guide")).toContain("Standing direction: keep the secret");
  });

  it("expands $var$ inside the VAR value, matching the tag path's expansion", () => {
    const { getStandingDirection } = createPromptSections(
      makeCtx({ getEngine: () => engineWithVars({ _direction_guide: "address them as $cover$", cover: "Striker" }) })
    );
    expect(getStandingDirection("guide")).toContain("address them as Striker");
  });

  it("returns empty when both carriers are empty or blank", () => {
    const { getStandingDirection } = createPromptSections(
      makeCtx({ getEngine: () => engineWithVars({ _direction_guide: "   " }) })
    );
    expect(getStandingDirection("guide")).toBe("");
  });
});

describe("buildStatLadderLines", () => {
  it("resolves the authored band per axis, labeled to keep FEEL and DO distinct", () => {
    const { buildStatLadderLines } = createPromptSections(makeCtx());
    expect(buildStatLadderLines("guide")).toEqual([
      "How you feel about them: warm",
      "How willing you are to help them: neutral",
    ]);
    expect(buildStatLadderLines("ghost")).toEqual([]);
    expect(buildStatLadderLines(undefined)).toEqual([]);
  });
});

describe("buildStatsSection", () => {
  it("renders the register, memory rating, and outfit label", () => {
    const { buildStatsSection } = createPromptSections(
      makeCtx({ getEngine: () => fakeEngine({ guide_outfit_label: "red coat" }) })
    );
    const section = buildStatsSection("guide", makeCharacter({ memory: 7 }));

    expect(section).toContain("🎭 Your read on the player right now:");
    expect(section).toContain("- How you feel about them: warm");
    expect(section).toContain("🧠 Memory rating: 7/10");
    expect(section).toContain("🎨 Current visual state: red coat");
  });

  it("prefers the VLM sidecar over the outfit label, keeping the label as intent", () => {
    const { buildStatsSection } = createPromptSections(
      makeCtx({
        getEngine: () =>
          fakeEngine({
            guide_outfit_label: "red coat",
            last_media_description: "A woman under a streetlight.\n\nTags: noir",
          }),
      })
    );
    const section = buildStatsSection("guide", makeCharacter({}));

    expect(section).toContain("🖼️ In this image you see: A woman under a streetlight.");
    expect(section).toContain("🎨 Intended visual state: red coat");
  });

  it("suppresses image context under # no_image_context: true but keeps the label", () => {
    const { buildStatsSection } = createPromptSections(
      makeCtx({
        getEngine: () =>
          fakeEngine({
            guide_outfit_label: "red coat",
            last_media_description: "A woman under a streetlight.",
          }),
        getCurrentTags: () => ({ no_image_context: "true" }),
      })
    );
    const section = buildStatsSection("guide", makeCharacter({}));

    expect(section).not.toContain("🖼️");
    expect(section).toContain("🎨 Current visual state: red coat");
  });

  it("falls back to 👕 Currently wearing (speakable label) when the worn outfit has an empty prompt", () => {
    const outfitted = makeCharacter({
      outfit: { items: [{ id: "outfit_1", prompt: "" }] },
    });
    const slot: RosterSlot = {
      slotName: "guide",
      characterId: "sarah",
      definition: outfitted,
      stats: {},
    };
    const { buildStatsSection } = createPromptSections(
      makeCtx({
        getCharacterSlots: () => ({ slots: { guide: slot } }),
        getEngine: () => fakeEngine({ guide_outfit: "outfit_1", guide_outfit_label: "" }),
      })
    );
    const section = buildStatsSection("guide", outfitted);

    expect(section).not.toContain("🎨");
    expect(section).toContain("👕 Currently wearing: Outfit 1"); // humanized id
  });

  it("emits no wearing line at all for an un-worn slot", () => {
    const { buildStatsSection } = createPromptSections(
      makeCtx({ getEngine: () => fakeEngine({ guide_outfit: "", guide_outfit_label: "" }) })
    );
    const section = buildStatsSection("guide", makeCharacter({}));
    expect(section).not.toContain("🎨");
    expect(section).not.toContain("👕");
  });
});

describe("logPromptDiagnostics", () => {
  it("logs a transparency entry with approximate token counts", () => {
    logPromptDiagnostics("beat", "system text", "user text", []);
    const entry = get(transparencyLogs).find((e) => e.source === "prompt_diagnostics");
    expect(entry?.message).toMatch(/^beat: ~\d+ tokens$/);
    expect(entry?.details).toMatchObject({ systemChars: 11, userChars: 9 });
  });
});
