// Conformance fixture (CHARACTERS-block casting keys) — every future release
// keeps this story AND src/lib/conformance/castIntent.test.ts green
// UNMODIFIED. Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the launcher casting keys on a slot — cast: story|player,
// secret: true|false, requires: outfit|staged_outfit|transitions (each
// implies the lower levels), min_stages: N (N >= 2 implies staged_outfit) —
// and the story-level VAR _secret_cast. They steer the launcher only: the
// story compiles and plays identically with or without them.

/*
CHARACTERS:
  warden:
    description: The warden who runs the block. Terse, precise, unhurried.
    cast: story
    secret: true
  inmate:
    description: A fellow prisoner. Anyone at all.
    cast: player
    requires: staged_outfit
    min_stages: 3
  visitor:
    description: A visitor passing through.
    requires: transitions
*/

VAR _title = "Conformance: Cast Intent"
VAR _agentic_ink_schema = "1.0"
VAR _secret_cast = true

-> yard

=== yard ===
The yard is quiet under the floodlights.
A bell rings somewhere inside.
...
-> lights_out

=== lights_out ===
The block goes dark.
-> END
