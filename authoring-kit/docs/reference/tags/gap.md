<!-- keywords: auto advance monologue, seconds between lines, dramatic pause, timed speech, no tap to continue -->

# `# gap:`

Monologue: the wait between statements — a duration preset (very_short … marathon: the player's Settings → You → Timers range, a fresh draw per wait; the recommended form) or plain seconds when the story needs an exact time → the speech auto-plays with no tap (a gate: the next statement plays once the gap has elapsed AND it has been generated). A tap never hurries it (`locked` is accepted and adds nothing). After the last statement a monologue riding a `...` (the usual shape — always write it) waits for a tap, so the final line can be read; to cut a speech off on purpose (someone barges in), put a # timer: N -> knot on the monologue knot. Each wait runs as a standard story timer — the usual timer widget, styled by the # timer_* tags; # timer_visible: false hides it. Absent → tap-to-continue. A # mark: [hold: N] replaces the gap before that mark's first statement.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** `preset  — or —  N  (optionally followed by locked)`
- **Expands `$var$`:** no

**Pitfalls**

- The gap is a gate: the next statement plays once the wait has passed AND it has been generated. A tap never hurries it. Prefer a preset (`# gap: very_short`) so players set the pace; a plain number only for an exact, story-stated time. Each wait shows as the standard story timer; `# timer_visible: false` hides it.

**Related:** [`# mark:`](mark.md), [`# type:`](type.md), [`bad-gap-value`](../../diagnostics/bad-gap-value.md), [`Write a monologue that hits your points, with pacing and interruptions`](../../recipes/planned-monologue.md)

**Showcase example:** `stories/_showcase/wings/monologue.ink`
