<!-- keywords: bad-character-slot, checker diagnostic, lint rule -->

# `bad-character-slot`

A CHARACTERS-block line uses an unknown key or a value the key can't take — the line is ignored.

Slot keys are `description`, `default`, `name`, `tags`, `personality`, `temperature`, `pronouns`, `first_name`, `last_name`, `cast` (story or player), `secret` (true or false), `requires` (outfit, staged_outfit, transitions — comma list) and `min_stages` (a whole number). Keys are snake_case, one per line, indented four spaces under the slot.
