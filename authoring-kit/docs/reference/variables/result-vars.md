<!-- keywords: which image is showing, current media path, current image filename, name of shown picture, current image description, what the picture shows, image match confidence, how good was the match, was image generated, generated media flag, image search candidates, what else matched, why this image, media pick reasoning, how image was picked, media resolution source, image scoring backend, clip or llm pick, playlist position, which slide number, playlist size, how many slides, did the qte succeed, qte pass or fail, qte outcome detail, qte result string, qte attempts used, tries it took, mash press count, how many presses, points just gained, last score delta, current total points, running score -->

# result vars

## `last_media_path`

Folder-relative path of the last shown media.

- **Auto-declared** (never write `VAR` for it); default `""`

**Related:** [`# media:`](../tags/media.md)

## `last_media_filename`

Filename of the last shown media.

- **Auto-declared** (never write `VAR` for it); default `""`

**Related:** [`# media:`](../tags/media.md)

## `last_media_description`

Sidecar description of the last shown media.

- **Auto-declared** (never write `VAR` for it); default `""`

**Related:** [`# media:`](../tags/media.md)

## `last_media_confidence`

Match confidence of the last media resolution.

- **Auto-declared** (never write `VAR` for it); default `0`

**Related:** [`# media_threshold:`](../tags/media-options.md)

## `last_media_was_generated`

Whether the last media came from generation (always false today).

- **Auto-declared** (never write `VAR` for it); default `false`

**Related:** [`# media:`](../tags/media.md)

## `last_media_candidates`

Candidate list of the last media search.

- **Auto-declared** (never write `VAR` for it); default `""`

**Related:** [`# media:`](../tags/media.md)

## `last_media_reasoning`

Picker reasoning for the last media choice.

- **Auto-declared** (never write `VAR` for it); default `""`

**Related:** [`# media:`](../tags/media.md)

## `last_media_source`

Resolution source of the last media (search/exact/none).

- **Auto-declared** (never write `VAR` for it); default `"none"`

**Related:** [`# media:`](../tags/media.md)

## `last_media_score_source`

Scoring backend of the last media pick.

- **Auto-declared** (never write `VAR` for it); default `"none"`

**Related:** [`# media:`](../tags/media.md)

## `media_playlist_index`

1-based position in the active media playlist.

- **Auto-declared** (never write `VAR` for it); default `0`

**Related:** [`# media_next:`](../tags/media-cycle.md)

## `media_playlist_count`

File count of the active media playlist.

- **Auto-declared** (never write `VAR` for it); default `0`

**Related:** [`# media_next:`](../tags/media-cycle.md)

## `qte_success`

Whether the last QTE succeeded.

- **Auto-declared** (never write `VAR` for it); default `false`

**Related:** [`qte_prompt(action, duration, fail)`](../functions/qte.md)

## `qte_result`

Outcome detail string of the last QTE.

- **Auto-declared** (never write `VAR` for it); default `""`

**Related:** [`qte_prompt(action, duration, fail)`](../functions/qte.md)

## `qte_attempts_used`

Attempts consumed by the last QTE.

- **Auto-declared** (never write `VAR` for it); default `0`

**Related:** [`# qte_attempts:`](../tags/qte.md)

## `qte_presses`

Press count reached in the last mash QTE.

- **Auto-declared** (never write `VAR` for it); default `0`

**Related:** [`qte_mash(button, target, duration, fail)`](../functions/qte.md)

## `last_score_change`

Points applied by the most recent scoring pass.

- **Auto-declared** (never write `VAR` for it); default `0`

**Related:** [`# llm_scoring:`](../tags/scoring.md)

## `total_score`

Running score total across scoring passes.

- **Auto-declared** (never write `VAR` for it); default `0`

**Related:** [`# llm_scoring:`](../tags/scoring.md)
