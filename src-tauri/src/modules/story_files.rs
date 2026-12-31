//! Where a story's play data lives inside its folder.
//!
//! A story folder holds two kinds of file. What the writer made: the `.ink`
//! files, media, descriptions, `image_vectors.bin`. And what play produces:
//! the session log and the story's stats. The second kind lives in a
//! fixed-name subfolder, the same way a character's does
//! (`modules/character_files.rs`), so a story is shared by leaving out every
//! `memories/` folder:
//!
//! ```text
//! closing_time/
//!   closing_time.ink            ← the story
//!   media/…
//!   characters/<slot>/memories/ ← a cast member's own memories (not these)
//!   memories/
//!     story.mv2                 ← session log (+ .idx, .embeddings.bin)
//!     stats.yaml                ← STORY_STAT counters, achievements
//! ```
//!
//! The story's `memories/` and a cast member's `memories/` are separate: the
//! first is what happened in this story, the second is what that character
//! remembers. Nothing here reads or writes a cast member's folder.
//!
//! `memories/` belongs to the app. A media file put there is never story
//! media ([`crate::fs::is_memories_path`]); [`media_in_memories`] finds such
//! files so the author can be told.

use std::path::{Path, PathBuf};

use super::character_files::MEMORIES_DIR;

/// The story's session log. Its `.idx` snapshot and `.embeddings.bin` cache
/// are derived from this path by suffix.
pub const STORY_MEMORY_FILE: &str = "story.mv2";
/// STORY_STAT counters, texts, achievements and lifetime bookkeeping.
pub const STORY_STATS_FILE: &str = "stats.yaml";

/// `{story_dir}/memories/`.
pub fn story_memories_dir(story_dir: &Path) -> PathBuf {
    story_dir.join(MEMORIES_DIR)
}

/// `{story_dir}/memories/story.mv2`.
pub fn story_memory_path(story_dir: &Path) -> PathBuf {
    story_memories_dir(story_dir).join(STORY_MEMORY_FILE)
}

/// `{story_dir}/memories/stats.yaml`.
pub fn story_stats_path(story_dir: &Path) -> PathBuf {
    story_memories_dir(story_dir).join(STORY_STATS_FILE)
}

/// Media files sitting in a story's `memories/` folder, as paths relative to
/// the story folder. They are never shown or indexed: the folder is the
/// app's. The story's own cast (`characters/`) is not looked at here; a cast
/// member's folder is checked as a character.
pub fn media_in_memories(story_dir: &Path) -> Vec<String> {
    crate::fs::walk_files(story_dir)
        .into_iter()
        .filter(|file| {
            !crate::fs::is_story_cast_path(&file.relative)
                && crate::fs::is_memories_path(&file.relative)
                && crate::fs::is_media_file(&file.path)
        })
        .map(|file| file.relative)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn play_data_paths_are_inside_memories() {
        let story = Path::new("stories").join("closing_time");
        assert_eq!(story_memory_path(&story), story.join("memories").join("story.mv2"));
        assert_eq!(story_stats_path(&story), story.join("memories").join("stats.yaml"));
    }

    #[test]
    fn finds_media_dropped_in_the_story_memories_folder_only() {
        let root = tempdir().unwrap();
        let story = root.path().join("closing_time");
        touch(&story.join("closing_time.ink"));
        touch(&story.join("media/old_photo.jpg"));
        // The app's own files are not media.
        touch(&story_memory_path(&story));
        touch(&story_stats_path(&story));
        // Dropped in by hand.
        touch(&story.join("memories/flashback.png"));
        touch(&story.join("memories/theme.ogg"));
        // A cast member's folder is that character's business.
        touch(&story.join("characters/mara/memories/stray.png"));

        assert_eq!(
            media_in_memories(&story),
            vec!["memories/flashback.png".to_string(), "memories/theme.ogg".to_string()]
        );
    }
}
