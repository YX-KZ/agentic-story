// THE INK GALLERY — wings/monologue.ink
// The Dialogue Wing's Monologue Room. The main file (_showcase.ink) INCLUDEs
// this file; the room is reached from the menu in wings/dialogue.ink.

// ----------------------------------------------------------------------------
// Exhibit: Monologue Room (top-level knots: monologue_room,
//          monologue_room_walked_out, monologue_room_timed)
// Features: # type: monologue, # mark:, # words:, # max_interrupts:,
//           # on_interrupt:, # gap: (timed auto-play), $var$ in marks,
//           a breakout button (on screen for the whole speech)
//
// Two ways to pace the same speech:
//   1. monologue_room       — CLICK TO CONTINUE: no # gap:, so each statement
//                             waits for a tap. Its "Break away from the
//                             monologue" button stays up the whole time.
//   2. monologue_room_timed — TIMER TO CONTINUE: # gap: very_short plays the
//                             next statement a moment after the last one ends,
//                             with a visible countdown bar.
//
// Each is its own knot, not a stitch of wing_dialogue: # type: monologue,
// # gap: and # max_interrupts: are knot-scoped, so leaving a monologue
// STITCH for the wing menu would keep the menu in monologue mode (with an
// Interject box). Leaving a knot is a scene change, which resets them.
// ----------------------------------------------------------------------------

=== monologue_room ===
// scene: "Monologue Room"

# media: city_night_00001_.jpeg
// The picture goes up first so it is already on screen behind the note.

[Monologues are good for having a character say multiple things over time. This first one waits for you: click to continue to each next line — or use the button to break away from the speech at any moment.]
...
// Plain, unquoted narration — nameless, no nameplate — shown before the
// monologue's tags, then a "..." pause so it is its own moment.

# speaker: detective
// Switching speaker to Detective Vale for this room.

# type: monologue
// # type: monologue means the character speaks at length — one statement at
// a time. With no # gap: (as here) every statement waits for a tap: "click to
// continue". It is knot-scoped: declare it in every knot that monologues.

# words: 14
// # words: N is the soft length of each statement ("about 14 words").

# max_interrupts: 1
// Without a budget there is no Interject box at all. With one, the player
// can cut in; # on_interrupt: says what happens. Here: a directed reply,
// then the speech resumes exactly where it was.
# on_interrupt: Answer the visitor in one line, in character, then return to your point.

# beat: You are a detective who appreciates methodical thinking, giving a short talk in a museum showcase — be a bit theatrical about it.
// # beat: is the scene direction. The outline below is what the speech
// must actually hit, in order — one statement per mark unless
// # max_statements: spreads more across them.

# mark: Every clue matters
# mark: Patience pays off
# mark: "The truth always surfaces."
// A double-quoted mark is printed exactly as written: the LLM writes into
// it and the engine prints it verbatim at its position.

+ [Break away from the monologue] -> monologue_room_walked_out
+ [] -> after_speech
// BREAKOUT BUTTONS. Where the buttons sit decides when they show:
//   - Buttons RIGHT AFTER the monologue's tags (as here, no "..." between)
//     belong to the speech: they are on screen the whole time it plays —
//     while the first line is still being written, while lines type, between
//     lines. Clicking one ends the speech on the spot; lines Vale hadn't
//     reached yet are never said.
//   - Buttons AFTER a "..." appear only once the speech is over (the timed
//     room below does that: its menu waits for the last line).
// The empty + [] is a hidden button the player never sees: when the speech
// runs to its end, the story takes it by itself. Without it, the visible
// button would simply stay up after the last line.

= after_speech
// The speech ran to its end. A stitch of the same knot, so Vale's last
// line stays on screen with these buttons beneath it.
+ [Now the timed version] -> monologue_room_timed
+ [Next: Conversation Room] -> conversation_room
+ [Back to Dialogue Wing menu] -> wing_dialogue


=== monologue_room_walked_out ===
// The "Break away from the monologue" button lands here. A new knot is a new
// scene: the box clears and the speech is over, however far it got.
[You walked away while Vale was still talking. The rest of the speech was never said — a breakout button cuts a monologue off wherever it is.]
+ [Hear the speech again] -> monologue_room
+ [Now the timed version] -> monologue_room_timed
+ [Next: Conversation Room] -> conversation_room
+ [Back to Dialogue Wing menu] -> wing_dialogue


=== monologue_room_timed ===
// scene: "Monologue Room — Timed"

// VARIABLES IN A MONOLOGUE. Roll a topic for this visit and read how many
// times the player has opened the showcase; the marks below use both through
// $var$. (VARs, not ~ temp — $var$ expansion reads story variables.)
// Re-enter the room and Vale comments on something else.
// times_played is app-driven: the app adds 1 every time the story starts and
// keeps it across sessions (stats.yaml). Authors only read it.
~ showcase_visits = STORY_STAT.times_played
~ temp roll = RANDOM(1, 3)
{ roll:
- 1: ~ monologue_topic = "the scuffed footprints by the door"
- 2: ~ monologue_topic = "the clock on the wall running four minutes slow"
- else: ~ monologue_topic = "a cold cup of coffee someone left on the bench"
}

# media: case_files_00005_.jpeg
// A different shot of Vale for this one: facing the camera, mid-talk.

[This one plays itself: a new line every few seconds. Watch the timer — no need to tap.]
...

# speaker: detective
# type: monologue

# gap: very_short
// # gap: is the wait between statements. A length preset (very_short here)
// lets the PLAYER set the pace — Settings → You → Timers gives it a range (1–3 s by
// default) and every wait picks a fresh time inside it. Plain seconds
// (# gap: 2) also work; use them only when the story needs an exact beat.
// The speech auto-plays: the next statement shows once the wait has passed
// AND it has been generated, and the monologue ends by itself one wait after
// its last line. A timed speech keeps its pace — tapping does not hurry it.
//
// Each wait runs as the STANDARD story timer: the same widget a # timer:
// shows, so # timer_style: / # timer_position: and the player's own timer
// display settings apply. It is VISIBLE by default. To make it invisible, add
//     # timer_visible: false
// to the knot — the same switch that hides a # timer: widget. The pacing is
// unchanged; the player just doesn't see the clock.

# words: 10

# beat: You are a detective giving a quick, punchy aside in a museum showcase. Be brisk.
# mark: Point out $monologue_topic$ and what it tells you
# mark: Say what a careless investigator would have missed
# mark: Remark that the visitor has walked into this museum $showcase_visits$ times now, and what that says about them
# mark: "I keep a file on regulars. Yours is getting thick."
// $var$ works in every mark — directions (the LLM reads the expanded text,
// number filled in) and verbatim "quoted" lines alike (printed exactly).
...
+ [Hear the click-to-continue version again] -> monologue_room
+ [Next: Conversation Room] -> conversation_room
+ [Back to Dialogue Wing menu] -> wing_dialogue
