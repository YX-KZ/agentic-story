<!-- keywords: death-missing-end, checker diagnostic, lint rule -->

# `death-missing-end`

The # death: knot never diverts to END — the death screen expects the story to end.

The death screen shows at the END settle, after the knot's prose plays. End the death knot with `-> END`. (If it doesn't, the runtime warns and shows the screen at the next settle anyway — but timers, media, and choices in the meantime are undefined territory.) This check is a line-scan heuristic; a death knot that routes through a second knot to END false-positives and can be ignored.
