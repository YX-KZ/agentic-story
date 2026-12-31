<!-- keywords: persistent side button, inventory button, action the player can always press, grey out a hud button, disable a side button, disable several buttons at once, re-enable a hud button, turn a side button back on, enable several buttons at once, cooldown on a button, stop the player spamming a button, rate limit a hud button, lock a button for a few seconds, button recharge, can't press again for N seconds, remove all hud buttons, clear the side buttons, limited use button, button with charges, hud action result routing, where hud results go -->

# hud

**Showcase example:** `stories/_showcase/wings/hud.ink`

## `# hud_action:`

Declare a persistent HUD button (declared once; effect persists in HUD state). Third part: a sandboxed action knot (logic + ~ hud_route()), or `-> knot` to route the story there directly with no action knot.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `id, Label, action_knot — or — id, Label, -> knot`
- **Expands `$var$`:** no

**Pitfalls**

- Direct form `# hud_action: id, Label, -> knot` jumps the real story — no sandboxed action knot needed.
- End an action knot with `-> DONE`; a plain `-> knot` there moves nobody. To leave: `~ hud_route("knot")`, then `-> DONE`.
- Buttons survive knot changes: `# hud_clear: true` on every exit.

**Related:** [`hud_route(target)`](../functions/hud_route.md), [`# hud_uses:`](hud.md), [`HUD buttons: how an action knot ends`](../concepts/hud-buttons.md)

## `# hud_disable:`

Disable HUD actions by id — one id, or several as a comma list (`fire, scan`; several tags in one beat also add up).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Pitfalls**

- Name several buttons with a comma list — `# hud_disable: fire, scan` — or repeat the tag; both work.
- A sandboxed action knot can't disable its own button (its tags are not read). `~ hud_route("knot")` out to a normal knot that carries the tag, or use `# hud_cooldown:` for a timed lock.

**Related:** [`# hud_action:`](hud.md), [`# hud_enable:`](hud.md), [`# hud_cooldown:`](hud.md)

## `# hud_enable:`

Re-enable HUD actions by id — one id, or several as a comma list (`fire, scan`; several tags in one beat also add up).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Pitfalls**

- Enabling a button does not skip a running `# hud_cooldown:` — it stays locked until the clock runs out.

**Related:** [`# hud_action:`](hud.md), [`# hud_disable:`](hud.md)

## `# hud_cooldown:`

Lock a HUD button for N seconds after each successful press, so a chance action can't be spammed. The button sweeps back to full as it recharges; a press while it is locked does nothing and shows `available in X.X seconds` — or your message, where `[time]` is the seconds left (`Reactor cooling — [time]s`). The message is the last field and may contain commas. Runs on its own clock: not reset by knot changes, frozen while the game is paused, kept in saves.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `id, seconds  — or —  id, seconds, message`
- **Expands `$var$`:** no

**Pitfalls**

- The message is the LAST field and may contain commas, but never `{`, `}` or `|` — write the seconds-left as `[time]`: `# hud_cooldown: flip, 5, Coin is back in [time]s`.
- The lock starts when a press succeeds — a refused press (button already locked) never restarts it.
- It is NOT reset by knot changes (unlike `# hud_uses:`), is frozen while a menu/dialog is open, and is kept in saves.
- Declare it after the `# hud_action:` it belongs to (same beat is fine). Seconds must be a positive number.

**Related:** [`# hud_action:`](hud.md), [`# hud_uses:`](hud.md), [`# hud_disable:`](hud.md)

## `# hud_clear:`

Remove all HUD actions.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# hud_action:`](hud.md)

## `# hud_uses:`

Set a per-scene use limit for a HUD action.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `id, count`
- **Expands `$var$`:** no

**Related:** [`# hud_action:`](hud.md)

## `# hud_output:`

Where HUD action result text appears.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `toast` · `inline`
- **Expands `$var$`:** no

**Related:** [`# hud_action:`](hud.md)
