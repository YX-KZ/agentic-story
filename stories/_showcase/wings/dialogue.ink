// THE INK GALLERY — wings/dialogue.ink
// The Dialogue Wing's menu and the rooms that are its stitches. Its other rooms
// are knots in wings/conversation.ink and wings/monologue.ink (all INCLUDEd).

// ============================================================================
// SECTION 4: DIALOGUE WING - Conversation Systems
// Features: # type: monologue/conversation, # max_exchanges, # show_choices,
//           # goal, # goal_choice, # after_exchanges, # on_reply + # option
//           (conversation goals), # llm_scoring, # score_var, # score_range,
//           # score_hints, # standing_target, # trait_observer, # no_memory
// ============================================================================

=== wing_dialogue ===

{ not visited_dialogue:
    ~ visited_dialogue = true
    ~ wings_visited = wings_visited + 1
    ~ badges += dialogue_badge
}

# speaker: guide
# max_exchanges: 0
// scene: "Dialogue Wing - Conversation Systems"
# beat: Welcome them to the Dialogue Wing. This is where the LLM really shines. There are ten rooms: Monologue, Conversation, Conversation Goals (one open talk that sets off written scenes when the visitor brings up the right thing), Small Talk (a character who keeps chatting while the player decides), Goal Detection, Rules Briefing (a generated list you can question), Standing Direction (a character dealt a secret brief), Scoring, Memory, and Text Styling. Suggest they start with monologue.

+ [Monologue Room] -> monologue_room
+ [Conversation Room] -> conversation_room
+ [Conversation Goals Room] -> conversation_goals_room
+ [Small Talk Room] -> small_talk_room
+ [Goal Detection Room] -> goal_room
+ [Rules Briefing Room] -> rules_briefing_room
+ [Standing Direction Room] -> standing_direction_1
+ [Scoring Room] -> scoring_room
+ [Memory Room] -> memory_room
+ [Text Styling Room] -> styling_room
+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Goal Detection Room
// Features: # goal, # goal_choice, # show_choices: after_max (fallback button),
//           # media: with a speaker-scoped file name
// ----------------------------------------------------------------------------

= goal_room
// scene: "Goal Detection Room"

# speaker: detective
# media: case_files_00005_.jpeg
// A PICTURE OF THE SPEAKER. A bare file name is looked up in the speaker's
// own folder first, so each of the detective's rooms in this wing names one
// of her shots. # media: is knot-sticky: the picture stays through the room's
// stitches (and the wing menu) until a sibling stitch names a different file.
# type: conversation
# max_exchanges: 2
// max_exchanges: 2 pairs with show_choices: after_max below to keep the manual
// choices HIDDEN until the player has had two exchanges. Goal detection still
// auto-fires the instant the goal is met (it doesn't need the button visible),
// so a clear, well-phrased answer ends the room without ever seeing a button.

# show_choices: after_max
// after_max hides the choices until isPastMaxExchanges (here, 2 exchanges).
// That makes "[I understand goal detection!]" a FALLBACK — it appears only if
// the player struggles to phrase understanding (spelling, or a weak LLM that
// can't detect the goal), letting them click it manually instead.

# goal: get the visitor to say they understand how goal detection works
// # goal: describes what the LLM is looking for in the player's responses.
// When the LLM detects the player has met this goal, it triggers goal_choice.

# goal_choice: [I understand goal detection!]
// # goal_choice: [text] specifies which choice is AUTO-SELECTED when the goal is met.
// The text must EXACTLY match one of the choices below (including brackets).
// When goal detection fires, the detective's acknowledging reply (the line the
// player reads just before this) IS the "goal reached" statement — so the
// auto-selected choice's label is NOT spoken or recorded as a player line, and
// the branch simply routes to the next-steps menu. (No second "I understand".)

# beat: Explain goal detection in two sentences: the system watches what they type and automatically triggers the next step the moment it detects the goal — no menu click needed. Then put ONE direct question to them and stop: "Do you understand how goal detection works? Tell me in your own words." If they ask something instead of answering, answer in one line and repeat the question plainly — do not wander off it. The instant they express understanding, acknowledge it warmly and point out that the system just caught their meaning and moved things along.

* [I understand goal detection!]
    // Hidden until 2 exchanges (show_choices: after_max), then shown as a manual
    // fallback. Goal detection also auto-fires it the moment the player types
    // understanding. Either way, route to the menu — the acknowledgment already
    // happened in the detective's reply above.
    -> goal_menu

* [Skip this exhibit] -> wing_dialogue

// The "what next?" menu after the goal is reached is the top-level knot
// goal_menu (below the wing), NOT a stitch here — see its header for why.

// ----------------------------------------------------------------------------
// Stitch: Rules Briefing Room — the "generated list you can question" shape
// Features: opener beat + authored follow-up + RESPONSE-beat Q&A + goal
//           + # timer_idle: (the silence clock — auto-advance on a lull)
// Background: authoring-kit/docs/reference/concepts/dialogue-scenes.md and
// authoring-kit/docs/reference/tags/timer_idle.md.
//
// The non-obvious part is INVISIBLE in the ink: because the opener segment
// ends in a plain divert (NO `...`), the engine collects this stitch AND
// rules_qa below in ONE pipeline pass. That parks rules_qa's beat as the
// RESPONSE beat — the detective never speaks it unprompted; it becomes the
// direction every typed question is answered under. The player just sees
// one continuous screen: generated list, tap, "Any questions?", then an
// open input + a skip button.
//
// One more out-of-character beat up front explains the # timer_idle: tag
// in plain terms (see below) — left purely to Vale, it only ever comes up
// obliquely in the wrap-up line when the clock actually fires, which never
// tells the player typing resets it.
// ----------------------------------------------------------------------------

= rules_briefing_room
// scene: "Rules Briefing Room"

[One thing about this room before Vale gets going: once the Q&A opens below, there's a quiet countdown running. It only ticks down in silence — if you're genuinely typing a question, it waits for you. Typing anything resets it. It's just there to move the story along if you'd rather not ask anything.]
...
// Plain, unquoted narration — nameless, no nameplate — shown before any
// # speaker: tag (same "prose before the beat tags" pattern as the Text
// Styling Room further down). OUT-OF-CHARACTER on purpose: a UI note, not
// a line Vale says, so it can be flatly explicit about the mechanic instead
// of leaving it to an in-character aside.

# speaker: detective
# media: case_files_00001_.jpeg
# max_exchanges: 0
// max_exchanges: 0 — the opener speaks ONCE (the condensed list), then the
// walk continues straight into rules_qa. It does NOT open a conversation.

# beat: Brief the visitor on the museum's house rules as a short numbered list they can skim in seconds — no flash photography, don't touch the exhibits, the gift shop only takes exact change. Keep it tight; no small talk.

"Any questions?"
// audit-ok: beat-prose
// Quoted prose written AFTER the beat's tags. Document-order playout (rule
// 1.1) holds it back: the generated list plays first, then ONE tap appends
// this line beneath it, under the detective's nameplate — instant, no LLM.
// The quotes are the attribution SIGNAL (speaker, not narration) and are
// stripped on display.
// (The audit-ok marker above declares that extra tap intentional — it is
// the "read the list, then get asked" rhythm this room demonstrates.)

-> rules_qa
// Deliberately NO `...` before this divert, even though one usually follows
// a speak-once beat. A `...` here would arm the stack clear (the next tap
// wipes the list off the screen) AND split the pipeline walk, so rules_qa's
// beat would generate an unprompted second line instead of parking as the
// response beat. Plain divert = append + parked Q&A.

= rules_qa
// The player never notices this stitch: same knot, so the screen APPENDS
// (the text box clears on a knot change and appends within a knot), and the
// beat below does not speak by itself — it answers.

# max_exchanges: 8
# show_choices: always
// The skip button stays visible the whole time, next to the open input.

# timer_idle: short -> rules_moving_on
// THE SILENCE CLOCK (# timer_idle:). Unlike a
// hard gate (# timer: short -> ...), which would fire mid-exchange and talk
// over an active conversation, this counts down only in TRUE silence:
//   - typing in the input resets it to full (the bar refills as you type);
//   - while the detective is generating or a reply is revealing, it is
//     pinned at full — silence counts from the moment the reply finishes;
//   - hiding the UI (full-picture mode) pauses it; coming back resumes it;
//   - wheel aiming, mouse movement, and taps deliberately do NOT reset it.
// So a flowing Q&A never gets interrupted, but a short quiet spell (the
// player's "short" range in Settings → You → Timers; 8–15 s by default) means the
// visitor is done — the story moves to rules_moving_on, whose beat breaks
// the silence. Stitch-scoped by default: clicking the button or hitting the
// goal retires the clock with the stitch. Keep the button: it is the manual
// exit AND the fallback on engines that ignore this tag.

# goal: the visitor says they have no questions or is ready to move on
# goal_choice: [No questions — moving on]
// Typing a clear "no" auto-fires the button: the goal-completing reply
// plays and pauses (readable), the next tap advances. Hesitant players can
// always click the button manually.

# beat: The visitor may ask about the house rules you just listed. Answer each question specifically and briefly — real answers, not deflections. If they seem satisfied, invite them onward.

+ [No questions — moving on] -> wing_dialogue

= rules_moving_on
// The silence broke the lull: same knot again, so this beat's line APPENDS
// under the whole Q&A. The clock's destination is deterministic, so the
// predictive beat cache usually has this line pre-generated — it appears
// the instant the timer fires.
# max_exchanges: 0
# beat: The visitor has gone quiet — take it as a "no questions", wrap up the briefing warmly in one line, and point them back to the wing.
...
-> wing_dialogue

// ----------------------------------------------------------------------------
// Stitch: Scoring Room
// Features: # llm_scoring, # score_var, # score_range, # score_hints,
//           # standing_target, # trait_observer
// ----------------------------------------------------------------------------

= scoring_room
// scene: "Scoring Room"
~ pre_standing = standing(detective)
// Snapshot the detective's standing BEFORE the scored conversation so the
// result screen can show exactly what the judge moved (and by how little).

[The LLM will grade your open-ended responses. The rubric: +3 for asking thoughtful questions about the case, +3 for showing empathy for the detective's work, +2 for a creative observation, +2 for being genuinely engaged; -2 for being dismissive, -2 for rushing. Scores are clamped to 0-10.]
...
// Plain, unquoted narration — nameless, no nameplate — shown before any
// # speaker: tag, with a `...` so it plays as its own tap before the
// conversation opens (same shape as the Rules Briefing Room's note). It
// restates the # score_hints: rubric below word for word: the judge reads
// the tag, the visitor reads this. Keep the two in sync when editing.

# speaker: detective
# media: case_files_00004_.jpeg
# type: conversation
# max_exchanges: 4
// Four exchanges, not two: the opener spends one on laying out the case, so
// the visitor needs room to ask questions and reason before the cut. With
// two exchanges the case landed in the detective's LAST line and the judge
// scored two lines of small talk — 0 or 3 every time (field report
// 2026-11-09). Size max_exchanges to what the rubric asks the player to do.

# llm_scoring: true
// # llm_scoring: true enables LLM evaluation of the conversation.
// When the conversation ENDS (exiting choice, # after_exchanges cut, or
// the chat winding down), a NEUTRAL judge on the helper slot — never the
// character — reads the scene direction, the full transcript, and your
// score_hints, and returns structured scores. Once per conversation. The
// full judge prompt and its reply are in the Transparency Pane (Ctrl+D)
// under "scoring".

# score_var: persuasion_score
// # score_var: names the Ink variable where the POINTS score is stored.
// After scoring, this variable is set via engine.setVariable().

# score_range: 0-10
// # score_range: defines the valid range for the points score.
// The LLM's score is clamped to this range.

# score_hints: Award points for: +3 asking thoughtful questions about the case, +3 showing empathy for the detective's work, +2 making creative observations, +2 being genuinely engaged. Deduct: -2 for being dismissive, -2 for rushing.
// # score_hints: is REQUIRED and is the judge's rubric, followed
// literally. Be specific with point values.

# standing_target: detective
// # standing_target: OPTS the detective's standing in as a judged outcome.
// The judge returns a SEPARATE relationship delta (not the points score!),
// hard-clamped to -5..+5, applied through the same Bridge pipeline as an
// authored `# stat: detective, standing, +N` — logged, persisted, and
// visible in the Transparency Pane. Judged chats NUDGE a relationship;
// big dramatic swings stay authored with # stat:.

# trait_observer: detective
// # trait_observer: means this character is forming impressions of the
// player. The judge adds a hidden_scores object — personality traits it saw
// (curious, empathetic, dismissive, ...), each -3..+3 — and every non-zero
// trait is written as a custom stat on the observer (`# stat: detective,
// curious, +2` in effect): persisted to the character's state file, readable
// later with stat(detective, "curious"), visible in the Transparency Pane.
// Nothing is shown to the player here — that is the point of "hidden".

# beat: You're testing the scoring system. Open by laying out an unsolved case in two or three concrete sentences — a locked fourth-floor office, rain tracked across the carpet though the window was found shut, a ledger missing from an otherwise untouched safe — then ask the visitor what they make of it. In the exchanges that follow, answer their questions with one new detail each, and press them to reason from the evidence. Judge their analytical skills: be open-minded but evaluative.
// The case lives in the direction, not in the character file, so any cast
// detective tells the same puzzle and the rubric above has something to
// grade. Name the role ("the detective"), never the default character.

// After conversation ends, scoring happens, then flow continues:
-> scoring_result

= scoring_result
// Check the score that was set by LLM scoring
{ persuasion_score >= 7:
    The detective nods approvingly. "Impressive analysis."
    [SCORE: {persuasion_score}/10 - Excellent]
- else:
    { persuasion_score >= 4:
        The detective considers your words. "Not bad."
        [SCORE: {persuasion_score}/10 - Decent]
    - else:
        The detective looks unimpressed.
        [SCORE: {persuasion_score}/10 - Needs work]
    }
}
// The second, separate judged outcome: the standing delta (clamped ±5).
{ standing(detective) != pre_standing:
    [STANDING: {pre_standing} → {standing(detective)} — the judge moved {detective}'s standing by {standing(detective) - pre_standing}. Points and standing are separate judged outcomes; this one persists to {detective}'s state file.]
- else:
    [STANDING: unchanged at {pre_standing} — the judge saw nothing relationship-moving. Points and standing are separate judged outcomes.]
}
[TRAITS: the third judged outcome is silent by design — any personality traits the judge noticed went into {detective}'s state file as hidden custom stats (# trait_observer). Open the Transparency Pane to see which, and what the judge was actually shown.]
...
+ [Next: Memory Room] -> memory_room
+ [Back to Dialogue Wing menu] -> wing_dialogue

// ----------------------------------------------------------------------------
// Stitch: Text Styling Room
// Features: built-in voices !!yell!! / ((whisper)) / [[key term]], a custom
//           @style@ from the STYLES block, and LLM-generated markup via a beat.
// ----------------------------------------------------------------------------

= styling_room
// scene: "Text Styling Room"

// The lines below use the inline styling markup. It is parsed by the DISPLAY
// layer, not Ink — the preprocessor leaves it as literal text, and the flanking
// rule keeps ordinary punctuation (like a plain Wow!!) unstyled. The renderer
// turns it into bold/size/color/italic and the floating whisper effect.
The same markup works in authored prose and in generated dialogue. Watch:
A shout looks like this: !!HALT — WHO GOES THERE!!
A whisper looks like this: ((please, keep your voice down))
A key term looks like this: the [[Sunblade]].
A custom style, declared up in the STYLES block: @ghost@a chill in the air@@.
...

# speaker: detective
# media: office_00001_.jpeg
# max_exchanges: 0
# beat: Demonstrate the delivery markup in your own voice — bark an order to halt wrapped in !!double exclamation marks!!, drop to a wary whisper wrapped in ((double parentheses)), then name the one clue that matters wrapped in [[double square brackets]]. One or two sentences.
...

+ [Back to Dialogue Wing menu] -> wing_dialogue
+ [Return to hub] -> hub
