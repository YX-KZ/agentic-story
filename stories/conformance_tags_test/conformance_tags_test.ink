// 1.0 conformance fixture (tag lifecycle) — every future release keeps this
// story AND src/lib/conformance/tagLifecycle.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: sticky tags persist within a knot and clear on knot change; per-beat
// tags appear once and clear on the next beat-set; the dynamic beat_<slot> /
// direction_<slot> / interjection_topics_<slot> families; $var$ expansion in
// prose tags.

/*
CHARACTERS:
  guide:
    description: A steady museum guide for lifecycle testing.
    tags: calm, conformance
*/

VAR _title = "Conformance: Tag Lifecycle"
VAR _agentic_ink_schema = "1.0"

VAR mood = "warm"

-> lifecycle_scene

=== lifecycle_scene ===
# room: guide
# speaker: guide
# type: conversation
# max_exchanges: 0
-> opening

= opening
# beat: Welcome the visitor in a $mood$ tone.
# beat_guide: Keep it under ten words.
# direction_guide: Speak plainly at all times.
# interjection_topics_guide: art, history
...
Sticky tags persist while per-beat tags clear.
...
-> clean_slate

=== clean_slate ===
A fresh knot starts with a clean sticky slate.
Nothing carries over from the previous scene.
-> END
