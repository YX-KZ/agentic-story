// Recipe fixture: "Build a hub menu the player can return to."
// Source of authoring-kit/docs/recipes/revisitable-hub.md.
// Teaches: static prose hubs (NO beat — each loop would cost a tap and a
// generation), + choices for revisitable exits,
// * choices for one-time explorations, and the once-only-choice-loop trap.

/*
CHARACTERS:
  curator:
    description: The curator of a small curiosity shop.
    tags: quiet, watchful
*/

VAR _title = "Recipe: Revisitable Hub"
VAR _agentic_ink_schema = "2.0"

-> shop_floor

// snippet: static_hub
=== shop_floor ===
The shop floor is crowded with shelves. The curator nods from the counter.

* [Examine the clockwork bird] -> clockwork_bird
* [Peer into the tide jar] -> tide_jar
+ [Leave the shop] -> street
// end-snippet

// snippet: one_time_room
=== clockwork_bird ===
The bird ticks once in your palm, then stills forever.
-> shop_floor
// end-snippet

=== tide_jar ===
The jar holds a miniature sea, complete with weather.
-> shop_floor

=== street ===
The bell above the door rings you out into the evening.
-> END
