//! Module system for Characters, Stories, and Games
//!
//! Provides loaders and validators for the three-pillar content system.
//!
//! # Directory Structure
//!
//! ```text
//! characters/          # Character personalities (TOML + images)
//!   aria_vale_base/
//!     aria_vale_base.toml  # Character definition (or character.toml)
//!     portrait.png         # Images
//!     portrait.txt         # Image descriptions
//!     memories/            # Memories & Experiences (character_files.rs)
//!       memory.mv2         # Conversation memory
//!       state.yml          # Relationship + custom stats
//!
//! stories/             # Story narratives (Ink scripts)
//!   murdermystery/
//!     murdermystery.ink  # Story script with embedded metadata
//!     media/             # Hidden assets
//!       clue.png
//!     memories/          # Play data (story_files.rs)
//!       story.mv2        # Session log
//!       stats.yaml       # Story stats
//! ```

pub mod character;
pub mod character_check;
pub mod character_files;
pub mod character_state;
pub mod story;
pub mod story_files;

pub use character::{
    load_character, materialize_inline_character, resolve_character_dir, scan_characters,
    strip_generated_marker, Character, CharacterDefinition, CharacterImage,
    CharacterIndexEntry, InlineSlotInput, MaterializeOutcome, MaterializeReport,
};
pub use character_state::{CharacterState, Memory, Relationship, TraitModification};
pub use story::{
    load_story, scan_stories, story_content_hash, story_content_hash_with_includes, MediaType,
    ScriptSchemaCompatibility, ScriptSchemaStatus, Story, StoryInclude, StoryIncludeProblem,
    StoryIndexEntry, StoryMedia, StoryMetadata,
};
