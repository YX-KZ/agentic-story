<!-- keywords: reserved names, do not use, future features -->

# Reserved names — do not use

These names are frozen for future releases and have NO behavior today. Using them warns at load and does nothing at runtime. Do not design a story around any of them.

## Reserved tags

- `# media_generate:`
- `# scene:`
- `# screen_effect:`
- `# music:`
- `# media_zone:`
- `# voice:`
- `# ambient:`
- `# audio_effect:`
- `# haptic:`
- `# checkpoint_protected:`
- `# generate:`
- `# video:`
- `# animate:`
- `# audio:`
- `# game:`
- `# module:`
- `# activity:`

## Reserved functions

- `audio_music(file, fade_in, loop)`
- `audio_sfx(file)`
- `audio_fade_out(bus, duration)`
- `audio_stop(bus)`
- `audio_crossfade(file, duration)`
- `audio_effect(bus, preset)`
- `audio_clear_effect(bus)`
- `wait_for_input(buttons)`
- `haptic(intensity)`
- `region(name)`
- `region_pos(name, x, y, w, h)`
- `input_speech(prompt)`
- `media_generate(prompt)`
- `media_generate_cancel()`
- `screen_fade(color, duration)`
- `screen_fade_in(duration)`
- `dialogue_wheel()`

## Reserved prefixes and identifiers

- Tag prefixes: `wheel_` · `theme_` · `audio_` · `game_` · `media_` · `video_` · `generate_`
- VAR prefixes: `last_` · `wheel_` · `qte_` · `media_playlist_` · `_story_stat_` · `_agentic_` · `_player_` · `_` (`_` = every leading-underscore VAR; the exceptions are the documented `_player_*` identity VARs, `_direction_<slot>`, and the story metadata VARs `_title` · `_description` · `_author` · `_version` · `_agentic_ink_schema` · `_tags` · `_estimated_minutes` · `_compatible_characters` · `_content_warnings` · `_direction` · `_secret_cast` · `_llm_url` · `_llm_sha256` · `_memory_scope` · `_memory_outcome` · `_game_engine`)
- External prefixes: `game_` (error), and the function families `media_` · `timer_` · `metronome_` · `pacing_` · `qte_` · `screen_` · `audio_` · `hud_` · `dialogue_` · `input_` (warning) — future framework functions are only added under these. Your own functions, knots and stitches can never reuse a framework or reserved function name (load error). A function added in a later version never replaces a function, knot or stitch your story already defines: the story's own name wins.
- Block names: a block comment whose first line is a name in capitals and a colon is framework space. `CHARACTERS` · `STYLES` · `THEMES` · `WHEELS` are built; any other warns and is a plain comment today.
- Identifiers: `DICE` · `DECK` · `CARD` · `BOARD` · `GAME` · `DISPLAY` · `TURN` · `MODULE` · `ACTIVITY`
- Keywords: `PERSIST` (not supported — always an error, never a future feature)

## Names that are yours

- Tags starting with `x_` (`# x_todo: …`) are author-private: never a framework tag, never warned about, ignored at runtime.
- Comment headers `TODO:` · `FIXME:` · `NOTE:` · `NOTES:` are never block names.
- VARs without a leading `_` outside the prefixes above, including `<slot>_<anything>` beyond the slot VARs the framework already declares — the framework never adds new `<slot>_` VARs (its future per-slot VARs are `_<name>_<slot>`).
