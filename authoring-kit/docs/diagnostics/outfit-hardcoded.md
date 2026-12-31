<!-- keywords: outfit-hardcoded, checker diagnostic, lint rule -->

# `outfit-hardcoded`

A player-cast slot's outfit VAR is compared to a literal name — one character's outfit data copied into the story.

A story works with any character the player casts, and each character's outfits, labels, and series stages are its own data. Comparing `<slot>_request_label`, `<slot>_request_outfit`, `<slot>_outfit`, or `<slot>_outfit_label` to a name read from a character file only matches that one character. Don't list outfits or stages in the story. Commit the player's pick with `# outfit: $<slot>_request_outfit$` (it starts a series at stage 1), advance stages with `# outfit_series: +1` or a transition knot, show the pick with `$<slot>_request_label$`, and branch on `<slot>_outfit_index` / `<slot>_outfit_count` / `<slot>_outfit_at_end`. Comparing against `""` (nothing picked) is fine. If the story ships its own character, mark its slot `cast: story`.
