// Recipe fixture: "Make some characters not know who the player is."
// Source of the snippets in authoring-kit/docs/recipes/hide-player-identity.md.
// Teaches: _player_unknown (deny the settings sheet), _player_known
// (re-grant over a denial), flipping identity mid-story (the unmasking).

/*
CHARACTERS:
  stranger:
    description: A cloaked traveler who has never met the player.
    tags: wary, mysterious
*/

VAR _title = "Recipe: Hidden Identity"
VAR _agentic_ink_schema = "2.0"

// snippet: deny_the_sheet
VAR _player_unknown = "all"
VAR _player_known = ""
// end-snippet

-> meeting

// snippet: meet_as_strangers
=== meeting ===
# speaker: stranger
# max_exchanges: 2
# beat: Size up this person you have never seen before. Do not use any name for them — you do not know one.

+ [Lower your hood] -> unmasking
// end-snippet

// snippet: unmasking
=== unmasking ===
~ _player_known = "all"
-> recognition

=== recognition ===
# speaker: stranger
# max_exchanges: 0
# beat: You suddenly recognize who stands before you. React to knowing them after all.
...
-> END
// end-snippet
