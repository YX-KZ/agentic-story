<!-- keywords: reserved-block-name, checker diagnostic, lint rule -->

# `reserved-block-name`

Block comment header in capitals is not a block this version reads.

A block comment whose first line is a name in capitals followed by a colon is how a story declares structured data: `/* CHARACTERS: */`, `/* STYLES: */`, `/* THEMES: */` and `/* WHEELS: */`. Any other name in capitals of that shape is reserved: it is a plain comment today and does nothing, and a later version may give it a meaning. Usually it is a misspelled block name (`CHARACTER:` for `CHARACTERS:`), so the block you meant is being ignored. For a note of your own, write the header in lower case or use `//` lines; `TODO:`, `FIXME:`, `NOTE:` and `NOTES:` are always yours.
