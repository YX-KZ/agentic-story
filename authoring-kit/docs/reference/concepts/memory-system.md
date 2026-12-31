<!-- keywords: how memory works, characters remember across sessions, witness isolation, what characters know -->

# The memory system

Characters remember. Every real conversation is stored automatically and
persists across sessions — you get continuity without writing anything.
What you *author* is the strong moments and the scenes that must be
exceptions.

## Who remembers what — witnesses

A scene is stored by its **witnesses**: the speaker plus everyone in
`# room:`. A character not present never learns what happened — secrets
are structural, not prompt-engineering. This also means putting a character
in `# room:` is a decision: they will remember.

## What gets remembered

Every line said out loud that the player was actually shown — nothing else.

- **A character's lines**: generated beats and replies, a bystander's
  interjection, and every statement of a monologue (a verbatim `"quoted"`
  [`# mark:`](../tags/mark.md) included).
- **Authored lines in quotes.** Prose you write in `"quotes"` under a
  `# speaker:` is that character speaking: it is remembered word for word,
  and the character can refer to it on the next turn. Unquoted prose is
  narration and is never remembered — put a line in quotes when the
  character must be able to recall having said it.
- **The player's lines**: typed, picked from the wheel, dictated, or typed
  into a monologue as an interjection.
- **The player's choices** are remembered as decisions ("the player chose
  …"), not as something they said — a character won't quote a menu label
  back at them.

A line the player cut off before it finished (a button pressed mid-reply, a
timer that moved the scene on) is not remembered: it was never fully shown.

## Two kinds of memory

1. **Ordinary dialogue** — stored automatically, surfaces naturally in
   later conversations, fades in priority over time.
2. **Salient memories** — the never-fading tier: authored
   [`# memory_event:`](../tags/memory_event.md) stamps, automatic session
   outcomes (how each session ended), and an end-of-story summary. These
   are what a character opens with when the player returns.

## Directing recall

[`# memory_recall:`](../tags/memory_recall.md) pulls a memory INTO a beat:
`event` (your latest authored stamp, verbatim), `outcome` (how things ended
last time, in the character's voice), `random` (surprise callback), or free
text (a semantic search). Recalled `event` stamps are placed right after
your beat, marked as the thing to address in this line — but the beat still
decides what the character *does* with them, so say it ("throw it back in
their face", "quote it word for word"). Always write the paired beat to
survive an empty recall — new players have no history, and the engine tells
the character "you have no memory of this — do not invent one."

## Numbers go in stats, the story goes in memory

A memory is a sentence. It can't add up, Ink can't branch on it, and an
old stamp ("owes 15 dollars") never goes away when the amount changes. Keep
anything countable — a debt, a score, a streak — in a `STORY_STAT` or a
[`# stat:`](../tags/stat.md) (see [what persists](persistence.md)), and
stamp the *moments* behind it as memory events: how the debt was run up,
what the player promised, whether they denied it. Then the beat hands the
character the exact number (`$debt_amount$`) and `# memory_recall: event`
hands them the history. Finished example: the vendor's tab in
`stories/_sarah_street_corner/` — credit adds to a `STORY_STAT`, and each
turn in the tab's story is a `# memory_event:` the vendor recalls next visit.

## Scenes that must NOT be remembered

[`# no_memory:`](../tags/memory-scope.md) (flashbacks, tutorials),
`# memory_store: off` (dreams that leave no trace),
`# memory_scope: story` (recall stays inside this fiction). Without these,
fake dialogue becomes real memory. The tag covers every line written in its
knot — beats, quoted prose, a whole monologue, the player's replies — even
a speak-once line that only plays after the story has moved into the next
knot.

## Names and identity

Characters never learn the player's name from memory bookkeeping — only
from the player actually giving one (see
[player identity](player-identity.md)). What a player tells one character
never informs another.
