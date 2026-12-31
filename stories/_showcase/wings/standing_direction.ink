// THE INK GALLERY — wings/standing_direction.ink
// The Dialogue Wing's Standing Direction Room. The main file (_showcase.ink)
// INCLUDEs this file; the room is reached from the menu in wings/dialogue.ink.

// ----------------------------------------------------------------------------
// Standing Direction Room (three knots — the knot CHANGES are the exhibit)
// Features: _direction_<slot> story-scoped VARs (Agentic Ink 1.5),
//           # direction_<slot>: scene override, secrets via plain Ink logic
// ----------------------------------------------------------------------------

=== standing_direction_1 ===
// scene: "Standing Direction Room"

// STORY-SCOPED CHARACTER DIRECTION. A _direction_<slot> VAR is a standing
// brief for ONE character: assign it once, with ordinary Ink logic, and it
// rides in that character's prompts in every scene until you reassign it.
// Only the named character ever sees it — story VARs are never broadcast
// into prompts, so other speakers in the room get nothing.
//
// Logic-friendly assignment is the point: conditionals, RANDOM, STORY_STATs.
// Here the detective is dealt one of two secrets nobody chose in advance —
// the same shape a mystery uses to deal killer/innocent role packets.
{ RANDOM(1, 2) == 1:
    ~ _direction_detective = "SECRET BRIEF - you trained as a stage magician before detective work and are quietly proud of it. Never volunteer this. Deflect direct questions with dry humor. Only if the visitor specifically mentions playing cards may you let one small hint slip."
- else:
    ~ _direction_detective = "SECRET BRIEF - you cannot swim and it embarrasses you deeply. Never volunteer this. Deflect direct questions with dry humor. Only if the visitor specifically mentions the harbor may you let one small hint slip."
}

# speaker: detective
# media: case_files_00002_.jpeg
# type: conversation
# max_exchanges: 2
# show_choices: always
# beat: Explain the exhibit: a moment ago the room dealt you a standing brief - a secret direction only you can see, picked at random from two possibilities. The visitor is welcome to try to fish it out of you. Keep the secret; keeping it IS the demonstration.

+ [Follow the detective next door] -> standing_direction_2

=== standing_direction_2 ===
// scene: "Next Door"

// A DIFFERENT KNOT, and not a single # direction tag in it. The knot change
// cleared every sticky tag — but the brief is a VAR, so it is still in the
// detective's prompt right now. Declare once, no per-scene upkeep, and a
// scene you add next month can't forget to re-attach the secret.

# speaker: detective
# media: case_files_00007_.jpeg
# type: conversation
# max_exchanges: 2
# show_choices: always
# beat: Point out that you both just walked into a brand-new scene and your secret brief walked in with you - no tag in this room, nothing for the author to remember. Offer the visitor one last guess at what you are hiding.

+ [See the mask come off] -> standing_direction_3

=== standing_direction_3 ===
// scene: "The Reveal"

// SCENE OVERRIDE: a # direction_<slot>: knot tag outranks the VAR while the
// story is inside this knot, and dies on knot exit (sticky-in-knot). Use it
// for the one scene where the standing rule bends — a mask-off reveal, a
// truth-telling epilogue.
# direction_detective: THE MASK IS OFF for this one room - state the standing brief you were dealt openly, word for word, and explain that a scene tag is overriding it right now.

# speaker: detective
# media: case_files_00003_.jpeg
# max_exchanges: 0
# beat: Reveal the secret brief you have been keeping and explain the two layers plainly: the VAR set your standing secret for the whole museum, and this room's direction tag overrode it for one scene. The moment the visitor leaves, the tag dies with the room.
...
// Reassigning the VAR works anytime; empty retires the brief entirely.
~ _direction_detective = ""
{detective} tugs a coat collar straight, secret spent, and waves you back toward the wing.
...
+ [Back to Dialogue Wing menu] -> wing_dialogue
+ [Back to hub] -> hub
