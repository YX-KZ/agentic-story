<!-- keywords: play a video, show a video clip, loop a video n times, only search videos -->

# `media_video(source)`

Video-only form of media(): resolve and play a video from logic, honoring the # media_* options (# media_loop: N plays it N times). Never shows a photo — a miss shows the placeholder.

- **Call as:** `~ media_video(source)`

**Pitfalls**

- Videos are found by their .txt sidecar and filename words (the VLM does not describe videos) — write a sidecar for every clip you want a description search to reach.
- Animated GIF/WebP are images: use media() for them; # media_loop: does not control their looping.

**Related:** [`media(source)`](media.md), [`# media_type:`](../tags/media-options.md), [`# media_loop:`](../tags/media-options.md)

**Showcase example:** `stories/_showcase/wings/media.ink`
