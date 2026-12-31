<!-- keywords: story-stat-bad-default, checker diagnostic, lint rule -->

# `story-stat-bad-default`

STORY_STAT default must be a number (counter) or one complete quoted string (persistent text).

`STORY_STAT wins = 0` declares a counter; `STORY_STAT cover_name = ""` declares persistent text. Anything else (unquoted words, partial quotes) is invalid.
