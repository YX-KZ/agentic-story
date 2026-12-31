// BPM / Metronome Test Suite
// Tests: live BPM entry via dialogue_text(), grid-aligned tempo changes,
// stop/restart behavior, beat continuity across knot changes, and a
// HUD-routed reset room that is reachable from anywhere and returns you
// to wherever you were.
//
// No characters on purpose — every room is static prose (no beats, no LLM),
// so menus loop tap-free.
//
// Run with: pnpm tauri dev, select this story

VAR _title = "BPM Test Suite"
VAR _agentic_ink_schema = "2.0"
VAR _description = "Interactive metronome playground: type a BPM, test stop/start, walk knots, HUD reset room"
VAR _direction = "Static test prose only. No characters."

// --- EXTERNAL FUNCTIONS ---

// --- STATE ---
// Where the HUD reset room should send the player back to.
// Every main room stamps this on entry; reset_room reads it to return.
VAR came_from = "hub"
VAR entered_bpm = ""

-> intro

// =============================================
// HUD ACTION KNOT (runs as an interrupt, routes to the reset room)
// =============================================

=== reset_room_action ===
~ hud_route("reset_room")
-> DONE

// =============================================
// STORY
// =============================================

=== intro ===
// scene: BPM Test Suite
Welcome to the BPM Test Suite.

This story exercises the metronome: type any BPM and hear the tempo change land on the beat grid (never instantly), stop and restart it, and walk across knots to confirm the beat never hiccups on scene changes.

A "Reset Room" button stays in the HUD sidebar at all times — it jumps to a room that sets the tempo back to 60 BPM, then returns you to wherever you were.

* [Start the metronome at 120 BPM] -> ignition

=== ignition ===
# metronome_bpm: 120
# metronome_sound: click
The metronome is now running at 120 BPM — two clicks per second, accented on the downbeat.

If it was already running when you entered this room, the tag re-fires as a tempo change and lands on the beat grid. If it was stopped, this is a fresh start — the first beat fires immediately by design.

+ [To the test hub] -> hub

=== hub ===
# hud_action: reset60, Reset Room (60 BPM), reset_room_action
~ came_from = "hub"
{ hub == 1:
    This is the test hub. The "Reset Room (60 BPM)" button in the HUD sidebar works from every room in this story — try it mid-test and use its Back option to return here.
- else:
    Back at the hub (visit {hub}). The beat should have carried over the knot change without a hiccup.
}
-> menu

= menu
+ [BPM entry room — type a tempo] -> bpm_entry
+ [Stop and start lab] -> stop_lab
+ [Knot walk — rooms A, B, C] -> walk_a
+ [Restart room — back to 120 BPM] -> ignition
+ [End the test] -> finale

=== bpm_entry ===
~ came_from = "bpm_entry"
{ bpm_entry == 1:
    The BPM entry room. Type any tempo from 1 to 1000 and press Enter — the change waits for the next on-grid beat, so it should never feel like the metronome stumbles. Invalid input is ignored and logged to the Transparency Pane (Ctrl+D). Note: entry here only changes a RUNNING metronome — if you stopped it in the lab, restart it first, or use the HUD reset room, which starts a stopped metronome too.
- else:
    Back in the BPM entry room.
}
-> entry_menu

= entry_menu
+ [Type a BPM]
    ~ entered_bpm = dialogue_text("Enter a BPM (1-1000) and press Enter")
    { entered_bpm == "":
        No input — tempo unchanged.
    - else:
        ~ metronome_set_bpm(entered_bpm)
        You entered: {entered_bpm}. A valid number takes effect on the next grid beat.
    }
    -> entry_menu
+ [Quick set — 60]
    ~ metronome_set_bpm(60)
    Set to 60 BPM, on the grid.
    -> entry_menu
+ [Quick set — 180]
    ~ metronome_set_bpm(180)
    Set to 180 BPM, on the grid.
    -> entry_menu
+ [Back to hub] -> hub

=== stop_lab ===
~ came_from = "stop_lab"
{ stop_lab == 1:
    The stop and start lab. There is no pause on the metronome — stop kills it, and a restart begins a fresh grid with an immediate downbeat. Listen for the difference between a grid-aligned tempo change and a cold restart.
- else:
    Back in the stop and start lab.
}
-> controls

= controls
+ [Stop the metronome]
    ~ metronome_stop()
    Stopped. Silence.
    -> controls
+ [Start at 120 BPM]
    # metronome_bpm: 120
    If it was stopped, that was a cold restart — immediate downbeat. If it was running, the tempo just slid to 120 on the grid.
    -> controls
+ [Start at 60 BPM]
    # metronome_bpm: 60
    Now at 60 BPM — one beat per second.
    -> controls
+ [Back to hub] -> hub

// =============================================
// KNOT WALK — beat continuity across scene changes
// =============================================

=== walk_a ===
~ came_from = "walk_a"
Room A (visit {walk_a}). The metronome is framework-level — crossing knots must not reset, skip, or double a beat. Keep listening as you walk.

+ [Onward to Room B] -> walk_b
+ [Back to hub] -> hub

=== walk_b ===
~ came_from = "walk_b"
Room B (visit {walk_b}). Still steady? Try opening the HUD Reset Room from here — it should bring you back to this exact room.

+ [Onward to Room C] -> walk_c
+ [Back to Room A] -> walk_a

=== walk_c ===
~ came_from = "walk_c"
Room C (visit {walk_c}). End of the walk. The beat should have survived every transition.

+ [Back to Room B] -> walk_b
+ [Back to hub] -> hub

// =============================================
// RESET ROOM — reached only via the HUD sidebar button
// =============================================

=== reset_room ===
// The tag, not the function: # metronome_bpm: grid-changes a running
// metronome AND cold-starts a stopped one. metronome_set_bpm() only
// adjusts running metronomes — as a reset button it must handle both.
# metronome_bpm: 60
The reset room. Tempo set to 60 BPM — grid-aligned if it was running, cold start with an immediate downbeat if it was stopped.

+ [Back to where I was]
    { came_from == "bpm_entry": -> bpm_entry }
    { came_from == "stop_lab": -> stop_lab }
    { came_from == "walk_a": -> walk_a }
    { came_from == "walk_b": -> walk_b }
    { came_from == "walk_c": -> walk_c }
    -> hub

=== finale ===
~ metronome_stop()
Metronome stopped. Test complete.

Checklist of what you should have observed: typed BPM changes landing on the grid, never instantly — stop then cold restart with an immediate downbeat — steady beats across every knot change — the HUD reset room available everywhere and returning you to the room you left.

+ [Run it again] -> ignition
+ [End] -> END
