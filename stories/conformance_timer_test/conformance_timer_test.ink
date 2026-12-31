// 1.0 conformance fixture (timers & QTE config) — every future release keeps
// this story AND src/lib/conformance/timer.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the named-timer tag family (timer / timer_duration / timer_fail /
// timer_stop), the sticky appearance tags (style, visible, warning, urgency,
// position), and the sticky QTE config trio. The passive-gate form
// (# timer: N -> knot) is a StoryPlayer runtime behavior and is exercised by
// engine tests, not walkable headlessly.

VAR _title = "Conformance: Timers & QTE"
VAR _agentic_ink_schema = "1.0"

-> countdown

=== countdown ===
# timer: escape
# timer_duration: 20
# timer_fail: -> too_slow
# timer_style: bar
# timer_visible: true
# timer_warning: 5
# timer_urgency: heartbeat
# timer_position: bottom
# qte_attempts: 2
# qte_time_penalty: 3
# qte_fail_effect: shake
The countdown is configured and running.
* [Make it out] -> made_it

=== made_it ===
# timer_stop
You beat the clock.
Nothing is ticking now.
-> END

=== too_slow ===
The door slams shut.
Maybe next time.
-> END
