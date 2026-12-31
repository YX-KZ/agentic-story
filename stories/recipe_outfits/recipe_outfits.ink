// Recipe fixture: "Give a character outfits and switch between them."
// Source of authoring-kit/docs/recipes/outfits-and-transitions.md.
// Teaches: # outfit: (search value, plus reserved `default` / `none`),
// # outfit_series: stages, the # outfit_transition knot contract
// (auto-advance +1, plain final divert = skip exit, presentation-only),
// and a # theme: switch riding the mood change.
// Outfit folders/series live in the character TOML — the story stays
// portable: characters with the media play it, characters without skip.

// snippet: cast_requirements
/*
CHARACTERS:
  performer:
    description: A quick-change stage performer.
    tags: theatrical, precise
    cast: player
    requires: staged_outfit, transitions
*/
// end-snippet

/*
THEMES:
  midnight:
    text_box_background: 0a0a14
    font_color: d8d4e8
    background_color: 050510
*/

VAR _title = "Recipe: Outfits and Transitions"
VAR _agentic_ink_schema = "2.0"

-> dressing_room

// snippet: wear_an_outfit
=== dressing_room ===
# speaker: performer
# outfit: velvet stage costume
# max_exchanges: 0
# beat: Check the mirror and declare yourself ready for the first act.
...
-> act_one
// end-snippet

=== act_one ===
# speaker: performer
# max_exchanges: 0
# beat: Open the act with a flourish for the crowd.
...
-> quick_change

// snippet: transition_knot
=== quick_change ===
# speaker: performer
# outfit_transition
# max_exchanges: 0
# beat: Spin through the quick-change — react to the costume swap mid-motion.
...
-> act_two
// end-snippet

// snippet: theme_switch
=== act_two ===
# speaker: performer
# theme: midnight
# max_exchanges: 0
# beat: Play the darker second act to the hushed room.
...
-> curtain
// end-snippet

// snippet: unwear
=== curtain ===
# speaker: performer
# outfit: none
# max_exchanges: 0
# beat: Take the bow in plain clothes as the house lights rise.
...
-> END
// end-snippet
