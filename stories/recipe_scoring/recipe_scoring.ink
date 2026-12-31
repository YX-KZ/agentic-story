// Recipe fixture: "Score how well the player persuades a character."
// Source of authoring-kit/docs/recipes/llm-scored-persuasion.md.
// Teaches: # llm_scoring: (runs ONCE at conversation end), # score_hints:,
// # score_var: + # score_range:, # standing_target:. The result knot reads
// the score AFTER the conversation ends — never in the same knot.

/*
CHARACTERS:
  gatekeeper:
    description: A gatekeeper who respects honesty and preparation.
    tags: stern, fair
*/

VAR _title = "Recipe: LLM-Scored Persuasion"
VAR _agentic_ink_schema = "2.0"
VAR persuasion_score = 0

-> gate

// snippet: scored_conversation
=== gate ===
# speaker: gatekeeper
# max_exchanges: 4
# after_exchanges: 4 -> verdict
# show_choices: always
# llm_scoring: true
# score_hints: Reward honesty, specific reasons for entry, and respect. Penalize threats and bluster.
# score_var: persuasion_score
# score_range: 0-10
# standing_target: gatekeeper
# beat: Challenge the traveler to explain why the gate should open for them.

+ [Give up and camp outside] -> camp
// end-snippet

// snippet: read_the_score
=== verdict ===
{ persuasion_score >= 6:
    -> gate_opens
}
-> gate_stays_shut
// end-snippet

=== gate_opens ===
# speaker: gatekeeper
# max_exchanges: 0
# beat: Grudgingly admit they made their case, and open the gate.
...
-> END

=== gate_stays_shut ===
# speaker: gatekeeper
# max_exchanges: 0
# beat: Tell them the gate stays shut tonight — and what a better argument would have sounded like.
...
-> END

=== camp ===
You unroll your bedding within sight of the wall.
-> END
