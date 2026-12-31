// Recipe fixture: "Write a monologue that hits your points, with pacing and
// interruptions." Source of authoring-kit/docs/recipes/planned-monologue.md.
// Teaches: the # mark: outline (direction marks, a quoted verbatim mark,
// [statements]/[words] overrides), # words:, # gap: auto-play (a standard
// timer; taps never hurry it) with a [hold:], and an interjection budget whose lanes are a # goal: exit
// plus `# on_interrupt: decide` with # option: branches (no verdict resumes),
// and a breakout button (on screen for the whole speech) with the hidden
// `+ []` fallthrough taken when the speech ends.
/*
CHARACTERS:
  captain:
    description: A ship's captain addressing a stowaway found in the hold.
    tags: stern, tired
*/

VAR _title = "Recipe: Planned Monologue"
VAR _agentic_ink_schema = "2.0"
VAR outburst = ""

-> the_hold

// snippet: outline
=== the_hold ===
# speaker: captain
# type: monologue
# words: 14
# beat: The captain has found a stowaway in the cargo hold and is deciding what to do.
# mark: Say where the stowaway was found and how long they have been aboard
# mark: What a stowaway costs a ship this small [statements: 2]
# mark: "You will work your passage, or you will swim."
...
-> the_deck
// end-snippet

// snippet: timed
=== the_deck ===
# speaker: captain
# type: monologue
# words: 10
# gap: 3
# beat: On deck, the captain points at the storm wall on the horizon.
# mark: Point at the storm and name it
# mark: How the last crew that sailed into one fared [statements: 2]
# mark: Order the stowaway to the ropes [hold: 4, words: 5]
...
-> the_cabin
// end-snippet

// snippet: interjections
=== the_cabin ===
# speaker: captain
# type: monologue
# max_interrupts: 2
# goal: the player gives the ship's password, albatross
# on_goal: -> trusted
# input_var: outburst
# on_interrupt: decide
# option: mutiny, threatens the captain or the crew -> brig
# option: plea, begs to be set ashore -> ashore
# mark: Demand to know who smuggled them aboard
# mark: Explain that only crew know the ship's word
# mark: "Say it, or say nothing at all."
...
-> ashore
// end-snippet

=== trusted ===
# speaker: captain
# max_exchanges: 0
# beat: They know the word. Welcome them to the crew, grudgingly.
...
-> the_rigging

// snippet: breakaway
=== the_rigging ===
# speaker: captain
# type: monologue
# words: 12
# beat: The new hand is up the rigging; the captain shouts the lesson up from the deck.
# mark: Name the three knots every hand must know
# mark: What a badly tied sail does in a storm [statements: 2]
+ [Climb down and walk off] -> walked_off
+ [] -> first_watch
// end-snippet

=== walked_off ===
# speaker: captain
# max_exchanges: 0
# beat: The new hand walked off mid-lesson. Shout after them, half amused.
...
-> END

=== first_watch ===
# speaker: captain
# max_exchanges: 0
# beat: The lesson is over. Send the new hand to stand the first watch.
...
-> END

=== brig ===
# speaker: captain
# max_exchanges: 0
# beat: Call the bosun and have them thrown in the brig.
...
-> END

=== ashore ===
# speaker: captain
# max_exchanges: 0
# beat: Promise to set them ashore at the next port, and mean it.
...
-> END
