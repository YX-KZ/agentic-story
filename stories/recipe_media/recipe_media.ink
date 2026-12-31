// Recipe fixture: "Show the right image for each moment of the scene."
// Source of authoring-kit/docs/recipes/right-image-for-the-moment.md.
// Teaches: # media: (filename = exact, description = semantic search),
// # media_from: (scope to a folder), # media_persistent: (set BEFORE the
// knot change), and # shot: (moment matching).

/*
CHARACTERS:
  ranger:
    description: A ranger guiding the player through the high passes.
    tags: weathered, observant
*/

VAR _title = "Recipe: Right Image for the Moment"
VAR _agentic_ink_schema = "2.0"

-> trailhead

// snippet: describe_or_name
=== trailhead ===
# media: a mountain trail at dawn
# speaker: ranger
# max_exchanges: 0
# beat: Point up the trail and set the pace for the climb.
...
-> ridge
// end-snippet

// snippet: scoped_search
=== ridge ===
# media_from: vistas
# media: wind over a knife-edge ridge
The ridge drops away on both sides.
...
-> storm_shelter
// end-snippet

// snippet: persistent_backdrop
=== storm_shelter ===
# media_persistent: true
# media: a stone shelter in driving rain
# speaker: ranger
# max_exchanges: 0
# beat: Wave the player inside out of the rain.
...
-> fireside

=== fireside ===
The rain still streaks the one window while the fire catches.
...
-> morning
// end-snippet

// snippet: shot_matching
=== morning ===
# media_persistent: false
# speaker: ranger
# max_exchanges: 0
# shot: relieved, first light after the storm
# beat: Step outside into the clear morning and take stock.
...
-> END
// end-snippet
