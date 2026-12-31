<!-- keywords: talk then choose, choices after conversation, free chat before options, unlock choice by talking -->

# Let the player chat freely, then show choices

Two pacing tools: reveal choices only after the conversation winds down
(`# show_choices: after_max`), and let good roleplay unlock a choice early
(`# goal:` + `# goal_choice:`).

## Chat first, choices later

`# after_exchanges:` is the pacing valve — after N replies the story moves
on whether or not the player picked anything:

<!-- snippet: recipe_chat_choices#chat_then_choices -->
```ink
=== stall ===
# speaker: merchant
# max_exchanges: 4
# show_choices: after_max
# after_exchanges: 4 -> closing_time
# beat: Talk up your wares and trade gossip with the customer.

+ [Buy the lantern] -> purchase
+ [Walk away] -> leave
```

## Unlock a choice by talking

`# goal:` describes success in plain language; when the model judges the
goal reached, the `# goal_choice:` button fires. Keep the same button as a
visible manual exit (`# show_choices: always`):

<!-- snippet: recipe_chat_choices#goal_unlock -->
```ink
=== purchase ===
# speaker: merchant
# max_exchanges: 6
# show_choices: always
# goal: the player agrees on a price
# goal_choice: [Shake on it]
# beat: Haggle over the lantern's price. If they make a fair offer, accept it.

+ [Shake on it] -> deal_done
+ [Never mind] -> leave
```

**See also:** [`# show_choices:`](../reference/tags/show_choices.md),
[`# after_exchanges:`](../reference/tags/after_exchanges.md),
[`# goal:`](../reference/tags/goal.md),
[`# goal_choice:`](../reference/tags/goal_choice.md).
