import { describe, expect, it } from "vitest";

import { checkpointSlotName, isCheckpointSlot } from "./saveTypes";

describe("checkpointSlotName", () => {
  it("slugs labels into stable slot names", () => {
    expect(checkpointSlotName("Chapter 3", "knot")).toBe("checkpoint_chapter_3");
    expect(checkpointSlotName("  The Heist — Part Two!  ", "knot")).toBe(
      "checkpoint_the_heist_part_two"
    );
    // Same label → same slot, always: the slug is the checkpoint's identity.
    expect(checkpointSlotName("Chapter 3", "other")).toBe("checkpoint_chapter_3");
  });

  it("keeps $var$ markers literal (labels are never expanded)", () => {
    expect(checkpointSlotName("Meet $name$", "knot")).toBe("checkpoint_meet_name");
  });

  it("falls back to the knot name, then to a bare 'checkpoint'", () => {
    expect(checkpointSlotName("", "before_boss")).toBe("checkpoint_before_boss");
    expect(checkpointSlotName("—!—", "before_boss")).toBe("checkpoint_before_boss");
    expect(checkpointSlotName("", "")).toBe("checkpoint_checkpoint");
  });

  it("caps the slug at the backend's 40-char limit without trailing underscores", () => {
    const long = checkpointSlotName("a".repeat(60), "knot");
    expect(long).toBe(`checkpoint_${"a".repeat(40)}`);
    const cut = checkpointSlotName(`${"a".repeat(39)} tail`, "knot");
    expect(cut).toBe(`checkpoint_${"a".repeat(39)}`);
    expect(cut.length).toBeLessThanOrEqual("checkpoint_".length + 40);
  });

  it("produces only backend-valid characters", () => {
    const name = checkpointSlotName("Ünicode / path\\..escape", "knot");
    expect(name.slice("checkpoint_".length)).toMatch(/^[a-z0-9_]{1,40}$/);
  });
});

describe("isCheckpointSlot", () => {
  it("classifies slots by prefix", () => {
    expect(isCheckpointSlot("checkpoint_chapter_1")).toBe(true);
    expect(isCheckpointSlot("autosave")).toBe(false);
    expect(isCheckpointSlot("slot_01")).toBe(false);
    expect(isCheckpointSlot("pre_rewind")).toBe(false);
  });
});
