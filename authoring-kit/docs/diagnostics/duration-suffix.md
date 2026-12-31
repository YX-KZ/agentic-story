<!-- keywords: duration-suffix, checker diagnostic, lint rule -->

# `duration-suffix`

Durations take a preset name or bare seconds — unit suffixes are illegal.

Write a preset (`very_short`, `short`, `medium`, `long`, `very_long`, `marathon` — the player's own range for each, set in Settings → You → Timers) or, when the story states an exact time, bare seconds (`# timer: 5`) — never `10s`, `10sec`, or `2m`. The suffix makes the value unparseable and the tag is dropped.
