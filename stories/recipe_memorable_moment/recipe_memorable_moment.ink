// Recipe fixture: "Mark a big moment so characters bring it up in later
// sessions." Source of authoring-kit/docs/recipes/memorable-moment.md.
// Teaches: # memory_event: at climaxes, # memory_recall: event on return,
// the opt-in <slot>_memory_count VAR for structural branching.

/*
CHARACTERS:
  champion:
    description: A retired arena champion who trains newcomers.
    tags: proud, gruff
*/

VAR _title = "Recipe: Memorable Moment"
VAR _agentic_ink_schema = "2.0"
VAR champion_memory_count = 0
VAR trial_name = "the Trial of Embers"

-> arrival

// snippet: branch_on_history
=== arrival ===
{ champion_memory_count > 0: -> reunion }
-> first_meeting
// end-snippet

=== first_meeting ===
# speaker: champion
# max_exchanges: 0
# beat: Greet a newcomer to the arena and explain the trial ahead.
...
-> trial

// snippet: reunion
=== reunion ===
# speaker: champion
# memory_recall: event
# max_exchanges: 0
# beat: Bring up what you remember this fighter doing here before — make the memory the centerpiece and quote what you remember.
...
-> trial
// end-snippet

// snippet: stamp_the_moment
=== trial ===
# speaker: champion
# max_exchanges: 0
# memory_event: The player faced $trial_name$ and finished it standing.
# beat: Call the trial complete and salute the fighter.
...
-> END
// end-snippet
