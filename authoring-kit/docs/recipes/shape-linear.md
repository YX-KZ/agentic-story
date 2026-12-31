<!-- keywords: new story, outline, structure first, skeleton, stub, linear story, scene order, plan the flow -->

# Sketch a linear story's structure before writing dialogue

**Structure first, dialogue second.** Writing the flow and the dialogue at
the same time is where stories (and the models helping write them) get
tangled. Build a version with no generated text at all, play it in the app,
and only add dialogue once the flow is right. Fixing a wrong branch in a
structure pass takes seconds; fixing it after twenty beats are written
takes an afternoon.

A structure pass has three rules:

- **One knot per scene.** Name knots after what happens (`haggle`, not
  `scene_3`).
- **`STUB:` lines instead of dialogue.** Each says which scene you're in and
  what will happen there. No `# beat:` tags yet.
- **Choices say where they go:** `[Go to: haggle]`. When you play it, you
  can see the flow you're testing.

## One way this shape can look

A linear story is a spine of scenes. Branches split off and **rejoin** the
spine, so every path reaches the same ending:

<!-- snippet: recipe_shape_linear#spine -->
```ink
=== arrive ===
STUB: arrive — the player walks up to the cart and the vendor sizes them up.
+ [Go to: haggle] -> haggle
+ [Go to: pay_full_price] -> pay_full_price

=== haggle ===
STUB: haggle — the player talks the price down; the vendor pushes back.
-> hand_over

=== pay_full_price ===
STUB: pay_full_price — the player pays without arguing; the vendor warms up.
-> hand_over

=== hand_over ===
STUB: hand_over — the vendor hands over the goods. Both branches meet here.
+ [Go to: leave] -> leave

=== leave ===
STUB: leave — the player walks off. The story ends.
-> END
```

This is an example, not a template. Your scene count, branches, and endings
come from the story you have in mind.

## Play it, then add the dialogue

1. Run the checker. A structure pass passes `--strict`; the report ends
   with how many `STUB:` lines remain (not an error).
2. Play it in the app. Take every branch. Does each path make sense? Is
   anything missing?
3. Once the flow is right, replace STUBs **one scene at a time**: a
   `# speaker:` + `# beat:` for generated dialogue, prose for narration.
   Check after each scene. When the STUB count reaches zero, the dialogue
   pass is done.

**Finished example of this shape:** `stories/_sarah_street_corner/`. Folders
starting with `_` are samples that ship with the app. Copy one to a new
folder name (no `_`) before editing, because samples are refreshed when the
app is updated.

**See also:** [first conversation scene](first-conversation-scene.md),
[scenes, beats, and conversations](../reference/concepts/dialogue-scenes.md),
[game with rounds](shape-rounds.md), [open chat](shape-open-chat.md).
