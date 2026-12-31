//! File system and configuration module
//!
//! Provides:
//! - Path management (development, portable, production modes, and the
//!   user-folder pointer that moves the production folder elsewhere)
//! - Settings load/save
//! - Directory listing for modules

pub mod atomic;
pub mod breadcrumb;
pub mod model_registry;
pub mod paths;
pub mod quarantine;
pub mod seed;
pub mod settings;
pub mod stored_path;
pub mod user_folder;
pub mod walk;

pub use atomic::{write_atomic, write_atomic_str};
pub use model_registry::{
    get_models_config, resolve_models, write_models_template_if_missing,
};
pub use paths::{
    entry_kind, get_paths, init_paths, linked_file_error, native_separators, relative_normalized,
    validate_path_component, AppPaths, PathError, EntryKind,
};
pub use seed::seed_default_content;
pub use settings::{
    get_settings, update_settings, Settings, SettingsError, SpeculativeDecoding,
};
pub use walk::{
    find_root_thumbnail, is_image, is_media_file, is_memories_path, is_reserved_media_path,
    is_reserved_thumbnail, is_root_thumbnail, is_story_cast_path, is_story_root, walk_files,
    MEMORIES_FOLDER, RESERVED_MEDIA_SUBFOLDERS, STORY_CAST_FOLDER,
};
