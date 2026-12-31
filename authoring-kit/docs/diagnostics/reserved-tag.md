<!-- keywords: reserved-tag, checker diagnostic, lint rule -->

# `reserved-tag`

Tag name is reserved for a future release and does nothing today.

The name is frozen for a future feature (see reference/reserved.md) but has NO behavior in this release. Remove it — a story that appears to depend on it will silently not do what it promises. A misspelled tag under a reserved prefix (`# media_tranistion:`) is reported here too, with the nearest real name. For a note of your own, start the tag with `x_`.
