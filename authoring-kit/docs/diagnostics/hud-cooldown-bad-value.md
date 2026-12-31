<!-- keywords: hud-cooldown-bad-value, checker diagnostic, lint rule -->

# `hud-cooldown-bad-value`

A # hud_cooldown: has no usable seconds, or its message holds { } or |.

`# hud_cooldown: id, seconds` (optionally `, message`) needs a number of seconds above zero — `5`, `2.5`, not `5s` or `soon` — or the tag is ignored. The message is free text but can't contain `{`, `}` or `|` (Ink tags don't take them): write the seconds left as `[time]`, e.g. `# hud_cooldown: flip, 5, Coin is back in [time]s`.
