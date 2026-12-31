<!-- keywords: hub, menu scene, return to the main room, explore locations, repeatable choices -->

# Build a hub menu the player can return to

Hubs are **static**: prose and choices, no `# beat:`. A beat in a scene the
player loops through costs a tap and a fresh generation on every single
visit — save generated dialogue for scenes visited once.

## The hub

`*` choices vanish after one use (perfect for explorations); the `+` exit
persists so the hub can never run dry:

<!-- snippet: recipe_hub_menu#static_hub -->
```ink
=== shop_floor ===
The shop floor is crowded with shelves. The curator nods from the counter.

* [Examine the clockwork bird] -> clockwork_bird
* [Peer into the tide jar] -> tide_jar
+ [Leave the shop] -> street
```

If EVERY choice in a revisitable knot is `*`, the second visit finds them
all consumed and the story ends — the checker flags this as
`once-only-choice-loop`.

## Rooms return to the hub

<!-- snippet: recipe_hub_menu#one_time_room -->
```ink
=== clockwork_bird ===
The bird ticks once in your palm, then stills forever.
-> shop_floor
```

Because the return is a divert back into the same knot, the hub's prose
replays — keep it short and scene-setting.

**See also:** [scenes, beats, and conversations](../reference/concepts/dialogue-scenes.md),
[diagnostics/once-only-choice-loop](../diagnostics/once-only-choice-loop.md).
