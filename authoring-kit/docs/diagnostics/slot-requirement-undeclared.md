<!-- keywords: slot-requirement-undeclared, checker diagnostic, lint rule -->

# `slot-requirement-undeclared`

A slot is driven by outfit tags or VARs that need more than its `requires:` declares.

The launcher sorts characters that meet a slot's `requires:` to the top of the picker. When the story uses `# outfit_series:` or `<slot>_outfit_count` (a staged outfit) or `# outfit_transition` (transitions) on a slot that doesn't declare it, players get no hint which of their characters can actually play the part. Add the named level to the slot. Checked only once the block uses a casting key; targets resolve by `_for` tag, the segment's `# speaker:`, or the only slot.
