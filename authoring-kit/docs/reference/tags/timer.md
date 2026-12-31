<!-- keywords: countdown timer, time limit on a choice, auto advance after seconds, timed challenge -->

# `# timer:`

Start a named timer, or a passive gate that diverts when it expires (`# timer: short -> knot`; prefer a length preset — the player's Settings → You → Timers range — over plain seconds). Knot-scoped by default: leaving the creating knot silently retires it (see timer_scope).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `name | N -> knot_name`
- **Expands `$var$`:** yes

**Pitfalls**

- Prefer a length preset (`short`, `long`, …) over a number: each player sets a range per preset in Settings → You → Timers and every timer draws a time inside it. Write plain seconds only when the story itself states the time ("self-destructs in five seconds").

**Related:** [`# timer_fail:`](timer-options.md), [`# timer_idle:`](timer_idle.md), [`timer_cancel()`](../functions/timer-control.md), [`Add a countdown the player must beat`](../../recipes/timed-challenge.md)

**Showcase example:** `stories/_showcase/wings/small_talk.ink`, `stories/_showcase/wings/timing.ink`
