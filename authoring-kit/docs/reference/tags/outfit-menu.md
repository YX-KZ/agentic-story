<!-- keywords: let the player pick an outfit from a list, outfit dropdown menu, selection list of outfits with thumbnails, outfit menu target slot, which character the menu lists -->

# outfit menu

**Showcase example:** `stories/_showcase/wings/outfits.ink`

## `# outfit_menu:`

Open a modal selection list of the target character's outfits — one row per outfit, a series outfit is ONE row (never its stages) — (label + fits/prompt description + square thumbnail) and wait for the player's pick. Value = overlay title (empty = default). No LLM call and NO auto-apply: the pick is written to \<slot>_request_outcome (always `exact`) / \<slot>_request_outfit / \<slot>_request_label / \<slot>_request_reason (empty) / \<slot>_request_desc, then the story falls through to the knot's divert — read the VARs there (never in this knot), confirm with the player, and commit via `# outfit: $<slot>_request_outfit$` (a series starts at stage 1; the story advances stages). The menu is a mandatory pick (no dismiss); author any decline path as a choice on the confirmation knot. Belongs on a contentless logic knot (tags + divert). Target resolution mirrors # outfit: (outfit_menu_for → speaker → sole slot).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Pitfalls**

- One row per OUTFIT — a series outfit is ONE row, never one per stage. The player picks the outfit; committing it starts the series at stage 1, and the story advances stages with `# outfit_series: +1` or transition knots.
- Never copy outfit ids, labels, or stage names from a character file into the story, and never map the pick to a stage number — the player's character has different outfits. Use `$<slot>_request_outfit$` / `$<slot>_request_label$` as-is.

**Related:** [`# outfit_menu_for:`](outfit-menu.md), [`# outfit:`](outfit.md), [`# outfit_request:`](outfit-request.md), [`# outfit_series:`](outfit.md), [`outfit-menu-var-same-knot`](../../diagnostics/outfit-menu-var-same-knot.md), [`outfit-hardcoded`](../../diagnostics/outfit-hardcoded.md)

## `# outfit_menu_for:`

Character slot # outfit_menu: applies to (mirrors # outfit_for:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# outfit_menu:`](outfit-menu.md)
