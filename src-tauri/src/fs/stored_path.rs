//! The one way a path inside the user folder is written to disk and read back.
//!
//! The user folder can be moved (another drive, a NAS — `user_folder.rs`), so
//! nothing the app persists may hold an absolute path into it. Everything that
//! saves a path (settings, the skip list, download records, …) stores it
//! relative to a root with `/` separators via [`to_stored`], and turns it back
//! into a real path via [`resolve`]. Roots are `AppPaths::content_root` or
//! `AppPaths::models`; `AppPaths` has one-line wrappers for both.
//!
//! A path outside the root (a model the player keeps elsewhere and typed into
//! `models.yml`) is stored as-is: absolute, and resolved as-is.
//!
//! [`rebase`] repairs values written before this rule, or under the folder's
//! old location: an absolute path that points into a previous root is
//! re-pointed at the current one when the same file exists here. Stores call it
//! on load, so a moved folder heals itself the first time it is read.
//!
//! The old location may have been on another OS (a folder carried from a Mac to
//! a PC or back), so "absolute" here means [`is_absolute_anywhere`], not
//! `Path::is_absolute`, which only knows the running platform's shape.

use std::path::{Component, Path, PathBuf};

/// Whether `stored` is an absolute path on any platform: `/Users/…` (which
/// Windows does not call absolute), `C:\…` or `\\server\share\…` (which macOS
/// and Linux take for a relative name).
pub fn is_absolute_anywhere(stored: &str) -> bool {
    stored.starts_with(['/', '\\'])
        || matches!(stored.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

/// `path` as it should be persisted: relative to `root` with `/` separators
/// when it is inside `root`, otherwise the absolute path unchanged.
pub fn to_stored(path: &Path, root: &Path) -> String {
    if !path.is_absolute() {
        return normalize_relative(&path.to_string_lossy());
    }
    if let Some(rel) = strip_root(path, root) {
        return rel;
    }
    path.to_string_lossy().into_owned()
}

/// The real path for a persisted value: relative values hang off `root`
/// (with the OS's own separators, since this path is shown to the user),
/// absolute ones are used as written.
pub fn resolve(stored: &str, root: &Path) -> PathBuf {
    let path = Path::new(stored);
    if path.is_absolute() {
        return path.to_path_buf();
    }
    super::native_separators(root.join(normalize_relative(stored)))
}

/// Normalize a persisted value against the CURRENT root, repairing an absolute
/// path left over from an earlier location of the folder.
///
/// * relative → normalized (`\` → `/`, no leading `./`)
/// * absolute inside `root` → relative
/// * absolute elsewhere (on this OS or another), and the same trailing path
///   exists under `root` → that relative path (longest match wins), so a copied
///   folder uses its own files rather than the old ones, even while the old
///   drive is still mounted
/// * otherwise → unchanged (a file the player keeps outside the folder)
pub fn rebase(stored: &str, root: &Path) -> String {
    if !is_absolute_anywhere(stored) {
        return normalize_relative(stored);
    }
    let path = Path::new(stored);
    if let Some(rel) = strip_root(path, root) {
        return rel;
    }
    // A Windows path read on Unix is one long file name until `\` is a
    // separator. A path native to this OS is left alone.
    let portable = if path.is_absolute() {
        stored.to_string()
    } else {
        stored.replace('\\', "/")
    };
    let parts: Vec<&std::ffi::OsStr> = Path::new(&portable)
        .components()
        .filter_map(|c| match c {
            Component::Normal(part) => Some(part),
            _ => None,
        })
        .collect();
    for start in 0..parts.len() {
        let suffix: PathBuf = parts[start..].iter().collect();
        if root.join(&suffix).exists() {
            return normalize_relative(&suffix.to_string_lossy());
        }
    }
    stored.to_string()
}

/// How far apart two modification times (whole seconds) may be and still be
/// the same file. A copied folder keeps mtimes (Finder, Explorer, `rsync -a`),
/// but exFAT/FAT store them in 2-second steps and some network shares round
/// too; an exact match would make every cache built before a move look stale.
pub const MTIME_TOLERANCE_SECS: i64 = 2;

/// Whether a cached `(size, mtime_secs)` stamp still describes the file —
/// the one rule every cache keyed on size + mtime uses.
pub fn same_file_stamp(cached: (u64, i64), current: (u64, i64)) -> bool {
    cached.0 == current.0 && (cached.1 - current.1).abs() <= MTIME_TOLERANCE_SECS
}

fn strip_root(path: &Path, root: &Path) -> Option<String> {
    if let Ok(rel) = path.strip_prefix(root) {
        return Some(normalize_relative(&rel.to_string_lossy()));
    }
    // Same folder spelled differently (macOS /var vs /private/var, a symlinked
    // mount point): compare canonical forms when both exist.
    let (Ok(path), Ok(root)) = (path.canonicalize(), root.canonicalize()) else {
        return None;
    };
    path.strip_prefix(&root)
        .ok()
        .map(|rel| normalize_relative(&rel.to_string_lossy()))
}

fn normalize_relative(s: &str) -> String {
    let s = s.replace('\\', "/");
    let mut s = s.as_str();
    while let Some(rest) = s.strip_prefix("./") {
        s = rest;
    }
    s.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn stores_relative_inside_the_root_and_absolute_outside() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("models");
        let inside = root.join("gemma").join("x.gguf");
        assert_eq!(to_stored(&inside, &root), "gemma/x.gguf");
        assert_eq!(resolve("gemma/x.gguf", &root), inside);

        let outside = dir.path().join("elsewhere").join("y.gguf");
        let stored = to_stored(&outside, &root);
        assert_eq!(Path::new(&stored), outside);
        assert_eq!(resolve(&stored, &root), outside);

        assert_eq!(to_stored(Path::new("./a\\b.gguf"), &root), "a/b.gguf");
    }

    #[test]
    fn rebases_a_moved_folder() {
        let dir = tempfile::tempdir().unwrap();
        let old_root = dir.path().join("Documents/AgenticStory/models");
        let new_root = dir.path().join("nas/AgenticStory/models");
        let old_file = old_root.join("gemma/x.gguf");
        touch(&old_file);
        touch(&new_root.join("gemma/x.gguf"));

        // Old drive still there: the copy in the current folder wins.
        assert_eq!(rebase(&old_file.to_string_lossy(), &new_root), "gemma/x.gguf");
        // Already current / relative: normalized only.
        assert_eq!(rebase(&new_root.join("gemma/x.gguf").to_string_lossy(), &new_root), "gemma/x.gguf");
        assert_eq!(rebase("gemma\\x.gguf", &new_root), "gemma/x.gguf");

        // Nothing matching here: a file kept outside the folder stays put.
        let external = dir.path().join("external/z.gguf");
        touch(&external);
        assert_eq!(rebase(&external.to_string_lossy(), &new_root), external.to_string_lossy());
    }

    #[test]
    fn rebases_a_folder_carried_from_another_os() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("AgenticStory");
        touch(&root.join("characters/vale/front.png"));
        for old in [
            "/Volumes/old drive/AgenticStory/characters/vale/front.png",
            r"D:\Games\AgenticStory\characters\vale\front.png",
            "D:/Games/AgenticStory/characters/vale/front.png",
            r"\\nas\share\AgenticStory\characters\vale\front.png",
        ] {
            assert_eq!(rebase(old, &root), "characters/vale/front.png", "{old}");
        }
        // Nothing matching here: left exactly as written.
        for gone in ["/Volumes/old drive/z.gguf", r"D:\Games\z.gguf"] {
            assert_eq!(rebase(gone, &root), gone);
        }
    }

    #[test]
    fn rebase_prefers_the_longest_match() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("new");
        touch(&root.join("characters/vale/outfit/01/front.png"));
        touch(&root.join("front.png"));
        let old = dir.path().join("old/characters/vale/outfit/01/front.png");
        assert_eq!(
            rebase(&old.to_string_lossy(), &root),
            "characters/vale/outfit/01/front.png"
        );
    }

    /// The stored form keeps `/`; the resolved path is spelled the way the OS
    /// spells it, because it is shown to the user.
    #[test]
    fn a_resolved_path_uses_the_os_separator_throughout() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let spelled: PathBuf = [root, Path::new("analysis"), Path::new("clip"), Path::new("visual.onnx")]
            .iter()
            .collect();
        assert_eq!(
            resolve("analysis/clip/visual.onnx", root).to_string_lossy(),
            spelled.to_string_lossy()
        );
    }
}
