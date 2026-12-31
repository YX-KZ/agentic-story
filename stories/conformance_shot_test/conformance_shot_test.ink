// Conformance fixture (shots, Agentic Ink 1.3) — additive to the frozen
// suites. Locks the # shot: tag surface: per-beat lifecycle (present on its
// own step, cleared on the next), $var$ expansion in the hint, and the bare
// (auto) form.
//
// Every future release keeps this story AND src/lib/conformance/shot.test.ts
// green UNMODIFIED. Extend coverage by adding new fixtures, never by editing
// this one.
//
// NOTE: the walk is ENGINE-level (no LLM, no StoryPlayer, no media), so it
// locks tag parsing only — the caption match, outfit-folder scoping, and the
// deferred match-the-generated-line behavior are covered by shotSelector unit
// tests.

/*
CHARACTERS:
  coach:
    description: A workout coach whose images track the moment.
    default: sarah
*/

VAR _title = "Conformance: Shots"
VAR _agentic_ink_schema = "1.3"
VAR mood = "straining"

-> workout

=== workout ===
# speaker: coach
# shot: $mood$, gritted teeth, final reps
The coach grinds through the last set.
...
No shot directive rides this middle step.
...
# shot:
The bare form asks for an automatic match of the moment.
-> ending

=== ending ===
Done.
-> END
