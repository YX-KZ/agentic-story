// 1.0 conformance fixture (timer scope) — every future release keeps this
// story AND src/lib/conformance/timerScope.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the sticky # timer_scope: tag (enum stitch — knot — story), its
// per-knot sticky lifecycle (carries within the knot, cleared on knot
// change, overridable mid-knot), and coexistence with the named-timer tag
// family. The runtime auto-cancel behavior (leaving a knot silently retires
// knot/stitch-scoped timers) is StoryPlayer/TimerManager territory and is
// locked by src/lib/timer.test.ts, not walkable headlessly.

VAR _title = "Conformance: Timer Scope"
VAR _agentic_ink_schema = "1.0"

-> bomb_room

=== bomb_room ===
# timer_scope: story
# timer: bomb
# timer_duration: 60
# timer_fail: -> boom
This bomb keeps ticking after you leave the room.
* [Run for the hallway] -> hallway

=== hallway ===
# timer: idle
# timer_duration: 10
# timer_fail: -> hallway_flavor
The hallway timer is knot-scoped by default — no tag needed.
* [Slip into the side room] -> stitch_room

=== stitch_room ===
-> first

= first
# timer_scope: stitch
# timer: glance
# timer_duration: 5
Only this stitch owns the glance timer.
* [Move deeper] -> second

= second
# timer_scope: knot
The scope is overridable mid-knot: back to knot scope here.
* [Head for the exit] -> finale

=== finale ===
No scope tag here — the sticky cleared on the knot change.
The exit door closes behind you.
-> END

=== boom ===
The bomb went off.
-> END

=== hallway_flavor ===
You lingered in the hallway.
-> END
