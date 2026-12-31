import { describe, expect, it, vi, beforeEach } from "vitest";

// outfitSelector calls the bridge (Tauri runtime); stub it so the request
// adjudication logic is testable in node.
vi.mock("$lib/bridge", () => ({
  simpleCompletion: vi.fn(),
}));

import { simpleCompletion } from "$lib/bridge";
import {
  decideOutfitRequest,
  resolveOutfitRequestDesc,
  resolveOutfitRequestLabel,
  selectOutfit,
} from "./outfitSelector";
import type { OutfitConfig } from "./bridge";

const OUTFITS: OutfitConfig = {
  items: [
    { id: "planks", label: "Forearm plank hold", prompt: "a static plank hold", fits: "static core hold" },
    { id: "pushups", prompt: "pressing pushups" },
    { id: "rowing", label: "Rowing intervals", prompt: "full-body rowing machine", fits: "full-body cardio pull" },
  ],
};

const mockReply = (text: string) => vi.mocked(simpleCompletion).mockResolvedValue(text);

describe("decideOutfitRequest", () => {
  beforeEach(() => {
    vi.mocked(simpleCompletion).mockReset();
  });

  it("returns an exact match with the authored human-facing label", async () => {
    mockReply('{"match":"exact","id":"planks","reason":""}');
    const r = await decideOutfitRequest("let's do planks", OUTFITS, { timeout: 200 });
    expect(r.verdict).toBe("exact");
    expect(r.outfitId).toBe("planks");
    expect(r.label).toBe("Forearm plank hold");
    expect(r.fallback).toBe(false);
  });

  it("returns a substitute with the spoken reason", async () => {
    mockReply(
      '{"match":"substitute","id":"rowing","reason":"rowing works the whole body like jumping jacks"}'
    );
    const r = await decideOutfitRequest("jumping jacks", OUTFITS, { timeout: 200 });
    expect(r.verdict).toBe("substitute");
    expect(r.outfitId).toBe("rowing");
    expect(r.reason).toContain("whole body");
  });

  it("returns unresolved when the request needs clarification", async () => {
    mockReply(
      '{"match":"unresolved","id":"","reason":"The request does not identify a movement or training goal."}'
    );
    const r = await decideOutfitRequest("do an exercise", OUTFITS, { timeout: 200 });
    expect(r.verdict).toBe("unresolved");
    expect(r.outfitId).toBeNull();
    expect(r.label).toBe("");
    expect(r.reason).toContain("training goal");
  });

  it("strips code fences around the JSON", async () => {
    mockReply('```json\n{"match":"exact","id":"pushups","reason":""}\n```');
    const r = await decideOutfitRequest("pushups", OUTFITS, { timeout: 200 });
    expect(r.verdict).toBe("exact");
    expect(r.outfitId).toBe("pushups");
  });

  it("recovers a mentioned id when the JSON id is bogus", async () => {
    mockReply('{"match":"substitute","id":"nonsense","reason":"x"} maybe rowing');
    const r = await decideOutfitRequest("erg please", OUTFITS, { timeout: 200 });
    expect(r.verdict).toBe("substitute");
    expect(r.outfitId).toBe("rowing");
    expect(r.fallback).toBe(true);
  });

  it("treats a mentioned id in non-JSON output as a substitute", async () => {
    mockReply("Let's go with rowing.");
    const r = await decideOutfitRequest("cardio", OUTFITS, { timeout: 200 });
    expect(r.verdict).toBe("substitute");
    expect(r.outfitId).toBe("rowing");
    expect(r.fallback).toBe(true);
  });

  it("falls back to unresolved on unparseable output with no id mentioned", async () => {
    mockReply("I really can't tell what they want.");
    const r = await decideOutfitRequest("???", OUTFITS, { timeout: 200 });
    expect(r.verdict).toBe("unresolved");
    expect(r.fallback).toBe(true);
    expect(r.reason).toContain("resolved confidently");
  });

  it("returns unresolved for a character with no outfits (no LLM call)", async () => {
    const r = await decideOutfitRequest("planks", { items: [] }, { timeout: 200 });
    expect(r.verdict).toBe("unresolved");
    expect(r.reason).toContain("No available options");
    expect(simpleCompletion).not.toHaveBeenCalled();
  });

  it("does not offer none or reclassify intent in the request-resolution prompt", async () => {
    mockReply('{"match":"substitute","id":"rowing","reason":"Rowing is the closest available option."}');
    await decideOutfitRequest("squats", OUTFITS, { timeout: 200 });

    const [, systemPrompt, , , opts] = vi.mocked(simpleCompletion).mock.calls[0];
    // The grammar limits id to the offered outfits (or "") and match to the
    // three verdicts.
    const offered = JSON.stringify((opts as { responseFormat?: unknown }).responseFormat);
    expect(offered).toContain('"json_schema"');
    expect(offered).toContain('"rowing"');
    expect(offered).toContain('"exact","substitute","unresolved"');
    expect(systemPrompt).toContain("ALREADY classified");
    expect(systemPrompt).toContain('"unresolved"');
    expect(systemPrompt).not.toContain('"none"');
    expect(systemPrompt).not.toContain("small talk");
    expect(systemPrompt).not.toContain("request to stop");
  });

  it("treats an obsolete none response as unresolved instead of accepting it", async () => {
    mockReply('{"match":"none","id":"","reason":"Squats are not listed."}');
    const r = await decideOutfitRequest("squats", OUTFITS, { timeout: 200 });
    expect(r.verdict).toBe("unresolved");
    expect(r.fallback).toBe(true);
  });
});

describe("resolveOutfitRequestLabel", () => {
  it("keeps the authored identity separate from the visual prompt", () => {
    expect(
      resolveOutfitRequestLabel({
        id: "formal",
        label: "Charcoal dinner suit",
        prompt: "person in a charcoal jacket beneath warm ballroom lights",
      })
    ).toBe("Charcoal dinner suit");
  });

  it("humanizes the stable id when older character data has no label", () => {
    expect(
      resolveOutfitRequestLabel({
        id: "suppressing_fire",
        prompt: "soldier firing controlled bursts from behind cover",
      })
    ).toBe("Suppressing fire");
  });
});

describe("selectOutfit — exact-id fast path (1.6)", () => {
  beforeEach(() => {
    vi.mocked(simpleCompletion).mockReset();
  });

  it("a value that IS a candidate id resolves without the LLM", async () => {
    const r = await selectOutfit("planks", OUTFITS, { timeout: 200 });
    expect(r.outfitId).toBe("planks");
    expect(r.fallback).toBe(false);
    expect(r.reasoning).toBe("Exact outfit id match.");
    expect(simpleCompletion).not.toHaveBeenCalled();
  });

  it("is case-insensitive and trims — `# outfit: $slot_request_outfit$` commits deterministically", async () => {
    const r = await selectOutfit("  ROWING ", OUTFITS, { timeout: 200 });
    expect(r.outfitId).toBe("rowing");
    expect(simpleCompletion).not.toHaveBeenCalled();
  });

  it("respects exclusions — an excluded id is NOT fast-pathed", async () => {
    mockReply("pushups");
    const r = await selectOutfit("planks", OUTFITS, { timeout: 200, exclude: ["planks"] });
    expect(r.outfitId).toBe("pushups");
    expect(simpleCompletion).toHaveBeenCalled();
    // The grammar offered: one of the remaining (non-excluded) ids.
    const opts = vi.mocked(simpleCompletion).mock.calls[0][4] as { responseFormat?: { json_schema: { schema: { enum: string[] } } } };
    expect(opts.responseFormat?.json_schema.schema.enum).toEqual(["pushups", "rowing"]);
  });

  it("reads the quoted id the grammar produces", async () => {
    mockReply('"rowing"');
    const r = await selectOutfit("something with oars", OUTFITS, { timeout: 200 });
    expect(r.outfitId).toBe("rowing");
    expect(r.fallback).toBe(false);
  });
});

describe("resolveOutfitRequestDesc", () => {
  it("prefers fits, falls back to prompt", () => {
    expect(
      resolveOutfitRequestDesc({ id: "a", prompt: "visual", fits: "routing text" })
    ).toBe("routing text");
    expect(resolveOutfitRequestDesc({ id: "a", prompt: "visual", fits: "  " })).toBe("visual");
    expect(resolveOutfitRequestDesc({ id: "a", prompt: "visual" })).toBe("visual");
  });
});
