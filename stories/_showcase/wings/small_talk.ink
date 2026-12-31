// THE INK GALLERY — wings/small_talk.ink
// The Dialogue Wing's Small Talk Room. The main file (_showcase.ink) INCLUDEs
// this file; the room is reached from the menu in wings/dialogue.ink.

// ----------------------------------------------------------------------------
// Exhibit: Small Talk While You Wait (top-level knot)
// Features: SILENT rotating timers (# timer_visible: false) diverting between
//           STITCHES, one fresh # beat: per topic, knot-scoped auto-cleanup
//
// THE canonical "character keeps talking while the player decides" recipe:
//   - ONE knot; each chatter topic is a stitch. A hidden "short" timer in
//     every stitch chains to the next topic; the last loops back around.
//   - # timer_visible: false is STICKY, so setting it once at the knot top
//     silences every timer in the exhibit.
//   - Each beat sees the earlier chatter in Recent Exchanges (same knot, same
//     conversation), so the small talk flows instead of resetting.
//   - Presentation follows the knot-clears/stitch-appends rule: each rotation
//     keeps the earlier chatter on screen (scrollable box, buttons stay put)
//     and streams the new line beneath it; only deciding (leaving the knot)
//     clears the box.
//   - The decision buttons are the exits. Timers are knot-scoped by default,
//     so leaving the knot by ANY button silently retires the pending rotation
//     — there is no # timer_stop and no ~ timer_cancel() anywhere here.
//   - Every rotation target is deterministic, so the framework pre-generates
//     the next topic's line while the player dawdles (Transparency Pane), and
//     clicking a decision mid-sentence cancels the beat and moves on.
// The timing wing's "idle flavor loop" shows the knot-per-scene variant of
// the same pattern (rotating scenes with images); this is the lighter
// stitch-per-topic form for a single scene.
// ----------------------------------------------------------------------------

=== small_talk_room ===
// scene: "Small Talk Room"
// Sticky for the whole knot: every rotation timer below is invisible. The
// player just experiences a companion who keeps finding things to say.
# timer_visible: false
# timer: chatter
# timer_duration: short
# timer_fail: -> chatter_numbers
# speaker: guide
# max_exchanges: 0
# beat: Offer the visitor a cup of tea or coffee and tell them to take their time deciding — you are happy to keep them company while they think. Settle in comfortably.

+ [Decide: the tea] -> small_talk_decided
+ [Decide: the coffee] -> small_talk_decided
+ [Back to Dialogue Wing menu] -> wing_dialogue

= chatter_numbers
# timer: chatter
# timer_duration: short
# timer_fail: -> chatter_animals
# speaker: guide
# max_exchanges: 0
# beat: They are still deciding, so fill the silence with idle chatter about numbers — a favorite number, a small piece of trivia about it, nothing important. Do not rush them.

+ [Decide: the tea] -> small_talk_decided
+ [Decide: the coffee] -> small_talk_decided
+ [Back to Dialogue Wing menu] -> wing_dialogue

= chatter_animals
# timer: chatter
# timer_duration: short
# timer_fail: -> chatter_weather
# speaker: guide
# max_exchanges: 0
# beat: Drift to a new topic: animals. Share a fond little observation about some animal you claim to have seen around the museum. Keep it light — they are still mulling their drink.

+ [Decide: the tea] -> small_talk_decided
+ [Decide: the coffee] -> small_talk_decided
+ [Back to Dialogue Wing menu] -> wing_dialogue

= chatter_weather
# timer: chatter
# timer_duration: short
# timer_fail: -> chatter_numbers
# speaker: guide
# max_exchanges: 0
# beat: Wonder aloud about the weather outside — ask them a musing question about whether they think it will rain, without expecting an answer. If the drink decision is taking a while, tease them very gently; the chatter is about to circle back around.

+ [Decide: the tea] -> small_talk_decided
+ [Decide: the coffee] -> small_talk_decided
+ [Back to Dialogue Wing menu] -> wing_dialogue

// The recap is deliberately a SEPARATE top-level knot: deciding leaves
// small_talk_room, and leaving the knot is what retires the pending chatter
// timer. If this were a stitch of the same knot, the rotation would still be
// armed and would need a # timer_stop — as a knot, cleanup is truly zero.

=== small_talk_decided ===
// scene: "The Drink Is Poured"
# speaker: guide
# max_exchanges: 0
# beat: React warmly to their drink choice, then step out of character for the recap: everything they just heard came from one knot — a hidden timer rotated through topic stitches, each with its own one-line beat, and each new topic knew what you had already said. The moment they decided, the pending rotation cleaned itself up. Point them at the Transparency Pane to see the rotation and the next line being prepared in advance. Mention that the sibling exhibit in the Timing Wing does the same trick across whole scenes.
...
+ [Back to Dialogue Wing menu] -> wing_dialogue
+ [Back to hub] -> hub
