// 2.0 conformance: the first public schema header
// (stories/conformance_schema_2_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing it.
//
// Engine-level walk (no LLM/media): a story declaring
// `VAR _agentic_ink_schema = "2.0"` compiles, plays to END, and reports the
// header through the story metadata. The loader's Supported verdict for 2.0
// and for the 1.x beta headers is locked on the Rust side (story.rs tests).

import { describe, expect, it } from "vitest";
import { walkFixture } from "./walk";

describe("conformance: schema 2.0 header", () => {
  it("compiles, walks to END and reads back the 2.0 declaration", async () => {
    const r = await walkFixture("conformance_schema_2_test");

    expect(r.reachedEnd).toBe(true);
    expect([...r.visitedKnots]).toEqual(expect.arrayContaining(["opening", "ending"]));
    expect(r.engine.getMetadata().agentic_ink_schema).toBe("2.0");
  });
});
