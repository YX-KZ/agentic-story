<!-- keywords: quick time event retries, how many tries, failed qte costs time, lose seconds on failure, screen effect on qte fail, shake on missed press -->

# qte

## `# qte_attempts:`

Attempts allowed per QTE.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** integer
- **Expands `$var$`:** no

**Related:** [`qte_prompt(action, duration, fail)`](../functions/qte.md), [`Add press-the-button quick-time events`](../../recipes/quick-time-events.md)

## `# qte_time_penalty:`

Seconds removed from the timer per failed attempt.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** seconds (plain number) or a preset (`very_short`, `short`, `medium`, `long`, `very_long`, `marathon`) — unit suffixes are illegal
- **Expands `$var$`:** no

**Related:** [`qte_prompt(action, duration, fail)`](../functions/qte.md)

## `# qte_fail_effect:`

Screen feedback on a failed QTE attempt.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `none` · `shake` · `flash_red` · `full`
- **Expands `$var$`:** no

**Related:** [`qte_prompt(action, duration, fail)`](../functions/qte.md), [`screen_shake(intensity, duration_ms)`](../functions/screen-effects.md)
