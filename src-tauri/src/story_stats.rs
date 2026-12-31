//! Story-scoped persistent state (Phase A of the save system).
//!
//! Stores `stories/{story_id}/memories/stats.yaml` — lifetime counters,
//! achievements, and per-character run counts that survive across sessions.
//! Plain serde_yaml, load → mutate → save on every write. The file sits in
//! the story's own `memories/` folder (`modules/story_files.rs`), beside its
//! session log and apart from each cast member's `memories/`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Names that persist into top-level YAML fields rather than `counters`.
pub const HARDCODED_NAMES: &[&str] = &["times_played", "times_died", "times_completed"];

/// The newest `stats.yaml` `format` this build reads and writes. Absent = 1.
/// A higher number means a newer app wrote the file: it is neither loaded nor
/// saved over (the key name is reserved there).
pub const SUPPORTED_STATS_FORMAT: u32 = 1;

fn default_format() -> u32 {
    SUPPORTED_STATS_FORMAT
}

/// Unknown keys kept verbatim so data written by a newer build survives a
/// round trip through this one (the round-trip rule).
pub type ExtraKeys = BTreeMap<String, serde_yaml::Value>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoryStats {
    /// Format gate. Always written; absent on read = 1.
    #[serde(default = "default_format")]
    pub format: u32,
    #[serde(default)]
    pub times_played: u64,
    #[serde(default)]
    pub times_died: u64,
    #[serde(default)]
    pub times_completed: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_played: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_played: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub counters: BTreeMap<String, f64>,
    /// String-valued STORY_STATs (Agentic Ink 1.4). Sibling namespace to
    /// `counters` — a name is one kind or the other; the preprocessor
    /// classifies by the declared default (quoted string → text).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub texts: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub achievements: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub character_runs: BTreeMap<String, CharacterRunStats>,
    /// Unknown keys preserved across round trips.
    #[serde(flatten, default)]
    pub extra: ExtraKeys,
}

impl Default for StoryStats {
    fn default() -> Self {
        Self {
            format: SUPPORTED_STATS_FORMAT,
            times_played: 0,
            times_died: 0,
            times_completed: 0,
            first_played: None,
            last_played: None,
            counters: BTreeMap::new(),
            texts: BTreeMap::new(),
            achievements: BTreeSet::new(),
            character_runs: BTreeMap::new(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CharacterRunStats {
    #[serde(default)]
    pub times_played: u64,
    #[serde(default)]
    pub times_died: u64,
    #[serde(default)]
    pub times_completed: u64,
    /// Unknown keys preserved across round trips.
    #[serde(flatten, default)]
    pub extra: ExtraKeys,
}

impl StoryStats {
    /// Read the current value of a stat by name. Hardcoded names route to their
    /// top-level field; everything else reads from `counters` (default 0.0).
    pub fn get(&self, name: &str) -> f64 {
        match name {
            "times_played" => self.times_played as f64,
            "times_died" => self.times_died as f64,
            "times_completed" => self.times_completed as f64,
            _ => self.counters.get(name).copied().unwrap_or(0.0),
        }
    }

    /// Set a stat to an absolute value. Hardcoded names are cast to u64
    /// (clamped at 0); custom names land in `counters`. Returns the new value.
    pub fn set(&mut self, name: &str, value: f64) -> f64 {
        match name {
            "times_played" => {
                self.times_played = value.max(0.0) as u64;
                self.times_played as f64
            }
            "times_died" => {
                self.times_died = value.max(0.0) as u64;
                self.times_died as f64
            }
            "times_completed" => {
                self.times_completed = value.max(0.0) as u64;
                self.times_completed as f64
            }
            _ => {
                self.counters.insert(name.to_string(), value);
                value
            }
        }
    }

    /// Add `by` to a stat. Returns the new value.
    pub fn increment(&mut self, name: &str, by: f64) -> f64 {
        let new_value = self.get(name) + by;
        self.set(name, new_value)
    }

    /// Max stored length for a text stat (chars, post-trim). Player free text
    /// feeds these; pathological input must not bloat stats.yaml.
    pub const MAX_TEXT_LEN: usize = 2000;

    /// Read a text stat. Missing names read as `""` (the declared-empty
    /// default), mirroring how numeric stats read as 0.
    pub fn get_text(&self, name: &str) -> String {
        self.texts.get(name).cloned().unwrap_or_default()
    }

    /// Record a death (Agentic Ink 1.7 `# death:`): increments the story-wide
    /// `times_died` and, when a character is bound, that character's run
    /// counter — both in the same mutation so one save writes them together.
    /// Returns the new story-wide total.
    pub fn record_death(&mut self, character_id: Option<&str>) -> u64 {
        self.times_died += 1;
        if let Some(id) = character_id.filter(|id| !id.is_empty()) {
            let entry = self
                .character_runs
                .entry(id.to_string())
                .or_insert_with(CharacterRunStats::default);
            entry.times_died += 1;
        }
        self.times_died
    }

    /// Record a completion (clean END reached, no latched death): increments
    /// the story-wide `times_completed` and, when a character is bound, that
    /// character's run counter — both in the same mutation so one save writes
    /// them together (the `record_death` twin). Returns the new story-wide
    /// total. App-driven: authors read `times_completed`, never increment it.
    pub fn record_completion(&mut self, character_id: Option<&str>) -> u64 {
        self.times_completed += 1;
        if let Some(id) = character_id.filter(|id| !id.is_empty()) {
            let entry = self
                .character_runs
                .entry(id.to_string())
                .or_insert_with(CharacterRunStats::default);
            entry.times_completed += 1;
        }
        self.times_completed
    }

    /// Set a text stat: trim, cap at `MAX_TEXT_LEN` chars, store, and return
    /// what was actually stored (the caller mirrors this back into the Ink VAR
    /// so the session sees the canonical value). Clearing stores `""` rather
    /// than removing the key — identical read semantics, honest on-disk record.
    pub fn set_text(&mut self, name: &str, value: &str) -> String {
        let stored: String = value.trim().chars().take(Self::MAX_TEXT_LEN).collect();
        self.texts.insert(name.to_string(), stored.clone());
        stored
    }
}

/// Just the gate field, parsed before the full struct.
#[derive(Deserialize)]
struct StatsEnvelope {
    #[serde(default = "default_format")]
    format: u32,
}

/// What is on disk, judged without loading it as stats.
enum DiskStats {
    Missing,
    Readable(StoryStats),
    /// Written by a newer app (declared `format`).
    Newer(u32),
    /// Could not be parsed; the message names the quarantine copy.
    Unreadable(String),
}

fn inspect(stats_path: &Path) -> DiskStats {
    if !stats_path.exists() {
        return DiskStats::Missing;
    }
    let contents = match std::fs::read_to_string(stats_path) {
        Ok(c) => c,
        Err(e) => {
            return DiskStats::Unreadable(format!(
                "Failed to read {}: {e}",
                stats_path.display()
            ))
        }
    };
    let envelope: Result<StatsEnvelope, _> = serde_yaml::from_str(&contents);
    match envelope {
        Ok(env) if env.format > SUPPORTED_STATS_FORMAT => DiskStats::Newer(env.format),
        Ok(_) => match serde_yaml::from_str::<StoryStats>(&contents) {
            Ok(stats) => DiskStats::Readable(stats),
            Err(e) => DiskStats::Unreadable(unreadable_message(stats_path, &e.to_string())),
        },
        Err(e) => DiskStats::Unreadable(unreadable_message(stats_path, &e.to_string())),
    }
}

fn unreadable_message(stats_path: &Path, parse_error: &str) -> String {
    let backup = crate::fs::quarantine::backup_unreadable(stats_path);
    format!(
        "Could not read story stats {}: {parse_error}. {}",
        stats_path.display(),
        crate::fs::quarantine::describe_backup(stats_path, &backup)
    )
}

fn newer_message(stats_path: &Path, found: u32) -> String {
    format!(
        "{} requires a newer version of Agentic Story (stats format {found}; this app supports up to {SUPPORTED_STATS_FORMAT}). The file was not changed.",
        stats_path.display()
    )
}

/// Load stats. A missing file is a fresh default; a file this build cannot
/// read is refused and left in place (copied aside if unparsable), never
/// replaced with defaults.
pub fn load(stats_path: &Path) -> Result<StoryStats, String> {
    match inspect(stats_path) {
        DiskStats::Missing => Ok(StoryStats::default()),
        DiskStats::Readable(stats) => Ok(stats),
        DiskStats::Newer(found) => Err(newer_message(stats_path, found)),
        DiskStats::Unreadable(msg) => Err(msg),
    }
}

/// Save stats atomically (temp + fsync + rename), and only over a file this
/// build can read. A save can never turn a corrupt or newer `stats.yaml`
/// into zeros.
pub fn save(stats_path: &Path, stats: &StoryStats) -> Result<(), String> {
    match inspect(stats_path) {
        DiskStats::Missing | DiskStats::Readable(_) => {}
        DiskStats::Newer(found) => return Err(newer_message(stats_path, found)),
        DiskStats::Unreadable(msg) => return Err(format!("{msg} Refusing to save over it.")),
    }
    let yaml = serde_yaml::to_string(stats).map_err(|e| e.to_string())?;
    crate::fs::write_atomic_str(stats_path, &yaml)
        .map_err(|e| format!("Failed to write {}: {}", stats_path.display(), e))
}

/// `stories/{story_id}/memories/stats.yaml`.
pub fn stats_path_for(story_id: &str) -> PathBuf {
    crate::modules::story_files::story_stats_path(&crate::fs::get_paths().stories.join(story_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    /// Stats are written into the story's `memories/` folder (created on the
    /// first save). A `stats.yaml` left at the story root by an earlier
    /// layout is not read and not changed.
    #[test]
    fn stats_live_in_the_story_memories_folder_only() {
        let dir = tempdir().unwrap();
        let story_dir = dir.path().join("closing_time");
        std::fs::create_dir_all(&story_dir).unwrap();
        let old = story_dir.join("stats.yaml");
        std::fs::write(&old, "times_played: 30\n").unwrap();

        let path = crate::modules::story_files::story_stats_path(&story_dir);
        let mut stats = load(&path).unwrap();
        assert_eq!(stats.times_played, 0, "the root file is not this story's stats");
        stats.times_played += 1;
        save(&path, &stats).unwrap();

        assert_eq!(path, story_dir.join("memories").join("stats.yaml"));
        assert_eq!(load(&path).unwrap().times_played, 1);
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "times_played: 30\n");
        let mut root: Vec<String> = std::fs::read_dir(&story_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        root.sort();
        assert_eq!(root, vec!["memories", "stats.yaml"]);
    }

    #[test]
    fn roundtrip_preserves_all_fields() {
        let mut stats = StoryStats::default();
        stats.times_played = 3;
        stats.times_completed = 1;
        stats.first_played = Some("2026-05-17T09:00:00Z".to_string());
        stats.last_played = Some("2026-05-17T11:30:00Z".to_string());
        stats.counters.insert("gems_collected".to_string(), 47.0);
        stats.achievements.insert("first_victory".to_string());
        stats.achievements.insert("gem_collector".to_string());
        stats.character_runs.insert(
            "detective".to_string(),
            CharacterRunStats {
                times_played: 2,
                times_died: 6,
                times_completed: 1,
                extra: BTreeMap::new(),
            },
        );

        let dir = tempdir().unwrap();
        let path = dir.path().join("stats.yaml");
        save(&path, &stats).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(stats, loaded);
    }

    #[test]
    fn load_missing_file_returns_default() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("does_not_exist.yaml");
        let stats = load(&path).unwrap();
        assert_eq!(stats, StoryStats::default());
    }

    #[test]
    fn record_death_moves_both_counters_together() {
        let mut stats = StoryStats::default();
        assert_eq!(stats.record_death(Some("detective")), 1);
        assert_eq!(stats.record_death(Some("detective")), 2);
        assert_eq!(stats.times_died, 2);
        let run = stats.character_runs.get("detective").expect("run entry");
        assert_eq!(run.times_died, 2);
        assert_eq!(run.times_played, 0); // created by the death, not a play

        // Castless story: only the story-wide counter moves.
        assert_eq!(stats.record_death(None), 3);
        assert_eq!(stats.record_death(Some("")), 4);
        assert_eq!(stats.character_runs.len(), 1);
    }

    #[test]
    fn record_completion_moves_both_counters_together() {
        let mut stats = StoryStats::default();
        assert_eq!(stats.record_completion(Some("detective")), 1);
        assert_eq!(stats.times_completed, 1);
        let run = stats.character_runs.get("detective").expect("run entry");
        assert_eq!(run.times_completed, 1);
        assert_eq!(run.times_died, 0);

        // Castless story: only the story-wide counter moves.
        assert_eq!(stats.record_completion(None), 2);
        assert_eq!(stats.record_completion(Some("")), 3);
        assert_eq!(stats.character_runs.len(), 1);
    }

    #[test]
    fn hardcoded_vs_counter_routing() {
        let mut stats = StoryStats::default();
        stats.set("times_played", 5.0);
        stats.set("gems", 12.0);
        assert_eq!(stats.times_played, 5);
        assert_eq!(stats.counters.get("gems"), Some(&12.0));
        assert_eq!(stats.get("times_played"), 5.0);
        assert_eq!(stats.get("gems"), 12.0);
        assert_eq!(stats.get("undeclared"), 0.0);
    }

    #[test]
    fn increment_adds_to_existing_value() {
        let mut stats = StoryStats::default();
        stats.set("gems", 10.0);
        let new_val = stats.increment("gems", 5.0);
        assert_eq!(new_val, 15.0);
        assert_eq!(stats.counters.get("gems"), Some(&15.0));

        let new_val = stats.increment("times_played", 1.0);
        assert_eq!(new_val, 1.0);
        assert_eq!(stats.times_played, 1);
    }

    #[test]
    fn empty_collections_skipped_in_serialization() {
        let stats = StoryStats::default();
        let yaml = serde_yaml::to_string(&stats).unwrap();
        assert!(!yaml.contains("counters"));
        assert!(!yaml.contains("texts"));
        assert!(!yaml.contains("achievements"));
        assert!(!yaml.contains("character_runs"));
        assert!(!yaml.contains("first_played"));
        assert!(!yaml.contains("last_played"));
    }

    #[test]
    fn text_roundtrip_preserves_hostile_values() {
        let mut stats = StoryStats::default();
        stats.set_text("greatest_fear", "drowning: alone, in the \"dark\"");
        stats.set_text("note", "line one\nline two");
        stats.set_text("emoji", "🕷️ spiders — & <tags>");
        stats.set_text("leading_dash", "- looks like a list item");

        let dir = tempdir().unwrap();
        let path = dir.path().join("stats.yaml");
        save(&path, &stats).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(stats, loaded);
        assert_eq!(loaded.get_text("greatest_fear"), "drowning: alone, in the \"dark\"");
        assert_eq!(loaded.get_text("note"), "line one\nline two");
    }

    #[test]
    fn set_text_trims_and_caps() {
        let mut stats = StoryStats::default();
        let stored = stats.set_text("fear", "  spiders  ");
        assert_eq!(stored, "spiders");
        assert_eq!(stats.get_text("fear"), "spiders");

        let long: String = "x".repeat(StoryStats::MAX_TEXT_LEN + 500);
        let stored = stats.set_text("long", &long);
        assert_eq!(stored.chars().count(), StoryStats::MAX_TEXT_LEN);
        assert_eq!(stats.get_text("long"), stored);
    }

    #[test]
    fn clearing_text_keeps_key_with_empty_value() {
        let mut stats = StoryStats::default();
        stats.set_text("fear", "spiders");
        let stored = stats.set_text("fear", "");
        assert_eq!(stored, "");
        assert!(stats.texts.contains_key("fear"));
        assert_eq!(stats.get_text("fear"), "");
        assert_eq!(stats.get_text("never_set"), "");
    }

    #[test]
    fn legacy_yaml_without_texts_loads_clean() {
        let legacy = "times_played: 3\ncounters:\n  shifts: 5.0\nachievements:\n- first_victory\n";
        let stats: StoryStats = serde_yaml::from_str(legacy).unwrap();
        assert_eq!(stats.times_played, 3);
        assert_eq!(stats.format, 1, "absent format reads as 1");
        assert_eq!(stats.get("shifts"), 5.0);
        assert!(stats.texts.is_empty());
        assert_eq!(stats.get_text("anything"), "");
    }

    #[test]
    fn format_is_written_and_absent_reads_as_one() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("stats.yaml");
        std::fs::write(&path, "times_played: 2\n").unwrap();
        let mut stats = load(&path).unwrap();
        assert_eq!(stats.format, 1);
        stats.times_played += 1;
        save(&path, &stats).unwrap();
        let yaml = std::fs::read_to_string(&path).unwrap();
        assert!(yaml.contains("format: 1\n"), "{yaml}");
        assert!(yaml.contains("times_played: 3\n"), "{yaml}");
    }

    #[test]
    fn unknown_keys_survive_a_roundtrip_at_every_level() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("stats.yaml");
        let from_newer_build = "format: 1\ntimes_played: 4\nstreaks:\n  best: 7\ncharacter_runs:\n  sarah:\n    times_played: 2\n    favourite_line: hey hey hey\n";
        std::fs::write(&path, from_newer_build).unwrap();

        let mut stats = load(&path).unwrap();
        assert_eq!(stats.times_played, 4);
        assert!(stats.extra.contains_key("streaks"));
        assert!(stats.character_runs["sarah"].extra.contains_key("favourite_line"));

        stats.increment("times_played", 1.0);
        save(&path, &stats).unwrap();

        let reloaded = load(&path).unwrap();
        assert_eq!(reloaded.times_played, 5);
        assert_eq!(reloaded.extra["streaks"]["best"], serde_yaml::Value::from(7));
        assert_eq!(
            reloaded.character_runs["sarah"].extra["favourite_line"],
            serde_yaml::Value::from("hey hey hey")
        );
    }

    #[test]
    fn newer_format_refuses_load_and_save_leaving_file_untouched() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("stats.yaml");
        let newer = "format: 2\ntimes_played: 9\n";
        std::fs::write(&path, newer).unwrap();

        let err = load(&path).unwrap_err();
        assert!(err.contains("newer version"), "{err}");

        let err = save(&path, &StoryStats::default()).unwrap_err();
        assert!(err.contains("newer version"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
    }

    #[test]
    fn unreadable_file_is_copied_aside_and_never_overwritten() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("stats.yaml");
        let broken = "times_played: [3\ncounters: {\n";
        std::fs::write(&path, broken).unwrap();

        let err = load(&path).unwrap_err();
        assert!(err.contains("copy was saved to"), "{err}");

        // The save that used to turn this into zeros now refuses.
        let err = save(&path, &StoryStats::default()).unwrap_err();
        assert!(err.contains("Refusing to save over it"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), broken);

        let backups: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("stats.yaml.unreadable-"))
            .collect();
        assert_eq!(backups.len(), 1, "exactly one quarantine copy: {backups:?}");
    }
}
