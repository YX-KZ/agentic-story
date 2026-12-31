// THE INK GALLERY — wings/gift_shop.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 10: GIFT SHOP - Sarah's Souvenirs (Capstone)
// Features: RANDOM(), # type: conversation, # max_exchanges,
//           # beat with $var$, # llm_scoring, # score_hints,
//           # stat, conditional branching on standing, multiple exits
// ============================================================================

=== gift_shop ===

{ not visited_gift_shop:
    ~ visited_gift_shop = true
}

// scene: "Sarah's Gift Shop"
# room: vendor
// # room: vendor means Sarah is the character present in this scene.

// Randomize souvenir price
~ souvenir_price = RANDOM(5, 15)
// RANDOM(5, 15) gives a price between $5 and $15, different each playthrough.

# speaker: vendor
# max_exchanges: 0
# beat: The visitor made it to the gift shop. Size them up. Tell them you have souvenirs: museum postcards, Ink pens, and mystery boxes. Everything is $souvenir_price$ dollars today. Be street-smart and casual about it.
// $souvenir_price$ substitutes the random price into the beat.

...
// Pause split. The beat's LLM dialogue would
// be clobbered by the {souvenir_price} prose below if they shared one pause.

You see the gift shop. Today's price: {souvenir_price} dollars for everything.
// {souvenir_price} in regular text too.
...

* [That's a fair price - I'll take a postcard]
    # stat: vendor, standing, +5
    # speaker: vendor
    # max_exchanges: 0
    # beat: Easy sale. Wrap up a postcard. "Good choice." Be pleased but don't show it too much.
    ...
    -> gift_shop_exit

* [That's too expensive - can we haggle?]
    -> haggle

* [Tell me about the mystery box]
    # speaker: vendor
    # max_exchanges: 0
    # beat: The mystery box. Give them a conspiratorial look. "It's got... stuff. Good stuff. You'll know when you open it." Don't actually say what's in it. That's the whole point.
    ...
    * * [I'll take the mystery box]
        # stat: vendor, standing, +3
        -> gift_shop_exit
    * * [Nah, I'll pass] -> gift_shop_exit

* [Just browsing]
    -> gift_shop_exit

// ----------------------------------------------------------------------------
// Haggling sub-scene with LLM scoring
// ----------------------------------------------------------------------------

= haggle
// scene: "Haggling with Sarah"

# speaker: vendor
# type: conversation
# max_exchanges: 2
// Two tries to haggle. The counter under the input shows how many are left.

# exchanges_aware: true
// # exchanges_aware: tells the vendor, privately, how many tries the visitor
// has left — the beat below uses it ("last shot"). Without the tag the
// character never hears the count.

# llm_scoring: true
# score_var: haggle_score
# score_hints: Award points: +5 for creative bargaining (humor, stories, trades), +3 for polite negotiation, +0 for generic begging, -3 for being rude or entitled. This is about entertainment value, not logic.
// The LLM scores the conversation and stores the result in haggle_score.

# beat: They want to haggle? You've seen it all. Cross your arms. "Alright, you got thirty seconds. Convince me why I should knock the price down." Be tough but open to being entertained. If they're on their last try, tell them it's their last shot.
...
// A `...` after a CONVERSATION beat: the visitor talks first (up to the two
// tries), and a Continue control next to Send lets them walk away any time.
// When the tries run out the input closes and this pause waits for a tap,
// so the vendor's last line can be read — then the box clears, like every
// `...`, and the judge's score is waiting in haggle_result.
// (authoring-kit/docs/reference/concepts/dialogue-scenes.md)
-> haggle_result

= haggle_result
// Branch on the LLM-assigned score:
{ haggle_score >= 5:
    ~ souvenir_price = souvenir_price - 3
    # stat: vendor, standing, +5
    # speaker: vendor
    # max_exchanges: 0
    # beat: That was good. Actually laugh. "Alright, alright. $souvenir_price$ bucks. You earned it." Respect the hustle.
    ...
- else:
    { haggle_score >= 2:
        ~ souvenir_price = souvenir_price - 1
        # speaker: vendor
        # max_exchanges: 0
        # beat: Meh. Not your best work. "I'll knock off a buck. Final offer. $souvenir_price$."
        ...
    - else:
        # speaker: vendor
        # max_exchanges: 0
        # beat: That was weak. Shake your head. "Nah. Full price. $souvenir_price$ dollars. Take it or leave it."
        ...
    }
}

[Haggle score: {haggle_score}. Final price: {souvenir_price}]

* [Deal - I'll take it]
    # stat: vendor, standing, +3
    -> gift_shop_exit
* [No thanks]
    -> gift_shop_exit

// Gift shop exit with standing-based farewell
= gift_shop_exit

{ standing(vendor) > 10:
    # speaker: vendor
    # max_exchanges: 0
    # beat: Wave goodbye warmly. You actually liked this one. "Come back anytime. For real."
- else:
    { standing(vendor) < -5:
        # speaker: vendor
        # max_exchanges: 0
        # beat: Brief nod. "Later." Already looking past them.
    - else:
        # speaker: vendor
        # max_exchanges: 0
        # beat: Standard goodbye. "See ya." Professional enough.
    }
}
...
-> hub
