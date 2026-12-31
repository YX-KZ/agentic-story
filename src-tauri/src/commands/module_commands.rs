//! Tauri commands for module operations
//!
//! These commands expose module loading functionality to the frontend.

use std::path::Path;

use tauri::Emitter;

use crate::fs::get_paths;
use crate::modules::{
    load_character, load_story, resolve_character_dir, scan_characters, scan_stories, Character,
    CharacterIndexEntry, CharacterState, ScriptSchemaStatus, Story, StoryIndexEntry,
};

/// Subfolders of a roster directory (dot-folders skipped, as the scan does).
fn roster_dirs(dir: &Path) -> Vec<std::path::PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .map(|e| e.path())
        .collect()
}

/// Get list of all available characters (the player's library roster).
/// Old-style root memory files in a folder dropped in since launch are moved
/// into `memories/` first (logged), so what plays is one layout.
#[tauri::command]
pub fn get_characters(app: tauri::AppHandle) -> Result<Vec<CharacterIndexEntry>, String> {
    let paths = get_paths();
    crate::modules::character_files::adopt_legacy_memory_files_in(
        &app,
        &roster_dirs(&paths.characters),
    );
    scan_characters(&paths.characters)
}

/// Get the story-owned characters bundled inside one story
/// (`stories/{story_id}/characters/`). A story without the folder simply has
/// no story-owned cast — empty list, not an error.
#[tauri::command]
pub fn get_story_characters(
    app: tauri::AppHandle,
    story_id: String,
) -> Result<Vec<CharacterIndexEntry>, String> {
    let paths = get_paths();
    crate::fs::validate_path_component("story", &story_id)?;
    let dir = paths.stories.join(&story_id).join("characters");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    crate::modules::character_files::adopt_legacy_memory_files_in(&app, &roster_dirs(&dir));
    scan_characters(&dir)
}

/// Load a specific character by ID.
///
/// `story_id` widens resolution to that story's own `characters/` folder;
/// the player's library copy always wins (`resolve_character_dir`).
#[tauri::command]
pub fn get_character(id: String, story_id: Option<String>) -> Result<Character, String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &id, story_id.as_deref())?;
    load_character(&char_dir)
}

/// Get list of all available stories
#[tauri::command]
pub fn get_stories() -> Result<Vec<StoryIndexEntry>, String> {
    let paths = get_paths();
    scan_stories(&paths.stories)
}

/// Load a specific story by ID: the main `.ink` file plus every file it
/// INCLUDEs. Each file read is logged to the Transparency Pane, and so is
/// each INCLUDE that was refused.
#[tauri::command]
pub fn get_story(app: tauri::AppHandle, id: String) -> Result<Story, String> {
    // The id becomes a path component, and the story folder is the root
    // every INCLUDE is confined to: it must be a single plain name.
    crate::fs::validate_path_component("story", &id)?;
    let paths = get_paths();
    let story_dir = paths.stories.join(&id);

    if !story_dir.exists() {
        return Err(format!("Story not found: {}", id));
    }

    let story = load_story(&story_dir)?;
    log_story_reads(&app, &story);
    Ok(story)
}

/// Transparency rows for one `get_story`: the main file, each included file,
/// and each INCLUDE the loader refused. Logging never fails the load.
fn log_story_reads(app: &tauri::AppHandle, story: &Story) {
    use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};
    use serde_json::json;

    let ink_path = Path::new(&story.ink_path);
    let main_name = ink_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let _ = app.log_disk_read(
        "story_loader",
        ink_path,
        &format!("Read story file {main_name} ({})", story.id),
        json!({ "story_id": story.id, "bytes": story.ink_content.len() }),
    );
    let story_dir = Path::new(&story.path);
    for include in &story.includes {
        let _ = app.log_disk_read(
            "story_loader",
            &story_dir.join(&include.path),
            &format!("Read included file {} ({})", include.path, story.id),
            json!({
                "story_id": story.id,
                "included_from": main_name,
                "line": include.line,
                "bytes": include.content.len(),
            }),
        );
    }
    // Media put into `memories/` is refused: that folder is the app's.
    let stray = crate::modules::story_files::media_in_memories(story_dir);
    if !stray.is_empty() {
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(
                Category::DiskRead,
                Severity::Warning,
                "story_loader",
                format!(
                    "Ignored {} media file(s) in a memories folder ({}): that folder holds play data. Move them to another folder, such as media/",
                    stray.len(),
                    story.id
                ),
            )
            .with_details(json!({
                "story_id": story.id,
                "files": stray,
                "not_read": true,
            })),
        );
    }
    for problem in story.include_problems.iter().filter(|p| p.severity == "error") {
        let named = problem
            .path
            .as_deref()
            .or(problem.file.as_deref())
            .unwrap_or("(no path)");
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(
                Category::DiskRead,
                Severity::Warning,
                "story_loader",
                format!("Refused INCLUDE {named} ({}): {}", story.id, problem.code),
            )
            .with_details(json!({
                "story_id": story.id,
                "code": problem.code,
                "line": problem.line,
                "path": problem.path,
                "file": problem.file,
                "not_read": true,
            })),
        );
    }
}

/// Validate a character definition
#[tauri::command]
pub fn validate_character(id: String, story_id: Option<String>) -> Result<ValidationResult, String> {
    let paths = get_paths();
    let char_dir = match resolve_character_dir(paths, &id, story_id.as_deref()) {
        Ok(dir) => dir,
        Err(_) => {
            return Ok(ValidationResult {
                valid: false,
                errors: vec![format!("Character folder not found: {}", id)],
                warnings: vec![],
            });
        }
    };

    match load_character(&char_dir) {
        Ok(char) => {
            let mut warnings = Vec::new();

            // Check for common issues
            if char.definition.personality.is_empty() {
                warnings.push("No personality defined".to_string());
            }

            if char.images.is_empty() {
                warnings.push("No images found".to_string());
            }

            if char.definition.voice_examples.is_empty() {
                warnings.push("No voice examples defined".to_string());
            }

            Ok(ValidationResult {
                valid: true,
                errors: vec![],
                warnings,
            })
        }
        Err(e) => Ok(ValidationResult {
            valid: false,
            errors: vec![e],
            warnings: vec![],
        }),
    }
}

/// Validate a story definition
#[tauri::command]
pub fn validate_story(id: String) -> Result<ValidationResult, String> {
    let paths = get_paths();
    let story_dir = paths.stories.join(&id);

    if !story_dir.exists() {
        return Ok(ValidationResult {
            valid: false,
            errors: vec![format!("Story folder not found: {}", id)],
            warnings: vec![],
        });
    }

    match load_story(&story_dir) {
        Ok(story) => {
            let mut warnings = Vec::new();
            let mut errors = Vec::new();

            // Check for common issues
            if story.metadata.title.is_none() {
                warnings.push("No title defined (VAR _title)".to_string());
            }

            if story.metadata.description.is_none() {
                warnings.push("No description defined (VAR _description)".to_string());
            }

            if story.metadata.tags.is_empty() {
                warnings.push("No tags defined (VAR _tags)".to_string());
            }

            if story.metadata.estimated_minutes.is_none() {
                warnings.push("No estimated time defined (VAR _estimated_minutes)".to_string());
            }

            match &story.metadata.schema_compatibility.status {
                ScriptSchemaStatus::Supported => {}
                ScriptSchemaStatus::AssumedSupported | ScriptSchemaStatus::Future => {
                    warnings.push(story.metadata.schema_compatibility.message.clone());
                    if let Some(detail) = &story.metadata.schema_compatibility.detail {
                        warnings.push(detail.clone());
                    }
                }
                ScriptSchemaStatus::TooOld | ScriptSchemaStatus::Invalid => {
                    errors.push(story.metadata.schema_compatibility.message.clone());
                    if let Some(detail) = &story.metadata.schema_compatibility.detail {
                        errors.push(detail.clone());
                    }
                }
            }

            Ok(ValidationResult {
                valid: errors.is_empty(),
                errors,
                warnings,
            })
        }
        Err(e) => Ok(ValidationResult {
            valid: false,
            errors: vec![e],
            warnings: vec![],
        }),
    }
}

/// Check if a character and story are compatible
#[tauri::command]
pub fn check_compatibility(
    character_id: String,
    story_id: String,
) -> Result<CompatibilityResult, String> {
    let paths = get_paths();

    // Load story to check compatible_characters
    let story_dir = paths.stories.join(&story_id);
    if !story_dir.exists() {
        return Err(format!("Story not found: {}", story_id));
    }

    let story = load_story(&story_dir)?;

    // If no compatible characters specified, any character works
    if story.metadata.compatible_characters.is_empty() {
        return Ok(CompatibilityResult {
            compatible: true,
            reason: Some("Story has no character restrictions".to_string()),
        });
    }

    // Check if character is in the list
    let compatible = story
        .metadata
        .compatible_characters
        .iter()
        .any(|c| c == &character_id);

    if compatible {
        Ok(CompatibilityResult {
            compatible: true,
            reason: Some(format!("{} is listed as compatible", character_id)),
        })
    } else {
        Ok(CompatibilityResult {
            compatible: false,
            reason: Some(format!(
                "Story specifies compatible characters: {}. {} is not in this list.",
                story.metadata.compatible_characters.join(", "),
                character_id
            )),
        })
    }
}

/// Refresh module indexes (re-scan directories)
#[tauri::command]
pub fn refresh_modules() -> Result<ModuleStats, String> {
    let paths = get_paths();

    let characters = scan_characters(&paths.characters)?;
    let stories = scan_stories(&paths.stories)?;

    Ok(ModuleStats {
        character_count: characters.len(),
        story_count: stories.len(),
    })
}

/// Validation result
#[derive(Debug, Clone, serde::Serialize)]
pub struct ValidationResult {
    pub valid: bool,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
}

/// Compatibility check result
#[derive(Debug, Clone, serde::Serialize)]
pub struct CompatibilityResult {
    pub compatible: bool,
    pub reason: Option<String>,
}

/// Module statistics
#[derive(Debug, Clone, serde::Serialize)]
pub struct ModuleStats {
    pub character_count: usize,
    pub story_count: usize,
}

// ============================================
// Character State Commands
// ============================================

/// Get character state (relationship, memories, etc.)
#[tauri::command]
pub fn get_character_state(
    character_id: String,
    story_id: Option<String>,
) -> Result<CharacterState, String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &character_id, story_id.as_deref())?;
    CharacterState::load(&char_dir, &character_id)
}

/// Save character state
#[tauri::command]
pub fn save_character_state(state: CharacterState, story_id: Option<String>) -> Result<(), String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &state.character_id, story_id.as_deref())?;
    state.save(&char_dir)
}

/// Update character relationship
#[tauri::command]
pub fn update_character_relationship(
    character_id: String,
    standing_delta: i32,
    willing_delta: i32,
    story_id: Option<String>,
) -> Result<CharacterState, String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &character_id, story_id.as_deref())?;

    let mut state = CharacterState::load(&char_dir, &character_id)?;
    state.update_relationship(standing_delta, willing_delta);
    state.save(&char_dir)?;

    Ok(state)
}

/// Add a memory to character state, stamped with the story it was formed in.
/// The same `story_id` also widens folder resolution to that story's own cast.
#[tauri::command]
pub fn add_character_memory(
    character_id: String,
    description: String,
    valence: f32,
    importance: f32,
    story_id: Option<String>,
) -> Result<CharacterState, String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &character_id, story_id.as_deref())?;

    let mut state = CharacterState::load(&char_dir, &character_id)?;
    state.add_memory(&description, valence, importance, story_id.as_deref());
    state.save(&char_dir)?;

    Ok(state)
}

/// Set a fact in character state
#[tauri::command]
pub fn set_character_fact(
    character_id: String,
    key: String,
    value: String,
    story_id: Option<String>,
) -> Result<CharacterState, String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &character_id, story_id.as_deref())?;

    let mut state = CharacterState::load(&char_dir, &character_id)?;
    state.set_fact(&key, &value);
    state.save(&char_dir)?;

    Ok(state)
}

/// Record an interaction with a character
#[tauri::command]
pub fn record_character_interaction(
    character_id: String,
    story_id: Option<String>,
) -> Result<CharacterState, String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &character_id, story_id.as_deref())?;

    let mut state = CharacterState::load(&char_dir, &character_id)?;
    state.record_interaction();
    state.save(&char_dir)?;

    Ok(state)
}

/// Get character state context summary (for LLM prompts)
#[tauri::command]
pub fn get_character_state_context(
    character_id: String,
    story_id: Option<String>,
) -> Result<String, String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &character_id, story_id.as_deref())?;

    let state = CharacterState::load(&char_dir, &character_id)?;
    Ok(state.context_summary())
}

/// Result of a stat change operation
#[derive(Debug, Clone, serde::Serialize)]
pub struct StatChangeResult {
    pub character_id: String,
    pub stat_name: String,
    pub old_value: i32,
    pub new_value: i32,
    pub is_absolute: bool,
}

/// Update a character stat (unified stat update through bridge)
///
/// This is the primary way to update character stats. All stat changes should
/// go through this command to ensure:
/// 1. Transparency logging (via Tauri's invoke system)
/// 2. Immediate persistence (crash-safe)
/// 3. Event emission for frontend sync
///
/// stat_name can be a built-in ("standing" / "willing", signed −100..100) or any
/// custom stat (stored in `facts`, floored at 0).
#[tauri::command]
pub fn update_character_stat(
    character_id: String,
    stat_name: String,
    delta: i32,
    is_absolute: bool,
    story_id: Option<String>,
    app: tauri::AppHandle,
) -> Result<StatChangeResult, String> {
    let paths = get_paths();
    let char_dir = resolve_character_dir(paths, &character_id, story_id.as_deref())?;

    let mut state = CharacterState::load(&char_dir, &character_id)?;

    // Get old value and update based on stat name
    let old_value = match stat_name.as_str() {
        "standing" => state.relationship.standing,
        "willing" => state.relationship.willing,
        _ => {
            // Custom stat - stored in facts as numeric string
            state
                .facts
                .get(&stat_name)
                .and_then(|v| v.parse::<i32>().ok())
                .unwrap_or(0)
        }
    };

    let new_value = if is_absolute {
        delta
    } else {
        old_value + delta
    };

    // Apply the update
    match stat_name.as_str() {
        "standing" => {
            state.relationship.standing = new_value.clamp(-100, 100);
        }
        "willing" => {
            state.relationship.willing = new_value.clamp(-100, 100);
        }
        _ => {
            // Custom stat - store in facts, floored at 0 so decay deltas
            // (e.g. drunkenness -80 at story start) can't go negative
            state
                .facts
                .insert(stat_name.clone(), new_value.max(0).to_string());
        }
    }

    // Save immediately for crash safety
    state.save(&char_dir)?;

    // Get the actual new value (may have been clamped)
    let actual_new_value = match stat_name.as_str() {
        "standing" => state.relationship.standing,
        "willing" => state.relationship.willing,
        _ => new_value.max(0),
    };

    let result = StatChangeResult {
        character_id: character_id.clone(),
        stat_name: stat_name.clone(),
        old_value,
        new_value: actual_new_value,
        is_absolute,
    };

    // Emit event for frontend store sync
    let _ = app.emit("character_stat_changed", &result);

    Ok(result)
}
