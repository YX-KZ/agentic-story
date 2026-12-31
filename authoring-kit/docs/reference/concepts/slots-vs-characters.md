<!-- keywords: story slots vs characters, difference between slot and character, who is the character, cast a character, swap characters -->

# Story slots vs. library characters

Two different things share the word "character" — keeping them straight is
the key to how this system works:

**A slot** is a ROLE in a story — declared in the story's
[`/* CHARACTERS: */` block](../blocks/characters.md). `detective`,
`vendor`, `stranger`. Slots are what every tag refers to
(`# speaker: detective`, `# stat: detective, standing, +5`). A slot
describes what the role needs; it is not a person.

**A library character** is a PERMANENT person — a folder with a
[TOML file](../characters/character-files.md), images, and their own
persistent state. They exist outside any story: their relationship stats
(`standing`, `willing`, how often you've met) and their memory of every
conversation live with the character file and follow them from story to
story.

## At launch, the player binds characters into slots

A story *suggests* a cast (`default:` in the slot declaration) but never
requires it — the player can put any character into any slot.
Detective Vale can play the `vendor`; a player-made character can play the
`detective`.

### What the player sees: the cast screen

Before starting, the story's detail screen lists every slot with the
character currently cast in it. Tapping a slot opens a picker with the
story's own characters and the player's. The slot's
[casting keys](../blocks/characters.md#casting-who-plays-the-part-what-it-needs-what-stays-hidden)
decide how the screen looks:

- **Recommended cast** (`cast: story`): parts the story was written around,
  such as a well-defined villain. The player can still swap them.
- **Your cast** (`cast: player`, the default): parts meant for the
  player's own characters, such as NPCs who can be anybody.
- **Secret characters** (`secret: true`): hidden behind a spoiler warning
  so a surprise stays a surprise. `VAR _secret_cast = true` hides the whole
  cast. The player can still choose to look, and recast.
- **Picker order**: characters that meet the slot's `requires:` (an outfit,
  a staged outfit, transitions) come first, then the story's suggested
  characters, then those sharing the slot's `tags:`. The rest are marked
  with what they lack but stay pickable.

This is why:

- **Write slots by role, not by person.** Beats and directions should work
  for whoever is bound: "greet the customer" travels; "flip your grey
  trenchcoat collar" breaks on a swap. The same goes for prose and choice
  text. Write `{detective}` (the bound character's name), never
  "Vale", even for a secret or recommended part, because the player can
  recast those too. Pronouns work the same way: `{detective.she}`,
  `{detective.her}`, `{detective.first_name}` print the bound character's
  own ([names and pronouns](names-and-pronouns.md)).
- **Stats and memory belong to the CHARACTER, not the slot or story.** A
  `# stat: vendor, standing, +10` raises the standing of whoever is bound
  to `vendor` — and they keep it in every future story. A character
  remembers scenes they witnessed even when cast in a different role next
  time.
- **The character file owns identity; the story owns situation.** Voice,
  personality, boundaries, outfits come from the TOML. Scene direction,
  goals, and secrets come from your tags and directions.

A story can also bundle its own characters (a `characters/` folder inside
the story folder) when a role only makes sense with one specific person in
it.

**See also:** [creating a character file](../characters/character-files.md),
[`/* CHARACTERS: */`](../blocks/characters.md),
[the memory system](memory-system.md),
[what persists](persistence.md).
