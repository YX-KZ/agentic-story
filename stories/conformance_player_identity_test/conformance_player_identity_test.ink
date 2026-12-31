// 1.x conformance fixture (player identity VARs) — every future release keeps
// this story AND src/lib/conformance/playerIdentity.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the four reserved _player_* identity VARs — declarable without
// reserved-prefix warnings, settable with plain logic, readable back by the
// engine (the identity prompt section's source of truth), expandable in
// prose like any VAR, and never broadcast into the story-variable map.

/*
CHARACTERS:
  guide:
    description: A station guide for identity testing.
    tags: quiet, conformance
*/

VAR _title = "Conformance: Player Identity"
VAR _agentic_ink_schema = "1.0"

VAR _player_name = ""
VAR _player_pronouns = ""
VAR _player_persona = ""
VAR _player_known = ""

-> intake

=== intake ===
The station terminal blinks, waiting for a registration.
~ _player_name = "Star-Captain Nova"
~ _player_pronouns = "she/her"
~ _player_persona = "a decorated void-fleet captain"
~ _player_known = "guide"
Registration acknowledged: {_player_name} may proceed.
-> concourse

=== concourse ===
# speaker: guide
The guide waves the captain through without asking a name.
The story is over for tonight.
-> END
