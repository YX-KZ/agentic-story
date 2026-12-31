<!-- keywords: change character clothes, wear an outfit, character appearance state, outfit for a specific character slot, dress a particular character, exclude outfit from search, never match this outfit, outfit with numbered stages, progressive outfit states, outfit change animation knot, transition between outfit stages -->

# outfit

**Showcase example:** `stories/_showcase/wings/outfits.ink`

## `# outfit:`

Semantic outfit search for the speaking character. A character starts UN-WORN (bare character-root media scope) until this fires — outfits are opt-in, not auto-applied. Two reserved values: `default` re-selects the character's declared default outfit; `none` un-wears back to the character-root scope.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Pitfalls**

- Characters start UN-worn (root-image scope). Reserved values: `default` (declared default), `none` (un-wear).

**Related:** [`# outfit_series:`](outfit.md), [`# outfit_request:`](outfit-request.md), [`# outfit_menu:`](outfit-menu.md), [`Defining outfits in the character file`](../characters/outfits.md), [`How an image gets picked — and how to keep it fast`](../concepts/media-selection.md), [`Give a character outfits and switch between them`](../../recipes/outfits-and-transitions.md)

## `# outfit_for:`

Character slot the outfit tags apply to. Target resolution: outfit_for → current speaker → the sole slot of a single-character story; unresolvable = Transparency warning, tag ignored.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# outfit:`](outfit.md)

## `# outfit_not:`

Exclusion terms for the outfit search.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** comma-separated list (tokens trimmed, empties dropped)
- **Expands `$var$`:** yes

**Related:** [`# outfit:`](outfit.md)

## `# outfit_series:`

Step (+N/-N) or set (absolute N) the outfit-series index — plain forms only, no dice/ran. Stages are the character's data (count and looks differ per character): advance relatively as the story moves on and branch on \<slot>_outfit_index / _outfit_count / _outfit_at_end.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Pitfalls**

- Stages are character data — how many there are and what each looks like differ per character. Step relatively (`+1` when the story moves on); use absolute `1` to restart, never a number looked up from one character's file.
- `# outfit:` with a new outfit already starts at stage 1 — don't follow a menu pick with an absolute stage.
- Branch on `<slot>_outfit_index`, `<slot>_outfit_count`, `<slot>_outfit_at_end` — never on stage labels.

**Related:** [`# outfit:`](outfit.md), [`# outfit_transition:`](outfit.md), [`Defining outfits in the character file`](../characters/outfits.md), [`outfit-hardcoded`](../../diagnostics/outfit-hardcoded.md)

## `# outfit_transition:`

Knot-level: entering the knot auto-advances the target slot's series (+1, clamped) and plays it as a transition — one random image from the transition folder (\<base>/t\<N>) when it has images, else the whole knot is SKIPPED straight to its final divert (nothing inside runs). Value = target slot; bare form resolves speaker → sole slot. Never combine with # outfit_series.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# outfit_series:`](outfit.md), [`transition-knot-exit`](../../diagnostics/transition-knot-exit.md)
