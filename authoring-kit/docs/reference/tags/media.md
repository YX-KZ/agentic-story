<!-- keywords: show an image, change the picture, display a photo matching the scene, semantic image search, play a video -->

# `# media:`

Semantic media search / file selector. Dual door with the media() function. File form needs a supported extension (images png/jpg/jpeg/webp/gif/bmp/avif, video mp4/webm/mov); a named file that is missing, can't be decoded on this OS, or has an unsupported extension (svg/tiff/heic/jxl/mkv/…) shows a "Can't find" / "Can't decode" notice where the media would be; anything else is a semantic description. A bare file name is looked up in the speaker's scope first — worn outfit layer + story media, then the whole character + story media, then every loaded folder (shown with a "found outside scope" warning); duplicates in one tier prefer the exact-case spelling, then the more specific folder. A path with / is exact and literal: relative to the story folder (media/ is never implied — evidence/letter.png names the story's evidence/ folder, media/evidence/letter.png its media/evidence/ folder), then to the speaker's (or # media_from: slot's) character folder — never an ends-with match. Story media is every image/video anywhere in the story folder except its characters/ cast and the root thumbnail.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** prose
- **Expands `$var$`:** yes

**Pitfalls**

- A description value runs the SLOW semantic search — do it once per scene, then cycle the results for free (see the media-selection concept).
- A description search only finds photos. To play a video from a description, use ~ media_video("...") (or add # media_type: video); a named .mp4/.webm/.mov file plays directly.

**Related:** [`# shot:`](shot.md), [`media(source)`](../functions/media.md), [`media_video(source)`](../functions/media_video.md), [`# media_transition:`](media-options.md), [`How an image gets picked — and how to keep it fast`](../concepts/media-selection.md), [`Show the right image for each moment of the scene`](../../recipes/right-image-for-the-moment.md)

**Showcase example:** `stories/_showcase/wings/media.ink`
