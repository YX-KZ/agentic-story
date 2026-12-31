// Recipe fixture: "Play a flashback or tutorial that characters must not
// remember." Source of authoring-kit/docs/recipes/flashback-without-memory.md.
// Teaches: # no_memory: (store AND recall off), # memory_store: off
// (recall alive, nothing stored), # memory_scope: story (recap stays
// inside this fiction). All three are sticky and clear on knot change.

/*
CHARACTERS:
  narrator_elder:
    description: An elder recounting the village's past.
    tags: solemn, wise
*/

VAR _title = "Recipe: Flashback Without Memory"
VAR _agentic_ink_schema = "2.0"

-> present_day

=== present_day ===
# speaker: narrator_elder
# max_exchanges: 0
# beat: Offer to show the visitor a vision of the old days.
...
-> flashback

// snippet: flashback
=== flashback ===
# no_memory: true
# speaker: narrator_elder
# max_exchanges: 0
# beat: Speak as your younger self on the night the village burned.
...
-> dream
// end-snippet

// snippet: dream_store_off
=== dream ===
# memory_store: off
# speaker: narrator_elder
# max_exchanges: 0
# beat: Drift through a dream that may draw on real memories but must leave no trace of itself.
...
-> recap
// end-snippet

// snippet: recap_story_scope
=== recap ===
# memory_scope: story
# speaker: narrator_elder
# max_exchanges: 0
# beat: Back in the present, recap what the vision showed — drawing only on this story's own events.
...
-> END
// end-snippet
