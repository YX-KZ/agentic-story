<!-- keywords: pick image matching the dialogue, expression matches the mood, auto select character image -->

# `# shot:`

Pick the closest image from the speaker's worn outfit folder (their character folder when no outfit is worn) by comparing image captions with the local text-embedding model; an image without a caption is matched by its file name. The chat model picks only when the embedding model is unavailable. With a value: match that visual hint now. Bare / empty: match the moment automatically — a speaking beat defers and matches the character's just-generated line (tone/intensity), a non-speaking beat matches the beat text. There is no minimum score: the closest image is shown even when none fits well. The current image stays only when there is nothing to pick from or the pick fails. Runs after # media: on the same step, so the shot's image replaces that one.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# media:`](media.md), [`# outfit:`](outfit.md), [`# media_per_line:`](media_per_line.md)
