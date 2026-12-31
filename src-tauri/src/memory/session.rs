//! Session manager coordinating story + character memory stores.
//!
//! Maintains the two-file pattern: the story's `memories/story.mv2` (ground
//! truth) + each character's `memories/memory.mv2` (per-character beliefs). Writes session start/end
//! markers, owns the flush points, and refreshes every store's
//! derived `.mv2.idx` snapshot at session end.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::engine::scan::OpenReport;
use crate::memory::error::{MemoryError, Result};
use crate::memory::frame::builder::FrameBuilder;
use crate::memory::frame::kinds::AgenticFrameKind;

/// Record of one salient-frame write: which store, where on disk, and the
/// frame id (for write-time embedding).
#[derive(Debug, Clone)]
pub struct SalientWrite {
    /// `"story"` or the character id.
    pub store_label: String,
    /// The store's `.mv2` path (embedding caches key on this).
    pub store_path: PathBuf,
    /// Dense frame id the record was appended under.
    pub frame_id: u64,
}

/// Coordinates a story memory store and zero or more character memory stores.
pub struct SessionManager {
    pub(crate) story_store: MemoryStore,
    pub(crate) character_stores: HashMap<String, MemoryStore>,
    session_id: String,
    story_id: String,
    /// Unix seconds when `begin_session` ran — used to slice this session's
    /// transcript out of the story store for END summarization.
    session_start_ts: i64,
    /// Whether a SessionOutcome frame has been written for this session
    /// (guards the window-close fallback against double-writing).
    outcome_written: bool,
}

impl std::fmt::Debug for SessionManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionManager")
            .field("session_id", &self.session_id)
            .field("story_id", &self.story_id)
            .field("story_store", &self.story_store)
            .field("characters", &self.character_stores.keys().collect::<Vec<_>>())
            .finish()
    }
}

/// Open the store at `path`, creating it only when it does not exist. An
/// existing file that cannot be read is never truncated or recreated: a
/// quarantine copy is kept beside it (`.unreadable-<hash>`) and the error
/// names the copy.
fn open_or_create(path: &Path) -> Result<MemoryStore> {
    match MemoryStore::open(path) {
        Ok(store) => Ok(store),
        Err(MemoryError::Io { source, .. }) if source.kind() == std::io::ErrorKind::NotFound => {
            MemoryStore::create(path)
        }
        Err(err) => match err.unreadable_kind() {
            Some(kind) => {
                let backup = crate::fs::quarantine::backup_unreadable(path);
                log::warn!(
                    "[memory] {} not loaded ({}): {err}. {}",
                    path.display(),
                    kind.label(),
                    crate::fs::quarantine::describe_backup(path, &backup)
                );
                Err(MemoryError::UnreadableStore {
                    kind,
                    file: short_store_name(path),
                    detail: unreadable_detail(&err),
                    note: backup_note(&backup),
                })
            }
            None => Err(err),
        },
    }
}

/// `<id>/memories/<file>` — enough to tell `_showcase/memories/story.mv2`
/// from a character's store without a full path in the warning.
fn short_store_name(path: &Path) -> String {
    let file = path.file_name().map(|f| f.to_string_lossy()).unwrap_or_default();
    let parent = path.parent();
    match parent.and_then(Path::file_name) {
        // A store sits in `<id>/memories/` — name the story or character.
        Some(dir) if dir == crate::modules::character_files::MEMORIES_DIR => {
            match parent.and_then(Path::parent).and_then(Path::file_name) {
                Some(id) => format!("{}/{}/{file}", id.to_string_lossy(), dir.to_string_lossy()),
                None => format!("{}/{file}", dir.to_string_lossy()),
            }
        }
        Some(dir) => format!("{}/{file}", dir.to_string_lossy()),
        None => file.into_owned(),
    }
}

/// The reason in the player's words (the full error goes to the log).
fn unreadable_detail(err: &MemoryError) -> String {
    use crate::memory::constants::SPEC_MAJOR;
    match err {
        MemoryError::UnsupportedFormat { found_major, found_minor, .. } if *found_major > SPEC_MAJOR => {
            format!("written in memory format {found_major}.{found_minor} by a newer version of Agentic Story; update the app to use it")
        }
        MemoryError::UnsupportedFormat { found_major, found_minor, .. } => {
            format!("written in old memory format {found_major}.{found_minor}; this version reads format {SPEC_MAJOR}")
        }
        MemoryError::ChecksumMismatch { .. } => {
            "its header doesn't match its checksum, so the file was damaged".to_string()
        }
        MemoryError::InvalidHeader { reason } => reason.to_string(),
        other => other.to_string(),
    }
}

/// What happened to the file, short enough for the warning bar.
fn backup_note(backup: &std::io::Result<Option<PathBuf>>) -> String {
    match backup {
        Ok(Some(copy)) => format!(
            "It was not loaded or changed; a copy was kept as {}.",
            copy.file_name().map(|f| f.to_string_lossy()).unwrap_or_default()
        ),
        Ok(None) => "It was not loaded or changed; a copy is already beside it.".to_string(),
        Err(e) => format!("It was not loaded or changed (couldn't copy it aside: {e})."),
    }
}

impl SessionManager {
    /// Open (or create) the story and character .mv2 files.
    ///
    /// - `story_dir`: the story folder; its log is `memories/story.mv2`
    ///   (`modules/story_files.rs`)
    /// - `story_id`: the story this session plays — stamped ambiently as
    ///   `agentic:story_id` on every frame written through any session store
    /// - `character_dirs`: list of `(character_id, directory_path)` pairs
    ///
    /// Files are created only when absent (`create_new`); an unreadable
    /// store refuses the whole open and is left in place.
    pub fn open(story_dir: &Path, story_id: &str, character_dirs: &[(&str, &Path)]) -> Result<Self> {
        let story_path = crate::modules::story_files::story_memory_path(story_dir);
        if let Some(parent) = story_path.parent() {
            std::fs::create_dir_all(parent).map_err(|source| MemoryError::Io {
                source,
                path: Some(parent.to_path_buf()),
            })?;
        }
        let mut story_store = open_or_create(&story_path)?;
        story_store.set_ambient_story_id(story_id);

        let mut character_stores = HashMap::new();
        for &(char_id, char_dir) in character_dirs {
            // The same character can fill multiple story slots (guide AND
            // vendor both bound to sarah). One id = one .mv2; opening it a
            // second time would deadlock against our own exclusive lock and
            // fail the whole session. First occurrence wins.
            if character_stores.contains_key(char_id) {
                eprintln!(
                    "[Memory] Character '{char_id}' fills multiple slots — reusing its open store"
                );
                continue;
            }
            crate::modules::character_files::adopt_before_open(char_dir);
            let char_path = crate::modules::character_files::memory_path(char_dir);
            if let Some(parent) = char_path.parent() {
                std::fs::create_dir_all(parent).map_err(|source| MemoryError::Io {
                    source,
                    path: Some(parent.to_path_buf()),
                })?;
            }
            let mut store = open_or_create(&char_path)?;
            store.set_ambient_story_id(story_id);
            character_stores.insert(char_id.to_string(), store);
        }

        Ok(Self {
            story_store,
            character_stores,
            session_id: String::new(),
            story_id: story_id.to_string(),
            session_start_ts: 0,
            outcome_written: false,
        })
    }

    /// What opening each store found (torn tail dropped, records skipped,
    /// index rebuilt). Each store reports once; the command layer turns the
    /// reports into Transparency rows.
    pub fn take_open_reports(&mut self) -> Vec<OpenReport> {
        let mut reports = Vec::new();
        reports.extend(self.story_store.take_open_report());
        let mut char_ids: Vec<String> = self.character_stores.keys().cloned().collect();
        char_ids.sort();
        for id in char_ids {
            if let Some(store) = self.character_stores.get_mut(&id) {
                reports.extend(store.take_open_report());
            }
        }
        reports
    }

    /// Begin a new session. Writes a SessionStart frame to the story store
    /// and returns the session ID.
    pub fn begin_session(&mut self) -> Result<String> {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let session_id = format!("session_{ts}");
        self.session_id = session_id.clone();
        self.session_start_ts = (ts / 1000) as i64;

        let insert = FrameBuilder::new(AgenticFrameKind::SessionStart)
            .payload(session_id.as_bytes())
            .tag("session", &session_id)
            .system_only()
            .build();
        self.story_store.put_frame(insert)?;

        Ok(session_id)
    }

    /// End the current session: writes the SessionEnd frame, flushes every
    /// store, and refreshes each store's derived index snapshot (the one
    /// O(frames) step, taken here and never per line or per knot).
    pub fn end_session(&mut self) -> Result<()> {
        let insert = FrameBuilder::new(AgenticFrameKind::SessionEnd)
            .payload(self.session_id.as_bytes())
            .tag("session", &self.session_id)
            .system_only()
            .build();
        self.story_store.put_frame(insert)?;

        self.flush_all()?;
        self.snapshot_all();
        Ok(())
    }

    /// Flush point: fsync any append not yet synced in every
    /// store. Returns how many stores actually had to sync (0 while every
    /// put already fsyncs). Never writes a snapshot.
    pub fn flush_all(&mut self) -> Result<usize> {
        let mut synced = 0usize;
        if self.story_store.flush()? {
            synced += 1;
        }
        for store in self.character_stores.values_mut() {
            if store.flush()? {
                synced += 1;
            }
        }
        Ok(synced)
    }

    /// Refresh every store's `.mv2.idx`. A failed snapshot is logged, not
    /// fatal: the snapshot is derived and the next open rebuilds it.
    fn snapshot_all(&mut self) {
        let mut stores: Vec<&mut MemoryStore> = vec![&mut self.story_store];
        stores.extend(self.character_stores.values_mut());
        for store in stores {
            if let Err(e) = store.write_index_snapshot() {
                log::warn!(
                    "[Memory] could not write index snapshot for {}: {e}",
                    store.path().display()
                );
            }
        }
    }

    /// Get a mutable reference to the story store.
    pub fn story_store(&mut self) -> &mut MemoryStore {
        &mut self.story_store
    }

    /// Get a mutable reference to a character store by ID.
    pub fn character_store(&mut self, character_id: &str) -> Option<&mut MemoryStore> {
        self.character_stores.get_mut(character_id)
    }

    /// Returns the current session ID.
    #[must_use]
    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    /// Returns the story id this session plays under.
    #[must_use]
    pub fn story_id(&self) -> &str {
        &self.story_id
    }

    /// Write a Memory Horizon signpost (playthrough boundary) to the story
    /// store and every character store.
    ///
    /// The marker is system-only (no character ever "sees" it), carries the
    /// session's story id in `agentic:story_id`, and has no `search_text`
    /// (it is never embedded or indexed). Horizon-respecting recall scope
    /// modes skip same-story frames older than the latest marker; nothing is
    /// ever deleted.
    ///
    /// Returns `(store_label, frame_id)` per store, where `store_label` is
    /// `"story"` or the character id.
    pub fn write_memory_horizon(&mut self) -> Result<Vec<(String, u64)>> {
        let story_id = self.story_id.clone();
        let session_id = self.session_id.clone();
        let mut written = Vec::with_capacity(1 + self.character_stores.len());

        let mut write_to = |label: &str, store: &mut MemoryStore| -> Result<()> {
            let insert = FrameBuilder::new(AgenticFrameKind::HorizonMarker)
                .payload(session_id.as_bytes())
                .tag("session", &session_id)
                // Belt-and-braces: the ambient stamp covers this too, but the
                // marker's story id is load-bearing, so set it explicitly.
                .extra(crate::memory::constants::STORY_ID_KEY, &story_id)
                .system_only()
                .build();
            let frame_id = store.put_frame(insert)?;
            written.push((label.to_string(), frame_id));
            Ok(())
        };

        write_to("story", &mut self.story_store)?;
        let mut char_ids: Vec<String> = self.character_stores.keys().cloned().collect();
        char_ids.sort();
        for char_id in char_ids {
            let store = self
                .character_stores
                .get_mut(&char_id)
                .expect("character store exists for collected id");
            write_to(&char_id, store)?;
        }

        Ok(written)
    }

    /// Returns the unix-seconds timestamp captured at `begin_session`.
    #[must_use]
    pub fn session_start_ts(&self) -> i64 {
        self.session_start_ts
    }

    /// Whether a SessionOutcome frame has already been written this session.
    #[must_use]
    pub fn outcome_written(&self) -> bool {
        self.outcome_written
    }

    /// Shared writer for salient frames (event/outcome/summary).
    ///
    /// Writes one witnessed, searchable frame per target store; each write
    /// is one appended record plus one fsync. Targets: the story store when
    /// `to_story`, plus each id in `character_targets` that has a store
    /// (skipping `player`/`narrator`, which never do).
    fn write_salient_frame(
        &mut self,
        kind: AgenticFrameKind,
        search_text: &str,
        payload: &[u8],
        witnesses: &[&str],
        character_targets: &[&str],
        to_story: bool,
    ) -> Result<Vec<SalientWrite>> {
        let story_id = self.story_id.clone();
        let session_id = self.session_id.clone();
        let mut written = Vec::new();

        let mut write_to = |label: &str, store: &mut MemoryStore| -> Result<()> {
            let insert = FrameBuilder::new(kind)
                .payload(payload)
                .search_text(search_text)
                .tag("session", &session_id)
                // Ambient stamping covers this, but salient frames are
                // load-bearing for cross-story recall — stamp explicitly.
                .extra(crate::memory::constants::STORY_ID_KEY, &story_id)
                .witnessed_by(witnesses)
                .build();
            let frame_id = store.put_frame(insert)?;
            written.push(SalientWrite {
                store_label: label.to_string(),
                store_path: store.path().to_path_buf(),
                frame_id,
            });
            Ok(())
        };

        if to_story {
            write_to("story", &mut self.story_store)?;
        }
        for &target in character_targets {
            if target == "player" || target == "narrator" {
                continue;
            }
            if let Some(store) = self.character_stores.get_mut(target) {
                write_to(target, store)?;
            }
        }

        Ok(written)
    }

    /// Write an authored salient memory (`# memory_event:` tag) to the
    /// story store and every witnessing character's store.
    pub fn write_memory_event(
        &mut self,
        text: &str,
        witnesses: &[&str],
    ) -> Result<Vec<SalientWrite>> {
        self.write_salient_frame(
            AgenticFrameKind::MemoryEvent,
            text,
            text.as_bytes(),
            witnesses,
            witnesses,
            true,
        )
    }

    /// Write the automatic session outcome ("completed" vs. "left partway",
    /// with the last knot location). Routing controlled by `to_story` /
    /// `to_characters` (the `_memory_outcome` VAR).
    /// Returns the generated outcome sentence plus the per-store writes.
    ///
    /// Deliberately title-free: outcomes are recalled same-story only, so the
    /// title added nothing — and quoting it was identity-poison (a title
    /// containing a character's name reads as a PERSON to the compaction
    /// LLM). "This adventure" is the canonical vocabulary; provenance rides
    /// the frame's `agentic:story_id` stamp, not the text.
    pub fn write_session_outcome(
        &mut self,
        completed: bool,
        last_knot: Option<&str>,
        participants: &[&str],
        to_story: bool,
        to_characters: bool,
    ) -> Result<(String, Vec<SalientWrite>)> {
        let location = last_knot.filter(|k| !k.is_empty());
        // Outcome sentences become character-voiced memories verbatim — a
        // character was observed "remembering" the player left at
        // 'cell_a.first_meeting.0.38'. Characters remember places, not engine
        // pointers: keep the knot name only, humanized. The full path still
        // travels in the payload for tooling.
        let spoken_location = location.map(|k| {
            k.split('.').next().unwrap_or(k).replace('_', " ")
        });
        let text = if completed {
            match &spoken_location {
                Some(k) => format!(
                    "The player completed this adventure, reaching \"{k}\"."
                ),
                None => "The player completed this adventure.".to_string(),
            }
        } else {
            match &spoken_location {
                Some(k) => format!(
                    "The player left this adventure partway through, near \"{k}\"."
                ),
                None => {
                    "The player left this adventure partway through.".to_string()
                }
            }
        };
        let payload = serde_json::to_vec(&serde_json::json!({
            "completed": completed,
            "last_knot": location,
        }))?;

        // Participants + the player witness the outcome; absent characters
        // never learn how it ended (they weren't there).
        let mut witnesses: Vec<&str> = participants.to_vec();
        if !witnesses.contains(&"player") {
            witnesses.push("player");
        }
        let character_targets: &[&str] = if to_characters { participants } else { &[] };

        let written = self.write_salient_frame(
            AgenticFrameKind::SessionOutcome,
            &text,
            &payload,
            &witnesses,
            character_targets,
            to_story,
        )?;
        self.outcome_written = true;
        Ok((text, written))
    }

    /// Write the END-of-story playthrough summary (LLM-generated upstream).
    /// Same routing rules as the session outcome.
    pub fn write_memory_summary(
        &mut self,
        text: &str,
        participants: &[&str],
        to_story: bool,
        to_characters: bool,
    ) -> Result<Vec<SalientWrite>> {
        let mut witnesses: Vec<&str> = participants.to_vec();
        if !witnesses.contains(&"player") {
            witnesses.push("player");
        }
        let character_targets: &[&str] = if to_characters { participants } else { &[] };
        self.write_salient_frame(
            AgenticFrameKind::MemorySummary,
            text,
            text.as_bytes(),
            &witnesses,
            character_targets,
            to_story,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::frame::FrameStatus;
    use crate::memory::query::facts::FactValue;
    use crate::memory::query::timeline::TimelineQuery;

    #[test]
    fn session_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("story");
        let char_dir = dir.path().join("chars");
        std::fs::create_dir_all(&story_dir).unwrap();
        std::fs::create_dir_all(&char_dir).unwrap();

        let session_id;
        {
            let mut mgr =
                SessionManager::open(&story_dir, "test_story", &[("detective", char_dir.as_path())]).unwrap();
            session_id = mgr.begin_session().unwrap();
            assert!(!session_id.is_empty());

            // Store a fact in the story store
            mgr.story_store()
                .set_fact("world", "weather", FactValue::Text("rainy".to_string()))
                .unwrap();

            // Store something in the character store
            mgr.character_store("detective")
                .unwrap()
                .set_fact("self", "mood", FactValue::Text("suspicious".to_string()))
                .unwrap();

            mgr.end_session().unwrap();
        }
        // Session end wrote the derived snapshots.
        assert!(story_dir.join("memories/story.mv2.idx").exists());
        assert!(char_dir.join("memories/memory.mv2.idx").exists());

        // Reopen and verify
        {
            let mut mgr =
                SessionManager::open(&story_dir, "test_story", &[("detective", char_dir.as_path())]).unwrap();
            let reports = mgr.take_open_reports();
            assert_eq!(reports.len(), 2);
            assert!(reports.iter().all(|r| r.is_clean()));

            // Story store has SessionStart + fact + SessionEnd frames
            let story_frames = mgr.story_store.frames();
            assert!(story_frames.len() >= 3);

            // Verify session start frame
            let start_frame = &story_frames[0];
            assert_eq!(
                start_frame.kind.as_deref(),
                Some("agentic:system:session_start")
            );
            assert_eq!(start_frame.status, FrameStatus::Active);

            // Verify fact in story store
            assert_eq!(
                mgr.story_store.get_fact("world", "weather"),
                Some(FactValue::Text("rainy".to_string()))
            );

            // Verify character store
            let detective_store = &mgr.character_stores["detective"];
            assert_eq!(
                detective_store.get_fact("self", "mood"),
                Some(FactValue::Text("suspicious".to_string()))
            );
        }
    }

    #[test]
    fn session_with_dialogue_and_timeline() {
        use crate::memory::dialogue::storage::DialogueFrame;

        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("story2");
        std::fs::create_dir_all(&story_dir).unwrap();

        let mut mgr = SessionManager::open(&story_dir, "test_story", &[]).unwrap();
        mgr.begin_session().unwrap();

        // Store dialogue in story store
        mgr.story_store()
            .put_dialogue(
                DialogueFrame::Exact {
                    speaker: "npc".to_string(),
                    text: "Hello there!".to_string(),
                    beat: None,
                    internal: None,
                    expression: None,
                    addressee: None,
                },
                &["npc", "player"],
            )
            .unwrap();

        // Query timeline
        let entries = mgr.story_store().timeline(&TimelineQuery {
            kind_prefix: Some("agentic:dialogue:".to_string()),
            ..Default::default()
        });
        assert_eq!(entries.len(), 1);

        mgr.end_session().unwrap();
    }

    #[test]
    fn session_writes_carry_story_id() {
        use crate::memory::constants::STORY_ID_KEY;
        use crate::memory::dialogue::storage::DialogueFrame;

        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("story_p");
        let char_dir = dir.path().join("chars_p");
        std::fs::create_dir_all(&story_dir).unwrap();
        std::fs::create_dir_all(&char_dir).unwrap();

        {
            let mut mgr =
                SessionManager::open(&story_dir, "story_p", &[("guard", char_dir.as_path())])
                    .unwrap();
            assert_eq!(mgr.story_id(), "story_p");
            mgr.begin_session().unwrap();

            mgr.story_store()
                .put_dialogue(
                    DialogueFrame::Exact {
                        speaker: "guard".to_string(),
                        text: "Quiet night.".to_string(),
                        beat: None,
                        internal: None,
                        expression: None,
                        addressee: None,
                    },
                    &["guard", "player"],
                )
                .unwrap();
            mgr.character_store("guard")
                .unwrap()
                .put_dialogue(
                    DialogueFrame::Exact {
                        speaker: "guard".to_string(),
                        text: "Quiet night.".to_string(),
                        beat: None,
                        internal: None,
                        expression: None,
                        addressee: None,
                    },
                    &["guard", "player"],
                )
                .unwrap();
            mgr.character_store("guard")
                .unwrap()
                .set_fact("self", "mood", FactValue::Text("tired".to_string()))
                .unwrap();

            mgr.end_session().unwrap();
        }

        // Reopen from disk: EVERY frame in both stores must be stamped
        // (SessionStart, dialogue, fact, SessionEnd) — stamping is mandatory,
        // there is no unstamped-frame handling anywhere.
        let mgr = SessionManager::open(&story_dir, "story_p", &[("guard", char_dir.as_path())])
            .unwrap();
        for frame in mgr.story_store.frames() {
            assert_eq!(
                frame.extra_metadata.get(STORY_ID_KEY).map(String::as_str),
                Some("story_p"),
                "unstamped story-store frame: kind={:?}",
                frame.kind
            );
        }
        let guard_store = &mgr.character_stores["guard"];
        assert!(guard_store.frame_count() >= 2);
        for frame in guard_store.frames() {
            assert_eq!(
                frame.extra_metadata.get(STORY_ID_KEY).map(String::as_str),
                Some("story_p"),
                "unstamped character-store frame: kind={:?}",
                frame.kind
            );
        }
    }

    #[test]
    fn write_memory_horizon_marks_all_stores() {
        use crate::memory::constants::STORY_ID_KEY;
        use crate::memory::dialogue::storage::DialogueFrame;

        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("story_h");
        let char_dir = dir.path().join("chars_h");
        std::fs::create_dir_all(&story_dir).unwrap();
        std::fs::create_dir_all(&char_dir).unwrap();

        {
            let mut mgr =
                SessionManager::open(&story_dir, "story_p", &[("guard", char_dir.as_path())])
                    .unwrap();
            mgr.begin_session().unwrap();
            mgr.story_store()
                .put_dialogue(
                    DialogueFrame::Exact {
                        speaker: "guard".to_string(),
                        text: "Last round.".to_string(),
                        beat: None,
                        internal: None,
                        expression: None,
                        addressee: None,
                    },
                    &["guard", "player"],
                )
                .unwrap();

            let written = mgr.write_memory_horizon().unwrap();
            assert_eq!(written.len(), 2);

            for (label, frame_id) in &written {
                let store = if label == "story" {
                    &mgr.story_store
                } else {
                    &mgr.character_stores[label]
                };
                // Marker is the last frame in its store.
                assert_eq!(*frame_id, store.frame_count() as u64 - 1);
                let frame = &store.frames()[*frame_id as usize];
                assert_eq!(frame.kind.as_deref(), Some("agentic:memory:horizon"));
                assert_eq!(frame.witness_mode(), "system");
                assert!(!frame.visible_to("guard"));
                assert_eq!(
                    frame.extra_metadata.get(STORY_ID_KEY).map(String::as_str),
                    Some("story_p")
                );
                assert!(frame.search_text.is_none());
            }
            // Dropped WITHOUT end_session: the marker must still be on disk
            // (every put is durable on return).
        }

        let mgr = SessionManager::open(&story_dir, "story_p", &[("guard", char_dir.as_path())])
            .unwrap();
        let story_last = mgr.story_store.frames().last().unwrap();
        assert_eq!(story_last.kind.as_deref(), Some("agentic:memory:horizon"));
        let guard_last = mgr.character_stores["guard"].frames().last().unwrap();
        assert_eq!(guard_last.kind.as_deref(), Some("agentic:memory:horizon"));
    }

    #[test]
    fn write_memory_event_witnessed_and_durable() {
        use crate::memory::constants::STORY_ID_KEY;

        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("story_e");
        let guard_dir = dir.path().join("chars_e_guard");
        let sarah_dir = dir.path().join("chars_e_sarah");
        for d in [&story_dir, &guard_dir, &sarah_dir] {
            std::fs::create_dir_all(d).unwrap();
        }
        let char_dirs = [
            ("guard", guard_dir.as_path()),
            ("sarah", sarah_dir.as_path()),
        ];

        {
            let mut mgr = SessionManager::open(&story_dir, "story_e", &char_dirs).unwrap();
            mgr.begin_session().unwrap();

            let written = mgr
                .write_memory_event(
                    "The player defeated the warden and freed everyone.",
                    &["guard", "player"],
                )
                .unwrap();

            // Story store + guard only — sarah didn't witness it, player has no store.
            let labels: Vec<&str> = written.iter().map(|w| w.store_label.as_str()).collect();
            assert_eq!(labels, vec!["story", "guard"]);

            for w in &written {
                let store = if w.store_label == "story" {
                    &mgr.story_store
                } else {
                    &mgr.character_stores[&w.store_label]
                };
                assert_eq!(w.frame_id, store.frame_count() as u64 - 1);
                let frame = &store.frames()[w.frame_id as usize];
                assert_eq!(frame.kind.as_deref(), Some("agentic:memory:event"));
                assert_eq!(
                    frame.search_text.as_deref(),
                    Some("The player defeated the warden and freed everyone.")
                );
                assert!(frame.visible_to("guard"));
                assert!(frame.visible_to("player"));
                assert!(!frame.visible_to("sarah"));
                assert_eq!(
                    frame.extra_metadata.get(STORY_ID_KEY).map(String::as_str),
                    Some("story_e")
                );
            }
            mgr.end_session().unwrap();
        }

        // Durability across reopen.
        let mgr = SessionManager::open(&story_dir, "story_e", &char_dirs).unwrap();
        let guard_event = mgr.character_stores["guard"]
            .frames()
            .iter()
            .find(|f| f.kind.as_deref() == Some("agentic:memory:event"))
            .expect("event frame survives reopen");
        assert!(guard_event.search_text.is_some());
        assert_eq!(mgr.character_stores["sarah"]
            .frames()
            .iter()
            .filter(|f| f.kind.as_deref() == Some("agentic:memory:event"))
            .count(), 0);
    }

    #[test]
    fn session_outcome_routing_and_text() {
        let dir = tempfile::tempdir().unwrap();

        // (routing, to_story, to_characters, expect_story, expect_char)
        let cases = [
            ("both", true, true, 1usize, 1usize),
            ("story_only", true, false, 1, 0),
            ("character_only", false, true, 0, 1),
            ("off_handled_upstream", false, false, 0, 0),
        ];

        for (name, to_story, to_chars, expect_story, expect_char) in cases {
            let story_dir = dir.path().join(format!("story_{name}"));
            let char_dir = dir.path().join(format!("chars_{name}"));
            std::fs::create_dir_all(&story_dir).unwrap();
            std::fs::create_dir_all(&char_dir).unwrap();

            let mut mgr =
                SessionManager::open(&story_dir, "story_o", &[("guard", char_dir.as_path())])
                    .unwrap();
            mgr.begin_session().unwrap();
            assert!(!mgr.outcome_written());

            let (outcome_text, written) = mgr
                .write_session_outcome(
                    false,
                    Some("cell_block.morning"),
                    &["guard"],
                    to_story,
                    to_chars,
                )
                .unwrap();
            assert!(mgr.outcome_written());
            assert_eq!(
                outcome_text,
                "The player left this adventure partway through, near \"cell block\"."
            );
            assert_eq!(written.len(), expect_story + expect_char, "case {name}");

            let outcome_count = |store: &MemoryStore| {
                store
                    .frames()
                    .iter()
                    .filter(|f| f.kind.as_deref() == Some("agentic:memory:outcome"))
                    .count()
            };
            assert_eq!(outcome_count(&mgr.story_store), expect_story, "case {name}");
            assert_eq!(
                outcome_count(&mgr.character_stores["guard"]),
                expect_char,
                "case {name}"
            );

            if let Some(w) = written.first() {
                let store = if w.store_label == "story" {
                    &mgr.story_store
                } else {
                    &mgr.character_stores[&w.store_label]
                };
                let frame = &store.frames()[w.frame_id as usize];
                assert_eq!(
                    frame.search_text.as_deref(),
                    Some(
                        "The player left this adventure partway through, near \"cell block\"."
                    )
                );
                assert!(frame.visible_to("guard"));
                assert!(frame.visible_to("player"));
            }
        }
    }

    #[test]
    fn completed_outcome_sentence_and_summary_write() {
        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("story_s");
        let char_dir = dir.path().join("chars_s");
        std::fs::create_dir_all(&story_dir).unwrap();
        std::fs::create_dir_all(&char_dir).unwrap();
        let chars = [("sarah", char_dir.as_path())];

        {
            let mut mgr = SessionManager::open(&story_dir, "story_s", &chars).unwrap();
            mgr.begin_session().unwrap();
            assert!(mgr.session_start_ts() > 0);

            let (_, written) = mgr
                .write_session_outcome(
                    true,
                    Some("escape.final"),
                    &["sarah"],
                    true,
                    true,
                )
                .unwrap();
            let frame = &mgr.story_store.frames()[written[0].frame_id as usize];
            assert_eq!(
                frame.search_text.as_deref(),
                Some("The player completed this adventure, reaching \"escape\".")
            );

            // Summary text is title-free by contract (the rubric forbids
            // naming the story; provenance = the frame's story_id stamp).
            let summary = mgr
                .write_memory_summary(
                    "The player defeated the dragon and got a good ending.",
                    &["sarah"],
                    true,
                    true,
                )
                .unwrap();
            assert_eq!(summary.len(), 2);
            mgr.end_session().unwrap();
        }

        // Reopen: both salient kinds durable in the character store.
        let mgr = SessionManager::open(&story_dir, "story_s", &chars).unwrap();
        let sarah = &mgr.character_stores["sarah"];
        for kind in ["agentic:memory:outcome", "agentic:memory:summary"] {
            assert!(
                sarah
                    .frames()
                    .iter()
                    .any(|f| f.kind.as_deref() == Some(kind)),
                "missing {kind} after reopen"
            );
        }
    }

    #[test]
    fn duplicate_character_slots_share_one_store() {
        // The same character bound to two story slots (guide AND vendor =
        // sarah) must not try to open sarah.mv2 twice — the second exclusive
        // lock would spin for ~10s and fail the whole session open.
        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("story_dup");
        // One folder per character: the folder is the identity, and its
        // `memories/memory.mv2` is that character's one store.
        let sarah_dir = dir.path().join("sarah");
        let detective_dir = dir.path().join("detective");
        for d in [&story_dir, &sarah_dir, &detective_dir] {
            std::fs::create_dir_all(d).unwrap();
        }

        let mut mgr = SessionManager::open(
            &story_dir,
            "story_dup",
            &[
                ("sarah", sarah_dir.as_path()),
                ("detective", detective_dir.as_path()),
                ("sarah", sarah_dir.as_path()), // duplicate slot binding
            ],
        )
        .expect("duplicate character slots must not fail the session open");
        mgr.begin_session().unwrap();

        assert_eq!(mgr.character_stores.len(), 2);
        assert!(mgr.character_store("sarah").is_some());
        assert!(mgr.character_store("detective").is_some());
        mgr.end_session().unwrap();
    }

    #[test]
    fn session_creates_files_if_absent() {
        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("new_story");
        let char_dir = dir.path().join("new_chars");
        std::fs::create_dir_all(&story_dir).unwrap();
        std::fs::create_dir_all(&char_dir).unwrap();

        let mgr = SessionManager::open(&story_dir, "test_story", &[("wizard", char_dir.as_path())]).unwrap();

        assert!(story_dir.join("memories/story.mv2").exists());
        assert!(char_dir.join("memories/memory.mv2").exists());
        drop(mgr);
    }

    /// The story's play data is written into its own `memories/` folder and
    /// nowhere else. A `story.mv2` left at the story root by an earlier
    /// layout is not read and not changed, and a cast member's `memories/`
    /// stays that character's own.
    #[test]
    fn story_log_lives_in_the_story_memories_folder_only() {
        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("closing_time");
        let cast_dir = story_dir.join("characters").join("mara");
        std::fs::create_dir_all(&cast_dir).unwrap();
        std::fs::write(story_dir.join("closing_time.ink"), "-> END\n").unwrap();
        std::fs::write(story_dir.join("story.mv2"), b"left by an earlier layout").unwrap();

        {
            let mut mgr =
                SessionManager::open(&story_dir, "closing_time", &[("mara", cast_dir.as_path())]).unwrap();
            mgr.begin_session().unwrap();
            mgr.story_store()
                .set_fact("world", "weather", FactValue::Text("rainy".to_string()))
                .unwrap();
            mgr.end_session().unwrap();
        }

        let names = |dir: &Path| {
            let mut names: Vec<String> = std::fs::read_dir(dir)
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        };
        assert_eq!(names(&story_dir), vec!["characters", "closing_time.ink", "memories", "story.mv2"]);
        assert_eq!(names(&story_dir.join("memories")), vec!["story.mv2", "story.mv2.idx"]);
        assert_eq!(names(&cast_dir.join("memories")), vec!["memory.mv2", "memory.mv2.idx"]);
        assert_eq!(std::fs::read(story_dir.join("story.mv2")).unwrap(), b"left by an earlier layout");

        // The log that was written is the one that is read back.
        let mut mgr = SessionManager::open(&story_dir, "closing_time", &[]).unwrap();
        assert_eq!(
            mgr.story_store().get_fact("world", "weather"),
            Some(FactValue::Text("rainy".to_string()))
        );
    }

    /// An unreadable store is never recreated: the open refuses, the bytes
    /// stay, and a quarantine copy is kept beside them.
    #[test]
    fn unreadable_store_refuses_and_quarantines() {
        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("broken");
        std::fs::create_dir_all(&story_dir).unwrap();
        let path = story_dir.join("memories").join("story.mv2");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"this is not a memory store").unwrap();

        let err = SessionManager::open(&story_dir, "broken", &[]).unwrap_err();
        let msg = err.to_string();
        assert!(msg.starts_with("Memory file corrupt: broken/memories/story.mv2 — "), "{msg}");
        assert!(msg.contains("unreadable-"), "{msg}");
        assert_eq!(std::fs::read(&path).unwrap(), b"this is not a memory store");
        let quarantined = std::fs::read_dir(story_dir.join("memories"))
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().contains(".unreadable-"));
        assert!(quarantined);
    }

    /// The warning names the kind of failure first.
    #[test]
    fn unreadable_store_says_which_kind() {
        use crate::memory::constants::HEADER_SIZE;
        use crate::memory::format::header::{Header, HeaderCodec};

        let open_with = |name: &str, bytes: &[u8]| {
            let dir = tempfile::tempdir().unwrap();
            let story_dir = dir.path().join(name);
            std::fs::create_dir_all(story_dir.join("memories")).unwrap();
            std::fs::write(story_dir.join("memories").join("story.mv2"), bytes).unwrap();
            SessionManager::open(&story_dir, name, &[]).unwrap_err().to_string()
        };

        // Format 2.1 header (pre-release layout shares the version bytes).
        let mut old = HeaderCodec::encode(&Header { major: 2, minor: 1, uuid: [1; 16], created_at: 0 });
        old[4..6].copy_from_slice(&0x0201u16.to_le_bytes());
        let msg = open_with("old", &old);
        assert!(msg.starts_with("Wrong version: old/memories/story.mv2 — written in old memory format 2.1"), "{msg}");

        let newer = HeaderCodec::encode(&Header { major: 9, minor: 0, uuid: [1; 16], created_at: 0 });
        let msg = open_with("newer", &newer);
        assert!(msg.starts_with("Wrong version: newer/memories/story.mv2 — "), "{msg}");
        assert!(msg.contains("newer version of Agentic Story"), "{msg}");

        let mut damaged = HeaderCodec::encode(&Header::new([1; 16], 0));
        damaged[10] ^= 0xFF; // inside the uuid, covered by the checksum
        let msg = open_with("damaged", &damaged);
        assert!(msg.starts_with("Checksum failed: damaged/memories/story.mv2 — "), "{msg}");

        let msg = open_with("short", &[0u8; HEADER_SIZE / 2]);
        assert!(msg.starts_with("Memory file corrupt: short/memories/story.mv2 — "), "{msg}");
    }

    /// Flush points are no-ops while every put fsyncs, and never fail.
    #[test]
    fn flush_all_is_a_noop_with_per_put_fsync() {
        let dir = tempfile::tempdir().unwrap();
        let story_dir = dir.path().join("flush");
        std::fs::create_dir_all(&story_dir).unwrap();
        let mut mgr = SessionManager::open(&story_dir, "flush", &[]).unwrap();
        mgr.begin_session().unwrap();
        assert_eq!(mgr.flush_all().unwrap(), 0);
    }
}
