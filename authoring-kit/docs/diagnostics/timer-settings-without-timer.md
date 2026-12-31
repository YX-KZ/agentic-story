<!-- keywords: timer-settings-without-timer, checker diagnostic, lint rule -->

# `timer-settings-without-timer`

A timer option tag has no # timer: creating a timer in this knot.

`# timer_style:`, `# timer_fail:` and friends configure a countdown — but nothing arms one here, so nothing will fire. Add `# timer: <name>` or the gate form `# timer: short -> target` to the segment that should start it.
