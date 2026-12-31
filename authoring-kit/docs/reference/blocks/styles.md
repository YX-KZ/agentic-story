<!-- keywords: custom text style, colored text, bold shouting style, inline styling -->

# `/* STYLES: */` — inline text styles

Three built-in voices need no declaration — hug the text, no spaces:

- `!!STOP!!` — yelled
- `((not so loud))` — whispered
- `[[Sunblade]]` — key term / proper noun

Custom styles are declared in a block and applied with `@name@…@@`:

```ink
/*
STYLES:
  ghostly:
    color: 88ccff
    italic: true
  system:
    font: monospace
    size: small
*/

The lantern speaks: @ghostly@Put me down.@@
```

Properties: `bold`, `italic`, `strikethrough`, `size`
(`small`/`normal`/`large`/`huge`), `color` (hex WITHOUT `#` — a bare `#`
starts an Ink tag), `font`, `float`.

Rules: the markers must hug the text (`!! loud !!` stays literal);
styling does not work inside choice-button labels; characters are taught
the built-in voices and may use them in generated dialogue.

**Related:** [tag value grammar](../grammar.md).
