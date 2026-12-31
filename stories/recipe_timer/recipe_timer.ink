// Recipe fixture: "Add a countdown the player must beat."
// Source of authoring-kit/docs/recipes/timed-challenge.md.
// Teaches: the passive gate (# timer: <length> -> target — the one knot shape
// that needs no -> DONE), racing a timer with a choice, the named form with
// # timer_fail:, ~ timer_cancel() on success, and # timer_scope:. Lengths are
// presets (short, very_short, …) so the player sets the pace in Settings.

/*
CHARACTERS:
  handler:
    description: A bomb-disposal handler talking the player through it.
    tags: calm, precise
*/

VAR _title = "Recipe: Timed Challenge"
VAR _agentic_ink_schema = "2.0"

-> briefing

=== briefing ===
# speaker: handler
# max_exchanges: 0
# beat: Tell the player the device arms in moments and they must act fast.
...
-> wire_room

// snippet: race_the_gate
=== wire_room ===
# timer: short -> too_late
The casing is open. The red wire waits.

+ [Cut the red wire] -> cut_wire
// end-snippet

// snippet: named_timer
=== cut_wire ===
# timer: defusal
# timer_duration: very_short
# timer_fail: -> too_late
# timer_scope: knot
# speaker: handler
# max_exchanges: 0
# beat: Talk them through the final cut, fast and steady.

+ [Snip] -> defused
// end-snippet

// snippet: cancel_on_success
=== defused ===
~ timer_cancel()
The device goes quiet.
-> END
// end-snippet

=== too_late ===
Light, then silence.
-> END
