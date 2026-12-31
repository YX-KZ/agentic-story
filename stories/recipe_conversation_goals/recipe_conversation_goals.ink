// Recipe fixture: "Run an open conversation that listens for goals."
// Source of authoring-kit/docs/recipes/conversation-goals.md.
// Teaches: # on_reply: decide with # option: goals on a conversation beat;
// a goal's stitch that plays its own beat and diverts back (the
// conversation resumes with its reply count); the visit-count guard that
// makes a reaction once-only; a knowledge stitch that keeps its facts in
// the conversation beat for follow-up questions; the hard cut that ends it.

/*
CHARACTERS:
  barkeep:
    description: A barkeep who has run the same tavern for twenty years.
    tags: gruff, observant
*/

VAR _title = "Recipe: Conversation Goals"
VAR _agentic_ink_schema = "2.0"

// Story knowledge: out of every prompt until the player asks about it.
VAR cellar_facts = "What is in the cellar, if it comes up: ALE — brewed here, dark, two coppers. CIDER — from the orchard up the hill, sharp, three coppers. WINE — one dusty bottle, not for sale."
VAR bar_notes = ""

-> tavern

=== tavern ===
-> talk

// snippet: goals_conversation
= talk
# speaker: barkeep
# type: conversation
# max_exchanges: 6
# after_exchanges: 6 -> last_call
# on_reply: decide
# option: order, says they want a drink or asks to order -> pour
# option: drinks, asks what there is to drink or about one of the drinks -> about_drinks
# option: flatter, says something kind about the tavern -> flattered
# beat: Chat with the traveler across the bar. Answer what they said in a line or two. $bar_notes$

+ [I'll have a drink] -> pour
// end-snippet

// snippet: goal_stitch
= flattered
{ flattered > 1: -> talk }
# stat: barkeep, standing, +5
# media_from: barkeep
# media: a rare smile, polishing a mug
# speaker: barkeep
# max_exchanges: 0
# beat: Nobody has said that in years. Let it land, then wave it off. Mention you laid these floorboards yourself.
-> talk
// end-snippet

// snippet: knowledge_stitch
= about_drinks
~ bar_notes = cellar_facts
# speaker: barkeep
# max_exchanges: 0
# beat: They asked about the drinks. Answer only the part they asked about, in your own words. $cellar_facts$
-> talk
// end-snippet

// snippet: hard_cut
= last_call
# speaker: barkeep
# max_exchanges: 0
# beat: You have glasses to wash. Answer them in a few words, then ask straight out whether they are drinking or not.

+ [I'll have a drink] -> pour
// end-snippet

=== pour ===
The barkeep sets a mug in front of you.
-> END
