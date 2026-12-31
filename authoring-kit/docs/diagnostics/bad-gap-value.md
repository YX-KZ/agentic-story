<!-- keywords: bad-gap-value, checker diagnostic, lint rule -->

# `bad-gap-value`

# gap: takes a duration preset or seconds as a plain number, optionally followed by `locked`.

`# gap: very_short` auto-plays the next statement after a wait drawn from the player's very-short range (Settings → You → Timers; 1–3 s by default), once it has been generated; a tap never hurries it. End the monologue with a `...` so its last line waits for the player's tap. Prefer a preset so players control the pace; write plain seconds (`# gap: 3`) only when the story needs an exact time. `locked` is accepted and changes nothing. Unit suffixes (`3s`, `500ms`) are not allowed — tag durations are plain seconds, decimals welcome.
