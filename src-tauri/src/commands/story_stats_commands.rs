//! Tauri commands for story-scoped persistent state (Phase A).
//!
//! All commands resolve `stories/{story_id}/memories/stats.yaml`, load → mutate → save
//! synchronously. No locking — Tauri commands are serialized per process and
//! stats writes are infrequent.

use chrono::Utc;
use tauri::AppHandle;
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};

use crate::story_stats::{self, CharacterRunStats, StoryStats};

#[tauri::command]
pub fn story_stat_load_all(story_id: String) -> Result<StoryStats, String> {
    let path = story_stats::stats_path_for(&story_id);
    story_stats::load(&path)
}

#[tauri::command]
pub fn story_stat_set(story_id: String, name: String, value: f64) -> Result<f64, String> {
    let path = story_stats::stats_path_for(&story_id);
    let mut stats = story_stats::load(&path)?;
    let new_value = stats.set(&name, value);
    story_stats::save(&path, &stats)?;
    Ok(new_value)
}

#[tauri::command]
pub fn story_stat_increment(story_id: String, name: String, by: f64) -> Result<f64, String> {
    let path = story_stats::stats_path_for(&story_id);
    let mut stats = story_stats::load(&path)?;
    let new_value = stats.increment(&name, by);
    story_stats::save(&path, &stats)?;
    Ok(new_value)
}

/// Set a string-valued STORY_STAT (Agentic Ink 1.4). Trims and caps the value;
/// returns what was actually stored so the caller can mirror the canonical
/// value into the Ink VAR. An empty string clears the stat.
#[tauri::command]
pub fn story_stat_set_text(
    story_id: String,
    name: String,
    value: String,
) -> Result<String, String> {
    let path = story_stats::stats_path_for(&story_id);
    let mut stats = story_stats::load(&path)?;
    let stored = stats.set_text(&name, &value);
    story_stats::save(&path, &stats)?;
    Ok(stored)
}

/// Returns `true` if the achievement was newly added, `false` if it was already present.
#[tauri::command]
pub fn story_stat_unlock(story_id: String, achievement: String) -> Result<bool, String> {
    let path = story_stats::stats_path_for(&story_id);
    let mut stats = story_stats::load(&path)?;
    let newly_unlocked = stats.achievements.insert(achievement);
    if newly_unlocked {
        story_stats::save(&path, &stats)?;
    }
    Ok(newly_unlocked)
}

#[tauri::command]
pub fn story_stat_has(story_id: String, achievement: String) -> Result<bool, String> {
    let path = story_stats::stats_path_for(&story_id);
    let stats = story_stats::load(&path)?;
    Ok(stats.achievements.contains(&achievement))
}

/// Bump session bookkeeping at the start of a story play: increments
/// `times_played`, sets `first_played` if absent, refreshes `last_played`, and
/// if a character is bound, bumps `character_runs[id].times_played`.
#[tauri::command]
pub fn story_stat_session_start(
    story_id: String,
    character_id: Option<String>,
) -> Result<(), String> {
    let path = story_stats::stats_path_for(&story_id);
    let mut stats = story_stats::load(&path)?;
    let now = Utc::now().to_rfc3339();
    if stats.first_played.is_none() {
        stats.first_played = Some(now.clone());
    }
    stats.last_played = Some(now);
    stats.times_played += 1;
    if let Some(id) = character_id {
        let entry = stats
            .character_runs
            .entry(id)
            .or_insert_with(CharacterRunStats::default);
        entry.times_played += 1;
    }
    story_stats::save(&path, &stats)
}

/// Record a `# death:` (Agentic Ink 1.7): one atomic load → increment both the
/// story-wide `times_died` and, when a character is bound, that character's
/// `character_runs[id].times_died` → save. Returns the new story-wide total so
/// the caller can mirror `_story_stat_times_died` into the Ink VAR. Not
/// routable through `story_stat_increment` — the two counters must move in the
/// same write.
#[tauri::command]
pub fn story_stat_record_death(
    app: AppHandle,
    story_id: String,
    character_id: Option<String>,
) -> Result<f64, String> {
    let path = story_stats::stats_path_for(&story_id);
    let mut stats = story_stats::load(&path)?;
    stats.record_death(character_id.as_deref());
    story_stats::save(&path, &stats)?;
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Safe,
            "story_stats",
            format!("Recorded death in {story_id} (total {})", stats.times_died),
        )
        .with_details(serde_json::json!({
            "path": path,
            "times_died": stats.times_died,
            "character_id": character_id,
        })),
    );
    Ok(stats.times_died as f64)
}

/// Record a clean completion (END reached, no latched death): one atomic
/// load → increment both the story-wide `times_completed` and, when a
/// character is bound, that character's `character_runs[id].times_completed`
/// → save (the `story_stat_record_death` twin). App-driven at the END
/// settle: authors read `times_completed`, never increment it. Returns the
/// new story-wide total so the caller can mirror
/// `_story_stat_times_completed` into the Ink VAR.
#[tauri::command]
pub fn story_stat_record_completion(
    app: AppHandle,
    story_id: String,
    character_id: Option<String>,
) -> Result<f64, String> {
    let path = story_stats::stats_path_for(&story_id);
    let mut stats = story_stats::load(&path)?;
    stats.record_completion(character_id.as_deref());
    story_stats::save(&path, &stats)?;
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Safe,
            "story_stats",
            format!(
                "Recorded completion of {story_id} (total {})",
                stats.times_completed
            ),
        )
        .with_details(serde_json::json!({
            "path": path,
            "times_completed": stats.times_completed,
            "character_id": character_id,
        })),
    );
    Ok(stats.times_completed as f64)
}

/// Delete `stats.yaml` for a story. Intended for a future UI "Reset progress"
/// action — no Ink author surface in Phase A. A missing file is treated as
/// success so the command is idempotent.
#[tauri::command]
pub fn story_stat_reset(app: AppHandle, story_id: String) -> Result<(), String> {
    let path = story_stats::stats_path_for(&story_id);
    match std::fs::remove_file(&path) {
        Ok(()) => {
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(Category::DiskWrite, Severity::Safe, "story_stats",
                    format!("Deleted story progress for {story_id}"))
                    .with_details(serde_json::json!({ "path": path, "disk_operation": "delete" })),
            );
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Failed to delete {}: {}", path.display(), e)),
    }
}
