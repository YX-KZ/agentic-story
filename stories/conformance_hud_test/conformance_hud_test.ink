// 1.0 conformance fixture (HUD actions) — every future release keeps this
// story AND src/lib/conformance/hud.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: hud_action declaration (id, Label, knot_name) with multi-declaration
// accumulation into _hud_actions, hud_uses, hud_output enum, hud_disable /
// hud_enable by id, hud_clear, and the sandboxed action-knot shape
// (logic + hud_route() + -> DONE).

VAR _title = "Conformance: HUD Actions"
VAR _agentic_ink_schema = "1.0"

-> bridge_deck

=== bridge_deck ===
# hud_action: scan, Scan Area, scan_action
# hud_action: hail, Hail Ship, hail_action
# hud_uses: scan, 2
# hud_output: toast
Two actions sit on the HUD.
...
# hud_disable: hail
The hail channel jams.
...
# hud_enable: hail
It clears again.
...
-> wrap_up

=== scan_action ===
~ hud_route("wrap_up")
-> DONE

=== hail_action ===
~ hud_route("wrap_up")
-> DONE

=== wrap_up ===
# hud_clear: true
The console powers down.
All HUD state is released.
-> END
