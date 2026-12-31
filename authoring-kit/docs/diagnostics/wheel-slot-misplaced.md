<!-- keywords: wheel-slot-misplaced, checker diagnostic, lint rule -->

# `wheel-slot-misplaced`

# wheel_slot: only works on a choice line, inside the bracket or on bare choice text.

The tag pins an Ink CHOICE to a wheel position; on a content line it does nothing, and after the closing `]` it silently fails to attach. Write it like `* [Get in # wheel_slot: right]`.
