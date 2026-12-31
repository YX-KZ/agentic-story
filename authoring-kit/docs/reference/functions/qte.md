<!-- keywords: quick time event, press button in time, reaction test, button combo, sequence challenge, button mashing, rapid press challenge, timed choice, pick fast -->

# qte

**Showcase example:** `stories/_showcase/wings/timing.ink`

## `qte_prompt(action, duration, fail)`

Single-button quick-time event: press the shown action within the duration or divert to fail.

- **Call as:** `~ qte_prompt(action, duration, fail)`

**Related:** [`qte_sequence(buttons, duration, fail)`](qte.md), [`qte_mash(button, target, duration, fail)`](qte.md), [`# qte_attempts:`](../tags/qte.md), [`Add press-the-button quick-time events`](../../recipes/quick-time-events.md)

## `qte_sequence(buttons, duration, fail)`

Multi-button sequence QTE: enter the button string in order within the duration.

- **Call as:** `~ qte_sequence(buttons, duration, fail)`

**Related:** [`qte_prompt(action, duration, fail)`](qte.md)

## `qte_mash(button, target, duration, fail)`

Mash QTE: press one button a target number of times within the duration.

- **Call as:** `~ qte_mash(button, target, duration, fail)`

**Related:** [`qte_prompt(action, duration, fail)`](qte.md)

## `qte_choice(options, duration, fail)`

Timed choice QTE: pick one of the options before the duration expires.

- **Call as:** `~ qte_choice(options, duration, fail)`

**Related:** [`qte_prompt(action, duration, fail)`](qte.md), [`# timer:`](../tags/timer.md)
