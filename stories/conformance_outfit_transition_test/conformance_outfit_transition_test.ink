// 1.0 conformance fixture (outfit transitions) — every future release keeps
// this story AND src/lib/conformance/outfitTransition.test.ts green
// UNMODIFIED. Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the # outfit_transition knot-level tag (bare + explicit-slot forms),
// the preprocessor-stamped # _transition_exit: companion tag (the knot's final
// unconditional divert), stickiness of both across stitches within the knot
// and their clearing on knot exit, and the auto-injected
// <slot>_outfit_has_transition VAR (declared, defaults false).
//
// The StoryPlayer play/skip behavior itself (auto-advance, random edge image,
// jump-to-exit) lives in the pure cores locked by the companion test:
// computeOutfitTransitionPlan / pickTransitionImage / findTransitionInto.

/*
CHARACTERS:
  shifter:
    description: A quick-change artist for outfit-transition testing.
    tags: fashion, conformance
*/

VAR _title = "Conformance: Outfit Transitions"
VAR _agentic_ink_schema = "1.0"

-> start

=== start ===
# speaker: shifter
Setting off toward the proving grounds.
-> armor_hit

// Bare-form transition knot: slot inferred from # speaker:. Carries stitches
// and a choice (branching narrative inside a played transition is legal).
// Its final line is the canonical exit the preprocessor stamps.
=== armor_hit ===
# speaker: shifter
# outfit_transition
The blow lands square on the chestplate.
+ [Shake it off] -> armor_hit.recover
+ [Stagger back] -> armor_hit.recover

= recover
Back upright, breathing hard.
-> explicit_form

// Explicit-slot form: works with no speaker in scope.
=== explicit_form ===
# outfit_transition: shifter
Another impact rings out.
-> aftermath

// Terminal knot carries >=2 content lines before -> END
// (sticky tags would otherwise leak onto a single-line terminal knot).
=== aftermath ===
No transition tag in scope here — the knot change cleared it.
The proving grounds fall quiet.
-> END
