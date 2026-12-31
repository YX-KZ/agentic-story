//! Character library lifecycle commands (character library phase 5).
//!
//! Promotion copies a story-owned character folder into the player's
//! library (`characters/`); Reset deletes a character's Memories &
//! Experiences (`memories/memory.mv2` + index + embeddings,
//! `memories/state.yml`) without touching the Soul (the TOML + media);
//! Delete removes a LIBRARY character folder
//! entirely. Reset/Delete target the exact copy the user clicked, so they
//! take explicit scope and never use the win-order resolver
//! (`resolve_character_dir`).
//!
//! Every operation is Transparency-logged (Rule 5) and emits
//! `character_library_changed` so the launcher refreshes its rosters.

use std::fs::OpenOptions;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter, State};

use crate::commands::memory_commands::MemoryState;
use crate::fs::{get_paths, validate_path_component, walk_files};
use crate::memory::lock::FileLock;
use crate::modules::character_files::{adopt_legacy_memory_files_in, memory_path};
use crate::modules::{
    materialize_inline_character, strip_generated_marker, InlineSlotInput, MaterializeOutcome,
    MaterializeReport,
};
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};

/// Result of a promotion attempt. `conflict` means the destination id
/// already exists in the library — NOTHING was written; the frontend offers
/// a rename (re-invoke with `new_id`) or, behind a typed confirmation, a
/// replace (re-invoke with `replace`), which moves the existing library
/// folder to `characters/.replaced/` first (`replaced_backup`).
#[derive(Debug, Clone, serde::Serialize)]
pub struct PromoteResult {
    pub status: String, // "ok" | "conflict"
    pub promoted_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub existing_path: Option<String>,
    pub files_copied: usize,
    /// Where the previous library copy went when `replace` was used.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaced_backup: Option<String>,
}

/// Hidden folder under `characters/` that holds replaced library copies.
/// `scan_characters` skips dot-folders, so nothing here is ever a roster
/// entry; the app never deletes anything in it (it is
/// a backup rename, not a delete).
pub const REPLACED_DIR: &str = ".replaced";

/// Move an existing library character folder aside into `.replaced/`
/// before a replace-promotion overwrites its id. Returns the backup path.
fn back_up_library_character(characters_root: &Path, id: &str) -> Result<PathBuf, String> {
    let backups = characters_root.join(REPLACED_DIR);
    std::fs::create_dir_all(&backups)
        .map_err(|e| format!("Cannot create {}: {e}", backups.display()))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut backup = backups.join(format!("{id}-{stamp}"));
    let mut n = 1;
    while backup.exists() {
        backup = backups.join(format!("{id}-{stamp}-{n}"));
        n += 1;
    }
    std::fs::rename(characters_root.join(id), &backup)
        .map_err(|e| format!("Cannot move the existing {id} aside: {e}"))?;
    Ok(backup)
}

/// Error out (with a player-facing message) when a character's `.mv2` is
/// exclusively locked by an open memory session — copying or deleting a
/// live store risks torn data. Missing file = nothing to guard.
fn ensure_mv2_not_busy(mv2_path: &Path) -> Result<(), String> {
    if mv2_is_busy(mv2_path)? {
        return Err(
            "This character's memory is in use — close the story session first.".to_string(),
        );
    }
    Ok(())
}

/// Whether an open memory session holds this `.mv2`. Missing file = no.
pub(crate) fn mv2_is_busy(mv2_path: &Path) -> Result<bool, String> {
    if !mv2_path.exists() {
        return Ok(false);
    }
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(mv2_path)
        .map_err(|e| format!("Cannot open {}: {e}", mv2_path.display()))?;
    match FileLock::try_acquire(&file, mv2_path) {
        Ok(Some(_guard)) => Ok(false), // guard drops immediately — we only probed
        Ok(None) => Ok(true),
        Err(e) => Err(format!("Lock probe failed for {}: {e}", mv2_path.display())),
    }
}

/// Canonicalize BOTH sides of a containment check (a canonical path compared
/// against a non-canonical root breaks on Windows `\\?\` prefixes).
fn ensure_under(root: &Path, target: &Path, what: &str) -> Result<(), String> {
    let canon_root = root
        .canonicalize()
        .map_err(|e| format!("Cannot resolve {}: {e}", root.display()))?;
    let canon_target = target
        .canonicalize()
        .map_err(|e| format!("Cannot resolve {}: {e}", target.display()))?;
    if !canon_target.starts_with(&canon_root) {
        return Err(format!("{what} escapes its allowed root"));
    }
    Ok(())
}

/// Map a walk-relative path from the source character folder onto the
/// promoted folder. Only a folder-named Soul at the ROOT (`{old}.toml`) is
/// renamed when the id changes, so it keeps matching its folder. Everything
/// else copies unchanged: images, sidecars, outfits, `lora/`,
/// `image_vectors.bin`, a `character.toml`, and `memories/` (fixed names —
/// `modules/character_files.rs`).
fn promoted_relative(relative: &str, old_id: &str, new_id: &str) -> String {
    if old_id != new_id && relative == format!("{old_id}.toml") {
        return format!("{new_id}.toml");
    }
    relative.to_string()
}

/// The `#:schema` first line a library TOML uses (`characters/{id}/x.toml`).
const SCHEMA_DIRECTIVE_LIBRARY: &str = "#:schema ../character.schema.json";

/// A story-cast Soul points its `#:schema` line four levels up
/// (`stories/{s}/characters/{id}/`). Copied into the library, that path
/// resolves nowhere, so the promoted copy gets the library depth. Only a
/// first line that is a `#:schema` directive naming `character.schema.json`
/// is rewritten; anything else is left byte-identical.
fn rebase_schema_directive(content: &str) -> Option<String> {
    let (first, rest) = match content.split_once('\n') {
        Some((first, rest)) => (first, Some(rest)),
        None => (content, None),
    };
    let first_trimmed = first.trim_end_matches('\r');
    if !first_trimmed.starts_with("#:schema ")
        || !first_trimmed.ends_with("character.schema.json")
        || first_trimmed == SCHEMA_DIRECTIVE_LIBRARY
    {
        return None;
    }
    let eol = if first.ends_with('\r') { "\r" } else { "" };
    Some(match rest {
        Some(rest) => format!("{SCHEMA_DIRECTIVE_LIBRARY}{eol}\n{rest}"),
        None => SCHEMA_DIRECTIVE_LIBRARY.to_string(),
    })
}

/// Synchronous promotion core — everything but the Transparency/event
/// plumbing, taking paths explicitly so tempdir tests exercise the real
/// logic. Returns a typed conflict (zero writes) when the destination id
/// already exists, unless `replace` is set: then the existing library
/// folder is moved to `characters/.replaced/` and the copy proceeds.
pub(crate) fn promote_core(
    paths: &crate::fs::AppPaths,
    story_id: &str,
    character_id: &str,
    new_id: Option<&str>,
    replace: bool,
) -> Result<(PromoteResult, PathBuf, PathBuf), String> {
    validate_path_component("story", story_id)?;
    validate_path_component("character", character_id)?;
    let dest_id = new_id.unwrap_or(character_id).to_string();
    validate_path_component("character", &dest_id)?;

    let src = paths
        .stories
        .join(story_id)
        .join("characters")
        .join(character_id);
    if !src.is_dir() {
        return Err(format!(
            "No story-owned character {character_id} in {story_id}"
        ));
    }
    ensure_under(&paths.stories, &src, "Promotion source")?;

    // A live session holds a .mv2 exclusively — copying or moving it
    // mid-write risks a torn store. Probe BOTH sides before any write.
    ensure_mv2_not_busy(&memory_path(&src))?;

    let dest = paths.characters.join(&dest_id);
    let mut replaced_backup = None;
    if dest.exists() {
        if !replace {
            return Ok((
                PromoteResult {
                    status: "conflict".to_string(),
                    promoted_id: dest_id,
                    existing_path: Some(dest.display().to_string()),
                    files_copied: 0,
                    replaced_backup: None,
                },
                src,
                dest,
            ));
        }
        ensure_mv2_not_busy(&memory_path(&dest))?;
        ensure_under(&paths.characters, &dest, "Replace target")?;
        replaced_backup = Some(back_up_library_character(&paths.characters, &dest_id)?);
    }

    let files = walk_files(&src);
    let mut copied = 0usize;
    for file in &files {
        let rel = promoted_relative(&file.relative, character_id, &dest_id);
        let out = dest.join(&rel);
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
        }
        std::fs::copy(&file.path, &out)
            .map_err(|e| format!("Cannot copy {}: {e}", file.path.display()))?;
        copied += 1;
    }
    // Empty character folder (Soul-less) still promotes as a folder.
    if files.is_empty() {
        std::fs::create_dir_all(&dest)
            .map_err(|e| format!("Cannot create {}: {e}", dest.display()))?;
    }

    // Rename path: rewrite the copied state file's inner character_id (the
    // file name is fixed; the field is informational but kept truthful).
    // `CharacterState::load` forces the id to match the folder.
    if dest_id != character_id && crate::modules::CharacterState::sidecar_path(&dest).exists() {
        let state = crate::modules::CharacterState::load(&dest, &dest_id)?;
        state.save(&dest)?;
    }

    // Where this copy came from — the launcher shows "From: <story>". Its own
    // file in memories/, so a stats Reset keeps it.
    let story_title = crate::modules::load_story(&paths.stories.join(story_id))
        .ok()
        .and_then(|s| s.metadata.title)
        .filter(|t| !t.trim().is_empty());
    crate::modules::character_files::write_origin(
        &dest,
        &crate::modules::character_files::CharacterOrigin {
            kind: "promoted".to_string(),
            story: story_id.to_string(),
            story_title,
            from: character_id.to_string(),
            at: chrono::Utc::now().to_rfc3339(),
        },
    )?;

    // The library copy is the player's Soul. A Soul the app generated from
    // the story's CHARACTERS block carries a marker so it can be regenerated
    // in place — the library copy is never regenerated, so the marker comes
    // off. A story-cast `#:schema` line gets the library depth.
    for soul in [dest.join(format!("{dest_id}.toml")), dest.join("character.toml")] {
        let Ok(content) = std::fs::read_to_string(&soul) else { continue };
        let stripped = strip_generated_marker(&content);
        let base = stripped.as_deref().unwrap_or(&content);
        let rebased = rebase_schema_directive(base);
        if stripped.is_some() || rebased.is_some() {
            let out = rebased.as_deref().unwrap_or(base);
            crate::fs::write_atomic_str(&soul, out)
                .map_err(|e| format!("Cannot write {}: {e}", soul.display()))?;
        }
    }

    Ok((
        PromoteResult {
            status: "ok".to_string(),
            promoted_id: dest_id,
            existing_path: None,
            files_copied: copied,
            replaced_backup: replaced_backup.map(|p| p.display().to_string()),
        },
        src,
        dest,
    ))
}

/// Copy a story-owned character into the player's library ("Add to My
/// Characters"). Never overwrites by default: an existing `characters/{id}`
/// returns a typed conflict with zero writes; the frontend then offers a
/// rename, or — behind a typed confirmation — `replace`, which moves the
/// existing folder to `characters/.replaced/{id}-<unix-seconds>/` (never
/// deleted) before copying. The Soul (TOML) is copied byte-identical except
/// for the generated-marker line of a block-generated Soul, which is
/// stripped (the library copy is the player's and is never regenerated),
/// and a story-cast `#:schema` line, which gets the library depth. On
/// rename, a folder-named `{old}.toml` becomes `{new}.toml` and the state
/// file's inner `character_id` is rewritten; `memories/` copies as-is.
#[tauri::command]
pub async fn promote_story_character(
    app: AppHandle,
    state: State<'_, MemoryState>,
    story_id: String,
    character_id: String,
    new_id: Option<String>,
    replace: Option<bool>,
) -> Result<PromoteResult, String> {
    let replace = replace.unwrap_or(false);
    let dest_id_hint = new_id.clone().unwrap_or_else(|| character_id.clone());
    if replace {
        // Cached embeddings of the store being moved aside must not survive
        // under the same path.
        validate_path_component("character", &dest_id_hint)?;
        let mv2 = memory_path(&get_paths().characters.join(&dest_id_hint));
        let mut caches = state.embedding_caches.lock().await;
        caches.remove(&mv2.to_string_lossy().to_string());
    }

    // A source folder still holding root-level memory files is adopted
    // first, so the copy carries the one layout.
    validate_path_component("story", &story_id)?;
    validate_path_component("character", &character_id)?;
    adopt_legacy_memory_files_in(
        &app,
        &[get_paths().stories.join(&story_id).join("characters").join(&character_id)],
    );

    let (result, src, dest) = tokio::task::spawn_blocking({
        let story_id = story_id.clone();
        let character_id = character_id.clone();
        move || promote_core(get_paths(), &story_id, &character_id, new_id.as_deref(), replace)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    if result.status == "conflict" {
        return Ok(result);
    }
    let dest_id = result.promoted_id.clone();
    let files_copied = result.files_copied;

    let (severity, verb) = match &result.replaced_backup {
        Some(_) => (Severity::Warning, "Replaced"),
        None => (Severity::Info, "Promoted"),
    };
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            severity,
            "character_library",
            format!(
                "{verb} {character_id} from {story_id} to My Characters as {dest_id} ({files_copied} files)"
            ),
        )
        .with_details(serde_json::json!({
            "story_id": story_id,
            "character_id": character_id,
            "promoted_id": dest_id,
            "source": src.display().to_string(),
            "destination": dest.display().to_string(),
            "files_copied": files_copied,
            "replaced_backup": result.replaced_backup,
            "disk_operation": if result.replaced_backup.is_some() { "backup" } else { "write" },
        })),
    );
    let _ = app.emit("character_library_changed", &dest_id);

    Ok(result)
}

/// Synchronous core of `ensure_story_cast`: render every inline slot of one
/// story into its story-owned folder (see `materialize_inline_character` for
/// the write rules). Idempotent — a second call reports every slot untouched.
pub(crate) fn ensure_story_cast_core(
    paths: &crate::fs::AppPaths,
    story_id: &str,
    slots: &[InlineSlotInput],
) -> Result<Vec<MaterializeReport>, String> {
    validate_path_component("story", story_id)?;
    let story_dir = paths.stories.join(story_id);
    if !story_dir.is_dir() {
        return Err(format!("Story not found: {story_id}"));
    }
    ensure_under(&paths.stories, &story_dir, "Story")?;
    slots
        .iter()
        .map(|slot| materialize_inline_character(&story_dir, slot))
        .collect()
}

/// Make the story's CHARACTERS-block cast real on disk: each inline slot
/// (no `default:`, has `personality:`/`description:`) gets
/// `stories/{story}/characters/{slot}/{slot}.toml`, generated from the block
/// and regenerated when the block changes. From then on the slot is an
/// ordinary story-owned character. Called by the launcher on story select and
/// by the player at story load; only actual writes are Transparency-logged.
#[tauri::command]
pub async fn ensure_story_cast(
    app: AppHandle,
    story_id: String,
    slots: Vec<InlineSlotInput>,
) -> Result<Vec<MaterializeReport>, String> {
    let reports = tokio::task::spawn_blocking({
        let story_id = story_id.clone();
        move || ensure_story_cast_core(get_paths(), &story_id, &slots)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    let mut wrote = false;
    for report in &reports {
        let verb = match report.outcome {
            MaterializeOutcome::Created => "Generated",
            MaterializeOutcome::Regenerated => "Regenerated",
            MaterializeOutcome::UntouchedAuthored | MaterializeOutcome::UntouchedUpToDate => {
                continue
            }
        };
        wrote = true;
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(
                Category::DiskWrite,
                Severity::Safe,
                "character_library",
                format!(
                    "{verb} the story-cast Soul for {} in {story_id} from the CHARACTERS block",
                    report.slot
                ),
            )
            .with_details(serde_json::json!({
                "story_id": story_id,
                "slot": report.slot,
                "path": report.path,
                "outcome": report.outcome,
                "disk_operation": "write",
            })),
        );
    }
    if wrote {
        let _ = app.emit("character_library_changed", &story_id);
    }

    Ok(reports)
}

/// Synchronous reset core: deletes the checked classes of Memories &
/// Experiences inside one specific character folder. Includes the `.mv2`
/// busy guard. Returns (count, removed paths).
pub(crate) fn reset_files(
    char_dir: &Path,
    reset_memories: bool,
    reset_stats: bool,
) -> Result<(usize, Vec<String>), String> {
    let mv2 = memory_path(char_dir);
    let mut removed = 0usize;
    let mut removed_files: Vec<String> = Vec::new();

    if reset_memories {
        ensure_mv2_not_busy(&mv2)?;
        let embeddings = crate::memory::search::semantic::sidecar_path(&mv2);
        let index = crate::memory::index_snapshot::snapshot_path(&mv2);
        for path in [mv2.clone(), embeddings, index] {
            if path.exists() {
                std::fs::remove_file(&path)
                    .map_err(|e| format!("Cannot delete {}: {e}", path.display()))?;
                removed_files.push(path.display().to_string());
                removed += 1;
            }
        }
    }

    if reset_stats {
        let state_file = crate::modules::CharacterState::sidecar_path(char_dir);
        if state_file.exists() {
            std::fs::remove_file(&state_file)
                .map_err(|e| format!("Cannot delete {}: {e}", state_file.display()))?;
            removed_files.push(state_file.display().to_string());
            removed += 1;
        }
    }

    Ok((removed, removed_files))
}

/// Delete a character's Memories & Experiences — the exact copy the user
/// clicked (`story_id: Some` = that story's cast member, `None` = the
/// library copy). `reset_memories` removes `memories/memory.mv2` + its
/// index and embeddings sidecar; `reset_stats` removes `memories/state.yml`.
/// Recovery copies in `memories/` and the Soul are untouched.
/// Returns how many files were removed.
#[tauri::command]
pub async fn reset_character_data(
    app: AppHandle,
    state: State<'_, MemoryState>,
    character_id: String,
    story_id: Option<String>,
    reset_memories: bool,
    reset_stats: bool,
) -> Result<usize, String> {
    let paths = get_paths();
    validate_path_component("character", &character_id)?;
    let char_dir = match &story_id {
        Some(sid) => {
            validate_path_component("story", sid)?;
            paths.stories.join(sid).join("characters").join(&character_id)
        }
        None => paths.characters.join(&character_id),
    };
    if !char_dir.is_dir() {
        return Err(format!("Character not found: {character_id}"));
    }
    ensure_under(&paths.content_root, &char_dir, "Reset target")?;
    // Old-style root files are adopted first, so Reset finds them.
    adopt_legacy_memory_files_in(&app, std::slice::from_ref(&char_dir));

    // Stale cached embeddings must not survive a memory wipe.
    if reset_memories {
        let mv2 = memory_path(&char_dir);
        let mut caches = state.embedding_caches.lock().await;
        caches.remove(&mv2.to_string_lossy().to_string());
    }

    let (removed, removed_files) = reset_files(&char_dir, reset_memories, reset_stats)?;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Info,
            "character_library",
            format!("Reset {character_id}: removed {removed} file(s)"),
        )
        .with_details(serde_json::json!({
            "character_id": character_id,
            "story_id": story_id,
            "reset_memories": reset_memories,
            "reset_stats": reset_stats,
            "removed": removed_files,
            "disk_operation": if removed > 0 { "delete" } else { "read" },
        })),
    );
    let _ = app.emit("character_library_changed", &character_id);

    Ok(removed)
}

/// Permanently delete a LIBRARY character — Soul, media, and Memories &
/// Experiences together. Library-only by construction (no story scope
/// parameter); the frontend gates this behind a typed confirmation.
#[tauri::command]
pub async fn delete_library_character(
    app: AppHandle,
    state: State<'_, MemoryState>,
    character_id: String,
) -> Result<(), String> {
    let paths = get_paths();
    validate_path_component("character", &character_id)?;
    let char_dir = paths.characters.join(&character_id);
    if !char_dir.is_dir() {
        return Err(format!("Character not found: {character_id}"));
    }
    ensure_under(&paths.characters, &char_dir, "Delete target")?;

    let mv2 = memory_path(&char_dir);
    ensure_mv2_not_busy(&mv2)?;
    // A not-yet-adopted root store can be live too.
    ensure_mv2_not_busy(&char_dir.join(format!("{character_id}.mv2")))?;
    {
        let mut caches = state.embedding_caches.lock().await;
        caches.remove(&mv2.to_string_lossy().to_string());
    }

    let dir_clone = char_dir.clone();
    tokio::task::spawn_blocking(move || {
        std::fs::remove_dir_all(&dir_clone)
            .map_err(|e| format!("Cannot delete {}: {e}", dir_clone.display()))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Warning,
            "character_library",
            format!("Deleted library character {character_id} (folder removed)"),
        )
        .with_details(serde_json::json!({
            "character_id": character_id,
            "path": char_dir.display().to_string(),
            "disk_operation": "delete",
        })),
    );
    let _ = app.emit("character_library_changed", &character_id);

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_paths(root: &Path) -> crate::fs::AppPaths {
        crate::fs::AppPaths {
            content_root: root.to_path_buf(),
            characters: root.join("characters"),
            stories: root.join("stories"),
            models: root.join("models"),
            userdata: root.join("userdata"),
            is_dev: true,
            is_portable: false,
            default_root: root.to_path_buf(),
            is_redirected: false,
        }
    }

    /// Build a full story-owned character folder: Soul, state, mv2 +
    /// embeddings, image + sidecar, outfit subfolder, lora/, image vectors.
    fn seed_story_character(paths: &crate::fs::AppPaths, story: &str, id: &str) -> PathBuf {
        let dir = paths.stories.join(story).join("characters").join(id);
        std::fs::create_dir_all(dir.join("outfit/01")).unwrap();
        std::fs::create_dir_all(dir.join("lora")).unwrap();
        std::fs::create_dir_all(&paths.characters).unwrap();
        std::fs::write(dir.join(format!("{id}.toml")), "name = \"Vale\"\npersonality = \"x\"\n").unwrap();
        let state = crate::modules::CharacterState::new(id);
        state.save(&dir).unwrap();
        std::fs::write(dir.join("memories/memory.mv2"), b"mv2-bytes").unwrap();
        std::fs::write(dir.join("memories/memory.mv2.embeddings.bin"), b"emb").unwrap();
        std::fs::write(dir.join("portrait.png"), b"png").unwrap();
        std::fs::write(dir.join("portrait.txt"), "a portrait").unwrap();
        std::fs::write(dir.join("outfit/01/front.png"), b"png").unwrap();
        std::fs::write(dir.join("lora/train_001.png"), b"png").unwrap();
        std::fs::write(dir.join("image_vectors.bin"), b"idx").unwrap();
        dir
    }

    #[test]
    fn promote_copies_the_full_tree() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        seed_story_character(&paths, "prison", "vale");

        let (result, _src, dest) = promote_core(&paths, "prison", "vale", None, false).unwrap();
        assert_eq!(result.status, "ok");
        assert_eq!(result.promoted_id, "vale");
        assert!(result.replaced_backup.is_none());
        // Every class of file travels: Soul, state, mv2+embeddings, media +
        // sidecar, outfit subfolder, lora/, image vectors.
        for rel in [
            "vale.toml",
            "memories/state.yml",
            "memories/memory.mv2",
            "memories/memory.mv2.embeddings.bin",
            "portrait.png",
            "portrait.txt",
            "outfit/01/front.png",
            "lora/train_001.png",
            "image_vectors.bin",
        ] {
            assert!(dest.join(rel).is_file(), "missing {rel}");
        }
        assert_eq!(result.files_copied, 9);
        // Soul byte-identical.
        assert_eq!(
            std::fs::read(dest.join("vale.toml")).unwrap(),
            std::fs::read(paths.stories.join("prison/characters/vale/vale.toml")).unwrap()
        );
    }

    #[test]
    fn promote_conflict_is_typed_and_side_effect_free() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        seed_story_character(&paths, "prison", "vale");
        // An existing library copy with its own content.
        let existing = paths.characters.join("vale");
        std::fs::create_dir_all(&existing).unwrap();
        std::fs::write(existing.join("vale.toml"), "name = \"My Vale\"\n").unwrap();

        let (result, _src, _dest) = promote_core(&paths, "prison", "vale", None, false).unwrap();
        assert_eq!(result.status, "conflict");
        assert_eq!(result.files_copied, 0);
        assert!(result.existing_path.is_some());
        // NOTHING was written — the existing copy is untouched.
        assert_eq!(
            std::fs::read_to_string(existing.join("vale.toml")).unwrap(),
            "name = \"My Vale\"\n"
        );
        assert!(!existing.join("portrait.png").exists());
        assert!(!paths.characters.join(REPLACED_DIR).exists());
    }

    #[test]
    fn promote_replace_backs_up_the_library_copy_then_copies() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        seed_story_character(&paths, "prison", "vale");
        // A two-year-old library vale with memories.
        let existing = paths.characters.join("vale");
        std::fs::create_dir_all(&existing).unwrap();
        std::fs::write(existing.join("vale.toml"), "name = \"My Vale\"\n").unwrap();
        std::fs::create_dir_all(existing.join("memories")).unwrap();
        std::fs::write(existing.join("memories/memory.mv2"), b"old-memories").unwrap();

        let (result, _src, dest) = promote_core(&paths, "prison", "vale", None, true).unwrap();
        assert_eq!(result.status, "ok");
        let backup = PathBuf::from(result.replaced_backup.clone().expect("backup path"));
        // The old folder moved — never deleted — into the hidden .replaced/.
        assert!(backup.starts_with(paths.characters.join(REPLACED_DIR)));
        assert_eq!(std::fs::read_to_string(backup.join("vale.toml")).unwrap(), "name = \"My Vale\"\n");
        assert_eq!(std::fs::read(backup.join("memories/memory.mv2")).unwrap(), b"old-memories");
        // The library id now holds the story's copy.
        assert_eq!(
            std::fs::read(dest.join("vale.toml")).unwrap(),
            std::fs::read(paths.stories.join("prison/characters/vale/vale.toml")).unwrap()
        );
        assert_eq!(std::fs::read(dest.join("memories/memory.mv2")).unwrap(), b"mv2-bytes");
        // The roster never lists the backup.
        let ids: Vec<String> = crate::modules::scan_characters(&paths.characters)
            .expect("scan")
            .into_iter()
            .map(|c| c.id)
            .collect();
        assert_eq!(ids, vec!["vale".to_string()]);
    }

    #[test]
    fn promote_replace_refuses_while_the_library_store_is_busy() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        seed_story_character(&paths, "prison", "vale");
        let existing = paths.characters.join("vale");
        std::fs::create_dir_all(&existing).unwrap();
        std::fs::write(existing.join("vale.toml"), "name = \"My Vale\"\n").unwrap();
        std::fs::create_dir_all(existing.join("memories")).unwrap();
        std::fs::write(existing.join("memories/memory.mv2"), b"old-memories").unwrap();
        let (_file, _guard) =
            FileLock::open_and_lock(&existing.join("memories/memory.mv2")).unwrap();

        let err = promote_core(&paths, "prison", "vale", None, true).unwrap_err();
        assert!(err.contains("close the story session"), "got: {err}");
        assert!(existing.join("vale.toml").is_file());
        assert!(!paths.characters.join(REPLACED_DIR).exists());
    }

    #[test]
    fn promote_rename_renames_the_soul_and_keeps_memories() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        seed_story_character(&paths, "prison", "vale");
        std::fs::create_dir_all(paths.characters.join("vale")).unwrap(); // collision

        let (result, _src, dest) =
            promote_core(&paths, "prison", "vale", Some("vale_2"), false).unwrap();
        assert_eq!(result.status, "ok");
        assert_eq!(result.promoted_id, "vale_2");
        assert!(dest.join("vale_2.toml").is_file());
        assert!(!dest.join("vale.toml").exists());
        // Memories keep their fixed names under the new folder.
        assert_eq!(std::fs::read(dest.join("memories/memory.mv2")).unwrap(), b"mv2-bytes");
        assert!(dest.join("memories/memory.mv2.embeddings.bin").is_file());
        // The informational inner character_id was rewritten.
        let state = crate::modules::CharacterState::load(&dest, "vale_2").unwrap();
        assert_eq!(state.character_id, "vale_2");
        let yaml = std::fs::read_to_string(dest.join("memories/state.yml")).unwrap();
        assert!(yaml.contains("vale_2"), "inner id not rewritten: {yaml}");
    }

    #[test]
    fn promote_records_where_the_copy_came_from_and_reset_keeps_it() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        seed_story_character(&paths, "prison", "vale");
        std::fs::create_dir_all(paths.characters.join("vale")).unwrap(); // collision

        let (_result, _src, dest) =
            promote_core(&paths, "prison", "vale", Some("vale_2"), false).unwrap();
        let origin = crate::modules::character_files::read_origin(&dest).expect("origin written");
        assert_eq!(origin.kind, "promoted");
        assert_eq!(origin.story, "prison");
        assert_eq!(origin.from, "vale");
        // The roster carries it.
        let entry = crate::modules::scan_characters(&paths.characters)
            .unwrap()
            .into_iter()
            .find(|c| c.id == "vale_2")
            .unwrap();
        assert_eq!(entry.origin.unwrap().story, "prison");
        // A full Reset keeps the label: it is not Memories & Experiences.
        reset_files(&dest, true, true).unwrap();
        assert!(crate::modules::character_files::read_origin(&dest).is_some());
    }

    #[test]
    fn promote_adopts_a_legacy_source_after_the_sweep() {
        // A story folder that still has root-level files is adopted by the
        // command's sweep before promote_core runs; promote_core itself
        // copies whatever layout it finds.
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        let dir = paths.stories.join("prison/characters/vale");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&paths.characters).unwrap();
        std::fs::write(dir.join("vale.toml"), "name = \"Vale\"\npersonality = \"x\"\n").unwrap();
        std::fs::write(dir.join("vale.mv2"), b"legacy").unwrap();
        crate::modules::character_files::adopt_legacy_memory_files(&dir).unwrap();

        let (_result, _src, dest) = promote_core(&paths, "prison", "vale", None, false).unwrap();
        assert_eq!(std::fs::read(dest.join("memories/memory.mv2")).unwrap(), b"legacy");
        assert!(!dest.join("vale.mv2").exists());
    }

    #[test]
    fn promote_rebases_a_story_cast_schema_line() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        let dir = paths.stories.join("hunter/characters/sarah_baker_hunter");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&paths.characters).unwrap();
        std::fs::write(
            dir.join("character.toml"),
            "#:schema ../../../../characters/character.schema.json\nname = \"Sarah Baker\"\npersonality = \"x\"\n",
        )
        .unwrap();

        let (_result, _src, dest) =
            promote_core(&paths, "hunter", "sarah_baker_hunter", None, false).unwrap();
        assert_eq!(
            std::fs::read_to_string(dest.join("character.toml")).unwrap(),
            "#:schema ../character.schema.json\nname = \"Sarah Baker\"\npersonality = \"x\"\n"
        );
    }

    #[test]
    fn rebase_schema_directive_only_touches_a_schema_first_line() {
        assert_eq!(
            rebase_schema_directive("#:schema ../../../../characters/character.schema.json\r\nname = \"A\"\n")
                .as_deref(),
            Some("#:schema ../character.schema.json\r\nname = \"A\"\n")
        );
        assert_eq!(rebase_schema_directive("#:schema ../character.schema.json\nx = 1\n"), None);
        assert_eq!(rebase_schema_directive("name = \"A\"\n"), None);
        assert_eq!(rebase_schema_directive("#:schema https://example.com/other.json\n"), None);
    }

    #[test]
    fn promote_rejects_traversal_ids() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        seed_story_character(&paths, "prison", "vale");
        assert!(promote_core(&paths, "../prison", "vale", None, false).is_err());
        assert!(promote_core(&paths, "prison", "../vale", None, false).is_err());
        assert!(promote_core(&paths, "prison", "vale", Some("../evil"), false).is_err());
    }

    #[test]
    fn promote_busy_mv2_errors_cleanly() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        let dir = seed_story_character(&paths, "prison", "vale");

        // Hold the exclusive lock like an open memory session would.
        let (_file, _guard) = FileLock::open_and_lock(&dir.join("memories/memory.mv2")).unwrap();
        let err = promote_core(&paths, "prison", "vale", None, false).unwrap_err();
        assert!(err.contains("close the story session"), "got: {err}");
        assert!(!paths.characters.join("vale").exists());
    }

    #[test]
    fn reset_deletes_exactly_the_checked_classes() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        let dir = seed_story_character(&paths, "prison", "vale");

        // Memories only: mv2 + embeddings go, stats and Soul stay.
        let (removed, files) = reset_files(&dir, true, false).unwrap();
        assert_eq!(removed, 2);
        assert_eq!(files.len(), 2);
        assert!(!dir.join("memories/memory.mv2").exists());
        assert!(!dir.join("memories/memory.mv2.embeddings.bin").exists());
        assert!(dir.join("memories/state.yml").exists());
        assert!(dir.join("vale.toml").exists());

        // Stats only: state file goes, Soul + media stay.
        let (removed, _) = reset_files(&dir, false, true).unwrap();
        assert_eq!(removed, 1);
        assert!(!dir.join("memories/state.yml").exists());
        assert!(dir.join("vale.toml").exists());
        assert!(dir.join("portrait.png").exists());

        // Idempotent: nothing left to remove.
        let (removed, _) = reset_files(&dir, true, true).unwrap();
        assert_eq!(removed, 0);
    }

    fn inline_slot(slot: &str, description: &str) -> InlineSlotInput {
        InlineSlotInput {
            slot: slot.into(),
            description: Some(description.into()),
            ..Default::default()
        }
    }

    #[test]
    fn ensure_story_cast_materializes_each_inline_slot_once() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        std::fs::create_dir_all(paths.stories.join("museum")).unwrap();
        let slots = vec![
            inline_slot("guide", "A cheerful museum guide."),
            inline_slot("vendor", "A street-smart shopkeeper."),
        ];

        let reports = ensure_story_cast_core(&paths, "museum", &slots).unwrap();
        assert_eq!(reports.len(), 2);
        assert!(reports.iter().all(|r| r.outcome == MaterializeOutcome::Created));
        assert!(paths.stories.join("museum/characters/guide/guide.toml").is_file());
        assert!(paths.stories.join("museum/characters/vendor/vendor.toml").is_file());

        let again = ensure_story_cast_core(&paths, "museum", &slots).unwrap();
        assert!(again.iter().all(|r| r.outcome == MaterializeOutcome::UntouchedUpToDate));

        assert!(ensure_story_cast_core(&paths, "../museum", &slots).is_err());
        assert!(ensure_story_cast_core(&paths, "missing", &slots).is_err());
    }

    #[test]
    fn promote_strips_generated_marker_from_the_library_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = test_paths(tmp.path());
        std::fs::create_dir_all(paths.stories.join("museum")).unwrap();
        std::fs::create_dir_all(&paths.characters).unwrap();
        ensure_story_cast_core(&paths, "museum", &[inline_slot("guide", "A guide.")]).unwrap();
        let story_soul = paths.stories.join("museum/characters/guide/guide.toml");
        let before = std::fs::read_to_string(&story_soul).unwrap();
        assert!(before.contains(crate::modules::character::GENERATED_SOUL_MARKER));

        let (result, _src, dest) = promote_core(&paths, "museum", "guide", None, false).unwrap();
        assert_eq!(result.status, "ok");
        let promoted = std::fs::read_to_string(dest.join("guide.toml")).unwrap();
        // The library copy points its schema line at the library depth.
        assert!(promoted.starts_with(SCHEMA_DIRECTIVE_LIBRARY));
        assert!(!promoted.contains(crate::modules::character::GENERATED_SOUL_MARKER));
        let character = crate::modules::load_character(&dest).unwrap();
        assert_eq!(character.definition.personality, "A guide.");
        // The story's own copy keeps its marker (still regenerable).
        assert_eq!(std::fs::read_to_string(&story_soul).unwrap(), before);
    }

    #[test]
    fn promoted_relative_renames_only_a_folder_named_soul() {
        // A root-level folder-named Soul renames…
        assert_eq!(promoted_relative("sarah.toml", "sarah", "sarah_2"), "sarah_2.toml");
        // …memories keep their fixed names…
        assert_eq!(
            promoted_relative("memories/memory.mv2", "sarah", "sarah_2"),
            "memories/memory.mv2"
        );
        assert_eq!(
            promoted_relative("memories/state.yml", "sarah", "sarah_2"),
            "memories/state.yml"
        );
        // …and everything else (nested, fallback toml, media, caches) too.
        assert_eq!(
            promoted_relative("outfit/01/sarah.toml", "sarah", "sarah_2"),
            "outfit/01/sarah.toml"
        );
        assert_eq!(promoted_relative("character.toml", "sarah", "sarah_2"), "character.toml");
        assert_eq!(promoted_relative("portrait.png", "sarah", "sarah_2"), "portrait.png");
        assert_eq!(
            promoted_relative("image_vectors.bin", "sarah", "sarah_2"),
            "image_vectors.bin"
        );
        // Same id → identity.
        assert_eq!(promoted_relative("sarah.toml", "sarah", "sarah"), "sarah.toml");
    }
}
