<!-- keywords: timer survives knot change, stop timer on scene exit, timer length, how long the countdown runs, what happens when time runs out, timeout divert, cancel the countdown via tag, stop the timer with a tag, timer appearance, bar or ring countdown, hidden timer, invisible countdown, timer warning sound, alert when almost out of time, timer urgency effects, countdown panic escalation, where the timer shows on screen, move the countdown display -->

# timer options

**Showcase example:** `stories/_showcase/wings/timing.ink`, `stories/_showcase/wings/small_talk.ink`

## `# timer_scope:`

Lifetime of timers created after this tag: auto-cancel silently on leaving the creating stitch/knot (default knot), or persist for the whole story. Passive gates are always knot-scoped; idle timers default to stitch scope.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `stitch` · `knot` · `story`
- **Expands `$var$`:** no

**Related:** [`# timer:`](timer.md)

## `# timer_duration:`

Timer length: a named preset (very_short, short, medium, long, very_long, marathon — each a player-set range in Settings → You → Timers, a fresh draw per start; the recommended form) or plain seconds for an exact, story-stated time.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** seconds (plain number) or a preset (`very_short`, `short`, `medium`, `long`, `very_long`, `marathon`) — unit suffixes are illegal
- **Expands `$var$`:** yes

**Related:** [`# timer:`](timer.md)

## `# timer_fail:`

Divert target when the timer expires.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `-> knot_name`
- **Expands `$var$`:** no

**Related:** [`# timer:`](timer.md)

## `# timer_stop:`

Kill all timers. Dual door with the timer_stop() function.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** none (a bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# timer:`](timer.md), [`timer_stop()`](../functions/timer-control.md)

## `# timer_style:`

Timer widget appearance.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `bar` · `arc` · `digital` · `minimal` · `hidden`
- **Expands `$var$`:** no

**Related:** [`# timer:`](timer.md)

## `# timer_visible:`

Show or hide the timer widget (including a monologue # gap: wait, which is a standard timer).

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# timer:`](timer.md)

## `# timer_warning:`

Seconds remaining at which the timer enters its warning state.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** seconds (plain number) or a preset (`very_short`, `short`, `medium`, `long`, `very_long`, `marathon`) — unit suffixes are illegal
- **Expands `$var$`:** no

**Related:** [`# timer:`](timer.md), [`# sfx:`](sfx.md)

## `# timer_urgency:`

Escalation effect as time runs out (accelerate is reserved, not built).

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `none` · `color_shift` · `pulse` · `heartbeat`
- **Reserved value names (no behavior yet):** `accelerate`
- **Expands `$var$`:** no

**Related:** [`# timer:`](timer.md)

## `# timer_position:`

Docked timer placement.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `top` · `bottom` · `top_left` · `top_right` · `bottom_left` · `bottom_right`
- **Expands `$var$`:** no

**Related:** [`# timer:`](timer.md)
