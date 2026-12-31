<!-- keywords: reserved-var-prefix, checker diagnostic, lint rule -->

# `reserved-var-prefix`

VAR name starts with a framework-reserved prefix.

Prefixes `last_`, `wheel_`, `qte_`, `media_playlist_`, `_story_stat_`, `_agentic_`, and `_player_` belong to the framework (result vars, config, identity) — and so does EVERY VAR that starts with `_`. Rename your VAR (for a `_` name, just drop the leading underscore). The sanctioned `_` names are yours to set: the story metadata VARs (`_title`, `_description`, `_author`, `_version`, `_agentic_ink_schema`, `_tags`, `_estimated_minutes`, `_compatible_characters`, `_content_warnings`, `_direction`, `_secret_cast`, `_llm_url`, `_llm_sha256`, `_memory_scope`, `_memory_outcome`), the identity vars (`_player_name`, `_player_pronouns`, `_player_persona`, `_player_known`, `_player_unknown`), and `_direction_<slot>`.
