// Conformance fixture (per-line reaction picks, Agentic Ink 1.16) — additive
// to the frozen suites. Locks the # media_per_line: tag surface — sticky for
// its knot (present on every step of the knot, gone in the next knot) — and
// the built # media_count: search option riding the # media: beat.
//
// Every future release keeps this story AND
// src/lib/conformance/mediaPerLine.test.ts green UNMODIFIED. Extend coverage
// by adding new fixtures, never by editing this one.
//
// NOTE: the walk is ENGINE-level (no LLM, StoryPlayer or media), so it locks
// tag parsing only — the reaction query (expression + private thought), the
// pool choice (search playlist vs the speaker's folder), CLIP-only pool mode
// (no ranker call) and the stale-pick epoch guard are covered by the
// mediaPlanner / mediaController / conversationReply unit tests.

/*
CHARACTERS:
  guest:
    description: A character whose portrait tracks each line they speak.
    default: sarah
*/

VAR _title = "Conformance: Media Per Line"
VAR _agentic_ink_schema = "1.16"

-> talk

=== talk ===
# speaker: guest
# media: waist-up shot of the character looking at the camera
# media_count: 12
# media_per_line: true
# max_exchanges: 0
# beat: Greet the player in one line.
...
The second step still carries the per-line flag.
...
-> quiet

=== quiet ===
The next knot starts clean — no per-line picks here.
-> END
