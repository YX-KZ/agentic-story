// Recipe fixture: "Branch the story based on what the player types."
// Source of authoring-kit/docs/recipes/route-typed-input.md.
// Teaches: the parked capture hub (# input_var: + # after_exchanges: 1),
// the contentless # decide: router with per-option diverts, the explicit
// chat option looping back, and the fallback divert (failure safety only).
/*
CHARACTERS:
  innkeeper:
    description: An innkeeper fielding requests across the bar.
    tags: busy, good-humored
*/

VAR _title = "Recipe: Route Typed Input"
VAR _agentic_ink_schema = "2.0"
VAR said = ""

-> bar_hub

// snippet: parked_hub
=== bar_hub ===
# speaker: innkeeper
# max_exchanges: 12
# after_exchanges: 1 -> route_request
# show_choices: always
# input_var: said
# beat: Answer whatever the guest just said, then ask what they need.

+ [Just a room, please] -> book_room
// end-snippet

// snippet: decide_router
=== route_request ===
# decide: $said$
# option: room, asks for a room or a bed -> book_room
# option: meal, asks for food or drink -> serve_meal
# option: chat, asks a question, comments, jokes, or talks -> bar_hub
-> bar_hub
// end-snippet

=== book_room ===
# speaker: innkeeper
# max_exchanges: 0
# beat: Hand over the key to room three and point out the stairs.
...
-> END

=== serve_meal ===
# speaker: innkeeper
# max_exchanges: 0
# beat: Call the order to the kitchen and promise stew in five minutes.
...
-> END
