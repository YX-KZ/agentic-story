/*
CHARACTERS:
  coach:
    description: A strength-and-conditioning coach who runs the session, adapts to requests, and knows the difference between tired and hurt.
    default: reyes_mendez_coach
    cast: story
    tags: fitness, coach
    requires: transitions
*/

// ============================================================================
// COACH WORKOUT — the demo for the LLM-decision pattern (Agentic Ink 1.3).
//
// The split: this STORY owns the workout PLAN — sets, reps, phases, coaching
// arc. The CHARACTER (this story's own cast member, in
// characters/reyes_mendez_coach/ beside this file — the player can add him to
// their library with "Add to My Characters") owns the EXERCISES — each one an
// outfit with a short spoken `label`, a broad `fits` routing hint, and
// captioned images. The LLM bridges
// them at runtime, so this exact story works unchanged for a coach with 2
// exercises or 10.
//
// The routed doors:
//   - the player NAMES one   → # outfit_request: $said$  (exact or substitute)
//   - the player says "you pick" → route to coach_picks (# outfit_request:
//     with an authored directive)
//   - questions/small talk route explicitly back to the chat hub
//   - stopping/pain route before capability resolution
// A domain request the selector cannot resolve takes # on_unresolved: to a
// parked clarification beat instead of guessing an exercise.
//
// Free text is deliberate: a button saying "jumping jacks" on a coach who
// doesn't have them is a feel-bad; typed text lets the coach SAY "no jumping
// jacks here, but rowing hits everything too" ($coach_request_reason$).
//
// Pattern notes (authoring-kit/docs/recipes/route-typed-input.md):
//   - # decide: / # outfit_request: knots are contentless logic knots ending
//     in a fallback divert — the handler jumps on a match, the
//     fallback covers no-match.
//   - The beat that reads $coach_request_*$ lives in the knot the request
//     knot diverts to: $var$ expansion happens before the async handler
//     writes, so same-step reads would be stale.
//   - # shot: hints on the framed sets (fresh vs. final); bare # shot: on the
//     middle sets matches the coach's generated line (tone-tracked image).
//   - # media_next everywhere else: the next image in the folder of what the
//     coach is wearing, on screen at once with no matching step.
// ============================================================================

// ---- Story metadata --------------------------------------------------------
VAR _title = "Coach Workout"
VAR _agentic_ink_schema = "2.0"
VAR _description = "Ask for any exercise in your own words. Your coach finds a match, swaps in something close, or calls your bluff, then takes you through it set by set."
VAR _author = "AgenticStory Team"
VAR _version = "1.1"
VAR _tags = "demo, workout, fitness, coach, decide, outfit_request, metronome"
VAR _estimated_minutes = "10"
VAR _compatible_characters = "reyes_mendez_coach"
VAR _content_warnings = ""
VAR _direction = "A grounded training session. The coach is direct and economical; effort is respected, excuses are not, and real pain stops everything."

// ---- The workout plan (STORY-owned) ----------------------------------------
VAR sets = 3
VAR reps = 8
VAR set_no = 0

// Pacing, decided once per exercise run by the coin flip in do_set: either
// the coach times them to a metronome (one rep per beat) or they move at
// their own pace. 10–25 BPM = one rep every 6 down to 2.4 seconds — 30 BPM
// (2 s a rep) is about the fastest anyone can do a controlled lift.
VAR use_beat = false
VAR bpm = 0
VAR set_secs = 25

// Captured player free text.
VAR said = ""
VAR reply = ""

// Set TRUE the instant a full set completes so the hub recaps exactly once,
// then cleared as the hub reads it — banter loops back to the hub without
// re-recapping "you just finished a set" every time.
VAR just_finished = false

// ---- Story start -----------------------------------------------------------
-> opening

// The coach is always on screen: # media_persistent: true keeps the last
// picture up across knot changes until the next # shot: or # media_next
// replaces it. Without it every new knot starts blank.
=== opening ===
# media_persistent: true
# speaker: coach
# outfit: default
# shot: standing, arms crossed, smiling, sizing you up
# max_exchanges: 0
# beat: If the player has trained with you before, call back to how the last session went; otherwise size them up and welcome them to their first session. Either way, get them moving toward the floor.
...
-> warmup

=== warmup ===
# speaker: coach
# outfit: default
# max_exchanges: 0
# shot: relaxed, easing in, warming up
# beat: Run them through a quick warm-up — arm circles, light stretching, get the blood moving. Keep it brisk and light.
...
-> ask_next

// ============================================================================
// THE HUB — one open "what's next?" conversation, reached at the start AND
// after every exercise. Type freely OR tap a button; EVERY line the player
// types routes through the decide chain below, and plain chat comes right back
// here, so the hub is also where you just talk to the coach.
//
// Shape (authoring-kit/docs/recipes/route-typed-input.md): a PARKED conversation beat — choices +
// exchanges remaining hold the input open, and # after_exchanges: 1 hard-cuts
// the typed line to the router. The explicit chat option routes back to THIS
// knot, whose beat
// (with the player's line in Recent Exchanges) both answers them and re-asks —
// one coach line, no separate banter scene, no double-talk. The `just_finished`
// flag makes the set recap fire exactly once, so looping back to chat doesn't
// keep replaying "you just finished a set".
// ============================================================================
=== ask_next ===
# speaker: coach
// Set again here because a loaded save starts with the mode off.
# media_persistent: true
# metronome_stop
# media_next
# max_exchanges: 12
# after_exchanges: 1 -> route_request
# show_choices: always
# input_var: said
{
    - just_finished:
        # beat: They just finished a full set of $coach_request_label$. Give one specific thing they did well and one to fix, then ask what's next — another exercise, your call, or call it a day.
    - coach_request_label == "":
        # beat: Warm and brief — welcome them and ask what they want to start with: name an exercise, leave it to you, or just talk it out first.
    - else:
        # beat: Answer whatever they just said in your own voice and keep the conversation easy; when it fits, nudge them toward the next move — another exercise, your call, or calling it a day.
}
~ just_finished = false
+ [You call it, coach] -> coach_picks
+ [That's enough for today] -> cool_down

// Contentless logic knot: the classifier jumps to the winning option's divert.
// Explicit chat returns to the hub through its own option. The trailing divert
// is only a safety fallback when the classifier produces no usable verdict.
=== route_request ===
# decide: $said$
# option: exercise, names or asks for a specific exercise, machine, or muscle group -> take_request
# option: my_call, leaves the pick to you — "you choose", "surprise me", "whatever you think" -> coach_picks
# option: done, satisfied and ready to end the session — "that's enough", "I'm done for today", "good session" -> cool_down
# option: hurt, something hurts or they can't safely keep going -> tapping_out
# option: chat, asks a question, requests feedback, comments, jokes, or talks without asking to start an exercise -> ask_next
-> ask_next

// ============================================================================
// MATCH — the character's exercise roster adjudicates the request.
// ============================================================================
=== take_request ===
# outfit_request: $said$
# on_unresolved: -> clarify_request
-> explain_pick

=== clarify_request ===
# speaker: coach
# media_next
# max_exchanges: 12
# after_exchanges: 1 -> route_request
# show_choices: always
# input_var: said
# beat: You could not confidently map their exercise request "$said$" to the available plan: $coach_request_reason$. Admit that briefly and ask one specific clarifying question — movement, muscle group, or training goal.

+ [You choose instead] -> coach_picks
+ [That's enough for today] -> cool_down

=== explain_pick ===
# speaker: coach
# media_next
# max_exchanges: 0
~ set_no = 0
{ coach_request_outcome == "substitute":
    # beat: Their request was "$said$". Move them to the authored substitute $coach_request_label$ instead — name that selection plainly, give the brief reason in your own voice ($coach_request_reason$), and get them in position. Do not coach the rejected request.
- else:
    # beat: $coach_request_label$ it is — confirm it and set them up with one or two quick form cues.
}
...
~ said = ""                     // the winning label is authoritative from here on
-> do_set

// The "you pick" door: same primitive, the COACH is the requester.
=== coach_picks ===
# outfit_request: pick a strong next exercise, different from whatever was just trained — vary the muscle group
# on_unresolved: -> coach_pick_unresolved
-> coach_explain

=== coach_pick_unresolved ===
# speaker: coach
# media_next
# max_exchanges: 12
# after_exchanges: 1 -> route_request
# show_choices: always
# input_var: said
# beat: You could not responsibly choose the next exercise yourself: $coach_request_reason$. Say so briefly and ask the player for one target — strength, cardio, core, or mobility.

+ [That's enough for today] -> cool_down

=== coach_explain ===
# speaker: coach
# media_next
# max_exchanges: 0
~ set_no = 0
# beat: You've made the call — $coach_request_label$ next. Announce it and why in one line: $coach_request_reason$. Get them in position.
...
-> do_set

// ============================================================================
// RUN — the story-owned set loop. Written once, works for ANY exercise the
// character carries: the beats read the plan VARs + the applied exercise.
// ============================================================================
=== do_set ===
// A fresh run of an exercise starts at its first stage. Wearing an outfit
// only resets the stage when the outfit CHANGES, so asking for rowing twice
// in a row would otherwise start the second run at its last stage.
{ coach_outfit_count > 1:
    # outfit_series: 1
}
// The pace picker — a coin flip for now. A beat set lasts exactly its reps
// at the drawn tempo plus 5 s of grace; an own-pace set keeps the flat 25 s.
// (Parenthesize: Ink reads `a * b / c` as `a * (b / c)`.)
~ use_beat = RANDOM(0, 1) == 1
{ use_beat:
    ~ bpm = RANDOM(10, 25)
    ~ set_secs = (reps * 60) / bpm + 5
- else:
    ~ set_secs = 25
}
-> set_open

= set_open
~ set_no = set_no + 1
{ set_no > sets:
    ~ just_finished = true          // arm the one-time recap at the hub
    // Every set done: the coach thinks more of them and will do more for them.
    # stat: coach, standing, +5
    # stat: coach, willing, +3
    -> ask_next
}
// Staged exercises climb one stage per set after the first, until the last
// stage. Data-driven: a plain exercise is always at its last stage, so it
// never steps; a 2-stage exercise steps once, a 3-stage one twice. Nothing
// here names an exercise — add one to the character and it just works.
{ set_no > 1 and not coach_outfit_at_end: -> step_up }
-> set_beat

= set_beat
# speaker: coach
# max_exchanges: 0
// A beat set restarts the metronome for exactly $reps$ clicks (stop first, so
// tapping "Next set" early never leaves two running); every exit from the
// exercise — hub, tap-out, transition, cool-down — stops it.
{ use_beat:
    # metronome_stop
    # metronome_bpm: $bpm$
    # metronome_beats: $reps$
}
{
    - set_no == 1:
        # shot: fresh, controlled, getting set
        { use_beat:
            # beat: Set 1 of $sets$ of $coach_request_label$ — $reps$ reps. Tell them you're going to time them — one rep on every click, $bpm$ beats a minute — so do it to the beat. Settle them in and drill the form.
        - else:
            # beat: Set 1 of $sets$ of $coach_request_label$ — $reps$ reps, no clock: their own pace, controlled, you'll count. They're fresh: settle them in, drill the form, no ego yet.
        }
    - set_no == sets:
        # shot: straining, exhausted, digging deep, final push
        # beat: Final set — $reps$ reps and they're gassed. Get loud. Every rep counts; don't let one go short.
    - else:
        # shot:
        # beat: Set $set_no$ of $sets$ — $reps$ honest reps, tempo up a notch from the last round.
}
// An exact number on purpose (not a length preset): set_secs is computed
// from the metronome tempo so the clock matches the beat the player lifts to.
# timer: $set_secs$ -> do_set.set_open
+ [I need to stop] -> tapping_out
+ [Next set] -> do_set.set_open

// The stage change between sets. Entering advances the series +1; the
// character's declared transition (its t<N>/ images + beat_hint) plays here.
// No transition images for this stage → the whole knot is skipped and the
// flow jump-cuts to the final divert, already on the next stage.
=== step_up ===
# speaker: coach
# outfit_transition
# metronome_stop
# max_exchanges: 0
# beat: Call the shift between sets in one line — the pace or load is going up — and get them straight into the next set.
...
-> do_set.set_beat

// ============================================================================
// TAP-OUT — hurt vs. tired, the binary decide. The willing/standing ladders
// color how hard the coach pushes back, with zero wiring here.
// ============================================================================
=== tapping_out ===
# speaker: coach
# metronome_stop
# media_next
# max_exchanges: 3
# after_exchanges: 1 -> read_reason
# show_choices: always
# input_var: reply
# beat: They want to stop. Ask it straight — sharp pain, or just tired? Don't judge yet; wait for the answer.

+ [Never mind — keep going] -> resume_set

=== read_reason ===
# decide: $reply$
# option: hurt, pain, injury, something sharp or wrong, unsafe to continue -> take_a_break
# option: tired, winded, worn out, burning muscles, unmotivated — but not injured -> push_on
# option: exercise, names or asks for a specific exercise, machine, or muscle group -> take_request
# option: my_call, leaves the pick to you — "you choose", "surprise me", "whatever you think" -> coach_picks
# option: done, satisfied and ready to end the session — "that's enough", "I'm done for today", "good session" -> quit_early
-> take_a_break

// Walking out unhurt with sets still to do costs standing, never willing.
// Stopping for pain goes through take_a_break and costs nothing. The check
// is there because the hub can lead here with no set in progress.
=== quit_early ===
{ coach_request_outfit != "" and set_no > 0 and set_no <= sets:
    # stat: coach, standing, -5
}
-> cool_down

// An open conversation: the player rests and talks as long as they like, and
// the two buttons, always on screen, are the way out.
=== take_a_break ===
# speaker: coach
# max_exchanges: infinite
# show_choices: always
# shot: concerned, attentive, close
# beat: The player stopped because of pain: "$reply$". Everything stops and the intensity is zero. First check where it hurts, get them water, and say there's no shame in it. After that, answer whatever they say and keep them resting; there's no rush, and don't repeat what you've already told them.

+ [It's passing — back at it] -> resume_set
+ [Call it a day] -> cool_down

=== push_on ===
# speaker: coach
# media_next
# max_exchanges: 0
# beat: They answered "$reply$" — just tired, and that's the part you train. Push them back to the set as hard as your read on them allows.
...
-> resume_set

// Plain Ink gating an LLM outcome: resume the exercise in progress, else fall
// back to the hub when there's nothing mid-flight to resume.
=== resume_set ===
{ coach_request_outfit == "": -> ask_next }
{ set_no == 0: -> do_set }
{ set_no > sets: -> ask_next }
-> do_set.set_beat

// ============================================================================
// COOL DOWN
// ============================================================================
=== cool_down ===
# speaker: coach
# metronome_stop
# media_next
# max_exchanges: 0
# memory_event: The player finished a training session with $coach_name$.
# beat: Wind them down — shake it out, water, one genuine note on what they did well today. Send them off like you expect them back.
...
// {coach.first_name} / {coach.she}: whoever is cast as the coach, by name and
// in their own pronouns (authoring-kit/docs/reference/concepts/names-and-pronouns.md).
You grab your towel. {coach.first_name} tosses you a water bottle on {coach.her} way to the next client. Done for the day.
-> END
