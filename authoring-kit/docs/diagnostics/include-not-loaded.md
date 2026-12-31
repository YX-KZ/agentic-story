<!-- keywords: include-not-loaded, checker diagnostic, lint rule -->

# `include-not-loaded`

The checker was given a main file without the files it INCLUDEs.

The story has an `INCLUDE` line but the included file was not handed to the compiler. Run the checker on the story's main `.ink` file inside its story folder, so the included files can be found next to it: `agentic-story check stories/my_story/my_story.ink`. If the message says the loader and the compiler disagree, that is a bug in the app, not in the story: report it with the story's INCLUDE lines.
