// THE INK GALLERY — wings/hud.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 7c: HUD ROOM - Buttons That Stay or Leave
// Features: # hud_action (an action knot, and the direct -> knot form),
//           -> DONE at the end of an action knot, ~ hud_route(),
//           # hud_clear on every way out
//
// A HUD button sits at the edge of the screen and can be pressed in any
// scene until it is removed. There are TWO KINDS:
//
//   # hud_action: id, Label, action_knot
//       Runs a SANDBOXED action knot. On a press the app:
//         1. saves the story's position,
//         2. jumps to the action knot and runs it,
//         3. puts the position back. VAR changes the knot made are KEPT,
//         4. shows the knot's text as a toast (or in the text box, with
//            # hud_output: inline on the scene).
//       Tags inside an action knot are ignored, except # sfx:.
//
//   # hud_action: id, Label, -> knot
//       DIRECT. No sandbox, no action knot: a press moves the story straight
//       to that knot, the way a choice would.
//
// HOW AN ACTION KNOT ENDS — this is the whole lesson of the room:
//
//   -> DONE                          "This action is finished." The player
//                                    stays where they were. EVERY action
//                                    knot ends this way.
//   ~ hud_route("knot") + -> DONE    The action finishes, its toast shows,
//                                    THEN the story moves to that knot.
//                                    Called twice, the first call wins.
//
// The endings that do NOT work (never write them in an action knot):
//
//   -> other_knot     Does NOT move the player. other_knot runs INSIDE the
//                     sandbox: its text becomes a toast, its tags are
//                     ignored, and the player is still in the loop. This is
//                     the mistake behind "my button does nothing" and "I'm
//                     stuck in a loop".
//   ->->              A runtime error: a press is not a tunnel call. The
//                     toast and any hud_route are lost, and the story stops
//                     responding (its choices no longer work).
//   -> END            The same as -> DONE. It does NOT end the story.
//   (no ending)       Works like -> DONE, but the app warns about the
//                     missing ending. Write -> DONE.
//
// Full reference: authoring-kit/docs/reference/concepts/hud-buttons.md
// ============================================================================

=== hud_room ===
// scene: "HUD Room - a running track with three buttons"

// The three buttons are declared ONCE, here at the door. A HUD button
// survives knot changes: these follow the visitor into hud_lap (which is
// exactly what we want) and would follow them back to the hub and into
// every other wing (which we don't). So every way out of this room runs
// # hud_clear: true — see hud_track_exit, hud_finish_line, hud_room_door.
# hud_action: tally, Count a Lap, hud_tally_action
// ^ STAYS. The action knot changes a VAR and ends with -> DONE.
# hud_action: leave, Leave the Track, hud_leave_action
// ^ LEAVES. The action knot asks for a move with hud_route, then -> DONE.
# hud_action: finish, Finish Line, -> hud_finish_line
// ^ LEAVES, the direct way: no action knot at all.

~ hud_laps = 0
// A fresh count on every visit to the room.

You step onto a running track. Three buttons sit at the edge of the screen. Count a Lap keeps you on the track. Leave the Track and Finish Line take you off it.
...
-> hud_lap


// ----------------------------------------------------------------------------
// THE LOOP. Static prose and a choice that comes straight back here — no
// # beat: (a beat in a scene the player loops through costs a tap and a fresh
// generation on every lap). The only ways out are the buttons above and the
// "Back to the hub" choice.
// ----------------------------------------------------------------------------
=== hud_lap ===
You are on the track. Laps counted: {hud_laps}.
// The count on screen is the one from the last time this line ran. Press
// Count a Lap: the toast shows the new count at once, and the next
// "Keep going" prints it here.
...

+ [Keep going]
    -> hud_lap
+ [Back to the hub]
    -> hud_room_door


// ----------------------------------------------------------------------------
// ACTION KNOT 1 — Count a Lap. STAYS.
// It runs in a sandbox: the change to hud_laps is kept, the line below is
// the toast, and -> DONE hands the player back to the loop exactly where
// they were (mid-pause, or with the choices up).
// ----------------------------------------------------------------------------
=== hud_tally_action ===
~ hud_laps += 1
Lap counted. That makes {hud_laps}.
-> DONE


// ----------------------------------------------------------------------------
// ACTION KNOT 2 — Leave the Track. LEAVES.
// hud_route takes the BARE knot name: "hud_track_exit", never
// "-> hud_track_exit" (an arrow inside a string is a compile error). The
// target is a top-level knot. The move happens AFTER the action finishes,
// so the knot still ends with -> DONE.
//
// THE WRONG VERSION, which keeps the visitor stuck in the loop:
//
//     === hud_leave_action ===
//     -> hud_track_exit
//
// hud_track_exit would run INSIDE the sandbox: "You step off the track…"
// would pop up as a toast, its # hud_clear would be ignored (a tag inside an
// action knot), and the visitor would still be on the track.
// ----------------------------------------------------------------------------
=== hud_leave_action ===
~ hud_route("hud_track_exit")
-> DONE


// ----------------------------------------------------------------------------
// THE ROOM'S EXITS. Each one removes the buttons with # hud_clear: true.
// ----------------------------------------------------------------------------

// Reached by the Leave the Track button (through hud_route).
=== hud_track_exit ===
# hud_clear: true
// Never write an arrow in a prose line: Ink reads it as a real divert. The
// line below says "hud_route" in words instead.
You step off the track after {hud_laps} {hud_laps == 1: lap|laps}. The button asked for this move with hud_route and finished its action. The move came after, out of a loop that only ever led back to itself.
...

+ [Back on the track]
    -> hud_room
+ [Back to the hub]
    -> hub

// Reached by the Finish Line button: the DIRECT form, no action knot. The
// press moves the real story here and it plays like any other knot — its
// tags work, which is why # hud_clear: true here takes effect.
=== hud_finish_line ===
# hud_clear: true
You sprint over the finish line after {hud_laps} {hud_laps == 1: lap|laps}. That button needed no action knot: it points straight at this room, the way a choice does.
...

+ [Back on the track]
    -> hud_room
+ [Back to the hub]
    -> hub

// Reached by the "Back to the hub" choice. A contentless knot: its tag fires
// as the story leaves for the hub, so the buttons are gone before the hub
// shows.
=== hud_room_door ===
# hud_clear: true
-> hub
