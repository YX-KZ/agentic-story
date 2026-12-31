<!-- keywords: reserved-external, checker diagnostic, lint rule -->

# `reserved-external`

EXTERNAL declaration collides with a framework or reserved function.

The name is either a framework external (declared for you — delete your line) or reserved for the future (`audio_*`, `game_*`, …) — rename your function. The same names can't be reused by your own Ink functions, knots, or stitches either: that is a load error, because Ink would mix your definition up with the built-in.
