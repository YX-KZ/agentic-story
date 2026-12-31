<!-- keywords: pause-looks-like-ms, checker diagnostic, lint rule -->

# `pause-looks-like-ms`

~ pacing_pause() was given a number over 60 — it takes seconds, not milliseconds.

Every time value in Ink is seconds, and decimals are allowed: `~ pacing_pause(2)` is two seconds, `~ pacing_pause(0.75)` three quarters of one. A value like `2000` is read as 2000 seconds (over half an hour). Divide by 1000.
