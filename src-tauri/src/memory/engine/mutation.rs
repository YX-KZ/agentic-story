//! Mutations on a `MemoryStore`: each one appends a record and fsyncs.
//!
//! There is no staging area and no commit: `put_frame` assigns the next
//! dense frame id, writes one `Frame` record at the end of the log, fsyncs
//! (`FSYNC_PER_PUT`), and pushes the entry onto the in-memory list. Status
//! changes are `Supersede` / `Tombstone` records applied the same way.
//! A write that fails part-way leaves a torn tail that the next open drops;
//! the in-memory state is only updated after the bytes are on disk.

use std::io::{Seek, SeekFrom, Write};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::memory::constants::{FSYNC_PER_PUT, RECORD_HEADER_SIZE, SNAPSHOT_TAIL_THRESHOLD};
use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::error::Result;
use crate::memory::format::record::{
    encode_frame_record, encode_supersede_record, encode_tombstone_record, FrameMeta,
};
use crate::memory::frame::{CanonicalEncoding, Frame, FrameId, FrameInsert, FrameStatus};

impl MemoryStore {
    /// Append a frame and return its id. The frame is durable (fsynced) and
    /// visible in `frames()` when this returns. Costs one fsync
    /// (`F_FULLFSYNC` on macOS, measured 5–8 ms) at any store size.
    pub fn put_frame(&mut self, insert: FrameInsert) -> Result<FrameId> {
        self.ensure_writable()?;

        let timestamp = insert.timestamp.unwrap_or_else(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0)
        });

        // Ambient story stamping: every frame written through a session store
        // records which story it belongs to. An explicit per-frame value wins.
        let mut insert = insert;
        if let Some(story_id) = &self.ambient_story_id {
            insert
                .extra_metadata
                .entry(crate::memory::constants::STORY_ID_KEY.to_string())
                .or_insert_with(|| story_id.clone());
        }

        let (storage_payload, canonical_encoding) = if insert.compress {
            match zstd::encode_all(std::io::Cursor::new(&insert.payload), 3) {
                Ok(compressed) => (compressed, CanonicalEncoding::Zstd),
                Err(_) => (insert.payload.clone(), CanonicalEncoding::Plain),
            }
        } else {
            (insert.payload.clone(), CanonicalEncoding::Plain)
        };

        let id = self.frames.len() as FrameId;
        let meta = FrameMeta::from_insert(id, timestamp, &insert, canonical_encoding);
        let (record, payload_in_record) = encode_frame_record(self.next_seq, &meta, &storage_payload)?;
        let record_offset = self.append_record(&record)?;

        if let Some(old) = meta.supersedes {
            if let Some(prev) = self.frames.get_mut(old as usize) {
                prev.status = FrameStatus::Superseded;
                prev.superseded_by = Some(id);
            }
        }
        self.frames.push(Frame {
            id,
            timestamp,
            kind: meta.kind,
            payload_offset: if storage_payload.is_empty() {
                0
            } else {
                record_offset + payload_in_record as u64
            },
            payload_length: storage_payload.len() as u64,
            canonical_encoding,
            search_text: meta.search_text,
            tags: meta.tags,
            extra_metadata: meta.extra_metadata,
            role: meta.role,
            parent_id: meta.parent_id,
            status: FrameStatus::Active,
            supersedes: meta.supersedes,
            superseded_by: None,
        });
        self.maybe_snapshot();
        Ok(id)
    }

    /// Mark a frame as superseded by another frame (appends a `Supersede`
    /// record). Returns the record's sequence number.
    pub fn mark_superseded(&mut self, frame_id: FrameId, superseded_by: FrameId) -> Result<u64> {
        self.ensure_writable()?;
        let seq = self.next_seq;
        let record = encode_supersede_record(seq, frame_id, superseded_by)?;
        self.append_record(&record)?;
        if let Some(frame) = self.frames.get_mut(frame_id as usize) {
            frame.status = FrameStatus::Superseded;
            frame.superseded_by = Some(superseded_by);
        }
        self.maybe_snapshot();
        Ok(seq)
    }

    /// Mark a frame as deleted (appends a `Tombstone` record; the frame's
    /// bytes stay in the log). Returns the record's sequence number.
    pub fn mark_deleted(&mut self, frame_id: FrameId) -> Result<u64> {
        self.ensure_writable()?;
        let seq = self.next_seq;
        let record = encode_tombstone_record(seq, frame_id)?;
        self.append_record(&record)?;
        if let Some(frame) = self.frames.get_mut(frame_id as usize) {
            frame.status = FrameStatus::Deleted;
        }
        self.maybe_snapshot();
        Ok(seq)
    }

    /// Write one complete record at the log end and (per `FSYNC_PER_PUT`)
    /// fsync. Returns the record's file offset. The cursor is positioned
    /// explicitly every time so a failed earlier write is overwritten, not
    /// appended after.
    fn append_record(&mut self, record: &[u8]) -> Result<u64> {
        debug_assert!(record.len() >= RECORD_HEADER_SIZE);
        let offset = self.log_len;
        self.file.seek(SeekFrom::Start(offset))?;
        self.file.write_all(record)?;
        if FSYNC_PER_PUT {
            self.file.sync_all()?;
        } else {
            self.unsynced = true;
        }
        self.log_len = offset + record.len() as u64;
        self.next_seq = self.next_seq.wrapping_add(1);
        self.records_since_snapshot = self.records_since_snapshot.saturating_add(1);
        Ok(offset)
    }

    /// Refresh the derived snapshot once the unsnapshotted tail is long
    /// enough that a cold open would pay for it. Never per put otherwise.
    fn maybe_snapshot(&mut self) {
        if self.records_since_snapshot >= SNAPSHOT_TAIL_THRESHOLD {
            if let Err(e) = self.write_index_snapshot() {
                log::warn!(
                    "[Memory] could not write index snapshot for {}: {e}",
                    self.path.display()
                );
                // Try again after another threshold's worth of records.
                self.records_since_snapshot = 0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::constants::HEADER_SIZE;
    use crate::memory::engine::lifecycle::MemoryStore;
    use crate::memory::frame::FrameInsert;

    #[test]
    fn put_returns_dense_ids_and_is_visible_immediately() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_put.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let id = store
            .put_frame(FrameInsert::new(b"hello world".to_vec()).kind("test"))
            .unwrap();
        assert_eq!(id, 0);
        assert_eq!(store.frame_count(), 1);
        let frame = &store.frames()[0];
        assert_eq!(frame.kind.as_deref(), Some("test"));
        assert_eq!(frame.status, FrameStatus::Active);
        assert_eq!(store.put_frame(FrameInsert::new(b"two".to_vec())).unwrap(), 1);
        assert_eq!(store.next_frame_id(), 2);
    }

    #[test]
    fn ambient_story_id_stamps_inserted_frames() {
        use crate::memory::constants::STORY_ID_KEY;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_ambient.mv2");
        let mut store = MemoryStore::create(&path).unwrap();
        store.set_ambient_story_id("story_p");

        store
            .put_frame(FrameInsert::new(b"stamped".to_vec()).kind("test"))
            .unwrap();

        let frame = &store.frames()[0];
        assert_eq!(
            frame.extra_metadata.get(STORY_ID_KEY).map(String::as_str),
            Some("story_p")
        );
    }

    #[test]
    fn explicit_story_id_wins_over_ambient() {
        use crate::memory::constants::STORY_ID_KEY;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_explicit.mv2");
        let mut store = MemoryStore::create(&path).unwrap();
        store.set_ambient_story_id("ambient_story");

        store
            .put_frame(
                FrameInsert::new(b"explicit".to_vec())
                    .kind("test")
                    .meta(STORY_ID_KEY, "explicit_story"),
            )
            .unwrap();

        let frame = &store.frames()[0];
        assert_eq!(
            frame.extra_metadata.get(STORY_ID_KEY).map(String::as_str),
            Some("explicit_story")
        );
    }

    #[test]
    fn mark_superseded_and_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_status.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store.put_frame(FrameInsert::new(b"v1".to_vec())).unwrap();
        // Supersede frame 0 with frame 1
        store
            .put_frame(FrameInsert::new(b"v2".to_vec()).supersedes(0))
            .unwrap();
        assert_eq!(store.frames()[0].status, FrameStatus::Superseded);
        assert_eq!(store.frames()[0].superseded_by, Some(1));
        assert_eq!(store.frames()[1].status, FrameStatus::Active);

        store.mark_deleted(1).unwrap();
        assert_eq!(store.frames()[1].status, FrameStatus::Deleted);
        store.put_frame(FrameInsert::new(b"v3".to_vec())).unwrap();
        store.mark_superseded(2, 0).unwrap();
        assert_eq!(store.frames()[2].status, FrameStatus::Superseded);

        // Everything above is replayed identically from the log.
        drop(store);
        let store = MemoryStore::open(&path).unwrap();
        assert_eq!(store.frames()[0].status, FrameStatus::Superseded);
        assert_eq!(store.frames()[0].superseded_by, Some(1));
        assert_eq!(store.frames()[1].status, FrameStatus::Deleted);
        assert_eq!(store.frames()[2].status, FrameStatus::Superseded);
    }

    fn big_insert(i: usize) -> FrameInsert {
        // ~1.3 KB record, like a dialogue frame with its search_text.
        let text = format!("line {i} ").repeat(90);
        FrameInsert::new(text.clone().into_bytes())
            .kind("agentic:dialogue:utterance")
            .search_text(text)
            .tag("speaker:Sarah")
    }

    /// Per-line writes leave a file that is exactly header + records: no
    /// dead bytes, and reopening yields the same frames and payloads.
    #[test]
    fn per_line_writes_leave_no_dead_bytes_and_reopen_equal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("dead.mv2");
        let mut store = MemoryStore::create(&path).unwrap();
        for i in 0..300 {
            store.put_frame(big_insert(i)).unwrap();
        }
        let actual = std::fs::metadata(&path).unwrap().len();
        assert_eq!(actual, store.log_len());
        assert!(actual > HEADER_SIZE as u64);
        let before: Vec<Frame> = store.frames().to_vec();
        drop(store);

        let mut store = MemoryStore::open(&path).unwrap();
        assert_eq!(store.frames(), &before[..]);
        for i in [0usize, 150, 299] {
            let payload = store.frame_payload(i as u64).unwrap();
            assert!(payload.starts_with(format!("line {i} ").as_bytes()));
        }
        assert!(store.take_open_report().unwrap().is_clean());
    }

    #[test]
    fn oversized_payload_is_one_record() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.mv2");
        let blob = vec![7u8; 200 * 1024];
        {
            let mut store = MemoryStore::create(&path).unwrap();
            store.put_frame(FrameInsert::new(b"small".to_vec())).unwrap();
            store.put_frame(FrameInsert::new(blob.clone()).kind("blob")).unwrap();
            assert_eq!(store.frame_count(), 2);
        }
        let mut store = MemoryStore::open(&path).unwrap();
        assert_eq!(store.frame_payload(0).unwrap(), b"small");
        assert_eq!(store.frame_payload(1).unwrap(), blob);
    }

    #[test]
    fn persist_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_persist.mv2");
        {
            let mut store = MemoryStore::create(&path).unwrap();
            store
                .put_frame(
                    FrameInsert::new(b"persisted".to_vec())
                        .kind("dialogue")
                        .tag("session:1"),
                )
                .unwrap();
        }
        {
            let store = MemoryStore::open(&path).unwrap();
            assert_eq!(store.frame_count(), 1);
            assert_eq!(store.frames()[0].kind.as_deref(), Some("dialogue"));
            assert_eq!(store.frames()[0].tags, vec!["session:1".to_string()]);
        }
    }

    /// Crash mid-append: the partial record is dropped on open, every
    /// earlier frame survives, the truncation is reported, and the store
    /// keeps working (new appends land after the last good record).
    #[test]
    fn torn_tail_is_truncated_and_reported() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("torn.mv2");
        let log_len = {
            let mut store = MemoryStore::create(&path).unwrap();
            for i in 0..20 {
                store.put_frame(big_insert(i)).unwrap();
            }
            store.log_len()
        };
        {
            let file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
            let mut f = &file;
            f.write_all(b"MV2R").unwrap();
            f.write_all(&[200u8; 300]).unwrap();
        }
        let mut store = MemoryStore::open(&path).unwrap();
        let report = store.take_open_report().unwrap();
        assert_eq!(report.truncated_bytes, 304);
        assert!(report.gaps.is_empty());
        assert_eq!(store.frame_count(), 20);
        assert_eq!(std::fs::metadata(&path).unwrap().len(), log_len);
        store.put_frame(big_insert(20)).unwrap();
        drop(store);
        let mut store = MemoryStore::open(&path).unwrap();
        assert_eq!(store.frame_count(), 21);
        assert!(store.take_open_report().unwrap().is_clean());
    }

    /// Bit rot in the middle: that record is skipped and reported, its id
    /// becomes a Deleted placeholder, everything else is intact.
    #[test]
    fn corrupt_middle_record_is_skipped_and_reported() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rot.mv2");
        let (off_5, off_6) = {
            let mut store = MemoryStore::create(&path).unwrap();
            let mut offsets = Vec::new();
            for i in 0..12 {
                offsets.push(store.log_len());
                store.put_frame(big_insert(i)).unwrap();
            }
            (offsets[5], offsets[6])
        };
        {
            let mut file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
            file.seek(SeekFrom::Start(off_5 + 60)).unwrap();
            file.write_all(b"ROT").unwrap();
        }
        let mut store = MemoryStore::open(&path).unwrap();
        let report = store.take_open_report().unwrap();
        assert_eq!(report.truncated_bytes, 0);
        assert_eq!(report.gaps.len(), 1);
        assert_eq!(report.gaps[0].offset, off_5);
        assert_eq!(report.gaps[0].length, off_6 - off_5);
        assert_eq!(report.lost_frame_ids, vec![5]);
        assert_eq!(store.frame_count(), 12);
        assert_eq!(store.frames()[5].status, FrameStatus::Deleted);
        assert!(store.frame_payload(6).unwrap().starts_with(b"line 6 "));
        assert!(store.frame_payload(11).unwrap().starts_with(b"line 11 "));
    }

    /// The snapshot path and the rebuild path agree, and a stale snapshot
    /// (log shorter than it claims) is discarded rather than trusted.
    #[test]
    fn snapshot_equals_rebuild_and_stale_snapshot_is_ignored() {
        use crate::memory::engine::scan::IndexSource;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("snap.mv2");
        let idx = {
            let mut store = MemoryStore::create(&path).unwrap();
            for i in 0..50 {
                store.put_frame(big_insert(i)).unwrap();
            }
            store.mark_deleted(3).unwrap();
            store.write_index_snapshot().unwrap();
            for i in 50..60 {
                store.put_frame(big_insert(i)).unwrap();
            }
            store.index_snapshot_path()
        };
        assert!(idx.exists());

        let mut warm = MemoryStore::open(&path).unwrap();
        let warm_report = warm.take_open_report().unwrap();
        assert_eq!(
            warm_report.index,
            IndexSource::Snapshot {
                replayed_records: 10
            }
        );
        let warm_frames = warm.frames().to_vec();
        drop(warm);

        std::fs::remove_file(&idx).unwrap();
        let mut cold = MemoryStore::open(&path).unwrap();
        assert!(matches!(
            cold.take_open_report().unwrap().index,
            IndexSource::Rebuilt { .. }
        ));
        assert_eq!(cold.frames(), &warm_frames[..]);
        cold.write_index_snapshot().unwrap();
        drop(cold);

        // Truncate the log below the snapshot's covered length: stale.
        let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        let len = file.metadata().unwrap().len();
        file.set_len(len - 2000).unwrap();
        drop(file);
        let mut store = MemoryStore::open(&path).unwrap();
        match store.take_open_report().unwrap().index {
            IndexSource::Rebuilt { reason, .. } => assert!(reason.contains("stale"), "{reason}"),
            other => panic!("expected rebuild, got {other:?}"),
        }
        assert!(store.frame_count() < 60);
    }
}
