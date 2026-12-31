<!-- keywords: more than 7 images, bigger image pool, keep N search results, how many images a search keeps -->

# `# media_count:`

Keep the top N hits of a # media: description search as the playlist instead of the default 7 (media_next / media_prev / media_random cycle them; # media_per_line: picks among them). Setting it switches the search to pool mode: the hits stay in CLIP score order and no ranker LLM call is made — # media_not: still runs its exclusion pass. The image shown is the top hit. Ignored by a named file.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** integer, min 1
- **Expands `$var$`:** no

**Pitfalls**

- Setting it switches the search to pool mode — no ranker LLM call, so the first image is CLIP's top hit, not an LLM's judgment. # media_not: still filters.

**Related:** [`# media:`](media.md), [`# media_next:`](media-cycle.md), [`# media_per_line:`](media_per_line.md)
