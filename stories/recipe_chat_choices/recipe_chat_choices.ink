// Recipe fixture: "Let the player chat freely, then show choices."
// Source of authoring-kit/docs/recipes/chat-then-choices.md.
// Teaches: # show_choices: after_max, # after_exchanges: (pacing valve),
// # goal: + # goal_choice: (unlock a choice by talking).

/*
CHARACTERS:
  merchant:
    description: A caravan merchant with wares and gossip.
    tags: chatty, shrewd
*/

VAR _title = "Recipe: Chat Then Choices"
VAR _agentic_ink_schema = "2.0"

-> stall

// snippet: chat_then_choices
=== stall ===
# speaker: merchant
# max_exchanges: 4
# show_choices: after_max
# after_exchanges: 4 -> closing_time
# beat: Talk up your wares and trade gossip with the customer.

+ [Buy the lantern] -> purchase
+ [Walk away] -> leave
// end-snippet

// snippet: goal_unlock
=== purchase ===
# speaker: merchant
# max_exchanges: 6
# show_choices: always
# goal: the player agrees on a price
# goal_choice: [Shake on it]
# beat: Haggle over the lantern's price. If they make a fair offer, accept it.

+ [Shake on it] -> deal_done
+ [Never mind] -> leave
// end-snippet

=== deal_done ===
# speaker: merchant
# max_exchanges: 0
# beat: Close the sale with a flourish and hand over the lantern.
...
-> END

=== closing_time ===
# speaker: merchant
# max_exchanges: 0
# beat: Notice the hour, start packing the stall, and nudge the customer to decide.
...
-> END

=== leave ===
The caravan bells fade behind you.
-> END
