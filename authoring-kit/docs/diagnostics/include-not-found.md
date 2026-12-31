<!-- keywords: include-not-found, checker diagnostic, lint rule -->

# `include-not-found`

The file an INCLUDE names can't be read from the story folder.

The path is fine but there is no readable file there. Check the spelling, including upper/lower case: `INCLUDE chapter.ink` does not match a file named `Chapter.ink` on any OS, so the story behaves the same on macOS, Windows and Linux (the message gives the name on disk). The target must be a regular file holding UTF-8 text, not a folder.
