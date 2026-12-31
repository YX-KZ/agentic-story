// THE INK GALLERY — wings/timing.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 8: TIMING WING - Pacing and QTEs
// Features: pacing_speed(), pacing_pause(), QTE functions, QTE result vars
// ============================================================================

=== wing_timing ===

{ not visited_timing:
    ~ visited_timing = true
    ~ wings_visited = wings_visited + 1
    ~ badges += timing_badge
}

// scene: "Timing Wing - Pacing, QTEs, and Timers"
# speaker: guide
# max_exchanges: 0
# beat: Welcome to the Timing Wing. This wing demonstrates pacing control, Quick Time Events, and countdown timers. Pacing changes how fast text appears. QTEs are timed button-press challenges. Timers count down on screen and can carry the story onward on their own.
...

-> pacing_demo

// ----------------------------------------------------------------------------
// Stitch: Pacing Demo
// Features: pacing_speed(), pacing_pause()
// ----------------------------------------------------------------------------

= pacing_demo
// scene: "Exhibit: Pacing Control"

# speaker: guide
# max_exchanges: 0
# beat: Explain that pacing controls how fast text appears on screen. You're about to demonstrate three speeds: slow, normal, and fast. Tell them to watch the text reveal speed change.
...

// SLOW PACING - Text reveals one word at a time, slowly:
~ pacing_speed("slow")
// Changes text reveal speed. "slow" makes each word appear with a longer delay.
This text should appear... slowly... one... word... at... a... time.
...

// NORMAL PACING - Default speed:
~ pacing_speed("normal")
// Resets to the default reveal speed.
And now we're back to normal speed. Much more comfortable.
...

// FAST PACING - Text appears quickly:
~ pacing_speed("fast")
This text appears very quickly because pacing is set to fast mode.
...

// PACING PAUSE - A timed dramatic pause:
~ pacing_speed("normal")
The guide pauses dramatically.
~ pacing_pause(2)
// pacing_pause(seconds) shows the line above, then waits that long before
// the next line. Like every time value in Ink it is seconds, decimals
// allowed (1.5). Use for dramatic effect, not for gameplay timing.
...and then continues.
...

+ [Try the QTE exhibit] -> qte_demo
+ [Try the Timers exhibit] -> timers_demo
+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: QTE Demo
// Features: qte_prompt, qte_sequence, qte_mash, qte_choice, result vars
// ----------------------------------------------------------------------------

= qte_demo
// scene: "Exhibit: Quick Time Events"

# speaker: guide
# max_exchanges: 0
# beat: Explain Quick Time Events. These are timed button challenges. There are four types: single press, button sequence, button mash, and timed choice. Each one gives the player a limited time to respond. If they fail, the story can branch to a failure path. Let's try a single press first.
...

// QTE TYPE 1: SINGLE BUTTON PRESS
// Player must press the right button within the time limit.
~ qte_prompt("confirm", 5, "qte_failed")
// "confirm" = the button to press (also: "U", "D", "L", "R")
// 5 = seconds to respond
// "qte_failed" = stitch to divert to if they fail (timeout)

{ qte_success:
    // qte_success is automatically set to true/false after a QTE.
    You pressed the button in time!
- else:
    Close! The timing was a bit off, but the story continues.
}
...

// QTE TYPE 2: BUTTON SEQUENCE
// Player must press buttons in the correct order.
# speaker: guide
# max_exchanges: 0
# beat: Next is a button sequence. The player needs to press Up, Right, Down, Confirm in order within 8 seconds.
...
~ qte_sequence("U, R, D, confirm", 8, "qte_failed")

{ qte_success:
    Perfect sequence! All buttons in the right order.
- else:
    The sequence was tricky. Better luck next time.
}
...

// QTE TYPE 3: BUTTON MASH
// Player must press a button N times within the time limit.
# speaker: guide
# max_exchanges: 0
# beat: Now button mashing. Mash the confirm button 10 times in 5 seconds. Go!
...
~ qte_mash("confirm", 10, 5, "qte_failed")

{ qte_success:
    You mashed {qte_presses} times! That's enough!
    // qte_presses: how many times the button was pressed during the mash.
- else:
    You only managed {qte_presses} presses. Needed 10.
}
...

// QTE TYPE 4: TIMED CHOICE
// Player must choose between directional options before time runs out.
# speaker: guide
# max_exchanges: 0
# beat: Finally, a timed directional choice. Left to dodge, right to block. You have 4 seconds.
...
~ qte_choice("L: Dodge, R: Block", 4, "qte_failed")

{ qte_result == "L":
    You chose to dodge!
    // qte_result stores which direction was picked ("L" or "R").
- else:
    You chose to block!
}
...

+ [Try the Timers exhibit] -> timers_demo
+ [Return to hub] -> hub

= qte_failed
// Failure landing for any QTE timeout.
# speaker: guide
# max_exchanges: 0
# beat: They ran out of time on the QTE. Reassure them it's just a demo. In a real story, failure might mean taking damage, missing an opportunity, or triggering a different path. No penalty here.
...
-> wing_timing

// ----------------------------------------------------------------------------
// Stitch: Timers Exhibit (hub)
// Features: # timer:, # timer_duration:, # timer_fail:, # timer_style:,
//           # timer_urgency:, # timer_warning:, ~ timer_cancel(), # timer_stop,
//           and the one-line passive gate ( # timer: <length> -> <knot> ).
//
// LENGTHS: write a preset — very_short, short, medium, long,
// very_long, marathon — not a number. Each player sets a range per preset in
// Settings → You → Timers and every timer draws a time inside it, so the pace is
// theirs. A plain number of seconds is for a time the story itself states
// (see the escape clock below).
//
// STARTING vs STOPPING — the asymmetry that trips people up:
// You START a timer with a TAG ( # timer: ) but you STOP it with a FUNCTION
// ( ~ timer_cancel() ). A timer is a framework-level object, not knot-scoped:
// once started it keeps ticking across diverts until it expires or you stop
// it, so every scene it can reach must account for it. There is no per-name
// stop — a timer's name is only used to identify a passive gate / fail
// target; ALL four control functions act on EVERY live timer at once:
//   ~ timer_cancel()  — remove all timers; fires each timer's cancel hook but
//                       NOT its # timer_fail: divert.
//   ~ timer_stop()    — silent kill, no hooks, no events (dual door with the
//                       # timer_stop tag).
//   ~ timer_pause()   — freeze all timers in place.
//   ~ timer_resume()  — resume paused timers.
//
// NOTE: never write a literal '#' or '->' inside authored prose or a # beat:
// value — Ink would parse them as a tag or a divert. Describe the tags in
// words; show the real syntax only in // comments like these.
// ----------------------------------------------------------------------------

= timers_demo
~ timer_cancel()
// Clear any timer left running by a previous exhibit so each demo starts clean.
// SEE ALSO: the conversation-aware # timer_idle: (silence clock) — it lives
// in the Dialogue Wing's Rules Briefing Room, where a conversation to reset
// it actually exists. authoring-kit/docs/reference/tags/timer_idle.md.
// Reset placement to the top; # timer_position: is sticky and a previous
// exhibit may have moved it. (top | bottom | top_left | top_right |
// bottom_left | bottom_right — a user setting can override it.)
# timer_position: top
// scene: "Exhibit: Timers"
# speaker: guide
# max_exchanges: 0
# beat: Explain that timers run at the framework level — they show a countdown on screen and can move the story along by themselves. Mention they can be placed in different spots and restyled so they stay clear of the picture, that by default a timer belongs to the scene that created it and cleans itself up, and that a story can opt one out of that to survive scene changes. Offer the exhibits: the one-line basic timer, the different looks, the idle flavor loop, and the timer that outlives its scene.
...
+ [The one-line basic timer] -> timer_basic_demo
+ [Different timer looks] -> timer_styles_demo
+ [Moving the timer around the screen] -> timer_position_demo
+ [The idle flavor loop — self-cleaning timers] -> idle_loop_intro
+ [A timer that survives scene changes] -> timer_persist_intro
+ [Back to hub] -> hub

// --- The basic, one-line timer (the passive gate) ---
// "# timer: <length> -> <knot>" is the whole feature. No name, no
// "# timer_fail:", and no "-> DONE". The scene simply waits, shows the
// countdown, and diverts on its own when it reaches zero.

= timer_basic_demo
// scene: "Exhibit: The Basic Timer"
# speaker: guide
# max_exchanges: 0
# beat: Tell them the simplest timer is a single tag that names a length and a destination scene. The length is a word like short or long rather than a number, so each player sets how long "short" really is in their own Settings. The scene has no buttons; it just waits, shows the countdown, and carries them onward by itself. A short timer is about to start.
...
-> timer_basic_wait

= timer_basic_wait
# timer_style: digital
A short countdown appears. There are no choices here — just watch it fall. # timer: short -> timer_basic_after

= timer_basic_after
# speaker: guide
# max_exchanges: 0
# beat: Point out that the timer brought them here automatically when it hit zero — no tap, no choice, and no DONE divert needed. That single tag is the entire feature.
...
+ [Back to the timer exhibits] -> timers_demo
+ [Back to hub] -> hub

// --- Different timer looks ---
// The style and urgency tags are STICKY — they apply to every later timer
// until changed. Here we cancel and restart the same timer between steps so
// that only the look changes.

= timer_styles_demo
// scene: "Exhibit: Timer Looks"
# timer_style: bar
# timer_urgency: color_shift
# speaker: guide
# max_exchanges: 0
# beat: Explain that the same countdown can wear different looks via the sticky style tag. This is the default bar — a horizontal progress bar. Tell them to click through to see the others.
# timer: look_demo
# timer_duration: long
...
+ [Show the ARC style] -> timer_style_arc
+ [Stop and go back] -> timer_styles_done

= timer_style_arc
~ timer_cancel()
# timer_style: arc
# speaker: guide
# max_exchanges: 0
# beat: This is the arc style — a circular sweep. Same timer underneath, only the style tag changed.
# timer: look_demo
# timer_duration: long
...
+ [Show the DIGITAL style] -> timer_style_digital
+ [Stop and go back] -> timer_styles_done

= timer_style_digital
~ timer_cancel()
# timer_style: digital
# timer_urgency: pulse
# speaker: guide
# max_exchanges: 0
# beat: This is the digital style — a ticking readout — and we switched the urgency to pulse, so it throbs as the seconds run low.
# timer: look_demo
# timer_duration: long
...
+ [Show the MINIMAL style] -> timer_style_minimal
+ [Stop and go back] -> timer_styles_done

= timer_style_minimal
~ timer_cancel()
# timer_style: minimal
# speaker: guide
# max_exchanges: 0
# beat: And minimal — a small, quiet indicator for when you do not want the timer to dominate the screen. The timer underneath is identical; only the look changed.
# timer: look_demo
# timer_duration: long
...
+ [That's the tour] -> timer_styles_done

= timer_styles_done
~ timer_cancel()
# speaker: guide
# max_exchanges: 0
# beat: Recap that the style and urgency tags are sticky — set them once and every later timer inherits them until you change them again.
...
+ [Back to the timer exhibits] -> timers_demo
+ [Back to hub] -> hub

// --- Moving the timer around the screen ---
// # timer_position: is a sticky tag the STORY sets to keep the countdown
// clear of whatever the scene is showing (top | bottom | top_left |
// top_right | bottom_left | bottom_right). A user can pin a position in
// Settings, which overrides whatever the story chooses. We move the same
// look to a new spot at each step (cancel + restart, since position is fixed
// when a timer is created).

= timer_position_demo
// scene: "Exhibit: Where the Timer Sits"
# timer_style: digital
# timer_position: top
# speaker: guide
# max_exchanges: 0
# beat: Explain that the story decides where the timer sits so it stays clear of the picture. Right now it is at the top center. Tell them to click through to move it, and mention that a user can pin a spot in Settings that overrides the story's choice.
# timer: place_demo
# timer_duration: very_long
...
+ [Move it to the bottom] -> timer_position_bottom
+ [Stop and go back] -> timer_position_done

= timer_position_bottom
~ timer_cancel()
# timer_position: bottom
# speaker: guide
# max_exchanges: 0
# beat: Bottom is special — instead of floating, the timer is woven into this dialogue box. A bar runs along the bottom edge of the box for an at-a-glance read, and the exact seconds sit in the corner. That keeps it off the picture and clear of the on-screen buttons.
# timer: place_demo
# timer_duration: very_long
...
+ [Move it to a corner] -> timer_position_corner
+ [Stop and go back] -> timer_position_done

= timer_position_corner
~ timer_cancel()
# timer_position: top_right
# speaker: guide
# max_exchanges: 0
# beat: And tucked into the top-right corner, well out of the way. The six spots are top, bottom, and the four corners.
# timer: place_demo
# timer_duration: very_long
...
+ [Done] -> timer_position_done

= timer_position_done
~ timer_cancel()
// Reset placement so later exhibits start from the top again (sticky tag).
# timer_position: top
# speaker: guide
# max_exchanges: 0
# beat: Recap that placement is a sticky tag the story sets per scene to stay clear of the media — and that a user can override it in Settings if they want the timer somewhere specific.
...
+ [Back to the timer exhibits] -> timers_demo
+ [Back to hub] -> hub

// --- A timer that lasts across multiple scenes ---
// Timers default to KNOT scope: leaving the knot that created one silently
// retires it (no fail divert), which is what an idle flavor timer wants.
// "# timer_scope: story" (sticky) opts a timer out of that — a story-scoped
// timer keeps running wherever the story diverts, and its "# timer_fail:"
// can fire scenes away from where it started. That is what an escape clock
// wants, so this exhibit sets it explicitly.

= timer_persist_intro
// scene: "Exhibit: A Timer Across Scenes"
# timer_style: digital
# timer_urgency: heartbeat
# timer_warning: 5
// Bottom placement docks the escape clock into the dialogue box (bar along the
// bottom + seconds in the corner), keeping it clear of the scene art. A user
// can override placement in Settings, which wins over this tag.
# timer_position: bottom
# speaker: guide
# max_exchanges: 0
# beat: Explain that timers normally live and die with the scene that created them — leave the scene, and its timer quietly goes away. But a story can opt a timer out of that with the timer_scope story tag, and this exhibit just did: we are starting a twenty-second STORY-SCOPED escape clock, docked into the dialogue box — bar along the bottom, seconds in the corner. We will walk through two more rooms and the same countdown follows the whole way. This is how a story builds tension across a chase or an escape.
# timer_scope: story
# timer: escape_clock
# timer_duration: 20
// AN EXACT NUMBER, ON PURPOSE. Everywhere else in this gallery timers use a
// length preset (very_short, short, medium, long, very_long, marathon) so the
// PLAYER decides how long each one really is — Settings → You → Timers gives every
// preset a range, and each timer picks a time inside it. Write plain seconds
// only when the story itself names the time, like this "twenty-second"
// escape clock (or "this message will self-destruct in five seconds"). The
// five-second # timer_warning: above is exact for the same reason.
# timer_fail: -> timer_persist_timeout
...
The escape clock is running. Its story scope keeps it alive across scene changes, its name lets us cancel it later, and its fail target says where to go if it reaches zero.
+ [Walk to the next room] -> timer_persist_room2

= timer_persist_room2
// scene: "The Long Corridor"
# speaker: guide
# max_exchanges: 0
# beat: Point out that the scene changed but the same countdown is still on screen and still falling — we did not restart it. Its story scope carried it across the divert; a default knot-scoped timer would have been quietly retired here instead.
...
+ [Keep moving] -> timer_persist_room3

= timer_persist_room3
// scene: "The Locked Door"
# speaker: guide
# max_exchanges: 0
# beat: One more room, timer still going. Near the end the heartbeat urgency and the five-second warning will kick in. Tell them they can linger here to watch it expire on its own, or cancel it now to stop the clock.
...
+ [Linger and watch it expire] -> timer_persist_lingering
+ [Cancel the escape clock] -> timer_persist_cancelled

= timer_persist_lingering
// Static, no # beat: — a looping wait scene must NOT re-generate dialogue on
// every tap (see "Beats and prose in one segment" in
// authoring-kit/docs/reference/concepts/dialogue-scenes.md). The escape_clock keeps running while
// the player sits on this menu; when it hits zero its fail divert fires from
// right here, several scenes from where it started.
The room is silent. The countdown keeps falling.
+ [Wait...] -> timer_persist_lingering
+ [Cancel it after all] -> timer_persist_cancelled

= timer_persist_cancelled
~ timer_cancel()
# speaker: guide
# max_exchanges: 0
# beat: They stopped the escape clock with the cancel function. Note that a manual cancel does not fire the fail divert — it just removes the timer.
...
+ [Back to the timer exhibits] -> timers_demo
+ [Back to hub] -> hub

= timer_persist_timeout
# timer_stop
// scene: "Out of Time"
# speaker: guide
# max_exchanges: 0
# beat: The escape clock hit zero and its fail divert brought them here on its own — several scenes away from where the timer started. That reach across scenes is the whole point of framework-level timers. Reassure them it is only a demo.
...
+ [Back to the timer exhibits] -> timers_demo
+ [Back to hub] -> hub

// --- The idle flavor loop (intro) ---
// THE pattern the timer defaults were designed for: a scene the player sits
// in while deciding, with a timer quietly rotating fresh flavor beats. Three
// framework behaviors do the heavy lifting, and none of them needs a tag:
//   1. Timers are KNOT-SCOPED by default — clicking a decision retires the
//      scene's timer on the way out. No "# timer_stop" in any destination.
//   2. A deterministic timer destination arms PREDICTIVE GENERATION — the
//      next room's beat pre-generates while the player idles and plays
//      instantly when the countdown lands (watch the Transparency Pane).
//   3. A choice click during generation CANCELS the in-flight beat and takes
//      the branch immediately (a plain tap only reveals text — it never
//      cancels).
// The rotating rooms are top-level KNOTS on purpose: knot scope retires
// timers on knot changes, so a stitch-based loop would not demonstrate it.

= idle_loop_intro
// scene: "Exhibit: The Idle Flavor Loop"
# speaker: guide
# max_exchanges: 0
# beat: Set up the exhibit: they are about to stand at a night corner with a decision to make and no rush to make it. Every so often — a short wait each time — the scene will quietly rotate — new image cue, new line from you — for as long as they dawdle. Tell them two things to try: open the Transparency Pane to watch the next scene's dialogue being prepared before the countdown even lands, and click a decision button while you are mid-sentence — you will stop instantly and the story will move on. When they finally decide, every timer cleans itself up. No cleanup tags anywhere in this exhibit.
...
+ [Step up to the corner] -> idle_loop_corner

// The three rotating rooms. Each creates a knot-scoped timer (the default —
// no # timer_scope tag) whose # timer_fail: chains to the next room, and the
// last loops back to the first. The player's decision buttons are the exits;
// leaving a room by ANY route silently retires its timer.

=== idle_loop_corner ===
// scene: "The Night Corner"
# timer: idle
# timer_duration: short
# timer_fail: -> idle_loop_streetlight
# speaker: guide
# max_exchanges: 0
# beat: Paint the first idle moment at the corner: the guide leans against the wall, studies the player, and muses about which way they will pick — the alley or the main road. No pressure; the night is patient.

+ [Decide: take the alley] -> idle_loop_decided
+ [Decide: take the main road] -> idle_loop_decided
+ [Leave the exhibit] -> idle_loop_leave

=== idle_loop_streetlight ===
// scene: "Under the Streetlight"
# timer: idle
# timer_duration: short
# timer_fail: -> idle_loop_rain
# speaker: guide
# max_exchanges: 0
# beat: The scene rotated on its own: a streetlight flickers, a car rolls past. The guide notes — in character — that the last scene's timer is already gone and this one brought its own. Still no rush.

+ [Decide: take the alley] -> idle_loop_decided
+ [Decide: take the main road] -> idle_loop_decided
+ [Leave the exhibit] -> idle_loop_leave

=== idle_loop_rain ===
// scene: "First Rain"
# timer: idle
# timer_duration: short
# timer_fail: -> idle_loop_corner
# speaker: guide
# max_exchanges: 0
# beat: Rain starts to speckle the pavement — third rotation, and the loop is about to circle back to the corner. Tease them gently about how long they are taking, and mention this could go on all night without a single line of cleanup code.

+ [Decide: take the alley] -> idle_loop_decided
+ [Decide: take the main road] -> idle_loop_decided
+ [Leave the exhibit] -> idle_loop_leave

=== idle_loop_decided ===
// scene: "The Decision"
// Whichever room the player decided in, its idle timer was silently retired
// the moment the story left the knot — knot scope, the default. Notice what
// is NOT here: no # timer_stop, no ~ timer_cancel().
# speaker: guide
# max_exchanges: 0
# beat: Applaud the decision. Recap the three tricks they just used, plainly: the rotating timers cleaned themselves up because timers belong to their scene by default; the next scene's dialogue was being prepared in the background while they dawdled — the Transparency Pane has the receipts; and if they clicked mid-sentence, the story cut you off instantly and moved on. Idle loops, timed rooms, and patient hubs all fall out of these defaults.
...
+ [Back to the timer exhibits] -> wing_timing.timers_demo
+ [Back to hub] -> hub

=== idle_loop_leave ===
// Leaving by a side exit retires the timer exactly the same way — any route
// out of the knot counts.
The corner empties behind you. Nothing keeps ticking.
+ [Back to the timer exhibits] -> wing_timing.timers_demo
+ [Back to hub] -> hub
