<!-- keywords: include-placement, checker diagnostic, lint rule -->

# `include-placement`

An INCLUDE is in the wrong place, or names a file twice.

Every `INCLUDE` line goes at the top of the story's main file, above its first knot. Below a knot, or inside an included file, it is an error (stock Ink would read the file and then drop it without a word). A file can be included once: the same path twice, or two paths that differ only by upper/lower case, is an error. A line of story text can't start with the word `INCLUDE` either, because the compiler reads it as an INCLUDE: reword it.
