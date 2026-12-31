// Conformance fixture (decisions, Agentic Ink 1.3) — additive to the frozen
// suites. Locks the # decide: / # option: / # decide_var: classifier tag
// surface and the # outfit_request: / # outfit_request_for: / # on_unresolved:
// family with the auto-injected <slot>_request_* result VARs.
//
// PRE-1.0 REVISION (2026-07-28, explicitly approved pre-release): the
// overloaded `none` verdict/# on_none: route was replaced in place by
// `unresolved`/# on_unresolved:. Intent classification belongs to # decide:;
// outfit_request resolves an already-classified domain request. This revised
// fixture is now frozen with src/lib/conformance/decide.test.ts.
//
// NOTE: the walk is ENGINE-level (no LLM, no StoryPlayer), so it exercises tag
// PARSING, the # option: accumulator, $var$ expansion, and VAR injection — NOT
// the runtime routing/apply (StoryPlayer + the classifier, covered by unit
// tests). The # decide: knot is authored as a contentless logic knot ending in
// a fallback divert; with no classifier running, the walk follows that
// fallback (which is exactly the no-match safety net authors write).

/*
CHARACTERS:
  coach:
    description: A workout coach who adapts to what the player asks for.
    default: sarah
*/

VAR _title = "Conformance: Decisions"
VAR _agentic_ink_schema = "1.3"
VAR said = "planks"
VAR intent = ""

-> ask

=== ask ===
The coach waits for a request.
-> decide_next

// Contentless logic knot: tags + a fallback divert, no text. The classifier
// (StoryPlayer) would jump to a matched # option:'s target; the engine walk,
// with no classifier, follows the trailing fallback divert.
=== decide_next ===
# decide: $said$
# option: harder, wants more, another set, or to push -> too_hard
# option: rest, wants to stop, slow down, or reports pain -> resting
# decide_var: intent
-> unmatched

=== too_hard ===
Harder it is.
-> request_scene

=== resting ===
Take a breather.
-> request_scene

=== unmatched ===
The coach could not read the request — the authored no-match fallback.
-> request_scene

=== request_scene ===
# outfit_request: $said$
# outfit_request_for: coach
# on_unresolved: -> ending
The coach sizes up the request against the exercises on offer.
-> ending

=== ending ===
Session over.
-> END
