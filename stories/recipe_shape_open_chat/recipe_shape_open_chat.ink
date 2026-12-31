// Recipe fixture: "Sketch an open-ended chat before writing dialogue."
// Source of authoring-kit/docs/recipes/shape-open-chat.md.
// Teaches: the structure pass for an open chat — one chat knot the player
// keeps returning to, topic knots that loop back to it, a + exit that is
// always there, and a farewell. STUB: placeholder prose, no # beat: yet.
// Finished example of this shape: stories/_debrief/.

/*
CHARACTERS:
  guest:
    description: The character the player is talking to.
*/

VAR _title = "Recipe: Open Chat Structure"
VAR _agentic_ink_schema = "2.0"

-> chat

// snippet: chat_hub
=== chat ===
STUB: chat — open conversation. Later this becomes a beat with max_exchanges: infinite so the player can type anything.
* [Go to: topic_past] -> topic_past
* [Go to: topic_opinion] -> topic_opinion
+ [Go to: farewell] -> farewell
// end-snippet

// snippet: topics
=== topic_past ===
STUB: topic_past — the player asks what the character remembers. Back to the chat.
-> chat

=== topic_opinion ===
STUB: topic_opinion — the player asks what the character thinks of them. Back to the chat.
-> chat

=== farewell ===
STUB: farewell — the character says goodbye.
-> END
// end-snippet
