<!-- keywords: bad-path, checker diagnostic, lint rule -->

# `bad-path`

# media_from: must be story-relative — absolute paths and URL schemes are rejected.

Use a story-relative subfolder (`# media_from: gallery`) or a declared slot name. Absolute paths and schemes would escape the story's media sandbox, so the value is ignored and the search falls back to all folders.
