// 1.1 conformance fixture (screen effects) — every future release keeps this
// story AND src/lib/conformance/screenEffects.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the screen_shake(intensity, duration_ms) and
// screen_flash(color, duration_ms) framework externals being auto-injected
// (no EXTERNAL boilerplate) with positional, fixed-arity signatures and
// millisecond durations. Both are one-shot and fire-and-forget — the story
// continues immediately.

VAR _title = "Conformance: Screen Effects"
VAR _agentic_ink_schema = "1.1"

-> quake

=== quake ===
The ground trembles underfoot.
~ screen_shake(0.8, 500)
A crack splits the plaza tiles.
-> lightning

=== lightning ===
~ screen_flash("white", 120)
Thunder answers the flash.
The storm rolls on toward the hills.
-> END
