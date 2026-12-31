<!-- keywords: declare ui themes, story color scheme, mood styling -->

# `/* THEMES: */` — declare UI themes

Named looks for the app's chrome (text box, fonts, background), switched
mid-story with [`# theme:`](../tags/theme.md). Names are matched literally
— an undeclared name warns and is ignored.

```ink
/*
THEMES:
  noir:
    text_box_background: 101018
    text_box_opacity: 0.85
    font_family: serif
    font_color: e8e2d0
    speaker_label_style: banner
    background_color: 05050a
  parchment:
    text_box_background: f4e4c1
    font_color: 3a2c14
    speaker_label_style: none
*/

=== office ===
# theme: noir
Rain streaks the window.
```

Colors are hex WITHOUT `#` (a bare `#` starts an Ink tag). Two-space
indent for the theme name, four-space for its properties. The player's own
display settings always win over story themes — themes are suggestions,
not commands.

**Related:** [`# theme:`](../tags/theme.md),
[diagnostics/undeclared-theme](../../diagnostics/undeclared-theme.md).
