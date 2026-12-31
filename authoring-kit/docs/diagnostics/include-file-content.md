<!-- keywords: include-file-content, checker diagnostic, lint rule -->

# `include-file-content`

An included file holds something that belongs in the main file or in a knot.

Above its first knot an included file may hold only declarations: `VAR`, `CONST`, `LIST`, `EXTERNAL` and `STORY_STAT` lines, plus comments and blank lines. Story text, tags, diverts and logic go inside a knot (in stock Ink they would run at the INCLUDE line, at the very start of the story). The `CHARACTERS`, `STYLES`, `THEMES` and `WHEELS` blocks and the story metadata VARs (`_title`, `_agentic_ink_schema`, `_tags`, …) belong in the main file: the launcher reads them there and would ignore them here. A file can't end inside a `/*` comment.
