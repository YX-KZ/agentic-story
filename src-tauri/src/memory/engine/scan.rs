//! Forward scan of the record log: builds the in-memory frame list and
//! applies the recovery rules: a torn tail is dropped, a bad record is skipped.
//!
//! * A record is accepted only if its magic, length, and blake3 check.
//! * A bad record *followed by a verifiable record* is a gap: skipped,
//!   reported with its byte range, and replay continues at the next good
//!   record (resync on the record magic).
//! * A bad record with *no verifiable record after it* is a torn tail (the
//!   crash-mid-append case): everything from its start is dropped. The
//!   writable opener truncates the file there; a read-only opener just
//!   ignores it. Either way the bytes dropped are reported.
//! * Frame ids are carried in the record. A skipped frame leaves a `Deleted`
//!   placeholder (`LOST_FRAME_KIND`) so ids stay dense and every reference
//!   into the list still resolves; the lost ids are reported.
//! * Unknown record types or body versions (a later minor version) are
//!   skipped and reported, never treated as corruption.

use std::collections::BTreeMap;

use memchr::memmem;

use crate::memory::constants::{LOST_FRAME_KIND, RECORD_HEADER_SIZE, RECORD_MAGIC};
use crate::memory::format::record::{
    decode_body, decode_header, verify_record, BodyDecode, RecordBody,
};
use crate::memory::frame::{CanonicalEncoding, Frame, FrameRole, FrameStatus};

/// One skipped byte range.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Gap {
    pub offset: u64,
    pub length: u64,
    pub reason: String,
}

/// Where the frame list came from on open.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case", tag = "source")]
pub enum IndexSource {
    /// The `.mv2.idx` snapshot was valid; only the tail was replayed.
    Snapshot { replayed_records: u64 },
    /// The whole log was scanned (no, stale, or corrupt snapshot).
    Rebuilt { reason: String, records: u64 },
}

/// What happened while opening a store. Consumed by the command layer,
/// which turns anything non-trivial into a Transparency row and an
/// `app.log` line.
#[derive(Debug, Clone, serde::Serialize)]
pub struct OpenReport {
    pub path: String,
    pub frames: usize,
    pub index: IndexSource,
    /// Bytes of torn tail dropped (0 when the log ended cleanly).
    pub truncated_bytes: u64,
    /// Skipped byte ranges mid-file.
    pub gaps: Vec<Gap>,
    /// Frame ids whose records were lost (placeholders inserted).
    pub lost_frame_ids: Vec<u64>,
    /// Records of a type/body version this build does not know.
    pub unknown_records: u64,
    /// The file was written by a newer minor of this format.
    pub newer_minor: bool,
    pub open_ms: u128,
}

impl OpenReport {
    /// True when nothing needs the user's attention.
    #[must_use]
    pub fn is_clean(&self) -> bool {
        self.truncated_bytes == 0
            && self.gaps.is_empty()
            && self.lost_frame_ids.is_empty()
            && self.unknown_records == 0
            && !self.newer_minor
    }

    /// True when the report describes something that should be a warning
    /// (data was skipped or dropped), as opposed to an informational rebuild.
    #[must_use]
    pub fn has_warnings(&self) -> bool {
        self.truncated_bytes > 0 || !self.gaps.is_empty() || !self.lost_frame_ids.is_empty()
    }
}

/// Result of a scan over `data[from..]`.
#[derive(Debug)]
pub struct ScanOutcome {
    /// End of the last accepted record — the next append offset.
    pub log_end: u64,
    /// Start of a torn tail, if any (`log_end` when present).
    pub torn_from: Option<u64>,
    pub records_seen: u64,
    pub gaps: Vec<Gap>,
    pub lost_frame_ids: Vec<u64>,
    pub unknown_records: u64,
}

/// Find the next offset `>= from` at which a *verifiable* record starts.
fn next_valid_record(data: &[u8], from: usize) -> Option<usize> {
    let finder = memmem::Finder::new(&RECORD_MAGIC);
    let mut search = from;
    while search < data.len() {
        let hit = finder.find(&data[search..])? + search;
        if let Some(header) = decode_header(&data[hit..]) {
            let end = hit + RECORD_HEADER_SIZE + header.len as usize;
            if end <= data.len() && verify_record(&data[hit..end]) {
                return Some(hit);
            }
        }
        search = hit + 1;
    }
    None
}

fn placeholder(id: u64) -> Frame {
    Frame {
        id,
        timestamp: 0,
        kind: Some(LOST_FRAME_KIND.to_string()),
        payload_offset: 0,
        payload_length: 0,
        canonical_encoding: CanonicalEncoding::Plain,
        search_text: None,
        tags: Vec::new(),
        extra_metadata: BTreeMap::new(),
        role: FrameRole::Document,
        parent_id: None,
        status: FrameStatus::Deleted,
        supersedes: None,
        superseded_by: None,
    }
}

/// Apply one decoded body to the frame list. `record_offset` is the absolute
/// file offset of the record (needed to place the payload).
fn apply(
    body: RecordBody,
    record_offset: u64,
    frames: &mut Vec<Frame>,
    lost: &mut Vec<u64>,
    gaps: &mut Vec<Gap>,
) {
    match body {
        RecordBody::Frame {
            meta,
            payload_start,
            payload_len,
        } => {
            let next_id = frames.len() as u64;
            if meta.id < next_id {
                gaps.push(Gap {
                    offset: record_offset,
                    length: 0,
                    reason: format!("duplicate frame id {} (already have {})", meta.id, next_id),
                });
                return;
            }
            while (frames.len() as u64) < meta.id {
                let id = frames.len() as u64;
                lost.push(id);
                frames.push(placeholder(id));
            }
            let payload_offset = if payload_len == 0 {
                0
            } else {
                record_offset + RECORD_HEADER_SIZE as u64 + payload_start as u64
            };
            if let Some(old) = meta.supersedes {
                if let Some(prev) = frames.get_mut(old as usize) {
                    prev.status = FrameStatus::Superseded;
                    prev.superseded_by = Some(meta.id);
                }
            }
            frames.push(Frame {
                id: meta.id,
                timestamp: meta.timestamp,
                kind: meta.kind,
                payload_offset,
                payload_length: payload_len as u64,
                canonical_encoding: meta.canonical_encoding,
                search_text: meta.search_text,
                tags: meta.tags,
                extra_metadata: meta.extra_metadata,
                role: meta.role,
                parent_id: meta.parent_id,
                status: FrameStatus::Active,
                supersedes: meta.supersedes,
                superseded_by: None,
            });
        }
        RecordBody::Supersede { target, by } => {
            if let Some(frame) = frames.get_mut(target as usize) {
                frame.status = FrameStatus::Superseded;
                frame.superseded_by = Some(by);
            }
        }
        RecordBody::Tombstone { target } => {
            if let Some(frame) = frames.get_mut(target as usize) {
                frame.status = FrameStatus::Deleted;
            }
        }
    }
}

/// Scan `data` from `from` to the end, applying every valid record to
/// `frames` and advancing `next_seq`.
pub fn scan_log(data: &[u8], from: u64, frames: &mut Vec<Frame>, next_seq: &mut u64) -> ScanOutcome {
    let len = data.len();
    let mut off = from as usize;
    let mut gaps = Vec::new();
    let mut lost = Vec::new();
    let mut unknown = 0u64;
    let mut records = 0u64;
    let mut torn_from = None;

    while off < len {
        let valid_here = decode_header(&data[off..]).and_then(|header| {
            let end = off + RECORD_HEADER_SIZE + header.len as usize;
            (end <= len && verify_record(&data[off..end])).then_some((header, end))
        });

        let Some((header, end)) = valid_here else {
            match next_valid_record(data, off + 1) {
                Some(next) => {
                    gaps.push(Gap {
                        offset: off as u64,
                        length: (next - off) as u64,
                        reason: "unreadable record (bad magic, length, or checksum); resynced on the next valid record".to_string(),
                    });
                    off = next;
                    continue;
                }
                None => {
                    torn_from = Some(off as u64);
                    break;
                }
            }
        };

        records += 1;
        *next_seq = header.seq.saturating_add(1);
        match decode_body(header.type_byte, &data[off + RECORD_HEADER_SIZE..end]) {
            Ok(BodyDecode::Known(body)) => {
                apply(body, off as u64, frames, &mut lost, &mut gaps);
            }
            Ok(BodyDecode::UnknownType(_)) | Ok(BodyDecode::UnknownBodyVersion { .. }) => {
                unknown += 1;
            }
            Err(e) => {
                // Checksum passed but the body does not decode: a writer bug
                // or an unknown layout. Skip it like an unknown record.
                gaps.push(Gap {
                    offset: off as u64,
                    length: (end - off) as u64,
                    reason: format!("record verified but its body did not decode: {e}"),
                });
            }
        }
        off = end;
    }

    ScanOutcome {
        log_end: torn_from.unwrap_or(off as u64),
        torn_from,
        records_seen: records,
        gaps,
        lost_frame_ids: lost,
        unknown_records: unknown,
    }
}

/// True when a verifiable record starts exactly at `offset` (or `offset` is
/// the end of the data). Used to validate a snapshot's covered length
/// before replaying the tail from it.
#[must_use]
pub fn is_record_boundary(data: &[u8], offset: u64) -> bool {
    let off = offset as usize;
    if off == data.len() {
        return true;
    }
    if off > data.len() {
        return false;
    }
    decode_header(&data[off..]).is_some_and(|header| {
        let end = off + RECORD_HEADER_SIZE + header.len as usize;
        end <= data.len() && verify_record(&data[off..end])
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::format::record::{
        encode_frame_record, encode_supersede_record, encode_tombstone_record, FrameMeta,
    };

    fn meta(id: u64) -> FrameMeta {
        FrameMeta {
            id,
            timestamp: 100 + id as i64,
            kind: Some("k".into()),
            canonical_encoding: CanonicalEncoding::Plain,
            search_text: Some(format!("text {id}")),
            tags: vec![],
            extra_metadata: BTreeMap::new(),
            role: FrameRole::Document,
            parent_id: None,
            supersedes: None,
        }
    }

    fn log_of(n: u64) -> (Vec<u8>, Vec<usize>) {
        let mut data = Vec::new();
        let mut starts = Vec::new();
        for i in 0..n {
            starts.push(data.len());
            let (rec, _) = encode_frame_record(i, &meta(i), format!("p{i}").as_bytes()).unwrap();
            data.extend_from_slice(&rec);
        }
        (data, starts)
    }

    #[test]
    fn clean_log_replays_every_record_with_payload_offsets() {
        let (data, starts) = log_of(5);
        let mut frames = Vec::new();
        let mut seq = 0;
        let out = scan_log(&data, 0, &mut frames, &mut seq);
        assert_eq!(out.log_end, data.len() as u64);
        assert!(out.torn_from.is_none());
        assert!(out.gaps.is_empty());
        assert_eq!(frames.len(), 5);
        assert_eq!(seq, 5);
        for (i, f) in frames.iter().enumerate() {
            assert_eq!(f.id as usize, i);
            let p = f.payload_offset as usize;
            assert_eq!(&data[p..p + f.payload_length as usize], format!("p{i}").as_bytes());
            assert!(p > starts[i]);
        }
    }

    #[test]
    fn torn_tail_is_dropped_and_reported() {
        let (data, starts) = log_of(4);
        let cut = &data[..starts[3] + 10];
        let mut frames = Vec::new();
        let mut seq = 0;
        let out = scan_log(cut, 0, &mut frames, &mut seq);
        assert_eq!(frames.len(), 3);
        assert_eq!(out.log_end, starts[3] as u64);
        assert_eq!(out.torn_from, Some(starts[3] as u64));
        assert!(out.gaps.is_empty());
    }

    #[test]
    fn corrupt_middle_record_is_skipped_with_a_placeholder() {
        let (mut data, starts) = log_of(5);
        data[starts[2] + 40] ^= 0xFF; // inside record 2's body
        let mut frames = Vec::new();
        let mut seq = 0;
        let out = scan_log(&data, 0, &mut frames, &mut seq);
        assert_eq!(frames.len(), 5);
        assert_eq!(out.gaps.len(), 1);
        assert_eq!(out.gaps[0].offset, starts[2] as u64);
        assert_eq!(out.gaps[0].length, (starts[3] - starts[2]) as u64);
        assert_eq!(out.lost_frame_ids, vec![2]);
        assert_eq!(frames[2].status, FrameStatus::Deleted);
        assert_eq!(frames[2].kind.as_deref(), Some(LOST_FRAME_KIND));
        assert_eq!(frames[3].id, 3);
        assert_eq!(frames[4].search_text.as_deref(), Some("text 4"));
        assert!(out.torn_from.is_none());
        assert_eq!(out.log_end, data.len() as u64);
    }

    #[test]
    fn garbage_between_records_is_a_gap() {
        let (data, starts) = log_of(3);
        let mut mixed = data[..starts[1]].to_vec();
        mixed.extend_from_slice(b"MV2Rgarbage that looks like a header but is not");
        mixed.extend_from_slice(&data[starts[1]..]);
        let mut frames = Vec::new();
        let mut seq = 0;
        let out = scan_log(&mixed, 0, &mut frames, &mut seq);
        assert_eq!(frames.len(), 3);
        assert_eq!(out.gaps.len(), 1);
        assert!(out.lost_frame_ids.is_empty());
    }

    #[test]
    fn status_records_apply_in_order() {
        let (mut data, _) = log_of(3);
        data.extend_from_slice(&encode_supersede_record(3, 0, 2).unwrap());
        data.extend_from_slice(&encode_tombstone_record(4, 1).unwrap());
        let mut frames = Vec::new();
        let mut seq = 0;
        scan_log(&data, 0, &mut frames, &mut seq);
        assert_eq!(frames[0].status, FrameStatus::Superseded);
        assert_eq!(frames[0].superseded_by, Some(2));
        assert_eq!(frames[1].status, FrameStatus::Deleted);
        assert_eq!(seq, 5);
    }

    #[test]
    fn boundary_check() {
        let (data, starts) = log_of(2);
        assert!(is_record_boundary(&data, starts[1] as u64));
        assert!(is_record_boundary(&data, data.len() as u64));
        assert!(!is_record_boundary(&data, starts[1] as u64 + 3));
        assert!(!is_record_boundary(&data, data.len() as u64 + 1));
    }
}
