<!-- keywords: transition-knot-logic, checker diagnostic, lint rule -->

# `transition-knot-logic`

Logic inside a transition knot diverges between play and skip.

Skipped transition knots execute nothing, so `~` logic inside them runs only for characters who HAVE the media — state silently forks. Keep transition knots presentation-only; do state changes before or after.
