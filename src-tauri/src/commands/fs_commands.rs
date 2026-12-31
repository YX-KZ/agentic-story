//! Tauri commands for file system operations
//!
//! These commands expose file system functionality to the frontend.

use std::path::PathBuf;

use serde::Serialize;

use crate::fs::model_registry::{
    self, ResolvedChatLlm, ResolvedClip, ResolvedTextEmbedding, ResolvedVlm,
};
use crate::fs::{get_paths, get_settings, update_settings, Settings};

/// Application paths info for the frontend
#[derive(Debug, Serialize)]
pub struct AppPathsInfo {
    pub content_root: String,
    pub characters: String,
    pub stories: String,
    pub models: String,
    pub userdata: String,
    pub logs: String,
    pub is_dev: bool,
    pub is_portable: bool,
    /// Where the user folder is when nothing moves it (and where the
    /// `user_folder.toml` pointer lives).
    pub default_root: String,
    /// The user folder came from the pointer (another drive / a share).
    pub is_redirected: bool,
}

/// Directory entry info
#[derive(Debug, Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// Get application paths
#[tauri::command]
pub fn get_app_paths() -> AppPathsInfo {
    let paths = get_paths();
    AppPathsInfo {
        content_root: paths.content_root.display().to_string(),
        characters: paths.characters.display().to_string(),
        stories: paths.stories.display().to_string(),
        models: paths.models.display().to_string(),
        userdata: paths.userdata.display().to_string(),
        logs: paths.logs_dir().display().to_string(),
        is_dev: paths.is_dev,
        is_portable: paths.is_portable,
        default_root: paths.default_root.display().to_string(),
        is_redirected: paths.is_redirected,
    }
}

/// The folder the player last chose in the native picker. `set_user_folder`
/// only accepts this one, so the webview can't redirect the user folder to a
/// path the player never picked.
static PICKED_USER_FOLDER: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

/// Ask the player for a folder to keep the user folder in (native picker).
/// `None` when they cancel. Picking changes nothing — `set_user_folder` does.
#[tauri::command]
pub async fn pick_user_folder(app: tauri::AppHandle) -> Option<String> {
    use tauri::Manager;

    let mut dialog = rfd::AsyncFileDialog::new()
        .set_title("Choose a user folder")
        .set_directory(&get_paths().content_root);
    if let Some(window) = app.webview_windows().into_values().next() {
        dialog = dialog.set_parent(&window);
    }
    let picked = dialog.pick_folder().await.map(|folder| folder.path().to_path_buf());
    if let Ok(mut last) = PICKED_USER_FOLDER.lock() {
        *last = picked.clone();
    }
    picked.map(|p| p.display().to_string())
}

/// Point the app at a user folder somewhere else — another drive, a network
/// share — by writing `user_folder.toml` in the default folder. A path must be
/// the one the player just chose in `pick_user_folder`. `None` (or
/// the default folder itself) goes back to the default by setting the pointer
/// aside. Nothing is copied or moved. Takes effect on the next start: paths
/// are fixed for the life of the process (llama-server, memory stores and the
/// media index hold files open under them). Returns the folder that will be
/// used.
#[tauri::command]
pub fn set_user_folder(app: tauri::AppHandle, path: Option<String>) -> Result<String, String> {
    use crate::fs::user_folder;
    use crate::transparency::TransparencyEmitter;

    let paths = get_paths();
    if paths.is_dev {
        return Err("Development builds always use the project folder.".to_string());
    }
    if paths.is_portable {
        return Err("Portable mode always uses the folder next to the app.".to_string());
    }
    let pointer = paths.user_folder_pointer();
    let target = path.map(PathBuf::from);

    let Some(target) = target.filter(|t| *t != paths.default_root) else {
        user_folder::set_aside_pointer(&paths.default_root)
            .map_err(|e| format!("Could not set aside {}: {e}", pointer.display()))?;
        let _ = app.log_disk_write(
            "set_user_folder",
            &pointer,
            "User folder set back to the default (takes effect on restart)",
            serde_json::json!({ "user_folder": paths.default_root }),
        );
        return Ok(paths.default_root.display().to_string());
    };

    let picked = PICKED_USER_FOLDER.lock().ok().and_then(|last| last.clone());
    if picked.as_ref() != Some(&target) {
        return Err("Choose the folder with Change User Folder… first.".to_string());
    }
    if !target.is_absolute() {
        return Err(format!("{} is not a full path.", target.display()));
    }
    if !user_folder::folder_reachable(&target, user_folder::REACH_TIMEOUT) {
        return Err(format!("Can't find {}.", target.display()));
    }
    user_folder::folder_writable(&target)
        .map_err(|e| format!("Can't write to {}: {e}", target.display()))?;
    user_folder::write_pointer(&paths.default_root, &target)
        .map_err(|e| format!("Could not write {}: {e}", pointer.display()))?;
    let _ = app.log_disk_write(
        "set_user_folder",
        &pointer,
        &format!("User folder set to {} (takes effect on restart)", target.display()),
        serde_json::json!({ "user_folder": target }),
    );
    Ok(target.display().to_string())
}

/// Restart the app (after `set_user_folder`). Goes through the normal exit
/// path, so llama-server and the dictation sidecar are stopped first.
#[tauri::command]
pub fn restart_app(app: tauri::AppHandle) {
    app.request_restart();
}

/// Get current settings
#[tauri::command]
pub fn get_current_settings() -> Settings {
    get_settings()
}

/// Why the last settings load fell back to defaults (parse failure), if it
/// did. The launcher queries this once at startup and shows a toast — a
/// corrupted settings.json must never reset silently.
#[tauri::command]
pub fn get_settings_load_error() -> Option<String> {
    // Ensure a load has actually been attempted before reporting.
    let _ = get_settings();
    crate::fs::settings::get_settings_load_error()
}

/// Update settings with new values.
///
/// Emits `settings://updated` with the saved settings so live systems
/// (e.g. the timer manager's preset durations/appearance) re-read them
/// mid-session instead of keeping the story-load snapshot.
#[tauri::command]
pub fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    use tauri::Emitter;
    update_settings(|s| {
        *s = settings;
    })
    .map_err(|e| e.to_string())?;
    let _ = app.emit("settings://updated", get_settings());
    Ok(())
}

/// Remember this story's model choice ("Don't ask again for this story"),
/// or record it implicitly after an elected model's first successful run.
///
/// Saves immediately and emits `settings://updated` — the same contract as
/// every other state change, so the Transparency Pane sees it.
#[tauri::command]
pub fn set_story_model_pref(
    app: tauri::AppHandle,
    story_id: String,
    model_path: String,
    max_character_slots: Option<u32>,
    context_size: Option<u32>,
    implicit: Option<bool>,
) -> Result<(), String> {
    use tauri::Emitter;
    let implicit = implicit.unwrap_or(false);
    update_settings(|s| {
        s.llm.story_model_prefs.insert(
            story_id.clone(),
            crate::fs::settings::StoryModelPref {
                model_path: model_path.clone(),
                max_character_slots_override: max_character_slots,
                context_size_override: context_size,
                implicit,
                decided_at: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0),
            },
        );
    })
    .map_err(|e| e.to_string())?;
    log::info!(
        "[story-model-pref] story={} model={} implicit={}",
        story_id,
        model_path,
        implicit
    );
    let _ = app.emit("settings://updated", get_settings());
    Ok(())
}

/// Forget this story's remembered model choice, so its next launch elects
/// again.
#[tauri::command]
pub fn clear_story_model_pref(app: tauri::AppHandle, story_id: String) -> Result<(), String> {
    use tauri::Emitter;
    update_settings(|s| {
        s.llm.story_model_prefs.remove(&story_id);
    })
    .map_err(|e| e.to_string())?;
    log::info!("[story-model-pref] cleared story={}", story_id);
    let _ = app.emit("settings://updated", get_settings());
    Ok(())
}

/// View of the resolved model registry (code defaults <- models.yml).
/// The HF token is never sent to the frontend in plaintext — only whether one
/// is configured.
#[derive(Debug, Serialize)]
pub struct ModelsConfigView {
    pub text_embedding: ResolvedTextEmbedding,
    pub vlm: ResolvedVlm,
    pub clip: ResolvedClip,
    pub chat_llm: ResolvedChatLlm,
    pub hf_token_set: bool,
    /// The player chose a VLM in models.yml (otherwise it follows updates).
    pub vlm_overridden: bool,
    /// The player chose a chat model family in models.yml.
    pub chat_repo_overridden: bool,
    /// The app defaults, so the UI can name what "App default" means.
    pub default_vlm_model_path: String,
    pub default_chat_repo: String,
    /// Absolute path of models.yml, shown so the player can find and share it.
    pub file_path: String,
    /// The YAML error that made the app ignore models.yml, if any.
    pub file_error: Option<String>,
}

/// Get the resolved model registry for display in the Model Manager / Settings.
/// `reload` re-reads models.yml first, so hand edits show up without a
/// restart. Choices made in the Model Manager are written by the
/// `set_*_model*` commands.
#[tauri::command]
pub fn get_models_config(reload: Option<bool>) -> ModelsConfigView {
    let cfg = if reload.unwrap_or(false) {
        model_registry::reload_models_config()
    } else {
        model_registry::get_models_config()
    };
    let resolved = cfg.resolve();
    ModelsConfigView {
        text_embedding: resolved.text_embedding,
        vlm: resolved.vlm,
        clip: resolved.clip,
        chat_llm: resolved.chat_llm,
        hf_token_set: resolved.hf_token.is_some(),
        vlm_overridden: cfg.vlm_overridden(),
        chat_repo_overridden: model_registry::blank_to_none(&cfg.chat_llm.repo).is_some(),
        default_vlm_model_path: model_registry::VLM_MODEL_PATH.to_string(),
        default_chat_repo: model_registry::CHAT_LLM_REPO.to_string(),
        file_path: model_registry::models_yml_path().to_string_lossy().into_owned(),
        file_error: model_registry::models_file_error(),
    }
}

/// List directories in a path (for module discovery)
#[tauri::command]
pub fn list_directories(path: String) -> Result<Vec<DirEntry>, String> {
    let path = PathBuf::from(path);

    if !path.exists() {
        return Ok(vec![]);
    }

    let entries: Result<Vec<_>, _> = std::fs::read_dir(&path)
        .map_err(|e| e.to_string())?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let metadata = entry.metadata().ok()?;

            // Only include directories
            if !metadata.is_dir() {
                return None;
            }

            let name = entry.file_name().to_string_lossy().to_string();

            // Skip hidden directories
            if name.starts_with('.') {
                return None;
            }

            Some(Ok(DirEntry {
                name: name.clone(),
                path: entry.path().display().to_string(),
                is_dir: true,
            }))
        })
        .collect();

    entries
}

/// List files in a path with optional extension filter
#[tauri::command]
pub fn list_files(path: String, extension: Option<String>) -> Result<Vec<DirEntry>, String> {
    let path = PathBuf::from(path);

    if !path.exists() {
        return Ok(vec![]);
    }

    let entries: Vec<DirEntry> = std::fs::read_dir(&path)
        .map_err(|e| e.to_string())?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let metadata = entry.metadata().ok()?;

            // Skip directories
            if metadata.is_dir() {
                return None;
            }

            let name = entry.file_name().to_string_lossy().to_string();

            // Skip hidden files
            if name.starts_with('.') {
                return None;
            }

            // Filter by extension if specified
            if let Some(ref ext) = extension {
                if !name.ends_with(ext) {
                    return None;
                }
            }

            Some(DirEntry {
                name,
                path: entry.path().display().to_string(),
                is_dir: false,
            })
        })
        .collect();

    Ok(entries)
}

/// Read a text file
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

/// Write a text file
#[tauri::command]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    let path = PathBuf::from(&path);

    // Ensure parent directory exists
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    std::fs::write(path, content).map_err(|e| e.to_string())
}

/// Check if a path exists
#[tauri::command]
pub fn path_exists(path: String) -> bool {
    PathBuf::from(path).exists()
}

/// Open the user's content folder (parent of characters/ and stories/) in the
/// OS file explorer. Path resolution is dev/release-aware via `get_paths()`.
#[tauri::command]
pub fn open_content_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let path = get_paths().content_root.to_string_lossy().to_string();
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Open the authoring-kit documentation folder (raw Markdown docs + the
/// pre-built offline site + the check shims) in the OS file explorer. This
/// is the folder a user points their local coding assistant at.
#[tauri::command]
pub fn open_documentation_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let path = get_paths().content_root.join("authoring-kit");
    if !path.exists() {
        return Err(
            "Documentation folder not found — it is seeded on first launch of a packaged build."
                .to_string(),
        );
    }
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Open the Director's Guide page of the offline docs site in the browser. It
/// lives under the content root, so it follows a moved user folder.
#[tauri::command]
pub fn open_authoring_guide(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let path = authoring_guide_page(&get_paths().content_root)?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

fn authoring_guide_page(content_root: &std::path::Path) -> Result<PathBuf, String> {
    let path = content_root
        .join("authoring-kit")
        .join("book")
        .join("DIRECTORS_GUIDE.html");
    if !path.is_file() {
        return Err(format!("The authoring guide was not found at {}", path.display()));
    }
    Ok(path)
}

/// Open the stories folder in the OS file explorer: the launcher links to it
/// when it finds no stories. Created if missing, so the link always works.
#[tauri::command]
pub fn open_stories_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let path = get_paths().stories.clone();
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Open the logs folder (`app.log`, `llama-server.log`) in the OS file
/// explorer. Created on demand so the button works before any model launch.
#[tauri::command]
pub fn open_logs_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let path = get_paths().logs_dir();
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// List available models (.gguf files)
#[tauri::command]
pub fn list_models() -> Result<Vec<DirEntry>, String> {
    let models_path = get_paths().models.clone();
    let mut entries = Vec::new();
    scan_chat_models(&models_path, &models_path, &mut entries)?;
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

fn scan_chat_models(
    dir: &PathBuf,
    models_root: &PathBuf,
    out: &mut Vec<DirEntry>,
) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }

    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }

        if path.is_dir() {
            scan_chat_models(&path, models_root, out)?;
            continue;
        }

        // Role comes from GGUF metadata, not the filename — see
        // `crate::llm::gguf::is_chat_selectable`. This is the list behind the
        // Settings and Model Manager pickers.
        if !crate::llm::gguf::is_chat_selectable(&path) {
            continue;
        }

        let relative = crate::fs::relative_normalized(&path, models_root)
            .unwrap_or_else(|| name.clone());

        out.push(DirEntry {
            name: relative,
            path: path.display().to_string(),
            is_dir: false,
        });
    }

    Ok(())
}

/// List available characters (directories with a TOML character definition)
#[tauri::command]
pub fn list_characters() -> Result<Vec<DirEntry>, String> {
    let chars_path = get_paths().characters.display().to_string();
    let dirs = list_directories(chars_path)?;

    // Filter to directories holding a character definition, using the same
    // lookup as the loader so the two can never drift.
    let valid_chars: Vec<DirEntry> = dirs
        .into_iter()
        .filter(|d| crate::modules::character::has_character_definition(&PathBuf::from(&d.path)))
        .collect();

    Ok(valid_chars)
}

/// List available stories (directories with main.ink or story.ink)
#[tauri::command]
pub fn list_stories() -> Result<Vec<DirEntry>, String> {
    let stories_path = get_paths().stories.display().to_string();
    let dirs = list_directories(stories_path)?;

    // Filter to only directories that contain main.ink or story.ink
    let valid_stories: Vec<DirEntry> = dirs
        .into_iter()
        .filter(|d| {
            let main_ink = PathBuf::from(&d.path).join("main.ink");
            let story_ink = PathBuf::from(&d.path).join("story.ink");
            main_ink.exists() || story_ink.exists()
        })
        .collect();

    Ok(valid_stories)
}

#[cfg(test)]
mod tests {
    use super::authoring_guide_page;

    #[test]
    fn authoring_guide_is_found_under_the_content_root() {
        let root = tempfile::tempdir().unwrap();
        assert!(authoring_guide_page(root.path()).is_err());

        let book = root.path().join("authoring-kit").join("book");
        std::fs::create_dir_all(&book).unwrap();
        std::fs::write(book.join("DIRECTORS_GUIDE.html"), "<html>").unwrap();
        assert_eq!(
            authoring_guide_page(root.path()).unwrap(),
            book.join("DIRECTORS_GUIDE.html")
        );
    }
}
