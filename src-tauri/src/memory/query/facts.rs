//! Entity-slot-value fact system backed by Agentic frames.
//!
//! Facts are stored as [`AgenticFrameKind::Fact`] frames with the value serialized
//! as JSON in both the payload and `extra_metadata["agentic:fact:value"]` (the latter
//! enables `&self` reads without file seeking). Updates create a new frame that
//! supersedes the previous one for the same entity+slot.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::error::Result;
use crate::memory::frame::builder::FrameBuilder;
use crate::memory::frame::kinds::AgenticFrameKind;
use crate::memory::frame::{FrameId, FrameStatus};

/// A typed fact value stored in the memory system.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum FactValue {
    Text(String),
    /// Fixed-point integer (multiply by 10000 for decimal representation).
    Number(i64),
    Bool(bool),
    Null,
}

impl MemoryStore {
    /// Store a fact for an entity+slot. If the same entity+slot already exists,
    /// the new frame supersedes the old one.
    pub fn set_fact(&mut self, entity: &str, slot: &str, value: FactValue) -> Result<FrameId> {
        let existing_id = self.find_active_fact_id(entity, slot);

        let value_json = serde_json::to_string(&value).unwrap_or_else(|_| "null".to_string());

        let mut builder = FrameBuilder::new(AgenticFrameKind::Fact)
            .payload_json(&value)?
            .extra("agentic:fact:entity", entity)
            .extra("agentic:fact:slot", slot)
            .extra("agentic:fact:value", &value_json)
            .search_text(&format!("{entity} {slot}"));

        if let Some(old_id) = existing_id {
            builder = builder.supersedes(old_id);
        }

        self.put_frame(builder.build())
    }

    /// Look up the current value of a fact for an entity+slot.
    #[must_use]
    pub fn get_fact(&self, entity: &str, slot: &str) -> Option<FactValue> {
        self.get_fact_scoped(entity, slot, None)
    }

    /// Scope-aware fact read: the reverse-chronological first-match scan
    /// skips frames hidden by the recall scope filter, so it naturally
    /// returns the newest *visible* fact (or none, if every write for this
    /// entity+slot is hidden).
    #[must_use]
    pub fn get_fact_scoped(
        &self,
        entity: &str,
        slot: &str,
        scope: Option<&crate::memory::recall_scope::ScopeFilter>,
    ) -> Option<FactValue> {
        let kind_str = AgenticFrameKind::Fact.to_kind_string();
        self.frames
            .iter()
            .rev()
            .filter(|f| f.status == FrameStatus::Active)
            .filter(|f| f.kind.as_deref() == Some(kind_str))
            .filter(|f| scope.map_or(true, |s| !s.hides(f)))
            .find(|f| {
                f.extra_metadata
                    .get("agentic:fact:entity")
                    .map(String::as_str)
                    == Some(entity)
                    && f.extra_metadata
                        .get("agentic:fact:slot")
                        .map(String::as_str)
                        == Some(slot)
            })
            .and_then(|f| {
                f.extra_metadata
                    .get("agentic:fact:value")
                    .and_then(|v| serde_json::from_str::<FactValue>(v).ok())
            })
    }

    /// Return all active facts for an entity.
    #[must_use]
    pub fn facts_for(&self, entity: &str) -> HashMap<String, FactValue> {
        self.facts_for_scoped(entity, None)
    }

    /// Scope-aware variant of [`MemoryStore::facts_for`].
    #[must_use]
    pub fn facts_for_scoped(
        &self,
        entity: &str,
        scope: Option<&crate::memory::recall_scope::ScopeFilter>,
    ) -> HashMap<String, FactValue> {
        let kind_str = AgenticFrameKind::Fact.to_kind_string();
        self.frames
            .iter()
            .filter(|f| f.status == FrameStatus::Active)
            .filter(|f| f.kind.as_deref() == Some(kind_str))
            .filter(|f| scope.map_or(true, |s| !s.hides(f)))
            .filter(|f| {
                f.extra_metadata
                    .get("agentic:fact:entity")
                    .map(String::as_str)
                    == Some(entity)
            })
            .filter_map(|f| {
                let slot = f.extra_metadata.get("agentic:fact:slot")?.clone();
                let value = f
                    .extra_metadata
                    .get("agentic:fact:value")
                    .and_then(|v| serde_json::from_str::<FactValue>(v).ok())?;
                Some((slot, value))
            })
            .collect()
    }

    /// Find the frame ID of the active fact for a given entity+slot.
    fn find_active_fact_id(&self, entity: &str, slot: &str) -> Option<FrameId> {
        let kind_str = AgenticFrameKind::Fact.to_kind_string();
        self.frames
            .iter()
            .rev()
            .filter(|f| f.status == FrameStatus::Active)
            .filter(|f| f.kind.as_deref() == Some(kind_str))
            .find(|f| {
                f.extra_metadata
                    .get("agentic:fact:entity")
                    .map(String::as_str)
                    == Some(entity)
                    && f.extra_metadata
                        .get("agentic:fact:slot")
                        .map(String::as_str)
                        == Some(slot)
            })
            .map(|f| f.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::engine::lifecycle::MemoryStore;

    #[test]
    fn fact_set_and_get() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_facts.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .set_fact("npc_1", "name", FactValue::Text("Sarah".to_string()))
            .unwrap();
        store
            .set_fact("npc_1", "age", FactValue::Number(25))
            .unwrap();
        store
            .set_fact("npc_1", "is_hostile", FactValue::Bool(false))
            .unwrap();

        assert_eq!(
            store.get_fact("npc_1", "name"),
            Some(FactValue::Text("Sarah".to_string()))
        );
        assert_eq!(store.get_fact("npc_1", "age"), Some(FactValue::Number(25)));
        assert_eq!(
            store.get_fact("npc_1", "is_hostile"),
            Some(FactValue::Bool(false))
        );
        assert_eq!(store.get_fact("npc_1", "nonexistent"), None);
        assert_eq!(store.get_fact("unknown_entity", "name"), None);
    }

    #[test]
    fn fact_supersede_on_update() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_fact_supersede.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let id1 = store
            .set_fact("npc_1", "mood", FactValue::Text("happy".to_string()))
            .unwrap();
        let id2 = store
            .set_fact("npc_1", "mood", FactValue::Text("angry".to_string()))
            .unwrap();

        assert_ne!(id1, id2);

        // Old fact should be superseded
        let old_frame = store.frame_by_id(id1).unwrap();
        assert_eq!(old_frame.status, FrameStatus::Superseded);

        // New fact should be active with updated value
        assert_eq!(
            store.get_fact("npc_1", "mood"),
            Some(FactValue::Text("angry".to_string()))
        );
    }

    #[test]
    fn facts_for_entity() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_facts_for.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .set_fact("player", "gold", FactValue::Number(100))
            .unwrap();
        store
            .set_fact("player", "class", FactValue::Text("rogue".to_string()))
            .unwrap();
        store
            .set_fact("other_npc", "gold", FactValue::Number(50))
            .unwrap();

        let player_facts = store.facts_for("player");
        assert_eq!(player_facts.len(), 2);
        assert_eq!(player_facts.get("gold"), Some(&FactValue::Number(100)));
        assert_eq!(
            player_facts.get("class"),
            Some(&FactValue::Text("rogue".to_string()))
        );

        // Other entity's facts shouldn't leak
        let other_facts = store.facts_for("other_npc");
        assert_eq!(other_facts.len(), 1);
    }

    #[test]
    fn fact_read_respects_scope() {
        use crate::memory::frame::kinds::AgenticFrameKind as K;
        use crate::memory::frame::FrameBuilder;
        use crate::memory::recall_scope::{ScopeFilter, ScopeMode};

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_fact_scope.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        // Story P writes a fact, then a P horizon marker lands, then story Q
        // writes a fact for another entity.
        store.set_ambient_story_id("story_p");
        store
            .set_fact("prisoner_a", "secret", FactValue::Text("spoon".to_string()))
            .unwrap();
        let marker = FrameBuilder::new(K::HorizonMarker)
            .payload(b"s")
            .system_only()
            .build();
        store.put_frame(marker).unwrap();
        store.set_ambient_story_id("story_q");
        store
            .set_fact("warden", "shift", FactValue::Text("night".to_string()))
            .unwrap();

        // Horizon mode, playing P: the pre-marker P fact is hidden (returns
        // None, not the stale value); Q's fact is untouched.
        let scope = ScopeFilter::resolve(&store, ScopeMode::Horizon, "story_p");
        assert_eq!(
            store.get_fact_scoped("prisoner_a", "secret", Some(&scope)),
            None
        );
        assert_eq!(
            store.get_fact_scoped("warden", "shift", Some(&scope)),
            Some(FactValue::Text("night".to_string()))
        );

        // Strict story mode, playing P: Q's fact is hidden by provenance.
        let strict = ScopeFilter::resolve(&store, ScopeMode::Story, "story_p");
        assert_eq!(store.get_fact_scoped("warden", "shift", Some(&strict)), None);
        assert!(store
            .facts_for_scoped("warden", Some(&strict))
            .is_empty());

        // A post-marker superseding write for P becomes visible again.
        store.set_ambient_story_id("story_p");
        store
            .set_fact("prisoner_a", "secret", FactValue::Text("nothing".to_string()))
            .unwrap();
        let scope = ScopeFilter::resolve(&store, ScopeMode::Horizon, "story_p");
        assert_eq!(
            store.get_fact_scoped("prisoner_a", "secret", Some(&scope)),
            Some(FactValue::Text("nothing".to_string()))
        );

        // Unscoped reads see everything, as before.
        assert_eq!(
            store.get_fact("warden", "shift"),
            Some(FactValue::Text("night".to_string()))
        );
    }
}
