// 1.4 conformance fixture (string STORY_STATs) — every future release keeps
// this story AND src/lib/conformance/stringStat.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: quoted-default STORY_STAT declaration (text kind), coexistence with
// numeric stats in one story, ~ STORY_STAT.set with a string literal,
// {STORY_STAT.x} prose interpolation, $STORY_STAT.x$ beat-tag expansion, and
// the clearing idiom ~ STORY_STAT.set("name", "").

/*
CHARACTERS:
  keeper:
    description: A quiet archivist for string-stat testing.
    tags: archivist, conformance
*/

VAR _title = "Conformance: String Story Stats"
VAR _agentic_ink_schema = "1.4"

STORY_STAT greatest_fear = ""
STORY_STAT runs = 0

-> fear_scene

=== fear_scene ===
# speaker: keeper
# max_exchanges: 0
-> record

= record
{ STORY_STAT.greatest_fear == "": The fear slot starts empty. }
~ STORY_STAT.set("greatest_fear", "the dark")
~ STORY_STAT.increment("runs")
Recorded fear: {STORY_STAT.greatest_fear}.
...
-> speak

= speak
# beat: The visitor fears $STORY_STAT.greatest_fear$ — name it back to them once, gently.
...
-> cleared

=== cleared ===
~ STORY_STAT.set("greatest_fear", "")
{ STORY_STAT.greatest_fear == "": Cleared. }
String stat conformance complete.
-> END
