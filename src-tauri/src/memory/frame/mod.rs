//! Simplified Frame struct for Agentic Story memory storage.
//!
//! Adapted from Memvid v2.0.139 (memvid-core, Apache-2.0) `src/types/frame.rs` — drops document-ingestion
//! fields (anchor_ts, anchor_source, chunk_manifest, source_sha256, source_path,
//! enrichment_state, content_dates, canonical_length, uri, title, metadata, labels).

pub mod builder;
pub mod kinds;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub use builder::FrameBuilder;
pub use kinds::AgenticFrameKind;

/// Frame IDs are dense u64 indexes into the frame list.
pub type FrameId = u64;

/// Encoding used for the canonical payload bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CanonicalEncoding {
    Plain,
    Zstd,
}

impl CanonicalEncoding {
    #[must_use]
    pub const fn from_byte(value: u8) -> Self {
        match value {
            1 => CanonicalEncoding::Zstd,
            _ => CanonicalEncoding::Plain,
        }
    }

    #[must_use]
    pub const fn as_byte(self) -> u8 {
        match self {
            CanonicalEncoding::Plain => 0,
            CanonicalEncoding::Zstd => 1,
        }
    }
}

impl Default for CanonicalEncoding {
    fn default() -> Self {
        Self::Plain
    }
}

impl Serialize for CanonicalEncoding {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_u32(u32::from(self.as_byte()))
    }
}

impl<'de> Deserialize<'de> for CanonicalEncoding {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = u32::deserialize(deserializer)?;
        Ok(CanonicalEncoding::from_byte((value & 0xFF) as u8))
    }
}

/// Marker describing the lifecycle state of a frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FrameStatus {
    Active,
    Superseded,
    Deleted,
}

impl Default for FrameStatus {
    fn default() -> Self {
        Self::Active
    }
}

/// Role attributed to a frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FrameRole {
    #[default]
    Document,
    DocumentChunk,
}

/// The in-memory frame entry: what the log's `Frame` record carries, plus
/// where its payload sits in the file and the status that later `Supersede`
/// / `Tombstone` records (or a superseding frame) gave it. The frame list is
/// rebuilt from the log on open and cached in the derived `.mv2.idx`
/// snapshot (positional bincode of this struct — the snapshot is derived, so
/// a shape change here only costs a rebuild, never a memory).
///
/// Simplified from memvid's Frame — drops document-ingestion fields and
/// keeps only what Agentic Story needs for memory storage. There is no
/// payload checksum field: the record's blake3 covers the payload on disk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub id: FrameId,
    pub timestamp: i64,
    pub kind: Option<String>,
    /// Absolute file offset of the stored payload bytes (inside the frame's
    /// record). `0` when the payload is empty.
    pub payload_offset: u64,
    pub payload_length: u64,
    #[serde(default)]
    pub canonical_encoding: CanonicalEncoding,
    #[serde(default)]
    pub search_text: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub extra_metadata: BTreeMap<String, String>,
    #[serde(default)]
    pub role: FrameRole,
    #[serde(default)]
    pub parent_id: Option<FrameId>,
    #[serde(default)]
    pub status: FrameStatus,
    #[serde(default)]
    pub supersedes: Option<FrameId>,
    #[serde(default)]
    pub superseded_by: Option<FrameId>,
}

/// Input for inserting a new frame via `MemoryStore::put_frame`.
#[derive(Debug, Clone)]
pub struct FrameInsert {
    pub payload: Vec<u8>,
    pub kind: Option<String>,
    pub timestamp: Option<i64>,
    pub search_text: Option<String>,
    pub tags: Vec<String>,
    pub extra_metadata: BTreeMap<String, String>,
    pub role: FrameRole,
    pub parent_id: Option<FrameId>,
    pub supersedes: Option<FrameId>,
    pub compress: bool,
}

impl Default for FrameInsert {
    fn default() -> Self {
        Self {
            payload: Vec::new(),
            kind: None,
            timestamp: None,
            search_text: None,
            tags: Vec::new(),
            extra_metadata: BTreeMap::new(),
            role: FrameRole::Document,
            parent_id: None,
            supersedes: None,
            compress: false,
        }
    }
}

impl FrameInsert {
    /// Create a new insert with the given payload.
    pub fn new(payload: Vec<u8>) -> Self {
        Self {
            payload,
            ..Default::default()
        }
    }

    /// Set the kind string (e.g. "agentic:dialogue:utterance").
    pub fn kind(mut self, kind: impl Into<String>) -> Self {
        self.kind = Some(kind.into());
        self
    }

    /// Set the timestamp (Unix epoch seconds). If not set, current time is used.
    pub fn timestamp(mut self, ts: i64) -> Self {
        self.timestamp = Some(ts);
        self
    }

    /// Set search text for indexing.
    pub fn search_text(mut self, text: impl Into<String>) -> Self {
        self.search_text = Some(text.into());
        self
    }

    /// Add a tag.
    pub fn tag(mut self, tag: impl Into<String>) -> Self {
        self.tags.push(tag.into());
        self
    }

    /// Add an extra metadata key-value pair.
    pub fn meta(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.extra_metadata.insert(key.into(), value.into());
        self
    }

    /// Set the parent frame ID.
    pub fn parent(mut self, id: FrameId) -> Self {
        self.parent_id = Some(id);
        self
    }

    /// Mark this frame as superseding another.
    pub fn supersedes(mut self, id: FrameId) -> Self {
        self.supersedes = Some(id);
        self
    }

    /// Enable Zstd compression for the payload.
    pub fn compress(mut self) -> Self {
        self.compress = true;
        self
    }

    /// Store a JSON-serializable value as the payload.
    pub fn payload_json<T: serde::Serialize>(
        mut self,
        value: &T,
    ) -> std::result::Result<Self, serde_json::Error> {
        self.payload = serde_json::to_vec(value)?;
        Ok(self)
    }
}

// ---------------------------------------------------------------------------
// Witness visibility on Frame
// ---------------------------------------------------------------------------

/// The viewer for a character reading its OWN store
/// (`memories/memory.mv2`). Everything in a character's own store is that
/// character's memory — a frame is written there only when the character
/// witnessed it — so the recorded witness ids are not consulted: they hold
/// the folder name at write time, which a rename or a renamed promotion
/// (`vale` → `vale_2`) changes. System frames stay invisible. Contains `/`,
/// which no character id can (`validate_path_component`).
pub const OWN_STORE_VIEWER: &str = "/own-store";

impl Frame {
    /// Check whether a character can see this frame.
    ///
    /// - `"public"` (default) → visible to all characters.
    /// - `"private"` → visible only to characters listed in `agentic:witnesses`
    ///   — or to [`OWN_STORE_VIEWER`], the owner reading its own store.
    /// - `"system"` → visible to no character.
    #[must_use]
    pub fn visible_to(&self, character: &str) -> bool {
        if character == OWN_STORE_VIEWER {
            return self.witness_mode() != "system";
        }
        match self.witness_mode() {
            "public" => true,
            "system" => false,
            "private" => {
                if let Some(witnesses_json) = self.extra_metadata.get("agentic:witnesses") {
                    if let Ok(witnesses) = serde_json::from_str::<Vec<String>>(witnesses_json) {
                        return witnesses.iter().any(|w| w == character);
                    }
                }
                false
            }
            _ => true, // unknown mode defaults to public
        }
    }

    /// Returns the witness mode for this frame: `"public"`, `"private"`, or `"system"`.
    #[must_use]
    pub fn witness_mode(&self) -> &str {
        self.extra_metadata
            .get("agentic:witness_mode")
            .map(String::as_str)
            .unwrap_or("public")
    }

    /// Who spoke this frame, from the `speaker:` tag. `None` for player input,
    /// narration, and system frames.
    ///
    /// THE one place this tag is decoded. Character stores are witness-scoped —
    /// they legitimately hold lines other characters spoke — so every read path
    /// out of a store needs this to tell self from third party. Four copies of
    /// the `strip_prefix` dance used to drift; don't add a fifth.
    #[must_use]
    pub fn speaker_tag(&self) -> Option<&str> {
        self.tags
            .iter()
            .find_map(|t| t.strip_prefix(crate::memory::constants::SPEAKER_TAG_PREFIX))
    }

    /// Who this line was directed at (display name, or `"player"`). `None` on
    /// frames written before multi-party addressing.
    #[must_use]
    pub fn addressee(&self) -> Option<&str> {
        self.extra_metadata
            .get(crate::memory::constants::ADDRESSEE_KEY)
            .map(String::as_str)
    }
}
