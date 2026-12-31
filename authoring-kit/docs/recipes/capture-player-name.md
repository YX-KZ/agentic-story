<!-- keywords: ask for a name, store the name, characters remember the player, name capture, introduce yourself, remember me next time -->

# Ask the player their name, store it, and have characters remember it

The player types their name once; the character greets them by it, and —
because the moment is stamped as a salient memory — remembers them in every
later session. Three pieces: capture typed input, cast it as the player's
identity, and stamp the memory.

## 1. Declare the variables

`_player_name` is the reserved identity VAR (characters use it as the
player's name); the second VAR receives the raw typed input.

<!-- snippet: recipe_capture_name#declare_vars -->
```ink
VAR _player_name = ""
VAR player_name_input = ""
```

## 2. Ask, and capture what they type

The ask knot **parks**: `# input_var:` routes the next typed line into the
variable, and `# after_exchanges: 1` hard-cuts to the recording knot the
moment the player answers — before any reply generates. Keep a visible `+`
choice so the scene holds (and as the opt-out).

<!-- snippet: recipe_capture_name#ask_name -->
```ink
=== ask_name ===
# speaker: host
# max_exchanges: 12
# after_exchanges: 1 -> record_name
# show_choices: always
# input_var: player_name_input
# beat: Ask the guest for their name so you can enter it in the guest book.

+ [Stay anonymous] -> anonymous_guest
```

## 3. Record it — identity plus memory

A contentless logic knot guards the empty case, casts the identity, and
stamps a salient memory. `# memory_event:` writes third-person, in your
words, and expands `$var$`:

<!-- snippet: recipe_capture_name#record_name -->
```ink
=== record_name ===
{ player_name_input == "":
    -> anonymous_guest
}
~ _player_name = player_name_input
# memory_event: The player introduced themselves as $player_name_input$ and signed the guest book.
-> greet_by_name
```

## 4. Use it now…

<!-- snippet: recipe_capture_name#greet_by_name -->
```ink
=== greet_by_name ===
# speaker: host
# max_exchanges: 0
# beat: Greet the guest by name now that they have signed the book.
...
-> next_visit
```

## 5. …and in every later session

`# memory_recall: event` pulls the latest authored memory back and pins it
beside the beat. Always write the beat to survive an empty recall — a
first-time player has no history:

<!-- snippet: recipe_capture_name#recall_name -->
```ink
=== next_visit ===
# speaker: host
# memory_recall: event
# max_exchanges: 0
# beat: If you remember this guest signing the book before, welcome them back by what you remember. If you have no memory of them, greet them as a new face.
...
-> END
```

## In narration

Print the name with `{_player_name}`. Capture pronouns the same way into
`_player_pronouns` (e.g. a choice that sets `~ _player_pronouns =
"she/her"`), and narration can use `{player.she}`, `{player.them}`,
`{player.Their}` from the very next line
([names and pronouns](../reference/concepts/names-and-pronouns.md)).

**See also:** [`# input_var:`](../reference/tags/input_var.md),
[`_player_name`](../reference/variables/_player_name.md),
[`# memory_event:`](../reference/tags/memory_event.md),
[`# memory_recall:`](../reference/tags/memory_recall.md),
[the memory system](../reference/concepts/memory-system.md).
