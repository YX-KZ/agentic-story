// 1.x conformance fixture (player identity denial) — every future release
// keeps this story AND its test in playerIdentity.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the `_player_unknown` denial VAR (added after the sheet became
// known-by-default) — declarable without reserved-prefix warnings, settable
// and CLEARABLE with plain logic (the mid-story unmasking), readable back by
// the engine, and never broadcast into the story-variable map.

/*
CHARACTERS:
  guide:
    description: A station guide for identity testing.
    tags: quiet, conformance
*/

VAR _title = "Conformance: Player Unknown"
VAR _agentic_ink_schema = "1.0"

VAR _player_unknown = ""
VAR _player_known = ""

-> masked

=== masked ===
~ _player_unknown = "all"
~ _player_known = "guide"
The stranger keeps their hood up; only the guide's eyes show recognition.
-> unmasking

=== unmasking ===
~ _player_unknown = ""
The hood comes down, and the room knows them at once.
The story is over for tonight.
-> END
