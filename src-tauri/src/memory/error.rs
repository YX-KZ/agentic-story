use std::borrow::Cow;
use std::path::PathBuf;

/// Result alias used throughout the memory crate.
pub type Result<T> = std::result::Result<T, MemoryError>;

/// Canonical error surface for the memory storage engine.
#[derive(Debug, thiserror::Error)]
pub enum MemoryError {
    #[error("I/O error: {source}")]
    Io {
        source: std::io::Error,
        path: Option<PathBuf>,
    },

    #[error("Serialization error: {0}")]
    Encode(#[from] bincode::error::EncodeError),

    #[error("Deserialization error: {0}")]
    Decode(#[from] bincode::error::DecodeError),

    #[error("Lock acquisition failed: {0}")]
    Lock(String),

    #[error("Checksum mismatch while validating {context}")]
    ChecksumMismatch { context: &'static str },

    #[error("Header validation failed: {reason}")]
    InvalidHeader { reason: Cow<'static, str> },

    /// The file is a `.mv2` of another major version. Never recreated; the
    /// caller keeps a quarantine copy and refuses to save over it.
    #[error("{message}")]
    UnsupportedFormat {
        found_major: u8,
        found_minor: u8,
        message: String,
    },

    #[error("Invalid record at offset {offset}: {reason}")]
    InvalidRecord {
        offset: u64,
        reason: Cow<'static, str>,
    },

    #[error("Index snapshot rejected: {reason}")]
    InvalidSnapshot { reason: Cow<'static, str> },

    #[error("Auxiliary file detected: {path:?}")]
    AuxiliaryFileDetected { path: PathBuf },

    #[error("Invalid frame {frame_id}: {reason}")]
    InvalidFrame { frame_id: u64, reason: &'static str },

    #[error("Frame {frame_id} was not found")]
    FrameNotFound { frame_id: u64 },

    #[error("Operation requires an open (writable) memory")]
    RequiresOpen,

    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),

    /// An existing store this build refuses to load, as the player sees it:
    /// the kind first ([`UnreadableKind::label`]), then which file and why.
    /// Built by the session open (`session.rs`) from the low-level error.
    #[error("{}: {file} — {detail}. {note}", kind.label())]
    UnreadableStore {
        kind: UnreadableKind,
        /// Short name: `<folder>/<file>.mv2`.
        file: String,
        detail: String,
        /// What happened to the file (left untouched, copy kept).
        note: String,
    },
}

/// Why an existing `.mv2` can't be loaded. Each kind is refused the same way
/// (never loaded, never recreated, a copy kept); the kind is what the warning
/// tells the player.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnreadableKind {
    /// Another major format: an older pre-release file, or one from a newer
    /// build. Needs a converter (or a newer app), not a repair.
    WrongVersion,
    /// The header's checksum doesn't match its bytes: damaged on disk.
    ChecksumFailed,
    /// Not a readable store at all: wrong start bytes, cut short, or
    /// inconsistent version fields.
    Corrupt,
}

impl UnreadableKind {
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::WrongVersion => "Wrong version",
            Self::ChecksumFailed => "Checksum failed",
            Self::Corrupt => "Memory file corrupt",
        }
    }
}

impl MemoryError {
    /// The kind of "this file is not a store this build can read", if this is
    /// one — the caller quarantines a copy and never recreates the file.
    #[must_use]
    pub fn unreadable_kind(&self) -> Option<UnreadableKind> {
        match self {
            Self::UnsupportedFormat { .. } => Some(UnreadableKind::WrongVersion),
            Self::ChecksumMismatch { context: "header" } => Some(UnreadableKind::ChecksumFailed),
            Self::InvalidHeader { .. } => Some(UnreadableKind::Corrupt),
            Self::UnreadableStore { kind, .. } => Some(*kind),
            _ => None,
        }
    }

    /// True for errors that mean "this file is not a store this build can
    /// read" — the caller quarantines a copy and never recreates the file.
    #[must_use]
    pub fn is_unreadable_store(&self) -> bool {
        self.unreadable_kind().is_some()
    }
}

impl From<std::io::Error> for MemoryError {
    fn from(source: std::io::Error) -> Self {
        Self::Io { source, path: None }
    }
}
