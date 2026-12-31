<!-- keywords: declare characters, character slots, cast of the story, recommended cast, player picks the character, secret character, slot needs an outfit, requires staged outfit -->

# `/* CHARACTERS: */` — declare the cast

The ONLY way to declare characters. Each entry is a **slot** — a ROLE in
the story, not a person. At launch the player binds a permanent
[library character](../characters/character-files.md) (a folder under the
app's `characters/` directory, with its own TOML, stats, and memory) into
each slot — see [slots vs. characters](../concepts/slots-vs-characters.md):

```ink
/*
CHARACTERS:
  detective:
    description: A noir-style private investigator.
    default: detective
    tags: noir, investigator
  vendor:
    description: A street-smart shopkeeper.
    tags: urban, merchant
*/
```

- **Slot name** (`detective:`) is what every tag refers to —
  `# speaker: detective`, `# room: detective, vendor`,
  `# stat: detective, standing, +5`, `# beat_detective:`.
- **description** guides the player's character picker (and matching).
- **default** (optional) names the character folder bound by default; the
  player can swap any compatible character into the slot. If the player
  doesn't have that character, the slot plays a stand-in built from the
  slot's own `description:` (give it a display name with `name:`, below),
  and the launcher shows that stand-in.
- **tags** (optional) rank the picker: characters sharing more of the
  slot's tags sort higher. Nothing is filtered out.

### A slot without `default:` — the story's own character

A slot with no `default:` and a `description:` (or `personality:`) IS a
character: the app writes it to `stories/<story>/characters/<slot>/`
as `<slot>.toml` the first time the story is opened, generated from the
block and regenerated whenever the block changes. From then on it works
exactly like a character you shipped as a folder — its own memory, stats,
images, outfits — and the player can promote it into their library and
cast it in other stories. The `vendor` above becomes
`stories/<story>/characters/vendor/vendor.toml`.

```ink
/*
CHARACTERS:
  barkeep:
    name: Old Tom
    description: The bartender who knows everyone's secrets.
    personality: Gruff but fair. Speaks in short sentences and never forgets a face.
    temperature: 0.6
    pronouns: he/him
*/
```

- **name** (optional) — the display name of the generated character. The
  slot name is the folder (and id); `name:` is what the player sees.
- **personality** (optional) — the character's personality prompt, one
  line. When absent, `description` is used.
- **temperature** (optional) — the model temperature for this character.
- **pronouns** (optional) — pronouns the model should use for the
  character (`she/her`, `he/him`, `they/them`).

Want pictures or outfits? Put them in that same folder
(`stories/<story>/characters/barkeep/`); the generated TOML lives beside
them. Want the full character file (voice examples, boundaries, outfit
tables)? Write `barkeep.toml` there yourself — a hand-written file is never
touched, and the block's `personality:` is then ignored. The `default:` key
is for a character that lives somewhere else (the player's library, or a
folder with a different name).

### Casting: who plays the part, what it needs, what stays hidden

These keys shape the launcher's cast screen. They never change how the
story plays.

```ink
/*
CHARACTERS:
  warden:
    description: The iron-fisted warden who runs the block.
    default: briggs
    cast: story
    secret: true
  inmate:
    description: A fellow prisoner. Anyone at all.
    requires: staged_outfit
    min_stages: 3
*/
```

- **cast** (optional) — `story` lists the slot under **Recommended cast**:
  a character the story was written around (the player can still swap
  them). `player` (the default when absent) lists it under **Your cast**,
  a part meant for the player's own characters.
- **secret** (optional, `true`) — hides this slot's row behind a spoiler
  warning, for a character the story reveals as a surprise. To hide the
  whole cast, set `VAR _secret_cast = true` in the story header instead.
- **requires** (optional) — what a character needs to play the part:
  `outfit` (any outfit), `staged_outfit` (an outfit series with two or
  more stages), `transitions` (a staged outfit with transition images).
  Each level includes the ones before it; comma lists are fine. Characters
  that meet it sort to the top of the picker. The others show what they
  lack and can still be picked, because outfit features skip gracefully on
  a character without them.
- **min_stages** (optional) — the fewest series stages the part needs
  (`3` = a three-stage outfit). Two or more implies `staged_outfit`.

None of these lock a slot: a player who opens the spoiler warning can
still recast a `cast: story` or `secret: true` part. Write `{warden}` in
prose and choices, never the default character's name, and avoid gendered
pronouns for a slot, so the text holds up whoever plays it.

If the block uses any casting key, the checker warns when a slot is driven
by outfit tags that need more than its `requires:` declares
([`slot-requirement-undeclared`](../../diagnostics/slot-requirement-undeclared.md)).

Never write `CHARACTER x = "..."` lines — that form is a hard error.

The block is stripped before compilation; the preprocessor injects a `VAR`
per slot (holding the bound character's display name — `{detective}` in
prose renders it) plus the outfit variables each slot needs.

**Related:** [`# speaker:`](../tags/speaker.md),
[`# room:`](../tags/room.md),
[scenes and conversations](../concepts/dialogue-scenes.md),
[creating a character file](../characters/character-files.md).
