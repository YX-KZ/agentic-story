//! Character State Module
//!
//! Manages persistent character state stored in sidecar YAML files.
//! State includes relationships, memories, and trait modifications.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// Keys this build does not know, kept verbatim so a newer build's data
/// survives a round trip through an older one (the
/// round-trip rule). Flattened into the parent mapping on disk.
pub type ExtraKeys = BTreeMap<String, serde_yaml::Value>;

/// The newest `state.yml` `version` this build can read and write. A file
/// declaring a higher number was written by a newer app: it is neither loaded
/// nor saved over.
pub const SUPPORTED_STATE_VERSION: u32 = 1;

/// Relationship metrics between player and character.
///
/// Two axes (Know / Feel / Do model; `familiar`/interaction_count is the third,
/// stored on `CharacterState`):
/// - `standing` — how they FEEL about you (moved by how you treat them)
/// - `willing`  — how much they'll DO for you (give into your requests)
///
/// Both are signed −100..100 (0 = neutral). The graduated, authorable text that
/// these values inject into the dialogue prompt lives in the character TOML as a
/// `[standing]`/`[willing]` ladder — see `modules/character.rs`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Relationship {
    /// How they feel about you (-100 to 100)
    #[serde(default)]
    pub standing: i32,
    /// How willing they are to do what you ask (-100 to 100)
    #[serde(default)]
    pub willing: i32,
    /// Unknown keys preserved across round trips.
    #[serde(flatten, default)]
    pub extra: ExtraKeys,
}

impl Relationship {
    /// Clamp all values to valid ranges
    pub fn clamp(&mut self) {
        self.standing = self.standing.clamp(-100, 100);
        self.willing = self.willing.clamp(-100, 100);
    }

    /// Get a summary description for LLM context.
    ///
    /// NOTE: this coarse ±50 summary is NOT wired into the live dialogue prompt
    /// (the authorable character ladder is — see `modules/character.rs`). Kept
    /// for `context_summary()` and any diagnostic use.
    pub fn summary(&self) -> String {
        let mut parts = Vec::new();

        if self.standing > 50 {
            parts.push("likes the player");
        } else if self.standing < -50 {
            parts.push("dislikes the player");
        }

        if self.willing > 50 {
            parts.push("is eager to do what the player asks");
        } else if self.willing < -50 {
            parts.push("resists doing what the player asks");
        }

        if parts.is_empty() {
            "has a neutral relationship with the player".to_string()
        } else {
            parts.join(", ")
        }
    }
}

/// A memorable interaction or event
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Memory {
    /// What happened (for LLM context)
    pub description: String,
    /// Emotional valence (-1.0 negative to 1.0 positive)
    pub valence: f32,
    /// How important/memorable (0.0 to 1.0)
    pub importance: f32,
    /// When it happened
    pub timestamp: DateTime<Utc>,
    /// Associated story/session ID
    pub session_id: Option<String>,
    /// Story this memory was formed in (`agentic:story_id` analogue).
    /// Stamped at write time; strict recall scope modes (`story`/`story_open`)
    /// inject only the current story's entries into prompts.
    #[serde(default)]
    pub story_id: Option<String>,
    /// Unknown keys preserved across round trips.
    #[serde(flatten, default)]
    pub extra: ExtraKeys,
}

/// Trait modification from baseline
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraitModification {
    /// The trait being modified
    pub trait_name: String,
    /// Modification amount (-1.0 to 1.0, added to base)
    pub modifier: f32,
    /// Why it changed
    pub reason: String,
    /// When it changed
    pub timestamp: DateTime<Utc>,
    /// Unknown keys preserved across round trips.
    #[serde(flatten, default)]
    pub extra: ExtraKeys,
}

/// Persistent character state (stored in sidecar file)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CharacterState {
    /// Character ID this state belongs to
    pub character_id: String,
    /// Relationship with player
    #[serde(default)]
    pub relationship: Relationship,
    /// Significant memories
    #[serde(default)]
    pub memories: Vec<Memory>,
    /// Trait modifications from baseline
    #[serde(default)]
    pub trait_modifiers: HashMap<String, TraitModification>,
    /// Custom facts (key-value for story-specific data)
    #[serde(default)]
    pub facts: HashMap<String, String>,
    /// Total interaction count
    #[serde(default)]
    pub interaction_count: u32,
    /// Last interaction timestamp
    pub last_interaction: Option<DateTime<Utc>>,
    /// Format gate: absent = 1. A file with a
    /// higher number than `SUPPORTED_STATE_VERSION` is refused, never rewritten.
    #[serde(default = "default_version")]
    pub version: u32,
    /// Unknown keys preserved across round trips.
    #[serde(flatten, default)]
    pub extra: ExtraKeys,
}

fn default_version() -> u32 {
    1
}

/// Just the gate field, parsed before the full struct so a newer file is
/// recognised as "newer" rather than failing on a shape this build can't read.
#[derive(Deserialize)]
struct StateEnvelope {
    #[serde(default = "default_version")]
    version: u32,
}

/// Verdict of inspecting the on-disk file without loading it as state.
enum DiskState {
    Missing,
    Readable,
    /// Written by a newer app (declared `version`).
    Newer(u32),
    /// Could not be parsed; the message already names the quarantine copy.
    Unreadable(String),
}

fn inspect_state_file(path: &Path) -> DiskState {
    if !path.exists() {
        return DiskState::Missing;
    }
    let content = match std::fs::read_to_string(path) {
        Ok(c) => c,
        Err(e) => {
            return DiskState::Unreadable(format!(
                "Failed to read state file {}: {e}",
                path.display()
            ))
        }
    };
    let envelope: Result<StateEnvelope, _> = serde_yaml::from_str(&content);
    match envelope {
        Ok(env) if env.version > SUPPORTED_STATE_VERSION => DiskState::Newer(env.version),
        Ok(_) => match serde_yaml::from_str::<CharacterState>(&content) {
            Ok(_) => DiskState::Readable,
            Err(e) => DiskState::Unreadable(unreadable_message(path, &e.to_string())),
        },
        Err(e) => DiskState::Unreadable(unreadable_message(path, &e.to_string())),
    }
}

fn unreadable_message(path: &Path, parse_error: &str) -> String {
    let backup = crate::fs::quarantine::backup_unreadable(path);
    format!(
        "Could not read character state {}: {parse_error}. {}",
        path.display(),
        crate::fs::quarantine::describe_backup(path, &backup)
    )
}

fn newer_message(path: &Path, found: u32) -> String {
    format!(
        "{} requires a newer version of Agentic Story (state format {found}; this app supports up to {SUPPORTED_STATE_VERSION}). The file was not changed.",
        path.display()
    )
}

impl CharacterState {
    /// Create new state for a character
    pub fn new(character_id: &str) -> Self {
        Self {
            character_id: character_id.to_string(),
            version: 1,
            ..Default::default()
        }
    }

    /// The state file for a character directory: `memories/state.yml`. A
    /// fixed name, so renaming the folder keeps the stats
    /// (`modules/character_files.rs`). The `character_id` field inside the
    /// file is informational; it no longer names the file.
    pub fn sidecar_path(char_dir: &Path) -> PathBuf {
        crate::modules::character_files::state_path(char_dir)
    }

    /// Load state from sidecar file (returns default if not exists).
    ///
    /// A file this build cannot read is NEVER replaced: a newer `version`
    /// refuses with "requires a newer version", an unparsable file is copied
    /// aside (`.unreadable-<hash>`) and refused. Either way the error names
    /// what happened and the original is untouched.
    pub fn load(char_dir: &Path, char_id: &str) -> Result<Self, String> {
        crate::modules::character_files::adopt_before_open(char_dir);
        let path = Self::sidecar_path(char_dir);

        match inspect_state_file(&path) {
            DiskState::Missing => return Ok(Self::new(char_id)),
            DiskState::Newer(found) => return Err(newer_message(&path, found)),
            DiskState::Unreadable(msg) => return Err(msg),
            DiskState::Readable => {}
        }

        let content = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read state file: {}", e))?;

        let mut state: CharacterState = serde_yaml::from_str(&content)
            .map_err(|e| format!("Failed to parse state file: {}", e))?;

        // Ensure character_id matches
        state.character_id = char_id.to_string();
        state.relationship.clamp();

        Ok(state)
    }

    /// Save state to sidecar file — atomically, and only over a file this
    /// build can read. A save never turns an unreadable or newer file into
    /// this struct's defaults (primary data is
    /// never recreated by the app).
    pub fn save(&self, char_dir: &Path) -> Result<(), String> {
        let path = Self::sidecar_path(char_dir);

        match inspect_state_file(&path) {
            DiskState::Missing | DiskState::Readable => {}
            DiskState::Newer(found) => return Err(newer_message(&path, found)),
            DiskState::Unreadable(msg) => {
                return Err(format!("{msg} Refusing to save over it."));
            }
        }

        let content =
            serde_yaml::to_string(self).map_err(|e| format!("Failed to serialize state: {}", e))?;

        crate::fs::write_atomic_str(&path, &content)
            .map_err(|e| format!("Failed to write state file {}: {}", path.display(), e))?;

        Ok(())
    }

    /// Update relationship values
    pub fn update_relationship(&mut self, standing_delta: i32, willing_delta: i32) {
        self.relationship.standing += standing_delta;
        self.relationship.willing += willing_delta;
        self.relationship.clamp();
    }

    /// Add a memory, stamped with the story it was formed in.
    pub fn add_memory(
        &mut self,
        description: &str,
        valence: f32,
        importance: f32,
        story_id: Option<&str>,
    ) {
        // Limit to most recent 50 memories
        if self.memories.len() >= 50 {
            // Remove lowest importance memory
            if let Some(idx) = self
                .memories
                .iter()
                .enumerate()
                .min_by(|a, b| a.1.importance.partial_cmp(&b.1.importance).unwrap())
                .map(|(i, _)| i)
            {
                self.memories.remove(idx);
            }
        }

        self.memories.push(Memory {
            description: description.to_string(),
            valence: valence.clamp(-1.0, 1.0),
            importance: importance.clamp(0.0, 1.0),
            timestamp: Utc::now(),
            session_id: None,
            story_id: story_id.map(str::to_string),
            extra: ExtraKeys::new(),
        });
    }

    /// Modify a trait
    pub fn modify_trait(&mut self, trait_name: &str, modifier: f32, reason: &str) {
        self.trait_modifiers.insert(
            trait_name.to_string(),
            TraitModification {
                trait_name: trait_name.to_string(),
                modifier: modifier.clamp(-1.0, 1.0),
                reason: reason.to_string(),
                timestamp: Utc::now(),
                extra: ExtraKeys::new(),
            },
        );
    }

    /// Set a fact
    pub fn set_fact(&mut self, key: &str, value: &str) {
        self.facts.insert(key.to_string(), value.to_string());
    }

    /// Get a fact
    pub fn get_fact(&self, key: &str) -> Option<&str> {
        self.facts.get(key).map(|s| s.as_str())
    }

    /// Record an interaction occurred
    pub fn record_interaction(&mut self) {
        self.interaction_count += 1;
        self.last_interaction = Some(Utc::now());
    }

    /// Get top N most important memories
    pub fn top_memories(&self, n: usize) -> Vec<&Memory> {
        self.top_memories_for_story(n, None)
    }

    /// Get top N most important memories, optionally restricted to one story.
    /// Strict recall scope modes (`story`/`story_open`) pass the current
    /// story id so prompts only inject in-fiction key memories.
    pub fn top_memories_for_story(&self, n: usize, story_id: Option<&str>) -> Vec<&Memory> {
        let mut sorted: Vec<_> = self
            .memories
            .iter()
            .filter(|m| story_id.map_or(true, |sid| m.story_id.as_deref() == Some(sid)))
            .collect();
        sorted.sort_by(|a, b| b.importance.partial_cmp(&a.importance).unwrap());
        sorted.into_iter().take(n).collect()
    }

    /// Get recent memories (last N)
    pub fn recent_memories(&self, n: usize) -> Vec<&Memory> {
        self.memories.iter().rev().take(n).collect()
    }

    /// Generate context summary for LLM
    pub fn context_summary(&self) -> String {
        let mut parts = Vec::new();

        // Relationship
        let rel_summary = self.relationship.summary();
        if !rel_summary.contains("neutral") {
            parts.push(format!("This character {}", rel_summary));
        }

        // Interaction history
        if self.interaction_count > 0 {
            parts.push(format!(
                "You have interacted {} times before",
                self.interaction_count
            ));
        }

        // Top memories
        let memories = self.top_memories(3);
        if !memories.is_empty() {
            let mem_texts: Vec<_> = memories.iter().map(|m| m.description.as_str()).collect();
            parts.push(format!("Key memories: {}", mem_texts.join("; ")));
        }

        // Relevant facts
        if !self.facts.is_empty() {
            let fact_texts: Vec<_> = self
                .facts
                .iter()
                .take(3)
                .map(|(k, v)| format!("{}: {}", k, v))
                .collect();
            parts.push(format!("Known facts: {}", fact_texts.join(", ")));
        }

        if parts.is_empty() {
            "No prior relationship history.".to_string()
        } else {
            parts.join(". ")
        }
    }
}

/// Migrate a YAML sidecar state file to MV2 format.
///
/// Returns `Ok(true)` if migration was performed, `Ok(false)` if no migration needed
/// (either no YAML exists or .mv2 already exists).
///
/// Steps:
/// 1. Check if `memories/state.yml` exists and `memories/memory.mv2` does NOT
/// 2. Load YAML via `CharacterState::load()`
/// 3. Create MemoryStore at `memories/memory.mv2`
/// 4. Write relationship as facts (entity=`"rel:{char_id}:player"`, slots standing/willing)
/// 5. Write each memory as a Belief frame with search_text
/// 6. Write each custom fact as a Fact frame (entity=char_id, slot=key)
/// 7. Write interaction_count as a Fact (each write is durable on return)
/// 8. Rename YAML to `memories/state.yml.migrated`
pub fn migrate_yaml_to_mv2(char_dir: &Path, char_id: &str) -> Result<bool, String> {
    use crate::memory::engine::lifecycle::MemoryStore;
    use crate::memory::frame::builder::FrameBuilder;
    use crate::memory::frame::kinds::AgenticFrameKind;
    use crate::memory::query::facts::FactValue;

    let yaml_path = CharacterState::sidecar_path(char_dir);
    let mv2_path = crate::modules::character_files::memory_path(char_dir);

    // No migration needed if YAML doesn't exist or .mv2 already exists
    if !yaml_path.exists() || mv2_path.exists() {
        return Ok(false);
    }

    // Load existing state
    let state = CharacterState::load(char_dir, char_id)?;

    // Create new MV2 store
    let mut store = MemoryStore::create(&mv2_path).map_err(|e| e.to_string())?;

    // Write relationship values as facts. (The MV2 relationship VIEW still reads
    // legacy trust/respect/affection/fear dimensions — reconciling that separate
    // system to standing/willing is a tracked follow-up, out of scope here.)
    let rel_entity = format!("rel:{char_id}:player");
    store
        .set_fact(
            &rel_entity,
            "standing",
            FactValue::Number(state.relationship.standing as i64),
        )
        .map_err(|e| e.to_string())?;
    store
        .set_fact(
            &rel_entity,
            "willing",
            FactValue::Number(state.relationship.willing as i64),
        )
        .map_err(|e| e.to_string())?;

    // Write each memory as a Belief frame
    for memory in &state.memories {
        let mut builder = FrameBuilder::new(AgenticFrameKind::Belief)
            .payload(memory.description.as_bytes())
            .search_text(&memory.description)
            .extra("agentic:memory:valence", &memory.valence.to_string())
            .extra("agentic:memory:importance", &memory.importance.to_string())
            .public();
        // Migration runs outside a session (no ambient story id) — carry the
        // sidecar memory's own story stamp onto the frame when it has one.
        if let Some(story_id) = &memory.story_id {
            builder = builder.extra(crate::memory::constants::STORY_ID_KEY, story_id);
        }
        let insert = builder.build();
        store.put_frame(insert).map_err(|e| e.to_string())?;
    }

    // Write each custom fact
    for (key, value) in &state.facts {
        store
            .set_fact(char_id, key, FactValue::Text(value.clone()))
            .map_err(|e| e.to_string())?;
    }

    // Write interaction_count
    store
        .set_fact(
            char_id,
            "interaction_count",
            FactValue::Number(state.interaction_count as i64),
        )
        .map_err(|e| e.to_string())?;

    // Every put above was appended and fsynced; nothing is pending.
    drop(store);

    // Rename YAML to .migrated backup
    let migrated_path = yaml_path.with_file_name(format!(
        "{}.migrated",
        crate::modules::character_files::STATE_FILE
    ));
    std::fs::rename(&yaml_path, &migrated_path)
        .map_err(|e| format!("Failed to rename YAML to .migrated: {e}"))?;

    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_new_state() {
        let state = CharacterState::new("detective");
        assert_eq!(state.character_id, "detective");
        assert_eq!(state.relationship.standing, 0);
        assert_eq!(state.interaction_count, 0);
    }

    #[test]
    fn test_relationship_clamp() {
        let mut rel = Relationship {
            standing: 150,
            willing: -150,
            extra: ExtraKeys::new(),
        };
        rel.clamp();
        assert_eq!(rel.standing, 100);
        assert_eq!(rel.willing, -100);
    }

    #[test]
    fn test_relationship_summary() {
        let rel = Relationship {
            standing: 75,
            willing: -75,
            extra: ExtraKeys::new(),
        };
        let summary = rel.summary();
        assert!(summary.contains("likes"));
        assert!(summary.contains("resists"));
    }

    #[test]
    fn test_save_load() {
        let dir = tempdir().unwrap();
        let mut state = CharacterState::new("test");

        state.update_relationship(50, 25);
        state.add_memory("Met the player in the garden", 0.5, 0.8, Some("test_story"));
        state.set_fact("favorite_color", "blue");
        state.record_interaction();

        state.save(dir.path()).unwrap();

        let loaded = CharacterState::load(dir.path(), "test").unwrap();
        assert_eq!(loaded.relationship.standing, 50);
        assert_eq!(loaded.relationship.willing, 25);
        assert_eq!(loaded.memories.len(), 1);
        assert_eq!(
            loaded.facts.get("favorite_color"),
            Some(&"blue".to_string())
        );
        assert_eq!(loaded.interaction_count, 1);
    }

    #[test]
    fn unknown_keys_survive_a_roundtrip_at_every_level() {
        let dir = tempdir().unwrap();
        let path = CharacterState::sidecar_path(dir.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let from_newer_build = "character_id: sarah\nversion: 1\nmood: wary\nrelationship:\n  standing: 12\n  grudge: 3\nmemories:\n- description: Met at the cart\n  valence: 0.5\n  importance: 0.8\n  timestamp: 2026-09-01T12:00:00Z\n  session_id: null\n  tone: sour\ninteraction_count: 2\n";
        std::fs::write(&path, from_newer_build).unwrap();

        let mut state = CharacterState::load(dir.path(), "sarah").unwrap();
        assert_eq!(state.relationship.standing, 12);
        assert_eq!(state.extra["mood"], serde_yaml::Value::from("wary"));
        assert_eq!(state.relationship.extra["grudge"], serde_yaml::Value::from(3));
        assert_eq!(state.memories[0].extra["tone"], serde_yaml::Value::from("sour"));

        state.record_interaction();
        state.save(dir.path()).unwrap();

        let reloaded = CharacterState::load(dir.path(), "sarah").unwrap();
        assert_eq!(reloaded.interaction_count, 3);
        assert_eq!(reloaded.extra["mood"], serde_yaml::Value::from("wary"));
        assert_eq!(reloaded.relationship.extra["grudge"], serde_yaml::Value::from(3));
        assert_eq!(reloaded.memories[0].extra["tone"], serde_yaml::Value::from("sour"));
    }

    #[test]
    fn newer_version_refuses_load_and_save_leaving_file_untouched() {
        let dir = tempdir().unwrap();
        let path = CharacterState::sidecar_path(dir.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let newer ="character_id: sarah\nversion: 2\ninteraction_count: 9\n";
        std::fs::write(&path, newer).unwrap();

        let err = CharacterState::load(dir.path(), "sarah").unwrap_err();
        assert!(err.contains("newer version"), "{err}");

        let err = CharacterState::new("sarah").save(dir.path()).unwrap_err();
        assert!(err.contains("newer version"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
    }

    #[test]
    fn unreadable_file_is_copied_aside_and_never_overwritten() {
        let dir = tempdir().unwrap();
        let path = CharacterState::sidecar_path(dir.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let broken ="character_id: sarah\nrelationship: {standing: [\n";
        std::fs::write(&path, broken).unwrap();

        let err = CharacterState::load(dir.path(), "sarah").unwrap_err();
        assert!(err.contains("copy was saved to"), "{err}");

        // The frontend-supplied save (`save_character_state`) used to be able
        // to overwrite this with defaults. It now refuses.
        let err = CharacterState::new("sarah").save(dir.path()).unwrap_err();
        assert!(err.contains("Refusing to save over it"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), broken);

        let backups: Vec<_> = std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("state.yml.unreadable-"))
            .collect();
        assert_eq!(backups.len(), 1, "exactly one quarantine copy: {backups:?}");
    }

    #[test]
    fn save_is_atomic_leaving_no_temp_files() {
        let dir = tempdir().unwrap();
        let mut state = CharacterState::new("sarah");
        state.save(dir.path()).unwrap();
        state.record_interaction();
        state.save(dir.path()).unwrap();
        let root: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(root, vec!["memories".to_string()]);
        let entries: Vec<_> = std::fs::read_dir(dir.path().join("memories"))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(entries, vec!["state.yml".to_string()]);
    }

    #[test]
    fn add_memory_stamps_story_id() {
        let dir = tempdir().unwrap();
        let mut state = CharacterState::new("test");

        state.add_memory("Long shift at the prison", 0.2, 0.7, Some("the_new_guard"));
        state.add_memory("Untracked aside", 0.0, 0.1, None);
        assert_eq!(state.memories[0].story_id.as_deref(), Some("the_new_guard"));
        assert_eq!(state.memories[1].story_id, None);

        // YAML roundtrip preserves the stamp
        state.save(dir.path()).unwrap();
        let loaded = CharacterState::load(dir.path(), "test").unwrap();
        assert_eq!(
            loaded.memories[0].story_id.as_deref(),
            Some("the_new_guard")
        );
        assert_eq!(loaded.memories[1].story_id, None);
    }

    #[test]
    fn test_memory_limit() {
        let mut state = CharacterState::new("test");

        // Add 60 memories
        for i in 0..60 {
            state.add_memory(&format!("Memory {}", i), 0.0, i as f32 / 100.0, None);
        }

        // Should be capped at 50
        assert_eq!(state.memories.len(), 50);
    }

    #[test]
    fn test_context_summary() {
        let mut state = CharacterState::new("test");
        state.update_relationship(75, 0);
        state.add_memory("Helped solve a case together", 0.8, 0.9, Some("test_story"));
        state.record_interaction();

        let summary = state.context_summary();
        assert!(summary.contains("likes"));
        assert!(summary.contains("1 times"));
        assert!(summary.contains("solve a case"));
    }

    #[test]
    fn test_migrate_yaml_to_mv2() {
        use crate::memory::engine::lifecycle::MemoryStore;
        use crate::memory::query::facts::FactValue;

        let dir = tempdir().unwrap();
        let char_id = "detective";

        // Create a YAML sidecar with some data
        let mut state = CharacterState::new(char_id);
        state.update_relationship(50, 30);
        state.add_memory("Found a clue in the alley", 0.7, 0.9, Some("story_p"));
        state.add_memory("Suspect lied about alibi", -0.5, 0.8, Some("story_q"));
        state.set_fact("case_number", "42");
        state.set_fact("suspect_name", "Moriarty");
        state.record_interaction();
        state.record_interaction();
        state.record_interaction();
        state.save(dir.path()).unwrap();

        // Verify YAML exists and .mv2 does not
        let yaml_path = dir.path().join("memories/state.yml");
        let mv2_path = dir.path().join("memories/memory.mv2");
        assert!(yaml_path.exists());
        assert!(!mv2_path.exists());

        // Run migration
        let migrated = migrate_yaml_to_mv2(dir.path(), char_id).unwrap();
        assert!(migrated);

        // Verify YAML was renamed and .mv2 was created
        assert!(!yaml_path.exists());
        assert!(dir.path().join("memories/state.yml.migrated").exists());
        assert!(mv2_path.exists());

        // Open MV2 and verify contents
        let store = MemoryStore::open(&mv2_path).unwrap();

        // Check relationship facts
        let rel_entity = format!("rel:{char_id}:player");
        assert_eq!(
            store.get_fact(&rel_entity, "standing"),
            Some(FactValue::Number(50))
        );
        assert_eq!(
            store.get_fact(&rel_entity, "willing"),
            Some(FactValue::Number(30))
        );

        // Check custom facts
        assert_eq!(
            store.get_fact(char_id, "case_number"),
            Some(FactValue::Text("42".to_string()))
        );
        assert_eq!(
            store.get_fact(char_id, "suspect_name"),
            Some(FactValue::Text("Moriarty".to_string()))
        );

        // Check interaction count
        assert_eq!(
            store.get_fact(char_id, "interaction_count"),
            Some(FactValue::Number(3))
        );

        // Check that belief frames exist (memories)
        let frames = store.frames();
        let belief_frames: Vec<_> = frames
            .iter()
            .filter(|f| f.kind.as_deref() == Some("agentic:memory:belief"))
            .collect();
        assert_eq!(belief_frames.len(), 2);

        // Verify search text on beliefs
        let clue_frame = belief_frames
            .iter()
            .find(|f| f.search_text.as_deref() == Some("Found a clue in the alley"))
            .expect("Should find clue belief");
        assert_eq!(
            clue_frame
                .extra_metadata
                .get("agentic:memory:importance")
                .map(String::as_str),
            Some("0.9")
        );
    }

    #[test]
    fn test_migrate_no_yaml_returns_false() {
        let dir = tempdir().unwrap();
        // No YAML exists → should return false
        let result = migrate_yaml_to_mv2(dir.path(), "nonexistent").unwrap();
        assert!(!result);
    }

    #[test]
    fn test_migrate_skips_if_mv2_exists() {
        let dir = tempdir().unwrap();
        let char_id = "test";

        // Create both YAML and .mv2
        let state = CharacterState::new(char_id);
        state.save(dir.path()).unwrap();
        std::fs::write(dir.path().join("memories/memory.mv2"), b"existing").unwrap();

        // Should skip migration
        let result = migrate_yaml_to_mv2(dir.path(), char_id).unwrap();
        assert!(!result);

        // YAML should still exist (not renamed)
        assert!(dir.path().join("memories/state.yml").exists());
    }
}
