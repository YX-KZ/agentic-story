// THE INK GALLERY — wings/outfits.ink
// The outfit exhibits of the Media Wing. The main file (_showcase.ink) INCLUDEs
// this file; its knots are reached from the Media Wing menu (wings/media.ink).

// ----------------------------------------------------------------------------
// Exhibit: Outfit Transitions (top-level knots — the transition's scope IS a
// knot, so this exhibit can't live in a stitch)
// Features: series outfits from the character definition, # outfit_transition,
//           auto-advance, skip-when-no-assets, <slot>_outfit_has_transition
// ----------------------------------------------------------------------------

// The outfit goes on in a knot of its own: its tag fires as the story leaves, so
// the exhibit can already ask whether this trainer has a rowing series to show.
=== outfit_transition_enter ===
# speaker: trainer
# outfit: rowing
-> outfit_transition_demo

=== outfit_transition_demo ===
// scene: "Exhibit: Outfit Transitions"

// The trainer slot binds reyes_mendez_coach by default — Coach Workout's own
// cast member (stories/_coach_workout/characters/reyes_mendez_coach/), once the
// player has added him to their characters — whose rowing outfit is a
// SERIES: numbered states (rowing/1, rowing/2) with a transition
// table ([outfit.rowing.transition.2]) between them (images in
// rowing/t2/). States are what the character IS; transitions are the moment
// of BECOMING the next state.
//
// Without him the slot plays a stand-in with no outfits: # outfit: rowing
// finds nothing, trainer_outfit_count stays 1, and the exhibit still plays to
// the end — the transition knot below skips itself. The hint line asks for a
// New Game because a save keeps the cast it was made with.
# speaker: trainer
// An outfit tag shows nothing by itself; # media_next shows a picture from the
// worn state's folder. Only with a rowing series: for the stand-in it would
// fall back to the gallery's own pictures.
{ trainer_outfit_count > 1:
    # media_next
}
# max_exchanges: 0
# beat: You are on the rowing machine at a steady, composed pace — state one of two. Explain that series outfits change state as a story advances, and that a TRANSITION — the moment of actually grabbing a drink and pushing harder — can play between two states when the character has images for it. Invite them to call a water break.
...
{ trainer_outfit_count < 2: This trainer has no rowing series, so the exhibit plays without its pictures. To see it for real, open Coach Workout, right-click Reyes Mendez in its cast and choose Add to My Characters. Then start a New Game here (Continue keeps the old trainer). }

+ [Call a water break] -> rowing_break

// THE TRANSITION KNOT. Entering it auto-advances the trainer's series (+1) —
// never pair # outfit_transition with # outfit_series, that would double-step.
//
// AUDIENCE NOTE (this is the part to remember): this knot only PLAYS when the
// character has images for the transition (reyes_mendez_coach/rowing/t2/).
// If that folder were empty, the engine would SKIP the whole knot — nothing inside runs,
// the flow jumps straight to the final divert below, and the Transparency
// Pane (Ctrl+D) logs "Skipped ==rowing_break== ...". Drop an image or two into
// rowing/t2/ and replay: the knot comes alive — one image at random, and the
// declared transition's beat_hint tells the trainer what is happening mid-break.
//
// Transition-knot rules (lint enforces): end with ONE plain `-> knot` line
// (that divert is the skip exit), keep it presentation-only (no ~ logic),
// give it real content. Bare # outfit_transition infers the slot from
// # speaker:; write `# outfit_transition: trainer` in speakerless knots.
=== rowing_break ===
# speaker: trainer
# outfit_transition
# max_exchanges: 0
# beat: You are mid-break — you are pausing on the rower for a drink right now. React in character; the transition's beat_hint from your character file is directing this moment.
...
-> outfit_transition_epilogue

=== outfit_transition_epilogue ===
// scene: "Exhibit: After the Blow"

// Either way we arrive here — played or skipped — and the rowing session now shows
// state {trainer_outfit_index} of {trainer_outfit_count}. The
// trainer_outfit_has_transition VAR reports whether a transition (with
// images) exists for the NEXT step, so stories can branch beforehand
// without hardcoding any particular character's assets.
# speaker: trainer
// The transition's picture left with its knot; show the state arrived at.
{ trainer_outfit_count > 1:
    # media_next
}
# max_exchanges: 0
# beat: You are rowing harder now — state $trainer_outfit_index$ of $trainer_outfit_count$. If the player saw you take the water break, the transition played from its image folder; if they landed here instantly, the engine skipped that whole scene because the folder was empty — say the Transparency Pane logged it, and that dropping images into the character's rowing slash t2 folder brings it to life.
...
The exhibit plaque reads: "Transitions are character data. Stories ask; characters answer; missing footage skips clean."

+ [Back to the media wing] -> wing_media.media_tag_demo


// ----------------------------------------------------------------------------
// Exhibit: Outfit Series — the SILENT advance (# outfit_series:)
// Features: # outfit_series: (+N / -N / absolute N), same-knot advance + media,
//           intentionally skipping a transition, clamp at the ends
// ----------------------------------------------------------------------------
//
// The exhibit right above advances the SERIES with a # outfit_transition knot,
// which plays the in-between "becoming" scene. # outfit_series: is the OTHER
// door: it just moves the state index — no transition scene, no beat of its own.
// Reach for it when you want to jump states silently, step backward, or land on
// an exact state — and specifically to SKIP a transition on purpose.
//
// Grammar (plain forms only — no dice/random):
//   # outfit_series: +1     step forward one state (clamped at the top)
//   # outfit_series: -1     step back one state    (clamped at 1)
//   # outfit_series: 2      set the state absolutely
//
// Requires a SERIES outfit to already be worn (a # outfit: naming a series). On
// a plain outfit it no-ops with a Transparency Pane warning.

=== outfit_series_demo ===
// scene: "Exhibit: Outfit Series"
# speaker: trainer
// # outfit: picks WHICH series is worn; if newly selected it lands on state 1,
// if already worn it keeps its state. The # outfit_series: 1 below then NORMALIZES
// to state 1 no matter how the player arrived (e.g. after the transition exhibit
// left the rowing at state 2) — an absolute set is the reliable reset.
# outfit: rowing
# outfit_series: 1
# media_next
# max_exchanges: 0
# beat: You are rowing at a steady pace, state one of two. Explain that # outfit_series is the SILENT way to change series state — it moves the state index with no transition scene, unlike the water break they may have just seen. Offer to jump ahead.
...
{ trainer_outfit_count < 2: This trainer has no rowing series, so the state number stays put. To see it for real, open Coach Workout, right-click Reyes Mendez in its cast and choose Add to My Characters. Then start a New Game here (Continue keeps the old trainer). }

+ [Advance a state — skip the transition] -> outfit_series_step
+ [Back to the media wing] -> wing_media.media_tag_demo

// WHERE the tag goes and WHEN it takes effect — the two questions this exhibit
// answers:
//
//   1. WHERE: on the beat/segment where you want the change. It is valid for
//      THIS knot immediately — the index moves the instant this segment runs,
//      before the choices below show.
//
//   2. BOTH IN ONE KNOT: within a single segment the engine processes tags in a
//      FIXED order — # outfit: → # outfit_series: → # media / # media_next. So
//      # outfit_series: here runs BEFORE # media_next below it: the index steps
//      first, that drops the old layer's playlist, then # media_next rebuilds
//      from the NEW state's folder and shows its first look. One knot both
//      advances the state AND displays it. (Order within the segment is what
//      matters, not the line order you type — the engine sorts it.)
//
// Going 1 -> 2 HERE skips the rowing/t2 transition that the # outfit_transition
// exhibit plays: same state change, no in-between scene. That is the "skip a
// transition on purpose" case.
=== outfit_series_step ===
# speaker: trainer
# outfit_series: +1
# media_next
# max_exchanges: 0
# beat: You just advanced to state $trainer_outfit_index$ of $trainer_outfit_count$ — no transition, you are simply THERE now, the new pace already showing. If $trainer_outfit_index$ equals $trainer_outfit_count$ you are at the final state and another step would clamp — say so.
...

+ [Advance again] -> outfit_series_step
+ [Reset to state one] -> outfit_series_demo
+ [Back to the media wing] -> wing_media.media_tag_demo


// ----------------------------------------------------------------------------
// Exhibit: Outfit Menu — pick from a list (# outfit_menu:, Agentic Ink 1.6)
// Features: # outfit_menu: + # outfit_menu_for:, the SelectionList overlay,
//           <slot>_request_* VARs read in the NEXT knot, authored confirm page,
//           deterministic commit via # outfit: $trainer_request_outfit$
// ----------------------------------------------------------------------------
//
// The third door into outfits. # outfit: is story-driven (the author asks in
// prose, the LLM picks), # outfit_request: is player-driven FREE TEXT (the
// player describes, the LLM adjudicates against `fits`), and # outfit_menu:
// is player-driven BROWSING: a modal list of the character's whole roster —
// label, description (`fits`, falling back to the visual prompt), and a
// square thumbnail from each outfit's folder (an authored `thumbnail.png`
// in the folder always wins; else the first image; folders without images
// show a placeholder). Controller, touch, keyboard, and mouse all drive it.
//
// Two rules make the pattern work:
//   1. The tag lives on a CONTENTLESS LOGIC KNOT (tags + one divert) — the story parks
//      while the menu is open, then falls through the divert.
//   2. The MENU applies nothing. The pick only lands in the <slot>_request_*
//      VARs (outcome is always "exact") — read them in the knot you divert TO
//      (never the same knot; lint outfit-menu-var-same-knot catches that) and
//      put it on with # outfit: $slot_request_outfit$ — an exact outfit id
//      resolves deterministically, no LLM involved. WHEN is up to you: this
//      exhibit is a fitting room, so the trainer tries the pick on at once and
//      the player decides while looking at it. A story can also ask first and
//      put the outfit on only after a yes.
// The menu is a mandatory pick (no dismiss) — the confirm page IS the cancel.
//
// THE PICTURE: an outfit tag only changes where pictures come from; it shows
// nothing by itself. # media_next shows one from the outfit's folder. A knot
// change then clears the screen, so the exhibit runs in persistence mode
// (# media_persistent: true): the worn outfit stays up from scene to scene,
// also behind the menu, until the next # media_next replaces it.

// THE WAY IN — does this trainer own any outfits at all? The player can cast
// anyone, so ask the character: # outfit: default puts on their own default
// outfit (no LLM call) and does nothing for a character without outfits, which
// leaves trainer_outfit empty. The tag fires as the story leaves this knot, so
// the next knot can branch on it. A trainer already wearing something keeps it.
=== outfit_menu_enter ===
{ trainer_outfit != "": -> outfit_menu_first_look }
# speaker: trainer
# outfit: default
-> outfit_menu_first_look

// THE FIRST LOOK — a picture of what the trainer has on, kept on screen from
// here on. "Back to the wardrobe" skips this knot, so the picture stays put.
=== outfit_menu_first_look ===
{ trainer_outfit == "": -> outfit_menu_empty }
# speaker: trainer
# media_persistent: true
# media_next
-> outfit_menu_demo

=== outfit_menu_demo ===
// scene: "Exhibit: Outfit Menu"
// Remembered for "Never mind", which puts it back on.
~ outfit_before_fitting = trainer_outfit
# speaker: trainer
# max_exchanges: 0
# beat: Offer to open your wardrobe — the player can browse everything you own as a list with pictures and pick what you wear next, instead of describing it in words.
...

+ [Open the wardrobe] -> outfit_menu_open
+ [Back to the media wing] -> outfit_menu_leave

// THE MENU KNOT — contentless logic knot. The SelectionList overlay opens
// here (title is $var$-expandable), the story parks until the player picks,
// then falls through to the confirm knot. The currently worn outfit starts
// highlighted.
=== outfit_menu_open ===
# outfit_menu: Choose $trainer_name$'s next outfit
# outfit_menu_for: trainer
-> outfit_menu_confirm

// THE FITTING — the request VARs are fresh HERE (next knot). # outfit: with the
// picked id bypasses the outfit selector LLM entirely (1.6 fast path), so the
// change is instant; media scope moves to the new outfit's folder and
// # media_next shows its first look. $trainer_request_label$ is the authored
// label of the pick and $trainer_request_desc$ its description, so the
// character can talk about it.
=== outfit_menu_confirm ===
// The engine skips the menu for a character with no outfits, and the pick
// stays empty. The way in already turns such a trainer away; a story
// without that check needs this line, so it doesn't confirm nothing.
{ trainer_request_outfit == "": -> outfit_menu_empty }
# speaker: trainer
# outfit: $trainer_request_outfit$
# media_next
# max_exchanges: 0
// (This beat can interpolate $_desc$ unconditionally because every trainer
// outfit has a prompt. For rosters where an outfit's description can come up
// empty, branch in Ink and present the bare label alone — a label often says
// plenty by itself.)
# beat: You are trying on the player's pick — this is the $trainer_request_label$: $trainer_request_desc$. Describe it in your own words and ask if you should keep it on.
...

+ [Wear it] -> outfit_menu_commit
+ [Show me the list again] -> outfit_menu_open
+ [Never mind] -> outfit_menu_declined

// THE KEEP — it is already on, and its picture is still up. Nothing to apply.
=== outfit_menu_commit ===
# speaker: trainer
# max_exchanges: 0
# beat: You're now wearing "$trainer_request_label$" — show it off and say how it changes your headspace.
...

+ [Back to the wardrobe] -> outfit_menu_demo
+ [Back to the media wing] -> outfit_menu_leave

// NO WARDROBE — the trainer's character file declares no outfits (the stand-in,
// before Reyes is added to the player's characters). Plain narration, no beat:
// these are instructions, so they show at once and word for word.
=== outfit_menu_empty ===
This trainer has no outfits to browse: outfits belong to the character, not the story. To open a real wardrobe, open Coach Workout, right-click Reyes Mendez in its cast and choose Add to My Characters. Then start a New Game here (Continue keeps the old trainer).

+ [Back to the media wing] -> wing_media.media_tag_demo

// THE DECLINE — the authored cancel path. The pick was tried on, so put the
// earlier outfit back and show it. (A story that asks before putting anything
// on has nothing to undo here.)
=== outfit_menu_declined ===
# speaker: trainer
# outfit: $outfit_before_fitting$
# media_next
# max_exchanges: 0
# beat: The player decided against the $trainer_request_label$ — keep it light, you have changed back into what you had on before.
...

+ [Back to the wardrobe] -> outfit_menu_demo
+ [Back to the media wing] -> outfit_menu_leave

// THE WAY OUT — persistence mode off, or the trainer's picture would follow the
// player around the museum. It has to go off BEFORE the next knot: the clear
// runs as the story enters a knot, ahead of that knot's own tags.
=== outfit_menu_leave ===
# media_persistent: false
-> wing_media.media_tag_demo
