//! Recall scope filtering: provenance × horizon.
//!
//! The Memory Horizon controls *when* searchable memory starts; scope modes
//! control *which fictions* are searchable. Two boolean filters compose into
//! four modes (plus `none`, the read/write split's "no recall" value):
//!
//! | Mode         | Provenance        | Horizon   |
//! |--------------|-------------------|-----------|
//! | `open`       | all stories       | ignored   |
//! | `horizon`    | all stories       | respected |
//! | `story`      | this story only   | respected |
//! | `story_open` | this story only   | ignored   |
//! | `none`       | hides everything (recall disabled) |
//!
//! Full skip rule (authoritative):
//!
//! ```text
//! hide(frame) ⟺ mode respects horizons
//!             AND frame.story_id == current_story_id
//!             AND frame older than current story's latest marker
//! (plus, in story/story_open modes: hide every frame whose
//!  story_id != current_story_id)
//! ```
//!
//! Horizons are **story-local**: a marker written by story P binds recall
//! only while *playing* P — `ScopeFilter::resolve` only finds markers whose
//! `agentic:story_id` equals the *current* story, so other stories' frames
//! (and P's frames when seen from another story) stay fully visible.
//!
//! The cutoff key is the marker's **frame id** within the same store (dense,
//! monotonic) — not its timestamp, which can collide within the same second.
//! The pre-existing `before_timestamp` recall params are a different feature
//! (the "don't recall the current conversation" cutoff) and compose freely
//! with this filter.

use crate::memory::constants::STORY_ID_KEY;
use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::frame::{Frame, FrameId, FrameStatus};

/// Canonical kind string of the horizon marker frame.
pub const HORIZON_KIND: &str = "agentic:memory:horizon";

/// Recall scope mode, parsed from the `_memory_scope` VAR / `# memory_scope:`
/// tag value the frontend passes as `scope_mode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ScopeMode {
    /// Everything the character has lived, all stories, horizons ignored.
    /// The app default — unknown or absent values parse to this.
    #[default]
    Open,
    /// All stories, but this story's frames only since its latest signpost.
    Horizon,
    /// Strict in-fiction: only this story's frames since the signpost.
    Story,
    /// Every playthrough of this story (loop / newgame+), horizons ignored.
    StoryOpen,
    /// Recall disabled entirely (`# memory_scope: none` — read/write split).
    None,
}

impl ScopeMode {
    /// Parse a mode string. Unknown or absent values are `Open` — backward
    /// compatible by construction (no VAR = exactly the pre-scope behavior).
    #[must_use]
    pub fn parse(s: Option<&str>) -> Self {
        match s.map(str::trim) {
            Some("horizon") => Self::Horizon,
            Some("story") => Self::Story,
            Some("story_open") => Self::StoryOpen,
            Some("none") => Self::None,
            _ => Self::Open,
        }
    }

    /// Does this mode skip same-story frames older than the latest marker?
    #[must_use]
    pub fn respects_horizon(self) -> bool {
        matches!(self, Self::Horizon | Self::Story)
    }

    /// Does this mode hide frames from other stories entirely?
    #[must_use]
    pub fn strict_provenance(self) -> bool {
        matches!(self, Self::Story | Self::StoryOpen)
    }

    /// Does this mode hide everything (recall disabled)?
    #[must_use]
    pub fn blocks_all(self) -> bool {
        self == Self::None
    }
}

/// A per-store resolved scope filter. Build one per store per recall call
/// (the horizon marker lookup is store-specific — marker frame ids differ
/// between stores).
#[derive(Debug, Clone)]
pub struct ScopeFilter {
    mode: ScopeMode,
    story_id: String,
    /// Frame id of the latest horizon marker for `story_id` in this store,
    /// if the mode respects horizons and a marker exists.
    horizon_frame_id: Option<FrameId>,
}

impl ScopeFilter {
    /// Resolve the filter against a store: find the latest Active horizon
    /// marker stamped with the *current* story id (reverse scan of the
    /// in-memory frame list — markers are rare, same cost class as the fact reads'
    /// existing reverse scans). Skipped entirely when the mode ignores
    /// horizons.
    #[must_use]
    pub fn resolve(store: &MemoryStore, mode: ScopeMode, story_id: &str) -> Self {
        let horizon_frame_id = if mode.respects_horizon() {
            store
                .frames()
                .iter()
                .rev()
                .find(|f| {
                    f.status == FrameStatus::Active
                        && f.kind.as_deref() == Some(HORIZON_KIND)
                        && f.extra_metadata.get(STORY_ID_KEY).map(String::as_str)
                            == Some(story_id)
                })
                .map(|f| f.id)
        } else {
            None
        };

        Self {
            mode,
            story_id: story_id.to_string(),
            horizon_frame_id,
        }
    }

    /// The full skip rule. Returns `true` when recall must not surface this
    /// frame under the resolved scope.
    #[must_use]
    pub fn hides(&self, frame: &Frame) -> bool {
        let same_story = frame.extra_metadata.get(STORY_ID_KEY).map(String::as_str)
            == Some(self.story_id.as_str());
        self.hides_flagged(frame.id, same_story)
    }

    /// Same rule with the per-frame "stamped with my story id" test already
    /// evaluated — lets callers that cache that flag per store (the recall
    /// mask) skip the metadata lookup on every frame of every call.
    #[must_use]
    pub fn hides_flagged(&self, frame_id: FrameId, same_story: bool) -> bool {
        if self.mode.blocks_all() {
            return true;
        }
        if self.mode.strict_provenance() && !same_story {
            return true;
        }
        if same_story {
            if let Some(marker_id) = self.horizon_frame_id {
                if frame_id < marker_id {
                    return true;
                }
            }
        }
        false
    }

    /// The story id this filter was resolved for.
    #[must_use]
    pub fn story_id(&self) -> &str {
        &self.story_id
    }
}

/// Build a scope filter for a store, or `None` when the mode is `Open`
/// (no filtering — skip the marker scan and per-frame checks entirely).
#[must_use]
pub fn build_scope_filter(
    store: &MemoryStore,
    story_id: &str,
    scope_mode: Option<&str>,
) -> Option<ScopeFilter> {
    let mode = ScopeMode::parse(scope_mode);
    if mode == ScopeMode::Open {
        return None;
    }
    Some(ScopeFilter::resolve(store, mode, story_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::frame::builder::FrameBuilder;
    use crate::memory::frame::kinds::AgenticFrameKind;
    use crate::memory::frame::FrameInsert;

    /// Build a store with an interleaved frame history:
    ///
    /// | id | content                          | story   |
    /// |----|----------------------------------|---------|
    /// | 0  | P dialogue (pre-marker)          | story_p |
    /// | 1  | Q dialogue (pre-marker)          | story_q |
    /// | 2  | P horizon marker                 | story_p |
    /// | 3  | P dialogue (post-marker)         | story_p |
    /// | 4  | Q dialogue (post-marker)         | story_q |
    fn build_test_store(dir: &std::path::Path) -> MemoryStore {
        let mut store = MemoryStore::create(dir.join("scope_test.mv2")).unwrap();

        let put = |store: &mut MemoryStore, text: &str, story: &str| {
            store
                .put_frame(
                    FrameInsert::new(text.as_bytes().to_vec())
                        .kind("agentic:dialogue:utterance")
                        .search_text(text)
                        .meta(STORY_ID_KEY, story),
                )
                .unwrap();
        };

        put(&mut store, "p before", "story_p");
        put(&mut store, "q before", "story_q");
        let marker = FrameBuilder::new(AgenticFrameKind::HorizonMarker)
            .payload(b"session_x")
            .extra(STORY_ID_KEY, "story_p")
            .system_only()
            .build();
        store.put_frame(marker).unwrap();
        put(&mut store, "p after", "story_p");
        put(&mut store, "q after", "story_q");
        store
    }

    fn hidden_ids(store: &MemoryStore, mode: ScopeMode, story_id: &str) -> Vec<FrameId> {
        let filter = ScopeFilter::resolve(store, mode, story_id);
        store
            .frames()
            .iter()
            .filter(|f| filter.hides(f))
            .map(|f| f.id)
            .collect()
    }

    #[test]
    fn parse_unknown_or_missing_is_open() {
        assert_eq!(ScopeMode::parse(None), ScopeMode::Open);
        assert_eq!(ScopeMode::parse(Some("open")), ScopeMode::Open);
        assert_eq!(ScopeMode::parse(Some("")), ScopeMode::Open);
        assert_eq!(ScopeMode::parse(Some("bogus")), ScopeMode::Open);
        assert_eq!(ScopeMode::parse(Some(" horizon ")), ScopeMode::Horizon);
        assert_eq!(ScopeMode::parse(Some("story")), ScopeMode::Story);
        assert_eq!(ScopeMode::parse(Some("story_open")), ScopeMode::StoryOpen);
        assert_eq!(ScopeMode::parse(Some("none")), ScopeMode::None);
    }

    #[test]
    fn open_mode_hides_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = build_test_store(dir.path());
        assert!(hidden_ids(&store, ScopeMode::Open, "story_p").is_empty());
        // build_scope_filter skips Open entirely
        assert!(build_scope_filter(&store, "story_p", Some("open")).is_none());
        assert!(build_scope_filter(&store, "story_p", None).is_none());
    }

    #[test]
    fn horizon_hides_only_same_story_pre_marker() {
        let dir = tempfile::tempdir().unwrap();
        let store = build_test_store(dir.path());
        // Only frame 0 (P, pre-marker) hides. Q's pre-marker frame (1) stays
        // visible — a blanket before-timestamp cutoff would wrongly hide it.
        assert_eq!(hidden_ids(&store, ScopeMode::Horizon, "story_p"), vec![0]);
    }

    #[test]
    fn horizon_is_story_local() {
        let dir = tempfile::tempdir().unwrap();
        let store = build_test_store(dir.path());
        // Playing story Q: P's marker does not bind — nothing is hidden.
        assert!(hidden_ids(&store, ScopeMode::Horizon, "story_q").is_empty());
    }

    #[test]
    fn story_mode_hides_other_stories_and_pre_marker() {
        let dir = tempfile::tempdir().unwrap();
        let store = build_test_store(dir.path());
        // P pre-marker (0) + both Q frames (1, 4). The marker itself (2,
        // story_p, post-itself) and P post-marker (3) stay.
        assert_eq!(
            hidden_ids(&store, ScopeMode::Story, "story_p"),
            vec![0, 1, 4]
        );
    }

    #[test]
    fn story_open_hides_other_stories_but_ignores_horizon() {
        let dir = tempfile::tempdir().unwrap();
        let store = build_test_store(dir.path());
        // Provenance only: Q frames hidden, ALL P frames visible.
        assert_eq!(
            hidden_ids(&store, ScopeMode::StoryOpen, "story_p"),
            vec![1, 4]
        );
    }

    #[test]
    fn none_mode_hides_everything() {
        let dir = tempfile::tempdir().unwrap();
        let store = build_test_store(dir.path());
        let all: Vec<FrameId> = store.frames().iter().map(|f| f.id).collect();
        assert_eq!(hidden_ids(&store, ScopeMode::None, "story_p"), all);
    }

    #[test]
    fn latest_marker_wins() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = build_test_store(dir.path());
        // Second P marker after frame 4 → id 5. Everything P before it hides.
        let marker = FrameBuilder::new(AgenticFrameKind::HorizonMarker)
            .payload(b"session_y")
            .extra(STORY_ID_KEY, "story_p")
            .system_only()
            .build();
        store.put_frame(marker).unwrap();
        store
            .put_frame(
                FrameInsert::new(b"p newest".to_vec())
                    .kind("agentic:dialogue:utterance")
                    .search_text("p newest")
                    .meta(STORY_ID_KEY, "story_p"),
            )
            .unwrap();

        // P frames 0, 2 (old marker), 3 are pre-newest-marker; 6 stays.
        assert_eq!(
            hidden_ids(&store, ScopeMode::Horizon, "story_p"),
            vec![0, 2, 3]
        );
    }
}
