//! The user-folder pointer: one small file in the default folder
//! (`~/Documents/AgenticStory/user_folder.toml`) that names where the real
//! user folder lives — another drive, an external disk, a network share.
//!
//! The pointed-at folder is used exactly as the default one would be: it holds
//! `characters/`, `stories/`, `models/` and `userdata/`. Nothing is ever copied
//! or moved between the two; the player moves files themselves if they want
//! them there. One hop only — a pointer file inside the target is ignored, so
//! two folders can't point at each other.
//!
//! Only release builds outside portable mode read the pointer (`paths.rs`):
//! dev builds stay pinned to the project root, and a portable install is
//! self-contained by definition.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use serde::Deserialize;

/// The pointer file, in the default folder.
pub const POINTER_FILE: &str = "user_folder.toml";

/// Where a pointer goes when the player stops using it (back to the default
/// folder, or "Make New Folder" at startup). Kept, not deleted, so the old
/// location is still written down somewhere.
pub const SET_ASIDE_FILE: &str = "user_folder.toml.old";

/// The pointer's own format number. A file with a higher one was written by a
/// newer build and is refused rather than half-understood.
const POINTER_FORMAT: u32 = 1;

/// How long startup waits to learn whether the folder is there. An offline
/// network share can block a plain existence check for a long time (SMB on
/// Windows especially); past this the folder counts as missing.
pub const REACH_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Deserialize)]
struct PointerFile {
    format: Option<u32>,
    path: Option<String>,
}

/// Parse a pointer file's text into the folder it names. `home` expands a
/// leading `~`, for people who edit the file by hand.
pub fn parse_pointer(text: &str, home: Option<&Path>) -> Result<PathBuf, String> {
    let file: PointerFile = toml::from_str(text).map_err(|e| e.message().to_string())?;
    if let Some(format) = file.format {
        if format > POINTER_FORMAT {
            return Err(format!(
                "it was written by a newer version of Agentic Story (format {format})"
            ));
        }
    }
    let raw = file.path.unwrap_or_default();
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("it has no `path`".to_string());
    }
    let path = match (raw.strip_prefix("~/").or(raw.strip_prefix("~\\")), home) {
        (Some(rest), Some(home)) => home.join(rest),
        _ if raw == "~" => home.map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from(raw)),
        _ => PathBuf::from(raw),
    };
    if !path.is_absolute() {
        return Err(format!("the path {raw:?} is not a full path"));
    }
    Ok(path)
}

/// The pointer file's text for `target`.
pub fn render_pointer(target: &Path) -> String {
    let path = toml::Value::String(target.to_string_lossy().into_owned());
    format!(
        "# Agentic Story keeps its user folder (characters, stories, models, saves)\n\
         # at the path below instead of in this folder.\n\
         # Change it in Settings > Data > Content, or edit the path here. Removing this\n\
         # file makes Agentic Story use this folder again.\n\
         format = {POINTER_FORMAT}\n\
         path = {path}\n"
    )
}

/// Read the pointer in `default_root`. `Ok(None)` when there is no pointer
/// (the normal case); `Err` names what is wrong with one that exists.
pub fn read_pointer(default_root: &Path, home: Option<&Path>) -> Result<Option<PathBuf>, String> {
    let file = default_root.join(POINTER_FILE);
    match std::fs::read_to_string(&file) {
        Ok(text) => parse_pointer(&text, home).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Write (or replace) the pointer in `default_root`.
pub fn write_pointer(default_root: &Path, target: &Path) -> std::io::Result<()> {
    super::write_atomic_str(&default_root.join(POINTER_FILE), &render_pointer(target))
}

/// Stop using the pointer: rename it to [`SET_ASIDE_FILE`] (replacing an older
/// one). No pointer is not an error.
pub fn set_aside_pointer(default_root: &Path) -> std::io::Result<()> {
    match std::fs::rename(default_root.join(POINTER_FILE), default_root.join(SET_ASIDE_FILE)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Whether `path` is a folder we can see right now, giving up after
/// `timeout`. The check runs on its own thread so a hung network mount can't
/// hang the caller; a check that never returns leaves that thread parked,
/// which is harmless.
pub fn folder_reachable(path: &Path, timeout: Duration) -> bool {
    let (tx, rx) = mpsc::channel();
    let path = path.to_path_buf();
    std::thread::spawn(move || {
        let _ = tx.send(path.is_dir());
    });
    rx.recv_timeout(timeout).unwrap_or(false)
}

/// Whether the app can create files in `dir`: writes and removes a probe file.
/// A read-only share or a folder without permission fails here, at choose
/// time, instead of on the first save.
pub fn folder_writable(dir: &Path) -> Result<(), String> {
    let probe = dir.join(".agentic_story_write_test");
    std::fs::write(&probe, b"ok").map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn abs(p: &str) -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(format!("C:{}", p.replace('/', "\\")))
        } else {
            PathBuf::from(p)
        }
    }

    #[test]
    fn round_trips_through_the_file_text() {
        for target in [
            abs("/Volumes/nas/Agentic Story"),
            abs("/mnt/it's got a quote"),
            PathBuf::from(r"\\nas\share\AgenticStory"),
        ] {
            let text = render_pointer(&target);
            let back = parse_pointer(&text, None);
            if target.is_absolute() {
                assert_eq!(back.unwrap(), target, "{text}");
            }
        }
    }

    #[test]
    fn hand_edited_files_parse() {
        let home = abs("/home/player");
        let got = parse_pointer("path = '~/big drive/as'", Some(&home)).unwrap();
        assert_eq!(got, home.join("big drive/as"));
        // format is optional
        let p = abs("/data/as");
        let text = format!("path = {}", toml::Value::String(p.display().to_string()));
        assert_eq!(parse_pointer(&text, None).unwrap(), p);
    }

    #[test]
    fn refuses_bad_files() {
        assert!(parse_pointer("", None).is_err(), "no path");
        assert!(parse_pointer("path = ''", None).is_err(), "empty path");
        assert!(parse_pointer("path = 'relative/dir'", None).is_err(), "relative");
        assert!(parse_pointer("path = = 3", None).is_err(), "not toml");
        let newer = format!("format = 99\npath = '{}'", abs("/x").display());
        assert!(parse_pointer(&newer, None).unwrap_err().contains("newer"));
    }

    #[test]
    fn write_read_and_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(read_pointer(root, None).unwrap(), None, "no file = no pointer");

        let target = root.join("elsewhere");
        write_pointer(root, &target).unwrap();
        assert_eq!(read_pointer(root, None).unwrap(), Some(target.clone()));

        set_aside_pointer(root).unwrap();
        assert_eq!(read_pointer(root, None).unwrap(), None);
        assert!(root.join(SET_ASIDE_FILE).exists(), "kept, not deleted");
        set_aside_pointer(root).unwrap(); // nothing to set aside: fine
    }

    #[test]
    fn reachability() {
        let dir = tempfile::tempdir().unwrap();
        assert!(folder_reachable(dir.path(), REACH_TIMEOUT));
        assert!(!folder_reachable(&dir.path().join("gone"), REACH_TIMEOUT));
        assert!(folder_writable(dir.path()).is_ok());
        assert!(!dir.path().join(".agentic_story_write_test").exists());
    }
}
