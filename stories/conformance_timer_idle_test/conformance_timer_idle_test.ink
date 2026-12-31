// 1.2 conformance fixture (timer_idle — the silence clock) — every future
// release keeps this story AND src/lib/conformance/timerIdle.test.ts green
// UNMODIFIED. Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the `# timer_idle: N -> target` gate grammar (numeric seconds AND
// preset durations, bare-stitch and dotted targets), the tag surfacing on the
// step where it is authored, its per-beat clearing, and the sticky timer_*
// settings surface it shares with `# timer:` (timer_visible here). Runtime
// reset/freeze behavior is StoryPlayer state, locked by the mounted test
// src/lib/components/timerIdlePattern.test.ts — not by this headless walk
// (timers never fire here; the walk takes the natural diverts).

VAR _title = "Conformance: Idle Timer"
VAR _agentic_ink_schema = "1.2"

-> briefing

=== briefing ===
# timer_visible: false
# timer_idle: 20 -> moving_on
The host waits for questions.
-> lull

= lull
Nothing stirs.
-> moving_on

= moving_on
Time to move.
-> epilogue

=== epilogue ===
# timer_idle: short -> epilogue.done
The lights dim.
-> done

= done
Done.
-> END
