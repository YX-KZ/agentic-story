// Conformance fixture (HUD cooldowns + multi-id enable/disable, Agentic Ink
// 1.17) — additive to the frozen suites; conformance_hud_test is untouched.
// Locks the tag surface: # hud_cooldown: id, seconds [, message] (one and
// several per beat, the message keeping its commas and its [time] token) and
// # hud_disable: / # hud_enable: taking one id, a comma list, or several
// tags in one beat.
//
// Every future release keeps this story AND
// src/lib/conformance/hudCooldown.test.ts green UNMODIFIED. Extend coverage
// by adding new fixtures, never by editing this one.
//
// NOTE: the walk is ENGINE-level (no StoryPlayer), so it locks tag parsing
// and accumulation only. The clock itself — start on a successful press,
// refusal text, pause, save/restore, the one gate every input goes through —
// is covered by the hudRegistry / hudActionBarInput / saveRoundTrip unit tests.

VAR _title = "Conformance: HUD Cooldowns"
VAR _agentic_ink_schema = "1.17"

-> bridge

=== bridge ===
# hud_action: flip, Flip a coin, flip_action
# hud_action: scan, Scan, scan_action
# hud_action: hail, Hail, hail_action
# hud_cooldown: flip, 5
# hud_cooldown: scan, 2.5, Scanner cooling, back in [time]s
Three buttons sit on the HUD, two of them on a cooldown.
...
# hud_disable: flip, scan
Two buttons go dark in one tag.
...
# hud_enable: flip
# hud_enable: scan
Two tags bring them back.
...
# hud_disable: hail
One id still works the old way.
...
-> wrap_up

=== flip_action ===
~ hud_route("wrap_up")
-> DONE

=== scan_action ===
~ hud_route("wrap_up")
-> DONE

=== hail_action ===
~ hud_route("wrap_up")
-> DONE

=== wrap_up ===
# hud_clear: true
The console powers down.
-> END
