<!-- keywords: hud button, stuck in a loop, hud button does nothing, leave a loop from a button, -> DONE, action knot, how an action knot ends, hud_route, button moves the story, side button -->

# HUD buttons: how an action knot ends

A HUD button sits at the edge of the screen and can be pressed in any scene
until you remove it. There are two kinds:

| You write | A press |
|---|---|
| `# hud_action: tally, Count a Lap, tally_action` | runs the **action knot** `tally_action`, then puts the player back where they were |
| `# hud_action: finish, Finish Line, -> finish_line` | moves the story to `finish_line`, like a choice would. No action knot |

## What a press does with an action knot

1. The app saves the story's position.
2. It jumps to the action knot and runs it.
3. It puts the position back. Changes the knot made to `VAR`s are kept.
4. The knot's text shows as a toast. With
   [`# hud_output: inline`](../tags/hud.md) on the scene it is added to the
   text box instead.

Tags inside an action knot are ignored, except `# sfx:`.

## How an action knot ends

| Ending | What happens |
|---|---|
| `-> DONE` | The action is finished and the player stays where they were. **Every action knot ends this way.** |
| `~ hud_route("knot")`, then `-> DONE` | The action finishes, its toast shows, then the story moves to `knot`. |
| `-> other_knot` | **Does not move the player.** `other_knot` runs inside the action, its text becomes a toast, and the player is still where they were. |
| `->->` | A runtime error: a press is not a tunnel call. The toast and any `hud_route` are lost, and the story stops responding: its choices no longer work. |
| `-> END` | The same as `-> DONE`. It does **not** end the story. |
| no ending | Works like `-> DONE`, but the app warns about the missing ending. Write `-> DONE`. |

`hud_route` takes a bare knot name (`hud_route("track_exit")`, never
`"-> track_exit"`). If an action calls it twice, the first call wins.

## Leaving a loop from a button

A scene that loops back to itself keeps the player in it until something
moves them out. A button can be that something:

```ink
VAR laps = 0

=== lap ===
# hud_action: tally, Count a Lap, tally_action
# hud_action: leave, Leave the Track, leave_action
You are on the track. Laps counted: {laps}.
...
+ [Keep going] -> lap

=== tally_action ===
~ laps += 1
Lap counted.
-> DONE

=== leave_action ===
~ hud_route("track_exit")
-> DONE

=== track_exit ===
# hud_clear: true
You step off the track.
-> END
```

**Count a Lap** stays: the lap count goes up and the player is still on
the track. **Leave the Track** moves the player to `track_exit` once the
action has finished.

The mistake that keeps players stuck in the loop:

```ink
=== leave_action ===
-> track_exit          // WRONG: track_exit runs inside the action
```

The player sees "You step off the track." as a toast and is still on the
track. The `# hud_clear:` in `track_exit` is ignored too, because it is a
tag inside an action. Write `~ hud_route("track_exit")` and `-> DONE`
instead, or make the button direct:
`# hud_action: leave, Leave the Track, -> track_exit`.

## Remove the buttons on the way out

Buttons stay on screen when the story changes knots. Put
`# hud_clear: true` on every way out of the scene, including the knots
your buttons move the player to, or the buttons follow the player into
the rest of the story.

## `-> DONE` and `-> END` in an ordinary knot

Outside an action knot, the app treats the two the same: the story ends,
The End shows and a completion is recorded. Write `-> END` for an ending,
so it reads as one.

## A working example

The showcase sample's HUD Room, `stories/_showcase/wings/hud.ink`, has
all three buttons: one that stays, one that leaves through `hud_route`, and
a direct one ([the showcase, file by file](../../samples/showcase.md)).
