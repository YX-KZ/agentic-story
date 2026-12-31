//! Transparency system for logging and auditing all app operations
//!
//! This module provides the foundation for the Transparency Pane, which shows
//! users exactly what the app is doing at all times (LLM calls, file operations, etc.)

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};

/// Categories of operations for traffic light classification
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    /// LLM operations (local or remote)
    Llm,
    /// File read operations
    DiskRead,
    /// File write operations
    DiskWrite,
    /// Network operations (model downloads, remote APIs)
    Network,
    /// Ink story engine operations
    Ink,
    /// System operations (app lifecycle, settings)
    System,
    /// Media analysis operations (CLIP search, VLM descriptions)
    Media,
    /// Memory system activity (salient writes, recalls, compaction).
    /// Entries that touch disk carry `details.disk: "read" | "write"` so the
    /// frontend still lights the disk lamp. Memory writes inside the user
    /// folder are Safe (green) — intentional, local, user-owned. The `.mv2`
    /// stores are read only by this program and must NEVER be transmitted
    /// over the network (the frontend forces a red lamp if a network entry
    /// ever references one).
    Memory,
    /// On-device dictation.
    ///
    /// Always Safe: macOS 26's SpeechAnalyzer has no cloud code path, so audio
    /// physically cannot leave the machine, and we refuse to record at all if
    /// the local model is unavailable rather than degrading to anything
    /// networked. Every recording is bracketed by a `mic_open` / `mic_close`
    /// pair so the pane shows exactly when the microphone was live — if you
    /// ever see an open without a matching close, that is a bug worth chasing.
    /// The one-time model asset install is logged under `Network` instead,
    /// because it genuinely is one.
    Speech,
}

/// Emitter diagnostic severity. The pane computes privacy colors separately:
/// local diagnostics do not imply outside contact or a privacy violation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    /// Normal operation
    Safe,
    /// Informational diagnostic
    Info,
    /// Warning diagnostic (not necessarily a privacy event)
    Warning,
}

/// A single transparency log entry
///
/// Emitted as a Tauri event to the frontend for real-time display.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransparencyLogEntry {
    /// ISO 8601 timestamp with millisecond precision
    pub timestamp: String,

    /// Category for filtering and traffic light
    pub category: Category,

    /// Original diagnostic severity, retained in details/export
    pub severity: Severity,

    /// Source component (e.g., "simple_completion", "character_prompt")
    pub source: String,

    /// Human-readable message (shown in log list)
    pub message: String,

    /// Structured details (shown on expand/hover)
    pub details: Value,
}

impl TransparencyLogEntry {
    /// Create a new log entry with the current timestamp
    pub fn new(
        category: Category,
        severity: Severity,
        source: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            timestamp: Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(),
            category,
            severity,
            source: source.into(),
            message: message.into(),
            details: Value::Null,
        }
    }

    /// Add structured details to the entry
    pub fn with_details(mut self, details: Value) -> Self {
        self.details = details;
        self
    }
}

/// Event name for transparency log entries
pub const TRANSPARENCY_LOG_EVENT: &str = "transparency://log";

/// Classify a file-system path's severity.
///
/// Safe if the path is inside the app's content root (characters/, stories/,
/// models/, userdata/).  Warning if it reaches outside — the user should know
/// the app is touching files they didn't explicitly share with it.
pub fn classify_path_severity(path: &std::path::Path) -> Severity {
    let paths = crate::fs::get_paths();
    // The user-folder pointer (and its set-aside copy) live in the default
    // folder, outside a redirected content root, but they are the app's own.
    let pointer = paths.user_folder_pointer();
    if path.starts_with(&paths.content_root)
        || path == pointer
        || path == paths.default_root.join(crate::fs::user_folder::SET_ASIDE_FILE)
    {
        Severity::Safe
    } else {
        Severity::Warning
    }
}

/// Explicit path-boundary evidence for the UI; an ordinary disk warning (for
/// example a failed checksum) must never masquerade as unauthorized access.
fn disk_details(path: &std::path::Path, details: Value) -> Value {
    let mut details = match details {
        Value::Object(details) => details,
        Value::Null => serde_json::Map::new(),
        other => serde_json::Map::from_iter([("context".into(), other)]),
    };
    details.insert("path".into(), path.display().to_string().into());
    details.insert("disk_access".into(), if classify_path_severity(path) == Severity::Safe {
        "intended"
    } else {
        "unauthorized"
    }.into());
    Value::Object(details)
}

/// Extension trait for emitting transparency logs via Tauri AppHandle
pub trait TransparencyEmitter {
    /// Emit a transparency log entry to the frontend
    fn emit_transparency_log(&self, entry: TransparencyLogEntry) -> Result<(), String>;

    /// Convenience method to log an LLM operation
    fn log_llm(&self, source: &str, message: &str, details: Value) -> Result<(), String> {
        self.emit_transparency_log(
            TransparencyLogEntry::new(Category::Llm, Severity::Safe, source, message)
                .with_details(details),
        )
    }

    /// Log a disk read — severity is Safe if path is inside the app folder, Warning otherwise.
    fn log_disk_read(&self, source: &str, path: &std::path::Path, message: &str, details: Value) -> Result<(), String> {
        self.emit_transparency_log(
            TransparencyLogEntry::new(Category::DiskRead, classify_path_severity(path), source, message)
                .with_details(disk_details(path, details)),
        )
    }

    /// Log a disk write — severity is Safe if path is inside the app folder, Warning otherwise.
    fn log_disk_write(&self, source: &str, path: &std::path::Path, message: &str, details: Value) -> Result<(), String> {
        self.emit_transparency_log(
            TransparencyLogEntry::new(Category::DiskWrite, classify_path_severity(path), source, message)
                .with_details(disk_details(path, details)),
        )
    }
}

impl<R: tauri::Runtime> TransparencyEmitter for AppHandle<R> {
    fn emit_transparency_log(&self, entry: TransparencyLogEntry) -> Result<(), String> {
        self.emit(TRANSPARENCY_LOG_EVENT, entry)
            .map_err(|e| format!("Failed to emit transparency log: {}", e))
    }
}

/// Truncate a string for preview, adding "..." if truncated.
/// Safe for multi-byte UTF-8 characters (e.g., em dash, emoji).
pub fn preview_string(s: &str, max_len: usize) -> String {
    if s.len() <= max_len {
        s.to_string()
    } else {
        let end = max_len.saturating_sub(3);
        // Walk back to a char boundary so we don't split a multi-byte character
        let end = s.floor_char_boundary(end);
        format!("{}...", &s[..end])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_log_entry_serialization() {
        let entry =
            TransparencyLogEntry::new(Category::Llm, Severity::Safe, "test_source", "Test message")
                .with_details(serde_json::json!({
                    "key": "value"
                }));

        let json = serde_json::to_string(&entry).unwrap();
        assert!(json.contains("\"category\":\"llm\""));
        assert!(json.contains("\"severity\":\"safe\""));
        assert!(json.contains("\"source\":\"test_source\""));
    }

    #[test]
    fn test_preview_string() {
        assert_eq!(preview_string("short", 10), "short");
        assert_eq!(preview_string("this is a long string", 10), "this is...");
    }
}
