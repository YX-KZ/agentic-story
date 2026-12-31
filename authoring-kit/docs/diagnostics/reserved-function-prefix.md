<!-- keywords: reserved-function-prefix, checker diagnostic, lint rule -->

# `reserved-function-prefix`

Your function (or EXTERNAL) uses a framework function-family prefix.

Future framework functions are only ever added under the family prefixes `media_`, `timer_`, `metronome_`, `pacing_`, `qte_`, `screen_`, `audio_`, `hud_`, `dialogue_`, `input_` (and `game_`, which is an error). If a later release adds a built-in with your function's exact name, Ink treats your function as the built-in's fallback and the built-in silently wins. Rename it with your own prefix (`my_fade` rather than `screen_fade_slow`). Knot and stitch names are not affected.
