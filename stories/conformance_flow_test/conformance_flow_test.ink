// 1.0 conformance fixture (flow & beats) — every future release keeps this
// story AND src/lib/conformance/flow.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: goal / goal_choice / after_exchanges / input_var per-beat grammar,
// show_choices + input enums, monologue type with max_statements, and the
// choice-driven walkability of a beat scene without any LLM.
//
// PRE-2.0 REVISION (2026-11-15, explicitly approved by the owner): the `...`
// between the `= ask` conversation beat and its choices was removed in place.
// In play it made the beat speak once with no input, so every conversation
// tag this fixture locks was dead; under Agentic Ink 1.13 it would hide the
// buttons for the whole conversation (lint conversation-pause-before-choices).
// The locked surface is unchanged and src/lib/conformance/flow.test.ts passes
// UNMODIFIED. This revised fixture is now frozen with it.

/*
CHARACTERS:
  guide:
    description: A persuasive tour guide for flow testing.
    tags: persuasive, conformance
*/

VAR _title = "Conformance: Flow & Beats"
VAR _agentic_ink_schema = "1.0"

VAR entered_code = 0

-> negotiation

=== negotiation ===
# speaker: guide
# show_choices: after_max
# input: open
-> ask

= ask
# max_exchanges: 2
# goal: The visitor agrees to see the vault.
# goal_choice: [Agree to see the vault]
# after_exchanges: 2 -> vault
# input_var: entered_code
# beat: Convince the visitor to see the vault.
* [Agree to see the vault] -> vault
* [Refuse politely] -> vault

=== vault ===
# speaker: guide
# type: monologue
# max_statements: 2
-> vault_intro

= vault_intro
# beat: Describe the vault in two short statements.
...
-> farewell

=== farewell ===
The tour ends at the vault door.
Come back tomorrow for the east wing.
-> END
