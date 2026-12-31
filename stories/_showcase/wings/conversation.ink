// THE INK GALLERY — wings/conversation.ink
// Dialogue Wing rooms that are knots of their own. The main file (_showcase.ink)
// INCLUDEs this file; the rooms are reached from the menu in wings/dialogue.ink.

// ----------------------------------------------------------------------------
// Exhibit: Memory Room (top-level knot)
// Features: # no_memory: true, # media_effect: list (grayscale blur(1px))
//
// Its own knot, not a stitch of wing_dialogue: # no_memory: is knot-sticky,
// so as a stitch it outlived the flashback — the wing menu and the Text
// Styling Room's lines (sibling stitches) were silently kept out of memory
// too. The flashback's picture is also knot-sticky (# media:), and leaving
// this knot is what takes it (and its black-and-white look) down.
// ----------------------------------------------------------------------------

=== memory_room ===
// scene: "Memory Room"

# speaker: guide
# max_exchanges: 0
# beat: Explain that by default, all dialogue is stored in character memory files (.mv2). Characters remember past conversations across play sessions. But sometimes you want to EXCLUDE dialogue from memory - like flashbacks, tutorials, or cutscenes.
...

// FLASHBACK SCENE - Memory excluded
# no_memory: true
// # no_memory: true prevents this dialogue from being stored in character memory.
// Use this for: flashbacks, dreams, tutorials, cutscenes, fourth-wall breaks.
// Without this tag, the character would "remember" things that didn't really happen.

# speaker: detective
# media: portrait_00001_.jpeg
# media_effect: grayscale blur(1px)
# media_transition: fade
// THE FLASHBACK LOOK. # media: names a file in the SPEAKER's own folder (a
// bare name is looked up in the speaker's scope first) — the detective in
// the rain, matching the memory. # media_effect: takes a LIST of effects,
// each with an optional strength: grayscale (black and white) stacked with a
// one-pixel blur says "this is a memory" without a caption. Effects are
// per-fire: the next media fire without the tag shows in full colour again.
# max_exchanges: 0
# beat: This is a flashback demonstration. Describe a memory of your first case, years ago. A missing cat named Whiskers. It was raining. You found the cat in a box behind the deli. Be nostalgic. Mention this is a flashback and won't be stored in your memory file.
...

~ clear_media()
// Back to the present: the flashback picture (and its effect) leaves the
// screen with the memory, so the guide speaks over a clean stage.
# speaker: guide
# max_exchanges: 0
# beat: Explain that the flashback they just saw was tagged with no_memory. You won't "remember" saying that in future sessions. The memory system only records real-time interactions. Remind them the opposite end of the spectrum — SALIENT memories that never fade — is the Memory Desk over in the Memory Wing.
// The other end of the memory spectrum is SALIENT MEMORIES — see the Memory
// Desk (SECTION 1b): # memory_event: writes one, # memory_recall: pulls one
// back, and session outcomes + END summaries are recorded automatically.
...
+ [Back to Dialogue Wing menu] -> wing_dialogue
+ [Return to hub] -> hub


// ----------------------------------------------------------------------------
// Exhibit: Goal Menu (top-level knot) — "what next?" after the goal is reached
// A plain menu (prose + sticky choices), no # beat.
//
// Its own knot, not a stitch of wing_dialogue: # input: is knot-sticky. As a
// stitch, its # input: blocked outlived the menu and rode into the Scoring
// Room (another wing_dialogue stitch), whose conversation then had no text
// input at all — the room skipped straight to scoring_result with nothing
// said (field report 2026-11-09). Arriving here is a knot change, so the
// menu starts clean (no leaked conversation settings from goal_room), and
// leaving for scoring_room or the wing menu is another knot change, so the
// blocked input ends here.
// ----------------------------------------------------------------------------

=== goal_menu ===
// scene: "Goal Detection Room"
# input: blocked
# show_choices: always

Now that's over — what would you like to do next?

+ [Next: Scoring Room] -> wing_dialogue.scoring_room
+ [Back to Dialogue Wing menu] -> wing_dialogue

// ----------------------------------------------------------------------------
// Exhibit: Conversation Room (top-level knot)
// Features: # type: conversation, # max_exchanges: N, # show_choices: after_max,
//           # after_exchanges: N -> knot, # wheel_x / # wheel_y axes
//
// Its own knot, not a stitch of wing_dialogue: inline # wheel_*: overrides
// last until the KNOT changes, so as a stitch its custom wheel axes would
// follow the visitor into every other Dialogue Wing room.
// ----------------------------------------------------------------------------

=== conversation_room ===
// scene: "Conversation Room"

# speaker: detective
# media: case_files_00006_.jpeg
# type: conversation
// # type: conversation enables back-and-forth dialogue.
// The player gets a text input box and can type freely.
// The LLM responds in character, creating natural dialogue.

# max_exchanges: 3
// # max_exchanges: 3 means up to 3 back-and-forth exchanges.
// After 3 exchanges, the system nudges toward showing choices.
// Set to 0 for "speak once" or use "infinite" for no limit.

# show_choices: after_max
// # show_choices: after_max means choices are HIDDEN until max_exchanges is reached.
// The player only sees the text input during conversation.
// After 3 exchanges, the choices below become visible.
// Other value: "always" shows choices alongside the text input from the start.

# after_exchanges: 5 -> conversation_timeout
// # after_exchanges: N -> knot is a HARD CUTOFF.
// If the player reaches 5 exchanges without picking a choice, the story
// automatically diverts to conversation_timeout. This prevents infinite loops.

# wheel_y: Cold and distant, Warm and friendly
# wheel_x: Casual banter, Move things along
// DIALOGUE WHEEL AXES for this conversation (players on the Word Wheel input
// see these; typing players never do). Each is a comma pair, NEGATIVE pole
// first: Y = bottom, top; X = left, right. So north is warm, south is cold
// and distant, west chats idly, east pushes the conversation onward.
// Nothing is pinned, so the LLM writes a line for every position in the
// player's voice — corners blend both axes (up_right = warm AND moving on).
// Inline # wheel_*: tags override only until the knot changes; a # wheel:
// preset instead sticks for the rest of the story. Leave this knot and the
// wheel is back on the default Disagree/Agree x Rude/Polite axes.
// Under # show_choices: after_max the wheel holds dialogue lines only; the
// choices below join it once the exchange count unlocks them.

# beat: Have a brief conversation with the visitor about the museum. Ask what they think of it so far. Be curious and engaged. After a few exchanges, suggest they check out the other rooms.

+ [Check out Goal Detection] -> wing_dialogue.goal_room
+ [Back to Dialogue Wing menu] -> wing_dialogue

= conversation_timeout
// This stitch catches players who chat too long without choosing.
# speaker: detective
# max_exchanges: 0
# beat: Apologize for rambling. Suggest they check out the other rooms before the museum closes.
...
-> wing_dialogue


// ----------------------------------------------------------------------------
// Exhibit: Conversation Goals Room (top-level knot)
// Features: # on_reply: decide + # option: goals on a conversation beat,
//           goal stitches that play and divert back (the talk resumes),
//           once-only scenes, story knowledge on demand through a $var$,
//           # after_exchanges: as the way out
//
// ONE open conversation that listens. Every line the visitor types is
// checked against the # option: goals BEFORE the detective answers:
//   - a goal met  -> its stitch plays AS the answer: its own picture, its
//                    own direction, a stat change if it has one. The stitch
//                    then diverts back to the conversation's stitch and the
//                    talk carries on — same text box, same count of replies.
//   - no goal met -> an ordinary reply from the conversation's own beat
//                    (here: the detective asks the visitor about the case).
// To the visitor it is one natural talk. On the page it is three scenes
// that play exactly when the visitor brings them up, in any order.
//
// The goal stitches MUST live in the conversation's knot: same knot = the
// text box appends and the conversation can resume. A goal whose target is
// another knot ends the conversation instead (a way to leave by talking).
//
// Its own knot, not a stitch of wing_dialogue, for the usual reason: the
// conversation's settings and its goal stitches begin and end with it.
//
// Reference: authoring-kit/docs/reference/tags/on_reply.md
// Recipe:    authoring-kit/docs/recipes/conversation-goals.md
// ----------------------------------------------------------------------------

=== conversation_goals_room ===
// scene: "Conversation Goals Room"

// A fresh case every visit: nothing told yet, every scene ready to play.
~ case_notes = ""
~ case_scenes = 0
~ told_victim = false
~ told_suspect = false
~ told_theory = false

# media_from: detective
# media: case_files_00006_.jpeg
// THE RESTING PICTURE goes up here, BEFORE the conversation — not on the
// conversation beat. That beat is read again every time a goal's stitch
// comes back, and a # media: on it would swap the stitch's picture straight
// back off the screen.

[This room is one open conversation about a case. Just talk — {detective} will ask what you make of it. Three things set off a scene written in advance: ask about [[the victim]], ask about [[the suspect]], or ask what {detective} [[thinks happened]]. Each plays once, then the talk carries on where it was.]
...
// The narrator names the three goals out loud because this is a museum.
// A real story usually keeps them hidden — the point of a goal is that the
// player finds it by talking.
-> talk

= talk
# speaker: detective
# type: conversation
# max_exchanges: 6
# after_exchanges: 6 -> time_up
// Six lines for the visitor, then the hard cut. A line that meets a goal
// counts as one of the six like any other.

# on_reply: decide
// THE SWITCH. Without it the # option: lines below would be ignored and
// every line would get the ordinary reply.

# option: victim, asks about the victim or the shop owner or how he is doing -> about_victim
# option: suspect, asks who did it or whether there is a suspect -> about_suspect
# option: theory, asks the detective what they think happened -> own_theory
// One goal per line: a short label, then WHAT THE VISITOR DOES, then the
// stitch to play. Describe an action ("asks about the victim"), not a topic
// ("the victim") — the check is cautious on purpose and only fires when the
// line clearly does the thing. There is no catch-all to write: a line that
// meets no goal simply gets the ordinary reply.

# beat: You are thinking a live case through out loud with the visitor. All they know so far: yesterday at closing time the owner of the Calder Street pawnshop was found dazed behind his counter, and a brass pocket watch was gone from the window. Open by telling them exactly that much. After that, answer what they just said in a line or two and put ONE question to them about the case — what they would check first, who they would talk to, what bothers them about it. Do not invent facts about the victim, a suspect or your own theory beyond what is written here. $case_notes$
// $case_notes$ is empty at first. Each goal's stitch adds its piece of the
// file to it, and because this beat is read again on the way back, every
// later reply has what was already told. That is the whole "knowledge on
// demand" mechanism: nothing in the prompt until asked, then it stays.

+ [That's enough of the case] -> wing_dialogue
// Keep a button: the manual way out, and the fallback if a goal is missed.

= about_victim
{ told_victim: -> talk }
// ONCE-ONLY. A stitch that goes back without speaking leaves the visitor's
// line to the ordinary reply — so a second question about the victim is
// just conversation, answered from $case_notes$. (A stitch's own name is
// also its visit count: { about_victim > 1: -> talk } is the same guard for
// a scene that should play once per STORY. A flag reset at the room's door
// makes it once per VISIT.)
~ told_victim = true
~ case_scenes = case_scenes + 1
~ case_notes = case_notes + " " + case_victim
# media: case_files_00001_.jpeg
// "If they ask about the victim, show the open file": the stitch's picture.
# speaker: detective
# max_exchanges: 0
# beat: They asked about the victim. Open the file and tell them in your own words, two or three sentences, ending on the detail that bothers you. $case_victim$
-> talk
// The divert back IS the resume: no new opening line, the count carries on.
// Deliberately no `...` before it — a goal's stitch already plays as its own
// moment, and a pause here would add a tap and clear the box.

= about_suspect
{ told_suspect: -> talk }
~ told_suspect = true
~ case_scenes = case_scenes + 1
~ case_notes = case_notes + " " + case_suspect
# media: case_files_00005_.jpeg
# speaker: detective
# max_exchanges: 0
# beat: They asked who did it. Tell them who the obvious suspect is in your own words, two or three sentences, ending on the detail that does not fit. $case_suspect$
-> talk

= own_theory
{ told_theory: -> talk }
~ told_theory = true
~ case_scenes = case_scenes + 1
~ case_notes = case_notes + " " + case_theory
# stat: detective, standing, +2
// A goal's stitch is ordinary Ink, so anything a scene can do, a goal can
// set off: here, being asked for an opinion moves the detective's standing.
# media: case_files_00004_.jpeg
# speaker: detective
# max_exchanges: 0
# beat: They asked what YOU think. People rarely ask — let it show that you like it. Give your theory in two or three sentences. $case_theory$
-> talk

= time_up
// The sixth line lands here instead of getting an ordinary reply.
# media: case_files_00007_.jpeg
# speaker: detective
# max_exchanges: 0
# beat: You have a witness waiting downstairs. Answer what they just said in a few words, close the file, and tell them that thinking out loud with them helped.
...
[That was ONE conversation. You set off {case_scenes} of its 3 written scenes — the victim, the suspect, the theory. Each is a stitch with its own picture and direction; when it finished, the talk picked up where it left off. Everything else you said got an ordinary answer and a question back. Open the Transparency Pane to see each of your lines being checked against the goals.]
+ [Back to Dialogue Wing menu] -> wing_dialogue
+ [Return to hub] -> hub
