import { describe, it, expect, vi, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import type { Character } from "$lib/bridge";

// Mock the bridge so the YAML character-prompt path fires no Tauri IPC.
vi.mock("$lib/bridge", () => ({
  buildCharacterPrompt: vi.fn(async () => "BACKEND_PROMPT"),
}));

import { buildCharacterPrompt } from "$lib/bridge";
import { INTERNAL_CARRY_SYSTEM, STYLE_MARKUP_SYSTEM } from "$lib/dialoguePrompt";
import {
  createCharacterRoster,
  type CharacterRosterCtx,
  type RosterSlot,
} from "./characterRoster";

function makeCharacter(overrides: Record<string, unknown> = {}): Character {
  return {
    id: "sarah",
    path: "/characters/sarah",
    images: [],
    definition: { name: "Sarah" },
    ...overrides,
  } as unknown as Character;
}

function makeSlot(overrides: Partial<RosterSlot> = {}): RosterSlot {
  return {
    slotName: "guide",
    characterId: "sarah",
    definition: makeCharacter(),
    stats: {},
    ...overrides,
  };
}

function makeCtx(
  slots: Record<string, RosterSlot>,
  overrides: Partial<CharacterRosterCtx> = {}
): CharacterRosterCtx {
  return {
    getCharacterSlots: () => ({ slots }),
    getCharacter: () => null,
    getEngine: () => null,
    getCurrentTags: () => ({}),
    getStoryId: () => "test_story",
    getSessionExchangeTimestamps: () => [],
    getMemorySessionStartTime: () => 1000,
    getParticipatingCharacters: () => new Set<string>(),
    ...overrides,
  };
}

beforeEach(() => {
  transparencyLogs.set([]);
  vi.mocked(buildCharacterPrompt).mockReset().mockResolvedValue("BACKEND_PROMPT");
});

describe("speaker/slot resolution", () => {
  it("prefers the slot definition and falls back to the prop character", () => {
    const fallback = makeCharacter({ id: "fallback" });
    const roster = createCharacterRoster(
      makeCtx({ guide: makeSlot() }, { getCharacter: () => fallback })
    );
    expect(roster.getCharacterForSpeaker("guide")?.id).toBe("sarah");
    expect(roster.getCharacterForSpeaker("stranger")?.id).toBe("fallback");
    expect(roster.getCharacterForSpeaker()?.id).toBe("fallback");
  });

  it("resolves display names: override > definition name > slot name", () => {
    const roster = createCharacterRoster(
      makeCtx({
        a: makeSlot({ displayName: "Detective Noir" }),
        b: makeSlot(),
        c: makeSlot({ definition: null }),
      })
    );
    expect(roster.getDisplayNameForSlot("a")).toBe("Detective Noir");
    expect(roster.getDisplayNameForSlot("b")).toBe("Sarah");
    expect(roster.getDisplayNameForSlot("c")).toBe("c");
    expect(roster.getDisplayNameForSlot("ghost")).toBe("ghost");
  });

  it("maps slot names and character ids to the store id — story-cast slots included", () => {
    const roster = createCharacterRoster(
      makeCtx({
        guide: makeSlot(),
        // A CHARACTERS-block slot materialized into the story's own cast
        // folder: it has a store like any other character.
        ghostly: makeSlot({
          characterId: "ghostly",
          definition: makeCharacter({ id: "ghostly", path: "/stories/museum/characters/ghostly" }),
        }),
      })
    );
    expect(roster.getCharacterStoreId("guide")).toBe("sarah");
    expect(roster.getCharacterStoreId("sarah")).toBe("sarah");
    expect(roster.getCharacterStoreId("ghostly")).toBe("ghostly");
    expect(roster.getCharacterStoreId("unknown")).toBeNull(); // no slot → story store
    expect(roster.getCharacterStoreId()).toBeNull();
  });

  it("resolves slot speaker names for compaction", () => {
    const roster = createCharacterRoster(makeCtx({ guide: makeSlot() }));
    expect(roster.resolveSlotSpeakerName("sarah", "Sarah")).toBe("Sarah"); // direct
    expect(roster.resolveSlotSpeakerName("guide", "Sarah")).toBe("Sarah"); // slot → target
    expect(roster.resolveSlotSpeakerName("guide", "Viktor")).toBe("Sarah"); // other NPC name
    expect(roster.resolveSlotSpeakerName("mystery", "Sarah")).toBe("mystery"); // unknown
  });
});

describe("getCharacterPromptForSpeaker", () => {
  it("routes a story-cast (block-generated) character through the bridge like any other", async () => {
    const roster = createCharacterRoster(
      makeCtx({
        ghostly: makeSlot({
          characterId: "ghostly",
          definition: makeCharacter({ id: "ghostly", path: "/stories/museum/characters/ghostly" }),
        }),
      })
    );
    const prompt = await roster.getCharacterPromptForSpeaker("ghostly");
    expect(prompt).toBe("BACKEND_PROMPT" + INTERNAL_CARRY_SYSTEM + STYLE_MARKUP_SYSTEM);
    expect(buildCharacterPrompt).toHaveBeenCalledWith("ghostly", undefined, "test_story");
  });

  it("routes YAML characters through the bridge, restricting story id under strict scope", async () => {
    const roster = createCharacterRoster(
      makeCtx({ guide: makeSlot() }, { getCurrentTags: () => ({ memory_scope: "story" }) })
    );
    const prompt = await roster.getCharacterPromptForSpeaker("guide");
    expect(prompt).toBe("BACKEND_PROMPT" + INTERNAL_CARRY_SYSTEM + STYLE_MARKUP_SYSTEM);
    expect(buildCharacterPrompt).toHaveBeenCalledWith("sarah", "test_story", "test_story");
  });

  it("passes no restriction under the open scope and returns empty without a character", async () => {
    const roster = createCharacterRoster(makeCtx({ guide: makeSlot() }));
    await roster.getCharacterPromptForSpeaker("guide");
    // No memory restriction under open scope; folder resolution still
    // carries the story so story-owned casts resolve.
    expect(buildCharacterPrompt).toHaveBeenCalledWith("sarah", undefined, "test_story");
    expect(await createCharacterRoster(makeCtx({})).getCharacterPromptForSpeaker("x")).toBe("");
  });
});

describe("memory scope/cutoff/witnesses", () => {
  it("returns the session start until hot context overflows, then the oldest hot timestamp", () => {
    const stamps = Array.from({ length: 25 }, (_, i) => 2000 + i);
    const roster = createCharacterRoster(
      makeCtx({}, { getSessionExchangeTimestamps: () => stamps })
    );
    expect(roster.getMemorySearchCutoff()).toBe(stamps[5]); // 25 - HOT_CONTEXT_SIZE(20)

    const small = createCharacterRoster(
      makeCtx({}, { getSessionExchangeTimestamps: () => [2000] })
    );
    expect(small.getMemorySearchCutoff()).toBe(1000);
  });

  it("resolves scope: no_memory > sticky tag > story VAR > open; write gate honors memory_store", () => {
    const engine = { getMetadata: () => ({ memory_scope: "horizon" }) } as never;
    expect(
      createCharacterRoster(makeCtx({}, { getCurrentTags: () => ({ no_memory: "true" }) })).effectiveMemoryScope()
    ).toBe("none");
    expect(
      createCharacterRoster(
        makeCtx({}, { getCurrentTags: () => ({ memory_scope: "story" }), getEngine: () => engine })
      ).effectiveMemoryScope()
    ).toBe("story");
    expect(createCharacterRoster(makeCtx({}, { getEngine: () => engine })).effectiveMemoryScope()).toBe("horizon");
    expect(createCharacterRoster(makeCtx({})).effectiveMemoryScope()).toBe("open");

    expect(
      createCharacterRoster(makeCtx({}, { getCurrentTags: () => ({ memory_store: "off" }) })).memoryWriteEnabled()
    ).toBe(false);
    expect(createCharacterRoster(makeCtx({})).memoryWriteEnabled()).toBe(true);
  });

  it("computes witnesses, records participants, and warns on unknown room tokens", () => {
    const participating = new Set<string>();
    const roster = createCharacterRoster(
      makeCtx(
        { guide: makeSlot() },
        {
          getCurrentTags: () => ({ room: ["guide", "nobody"] }) as never,
          getParticipatingCharacters: () => participating,
        }
      )
    );

    const witnesses = roster.computeWitnesses("guide");

    expect(witnesses).toContain("player");
    expect(witnesses).toContain("sarah");
    expect(witnesses).not.toContain("nobody");
    expect(participating.has("sarah")).toBe(true);
    expect(participating.has("player")).toBe(false);
    const warning = get(transparencyLogs).find((e) => e.source === "witnesses");
    expect(warning?.message).toContain('"nobody"');
  });

  it("lists witnesses without counting anyone — participation is recorded only when a line is written", () => {
    const participating = new Set<string>();
    const roster = createCharacterRoster(
      makeCtx(
        { guide: makeSlot() },
        {
          getCurrentTags: () => ({ room: ["guide"] }) as never,
          getParticipatingCharacters: () => participating,
        }
      )
    );

    // Stamping a scene (a beat that may never be shown) must not make its
    // cast "participants" who then receive the session outcome.
    const witnesses = roster.listWitnesses("guide");
    expect(witnesses).toEqual(["player", "sarah"]);
    expect(participating.size).toBe(0);

    roster.markParticipants(witnesses);
    expect([...participating]).toEqual(["sarah"]);
  });
});
