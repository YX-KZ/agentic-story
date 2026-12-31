//! Higher-level builder for creating frames with typed kinds and witness metadata.
//!
//! Wraps [`FrameInsert`] with ergonomic methods for setting Agentic-specific
//! metadata like witness lists and visibility modes.

use super::kinds::AgenticFrameKind;
use super::{FrameId, FrameInsert};
use crate::memory::error::Result;

/// Ergonomic builder for Agentic Story frames.
///
/// Converts to a [`FrameInsert`] via [`build()`](FrameBuilder::build).
pub struct FrameBuilder {
    kind: AgenticFrameKind,
    payload: Vec<u8>,
    search_text: Option<String>,
    tags: Vec<String>,
    extra_metadata: Vec<(String, String)>,
    parent_id: Option<FrameId>,
    supersedes: Option<FrameId>,
    compress: bool,
    witness_mode: String,
    witnesses: Vec<String>,
}

impl FrameBuilder {
    /// Create a new builder with the given frame kind.
    pub fn new(kind: AgenticFrameKind) -> Self {
        Self {
            kind,
            payload: Vec::new(),
            search_text: None,
            tags: Vec::new(),
            extra_metadata: Vec::new(),
            parent_id: None,
            supersedes: None,
            compress: false,
            witness_mode: "public".to_string(),
            witnesses: Vec::new(),
        }
    }

    /// Set the raw payload bytes.
    pub fn payload(mut self, bytes: &[u8]) -> Self {
        self.payload = bytes.to_vec();
        self
    }

    /// Set the payload from a JSON-serializable value.
    pub fn payload_json<T: serde::Serialize>(mut self, value: &T) -> Result<Self> {
        self.payload = serde_json::to_vec(value)?;
        Ok(self)
    }

    /// Add a tag as `"key:value"`.
    pub fn tag(mut self, key: &str, value: &str) -> Self {
        self.tags.push(format!("{key}:{value}"));
        self
    }

    /// Set the search text for indexing.
    pub fn search_text(mut self, text: &str) -> Self {
        self.search_text = Some(text.to_string());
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

    /// Mark this frame as witnessed by specific characters (sets private mode).
    pub fn witnessed_by(mut self, characters: &[&str]) -> Self {
        self.witness_mode = "private".to_string();
        self.witnesses = characters.iter().map(|s| (*s).to_string()).collect();
        self
    }

    /// Mark this frame as visible to all characters.
    pub fn public(mut self) -> Self {
        self.witness_mode = "public".to_string();
        self.witnesses.clear();
        self
    }

    /// Mark this frame as system-only (visible to no character).
    pub fn system_only(mut self) -> Self {
        self.witness_mode = "system".to_string();
        self.witnesses.clear();
        self
    }

    /// Add an extra metadata key-value pair.
    pub fn extra(mut self, key: &str, value: &str) -> Self {
        self.extra_metadata
            .push((key.to_string(), value.to_string()));
        self
    }

    /// Consume the builder and produce a [`FrameInsert`].
    pub fn build(self) -> FrameInsert {
        let mut insert = FrameInsert::new(self.payload).kind(self.kind.to_kind_string());

        if let Some(text) = self.search_text {
            insert = insert.search_text(text);
        }

        for t in self.tags {
            insert = insert.tag(t);
        }

        if let Some(parent) = self.parent_id {
            insert = insert.parent(parent);
        }

        if let Some(sup) = self.supersedes {
            insert = insert.supersedes(sup);
        }

        if self.compress {
            insert = insert.compress();
        }

        // Witness metadata
        insert = insert.meta("agentic:witness_mode", &self.witness_mode);
        if !self.witnesses.is_empty() {
            let witnesses_json =
                serde_json::to_string(&self.witnesses).unwrap_or_else(|_| "[]".to_string());
            insert = insert.meta("agentic:witnesses", &witnesses_json);
        }

        // Extra metadata
        for (key, value) in self.extra_metadata {
            insert = insert.meta(key, value);
        }

        insert
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::engine::lifecycle::MemoryStore;
    use crate::memory::frame::FrameStatus;

    #[test]
    fn witness_visibility_private() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_witness.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let insert = FrameBuilder::new(AgenticFrameKind::Utterance)
            .payload(b"secret clue")
            .witnessed_by(&["detective", "player"])
            .build();
        store.put_frame(insert).unwrap();

        let frame = store.frame_by_id(0).unwrap();
        assert_eq!(frame.witness_mode(), "private");
        assert!(frame.visible_to("detective"));
        assert!(frame.visible_to("player"));
        assert!(!frame.visible_to("wizard"));
    }

    #[test]
    fn witness_visibility_public() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_public.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let insert = FrameBuilder::new(AgenticFrameKind::Narration)
            .payload(b"public narration")
            .public()
            .build();
        store.put_frame(insert).unwrap();

        let frame = store.frame_by_id(0).unwrap();
        assert_eq!(frame.witness_mode(), "public");
        assert!(frame.visible_to("anyone"));
        assert!(frame.visible_to("detective"));
    }

    #[test]
    fn witness_visibility_system() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_system.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let insert = FrameBuilder::new(AgenticFrameKind::SessionStart)
            .payload(b"system event")
            .system_only()
            .build();
        store.put_frame(insert).unwrap();

        let frame = store.frame_by_id(0).unwrap();
        assert_eq!(frame.witness_mode(), "system");
        assert!(!frame.visible_to("detective"));
        assert!(!frame.visible_to("player"));
    }

    /// The Hunter example: Sarah's own store was written while her folder
    /// was `sarah_baker`; after a rename to `sarah_baker_base` she reads her
    /// own store as the owner and still sees it. System frames stay hidden.
    #[test]
    fn owner_reading_its_own_store_sees_every_non_system_frame() {
        use crate::memory::frame::OWN_STORE_VIEWER;
        let dir = tempfile::tempdir().unwrap();
        let mut store = MemoryStore::create(dir.path().join("memory.mv2")).unwrap();

        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::Utterance)
                    .payload(b"My brother went missing.")
                    .witnessed_by(&["player", "sarah_baker", "viktor"])
                    .build(),
            )
            .unwrap();
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::SessionStart)
                    .payload(b"session start")
                    .system_only()
                    .build(),
            )
            .unwrap();

        let line = store.frame_by_id(0).unwrap();
        assert!(!line.visible_to("sarah_baker_base"), "the per-id check misses a renamed owner");
        assert!(line.visible_to(OWN_STORE_VIEWER), "the owner sees its own memory");
        let marker = store.frame_by_id(1).unwrap();
        assert!(!marker.visible_to(OWN_STORE_VIEWER), "system frames stay hidden");
    }

    #[test]
    fn builder_sets_kind_and_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_builder_kind.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let insert = FrameBuilder::new(AgenticFrameKind::Fact)
            .payload(b"fact payload")
            .tag("entity", "npc_1")
            .search_text("the npc's name")
            .extra("agentic:fact:entity", "npc_1")
            .extra("agentic:fact:slot", "name")
            .build();
        store.put_frame(insert).unwrap();

        let frame = store.frame_by_id(0).unwrap();
        assert_eq!(frame.kind.as_deref(), Some("agentic:memory:fact"));
        assert_eq!(frame.status, FrameStatus::Active);
        assert!(frame.tags.contains(&"entity:npc_1".to_string()));
        assert_eq!(
            frame
                .extra_metadata
                .get("agentic:fact:entity")
                .map(String::as_str),
            Some("npc_1")
        );
    }
}
