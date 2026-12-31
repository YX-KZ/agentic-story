//! Tauri command for the character system prompt.
//!
//! The per-turn user message is assembled in the frontend;
//! only the cached system prompt is built here.

use crate::fs::get_paths;
use crate::modules::{load_character, CharacterState};
use crate::prompts::character::{CharacterMemory, CharacterPromptBuilder};

/// Build a character's system prompt.
///
/// Automatically loads the state file (`memories/state.yml`) if it exists,
/// injecting relationship history, memories, and interaction count into the prompt.
///
/// `restrict_story_id` restricts the injected key memories to one story —
/// passed by the frontend when the recall scope mode is strict
/// (`story`/`story_open`); omitted otherwise.
///
/// `resolve_story_id` is unrelated to memory scope: it widens character-folder
/// resolution to that story's own `characters/` cast (library copy wins).
#[tauri::command]
pub fn build_character_prompt(
    character_id: String,
    restrict_story_id: Option<String>,
    resolve_story_id: Option<String>,
) -> Result<String, String> {
    let paths = get_paths();
    let char_dir = crate::modules::resolve_character_dir(
        paths,
        &character_id,
        resolve_story_id.as_deref(),
    )?;
    let character = load_character(&char_dir)?;

    let mut builder = CharacterPromptBuilder::new().with_definition(character.definition);

    // Load sidecar state if it exists — injects cross-session memory into prompt
    if let Ok(state) = CharacterState::load(&char_dir, &character_id) {
        let memory = CharacterMemory {
            total_playtime: state.interaction_count as u64,
            memories: state
                .top_memories_for_story(5, restrict_story_id.as_deref())
                .iter()
                .map(|m| m.description.clone())
                .collect(),
            player_knows_secrets: vec![],
        };
        builder = builder.with_memory(memory);
    }

    Ok(builder.build_system_prompt())
}
