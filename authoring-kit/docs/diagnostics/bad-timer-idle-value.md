<!-- keywords: bad-timer-idle-value, checker diagnostic, lint rule -->

# `bad-timer-idle-value`

# timer_idle: needs `N -> stitch` with a positive duration.

The idle timer counts true player silence and needs both a duration and a destination: `# timer_idle: short -> nudge`. Duration follows the normal rules (a preset — the player's range — or bare seconds for an exact time; no suffixes).
