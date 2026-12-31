// 1.3 conformance: decisions (stories/conformance_decide_test).
// PRE-1.0 REVISION (2026-07-28, explicitly approved pre-release):
// `none`/# on_none: became `unresolved`/# on_unresolved:. This revised file is
// ADDITIVE-FOREVER; extend with new fixtures/tests, never edit it again.
//
// Engine-level walk (no LLM): locks the # decide:/# option:/# decide_var: tag
// surface, the # option: accumulator, $var$ expansion, the
// # outfit_request:/# outfit_request_for:/# on_unresolved: family, and the
// auto-injected <slot>_request_* result VARs. Runtime routing/apply is covered
// by the decide.ts / outfitSelector.ts unit tests.

import { describe, expect, it } from "vitest";
import { stepsWithTag, walkFixture } from "./walk";

describe("conformance: decisions", () => {
  it("carries the decide/option/outfit_request tag surface and <slot>_request_* VARs", async () => {
    const r = await walkFixture("conformance_decide_test");

    expect(r.reachedEnd).toBe(true);

    // # decide: expands $said$ ("planks"), accumulates its # option: lines into
    // _options (in document order), and carries the optional # decide_var:.
    const decideStep = stepsWithTag(r, "decide")[0];
    expect(decideStep, "a step should carry # decide:").toBeDefined();
    expect(decideStep.tags.decide).toBe("planks"); // $said$ expanded
    expect(decideStep.tags._options).toEqual([
      "harder, wants more, another set, or to push -> too_hard",
      "rest, wants to stop, slow down, or reports pain -> resting",
    ]);
    expect(decideStep.tags.decide_var).toBe("intent");

    // # outfit_request: expands $said$, carries its slot target and
    // # on_unresolved: clarification route.
    const requestStep = stepsWithTag(r, "outfit_request")[0];
    expect(requestStep, "a step should carry # outfit_request:").toBeDefined();
    expect(requestStep.tags.outfit_request).toBe("planks"); // $said$ expanded
    expect(requestStep.tags.outfit_request_for).toBe("coach");
    expect(requestStep.tags.on_unresolved).toBe("-> ending");

    // The four <slot>_request_* result VARs are auto-injected for every slot.
    for (const v of [
      "coach_request_outcome",
      "coach_request_outfit",
      "coach_request_label",
      "coach_request_reason",
    ]) {
      expect(r.engine.getVariable(v), v).not.toBeNull();
    }
  });
});
