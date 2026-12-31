// 1.12 conformance fixture (# gap: presets) — every future release keeps this
// story AND src/lib/conformance/gapPreset.test.ts green UNMODIFIED. Extend
// coverage by adding new fixtures, never by editing this one or the frozen
// conformance_monologue_plan_test.
//
// Locks: # gap: accepts a duration preset name (the player's Settings →
// Timers range, a fresh draw per wait) alongside plain seconds; a preset may
// carry the trailing `locked`; # gap: stays knot-sticky and clears on knot
// change; a mark's [hold: N] stays plain seconds.

VAR _title = "Conformance: Gap Presets"
VAR _agentic_ink_schema = "1.12"

-> preset_speech

=== preset_speech ===
# speaker: narrator
# type: monologue
# gap: very_short
-> outline

= outline
# beat: Three quick observations.
# mark: The door
# mark: The window [hold: 2]
# mark: "The clock is wrong."
...
-> locked_preset

=== locked_preset ===
# speaker: narrator
# type: monologue
# gap: short locked
-> outline

= outline
# beat: Two slower observations.
# mark: The ledger
# mark: The safe
...
-> plain_scene

=== plain_scene ===
The gap does not follow you here.
-> END
