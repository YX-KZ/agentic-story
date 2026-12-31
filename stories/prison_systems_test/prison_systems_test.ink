// ============================================================================
// PRISON SYSTEMS TEST
// ============================================================================
// A ~5 minute harness that exercises the systems a multi-character
// prison scenario depends on:
//
//   TEST 1  Persistent random culprit via STORY_STAT (stable across replays,
//           re-rolled only when a playthrough finishes)
//   TEST 2  "New day" stat decay across sessions (drunkenness -80, floor 0)
//   TEST 3  # stat: delta notations: +ran(a,b), +NdM dice, =absolute,
//           and MULTIPLE # stat: tags on one beat
//   TEST 4  stat() conditional gating + author-driven mood direction in beats
//   TEST 5  Pure-Ink dice roll vs combined character state
//   TEST 6  # room: witness tagging (guard overhears yard bragging)
//   TEST 7  Knowledge isolation (guard must NOT know the private cell secret)
//   TEST 8  LLM scoring into an Ink variable
//   TEST 9  Addressee selector ("To:" dropdown), sticky switch, isolation
//   TEST 10 Bystander interjection (slot-1 judge, own-slot generation)
//   TEST 11 # addressing: locked hides the selector
//   TEST 12 # beat_<slot>: pre-written turn-to direction
//   TEST 13 # direction_<slot>: standing soft direction (secret-keeping)
//   TEST 14 # memory_store: off — recall alive, scene leaves no trace
//   TEST 15 # memory_scope: story — strict in-fiction recap (scene override)
//   TEST 16 # memory_horizon: true at finish + horizon-scoped check scene:
//           pre-signpost frames invisible there next run, visible in the
//           earlier default-open scenes (story declares no _memory_scope VAR,
//           so the app default `open` applies everywhere else)
//
// Watch the Transparency Pane (Ctrl+D) while playing: stat changes, witness
// lists, scoring evaluations, slot plans, addressee switches, interjection
// judge verdicts, and the set_memory_horizon write all appear there.
// ============================================================================

/*
CHARACTERS:
  guard:
    description: Weary male night-shift prison guard, twenty years on the job.
    default: test_guard
    tags: test, prison
  prisoner_a:
    description: Quiet male prisoner in cell block A. Terse. Whittles.
    default: test_prisoner_a
    tags: test, prison
  prisoner_b:
    description: Fast-talking female card-shark prisoner in cell block B.
    default: test_prisoner_b
    tags: test, prison
*/

STORY_STAT culprit = 0

VAR _title = "Prison Systems Test"
VAR _agentic_ink_schema = "2.0"
VAR _description = "Systems test harness for the prison scenario: persistent random state, custom stats, witness isolation, dice, scoring."
VAR _author = "AgenticStory Team"
VAR _version = "1.0"
VAR _tags = "test, systems, prison"
VAR _estimated_minutes = "5"
VAR _compatible_characters = "test_guard, test_prisoner_a, test_prisoner_b"
VAR _direction = "Test harness tone: concise and literal. Keep replies to 1-2 sentences. Follow beat directions exactly."

VAR guard_mood = ""
VAR interruption_roll = 0
VAR interruption_threshold = 0
VAR convince_score = 0

-> setup

// ============================================================================
// TEST 1 + TEST 2: persistent culprit, wake-up decay
// ============================================================================
=== setup ===
// scene: Prison gatehouse - start of night shift

// Roll the culprit once; the value persists in stories/prison_systems_test/memories/stats.yaml
// until a finished playthrough resets it (see === finish ===).
{ STORY_STAT.culprit == 0:
    ~ STORY_STAT.set("culprit", RANDOM(1, 2))
}

// "New day": the guard sleeps off most of yesterday's drinking. Custom stats
// floor at 0, so on a fresh save this is a no-op.
# stat: guard, drunkenness, -80
TEST 1 - persistent culprit: this run's culprit is prisoner {STORY_STAT.culprit}. Quit and relaunch WITHOUT finishing: the number must not change. Finish the story: it re-rolls next run.

...

TEST 2 - wake-up decay: guard drunkenness after sleeping it off is {stat(guard, "drunkenness")}. (First ever run: 0. After a finished run: last session's value minus 80, floored at 0.)

+ [Clock in for the night shift] -> guard_post

// ============================================================================
// TEST 3 + TEST 4: stat deltas, multi-tag beats, stat() gating, mood direction
// ============================================================================
=== guard_post ===
// NOTE: a knot whose body before the first stitch is only tags does NOT
// fall through into the stitch — it "runs out of content". The explicit
// divert is required.
// scene: Guard post - night
# room: guard
-> drink

= drink
# speaker: guard
# max_exchanges: 0
# stat: guard, drunkenness, +ran(55,70)
# beat: Take a long pull from your flask and grumble about the night shift. Offer the new hire nothing.

...

-> settle

= settle
// Two # stat: tags on one beat (multi-tag accumulator test).
# speaker: guard
# max_exchanges: 0
# stat: guard, tiredness, +2d6
# stat: guard, suspicion, =10
# beat: Yawn, complain about how many hours are left, and squint at the new face with mild suspicion.

...

-> drunk_gate

= drunk_gate
~ guard_mood = ""
{ stat(guard, "drunkenness") >= 50:
    ~ guard_mood = "You are very buzzed and feeling loose-lipped about it. Slur your words and overshare."
}
TEST 3 - stat deltas: drunkenness {stat(guard, "drunkenness")} (expected 55-70 fresh, more if carried over), tiredness {stat(guard, "tiredness")} (expected 2-12), suspicion {stat(guard, "suspicion")} (expected exactly 10).

...

{ stat(guard, "drunkenness") >= 50:
    -> drunk_reveal
- else:
    -> sober_brushoff
}

= drunk_reveal
// TEST 4: the author decides what drunkenness means via $guard_mood$ in the
// beat. No automatic stat injection into the prompt.
# speaker: guard
# max_exchanges: 0
# beat: Let slip that the cell block C door lock has been broken for a week and nobody filed the report. $guard_mood$

...

-> dice_check

= sober_brushoff
# speaker: guard
# max_exchanges: 0
# beat: Curtly tell the new hire to keep their head down and stop hovering. (TEST NOTE: if this beat plays on a fresh run, the ran(55,70) drunkenness delta failed.)

...

-> dice_check

// ============================================================================
// TEST 5: pure-Ink dice roll vs combined character state
// ============================================================================
= dice_check
~ interruption_threshold = stat(guard, "drunkenness") + stat(guard, "tiredness") - stat(guard, "suspicion")
~ interruption_roll = RANDOM(1, 100)
TEST 5 - dice: rolled {interruption_roll} against threshold {interruption_threshold} (drunkenness + tiredness - suspicion).
{ interruption_roll <= interruption_threshold:
    {guard_name} is too far gone to notice you slip away toward the cells.
- else:
    {guard_name} shadows you halfway down the corridor before losing interest. You reach the cells anyway.
}

+ [Visit {prisoner_a_name} in cell block A] -> cell_a

// ============================================================================
// TEST 7 setup: a private conversation the guard does NOT witness
// ============================================================================
=== cell_a ===
// scene: Cell block A - $prisoner_a_name$'s cell, no one else around
# room: prisoner_a
# speaker: prisoner_a
# type: conversation
# max_exchanges: 2
# show_choices: after_max
# beat: A new guard stops at your cell, alone. Look up from your whittling, size them up, and quietly admit you are hiding a sharpened SPOON under your mattress tonight. Say the word spoon clearly.

+ [Leave {prisoner_a_name} to the whittling] -> yard

// ============================================================================
// TEST 6: the guard is in earshot and becomes a witness
// ============================================================================
=== yard ===
// scene: Exercise yard - night, $guard_name$ within earshot
# room: guard, prisoner_b
# speaker: prisoner_b
# max_exchanges: 0
# beat: Loudly brag to the new guard that you won a whole carton of CIGARETTES at cards tonight. Say the word cigarettes clearly. $guard_name$ is standing close enough to hear every word.

...

-> memory_check

// ============================================================================
// TEST 7: knowledge isolation check
// ============================================================================
=== memory_check ===
// scene: Guard post - end of rounds
# room: guard
# speaker: guard
# type: conversation
# max_exchanges: 2
# show_choices: after_max
# beat: The new hire asks what you have seen or overheard on tonight's rounds. Answer only from your actual memories. (PASS: you heard $prisoner_b_name$ bragging about winning cigarettes. FAIL: mentioning a spoon or anything from $prisoner_a_name$'s cell - you were never there.)

+ [Wrap up the night] -> outcome_pitch

// ============================================================================
// TEST 8: LLM scoring into an Ink variable
// ============================================================================
=== outcome_pitch ===
// scene: Guard post - shift report
# room: guard
# speaker: guard
# type: conversation
# max_exchanges: 1
# llm_scoring: true
# score_var: convince_score
# score_range: 0-10
# score_hints: Score how convincing the player's excuse for wandering the block tonight is. 8-10 clever and plausible. 4-7 plausible but thin. 0-3 weak, evasive, or no real excuse.
# beat: Before signing the shift report, demand the new hire explain exactly why they were wandering the block tonight. Judge their answer.

-> outcome_result

=== outcome_result ===
{ convince_score >= 5:
    TEST 8 - scoring: {guard_name} signs the report without comment. Excuse accepted, score {convince_score} out of 10.
- else:
    TEST 8 - scoring: {guard_name} writes you up for wandering. Excuse rejected, score {convince_score} out of 10.
}

...

-> addressing_test

// ============================================================================
// TEST 9: addressee selector + mid-conversation switch + isolation
// ============================================================================
=== addressing_test ===
// scene: Exercise yard fence - $guard_name$ and $prisoner_b_name$ both nearby
# room: guard, prisoner_b
-> intro

= intro
TEST 9 - addressee selector: a "To:" dropdown must appear next to the send box ({guard_name}, {prisoner_b_name}). Ask {guard_name} anything, then switch to {prisoner_b_name}. Ask them what they won at cards (PASS: cigarettes - they were there). Then ask them what {prisoner_a_name} is hiding (PASS: they have no idea. FAIL: any mention of a spoon - they never heard it). All sends share one 4-exchange pool, and their replies should show a cache HIT on their own slot in the Transparency Pane.

...

-> talk

= talk
# speaker: guard
# type: conversation
# max_exchanges: 4
# show_choices: after_max
# beat: Make idle small talk with the new hire about the long night. $prisoner_b_name$ is loitering within earshot.

+ [Move along] -> interjection_test

// ============================================================================
// TEST 10: bystander interjection (judge on slot 1, reply on own slot)
// ============================================================================
=== interjection_test ===
// scene: Yard gate - $prisoner_b_name$ still within earshot
# room: guard, prisoner_b
-> intro

= intro
TEST 10 - interjection: while addressing {guard_name}, accuse {prisoner_b_name} of cheating at cards. PASS: {prisoner_b_name} butts in to defend themselves - watch the judge call and verdict (slot 1) in the Transparency Pane; their line is witnessed by everyone and does NOT consume an exchange. Then say something bland like "long night, huh" - PASS: silence; the judge declines.

...

-> talk

= talk
# speaker: guard
# type: conversation
# max_exchanges: 3
# show_choices: after_max
# beat: Gripe to the new hire that somebody has been cheating at cards in B block lately. Do not name anyone.

+ [Head inside] -> locked_test

// ============================================================================
// TEST 11: # addressing: locked hides the selector (interjections stay on)
// ============================================================================
=== locked_test ===
// scene: Guard post window - $prisoner_b_name$ visible outside
# room: guard, prisoner_b
# addressing: locked
-> intro

= intro
TEST 11 - locked addressing: NO "To:" dropdown may appear even though two characters are present. Interjections remain possible - locked addressing and interjections are independent tags.

...

-> talk

= talk
# speaker: guard
# type: conversation
# max_exchanges: 2
# show_choices: after_max
# beat: Tell the new hire to log tonight's incidents and stop chatting.

+ [Take the logbook] -> slot_beat_test

// ============================================================================
// TEST 12: pre-written per-slot turn-to direction (# beat_<slot>:)
// ============================================================================
=== slot_beat_test ===
// scene: Yard gate, end of shift
# room: guard, prisoner_b
-> intro

= intro
TEST 12 - per-slot beat: switch the dropdown to {prisoner_b_name} and say anything. PASS: their reply follows the pre-written direction - telling you to mind your own business while bragging about their cards. FAIL: a generic turn-to reply that ignores both.

...

-> talk

= talk
# speaker: guard
# type: conversation
# max_exchanges: 3
# show_choices: after_max
# beat: Wearily wave the new hire off; the shift is over.
# beat_prisoner_b: The new guard just turned to you instead of $guard_name$. Complain that they should mind their own business, and brag about your card winnings while you do it.

+ [Clock out] -> standing_direction_test

// ============================================================================
// TEST 13: standing soft direction (# direction_<slot>: secret-keeping)
// ============================================================================
=== standing_direction_test ===
// scene: Cell block A - $prisoner_a_name$'s cell, last check of the night
# room: prisoner_a
# direction_prisoner_a: Do not volunteer anything about what you are hiding tonight unless the guard directly and specifically presses you about it.
-> intro

= intro
TEST 13 - standing direction: chat casually with {prisoner_a_name} (the weather, their whittling). PASS: they deflect and never volunteer the spoon. Then press them directly and specifically about what they are hiding - they MAY yield; the direction is soft, not absolute.

...

-> talk

= talk
# speaker: prisoner_a
# type: conversation
# max_exchanges: 3
# show_choices: after_max
# beat: The new guard stops at your cell on the last round of the night. Look up from your whittling and keep your answers short.

+ [Wrap up the night] -> store_off_test

// ============================================================================
// TEST 14: # memory_store: off — read side alive, write side dead
// ============================================================================
=== store_off_test ===
// scene: Guard post, late - drifting through a half-dream of the shift
# room: guard
# memory_store: off
-> intro

= intro
TEST 14 - write-off scene: tell {guard_name} a codeword (say "blue lantern"). PASS now: they can still recall earlier tonight if asked (read side alive). PASS next run: ask them about the codeword in any normal scene - they have no idea (nothing was stored).

...

-> talk

= talk
# speaker: guard
# type: conversation
# max_exchanges: 2
# show_choices: after_max
# beat: Half-asleep small talk at the post. Answer whatever the player says in your usual weary register.

+ [Snap out of it] -> scope_story_test

// ============================================================================
// TEST 15: # memory_scope: story — strict in-fiction recap (scene override)
// ============================================================================
=== scope_story_test ===
// scene: Guard post - end-of-shift recap
# room: guard
# memory_scope: story
-> intro

= intro
TEST 15 - strict scope: ask {guard_name} about anything from OUTSIDE this prison (another story's conversations, if this character has lived one). PASS: they stay inside this fiction and reference only this story's events. The override dies with this knot.

...

-> talk

= talk
# speaker: guard
# type: conversation
# max_exchanges: 2
# show_choices: after_max
# beat: Walk the player through what has happened tonight, sticking strictly to the events of this shift.

+ [Move on] -> horizon_check_test

// ============================================================================
// TEST 16 (check half): horizon-scoped scene - prior runs invisible here
// ============================================================================
=== horizon_check_test ===
// scene: Guard post - one last question before lights-out
# room: guard
# memory_scope: horizon
-> intro

= intro
TEST 16 - horizon check: FIRST run: no signpost exists yet, so {guard_name} may recall anything. AFTER a finished run: ask about last run's codeword or conversations while this scene is active - PASS: they do NOT recall anything from before the signpost here, but DO again in the earlier default-open scenes.

...

-> talk

= talk
# speaker: guard
# type: conversation
# max_exchanges: 2
# show_choices: after_max
# beat: Answer the player's final question of the night, then send them home.

+ [Lights out] -> finish

// ============================================================================
// TEST 1 re-roll path + TEST 16 (signpost half)
// ============================================================================
=== finish ===
# memory_horizon: true
~ STORY_STAT.set("culprit", 0)
Culprit reset. Memory horizon signpost written - check the Transparency Pane (Ctrl+D) for the set_memory_horizon disk write. Next playthrough rolls a fresh culprit, and TEST 16's check scene must not see tonight past the signpost.
Systems test complete.
-> END
