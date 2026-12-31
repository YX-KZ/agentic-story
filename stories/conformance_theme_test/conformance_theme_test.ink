// 1.1 conformance fixture (themes) — every future release keeps this story
// AND src/lib/conformance/theme.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the THEMES declaration block (stripped by the preprocessor, exposed
// via getThemes()), the # theme: tag surfacing where authored and clearing
// per-beat (the applied theme's GLOBAL stickiness is StoryPlayer state,
// mirrored to the injected _agentic_theme VAR), and the _agentic_theme
// persistence VAR being auto-declared (blank until a theme applies).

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

VAR _title = "Conformance: Themes"
VAR _agentic_ink_schema = "1.1"

-> office

=== office ===
# theme: noir
Rain streaks the window of the office.
The case file waits on the desk.
-> archive

=== archive ===
The archive stacks swallow the lamplight.
-> reading

=== reading ===
# theme: parchment
The letter crackles as it unfolds.
Dawn thins the dark outside.
-> END
