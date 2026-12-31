<!-- keywords: slot-word-verb-after-pronoun, checker diagnostic, lint rule -->

# `slot-word-verb-after-pronoun`

A pronoun key is followed by a verb that only fits she/he — a they/them character reads "they is" or "they raises".

Pronoun keys swap the pronoun, never the verb after it. `{vendor.She} is tired` prints "They is tired" for a they/them character, `{vendor.she}'s` prints "they's", and `{vendor.She} raises` prints "They raises". Put the name before a present-tense verb (`{vendor.first_name} is tired`), or use a verb that never changes: past tense (`{vendor.She} looked tired`) or a modal (`{vendor.she}'ll`, `{vendor.she}'d`, `{vendor.She} can`). The check is a heuristic: it looks at the one word after the key.
