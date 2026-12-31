<!-- keywords: fade between images, crossfade transition, image effect, visual filter on media, black and white, blur the picture, flashback look, combine effects, loop the video, repeat video segment, video start time, play video from timestamp, video end time, stop video at timestamp, keep image across scenes, image stays on knot change, image match confidence, minimum similarity for image, exclude images, avoid matching certain pictures, search a specific folder, image from character folder, story subfolder media, images only or videos only, restrict media kind, image scaling, cover or contain fit -->

# media options

**Showcase example:** `stories/_showcase/wings/media.ink`, `stories/_showcase/wings/conversation.ink`, `stories/_showcase/wings/identity.ink`

## `# media_transition:`

Transition into the new media.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** one of `fade` · `slide_left` · `slide_right` · `slide_up` · `slide_down`
- **Expands `$var$`:** no

**Related:** [`# media:`](media.md)

## `# media_effect:`

Visual effect on the media, as a list of presets separated by spaces or commas, each with an optional strength in parentheses: sepia, blur, grayscale, brightness, contrast, invert, saturate. A bare name uses its built-in strength (sepia(0.8), blur(3px), grayscale(1), brightness(1.3), contrast(1.5), invert(1), saturate(2)); blur takes a pixel length (unitless = px), the others a number or percentage. Effects stack in the written order — `grayscale blur(1px)` is the black-and-white, slightly soft flashback look. Unknown names and unreadable strengths are dropped with a Transparency warning.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# media:`](media.md)

## `# media_loop:`

Loop video playback (boolean or count).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true | false | N`
- **Expands `$var$`:** no

**Related:** [`# media:`](media.md), [`# media_start:`](media-options.md), [`media_video(source)`](../functions/media_video.md)

## `# media_start:`

Video start time.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `m:ss`
- **Expands `$var$`:** no

**Related:** [`# media_end:`](media-options.md), [`# media_loop:`](media-options.md)

## `# media_end:`

Video end time.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `m:ss`
- **Expands `$var$`:** no

**Related:** [`# media_start:`](media-options.md)

## `# media_persistent:`

Persistence mode toggle: true = media survives knot changes, false = restore the default clear-on-knot-change. While on, a description search that finds nothing keeps the current picture instead of showing the placeholder. Works standalone or alongside a media fire; clear_media() blanks the screen without changing the mode.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# media:`](media.md), [`clear_media()`](../functions/clear_media.md)

## `# media_threshold:`

Minimum raw CLIP cosine similarity to accept a match (no default; realistic values ~0.15–0.35). A pick below it counts as no match: the search broadens once to the wider scope (outfit layer → whole character) before showing the placeholder.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** number, min 0, max 1
- **Expands `$var$`:** no

**Related:** [`# media:`](media.md)

## `# media_not:`

Exclusion terms for the media search.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** comma-separated list (tokens trimmed, empties dropped)
- **Expands `$var$`:** yes

**Related:** [`# media:`](media.md)

## `# media_from:`

Restrict the search: 'story' (the whole story folder minus its characters/ cast), a story-relative subfolder taken literally from the story root (media/nature, not nature, for files in media/nature/), or a slot name (that character's images). Also scopes a named file: a bare name is looked up in that scope first, and a slot name points a path's character step at that slot's character.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# media:`](media.md), [`bad-path`](../../diagnostics/bad-path.md)

## `# media_type:`

Restrict media kind for both the search result and the media_next/media_prev/media_random pool: photo = images only; video = videos only, ranked by their .txt sidecar and filename (videos are not in the image index); any (default) = a search finds photos, cycling uses both. No match of the requested kind shows the placeholder with a Transparency warning, never the other kind. An explicit filename is never filtered.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** one of `photo` · `video` · `any`
- **Expands `$var$`:** no

**Related:** [`# media:`](media.md), [`media_video(source)`](../functions/media_video.md)

## `# media_fit:`

Fullscreen fit mode: contain (letterboxed, default) or cover (fill, may crop).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** one of `contain` · `cover`
- **Expands `$var$`:** no

**Related:** [`# media:`](media.md)
