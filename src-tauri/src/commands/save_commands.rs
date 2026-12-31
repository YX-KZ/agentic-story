//! Save slot storage (manual slots + autosave).
//!
//! Snapshots are opaque JSON produced by the frontend (`SaveSnapshot` in
//! `src/lib/save/saveTypes.ts`). The backend validates the slot name and
//! `save_version`, extracts listing metadata, and owns the files at
//! `userdata/saves/{story}/{slot}.json` with atomic temp-file+rename writes.
//! Rule 5: every operation emits a Transparency entry, and writes
//! additionally emit `save://written`.
//!
//! **A save belongs to the STORY, not to a character.** Characters carry
//! their own continuity in `.mv2` memory; a save is one run of one story, and
//! the cast that was in play is recorded INSIDE the snapshot
//! (`character_selections` + `primary_character_id`) so the listing can say
//! "has these characters" and loading can re-bind them. Keying the directory
//! on a "primary" character (the pre-2026-08-21 layout) made one run produce
//! a different folder per cast — the launcher then listed the same story
//! several times, once per folder.
//!
//! Format decision: plain JSON files — slot semantics (overwrite/list/delete)
//! map to files, and save slots must not share a corruption/deletion domain
//! with character-memory `.mv2`.

use std::path::PathBuf;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::fs::get_paths;
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};

/// Snapshot format version this build reads/writes. Mirrors `SAVE_VERSION`
/// in `src/lib/save/saveTypes.ts`.
const SAVE_VERSION: &str = "1";

/// Slot listing row (metadata without the payload). Mirrors `SaveSlotMeta`
/// in `src/lib/save/saveTypes.ts`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SaveSlotMeta {
    pub slot: String,
    /// The cast recorded in the snapshot — slot-map characters, or the single
    /// selected character for a story with no CHARACTERS block. Drives the
    /// launcher's "has these characters" labeling; loading re-binds them.
    pub character_ids: Vec<String>,
    pub created_at: String,
    pub playtime_seconds: f64,
    pub current_knot: Option<String>,
    pub model_name: Option<String>,
    pub size_bytes: u64,
    /// The `# checkpoint:` label, present only on `checkpoint_*` slots.
    pub checkpoint_label: Option<String>,
    /// `versions.story_hash` — the story source's content hash when the save
    /// was made (None for saves written before save provenance, 2026-10-11).
    /// The slot list compares it with the current story's hash to mark
    /// "story updated since this save".
    pub story_hash: Option<String>,
}

/// Valid slot names: `autosave`, `slot_01`..`slot_10`, `checkpoint_<slug>`
/// (story-authored `# checkpoint:` slots — slug charset is structurally
/// path-safe), and `pre_rewind` (a reserved name the app never writes; still
/// accepted so the set of valid slot names stays stable).
fn validate_slot_name(slot: &str) -> Result<(), String> {
    let valid = slot == "autosave"
        || slot == "pre_rewind"
        || matches!(
            slot.strip_prefix("slot_").and_then(|n| n.parse::<u32>().ok()),
            Some(1..=10) if slot.len() == 7
        )
        || slot
            .strip_prefix("checkpoint_")
            .is_some_and(|slug| {
                !slug.is_empty()
                    && slug.len() <= 40
                    && slug
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
            });
    if valid {
        Ok(())
    } else {
        Err(format!(
            "Invalid save slot \"{slot}\" — expected autosave, pre_rewind, slot_01..slot_10, or checkpoint_<slug>"
        ))
    }
}

/// The story id becomes a directory name; refuse anything that could escape
/// the saves root. Shared backstop lives in `crate::fs::validate_path_component`.
fn validate_id(kind: &str, id: &str) -> Result<(), String> {
    crate::fs::validate_path_component(kind, id)
}

fn slot_dir(story_id: &str) -> Result<PathBuf, String> {
    validate_id("story", story_id)?;
    Ok(get_paths().saves_dir().join(story_id))
}

fn slot_file(story_id: &str, slot: &str) -> Result<PathBuf, String> {
    validate_slot_name(slot)?;
    Ok(slot_dir(story_id)?.join(format!("{slot}.json")))
}

/// Parse a snapshot's listing metadata. Fails on missing/unknown
/// `save_version` — no partial restores of a format this build doesn't know.
fn extract_meta(slot: &str, snapshot: &Value, size_bytes: u64) -> Result<SaveSlotMeta, String> {
    let version = snapshot
        .get("save_version")
        .and_then(Value::as_str)
        .ok_or_else(|| "Save file has no save_version field".to_string())?;
    if version != SAVE_VERSION {
        return Err(format!(
            "Save version {version} is not supported by this build (expected {SAVE_VERSION})"
        ));
    }
    // The cast: slot-map ids sorted by slot name (stable label order), or the
    // lone selected character for a story with no CHARACTERS block.
    let mut character_ids: Vec<String> = snapshot
        .get("character_selections")
        .and_then(Value::as_object)
        .map(|map| {
            let mut pairs: Vec<(&String, &Value)> = map.iter().collect();
            pairs.sort_by_key(|(k, _)| k.as_str().to_string());
            pairs
                .into_iter()
                .filter_map(|(_, v)| v.as_str())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if let Some(primary) = snapshot
        .get("primary_character_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
    {
        if !character_ids.iter().any(|id| id == primary) {
            character_ids.push(primary.to_string());
        }
    }
    Ok(SaveSlotMeta {
        slot: slot.to_string(),
        character_ids,
        created_at: snapshot
            .get("created_at")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        playtime_seconds: snapshot
            .get("playtime_seconds")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        current_knot: snapshot
            .get("current_knot")
            .and_then(Value::as_str)
            .map(str::to_string),
        model_name: snapshot
            .pointer("/engine_info/model_name")
            .and_then(Value::as_str)
            .map(str::to_string),
        size_bytes,
        checkpoint_label: snapshot
            .get("checkpoint_label")
            .and_then(Value::as_str)
            .map(str::to_string),
        story_hash: snapshot
            .pointer("/versions/story_hash")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// Saves record the displayed image as `media.current_ref`, relative to the
/// user folder (`fs/stored_path.rs`), so a save still finds its picture after
/// the folder is moved. The frontend's `current_path` (an asset URL holding
/// the absolute path) stays beside it, unread by this build, so an older build
/// can still restore the save. Returns whether the snapshot changed.
fn add_media_ref(snapshot: &mut Value) -> bool {
    let Some(media) = snapshot.get_mut("media").and_then(Value::as_object_mut) else {
        return false;
    };
    let Some(file) = media.get("current_path").and_then(Value::as_str).and_then(asset_url_to_path)
    else {
        return false;
    };
    let stored = get_paths().store_content_path(&file);
    media.insert("current_ref".into(), Value::String(stored));
    true
}

/// On load: `media.current_resolved`, the real file to show (or null when it
/// isn't in this folder). From `current_ref`, or for saves written before it
/// from the path inside `current_path`, re-pointed at this folder if the save
/// predates a move. The frontend shows only this, never the stored URL.
fn add_media_resolved(snapshot: &mut Value) -> bool {
    let paths = get_paths();
    let Some(media) = snapshot.get_mut("media").and_then(Value::as_object_mut) else {
        return false;
    };
    let stored = match media.get("current_ref").and_then(Value::as_str) {
        Some(stored) => Some(stored.to_string()),
        None => media
            .get("current_path")
            .and_then(Value::as_str)
            .and_then(asset_url_to_path)
            .map(|p| p.to_string_lossy().into_owned()),
    };
    let resolved = stored
        .map(|s| crate::fs::stored_path::rebase(&s, &paths.content_root))
        .map(|s| paths.resolve_content_path(&s))
        .filter(|p| p.is_file());
    media.insert(
        "current_resolved".into(),
        resolved.map_or(Value::Null, |p| Value::String(p.display().to_string())),
    );
    true
}

/// The file behind a webview asset URL (`convertFileSrc` output:
/// `asset://localhost/<encoded>` on macOS/Linux, `http(s)://asset.localhost/
/// <encoded>` on Windows) or a plain absolute path. `None` for anything else.
/// The path may come from another OS (a save carried from a Mac to a PC):
/// `stored_path::rebase` finds the file in this folder.
fn asset_url_to_path(url: &str) -> Option<PathBuf> {
    let encoded = ["asset://localhost/", "http://asset.localhost/", "https://asset.localhost/"]
        .iter()
        .find_map(|prefix| url.strip_prefix(prefix));
    let path = match encoded {
        Some(encoded) => percent_decode(encoded)?,
        None => url.to_string(),
    };
    crate::fs::stored_path::is_absolute_anywhere(&path).then(|| PathBuf::from(path))
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Write a snapshot into a slot. Atomic: written to `{slot}.json.tmp`,
/// then renamed over the target — a crash mid-write can never corrupt an
/// existing save.
#[tauri::command]
pub async fn save_snapshot(
    app: AppHandle,
    story_id: String,
    slot: String,
    snapshot_json: String,
) -> Result<SaveSlotMeta, String> {
    let path = slot_file(&story_id, &slot)?;
    let mut snapshot: Value = serde_json::from_str(&snapshot_json)
        .map_err(|e| format!("Snapshot is not valid JSON: {e}"))?;
    let meta = extract_meta(&slot, &snapshot, snapshot_json.len() as u64)?;
    let snapshot_json = if add_media_ref(&mut snapshot) {
        serde_json::to_string(&snapshot).map_err(|e| format!("Failed to encode save: {e}"))?
    } else {
        snapshot_json
    };

    let dir = path.parent().expect("slot file always has a parent");
    std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create save dir: {e}"))?;

    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, snapshot_json.as_bytes())
        .map_err(|e| format!("Failed to write save file: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Failed to finalize save file: {e}")
    })?;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Safe,
            "save_system",
            format!("Saved {slot} ({story_id})"),
        )
        .with_details(json!({
            "path": path.display().to_string(),
            "slot": slot,
            "story_id": story_id,
            "characters": meta.character_ids,
            "size_bytes": meta.size_bytes,
            "current_knot": meta.current_knot,
        })),
    );
    let _ = app.emit(
        "save://written",
        json!({ "storyId": story_id, "slot": slot }),
    );

    Ok(meta)
}

/// Shared listing core for one story's save directory.
fn list_dir_saves(app: &AppHandle, story_id: &str) -> Vec<SaveSlotMeta> {
    let mut out = Vec::new();
    let Ok(dir) = slot_dir(story_id) else {
        return out;
    };
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(_) => return out, // no saves yet
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(slot) = name.strip_suffix(".json") else {
            continue; // .tmp leftovers, thumbnails, etc.
        };
        if validate_slot_name(slot).is_err() {
            continue;
        }
        let read = std::fs::read_to_string(&path)
            .map_err(|e| e.to_string())
            .and_then(|text| {
                serde_json::from_str::<Value>(&text)
                    .map_err(|e| e.to_string())
                    .and_then(|v| extract_meta(slot, &v, text.len() as u64))
            });
        match read {
            Ok(meta) => out.push(meta),
            Err(e) => {
                let _ = app.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::System,
                        Severity::Warning,
                        "save_system",
                        format!("Skipping unreadable save {slot}: {e}"),
                    )
                    .with_details(json!({ "path": path.display().to_string() })),
                );
            }
        }
    }
    out
}

/// List a story's save slots, newest first. Corrupt or unknown-version files
/// are skipped with a Transparency warning — one bad file must not hide the
/// healthy slots. Each row carries the cast that was in play, so the launcher
/// can label it; loading re-binds those characters.
#[tauri::command]
pub async fn list_saves(app: AppHandle, story_id: String) -> Result<Vec<SaveSlotMeta>, String> {
    let mut out = list_dir_saves(&app, &story_id);
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

/// One story's launcher progress row: play/completion counters from
/// `stats.yaml` plus the resumable autosave's metadata (None when no run is
/// in progress — the autosave is deleted at a clean END). `save_count` is
/// the number of save files of any kind (autosave, manual slots,
/// checkpoints) — it drives the detail screen's Continue button, so chapter
/// select stays reachable on a finished story whose autosave is gone.
#[derive(Debug, Clone, serde::Serialize)]
pub struct StoryProgressEntry {
    pub story_id: String,
    pub times_played: u64,
    pub times_completed: u64,
    pub last_played: Option<String>,
    pub autosave: Option<SaveSlotMeta>,
    pub save_count: usize,
}

/// Cross-story progress in one call: for every story folder, the stats.yaml
/// counters and the autosave meta. Powers the launcher's tri-state badges
/// (never played / in the middle / completed) and the Continue card (newest
/// autosave across stories). Corrupt saves are skipped with a Transparency
/// warning, like `list_saves`.
#[tauri::command]
pub async fn get_story_progress(app: AppHandle) -> Result<Vec<StoryProgressEntry>, String> {
    let paths = get_paths();
    let mut out = Vec::new();

    let entries = match std::fs::read_dir(&paths.stories) {
        Ok(entries) => entries,
        Err(_) => return Ok(out), // no stories dir yet
    };
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let Some(story_id) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if story_id.starts_with('.') {
            continue;
        }

        let stats = crate::story_stats::load(&crate::story_stats::stats_path_for(&story_id))
            .unwrap_or_default();

        // Cheap slot count (no payload parse): valid-named .json files only.
        let save_count = slot_dir(&story_id)
            .ok()
            .and_then(|dir| std::fs::read_dir(dir).ok())
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|e| {
                        e.path()
                            .file_name()
                            .and_then(|n| n.to_str())
                            .and_then(|n| n.strip_suffix(".json"))
                            .is_some_and(|slot| validate_slot_name(slot).is_ok())
                    })
                    .count()
            })
            .unwrap_or(0);

        let autosave = slot_file(&story_id, "autosave")
            .ok()
            .and_then(|path| std::fs::read_to_string(&path).ok())
            .and_then(|text| {
                let size = text.len() as u64;
                match serde_json::from_str::<Value>(&text)
                    .map_err(|e| e.to_string())
                    .and_then(|v| extract_meta("autosave", &v, size))
                {
                    Ok(meta) => Some(meta),
                    Err(e) => {
                        let _ = app.emit_transparency_log(
                            TransparencyLogEntry::new(
                                Category::System,
                                Severity::Warning,
                                "save_system",
                                format!("Skipping unreadable autosave for {story_id}: {e}"),
                            )
                            .with_details(json!({ "story_id": story_id })),
                        );
                        None
                    }
                }
            });

        out.push(StoryProgressEntry {
            story_id,
            times_played: stats.times_played,
            times_completed: stats.times_completed,
            last_played: stats.last_played,
            autosave,
            save_count,
        });
    }

    Ok(out)
}

/// Read a slot's full snapshot JSON (version-checked).
#[tauri::command]
pub async fn load_snapshot(
    app: AppHandle,
    story_id: String,
    slot: String,
) -> Result<String, String> {
    let path = slot_file(&story_id, &slot)?;
    let text = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read save {slot}: {e}"))?;
    let mut snapshot: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Save file {slot} is corrupt (not valid JSON): {e}"))?;
    let meta = extract_meta(&slot, &snapshot, text.len() as u64)?;
    let text = if add_media_resolved(&mut snapshot) {
        serde_json::to_string(&snapshot).map_err(|e| format!("Failed to decode save: {e}"))?
    } else {
        text
    };

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskRead,
            Severity::Safe,
            "save_system",
            format!("Loaded {slot} ({story_id})"),
        )
        .with_details(json!({
            "path": path.display().to_string(),
            "characters": meta.character_ids,
        })),
    );
    Ok(text)
}

/// Delete a manual save slot (or the autosave).
#[tauri::command]
pub async fn delete_save(app: AppHandle, story_id: String, slot: String) -> Result<(), String> {
    let path = slot_file(&story_id, &slot)?;
    std::fs::remove_file(&path).map_err(|e| format!("Failed to delete save {slot}: {e}"))?;
    // The pane colors this green by PATH EVIDENCE (its routine-save-slot
    // allowlist recognizes `saves/<story>/<slot>.json`), not by any claim
    // this command could attach — save-slot deletion is always intended
    // behavior (the user's ✕ on a slot row, or the end-of-story autosave
    // cleanup), and a slot is a bookmark, not primary data. Deletion of
    // anything else stays red; see transparencyStore.ts.
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Safe,
            "save_system",
            format!("Deleted save {slot} ({story_id})"),
        )
        .with_details(json!({ "path": path.display().to_string(), "disk_operation": "delete" })),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_urls_decode_to_files() {
        assert_eq!(
            asset_url_to_path("asset://localhost/%2FUsers%2Ftest%2Fa%20b.png"),
            Some(PathBuf::from("/Users/test/a b.png"))
        );
        assert_eq!(asset_url_to_path("/abs/x.png"), Some(PathBuf::from("/abs/x.png")));
        assert_eq!(asset_url_to_path("data:image/png;base64,AAAA"), None);
        assert_eq!(asset_url_to_path("asset://localhost/%ZZ"), None);
        if cfg!(windows) {
            assert_eq!(
                asset_url_to_path("http://asset.localhost/C%3A%5CAS%5Cx.png"),
                Some(PathBuf::from(r"C:\AS\x.png"))
            );
        }
    }

    #[test]
    fn saves_store_the_image_relative_and_heal_on_load() {
        // Dev builds root the user folder at the project, where README.md is.
        let readme = get_paths().content_root.join("README.md");
        let url = format!(
            "asset://localhost/{}",
            readme.display().to_string().replace('%', "%25").replace('/', "%2F")
        );
        let mut snap = json!({ "media": { "current_path": url, "persistent": false } });
        assert!(add_media_ref(&mut snap));
        assert_eq!(snap["media"]["current_ref"], "README.md");
        assert_eq!(snap["media"]["current_path"], url, "kept for older builds");

        assert!(add_media_resolved(&mut snap));
        assert_eq!(snap["media"]["current_resolved"], readme.display().to_string());

        // A save from before current_ref, written under an old folder location.
        let mut old = json!({ "media": {
            "current_path": "asset://localhost/%2FVolumes%2Fold%2FAgenticStory%2FREADME.md"
        }});
        assert!(add_media_resolved(&mut old));
        assert_eq!(old["media"]["current_resolved"], readme.display().to_string());

        // Gone everywhere: null, never the stale URL.
        let mut gone = json!({ "media": { "current_ref": "stories/nope/x.png" } });
        assert!(add_media_resolved(&mut gone));
        assert!(gone["media"]["current_resolved"].is_null());
    }

    #[test]
    fn slot_names_are_strictly_validated() {
        assert!(validate_slot_name("autosave").is_ok());
        assert!(validate_slot_name("pre_rewind").is_ok());
        assert!(validate_slot_name("slot_01").is_ok());
        assert!(validate_slot_name("slot_10").is_ok());

        assert!(validate_slot_name("checkpoint_chapter_3").is_ok());
        assert!(validate_slot_name("checkpoint_a").is_ok());
        assert!(validate_slot_name(&format!("checkpoint_{}", "a".repeat(40))).is_ok());

        assert!(validate_slot_name("slot_00").is_err());
        assert!(validate_slot_name("slot_11").is_err());
        assert!(validate_slot_name("slot_1").is_err());   // unpadded
        assert!(validate_slot_name("slot_012").is_err());
        assert!(validate_slot_name("../etc").is_err());
        assert!(validate_slot_name("").is_err());

        assert!(validate_slot_name("checkpoint_").is_err()); // empty slug
        assert!(validate_slot_name("checkpoint_Chapter").is_err()); // uppercase
        assert!(validate_slot_name("checkpoint_a/b").is_err());
        assert!(validate_slot_name("checkpoint_a.b").is_err());
        assert!(validate_slot_name("checkpoint_..").is_err());
        assert!(validate_slot_name(&format!("checkpoint_{}", "a".repeat(41))).is_err());
    }

    #[test]
    fn ids_cannot_escape_the_saves_root() {
        assert!(validate_id("story", "sarah_street_corner").is_ok());
        assert!(validate_id("story", "../../secrets").is_err());
        assert!(validate_id("story", "a/b").is_err());
        assert!(validate_id("story", "a\\b").is_err());
        assert!(validate_id("story", ".hidden").is_err());
        assert!(validate_id("story", "").is_err());
    }

    #[test]
    fn meta_extraction_checks_version_and_reads_fields() {
        let good = json!({
            "save_version": "1",
            "created_at": "2026-08-17T12:00:00Z",
            "playtime_seconds": 42.5,
            "current_knot": "library",
            "character_selections": { "guard": "briggs", "prisoner_a": "viktor_petrov" },
            "primary_character_id": "briggs",
            "engine_info": { "model_name": "gemma.gguf", "n_parallel": 7, "per_slot_ctx": 8192 },
        });
        let meta = extract_meta("slot_01", &good, 1234).expect("valid snapshot");
        assert_eq!(meta.slot, "slot_01");
        // Sorted by slot name: guard before prisoner_a. The primary is
        // already in the cast, so it isn't listed twice.
        assert_eq!(meta.character_ids, vec!["briggs", "viktor_petrov"]);
        assert_eq!(meta.current_knot.as_deref(), Some("library"));
        assert_eq!(meta.model_name.as_deref(), Some("gemma.gguf"));
        assert_eq!(meta.size_bytes, 1234);
        assert_eq!(meta.checkpoint_label, None);

        // Checkpoint slots carry their authored label.
        let checkpoint = json!({
            "save_version": "1",
            "primary_character_id": "esmeralda",
            "checkpoint_label": "Chapter 3",
        });
        let meta = extract_meta("checkpoint_chapter_3", &checkpoint, 10).expect("valid");
        assert_eq!(meta.checkpoint_label.as_deref(), Some("Chapter 3"));

        // No CHARACTERS block (single-character story): the cast is the one
        // selected character, carried by primary_character_id.
        let single = json!({ "save_version": "1", "primary_character_id": "esmeralda" });
        let meta = extract_meta("autosave", &single, 10).expect("valid");
        assert_eq!(meta.character_ids, vec!["esmeralda"]);

        // Castless story (no CHARACTERS block, no launcher selection).
        let none = json!({ "save_version": "1", "primary_character_id": Value::Null });
        let meta = extract_meta("autosave", &none, 10).expect("valid");
        assert!(meta.character_ids.is_empty());

        let future = json!({ "save_version": "99" });
        assert!(extract_meta("slot_01", &future, 0).is_err());
        let missing = json!({ "created_at": "x" });
        assert!(extract_meta("slot_01", &missing, 0).is_err());
    }

    /// Save provenance (2026-10-11) is an additive optional block: a snapshot
    /// carrying it is still `save_version` "1", lists normally, and surfaces
    /// the story hash for the slot list's "story updated" marker; one without
    /// it (every older save) lists exactly as before.
    #[test]
    fn versions_block_is_additive_and_surfaces_story_hash() {
        let with_versions = json!({
            "save_version": "1",
            "primary_character_id": "esmeralda",
            "versions": {
                "app": "0.1.0",
                "inkjs": "2.3.2",
                "ink_save_state": 10,
                "story_schema": "1.7",
                "effective_schema": "1.7",
                "max_supported_schema": "1.7",
                "story_version": "3",
                "story_hash": "blake3:abc",
                "future_key": { "kept": true },
            },
        });
        let meta = extract_meta("autosave", &with_versions, 10).expect("valid");
        assert_eq!(meta.story_hash.as_deref(), Some("blake3:abc"));

        let without = json!({ "save_version": "1", "primary_character_id": "esmeralda" });
        let meta = extract_meta("autosave", &without, 10).expect("valid");
        assert_eq!(meta.story_hash, None);
    }

    /// The byte-frozen golden v1 autosave (written before save provenance)
    /// still lists through the real meta extractor, with no story hash.
    #[test]
    fn golden_v1_autosave_lists_without_versions() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests-fixtures/player_data/v1/userdata/saves/fixture_story/autosave.json");
        let text = std::fs::read_to_string(&path).expect("golden v1 autosave");
        let value: Value = serde_json::from_str(&text).unwrap();
        let meta = extract_meta("autosave", &value, text.len() as u64).expect("v1 lists");
        assert_eq!(meta.current_knot.as_deref(), Some("lighthouse"));
        assert_eq!(meta.character_ids, vec!["fixture_character"]);
        assert_eq!(meta.story_hash, None);
    }
}
