<!-- keywords: bad-knot-name, checker diagnostic, lint rule -->

# `bad-knot-name`

Knot/stitch name starts with a digit (or is otherwise unusable).

Ink compiles digit-leading names, but the runtime flow-tracker only recognises names beginning with a letter or `_` — the scene becomes invisible to name-based features. Rename (`stage_2` not `2stage`). Also never start a stitch name with `function`.
