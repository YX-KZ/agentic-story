//! Tauri command handlers
//!
//! All Tauri commands are defined here and registered in lib.rs

pub mod analysis_commands;
pub mod breadcrumb_commands;
pub mod character_library_commands;
pub mod fs_commands;
pub mod llm_commands;
pub mod media_commands;
pub mod memory_commands;
pub mod module_commands;
pub mod prompt_commands;
pub mod save_commands;
/// On-device dictation. The engine (Apple SpeechAnalyzer) is macOS-only, but
/// the module compiles everywhere and reports itself unavailable off macOS —
/// that keeps the `generate_handler!` list free of `cfg` attributes.
pub mod speech_commands;
pub mod story_stats_commands;
