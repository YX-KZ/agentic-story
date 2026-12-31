<!-- keywords: hud-unknown-id, checker diagnostic, lint rule -->

# `hud-unknown-id`

A HUD tag names a button no # hud_action: declares.

`# hud_cooldown:`, `# hud_enable:` and `# hud_disable:` match a button by the id in its `# hud_action: id, Label, knot`. An id that no `# hud_action:` in the story declares never matches, so the tag does nothing (a console warning at play time is the only sign). Fix the spelling, or declare the button.
