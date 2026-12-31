<!-- keywords: next image in folder, cycle images forward, previous image, cycle images backward, random image from folder, shuffle pictures -->

# media cycle

**Showcase example:** `stories/_showcase/wings/outfits.ink`

## `# media_next:`

Advance the media playlist (per-beat despite the media_ prefix — NOT consumed by the media() handler). Dual door with media_next(). With no active playlist, builds one from the speaker's active outfit layer folder, broadening to character + story media when that folder is empty.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** none (a bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`media_next()`](../functions/media-cycle.md), [`# media:`](media.md), [`How an image gets picked — and how to keep it fast`](../concepts/media-selection.md)

## `# media_prev:`

Rewind the media playlist (per-beat despite the media_ prefix). Dual door with media_prev().

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** none (a bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`media_prev()`](../functions/media-cycle.md)

## `# media_random:`

Show a RANDOM item from the media playlist, avoiding an immediate repeat when the pool holds 2+ items (per-beat despite the media_ prefix — NOT consumed by the media() handler). Dual door with media_random(). Draws from whatever pool is active — a # media: search's valid hits, or, when none exists (or right after an # outfit_transition), the speaker's outfit-layer folder rebuilt on demand, broadening to character + story media when that folder is empty.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** none (a bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`media_random()`](../functions/media-cycle.md), [`How an image gets picked — and how to keep it fast`](../concepts/media-selection.md)
