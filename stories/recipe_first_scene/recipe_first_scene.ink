// Recipe fixture: "Build a first conversation scene with a character."
// Source of the snippets in authoring-kit/docs/recipes/first-conversation-scene.md.
// Teaches: /* CHARACTERS: */, # speaker:, # beat:, # max_exchanges:, the ... pause.
// Gated like every story: compile + lint + strict audit + walk to END.

// snippet: characters
/*
CHARACTERS:
  guide:
    description: A warm museum guide who loves first-time visitors.
    tags: friendly, welcoming
*/
// end-snippet

VAR _title = "Recipe: First Conversation Scene"
VAR _agentic_ink_schema = "2.0"

-> entrance

// snippet: opening_scene
=== entrance ===
# speaker: guide
# max_exchanges: 0
# beat: Welcome the visitor warmly and point them toward the exhibit hall.
...
-> exhibit_hall
// end-snippet

// snippet: conversation_scene
=== exhibit_hall ===
# speaker: guide
# max_exchanges: 3
# show_choices: after_max
# beat: Chat about the exhibits and answer whatever the visitor asks.

+ [Head for the exit] -> farewell
// end-snippet

=== farewell ===
# speaker: guide
# max_exchanges: 0
# beat: Wish the visitor a good day.
...
-> END
