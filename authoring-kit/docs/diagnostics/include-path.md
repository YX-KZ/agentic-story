<!-- keywords: include-path, checker diagnostic, lint rule -->

# `include-path`

An INCLUDE path isn't a plain path inside the story folder.

`INCLUDE` takes one path, relative to the story folder (the folder the main `.ink` file is in): `INCLUDE chapters/one.ink`. Use `/` between folders. Names may use letters, digits, `_`, `-` and `.` only, and the file must end in lowercase `.ink`. Not allowed: quotes, backslashes, a leading `/` or `~`, a drive letter or any `:`, `..` or `./`, a name starting with `.`, spaces, non-ASCII letters, more than 4 folder levels, a Windows device name (`con`, `nul`, `com1`…), and the main-file names (`<folder>.ink`, `main.ink`, `story.ink`). A bare `INCLUDE` with no file name is the same error. The message names what is wrong with the path as written; fix the path, and move the file if it sits outside the story folder.
