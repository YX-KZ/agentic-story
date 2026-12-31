//! Quarantine copies of unreadable player files.
//!
//! When a primary player file (`memories/state.yml`, `stats.yaml`) fails to parse,
//! the app must neither run on defaults and save over it nor delete it. It
//! refuses, and keeps a COPY of the bytes it could not read beside the
//! original as `<name>.unreadable-<blake3 short hex>`. The original stays in
//! place so the user (or a future converter) can repair it.
//!
//! The suffix is content-hashed rather than timestamped so repeated failed
//! loads of the same broken file make exactly one backup, not one per launch.
//! The suffix is reserved for this.

use std::path::{Path, PathBuf};

/// Build the quarantine path for `path` holding `bytes`.
pub fn quarantine_path_for(path: &Path, bytes: &[u8]) -> PathBuf {
    let hash = blake3::hash(bytes).to_hex();
    let short = &hash.as_str()[..12];
    let mut name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    name.push(format!(".unreadable-{short}"));
    path.with_file_name(name)
}

/// Copy an unreadable file aside. Returns the backup path, or `None` when a
/// backup with the same content already exists. Never touches the original.
pub fn backup_unreadable(path: &Path) -> std::io::Result<Option<PathBuf>> {
    let bytes = std::fs::read(path)?;
    let target = quarantine_path_for(path, &bytes);
    if target.exists() {
        return Ok(None);
    }
    super::atomic::write_atomic(&target, &bytes)?;
    log::warn!(
        "[player-data] {} could not be read; a copy was kept at {}",
        path.display(),
        target.display()
    );
    Ok(Some(target))
}

/// Human-facing suffix for an error message: names the backup when one was
/// made (or already existed) so the user knows nothing was lost.
pub fn describe_backup(path: &Path, result: &std::io::Result<Option<PathBuf>>) -> String {
    match result {
        Ok(Some(backup)) => format!(
            "The file was left in place and a copy was saved to {}.",
            backup.display()
        ),
        Ok(None) => format!(
            "The file was left in place (a copy from an earlier failure already exists beside {}).",
            path.display()
        ),
        Err(e) => format!("The file was left in place (could not copy it aside: {e})."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn backup_is_a_copy_hashed_by_content_and_idempotent() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("stats.yaml");
        std::fs::write(&path, "times_played: [unterminated\n").unwrap();

        let first = backup_unreadable(&path).unwrap().expect("first backup created");
        assert!(first.file_name().unwrap().to_string_lossy().starts_with("stats.yaml.unreadable-"));
        assert_eq!(std::fs::read(&first).unwrap(), std::fs::read(&path).unwrap());

        // Same broken content again: no second copy.
        assert!(backup_unreadable(&path).unwrap().is_none());

        // The original is still there, byte for byte.
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "times_played: [unterminated\n");

        // Different broken content → a distinct backup.
        std::fs::write(&path, "times_played: {also broken\n").unwrap();
        let second = backup_unreadable(&path).unwrap().expect("second backup created");
        assert_ne!(first, second);
    }
}
