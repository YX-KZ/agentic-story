<!-- keywords: media-video-not-video, checker diagnostic, lint rule -->

# `media-video-not-video`

~ media_video() was given an image file, or a # media_type: other than video.

media_video() only ever plays a video (mp4, webm, mov): it searches videos by their .txt sidecar and filename, and ignores # media_type:. An image filename can never play through it, and a `# media_type: photo` before it contradicts the call. Use ~ media() for images — animated GIF and WebP are images too, and loop on their own (# media_loop: controls videos only).
