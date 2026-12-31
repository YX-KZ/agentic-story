<!-- keywords: bad-media-effect, checker diagnostic, lint rule -->

# `bad-media-effect`

# media_effect: names an effect the player does not know, or a strength it cannot read.

The value is a list of effects, separated by spaces or commas, each with an optional strength in parentheses: `grayscale`, `grayscale blur(1px)`, `sepia(0.5), contrast(120%)`. Known effects: sepia, blur, grayscale, brightness, contrast, invert, saturate. A bare name uses its built-in strength (blur = 3px). blur takes a pixel length (a unitless number means px); the others take a number or a percentage. Unknown names and unreadable strengths are dropped at play time with a Transparency warning; the rest of the list still applies.
