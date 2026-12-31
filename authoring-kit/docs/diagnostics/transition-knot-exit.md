<!-- keywords: transition-knot-exit, checker diagnostic, lint rule -->

# `transition-knot-exit`

An outfit-transition knot must end with a plain unconditional `-> knot` line.

That final divert is the SKIP exit: a character without transition media jumps straight there. Without it the skip fails open and the knot plays anyway (with no image). End the knot with one unconditional `-> destination`.
