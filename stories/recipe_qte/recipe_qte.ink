// Recipe fixture: "Add press-the-button quick-time events."
// Source of authoring-kit/docs/recipes/quick-time-events.md.
// Teaches: ~ qte_prompt() / ~ qte_mash(), the qte_success result VAR,
// # qte_attempts:, and the bare-stitch-name rule for fail targets
// (never "-> name" inside a string argument).

/*
CHARACTERS:
  duelist:
    description: A duelist testing the player's reflexes.
    tags: sharp, taunting
*/

VAR _title = "Recipe: Quick-Time Events"
VAR _agentic_ink_schema = "2.0"

-> salute

=== salute ===
# speaker: duelist
# max_exchanges: 0
# beat: Salute the challenger and warn them to keep their eyes open.
...
-> first_pass

// snippet: qte_prompt
=== first_pass ===
# qte_attempts: 2
The duelist lunges without warning.
~ qte_prompt("dodge", 3, "hit_taken")
-> riposte
// end-snippet

// snippet: qte_result
=== riposte ===
{ qte_success:
    -> clean_dodge
}
-> hit_taken
// end-snippet

=== clean_dodge ===
# speaker: duelist
# max_exchanges: 0
# beat: Acknowledge the clean dodge with grudging respect.
...
-> grapple

=== hit_taken ===
# speaker: duelist
# max_exchanges: 0
# beat: Score the touch and invite them to pay closer attention.
...
-> grapple

// snippet: qte_mash
=== grapple ===
You lock arms — force the blade aside!
~ qte_mash("push", 10, 5, "thrown_down")
-> broke_free

=== broke_free ===
You shove the duelist back a full step.
-> bout_end

=== thrown_down ===
Your boots leave the ground; the sand greets you.
-> bout_end
// end-snippet

=== bout_end ===
# speaker: duelist
# max_exchanges: 0
# beat: Call the bout and offer a rematch some other day.
...
-> END
