<!-- keywords: include-outside-story, checker diagnostic, lint rule -->

# `include-outside-story`

An INCLUDE would read a file outside the story folder.

An included file must really be inside the story folder. A symbolic link is refused, and so is a file reached through a linked folder, whatever it points to: a downloaded story could otherwise show any file on the computer as story text. Copy the file into the story folder. (The story folder itself may be a link.)
