//! Creating and opening log-structured `.mv2` memories (format 3).
//!
//! A store is a 4 KiB header plus an append-only record log
//! (`format/record.rs`). Opening is a forward scan of the log — or, when the
//! derived `.mv2.idx` snapshot is valid, a replay of just the tail it does
//! not cover. There is no WAL, table of contents, footer, or commit step.
//! Recovery rules (torn tail truncated, bad record skipped, wrong major
//! refused) are implemented in `scan.rs` and applied here.

use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use memmap2::Mmap;

use crate::memory::constants::{HEADER_SIZE, SNAPSHOT_TAIL_THRESHOLD};
use crate::memory::engine::scan::{is_record_boundary, scan_log, IndexSource, OpenReport};
use crate::memory::error::{MemoryError, Result};
use crate::memory::format::header::{Header, HeaderCodec};
use crate::memory::frame::Frame;
use crate::memory::index_snapshot::{load_snapshot, snapshot_path, write_snapshot};
use crate::memory::lock::{FileLock, LockMode};

/// Primary handle for a `.mv2` memory file.
///
/// Holds the file, its lock, the immutable header, the in-memory frame list,
/// and the append cursor. Every mutation appends one record and (per
/// `FSYNC_PER_PUT`) fsyncs before returning; the frame list is updated in
/// memory at the same time, so a frame is visible and has its id as soon as
/// `put_frame` returns.
pub struct MemoryStore {
    pub(crate) file: File,
    pub(crate) path: PathBuf,
    #[allow(dead_code)] // Held for RAII — keeps the file lock alive
    pub(crate) lock: FileLock,
    pub(crate) read_only: bool,
    pub(crate) header: Header,
    pub(crate) frames: Vec<Frame>,
    /// End of the last valid record: the next append offset and the
    /// logical length of the log.
    pub(crate) log_len: u64,
    /// Sequence number the next record gets.
    pub(crate) next_seq: u64,
    /// Appends written but not yet fsynced (always `false` while
    /// `FSYNC_PER_PUT` holds; `flush()` clears it).
    pub(crate) unsynced: bool,
    /// Records appended since the snapshot was last written.
    pub(crate) records_since_snapshot: u64,
    /// What opening this store found; taken once by the session layer for
    /// the Transparency Pane.
    pub(crate) open_report: Option<OpenReport>,
    /// Story id stamped into `agentic:story_id` extra_metadata on every frame
    /// inserted through this handle (set by `SessionManager::open`). Explicit
    /// per-frame values win over the ambient id.
    pub(crate) ambient_story_id: Option<String>,
}

impl std::fmt::Debug for MemoryStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MemoryStore")
            .field("path", &self.path)
            .field("frames", &self.frames.len())
            .field("log_len", &self.log_len)
            .field("read_only", &self.read_only)
            .finish()
    }
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

impl MemoryStore {
    /// Create a new, empty `.mv2`. Fails if the path already exists
    /// (`create_new`): an existing store, readable or not, is never truncated.
    /// The file is locked
    /// exclusively for the lifetime of the handle.
    pub fn create<P: AsRef<Path>>(path: P) -> Result<Self> {
        let uuid = *uuid::Uuid::new_v4().as_bytes();
        Self::create_with_identity(path, uuid, now_secs())
    }

    /// `create` with a caller-chosen uuid and creation time. For the golden
    /// fixture builder, whose output must be byte-identical run to run.
    pub fn create_with_identity<P: AsRef<Path>>(
        path: P,
        uuid: [u8; 16],
        created_at: i64,
    ) -> Result<Self> {
        let path_ref = path.as_ref();
        ensure_single_file(path_ref)?;

        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(path_ref)
            .map_err(|source| MemoryError::Io {
                source,
                path: Some(path_ref.to_path_buf()),
            })?;
        let lock = FileLock::acquire_with_mode(&file, LockMode::Exclusive)?;
        let header = Header::new(uuid, created_at);
        HeaderCodec::write(&mut file, &header)?;
        file.sync_all()?;

        Ok(Self {
            file,
            path: path_ref.to_path_buf(),
            lock,
            read_only: false,
            header,
            frames: Vec::new(),
            log_len: HEADER_SIZE as u64,
            next_seq: 0,
            unsynced: false,
            records_since_snapshot: 0,
            open_report: Some(OpenReport {
                path: path_ref.display().to_string(),
                frames: 0,
                index: IndexSource::Rebuilt {
                    reason: "new store".into(),
                    records: 0,
                },
                truncated_bytes: 0,
                gaps: Vec::new(),
                lost_frame_ids: Vec::new(),
                unknown_records: 0,
                newer_minor: false,
                open_ms: 0,
            }),
            ambient_story_id: None,
        })
    }

    /// Open an existing `.mv2` with exclusive access. A torn tail is
    /// truncated (and reported); a bad record mid-file is skipped (and
    /// reported); an unreadable header or another major version refuses.
    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self> {
        let path_ref = path.as_ref();
        ensure_single_file(path_ref)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path_ref)
            .map_err(|source| MemoryError::Io {
                source,
                path: Some(path_ref.to_path_buf()),
            })?;
        let lock = FileLock::acquire_with_mode(&file, LockMode::Exclusive)?;
        Self::open_locked(file, lock, path_ref, false)
    }

    /// Open an existing `.mv2` with shared (read-only) access. Nothing is
    /// written: a torn tail is ignored rather than truncated, and no
    /// snapshot is produced.
    pub fn open_read_only<P: AsRef<Path>>(path: P) -> Result<Self> {
        let path_ref = path.as_ref();
        ensure_single_file(path_ref)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path_ref)
            .map_err(|source| MemoryError::Io {
                source,
                path: Some(path_ref.to_path_buf()),
            })?;
        let lock = FileLock::acquire_with_mode(&file, LockMode::Shared)?;
        Self::open_locked(file, lock, path_ref, true)
    }

    fn open_locked(mut file: File, lock: FileLock, path_ref: &Path, read_only: bool) -> Result<Self> {
        let started = Instant::now();
        let header = HeaderCodec::read(&mut file)?;
        let file_len = file.metadata()?.len();
        if file_len < HEADER_SIZE as u64 {
            return Err(MemoryError::InvalidHeader {
                reason: "file shorter than the 4 KiB header".into(),
            });
        }

        // SAFETY: the file is locked (exclusive, or shared with no writer
        // able to take exclusive) for the lifetime of the map, and the map
        // is dropped before any truncation below.
        let mmap = unsafe { Mmap::map(&file)? };
        let data: &[u8] = &mmap;

        let mut frames = Vec::new();
        let mut next_seq = 0u64;
        let idx_path = snapshot_path(path_ref);
        let mut start = HEADER_SIZE as u64;
        let mut from_snapshot = false;
        let mut rebuild_reason = String::new();

        match load_snapshot(&idx_path, &header.uuid) {
            Ok(Some(snap)) => {
                if snap.covered_len <= file_len
                    && snap.covered_len >= HEADER_SIZE as u64
                    && is_record_boundary(data, snap.covered_len)
                {
                    frames = snap.frames;
                    next_seq = snap.next_seq;
                    start = snap.covered_len;
                    from_snapshot = true;
                } else {
                    rebuild_reason = "snapshot is stale (covers a log length that is not a record boundary)".into();
                }
            }
            Ok(None) => rebuild_reason = "no snapshot".into(),
            Err(e) => rebuild_reason = format!("snapshot rejected: {e}"),
        }

        let outcome = scan_log(data, start, &mut frames, &mut next_seq);
        drop(mmap);

        let mut truncated = 0u64;
        if let Some(torn) = outcome.torn_from {
            truncated = file_len.saturating_sub(torn);
            if !read_only {
                file.set_len(torn)?;
                file.sync_all()?;
            }
        }

        // After a full rebuild of a large log, refresh the snapshot now (at
        // open, where loading is expected) rather than on the first put.
        let records_since_snapshot = outcome.records_seen;
        if !read_only && !from_snapshot && records_since_snapshot >= SNAPSHOT_TAIL_THRESHOLD {
            write_snapshot(&idx_path, &header.uuid, outcome.log_end, next_seq, &frames)?;
        }

        let frames_len = frames.len();
        let report = OpenReport {
            path: path_ref.display().to_string(),
            frames: frames_len,
            index: if from_snapshot {
                IndexSource::Snapshot {
                    replayed_records: outcome.records_seen,
                }
            } else {
                IndexSource::Rebuilt {
                    reason: rebuild_reason,
                    records: outcome.records_seen,
                }
            },
            truncated_bytes: truncated,
            gaps: outcome.gaps,
            lost_frame_ids: outcome.lost_frame_ids,
            unknown_records: outcome.unknown_records,
            newer_minor: header.newer_minor(),
            open_ms: started.elapsed().as_millis(),
        };

        Ok(Self {
            file,
            path: path_ref.to_path_buf(),
            lock,
            read_only,
            header,
            frames,
            log_len: outcome.log_end,
            next_seq,
            unsynced: false,
            records_since_snapshot: if !read_only
                && !from_snapshot
                && records_since_snapshot >= SNAPSHOT_TAIL_THRESHOLD
            {
                0
            } else {
                records_since_snapshot
            },
            open_report: Some(report),
            ambient_story_id: None,
        })
    }

    /// The frame id the next insert will get.
    #[must_use]
    pub fn next_frame_id(&self) -> u64 {
        self.frames.len() as u64
    }

    /// Returns the total number of frames in the memory.
    #[must_use]
    pub fn frame_count(&self) -> usize {
        self.frames.len()
    }

    /// Returns the file path this store was opened from.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Returns `true` if the store is read-only.
    #[must_use]
    pub fn is_read_only(&self) -> bool {
        self.read_only
    }

    /// The store's uuid from the header (the snapshot must carry the same).
    #[must_use]
    pub fn uuid(&self) -> [u8; 16] {
        self.header.uuid
    }

    /// Logical length of the log: end of the last valid record.
    #[must_use]
    pub fn log_len(&self) -> u64 {
        self.log_len
    }

    /// Take the report of what opening this store found (once).
    pub fn take_open_report(&mut self) -> Option<OpenReport> {
        self.open_report.take()
    }

    /// Set the story id ambiently stamped on every inserted frame
    /// (`agentic:story_id` in extra_metadata). Stamping is mandatory for all
    /// session writes — `SessionManager::open` calls this on the story store
    /// and every character store.
    pub fn set_ambient_story_id(&mut self, story_id: impl Into<String>) {
        self.ambient_story_id = Some(story_id.into());
    }

    pub(crate) fn ensure_writable(&self) -> Result<()> {
        if self.read_only {
            return Err(MemoryError::RequiresOpen);
        }
        Ok(())
    }

    /// Durability barrier: fsync any append not yet synced. A no-op while
    /// every put already syncs. Returns `true` when it had to sync.
    pub fn flush(&mut self) -> Result<bool> {
        if !self.unsynced || self.read_only {
            return Ok(false);
        }
        self.file.sync_all()?;
        self.unsynced = false;
        Ok(true)
    }

    /// Write the derived `.mv2.idx` snapshot for the current frame list.
    /// O(frames) — called at session end and by the tail threshold only.
    pub fn write_index_snapshot(&mut self) -> Result<()> {
        if self.read_only {
            return Ok(());
        }
        self.flush()?;
        write_snapshot(
            &snapshot_path(&self.path),
            &self.header.uuid,
            self.log_len,
            self.next_seq,
            &self.frames,
        )?;
        self.records_since_snapshot = 0;
        Ok(())
    }

    /// Path of this store's derived snapshot.
    #[must_use]
    pub fn index_snapshot_path(&self) -> PathBuf {
        snapshot_path(&self.path)
    }
}

// ---------------------------------------------------------------------------
// Free functions
// ---------------------------------------------------------------------------

pub(crate) fn decode_canonical_bytes(
    payload: &[u8],
    encoding: crate::memory::frame::CanonicalEncoding,
    frame_id: u64,
) -> Result<Vec<u8>> {
    match encoding {
        crate::memory::frame::CanonicalEncoding::Plain => Ok(payload.to_vec()),
        crate::memory::frame::CanonicalEncoding::Zstd => {
            zstd::decode_all(std::io::Cursor::new(payload)).map_err(|_| MemoryError::InvalidFrame {
                frame_id,
                reason: "failed to decode zstd payload",
            })
        }
    }
}

/// Refuse to open beside journal-style auxiliary files from other engines
/// (a `.mv2` is one file; `.idx` and `.embeddings.bin` are our own sidecars).
fn ensure_single_file(path: &Path) -> Result<()> {
    if let Some(parent) = path.parent() {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        let forbidden = ["-wal", "-shm", "-lock", "-journal"];
        for suffix in forbidden {
            let candidate = parent.join(format!("{name}{suffix}"));
            if candidate.exists() {
                return Err(MemoryError::AuxiliaryFileDetected { path: candidate });
            }
        }
        let hidden_forbidden = [".wal", ".shm", ".lock", ".journal"];
        for suffix in hidden_forbidden {
            let candidate = parent.join(format!(".{name}{suffix}"));
            if candidate.exists() {
                return Err(MemoryError::AuxiliaryFileDetected { path: candidate });
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::frame::FrameInsert;

    #[test]
    fn create_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.mv2");
        {
            let store = MemoryStore::create(&path).unwrap();
            assert_eq!(store.frame_count(), 0);
            assert!(!store.is_read_only());
            assert_eq!(store.log_len(), HEADER_SIZE as u64);
        }
        {
            let mut store = MemoryStore::open(&path).unwrap();
            assert_eq!(store.frame_count(), 0);
            let report = store.take_open_report().unwrap();
            assert!(report.is_clean());
        }
    }

    #[test]
    fn create_never_truncates_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("existing.mv2");
        std::fs::write(&path, b"not a store").unwrap();
        let err = MemoryStore::create(&path).unwrap_err();
        assert!(matches!(err, MemoryError::Io { .. }));
        assert_eq!(std::fs::read(&path).unwrap(), b"not a store");
        // And opening it refuses without touching it.
        let err = MemoryStore::open(&path).unwrap_err();
        assert!(err.is_unreadable_store(), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), b"not a store");
    }

    #[test]
    fn open_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_ro.mv2");
        {
            let mut store = MemoryStore::create(&path).unwrap();
            store.put_frame(FrameInsert::new(b"x".to_vec())).unwrap();
        }
        {
            let store = MemoryStore::open_read_only(&path).unwrap();
            assert!(store.is_read_only());
            assert_eq!(store.frame_count(), 1);
        }
    }

    #[test]
    fn old_format_refuses_and_is_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.mv2");
        let mut bytes = vec![0u8; HEADER_SIZE + 100];
        bytes[..4].copy_from_slice(b"MV2\0");
        bytes[4] = 0x01;
        bytes[5] = 0x02;
        bytes[6] = 2;
        bytes[7] = 1;
        std::fs::write(&path, &bytes).unwrap();
        let err = MemoryStore::open(&path).unwrap_err();
        assert!(matches!(err, MemoryError::UnsupportedFormat { found_major: 2, .. }));
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }
}
