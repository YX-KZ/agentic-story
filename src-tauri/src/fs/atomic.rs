//! Atomic file writes for player data.
//!
//! `std::fs::write` truncates the target first and then streams the bytes in.
//! A crash, a full disk, or a killed process between those two steps leaves a
//! shorter file behind — and a YAML file cut at a line boundary still PARSES,
//! with every missing field quietly taking its default. The next save then
//! makes the zeros permanent.
//!
//! Every primary player file (`memories/state.yml`, `stats.yaml`) goes through
//! `write_atomic`: the bytes land in a temp file beside the target, are
//! fsynced, and are renamed over the target in one step. Readers see either
//! the complete old file or the complete new one, never a torso.

use std::io::Write;
use std::path::Path;

/// Write `bytes` to `path` atomically (temp file + fsync + rename), creating
/// the parent directory if needed. On any error the existing file at `path`
/// is left untouched.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    let mut file = atomic_write_file::AtomicWriteFile::open(path)?;
    file.write_all(bytes)?;
    file.commit()?;
    Ok(())
}

/// `write_atomic` for text content.
pub fn write_atomic_str(path: &Path, content: &str) -> std::io::Result<()> {
    write_atomic(path, content.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn write_atomic_replaces_existing_content_and_leaves_no_temp_files() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("stats.yaml");
        write_atomic_str(&path, "times_played: 3\n").unwrap();
        write_atomic_str(&path, "times_played: 4\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "times_played: 4\n");

        let entries: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(entries, vec!["stats.yaml".to_string()], "no temp files left behind");
    }

    #[test]
    fn write_atomic_creates_missing_parent_directories() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("stories").join("new_story").join("stats.yaml");
        write_atomic_str(&path, "format: 1\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "format: 1\n");
    }
}
