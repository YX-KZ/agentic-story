// 1.x conformance fixture (a `...` after a conversation beat) — added
// 2026-11-15 with Agentic Ink 1.13.
// ADDITIVE-FOREVER: every future release keeps this story AND
// src/lib/conformance/pauseConversation.test.ts green UNMODIFIED. Extend
// coverage by adding new fixtures, never by editing this one.
//
// Locks, at the ENGINE level (no LLM, no StoryPlayer):
// - a conversation beat's tags ride the `...` line that follows them — the
//   step the player turns into "talk first, Continue any time, tap when the
//   replies run out" (that behavior is proven by the mounted test
//   src/lib/components/pauseConversationPattern.test.ts);
// - # exchanges_aware: true is a per-beat boolean that rides with the beat;
// - a speak-once beat (# max_exchanges: 0) + `...` keeps its one-line tap;
// - the `...` is a stopping point: the walk only reaches what follows it
//   (the closing narration, the next scene) after it.

/*
CHARACTERS:
  vendor:
    description: A quick-talking street vendor for pause testing.
    tags: urban, conformance
*/

VAR _title = "Conformance: Pause After a Conversation"
VAR _agentic_ink_schema = "1.13"

VAR poem_score = 0

-> challenge

=== challenge ===
# speaker: vendor
# max_exchanges: 2
# exchanges_aware: true
# llm_scoring: true
# score_var: poem_score
# score_hints: +5 a real poem, +3 a decent attempt, 0 no attempt.
# beat: Challenge them to a poem. Tell them they get two tries.
...
The vendor lets the moment hang.
-> verdict

=== verdict ===
# speaker: vendor
# max_exchanges: 0
# beat: Give your verdict in one line.
...
The cart sizzles on.
-> END
