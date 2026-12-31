<!-- keywords: image changes every line, reaction picks the picture, expression drives the image, portrait follows the mood, talking head -->

# `# media_per_line:`

Every line a character speaks in this knot — the beat's opening line, each reply, interjections — re-picks the image to match the speaker's reaction: the reply's expression and private thought (the spoken line when those are missing) matched against image captions, the same matcher as a bare # shot: (no LLM call unless the embedding model is unavailable). The pool is the knot's # media: search playlist when there is one (30 hits unless # media_count: says otherwise, kept in CLIP order with no ranker call), else the speaker's worn outfit layer, else their character folder. There is no minimum score: the closest image is shown even when none fits well, and the current image stays only when there is nothing to pick from or the pick fails. A line superseded mid-reply never swaps late. The player's lines and monologue statements don't re-pick.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Pitfalls**

- Captions do the matching. An image with no .txt caption is matched by its filename alone — caption (or name) the files by expression and body language: angry, looks away, arms crossed.
- Pair it with a # media: description to pin the framing ("waist-up, looking at the camera"); alone, it picks from the speaker's whole outfit layer or character folder.

**Related:** [`# shot:`](shot.md), [`# media:`](media.md), [`# media_count:`](media_count.md), [`Show the right image for each moment of the scene`](../../recipes/right-image-for-the-moment.md)
