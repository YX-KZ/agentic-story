<!-- keywords: does the character know my name, player identity resolution, anonymous player, character sheet -->

# Player identity

Who does a character think the player is? Resolution order, highest wins:

1. **A name this character learned in-world** — the player introduced
   themselves (or lied). Witness-scoped: telling one character never
   informs another.
2. **Story-cast identity VARs** — [`_player_name`](../variables/_player_name.md),
   `_player_pronouns`, `_player_persona`: the story casts the player as
   someone for this adventure.
3. **The settings sheet** — the player's app-wide character sheet. Known to
   every character by default, unless denied (below).
4. **Anonymous** — no name exists; characters are instructed never to
   invent one.

## Denying the sheet — stranger stories

[`_player_unknown`](../variables/_player_unknown.md) (`"all"` or a comma
slot-list) makes characters start nameless; they only learn names in-world.
[`_player_known`](../variables/_player_known.md) re-grants over a denial.
Both are plain VARs — flip them mid-story for unmaskings.

## Collecting a name

Capture typed input with [`# input_var:`](../tags/input_var.md) and assign
it to `_player_name` — the full pattern is the
[capture-player-name recipe](../../recipes/capture-player-name.md).

An empty sheet is the player's choice to be anonymous — stories should
handle a nameless player gracefully rather than forcing an answer.

## The player in story text

`{_player_name}` prints the name. `{player.she}`, `{player.them}`,
`{player.Their}` … print the player's pronouns, using the same order as
above (`_player_pronouns`, then the sheet, then they/them). They're read
when the line runs, so a line right after `~ _player_pronouns = "he/him"`
already uses them. See [names and pronouns](names-and-pronouns.md).
