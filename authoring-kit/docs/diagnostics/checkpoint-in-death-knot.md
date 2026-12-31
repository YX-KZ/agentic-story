<!-- keywords: checkpoint-in-death-knot, checker diagnostic, lint rule -->

# `checkpoint-in-death-knot`

# checkpoint: shares a knot with # death: — the checkpoint would capture the fatal beat and is skipped.

A checkpoint written at the death beat would resume the player straight back into dying. The runtime skips the write, so the tag does nothing there. Put the checkpoint in the knot BEFORE the danger.
