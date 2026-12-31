<!-- keywords: open conversation with goals, listen for what the player says, react when the player compliments, director controls a free conversation, intent triggers a scene, multiple goals in one conversation, reveal information when asked, answer questions about items, lore on demand, keep facts out of the prompt -->

# Run an open conversation that listens for goals

The player types whatever they like. The story listens for a few things it
cares about — a compliment, an insult, a question about the drinks — and
when one happens it plays a scene you wrote: a picture, a stat change, a
reveal. Then the conversation carries on. To the player it is one natural
talk. To you it is a set of deliberate moments.

## 1. The conversation and its goals

`# on_reply: decide` checks every line the player sends against the
`# option:` lines on the same beat, **before** the character answers. Each
option is a goal: a label, what the player has to do, and where to go.

<!-- snippet: recipe_conversation_goals#goals_conversation -->
```ink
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
```

What each line the player sends can do:

- **It meets no goal.** The character answers from the `# beat:` as in any
  conversation. You do not need a catch-all option.
- **It meets a goal whose target is a stitch of this knot.** That stitch
  plays as the answer, then the conversation resumes (next section).
- **It meets a goal whose target is another knot** (`order -> pour`). The
  conversation ends and the story goes there.

The judge is cautious: a goal is met only when the line clearly does what
the description says. Write descriptions as things the player *does*
("says something kind about the tavern"), not topics ("the tavern").

## 2. A goal's stitch

A stitch is an ordinary speak-once beat with whatever the moment needs, and
it diverts back to the conversation's stitch:

<!-- snippet: recipe_conversation_goals#goal_stitch -->
```ink
= flattered
{ flattered > 1: -> talk }
# stat: barkeep, standing, +5
# media_from: barkeep
# media: a rare smile, polishing a mug
# speaker: barkeep
# max_exchanges: 0
# beat: Nobody has said that in years. Let it land, then wave it off. Mention you laid these floorboards yourself.
-> talk
```

- **Diverting back resumes the conversation.** No new opening line, the
  text box keeps everything said so far, and the reply count carries on —
  the line that met the goal counted as one reply.
- **Keep the stitch in the same knot.** A different knot is a new scene: the
  text box clears and the conversation would start over.
- **No `...` before the divert.** A `...` asks for a tap and clears the box,
  which breaks the flow you are after.
- **`{ flattered > 1: -> talk }` makes it once-only.** The stitch's own
  name counts its visits, so the second compliment skips the stat change.
  A stitch that goes straight back without a beat leaves the line
  unanswered, so the character gives an ordinary reply instead.

## 3. Knowledge on demand

A character should know what is in the cellar, but that text does not need
to sit in every prompt. Keep the facts in a VAR, answer from them in a
stitch, and copy them into a VAR the conversation beat carries:

<!-- snippet: recipe_conversation_goals#knowledge_stitch -->
```ink
= about_drinks
~ bar_notes = cellar_facts
# speaker: barkeep
# max_exchanges: 0
# beat: They asked about the drinks. Answer only the part they asked about, in your own words. $cellar_facts$
-> talk
```

When the stitch diverts back, the conversation beat is read again with
`$bar_notes$` filled in. Every later reply has the facts, so the player can
keep asking ("which one is stronger?") without each follow-up having to hit
the goal again. The facts stay for as long as the VAR holds them — clear it
(`~ bar_notes = ""`) when the subject should drop.

## 4. Ending it

`# after_exchanges:` is still the way out. The line that uses up the budget
goes to the cut's stitch instead of getting an ordinary reply; if that line
met a goal, the goal's stitch answers first and the cut follows.

<!-- snippet: recipe_conversation_goals#hard_cut -->
```ink
= last_call
# speaker: barkeep
# max_exchanges: 0
# beat: You have glasses to wash. Answer them in a few words, then ask straight out whether they are drinking or not.

+ [I'll have a drink] -> pour
```

## When to use the two-knot router instead

[Branch the story based on what the player types](route-typed-input.md) is
for a hub where every line is a request to be sorted (a room, a meal).
Use this recipe when the scene is a conversation and only some lines should
trigger something.

**See also:** [`# on_reply:`](../reference/tags/on_reply.md),
[`# option:`](../reference/tags/decide.md),
[`# after_exchanges:`](../reference/tags/after_exchanges.md),
[diagnostics/reply-decide-without-options](../diagnostics/reply-decide-without-options.md),
[diagnostics/reply-goal-unknown-target](../diagnostics/reply-goal-unknown-target.md).
