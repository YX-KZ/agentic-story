// 1.14 conformance: names and pronouns in story text
// (stories/conformance_slot_words_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing shipped ones.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: names and pronouns in story text", () => {
  it("prints each cast character's word for the key's role", async () => {
    const r = await walkFixture("conformance_slot_words_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["market", "registration"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // she/her cast; her = possessive, him = object.
    stepWithText(r, "Mara Quill counts her cash. She handed her the change.");
    // he/him cast.
    stepWithText(r, "He counted his cash and kept it for himself.");
    // Written she-minded, cast xe (five forms written out).
    stepWithText(r, "Xe trimmed xyr lamp; the oil is xyrs; xe did it xemself.");
    // Name keys fall back to the display name (block name:, else slot id).
    stepWithText(r, "No first name given: Officer Dale and keeper.");
    // UPPERCASE key.
    stepWithText(r, '"HER CART!"');
  });

  it("reads the player's pronouns when the line runs", async () => {
    const r = await walkFixture("conformance_slot_words_test");
    // Nothing set → they/them.
    stepWithText(r, "Before registration: they and them.");
    // Set with ~ on the line before — no stale value.
    stepWithText(r, "After registration: she, her, herself.");
  });

  it("works in choice text and in a $slot.key$ prose tag", async () => {
    const r = await walkFixture("conformance_slot_words_test");
    expect(r.steps.some((s) => s.choices.includes("Thank her"))).toBe(true);
    stepWithText(r, "Thanked her.");
    const media = r.steps.find((s) => s.tags.media !== undefined);
    expect(media?.tags.media).toBe("she stands behind the cart");
  });
});
