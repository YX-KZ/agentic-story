// 1.x conformance fixture (conversation goals: # on_reply: decide) — added
// 2026-11-16 with Agentic Ink 1.15.
// ADDITIVE-FOREVER: every future release keeps this story AND
// src/lib/conformance/onReply.test.ts green UNMODIFIED. Extend coverage by
// adding new fixtures, never by editing this one.
//
// Locks, at the ENGINE level (no LLM, no StoryPlayer):
// - # on_reply: decide is a per-beat tag that rides with its conversation
//   beat, next to the # option: lines it classifies against;
// - a goal's stitch, entered as its own step, delivers ITS tags (# stat:,
//   # beat:) on a step of their own even though it is tags-only and diverts
//   to a sibling stitch — they never merge into the conversation's beat;
// - diverting back re-reads the conversation beat, with # on_reply: and the
//   # option: lines again (and any $var$ the stitch changed, expanded);
// - a stitch that returns without tags (the visit-count guard) lands
//   straight back on the conversation beat.
//
// The PLAY behavior (a typed line is classified, the stitch answers, the
// conversation resumes with its reply count) is the mounted interaction
// proof: src/lib/components/replyGoalsPattern.test.ts.

/*
CHARACTERS:
  vendor:
    description: A shopkeeper behind the counter, for conversation-goal testing.
    tags: urban, conformance
*/

VAR _title = "Conformance: Conversation Goals"
VAR _agentic_ink_schema = "1.15"

VAR shop_notes = "nothing yet"

-> counter

=== counter ===
-> chat

= chat
# speaker: vendor
# type: conversation
# max_exchanges: 5
# on_reply: decide
# option: buy, says they want to buy something -> shop
# option: praise, says something nice about the store -> praised
# option: drinks, asks about the drinks -> about_drinks
# beat: Make small talk across the counter. What you know: $shop_notes$.

+ [I want to buy something] -> shop

= praised
{ praised > 1: -> chat }
# stat: vendor, standing, +5
# speaker: vendor
# max_exchanges: 0
# beat: A compliment. Show a little pride.
-> chat

= about_drinks
~ shop_notes = "cola is 3 dollars, ginger beer is homemade"
# speaker: vendor
# max_exchanges: 0
# beat: They asked about the drinks. Answer from what you know: $shop_notes$.
-> chat

=== shop ===
The vendor rings you up.
-> END
