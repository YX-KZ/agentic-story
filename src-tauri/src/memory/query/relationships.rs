//! Relationship queries built on top of the fact system.
//!
//! Relationships are stored as facts with entity format `"rel:{from}:{to}"` and
//! slots `"trust"`, `"respect"`, `"affection"`, `"fear"`.

use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::error::Result;
use crate::memory::frame::FrameId;
use crate::memory::query::facts::FactValue;

/// View of the four relationship dimensions between two characters.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RelationshipView {
    pub trust: i64,
    pub respect: i64,
    pub affection: i64,
    pub fear: i64,
}

const DIMENSIONS: &[&str] = &["trust", "respect", "affection", "fear"];

impl MemoryStore {
    /// Set a single relationship dimension value.
    pub fn set_relationship(
        &mut self,
        from: &str,
        to: &str,
        dimension: &str,
        value: i64,
    ) -> Result<FrameId> {
        let entity = format!("rel:{from}:{to}");
        self.set_fact(&entity, dimension, FactValue::Number(value))
    }

    /// Get the full relationship view between two characters.
    #[must_use]
    pub fn relationship(&self, from: &str, to: &str) -> RelationshipView {
        let entity = format!("rel:{from}:{to}");
        let mut view = RelationshipView::default();

        for &dim in DIMENSIONS {
            if let Some(FactValue::Number(v)) = self.get_fact(&entity, dim) {
                match dim {
                    "trust" => view.trust = v,
                    "respect" => view.respect = v,
                    "affection" => view.affection = v,
                    "fear" => view.fear = v,
                    _ => {}
                }
            }
        }

        view
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::engine::lifecycle::MemoryStore;

    #[test]
    fn relationship_set_and_get() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_rel.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .set_relationship("detective", "player", "trust", 75)
            .unwrap();
        store
            .set_relationship("detective", "player", "respect", 60)
            .unwrap();
        store
            .set_relationship("detective", "player", "affection", 30)
            .unwrap();
        store
            .set_relationship("detective", "player", "fear", 5)
            .unwrap();

        let view = store.relationship("detective", "player");
        assert_eq!(view.trust, 75);
        assert_eq!(view.respect, 60);
        assert_eq!(view.affection, 30);
        assert_eq!(view.fear, 5);
    }

    #[test]
    fn relationship_defaults_to_zero() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_rel_default.mv2");
        let store = MemoryStore::create(&path).unwrap();

        let view = store.relationship("unknown", "other");
        assert_eq!(view, RelationshipView::default());
    }

    #[test]
    fn relationship_update_supersedes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_rel_update.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .set_relationship("npc", "player", "trust", 50)
            .unwrap();
        store
            .set_relationship("npc", "player", "trust", 80)
            .unwrap();

        let view = store.relationship("npc", "player");
        assert_eq!(view.trust, 80);
    }
}
