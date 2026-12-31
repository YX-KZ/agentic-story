<!-- keywords: checkpoint-duplicate-label, checker diagnostic, lint rule -->

# `checkpoint-duplicate-label`

Two checkpoint labels land in the same save slot — reaching either overwrites the other.

Labels are slugged to `checkpoint_<slug>` slot names, and the slug is the checkpoint's identity: `Chapter One` and `chapter one!` are the SAME slot. That is the overwrite contract working as designed for the same checkpoint reached again — but two different story moments sharing a slug silently clobber each other. Make labels unique per story.
