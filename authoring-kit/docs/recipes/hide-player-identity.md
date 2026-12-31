<!-- keywords: stranger, character doesn't know me, hidden identity, unmasking, meet as strangers -->

# Make some characters not know who the player is

By default every character knows the player's settings-sheet name. For
stranger meetings, disguises, and unmaskings, deny that knowledge with
`_player_unknown` — those characters start nameless and only learn a name
in-world (being told counts; it becomes a belief they keep).

## 1. Deny the sheet at the top of the file

`"all"` denies every character; a comma list (`"stranger, guard"`) denies
specific slots. `_player_known` re-grants over a denial.

<!-- snippet: recipe_hidden_identity#deny_the_sheet -->
```ink
VAR _player_unknown = "all"
VAR _player_known = ""
```

## 2. Write the stranger scene

Denied characters genuinely have no name for the player — reinforce it in
the beat so the model never invents one:

<!-- snippet: recipe_hidden_identity#meet_as_strangers -->
```ink
=== meeting ===
# speaker: stranger
# max_exchanges: 2
# beat: Size up this person you have never seen before. Do not use any name for them — you do not know one.

+ [Lower your hood] -> unmasking
```

## 3. The unmasking

Both VARs are plain variables — flip them mid-story with ordinary logic.
Granting takes effect on the next generated line:

<!-- snippet: recipe_hidden_identity#unmasking -->
```ink
=== unmasking ===
~ _player_known = "all"
-> recognition

=== recognition ===
# speaker: stranger
# max_exchanges: 0
# beat: You suddenly recognize who stands before you. React to knowing them after all.
...
-> END
```

**See also:** [`_player_unknown`](../reference/variables/_player_unknown.md),
[`_player_known`](../reference/variables/_player_known.md),
[player identity](../reference/concepts/player-identity.md).
