//! App path management for Agentic Story
//!
//! Handles discovery of content directories (characters/, stories/, models/)
//! and user data directory (userdata/).
//!
//! Resolution is split by build profile so dev and release state stay isolated:
//!
//! * **Debug builds** always use the project root resolved from
//!   `CARGO_MANIFEST_DIR` at compile time. They never fall through to portable
//!   or production paths — mixing dev and release content (e.g. a stale
//!   `~/Documents/AgenticStory/`) caused real bugs during story authoring.
//! * **Release builds** try portable mode first (userdata/ next to the exe),
//!   then production mode (`~/Documents/AgenticStory/`) — unless that folder
//!   holds a `user_folder.toml` pointer, in which case the user folder is
//!   wherever the pointer says (`user_folder.rs`).

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use directories::UserDirs;
use thiserror::Error;

use super::user_folder;

#[derive(Error, Debug)]
pub enum PathError {
    #[error("Could not determine app data directory")]
    NoAppDataDir,
    #[error("Could not determine executable path: {0}")]
    NoExePath(#[from] std::io::Error),
    #[error("Could not get parent directory of executable")]
    NoExeParent,
    #[error("Could not resolve dev project root from CARGO_MANIFEST_DIR ({0})")]
    NoDevRoot(PathBuf),
    /// The pointer names a folder that isn't there (unplugged drive, offline
    /// share), or the pointer itself can't be read. Startup asks the player
    /// what to do instead of quietly starting an empty library elsewhere.
    #[error("{}", match target {
        Some(t) => format!("Can't find the user folder {}", t.display()),
        None => format!("Can't read {}: {problem}", default_root.join(user_folder::POINTER_FILE).display()),
    })]
    UserFolderUnavailable {
        /// The default folder, where the pointer lives.
        default_root: PathBuf,
        /// The folder the pointer names; `None` when the pointer is unreadable.
        target: Option<PathBuf>,
        problem: String,
    },
}

/// All the important paths for the application
#[derive(Debug, Clone)]
pub struct AppPaths {
    /// Root directory for content modules (development or portable mode)
    pub content_root: PathBuf,
    /// Directory for character modules (YAML + images)
    pub characters: PathBuf,
    /// Directory for story modules (Ink scripts + media)
    pub stories: PathBuf,
    /// Directory for LLM models (.gguf files)
    pub models: PathBuf,
    /// Directory for user data (settings, saves, memory)
    pub userdata: PathBuf,
    /// Whether running in development mode
    pub is_dev: bool,
    /// Whether running in portable mode
    pub is_portable: bool,
    /// The folder used when nothing redirects it: `~/Documents/AgenticStory/`
    /// in production, the project root in dev, the exe folder when portable.
    /// Holds the user-folder pointer, and is always on this machine.
    pub default_root: PathBuf,
    /// `content_root` came from the user-folder pointer (another drive or a
    /// network share) rather than being `default_root`.
    pub is_redirected: bool,
}

impl AppPaths {
    /// Initialize app paths, determining the appropriate mode
    pub fn init() -> Result<Self, PathError> {
        // Debug builds: pin to the project root, full stop. Falling through to
        // portable/production would read stale content from ~/Documents/...
        // and silently mix dev and release state.
        if cfg!(debug_assertions) {
            return Self::dev_mode();
        }

        // Release builds: portable mode first (userdata/ next to exe), then production.
        if let Some(paths) = Self::try_portable_mode()? {
            return Ok(paths);
        }
        Self::production_mode()
    }

    /// Resolve dev paths from the compile-time `CARGO_MANIFEST_DIR`, which is
    /// the absolute path to `src-tauri/`. Its parent is the project root.
    /// Independent of cwd — Tauri sometimes spawns the binary with cwd set to
    /// `src-tauri/target/debug/`, which broke the old cwd-based detection.
    fn dev_mode() -> Result<Self, PathError> {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let project_root = manifest_dir
            .parent()
            .ok_or_else(|| PathError::NoDevRoot(manifest_dir.clone()))?
            .to_path_buf();

        // Sanity-check: the resolved root should still look like a project
        // checkout. Guards against the project being moved/renamed after build.
        if !project_root.join("src-tauri").exists() || !project_root.join("src").exists() {
            return Err(PathError::NoDevRoot(project_root));
        }

        Ok(Self::from_content_root(project_root, true, false))
    }

    /// Try to use portable mode (userdata/ next to exe)
    fn try_portable_mode() -> Result<Option<Self>, PathError> {
        let exe_path = std::env::current_exe()?;
        let exe_dir = exe_path.parent().ok_or(PathError::NoExeParent)?;

        // Check if userdata/ exists next to the executable
        let portable_userdata = exe_dir.join("userdata");
        if portable_userdata.exists() {
            return Ok(Some(Self::from_content_root(
                exe_dir.to_path_buf(),
                false,
                true,
            )));
        }

        Ok(None)
    }

    /// Use production mode (~/Documents/AgenticStory/, or wherever its
    /// user-folder pointer says)
    fn production_mode() -> Result<Self, PathError> {
        let user_dirs = UserDirs::new().ok_or(PathError::NoAppDataDir)?;
        let documents = user_dirs.document_dir().ok_or(PathError::NoAppDataDir)?;
        let data_dir = documents.join("AgenticStory");

        Self::resolve_production(data_dir, Some(user_dirs.home_dir()))
    }

    /// Production resolution from a known default folder (split out so tests
    /// can run it against a temp dir).
    fn resolve_production(default_root: PathBuf, home: Option<&Path>) -> Result<Self, PathError> {
        let target = user_folder::read_pointer(&default_root, home).map_err(|problem| {
            PathError::UserFolderUnavailable {
                default_root: default_root.clone(),
                target: None,
                problem,
            }
        })?;
        let Some(target) = target else {
            return Ok(Self::from_content_root(default_root, false, false));
        };
        // Never create a missing target: on macOS a missing share under
        // /Volumes would silently become an empty local folder.
        if !user_folder::folder_reachable(&target, user_folder::REACH_TIMEOUT) {
            return Err(PathError::UserFolderUnavailable {
                default_root,
                target: Some(target),
                problem: "folder not found".to_string(),
            });
        }
        let mut paths = Self::from_content_root(target, false, false);
        paths.default_root = default_root;
        paths.is_redirected = true;
        Ok(paths)
    }

    /// Build paths from a content root directory
    fn from_content_root(root: PathBuf, is_dev: bool, is_portable: bool) -> Self {
        Self {
            characters: root.join("characters"),
            stories: root.join("stories"),
            models: root.join("models"),
            userdata: root.join("userdata"),
            default_root: root.clone(),
            content_root: root,
            is_dev,
            is_portable,
            is_redirected: false,
        }
    }

    /// A path under the user folder as it is persisted (relative, `/`).
    /// See `stored_path.rs` — the only way paths are written to disk.
    pub fn store_content_path(&self, path: &Path) -> String {
        super::stored_path::to_stored(path, &self.content_root)
    }

    /// The real path for a value written by [`Self::store_content_path`].
    pub fn resolve_content_path(&self, stored: &str) -> PathBuf {
        super::stored_path::resolve(stored, &self.content_root)
    }

    /// A model path as it is persisted: relative to `models/` when inside it.
    pub fn store_model_path(&self, path: &Path) -> String {
        super::stored_path::to_stored(path, &self.models)
    }

    /// The real path for a model reference (relative to `models/`, or
    /// absolute for a model kept elsewhere).
    pub fn resolve_model_path(&self, stored: &str) -> PathBuf {
        super::stored_path::resolve(stored, &self.models)
    }

    /// The user-folder pointer file (it may not exist).
    pub fn user_folder_pointer(&self) -> PathBuf {
        self.default_root.join(user_folder::POINTER_FILE)
    }

    /// Where state that belongs to THIS machine goes — today only the
    /// llama-server PID file. Same as `userdata` unless the user folder is
    /// redirected, because a redirected folder can be a share another
    /// computer also uses, and its PID means nothing here.
    pub fn machine_local_dir(&self) -> PathBuf {
        if self.is_redirected {
            self.default_root.join("userdata")
        } else {
            self.userdata.clone()
        }
    }

    /// Ensure all directories exist, creating them if necessary
    pub fn ensure_dirs(&self) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.characters)?;
        std::fs::create_dir_all(&self.stories)?;
        std::fs::create_dir_all(&self.models)?;
        std::fs::create_dir_all(&self.userdata)?;
        Ok(())
    }

    /// Get path to settings file
    pub fn settings_file(&self) -> PathBuf {
        self.userdata.join("settings.json")
    }

    /// Get path to the logs directory (`app.log`, `llama-server.log`).
    /// Save slots root:
    /// `userdata/saves/{story}/{autosave|slot_NN}.json` — a save belongs to
    /// the story; the cast it was played with rides inside the snapshot.
    pub fn saves_dir(&self) -> PathBuf {
        self.userdata.join("saves")
    }

    /// Lives in userdata so it ships with the folder a user zips for a bug
    /// report, and stays user-owned per the privacy principle.
    pub fn logs_dir(&self) -> PathBuf {
        self.userdata.join("logs")
    }

    /// Get path to a specific character directory
    pub fn character_dir(&self, name: &str) -> PathBuf {
        self.characters.join(name)
    }

    /// Get path to a specific story directory
    pub fn story_dir(&self, name: &str) -> PathBuf {
        self.stories.join(name)
    }

    /// Get path to a specific model file
    pub fn model_file(&self, name: &str) -> PathBuf {
        self.models.join(name)
    }
}

/// Validate an id that becomes a single path component (story id, character
/// id, save slot owner). Refuses anything that could escape its parent
/// directory. Ids come from module loaders (directory names), so this is a
/// backstop, not a normalizer.
pub fn validate_path_component(kind: &str, id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.starts_with('.')
    {
        return Err(format!("Invalid {kind} id: {id:?}"));
    }
    Ok(())
}

/// What sits at a path, read WITHOUT following a symbolic link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    Missing,
    File,
    Dir,
    /// A symbolic link (or, on Windows, a junction), whatever it points to.
    Link,
    Other,
}

/// Classify the entry at `path` without following a link.
///
/// Content loaders use this for files they open by name inside a story or
/// character folder. Such a folder can come from an unpacked archive, and an
/// archive can carry a link to any file on the machine; `Path::exists` and
/// `read_to_string` would follow it. The directory walker
/// ([`super::walk::walk_files`]) skips links for the same reason.
pub fn entry_kind(path: &Path) -> EntryKind {
    match std::fs::symlink_metadata(path) {
        Err(_) => EntryKind::Missing,
        Ok(meta) => {
            let file_type = meta.file_type();
            if file_type.is_symlink() {
                EntryKind::Link
            } else if file_type.is_file() {
                EntryKind::File
            } else if file_type.is_dir() {
                EntryKind::Dir
            } else {
                EntryKind::Other
            }
        }
    }
}

/// The load error for a content file that is a symbolic link. `name` is the
/// file name only: the message never shows where the link points.
pub fn linked_file_error(name: &str, folder_kind: &str) -> String {
    format!("{name} is a symbolic link. Copy the file into the {folder_kind} folder.")
}

/// Global app paths instance
static APP_PATHS: OnceLock<AppPaths> = OnceLock::new();

/// Get the global app paths, initializing if necessary.
///
/// The `.expect()` is an unreachable backstop: `run()` resolves paths via
/// `init_paths()` before anything else and shows a native error dialog +
/// exits on failure, so by the time any command calls this, init succeeded.
pub fn get_paths() -> &'static AppPaths {
    APP_PATHS.get_or_init(|| AppPaths::init().expect("Failed to initialize app paths"))
}

/// Initialize app paths explicitly (call early in app startup)
pub fn init_paths() -> Result<&'static AppPaths, PathError> {
    if let Some(paths) = APP_PATHS.get() {
        return Ok(paths);
    }

    let paths = AppPaths::init()?;
    paths.ensure_dirs().map_err(PathError::NoExePath)?;

    Ok(APP_PATHS.get_or_init(|| paths))
}

/// Make `path` relative to `base` and normalize separators to forward slashes.
///
/// The single helper for building stable, cross-OS relative path strings (e.g.
/// model identifiers under the models/ root). Returns `None` if `path` is not
/// under `base`.
pub fn relative_normalized(path: &Path, base: &Path) -> Option<String> {
    path.strip_prefix(base)
        .ok()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
}

/// `path` with the OS's own separators, for a path that is shown to the user
/// or handed to the frontend.
///
/// Relative names are kept with `/` (walker keys, stored paths), so on Windows
/// joining one onto a folder gives a mixed path: `C:\stories\x\media/a.png`.
/// Both spellings open the same file, but only `C:\stories\x\media\a.png` is
/// what the user's file manager shows. `/` is never part of a Windows file
/// name, so every one becomes `\`. Elsewhere `\` is a legal name character and
/// the path is returned unchanged.
pub fn native_separators(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .map(|unit| if unit == u16::from(b'/') { u16::from(b'\\') } else { unit })
            .collect();
        PathBuf::from(std::ffi::OsString::from_wide(&wide))
    }
    #[cfg(not(windows))]
    {
        path
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_paths_init() {
        // Tests are debug builds, so init() must resolve to dev mode and
        // point at the real project root (where stories/ lives).
        let paths = AppPaths::init().expect("Should initialize paths");
        assert!(paths.is_dev, "debug builds must use dev mode");
        assert!(
            paths.stories.exists(),
            "dev stories/ should exist at {:?}",
            paths.stories
        );
        assert!(!paths.is_redirected, "dev builds ignore the pointer");
    }

    #[test]
    fn production_follows_the_pointer() {
        let dir = tempfile::tempdir().unwrap();
        let default_root = dir.path().join("AgenticStory");
        let elsewhere = dir.path().join("big drive");
        std::fs::create_dir_all(&default_root).unwrap();

        // No pointer: the default folder.
        let paths = AppPaths::resolve_production(default_root.clone(), None).unwrap();
        assert_eq!(paths.content_root, default_root);
        assert!(!paths.is_redirected);
        assert_eq!(paths.machine_local_dir(), default_root.join("userdata"));

        // Pointer to a folder that isn't there: refused, and NOT created.
        user_folder::write_pointer(&default_root, &elsewhere).unwrap();
        match AppPaths::resolve_production(default_root.clone(), None) {
            Err(PathError::UserFolderUnavailable { target, .. }) => {
                assert_eq!(target, Some(elsewhere.clone()))
            }
            other => panic!("expected UserFolderUnavailable, got {other:?}"),
        }
        assert!(!elsewhere.exists());

        // Folder present: everything hangs off it; the PID stays local.
        std::fs::create_dir_all(&elsewhere).unwrap();
        let paths = AppPaths::resolve_production(default_root.clone(), None).unwrap();
        assert!(paths.is_redirected);
        // seed.rs skips only dev and portable: a redirected (even empty)
        // folder gets the bundled samples like the default one does.
        assert!(!paths.is_dev && !paths.is_portable);
        assert_eq!(paths.content_root, elsewhere);
        assert_eq!(paths.models, elsewhere.join("models"));
        assert_eq!(paths.default_root, default_root);
        assert_eq!(paths.user_folder_pointer(), default_root.join("user_folder.toml"));
        assert_eq!(paths.machine_local_dir(), default_root.join("userdata"));

        // Unreadable pointer: refused with no target.
        std::fs::write(default_root.join("user_folder.toml"), "path = 'relative'").unwrap();
        match AppPaths::resolve_production(default_root, None) {
            Err(PathError::UserFolderUnavailable { target: None, .. }) => {}
            other => panic!("expected an unreadable-pointer error, got {other:?}"),
        }
    }

    #[test]
    fn native_separators_fixes_a_mixed_path_on_windows_only() {
        let mixed = PathBuf::from(r"C:\stories\x").join("media/a.png");
        let shown = native_separators(mixed).to_string_lossy().into_owned();
        if cfg!(windows) {
            assert_eq!(shown, r"C:\stories\x\media\a.png");
        } else {
            // `\` is a legal name character here: nothing is rewritten.
            assert_eq!(shown, r"C:\stories\x/media/a.png");
        }
    }
}
