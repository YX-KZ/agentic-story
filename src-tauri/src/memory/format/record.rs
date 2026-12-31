//! Self-describing, self-verifying log records (format 3).
//!
//! Every record after the header is
//!
//! ```text
//! [magic "MV2R" 4][len u32 LE][type u8][flags u8][seq u64 LE][checksum 16][body: len bytes]
//! ```
//!
//! `checksum` = blake3 over header bytes 4..18 (len, type, flags, seq) and
//! the body, truncated to 16 bytes (R2). No record points at another, any
//! prefix of the file is a valid file, and a reader that meets a bad record
//! resyncs on the next magic (`engine/scan.rs`).
//!
//! Body layouts (first byte is always the body version, so a future field is
//! a version bump an old reader skips rather than a positional break; new
//! data otherwise goes in `extra_metadata`, the extension channel):
//!
//! * `Frame` (type 1): `[v=1][meta_len u32 LE][meta bincode][payload bytes]`.
//!   The payload sits last and unencoded so a reader can locate it from the
//!   record offset alone: `payload_offset = body_start + 5 + meta_len`.
//!   `meta` carries id, timestamp, kind, encoding, search text (stored once —
//!   the payload JSON of a dialogue frame no longer duplicates it, R1),
//!   tags, extra_metadata, role, parent, supersedes.
//! * `Supersede` (type 2): `[v=1][target u64 LE][by u64 LE]`.
//! * `Tombstone` (type 3): `[v=1][target u64 LE]`.

use std::collections::BTreeMap;

use bincode::serde::{decode_from_slice, encode_to_vec};
use serde::{Deserialize, Serialize};

use crate::memory::constants::{
    MAX_RECORD_BYTES, RECORD_CHECKSUM_LEN, RECORD_HEADER_SIZE, RECORD_MAGIC,
};
use crate::memory::error::{MemoryError, Result};
use crate::memory::frame::{CanonicalEncoding, FrameId, FrameInsert, FrameRole};

/// Body version this build writes for every record type.
pub const BODY_VERSION: u8 = 1;

/// Record types. Values are part of the on-disk format.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordType {
    Frame = 1,
    Supersede = 2,
    Tombstone = 3,
}

impl RecordType {
    #[must_use]
    pub fn from_byte(b: u8) -> Option<Self> {
        match b {
            1 => Some(Self::Frame),
            2 => Some(Self::Supersede),
            3 => Some(Self::Tombstone),
            _ => None,
        }
    }
}

/// Per-frame metadata stored in a `Frame` record (positional bincode, so
/// its shape is frozen per body version — see the module notes).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FrameMeta {
    pub id: FrameId,
    pub timestamp: i64,
    pub kind: Option<String>,
    pub canonical_encoding: CanonicalEncoding,
    pub search_text: Option<String>,
    pub tags: Vec<String>,
    pub extra_metadata: BTreeMap<String, String>,
    pub role: FrameRole,
    pub parent_id: Option<FrameId>,
    pub supersedes: Option<FrameId>,
}

impl FrameMeta {
    /// Build the metadata for an insert that is being assigned `id` at
    /// `timestamp`. The caller decides the storage encoding (the payload may
    /// have been compressed).
    #[must_use]
    pub fn from_insert(
        id: FrameId,
        timestamp: i64,
        insert: &FrameInsert,
        canonical_encoding: CanonicalEncoding,
    ) -> Self {
        Self {
            id,
            timestamp,
            kind: insert.kind.clone(),
            canonical_encoding,
            search_text: insert.search_text.clone(),
            tags: insert.tags.clone(),
            extra_metadata: insert.extra_metadata.clone(),
            role: insert.role,
            parent_id: insert.parent_id,
            supersedes: insert.supersedes,
        }
    }
}

/// Decoded fixed record header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecordHeader {
    pub len: u32,
    pub type_byte: u8,
    pub flags: u8,
    pub seq: u64,
    pub checksum: [u8; RECORD_CHECKSUM_LEN],
}

/// A decoded record body.
#[derive(Debug)]
pub enum RecordBody {
    /// A frame: its metadata plus where the payload sits *inside the body*.
    Frame {
        meta: FrameMeta,
        payload_start: usize,
        payload_len: usize,
    },
    Supersede {
        target: FrameId,
        by: FrameId,
    },
    Tombstone {
        target: FrameId,
    },
}

fn meta_config() -> impl bincode::config::Config {
    bincode::config::standard()
        .with_fixed_int_encoding()
        .with_little_endian()
        .with_limit::<{ MAX_RECORD_BYTES as usize }>()
}

fn checksum_for(header_tail: &[u8], body: &[u8]) -> [u8; RECORD_CHECKSUM_LEN] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(header_tail);
    hasher.update(body);
    let digest = hasher.finalize();
    let mut out = [0u8; RECORD_CHECKSUM_LEN];
    out.copy_from_slice(&digest.as_bytes()[..RECORD_CHECKSUM_LEN]);
    out
}

/// Frame the body as a complete record (header + body) ready to append.
pub fn encode_record(seq: u64, record_type: RecordType, body: &[u8]) -> Result<Vec<u8>> {
    if body.len() as u64 > MAX_RECORD_BYTES {
        return Err(MemoryError::InvalidRecord {
            offset: 0,
            reason: "record body exceeds MAX_RECORD_BYTES".into(),
        });
    }
    let mut out = Vec::with_capacity(RECORD_HEADER_SIZE + body.len());
    out.extend_from_slice(&RECORD_MAGIC);
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.push(record_type as u8);
    out.push(0); // flags, reserved
    out.extend_from_slice(&seq.to_le_bytes());
    let checksum = checksum_for(&out[4..18], body);
    out.extend_from_slice(&checksum);
    out.extend_from_slice(body);
    Ok(out)
}

/// Encode a `Frame` body. Returns the body and the payload's offset within it.
pub fn encode_frame_body(meta: &FrameMeta, payload: &[u8]) -> Result<(Vec<u8>, usize)> {
    let meta_bytes = encode_to_vec(meta, meta_config())?;
    let mut body = Vec::with_capacity(5 + meta_bytes.len() + payload.len());
    body.push(BODY_VERSION);
    body.extend_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
    body.extend_from_slice(&meta_bytes);
    let payload_start = body.len();
    body.extend_from_slice(payload);
    Ok((body, payload_start))
}

/// A complete `Frame` record: `(record bytes, payload offset within the record)`.
pub fn encode_frame_record(seq: u64, meta: &FrameMeta, payload: &[u8]) -> Result<(Vec<u8>, usize)> {
    let (body, payload_start) = encode_frame_body(meta, payload)?;
    let record = encode_record(seq, RecordType::Frame, &body)?;
    Ok((record, RECORD_HEADER_SIZE + payload_start))
}

/// A complete `Supersede` record.
pub fn encode_supersede_record(seq: u64, target: FrameId, by: FrameId) -> Result<Vec<u8>> {
    let mut body = Vec::with_capacity(17);
    body.push(BODY_VERSION);
    body.extend_from_slice(&target.to_le_bytes());
    body.extend_from_slice(&by.to_le_bytes());
    encode_record(seq, RecordType::Supersede, &body)
}

/// A complete `Tombstone` record.
pub fn encode_tombstone_record(seq: u64, target: FrameId) -> Result<Vec<u8>> {
    let mut body = Vec::with_capacity(9);
    body.push(BODY_VERSION);
    body.extend_from_slice(&target.to_le_bytes());
    encode_record(seq, RecordType::Tombstone, &body)
}

/// Decode the fixed header at the start of `bytes` (which must hold at least
/// `RECORD_HEADER_SIZE` bytes). Checks the magic and the length bound only;
/// the checksum is verified by [`verify_record`] once the body is in hand.
pub fn decode_header(bytes: &[u8]) -> Option<RecordHeader> {
    if bytes.len() < RECORD_HEADER_SIZE || bytes[..4] != RECORD_MAGIC {
        return None;
    }
    let len = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if len as u64 > MAX_RECORD_BYTES {
        return None;
    }
    let mut seq = [0u8; 8];
    seq.copy_from_slice(&bytes[10..18]);
    let mut checksum = [0u8; RECORD_CHECKSUM_LEN];
    checksum.copy_from_slice(&bytes[18..RECORD_HEADER_SIZE]);
    Some(RecordHeader {
        len,
        type_byte: bytes[8],
        flags: bytes[9],
        seq: u64::from_le_bytes(seq),
        checksum,
    })
}

/// True when the record's checksum matches its header and body.
#[must_use]
pub fn verify_record(record: &[u8]) -> bool {
    if record.len() < RECORD_HEADER_SIZE {
        return false;
    }
    let Some(header) = decode_header(record) else {
        return false;
    };
    if record.len() != RECORD_HEADER_SIZE + header.len as usize {
        return false;
    }
    checksum_for(&record[4..18], &record[RECORD_HEADER_SIZE..]) == header.checksum
}

/// Outcome of decoding a body whose record checksum already verified.
#[derive(Debug)]
pub enum BodyDecode {
    Known(RecordBody),
    /// A record type this build does not know (a later minor version).
    UnknownType(u8),
    /// A body version this build does not know (a later minor version).
    UnknownBodyVersion { type_byte: u8, version: u8 },
}

/// Decode a verified record's body.
pub fn decode_body(type_byte: u8, body: &[u8]) -> Result<BodyDecode> {
    let Some(record_type) = RecordType::from_byte(type_byte) else {
        return Ok(BodyDecode::UnknownType(type_byte));
    };
    let Some(&version) = body.first() else {
        return Err(MemoryError::InvalidRecord {
            offset: 0,
            reason: "empty record body".into(),
        });
    };
    if version != BODY_VERSION {
        return Ok(BodyDecode::UnknownBodyVersion {
            type_byte,
            version,
        });
    }
    let decoded = match record_type {
        RecordType::Frame => {
            if body.len() < 5 {
                return Err(MemoryError::InvalidRecord {
                    offset: 0,
                    reason: "frame body shorter than its meta length".into(),
                });
            }
            let meta_len = u32::from_le_bytes([body[1], body[2], body[3], body[4]]) as usize;
            let meta_end = 5usize.checked_add(meta_len).ok_or(MemoryError::InvalidRecord {
                offset: 0,
                reason: "frame meta length overflow".into(),
            })?;
            if meta_end > body.len() {
                return Err(MemoryError::InvalidRecord {
                    offset: 0,
                    reason: "frame meta length exceeds body".into(),
                });
            }
            let (meta, read) = decode_from_slice::<FrameMeta, _>(&body[5..meta_end], meta_config())?;
            if read != meta_len {
                return Err(MemoryError::InvalidRecord {
                    offset: 0,
                    reason: "frame meta has trailing bytes".into(),
                });
            }
            RecordBody::Frame {
                meta,
                payload_start: meta_end,
                payload_len: body.len() - meta_end,
            }
        }
        RecordType::Supersede => {
            if body.len() != 17 {
                return Err(MemoryError::InvalidRecord {
                    offset: 0,
                    reason: "supersede body must be 17 bytes".into(),
                });
            }
            let mut target = [0u8; 8];
            target.copy_from_slice(&body[1..9]);
            let mut by = [0u8; 8];
            by.copy_from_slice(&body[9..17]);
            RecordBody::Supersede {
                target: u64::from_le_bytes(target),
                by: u64::from_le_bytes(by),
            }
        }
        RecordType::Tombstone => {
            if body.len() != 9 {
                return Err(MemoryError::InvalidRecord {
                    offset: 0,
                    reason: "tombstone body must be 9 bytes".into(),
                });
            }
            let mut target = [0u8; 8];
            target.copy_from_slice(&body[1..9]);
            RecordBody::Tombstone {
                target: u64::from_le_bytes(target),
            }
        }
    };
    Ok(BodyDecode::Known(decoded))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_meta() -> FrameMeta {
        let mut extra = BTreeMap::new();
        extra.insert("agentic:story_id".to_string(), "s".to_string());
        FrameMeta {
            id: 42,
            timestamp: 1_790_812_800,
            kind: Some("agentic:dialogue:utterance".into()),
            canonical_encoding: CanonicalEncoding::Plain,
            search_text: Some("hello".into()),
            tags: vec!["speaker:Sarah".into()],
            extra_metadata: extra,
            role: FrameRole::Document,
            parent_id: None,
            supersedes: Some(7),
        }
    }

    #[test]
    fn frame_record_roundtrip_and_payload_offset() {
        let meta = sample_meta();
        let (record, payload_off) = encode_frame_record(3, &meta, b"payload!").unwrap();
        assert!(verify_record(&record));
        let header = decode_header(&record).unwrap();
        assert_eq!(header.seq, 3);
        assert_eq!(header.type_byte, RecordType::Frame as u8);
        assert_eq!(&record[payload_off..], b"payload!");
        match decode_body(header.type_byte, &record[RECORD_HEADER_SIZE..]).unwrap() {
            BodyDecode::Known(RecordBody::Frame {
                meta: decoded,
                payload_start,
                payload_len,
            }) => {
                assert_eq!(decoded, meta);
                assert_eq!(RECORD_HEADER_SIZE + payload_start, payload_off);
                assert_eq!(payload_len, 8);
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn supersede_and_tombstone_roundtrip() {
        let s = encode_supersede_record(1, 4, 9).unwrap();
        assert!(verify_record(&s));
        match decode_body(RecordType::Supersede as u8, &s[RECORD_HEADER_SIZE..]).unwrap() {
            BodyDecode::Known(RecordBody::Supersede { target: 4, by: 9 }) => {}
            other => panic!("unexpected {other:?}"),
        }
        let t = encode_tombstone_record(2, 5).unwrap();
        assert!(verify_record(&t));
        match decode_body(RecordType::Tombstone as u8, &t[RECORD_HEADER_SIZE..]).unwrap() {
            BodyDecode::Known(RecordBody::Tombstone { target: 5 }) => {}
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn checksum_catches_a_flipped_byte_anywhere() {
        let (record, _) = encode_frame_record(0, &sample_meta(), b"abc").unwrap();
        for i in 4..record.len() {
            let mut bad = record.clone();
            bad[i] ^= 0x40;
            assert!(!verify_record(&bad), "flip at {i} went unnoticed");
        }
    }

    #[test]
    fn unknown_type_and_body_version_are_reported_not_errors() {
        match decode_body(200, &[1, 0]).unwrap() {
            BodyDecode::UnknownType(200) => {}
            other => panic!("unexpected {other:?}"),
        }
        match decode_body(RecordType::Tombstone as u8, &[9, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap() {
            BodyDecode::UnknownBodyVersion { version: 9, .. } => {}
            other => panic!("unexpected {other:?}"),
        }
    }
}
