<!-- keywords: character pronouns in story text, he or she, first name, last name, gender, non-binary, they them, neopronouns, recast a character, player pronouns -->

# Names and pronouns in story text

Any character can be cast into any slot, so narration should never
hardcode a name or a "she". Write the slot name, a dot, and the word you
picture. The reader sees the cast character's own word:

```ink
{vendor.first_name} slides the cash back. {vendor.She} won't look at you.
You hand {vendor.him} the money. {vendor.Her} hands shake.
The last dollar is {vendor.hers}.
```

| Cast as | Reads |
|---|---|
| Sarah (she/her) | Sarah slides the cash back. She won't look at you. You hand her the money. Her hands shake. The last dollar is hers. |
| Reyes (he/him) | Reyes slides the cash back. He won't look at you. You hand him the money. His hands shake. The last dollar is his. |
| Sam (they/them) | Sam slides the cash back. They won't look at you. You hand them the money. Their hands shake. The last dollar is theirs. |

## Names

- `{vendor}` — the full display name (`name` in the character file).
- `{vendor.first_name}` / `{vendor.last_name}` — the short forms, from
  `first_name` / `last_name` in the character file
  ([character files](../characters/character-files.md#names-and-pronouns)).
  Each falls back to the full name when the character doesn't set it.

Use the full name on first mention and `first_name` after that.

## Pronoun keys

Use the pronoun you picture; any form of any supported set works. The key
stands for a grammatical role, and the reader gets the cast character's
word in that role:

| Role | Write any of | she | he | they | xe |
|---|---|---|---|---|---|
| Subject — "*she* left" | `she` `he` `they` `xe` `ze` `ey` `fae` … | she | he | they | xe |
| Object — "you saw *her*" | `him` `them` `xem` `em` … | her | him | them | xem |
| Possessive — "*her* coat" | `her` `his` `their` `its` `xyr` … | her | his | their | xyr |
| Standalone — "it's *hers*" | `hers` `theirs` `xyrs` … | hers | his | theirs | xyrs |
| Reflexive | `herself` `himself` `themself` `themselves` … | herself | himself | themself | xemself |

**`her` and `his` always mean the possessive** ("her coat", "his coat").
Two cases need a different key:

- "you saw her" → `{vendor.him}` or `{vendor.them}`
- "it's his" → `{vendor.hers}` or `{vendor.theirs}`

**Case:** capitalize the key at the start of a sentence (`{vendor.She}`,
`{vendor.Her}`); UPPERCASE shouts (`{vendor.HER}`).

**In prose tags** (`# media:`, `# beat:` …) write `$vendor.she$`. Beats
rarely need it, though: the character already knows their own pronouns.

## Verbs don't change — write around them

Keys swap the pronoun, never the verb after it. `{vendor.She} is tired`
prints "They is tired" for a they/them character; `{vendor.she}'s gone`
prints "they's gone". Use either:

- the name before a present-tense verb: `{vendor.first_name} is tired.`
- a verb that never changes after a pronoun key — past tense or a modal:
  `{vendor.She} looked tired.` `{vendor.She} can wait.`
  `{vendor.she}'ll be back.` `{vendor.she}'d know.`

The checker warns on a pronoun key followed by `is`, `was`, `has`, `does`,
`'s` or a verb ending in -s
([slot-word-verb-after-pronoun](../../diagnostics/slot-word-verb-after-pronoun.md)).

## The player

`{player.she}`, `{player.them}`, `{player.Their}` … print the player's
pronouns: [`_player_pronouns`](../variables/_player_pronouns.md) when the
story sets it, otherwise the player's Settings sheet. They're read when
the line runs, so a line right after `~ _player_pronouns = "she/her"`
already uses them. Print the player's name with `{_player_name}`
(`{player.first_name}` is an error). A CHARACTERS slot can't be named
`player`. More in [player identity](player-identity.md).

## Where the words come from

The character file's `pronouns` field
([character files](../characters/character-files.md#names-and-pronouns)):

- a built-in set: `"she/her"`, `"he/him"`, `"they/them"`, `"it/its"`,
  `"xe/xem"`, `"ze/hir"`, `"ze/zir"`, `"ey/em"`, `"fae/faer"`,
  `"ve/ver"`, `"e/em"`, `"per/per"`;
- any other set as five forms, subject/object/possessive/possessive
  pronoun/reflexive: `"zhe/zhim/zhis/zhis/zhimself"`;
- a mixed value (`"she/they"`): story text uses the first set.

Missing or unusable pronouns read as they/them. A CHARACTERS-block slot
takes the same `pronouns:`, `first_name:` and `last_name:` keys.

## Mistakes the checker catches

- `{vendor.shee}` — not a key; load error with a "did you mean".
- `{vender.she}` — no slot by that name
  ([slot-word-unknown-owner](../../diagnostics/slot-word-unknown-owner.md)).
- `{vendor.She} is` — see *Verbs* above.
