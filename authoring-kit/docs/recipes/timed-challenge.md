<!-- keywords: time limit, countdown pressure, answer before time runs out, bomb timer -->

# Add a countdown the player must beat

Two forms, one engine. The **passive gate** is a one-liner: duration and
destination in one tag, and the knot needs no other exit — the timer holds
the scene open. The **named form** separates the timer from its settings
when you need to cancel it.

## Race the gate

The player acts before zero, or the gate diverts:

<!-- snippet: recipe_timer#race_the_gate -->
```ink
=== wire_room ===
# timer: short -> too_late
The casing is open. The red wire waits.

+ [Cut the red wire] -> cut_wire
```

## Named timer with an explicit fail route

`# timer_scope: knot` retires the timer if the story leaves the knot first.
The settings tags configure a timer — they never CREATE one; only `# timer:`
does (the checker flags settings with no timer):

<!-- snippet: recipe_timer#named_timer -->
```ink
=== cut_wire ===
# timer: defusal
# timer_duration: very_short
# timer_fail: -> too_late
# timer_scope: knot
# speaker: handler
# max_exchanges: 0
# beat: Talk them through the final cut, fast and steady.

+ [Snip] -> defused
```

## Cancel on success

<!-- snippet: recipe_timer#cancel_on_success -->
```ink
=== defused ===
~ timer_cancel()
The device goes quiet.
-> END
```

**Use a length preset, not a number.** `very_short`, `short`,
`medium`, `long`, `very_long`, `marathon` — each player gives every preset a
range in Settings → Timers (e.g. `short` is 8–15 s by default), and each timer
picks a time inside it. Players who read slowly, or want more tension, set it
their way. Write plain seconds (`# timer: 5 -> boom`) only when the story itself
states the time — "this message will self-destruct in five seconds". `10s` is
an error either way.

**See also:** [`# timer:`](../reference/tags/timer.md),
[timer options](../reference/tags/timer-options.md),
[timer control functions](../reference/functions/timer-control.md),
[`# timer_idle:`](../reference/tags/timer_idle.md) for "player went quiet"
nudges.
