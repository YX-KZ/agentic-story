//! Where a character's Memories & Experiences live inside its folder.
//!
//! A character folder holds two kinds of file. The **Soul** is what the
//! writer made: the TOML, media, descriptions. **Memories & Experiences**
//! are what play produces: conversation memory and stats. The second kind
//! lives in a fixed-name subfolder so that renaming the character's folder
//! never orphans it:
//!
//! ```text
//! sarah_baker_base/
//!   character.toml              ← Soul
//!   memories/
//!     memory.mv2                ← conversation memory (+ .idx, .embeddings.bin)
//!     state.yml                 ← relationship + custom stats
//! ```
//!
//! Before 2026-11-29 these files sat at the folder root, named after the
//! folder (`sarah_baker.mv2`, `sarah_baker_state.yml`).
//! [`adopt_legacy_memory_files`] moves such files into `memories/` byte for
//! byte.

use std::fs::OpenOptions;
use std::path::{Path, PathBuf};

use crate::memory::lock::FileLock;

/// The subfolder holding a character's Memories & Experiences. Reserved:
/// never scene media (`fs::walk::RESERVED_MEDIA_SUBFOLDERS`), never an
/// outfit name.
pub const MEMORIES_DIR: &str = crate::fs::MEMORIES_FOLDER;
/// Conversation memory. Its `.idx` snapshot and `.embeddings.bin` cache are
/// derived from this path by suffix.
pub const MEMORY_FILE: &str = "memory.mv2";
/// Relationship and custom stats.
pub const STATE_FILE: &str = "state.yml";

/// Where this copy of the character came from, written once when a story's
/// cast member is added to the player's library. Its own file so a stats
/// Reset (which removes `state.yml`) keeps the label.
pub const ORIGIN_FILE: &str = "origin.yml";

/// The content of `memories/origin.yml`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct CharacterOrigin {
    /// `"promoted"` — added from a story's own cast ("Add to My Characters").
    pub kind: String,
    /// The story folder it came from.
    pub story: String,
    /// The story's title at the time, for display; falls back to `story`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_title: Option<String>,
    /// The cast member's folder name in that story (differs from this
    /// folder after a rename-on-conflict).
    pub from: String,
    /// RFC 3339 time of the promotion.
    pub at: String,
}

/// Record that `char_dir` was promoted from `story`'s cast member `from`.
pub fn write_origin(char_dir: &Path, origin: &CharacterOrigin) -> Result<(), String> {
    let path = memories_dir(char_dir).join(ORIGIN_FILE);
    let text = serde_yaml::to_string(origin).map_err(|e| format!("Cannot encode origin: {e}"))?;
    crate::fs::write_atomic_str(&path, &text)
        .map_err(|e| format!("Cannot write {}: {e}", path.display()))
}

/// The recorded origin of `char_dir`, if any. A missing or unreadable file
/// is simply "no origin" — it is a display label, never load-bearing.
pub fn read_origin(char_dir: &Path) -> Option<CharacterOrigin> {
    let text = std::fs::read_to_string(memories_dir(char_dir).join(ORIGIN_FILE)).ok()?;
    serde_yaml::from_str(&text).ok()
}

/// `{char_dir}/memories/`.
pub fn memories_dir(char_dir: &Path) -> PathBuf {
    char_dir.join(MEMORIES_DIR)
}

/// `{char_dir}/memories/memory.mv2`.
pub fn memory_path(char_dir: &Path) -> PathBuf {
    memories_dir(char_dir).join(MEMORY_FILE)
}

/// `{char_dir}/memories/state.yml`.
pub fn state_path(char_dir: &Path) -> PathBuf {
    memories_dir(char_dir).join(STATE_FILE)
}

/// What [`adopt_legacy_memory_files`] did in one character folder.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct AdoptReport {
    /// `(from, to)` for every file moved into `memories/`.
    pub moved: Vec<(PathBuf, PathBuf)>,
    /// Set when legacy files were found but left in place, with the reason
    /// (both layouts present, ambiguous ids, store in use).
    pub skipped: Option<String>,
}

impl AdoptReport {
    pub fn is_empty(&self) -> bool {
        self.moved.is_empty() && self.skipped.is_none()
    }
}

/// The base id of a legacy root-level data file, and which kind it is:
/// `sarah.mv2`, `sarah.mv2.idx`, `sarah.mv2.unreadable-…` → (`sarah`, Memory);
/// `sarah_state.yml`, `sarah_state.yml.migrated` → (`sarah`, State).
fn legacy_stem(name: &str) -> Option<(&str, LegacyKind)> {
    for (marker, kind) in [(".mv2", LegacyKind::Memory), ("_state.yml", LegacyKind::State)] {
        if let Some(i) = name.find(marker) {
            let rest = &name[i + marker.len()..];
            if i > 0 && (rest.is_empty() || rest.starts_with('.')) {
                return Some((&name[..i], kind));
            }
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LegacyKind {
    Memory,
    State,
}

/// Move a character folder's legacy root-level Memories & Experiences
/// (`{id}.mv2*`, `{id}_state.yml*`) into `memories/` under the fixed names,
/// bytes unchanged. Idempotent: a folder with nothing at the root is a no-op.
///
/// The legacy id is normally the folder name. When the folder holds data
/// files under exactly ONE other id — a folder renamed before this layout,
/// or a clone that pulled a renamed folder and had its old files moved in by
/// hand — those are adopted too. Several ids is ambiguous and is skipped.
///
/// Never deletes, never overwrites: if `memories/` already holds a target
/// file, or the store is held by a live session, nothing moves and the
/// report says why. A failure part-way moves the already-moved files back.
pub fn adopt_legacy_memory_files(char_dir: &Path) -> Result<AdoptReport, String> {
    let mut report = AdoptReport::default();
    let entries = match std::fs::read_dir(char_dir) {
        Ok(entries) => entries,
        Err(_) => return Ok(report),
    };

    let folder = char_dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();

    // Every root-level file that looks like legacy player data, by stem.
    let mut candidates: Vec<(String, String, LegacyKind)> = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else { continue };
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some((stem, kind)) = legacy_stem(&name) {
            candidates.push((stem.to_string(), name, kind));
        }
    }
    if candidates.is_empty() {
        return Ok(report);
    }

    let mut stems: Vec<&str> = candidates.iter().map(|(s, _, _)| s.as_str()).collect();
    stems.sort_unstable();
    stems.dedup();
    let stem = if stems.contains(&folder.as_str()) {
        folder.clone()
    } else if stems.len() == 1 {
        stems[0].to_string()
    } else {
        report.skipped = Some(format!(
            "Found memory files for several ids ({}) in {}; moved nothing. Keep one set and move it into {MEMORIES_DIR}/ by hand.",
            stems.join(", "),
            char_dir.display()
        ));
        return Ok(report);
    };

    let target_dir = memories_dir(char_dir);
    let mut plan: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (s, name, kind) in &candidates {
        if *s != stem {
            continue;
        }
        let (legacy_base, fixed) = match kind {
            LegacyKind::Memory => (format!("{stem}.mv2"), MEMORY_FILE),
            LegacyKind::State => (format!("{stem}_state.yml"), STATE_FILE),
        };
        let suffix = &name[legacy_base.len()..];
        plan.push((char_dir.join(name), target_dir.join(format!("{fixed}{suffix}"))));
    }
    plan.sort();

    if let Some((_, to)) = plan.iter().find(|(_, to)| to.exists()) {
        report.skipped = Some(format!(
            "{} already exists, and the folder also holds old-style memory files; moved nothing. Compare them and keep one set.",
            to.display()
        ));
        return Ok(report);
    }

    let live_store = char_dir.join(format!("{stem}.mv2"));
    if let Some(reason) = store_busy(&live_store)? {
        report.skipped = Some(reason);
        return Ok(report);
    }

    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Cannot create {}: {e}", target_dir.display()))?;

    for (from, to) in &plan {
        if let Err(e) = std::fs::rename(from, to) {
            // Undo what moved so the folder is left in one layout.
            for (done_from, done_to) in report.moved.iter().rev() {
                let _ = std::fs::rename(done_to, done_from);
            }
            return Err(format!(
                "Could not move {} to {}: {e}. Nothing was changed.",
                from.display(),
                to.display()
            ));
        }
        report.moved.push((from.clone(), to.clone()));
    }
    Ok(report)
}

/// `Some(reason)` when the store at `path` is exclusively locked by an open
/// memory session. A missing file is not busy.
fn store_busy(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    match FileLock::try_acquire(&file, path) {
        Ok(Some(_guard)) => Ok(None),
        Ok(None) => Ok(Some(format!(
            "{} is in use by an open story; it moves to {MEMORIES_DIR}/ next launch.",
            path.display()
        ))),
        Err(e) => Err(format!("Lock probe failed for {}: {e}", path.display())),
    }
}

/// Safety net for the code paths that open player data directly
/// (`CharacterState::load`, `SessionManager::open`): adopt legacy files when
/// `memories/` doesn't have them yet, so a read never sees "no file", starts
/// fresh and orphans the old one. Normally the roster scan has already done
/// this (logged); this path has no Transparency handle, so it logs to the
/// app log and the next roster scan's sweep finds nothing left to do.
pub fn adopt_before_open(char_dir: &Path) {
    match adopt_legacy_memory_files(char_dir) {
        Ok(report) => {
            for (from, to) in &report.moved {
                log::info!("[memories] moved {} -> {}", from.display(), to.display());
            }
            if let Some(reason) = report.skipped {
                log::warn!("[memories] {reason}");
            }
        }
        Err(e) => log::warn!("[memories] {e}"),
    }
}

/// Run [`adopt_legacy_memory_files`] over `dirs`, logging every move and
/// every skip to the Transparency Pane. Called before each roster scan and
/// before promotion/reset, so a folder dropped in later is adopted before it
/// plays.
pub fn adopt_legacy_memory_files_in<E: crate::transparency::TransparencyEmitter>(
    emitter: &E,
    dirs: &[PathBuf],
) {
    use crate::transparency::{Category, Severity, TransparencyLogEntry};
    for dir in dirs {
        let id = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        match adopt_legacy_memory_files(dir) {
            Ok(report) if report.is_empty() => {}
            Ok(report) => {
                if !report.moved.is_empty() {
                    let moves: Vec<serde_json::Value> = report
                        .moved
                        .iter()
                        .map(|(from, to)| {
                            serde_json::json!({
                                "from": from.display().to_string(),
                                "to": to.display().to_string(),
                            })
                        })
                        .collect();
                    let _ = emitter.emit_transparency_log(
                        TransparencyLogEntry::new(
                            Category::DiskWrite,
                            Severity::Info,
                            "character_files",
                            format!(
                                "Moved {id}'s memories into {MEMORIES_DIR}/ ({} files, unchanged)",
                                report.moved.len()
                            ),
                        )
                        .with_details(serde_json::json!({
                            "character_dir": dir.display().to_string(),
                            "moves": moves,
                            "disk_operation": "rename",
                        })),
                    );
                }
                if let Some(reason) = report.skipped {
                    let _ = emitter.emit_transparency_log(
                        TransparencyLogEntry::new(
                            Category::DiskWrite,
                            Severity::Warning,
                            "character_files",
                            format!("Left {id}'s old-style memory files in place"),
                        )
                        .with_details(serde_json::json!({
                            "character_dir": dir.display().to_string(),
                            "reason": reason,
                        })),
                    );
                }
            }
            Err(e) => {
                let _ = emitter.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::DiskWrite,
                        Severity::Warning,
                        "character_files",
                        format!("Could not move {id}'s memories into {MEMORIES_DIR}/"),
                    )
                    .with_details(serde_json::json!({
                        "character_dir": dir.display().to_string(),
                        "error": e,
                    })),
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn write(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    #[test]
    fn legacy_stems() {
        assert_eq!(legacy_stem("sarah.mv2"), Some(("sarah", LegacyKind::Memory)));
        assert_eq!(legacy_stem("sarah.mv2.idx"), Some(("sarah", LegacyKind::Memory)));
        assert_eq!(
            legacy_stem("sarah.mv2.embeddings.bin"),
            Some(("sarah", LegacyKind::Memory))
        );
        assert_eq!(legacy_stem("sarah_state.yml"), Some(("sarah", LegacyKind::State)));
        assert_eq!(
            legacy_stem("sarah_state.yml.migrated"),
            Some(("sarah", LegacyKind::State))
        );
        assert_eq!(legacy_stem("sarah.toml"), None);
        assert_eq!(legacy_stem("photo.mv2x"), None);
        assert_eq!(legacy_stem(".mv2"), None);
    }

    #[test]
    fn moves_folder_named_files_byte_for_byte() {
        let root = tempdir().unwrap();
        let dir = root.path().join("sarah");
        write(&dir.join("sarah.toml"), b"name = \"Sarah\"\n");
        write(&dir.join("sarah.mv2"), b"log");
        write(&dir.join("sarah.mv2.idx"), b"idx");
        write(&dir.join("sarah.mv2.embeddings.bin"), b"emb");
        write(&dir.join("sarah_state.yml"), b"version: 1\n");
        write(&dir.join("sarah_state.yml.unreadable-abc"), b"bad");

        let report = adopt_legacy_memory_files(&dir).unwrap();
        assert_eq!(report.moved.len(), 5);
        assert!(report.skipped.is_none());
        assert_eq!(std::fs::read(memory_path(&dir)).unwrap(), b"log");
        assert_eq!(std::fs::read(dir.join("memories/memory.mv2.idx")).unwrap(), b"idx");
        assert_eq!(
            std::fs::read(dir.join("memories/memory.mv2.embeddings.bin")).unwrap(),
            b"emb"
        );
        assert_eq!(std::fs::read(state_path(&dir)).unwrap(), b"version: 1\n");
        assert!(dir.join("memories/state.yml.unreadable-abc").is_file());
        assert!(dir.join("sarah.toml").is_file(), "the Soul never moves");
        assert!(!dir.join("sarah.mv2").exists());

        // Idempotent.
        assert!(adopt_legacy_memory_files(&dir).unwrap().is_empty());
    }

    #[test]
    fn adopts_a_single_other_id_after_a_folder_rename() {
        let root = tempdir().unwrap();
        let dir = root.path().join("sarah_baker_base");
        write(&dir.join("sarah_baker.mv2"), b"log");
        write(&dir.join("sarah_baker_state.yml"), b"version: 1\n");

        let report = adopt_legacy_memory_files(&dir).unwrap();
        assert_eq!(report.moved.len(), 2);
        assert_eq!(std::fs::read(memory_path(&dir)).unwrap(), b"log");
        assert!(state_path(&dir).is_file());
    }

    #[test]
    fn several_other_ids_are_ambiguous_and_left_alone() {
        let root = tempdir().unwrap();
        let dir = root.path().join("vale");
        write(&dir.join("a.mv2"), b"a");
        write(&dir.join("b.mv2"), b"b");

        let report = adopt_legacy_memory_files(&dir).unwrap();
        assert!(report.moved.is_empty());
        assert!(report.skipped.unwrap().contains("several ids"));
        assert!(dir.join("a.mv2").is_file());
        assert!(!memories_dir(&dir).exists());
    }

    #[test]
    fn existing_memories_folder_wins_and_nothing_moves() {
        let root = tempdir().unwrap();
        let dir = root.path().join("sarah");
        write(&dir.join("sarah.mv2"), b"old");
        write(&memory_path(&dir), b"new");

        let report = adopt_legacy_memory_files(&dir).unwrap();
        assert!(report.moved.is_empty());
        assert!(report.skipped.unwrap().contains("already exists"));
        assert_eq!(std::fs::read(dir.join("sarah.mv2")).unwrap(), b"old");
        assert_eq!(std::fs::read(memory_path(&dir)).unwrap(), b"new");
    }

    #[test]
    fn a_store_in_use_is_left_for_next_launch() {
        let root = tempdir().unwrap();
        let dir = root.path().join("sarah");
        write(&dir.join("sarah.mv2"), b"log");
        let (_file, _guard) = FileLock::open_and_lock(&dir.join("sarah.mv2")).unwrap();

        let report = adopt_legacy_memory_files(&dir).unwrap();
        assert!(report.moved.is_empty());
        assert!(report.skipped.unwrap().contains("in use"));
        assert!(dir.join("sarah.mv2").is_file());
    }

    #[test]
    fn origin_round_trips_and_is_absent_by_default() {
        let root = tempdir().unwrap();
        let dir = root.path().join("reyes_mendez_coach");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(read_origin(&dir), None);
        let origin = CharacterOrigin {
            kind: "promoted".into(),
            story: "_coach_workout".into(),
            story_title: Some("Coach Workout".into()),
            from: "reyes_mendez_coach".into(),
            at: "2026-11-29T12:00:00Z".into(),
        };
        write_origin(&dir, &origin).unwrap();
        assert_eq!(read_origin(&dir), Some(origin));
    }

    #[test]
    fn a_folder_without_legacy_files_is_a_no_op() {
        let root = tempdir().unwrap();
        let dir = root.path().join("aria");
        write(&dir.join("aria.toml"), b"name = \"Aria\"\n");
        write(&dir.join("portrait.txt"), b"a portrait");
        assert!(adopt_legacy_memory_files(&dir).unwrap().is_empty());
        assert!(!memories_dir(&dir).exists());
    }
}
