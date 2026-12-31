//! Single recursive file walker shared by every subsystem that scans content
//! folders (CLIP indexing, VLM sidecar analysis, character-image discovery).
//!
//! Design: the walker lists *every* regular file under a root, recursively. It
//! deliberately does NOT decide what is "media" or what is "reserved" — that is
//! each consumer's job, via [`is_image`] or a custom filter. One robust walker
//! means no subsystem can accidentally skip a file in a subfolder (e.g. a
//! character `outfit/01/`), and new subsystems get complete coverage for free.
//!
//! The one thing the walker enforces is termination: symlinks are not followed
//! (and symlinked entries are skipped) so a self-referential link can't send
//! the recursion into a cycle.

use std::path::{Path, PathBuf};

use super::paths::relative_normalized;

/// Canonical image extensions (lowercase, no leading dot). Exposed so every
/// image-consuming subsystem filters identically.
///
/// The rule for this list: every entry must DISPLAY in all three web views
/// (WKWebView, WebView2, WebKitGTK) and DECODE for CLIP/VLM analysis
/// (`media::decode`). TIFF is deliberately absent — only macOS can display
/// it, so a TIFF would be indexed, picked, and then fail on Windows/Linux.
/// AVIF displays on macOS 13+, WebView2 and webkit2gtk 2.38+, and decodes via
/// `media::avif`.
pub const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif"];

/// A regular file discovered under a walk root.
#[derive(Debug, Clone)]
pub struct WalkedFile {
    /// Path relative to the walk root, forward-slash normalized
    /// (e.g. `outfit/01/front.png`). Stable across platforms; usable as a key.
    pub relative: String,
    /// Absolute path to the file.
    pub path: PathBuf,
}

/// Recursively list every regular file under `root`.
///
/// Lists *all* files, including dotfiles — consumers are expected to filter
/// (see [`is_image`]). Symlinks are not followed, so the walk always
/// terminates. A missing or unreadable `root` yields an empty list (never
/// errors). Results are sorted by relative path for deterministic ordering.
pub fn walk_files(root: &Path) -> Vec<WalkedFile> {
    // A root that arrives with `/` (the frontend joins folders that way) would
    // give every file a mixed path on Windows.
    let root = &super::native_separators(root.to_path_buf());
    let mut out = Vec::new();
    walk(root, root, &mut out);
    out.sort_by(|a, b| a.relative.cmp(&b.relative));
    out
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<WalkedFile>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };

    for entry in entries.flatten() {
        // `file_type()` from the dir entry does not follow symlinks, so a
        // symlink reports as a symlink rather than its target.
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // Skip symlinks entirely to keep the recursion cycle-free.
        if file_type.is_symlink() {
            continue;
        }

        let path = entry.path();
        if file_type.is_dir() {
            walk(root, &path, out);
        } else if file_type.is_file() {
            if let Some(relative) = relative_normalized(&path, root) {
                out.push(WalkedFile { relative, path });
            }
        }
    }
}

/// Subfolder names that hold non-displayable character assets. Images inside
/// them (LoRA training sets, voice-sample art, embedding scratch, anything in
/// the player's `memories/` — `modules/character_files.rs`) must never
/// surface as `# media:` candidates or get VLM sidecars.
pub const RESERVED_MEDIA_SUBFOLDERS: &[&str] = &["lora", "voice", "embeddings", "memories"];

/// Whether a walk-root-relative path (forward-slash normalized, as produced by
/// [`walk_files`]) traverses a reserved or hidden directory. True when any
/// *directory* component is dot-prefixed or named in
/// [`RESERVED_MEDIA_SUBFOLDERS`] (case-insensitive). The filename itself is
/// not judged here — [`is_image`] already rejects dotfile names.
pub fn is_reserved_media_path(relative: &str) -> bool {
    let mut components = relative.split('/').peekable();
    while let Some(component) = components.next() {
        // Last component is the filename, not a directory.
        if components.peek().is_none() {
            return false;
        }
        if component.starts_with('.')
            || RESERVED_MEDIA_SUBFOLDERS
                .iter()
                .any(|r| component.eq_ignore_ascii_case(r))
        {
            return true;
        }
    }
    false
}

/// Whether a walk-root-relative path (forward-slash normalized) is a reserved
/// thumbnail file: a basename of exactly `thumbnail.<image ext>` (any case).
/// These are authored squares for launcher/selection UI (story cards,
/// character pickers, outfit menus) — never scene media, never CLIP
/// candidates, never VLM-analyzed. Mirror of the frontend
/// `isReservedThumbnail` in `src/lib/mediaService.ts`; consumers apply it
/// beside [`is_reserved_media_path`] per the one-walker invariant.
pub fn is_reserved_thumbnail(relative: &str) -> bool {
    let basename = relative.rsplit('/').next().unwrap_or(relative);
    match basename.split_once('.') {
        Some((stem, ext)) => {
            stem.eq_ignore_ascii_case("thumbnail")
                && IMAGE_EXTENSIONS.iter().any(|e| ext.eq_ignore_ascii_case(e))
        }
        None => false,
    }
}

/// The story-owned cast folder at a story's root (`stories/<story>/characters/`).
/// Story media is the whole story folder EXCEPT this subtree: a cast member's
/// files are character media, included only when that character is loaded
/// (and then indexed from its own root).
pub const STORY_CAST_FOLDER: &str = "characters";

/// Whether `dir` is a story folder: it holds an `.ink` file directly (every
/// loadable story does — `<name>.ink`, `main.ink` or `story.ink`). Character
/// folders hold a `.toml`, never an `.ink`. Consumers that walk an arbitrary
/// root (CLIP indexing, the VLM scan) use this to apply the story-root rule
/// ([`is_story_cast_path`]) without the caller having to say what the root is.
pub fn is_story_root(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().any(|e| {
        e.file_type().map(|t| t.is_file()).unwrap_or(false)
            && e.path()
                .extension()
                .map(|x| x.eq_ignore_ascii_case("ink"))
                .unwrap_or(false)
    })
}

/// Whether a story-root-relative path (forward-slash normalized, as produced by
/// [`walk_files`]) lies inside the story-owned cast folder — i.e. its FIRST
/// component is [`STORY_CAST_FOLDER`] (case-insensitive) and it names a file
/// below it. A deeper `props/characters/x.png` is ordinary story media.
pub fn is_story_cast_path(relative: &str) -> bool {
    match relative.split_once('/') {
        Some((first, rest)) => first.eq_ignore_ascii_case(STORY_CAST_FOLDER) && !rest.is_empty(),
        None => false,
    }
}

/// The folder that holds play data, in a story and in a character
/// (`modules/story_files.rs`, `modules/character_files.rs`).
pub const MEMORIES_FOLDER: &str = "memories";

/// Whether a walk-root-relative path (forward-slash normalized) lies inside a
/// `memories` folder at any depth (case-insensitive). That folder is the
/// app's: a file an author puts there is never media. The filename itself is
/// not judged, so `media/memories.png` is ordinary media.
pub fn is_memories_path(relative: &str) -> bool {
    let mut components = relative.split('/').peekable();
    while let Some(component) = components.next() {
        if components.peek().is_none() {
            return false;
        }
        if component.eq_ignore_ascii_case(MEMORIES_FOLDER) {
            return true;
        }
    }
    false
}

/// Whether a walk-root-relative path is the reserved `thumbnail.<ext>` AT the
/// root (launcher card art for a story, picker art for a character) — not a
/// deeper `outfit/01/thumbnail.png`.
pub fn is_root_thumbnail(relative: &str) -> bool {
    !relative.contains('/') && is_reserved_thumbnail(relative)
}

/// Find the reserved `thumbnail.<ext>` directly in `dir` (not recursive),
/// trying [`IMAGE_EXTENSIONS`] in order. Case-sensitive on the filename as
/// authored contract (`thumbnail.png` etc.); the predicate above stays
/// case-insensitive so odd-case files are still excluded from media.
pub fn find_root_thumbnail(dir: &Path) -> Option<PathBuf> {
    IMAGE_EXTENSIONS
        .iter()
        .map(|ext| dir.join(format!("thumbnail.{ext}")))
        .find(|p| p.is_file())
}

/// Whether a path is a usable image for indexing/analysis.
///
/// Requires a recognized image extension ([`IMAGE_EXTENSIONS`]) AND a
/// non-dotfile name. The dotfile guard rejects junk that carries an image-ish
/// name but isn't real content — macOS AppleDouble sidecars (`._photo.jpg`),
/// `.DS_Store`, editor temp files, and the retired `.clip_index.bin`.
pub fn is_image(path: &Path) -> bool {
    let hidden = path
        .file_name()
        .map(|n| n.to_string_lossy().starts_with('.'))
        .unwrap_or(true);
    if hidden {
        return false;
    }
    path.extension()
        .map(|ext| IMAGE_EXTENSIONS.contains(&ext.to_string_lossy().to_lowercase().as_str()))
        .unwrap_or(false)
}

/// Audio extensions story media may use (lowercase).
pub const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "ogg", "m4a", "flac"];

/// Video extensions story media may use (lowercase).
pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "webm", "mov"];

/// Whether a path is a media file of any kind (image, audio or video) by
/// extension, with the same dotfile guard as [`is_image`]. This is the
/// sidecar-collision test: two media files that share a stem would share a
/// `<stem>.txt` description.
pub fn is_media_file(path: &Path) -> bool {
    if is_image(path) {
        return true;
    }
    let hidden = path
        .file_name()
        .map(|n| n.to_string_lossy().starts_with('.'))
        .unwrap_or(true);
    if hidden {
        return false;
    }
    path.extension()
        .map(|ext| {
            let ext = ext.to_string_lossy().to_lowercase();
            AUDIO_EXTENSIONS.contains(&ext.as_str()) || VIDEO_EXTENSIONS.contains(&ext.as_str())
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_file_covers_images_audio_video_not_sidecars() {
        assert!(is_media_file(Path::new("a/photo.JPG")));
        assert!(is_media_file(Path::new("a/clip.mp4")));
        assert!(is_media_file(Path::new("a/song.flac")));
        assert!(!is_media_file(Path::new("a/photo.txt")));
        assert!(!is_media_file(Path::new("a/.photo.jpg")));
        assert!(!is_media_file(Path::new("a/notes.md")));
    }

    #[test]
    fn walks_recursively_into_subfolders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("root.png"), b"x").unwrap();
        std::fs::create_dir_all(root.join("outfit/01")).unwrap();
        std::fs::write(root.join("outfit/01/front.png"), b"x").unwrap();
        std::fs::write(root.join("outfit/01/back.jpg"), b"x").unwrap();

        let files = walk_files(root);
        let rels: Vec<&str> = files.iter().map(|f| f.relative.as_str()).collect();

        // Forward-slash normalized, deterministic order, fully recursive.
        assert_eq!(rels, vec!["outfit/01/back.jpg", "outfit/01/front.png", "root.png"]);
    }

    /// A root spelled with `/` (the frontend joins folders that way) still
    /// gives each file a path with the OS's own separators.
    #[test]
    fn a_walked_path_uses_the_os_separator_throughout() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("sarah").join("outfit")).unwrap();
        std::fs::write(dir.path().join("sarah").join("outfit").join("front.png"), b"x").unwrap();

        let slashed = PathBuf::from(format!("{}/sarah", dir.path().display()));
        let files = walk_files(&slashed);
        let spelled: PathBuf = [dir.path(), Path::new("sarah"), Path::new("outfit"), Path::new("front.png")]
            .iter()
            .collect();

        assert_eq!(files.len(), 1);
        assert_eq!(files[0].relative, "outfit/front.png");
        assert_eq!(files[0].path.to_string_lossy(), spelled.to_string_lossy());
    }

    #[test]
    fn lists_everything_then_is_image_filters() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("photo.jpg"), b"x").unwrap();
        std::fs::write(root.join("notes.txt"), b"x").unwrap();
        std::fs::write(root.join(".DS_Store"), b"x").unwrap();
        std::fs::write(root.join("._photo.jpg"), b"x").unwrap(); // AppleDouble junk
        std::fs::write(root.join(".clip_index.bin"), b"x").unwrap();

        // The walker presents every file, dotfiles included.
        let all = walk_files(root);
        assert_eq!(all.len(), 5, "walker lists all files including dotfiles");

        // The shared image filter rejects non-images and dotfile junk.
        let images: Vec<&str> = all
            .iter()
            .filter(|f| is_image(&f.path))
            .map(|f| f.relative.as_str())
            .collect();
        assert_eq!(images, vec!["photo.jpg"]);
    }

    #[test]
    fn missing_root_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("does-not-exist");
        assert!(walk_files(&missing).is_empty());
    }

    #[test]
    fn reserved_media_paths_are_detected() {
        // Reserved directory components, at any depth, case-insensitive.
        assert!(is_reserved_media_path("lora/training_001.png"));
        assert!(is_reserved_media_path("LoRA/set/img.png"));
        assert!(is_reserved_media_path("outfit/01/voice/sample.png"));
        assert!(is_reserved_media_path("embeddings/x.png"));
        assert!(is_reserved_media_path("memories/stray.png"));
        // Hidden directory components.
        assert!(is_reserved_media_path(".cache/thumb.png"));
        assert!(is_reserved_media_path("outfit/.thumbs/a.jpg"));
        // Plain content paths pass, including reserved-ish *filenames*.
        assert!(!is_reserved_media_path("front.png"));
        assert!(!is_reserved_media_path("outfit/01/front.png"));
        assert!(!is_reserved_media_path("lora.png"));
        assert!(!is_reserved_media_path("outfit/lorawork.png"));
    }

    #[test]
    fn reserved_thumbnails_are_detected() {
        // Exact basename `thumbnail.<image ext>`, any case, any depth.
        assert!(is_reserved_thumbnail("thumbnail.png"));
        assert!(is_reserved_thumbnail("Thumbnail.JPG"));
        assert!(is_reserved_thumbnail("outfit/01/thumbnail.webp"));
        // Not thumbnails: other names, non-image extensions, compound stems.
        assert!(!is_reserved_thumbnail("thumbnails.png"));
        assert!(!is_reserved_thumbnail("thumbnail.txt"));
        assert!(!is_reserved_thumbnail("thumbnail.old.png"));
        assert!(!is_reserved_thumbnail("front.png"));
        assert!(!is_reserved_thumbnail("thumbnail"));
    }

    #[test]
    fn memories_paths_are_any_folder_named_memories() {
        assert!(is_memories_path("memories/story.mv2"));
        assert!(is_memories_path("memories/flashback.png"));
        assert!(is_memories_path("Memories/deep/a.png"));
        assert!(is_memories_path("media/memories/a.png"));
        assert!(is_memories_path("characters/bob/memories/memory.mv2"));

        assert!(!is_memories_path("memories")); // a file, not a folder
        assert!(!is_memories_path("media/memories.png"));
        assert!(!is_memories_path("media/old_memories/a.png"));
    }

    #[test]
    fn story_cast_paths_are_only_the_top_level_characters_folder() {
        assert!(is_story_cast_path("characters/bob/front.png"));
        assert!(is_story_cast_path("Characters/bob/outfit/01/a.png"));
        assert!(is_story_cast_path("characters/stray.png"));
        // A deeper folder named characters is the author's own organization.
        assert!(!is_story_cast_path("props/characters/bob.png"));
        assert!(!is_story_cast_path("media/characters/x.png"));
        // A root FILE named like the folder is not inside it.
        assert!(!is_story_cast_path("characters"));
        assert!(!is_story_cast_path("characters.png"));
    }

    #[test]
    fn root_thumbnail_is_only_at_the_root() {
        assert!(is_root_thumbnail("thumbnail.png"));
        assert!(is_root_thumbnail("THUMBNAIL.jpg"));
        assert!(!is_root_thumbnail("media/thumbnail.png"));
        assert!(!is_root_thumbnail("front.png"));
    }

    #[test]
    fn story_root_is_detected_by_a_top_level_ink_file() {
        let dir = tempfile::tempdir().unwrap();
        let story = dir.path().join("demo");
        let character = dir.path().join("bob");
        std::fs::create_dir_all(story.join("scenes")).unwrap();
        std::fs::create_dir_all(&character).unwrap();
        std::fs::write(story.join("demo.ink"), b"-> END").unwrap();
        std::fs::write(character.join("bob.toml"), b"name = \"Bob\"").unwrap();
        assert!(is_story_root(&story));
        assert!(!is_story_root(&character));
        // Only a DIRECT .ink counts: a subfolder of a story is not a story root.
        assert!(!is_story_root(&story.join("scenes")));
        assert!(!is_story_root(&dir.path().join("missing")));
    }
}
