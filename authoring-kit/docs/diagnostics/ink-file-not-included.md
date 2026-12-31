<!-- keywords: ink-file-not-included, checker diagnostic, lint rule -->

# `ink-file-not-included`

An .ink file is in the story folder but no INCLUDE names it.

Only the main file and the files it INCLUDEs are part of the story. Another `.ink` file in the folder is not loaded: its knots don't exist as far as the story is concerned, and a divert to one of them is an error. Add `INCLUDE <path>` for it at the top of the main file, or delete or move the file if it is a leftover. Files under the story's `characters/` folder are not reported.
