//! The derived `.mv2.idx` snapshot.
//!
//! A cache of the in-memory frame list so a large store opens without
//! scanning its whole log. It is **never required**: a missing, stale, or
//! corrupt snapshot means a full rebuild from the log (the primary tested
//! path), and it is validated on every open against the store uuid, its own
//! checksum, and the log it claims to cover.
//!
//! ```text
//! [magic "MV2I" 4][version u16 LE = 1][store uuid 16]
//! [covered_len u64 LE]   log length (file offset) the frame list reflects
//! [next_seq u64 LE]      record sequence to continue from
//! [frame_count u64 LE]
//! [frames: bincode Vec<Frame>]
//! [blake3 32 bytes over everything above]
//! ```
//!
//! Written with temp-file + fsync + rename so a crash mid-write leaves the
//! previous snapshot (or none). Written at session end and when the
//! unsnapshotted tail passes `SNAPSHOT_TAIL_THRESHOLD` records — never per
//! knot or per line.

use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use bincode::serde::{decode_from_slice, encode_to_vec};

use crate::memory::error::{MemoryError, Result};
use crate::memory::frame::Frame;

const SNAPSHOT_MAGIC: [u8; 4] = *b"MV2I";
const SNAPSHOT_VERSION: u16 = 1;
const FIXED_PREFIX: usize = 4 + 2 + 16 + 8 + 8 + 8;
/// Largest snapshot this build will decode (derived data — oversize ⇒ rebuild).
const MAX_SNAPSHOT_BYTES: usize = 2 * 1024 * 1024 * 1024;

/// A loaded, validated snapshot.
#[derive(Debug)]
pub struct Snapshot {
    pub covered_len: u64,
    pub next_seq: u64,
    pub frames: Vec<Frame>,
}

/// `{store}.mv2` → `{store}.mv2.idx`.
#[must_use]
pub fn snapshot_path(store_path: &Path) -> PathBuf {
    let mut p = store_path.as_os_str().to_os_string();
    p.push(".idx");
    PathBuf::from(p)
}

fn frames_config() -> impl bincode::config::Config {
    bincode::config::standard()
        .with_fixed_int_encoding()
        .with_little_endian()
        .with_limit::<MAX_SNAPSHOT_BYTES>()
}

/// Encode a snapshot to bytes (checksum included).
pub fn encode_snapshot(
    uuid: &[u8; 16],
    covered_len: u64,
    next_seq: u64,
    frames: &[Frame],
) -> Result<Vec<u8>> {
    let body = encode_to_vec(frames, frames_config())?;
    let mut out = Vec::with_capacity(FIXED_PREFIX + body.len() + 32);
    out.extend_from_slice(&SNAPSHOT_MAGIC);
    out.extend_from_slice(&SNAPSHOT_VERSION.to_le_bytes());
    out.extend_from_slice(uuid);
    out.extend_from_slice(&covered_len.to_le_bytes());
    out.extend_from_slice(&next_seq.to_le_bytes());
    out.extend_from_slice(&(frames.len() as u64).to_le_bytes());
    out.extend_from_slice(&body);
    let digest = blake3::hash(&out);
    out.extend_from_slice(digest.as_bytes());
    Ok(out)
}

/// Write the snapshot atomically (temp file in the same directory, fsync,
/// rename over the old one).
pub fn write_snapshot(
    path: &Path,
    uuid: &[u8; 16],
    covered_len: u64,
    next_seq: u64,
    frames: &[Frame],
) -> Result<()> {
    let bytes = encode_snapshot(uuid, covered_len, next_seq, frames)?;
    let mut tmp = path.as_os_str().to_os_string();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// Decode and validate snapshot bytes against the owning store's uuid.
pub fn decode_snapshot(bytes: &[u8], uuid: &[u8; 16]) -> Result<Snapshot> {
    let reject = |reason: &'static str| MemoryError::InvalidSnapshot {
        reason: reason.into(),
    };
    if bytes.len() < FIXED_PREFIX + 32 {
        return Err(reject("file too short"));
    }
    if bytes[..4] != SNAPSHOT_MAGIC {
        return Err(reject("magic mismatch"));
    }
    let version = u16::from_le_bytes([bytes[4], bytes[5]]);
    if version != SNAPSHOT_VERSION {
        return Err(reject("unknown snapshot version"));
    }
    if bytes[6..22] != *uuid {
        return Err(reject("store uuid mismatch (snapshot belongs to another store)"));
    }
    let (payload, digest) = bytes.split_at(bytes.len() - 32);
    if blake3::hash(payload).as_bytes() != digest {
        return Err(reject("checksum mismatch"));
    }
    let mut u = [0u8; 8];
    u.copy_from_slice(&bytes[22..30]);
    let covered_len = u64::from_le_bytes(u);
    u.copy_from_slice(&bytes[30..38]);
    let next_seq = u64::from_le_bytes(u);
    u.copy_from_slice(&bytes[38..46]);
    let frame_count = u64::from_le_bytes(u);
    let (frames, read): (Vec<Frame>, usize) =
        decode_from_slice(&payload[FIXED_PREFIX..], frames_config())?;
    if read != payload.len() - FIXED_PREFIX {
        return Err(reject("trailing bytes after frame list"));
    }
    if frames.len() as u64 != frame_count {
        return Err(reject("frame count disagrees with list"));
    }
    if frames.iter().enumerate().any(|(i, f)| f.id != i as u64) {
        return Err(reject("frame ids are not dense"));
    }
    Ok(Snapshot {
        covered_len,
        next_seq,
        frames,
    })
}

/// Load the snapshot at `path`. `Ok(None)` when there is none; `Err` when it
/// exists but cannot be trusted (the caller rebuilds and reports why).
pub fn load_snapshot(path: &Path, uuid: &[u8; 16]) -> Result<Option<Snapshot>> {
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    decode_snapshot(&bytes, uuid).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::frame::{CanonicalEncoding, FrameRole, FrameStatus};
    use std::collections::BTreeMap;

    fn frame(id: u64) -> Frame {
        Frame {
            id,
            timestamp: id as i64,
            kind: Some("k".into()),
            payload_offset: 4096 + id * 10,
            payload_length: 3,
            canonical_encoding: CanonicalEncoding::Plain,
            search_text: Some("t".into()),
            tags: vec!["a:b".into()],
            extra_metadata: BTreeMap::new(),
            role: FrameRole::Document,
            parent_id: None,
            status: FrameStatus::Active,
            supersedes: None,
            superseded_by: None,
        }
    }

    #[test]
    fn roundtrip_through_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.mv2.idx");
        let frames: Vec<Frame> = (0..5).map(frame).collect();
        let uuid = [3u8; 16];
        write_snapshot(&path, &uuid, 9999, 7, &frames).unwrap();
        let snap = load_snapshot(&path, &uuid).unwrap().unwrap();
        assert_eq!(snap.covered_len, 9999);
        assert_eq!(snap.next_seq, 7);
        assert_eq!(snap.frames, frames);
        assert!(!dir.path().join("x.mv2.idx.tmp").exists());
    }

    #[test]
    fn missing_is_none_corrupt_and_foreign_are_errors() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.mv2.idx");
        assert!(load_snapshot(&path, &[0u8; 16]).unwrap().is_none());
        let frames: Vec<Frame> = (0..2).map(frame).collect();
        write_snapshot(&path, &[1u8; 16], 10, 2, &frames).unwrap();
        assert!(matches!(
            load_snapshot(&path, &[2u8; 16]),
            Err(MemoryError::InvalidSnapshot { .. })
        ));
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[50] ^= 1;
        std::fs::write(&path, &bytes).unwrap();
        assert!(matches!(
            load_snapshot(&path, &[1u8; 16]),
            Err(MemoryError::InvalidSnapshot { .. })
        ));
    }
}
