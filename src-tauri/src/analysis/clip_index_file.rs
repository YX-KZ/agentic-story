//! Reader for the retired per-folder image index (`.clip_index.bin`, format 5),
//! and the checksummed row framing the current file still uses.
//!
//! The app no longer writes this file. Vectors live in `image_vectors.bin`
//! (`image_vectors_file.rs`) and file details in a local cache
//! (`image_files.rs`). A leftover `.clip_index.bin` is read once so its vectors
//! carry over, then removed (`MediaIndex::carry_over`). The row encoders stay
//! for the tests that prove the carry-over.
//!
//! ```text
//! Header (64 B, written once, never modified):
//!   [magic "CLX5" 4][version u16 = 5][flags u16 (bit0 reserved: f16 rows)]
//!   [dim u32][model_signature u64][created_at i64][reserved 20][blake3-16 of bytes 0..48]
//! Row:
//!   [magic "CLXR" 4][len u32][kind u8][flags u8][blake3-16 over len..body][body]
//!   kind 1 Vector : [path_len u16][rel path utf8 '/'][size u64][mtime_s i64][dim × f32 LE]
//!   kind 2 Failed : [path_len u16][rel path][size u64][mtime_s i64][attempts u8][reason_len u16][reason]
//!   kind 3 TextVec: [path_len u16][rel path][size u64][mtime_s i64][sidecar_hash 16][dim u16][dim × f32 LE]
//! ```
//!
//! Rules the reader applies (mirrors the `.mv2` log reader in
//! `memory/engine/scan.rs`): a row is accepted only if magic, length and
//! checksum verify; a bad row followed by a verifiable row is a gap (skipped,
//! reported); a bad row with nothing verifiable after it is a torn tail
//! (everything from it is dropped, reported); unknown row kinds are skipped.
//! The same relative path appended again supersedes the earlier row.

use std::path::{Path, PathBuf};

use memchr::memmem;

pub const INDEX_FILENAME: &str = ".clip_index.bin";
pub const HEADER_MAGIC: [u8; 4] = *b"CLX5";
pub const ROW_MAGIC: [u8; 4] = *b"CLXR";
pub const FORMAT_VERSION: u16 = 5;
pub const HEADER_SIZE: usize = 64;
/// magic 4 + len 4 + kind 1 + flags 1 + checksum 16
pub const ROW_HEADER_SIZE: usize = 26;
const CHECKSUM_LEN: usize = 16;
const HEADER_HASHED: usize = 48;
/// Largest row body accepted (a 1152-dim f32 vector is 4.6 KB; this leaves
/// room for a 64k-dim model and a long path).
pub const MAX_ROW_BYTES: u32 = 1 << 20;

/// `{folder}/.clip_index.bin`.
#[must_use]
pub fn index_path(folder: &Path) -> PathBuf {
    folder.join(INDEX_FILENAME)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexHeader {
    pub dim: u32,
    pub model_signature: u64,
    pub created_at: i64,
    pub flags: u16,
}

impl IndexHeader {
    pub fn encode(&self) -> [u8; HEADER_SIZE] {
        let mut b = [0u8; HEADER_SIZE];
        b[..4].copy_from_slice(&HEADER_MAGIC);
        b[4..6].copy_from_slice(&FORMAT_VERSION.to_le_bytes());
        b[6..8].copy_from_slice(&self.flags.to_le_bytes());
        b[8..12].copy_from_slice(&self.dim.to_le_bytes());
        b[12..20].copy_from_slice(&self.model_signature.to_le_bytes());
        b[20..28].copy_from_slice(&self.created_at.to_le_bytes());
        let digest = blake3::hash(&b[..HEADER_HASHED]);
        b[HEADER_HASHED..HEADER_HASHED + CHECKSUM_LEN].copy_from_slice(&digest.as_bytes()[..CHECKSUM_LEN]);
        b
    }

    /// Decode and validate. Any failure is a reason to discard the file.
    pub fn decode(bytes: &[u8]) -> Result<Self, String> {
        if bytes.first() == Some(&b'{') {
            return Err("version 4 JSON index".into());
        }
        if bytes.len() < HEADER_SIZE {
            return Err("file shorter than the index header".into());
        }
        if bytes[..4] != HEADER_MAGIC {
            return Err("header magic mismatch".into());
        }
        let version = u16::from_le_bytes([bytes[4], bytes[5]]);
        if version != FORMAT_VERSION {
            return Err(format!("index version {version}, this build reads {FORMAT_VERSION}"));
        }
        let digest = blake3::hash(&bytes[..HEADER_HASHED]);
        if bytes[HEADER_HASHED..HEADER_HASHED + CHECKSUM_LEN] != digest.as_bytes()[..CHECKSUM_LEN] {
            return Err("header checksum mismatch".into());
        }
        Ok(Self {
            flags: u16::from_le_bytes([bytes[6], bytes[7]]),
            dim: u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]),
            model_signature: u64::from_le_bytes(bytes[12..20].try_into().expect("8 bytes")),
            created_at: i64::from_le_bytes(bytes[20..28].try_into().expect("8 bytes")),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RowKind {
    Vector = 1,
    Failed = 2,
    TextVec = 3,
}

impl RowKind {
    fn from_byte(b: u8) -> Option<Self> {
        match b {
            1 => Some(Self::Vector),
            2 => Some(Self::Failed),
            3 => Some(Self::TextVec),
            _ => None,
        }
    }
}

/// A decoded row, borrowing the file bytes (vectors stay as raw LE bytes so
/// the caller copies them straight into its matrix).
#[derive(Debug, PartialEq)]
pub enum RowRef<'a> {
    Vector {
        rel: &'a str,
        size: u64,
        mtime: i64,
        /// `dim × 4` bytes, little-endian f32.
        vector: &'a [u8],
    },
    Failed {
        rel: &'a str,
        size: u64,
        mtime: i64,
        attempts: u8,
        reason: &'a str,
    },
    TextVec {
        rel: &'a str,
        size: u64,
        mtime: i64,
        sidecar_hash: [u8; 16],
        dim: u16,
        vector: &'a [u8],
    },
}

fn checksum(len_kind_flags: &[u8], body: &[u8]) -> [u8; CHECKSUM_LEN] {
    let mut h = blake3::Hasher::new();
    h.update(len_kind_flags);
    h.update(body);
    let d = h.finalize();
    let mut out = [0u8; CHECKSUM_LEN];
    out.copy_from_slice(&d.as_bytes()[..CHECKSUM_LEN]);
    out
}

/// One framed row: `[magic][len][kind][flags][checksum][body]`.
pub(super) fn frame(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(ROW_HEADER_SIZE + body.len());
    out.extend_from_slice(&ROW_MAGIC);
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.push(kind);
    out.push(0);
    let sum = checksum(&out[4..10], body);
    out.extend_from_slice(&sum);
    out.extend_from_slice(body);
    out
}

fn push_key(body: &mut Vec<u8>, rel: &str, size: u64, mtime: i64) {
    let rel_bytes = rel.as_bytes();
    body.extend_from_slice(&(rel_bytes.len().min(u16::MAX as usize) as u16).to_le_bytes());
    body.extend_from_slice(&rel_bytes[..rel_bytes.len().min(u16::MAX as usize)]);
    body.extend_from_slice(&size.to_le_bytes());
    body.extend_from_slice(&mtime.to_le_bytes());
}

/// A complete `Vector` row.
pub fn encode_vector_row(rel: &str, size: u64, mtime: i64, vector: &[f32]) -> Vec<u8> {
    let mut body = Vec::with_capacity(2 + rel.len() + 16 + vector.len() * 4);
    push_key(&mut body, rel, size, mtime);
    for x in vector {
        body.extend_from_slice(&x.to_le_bytes());
    }
    frame(RowKind::Vector as u8, &body)
}

/// A complete `Failed` row.
pub fn encode_failed_row(rel: &str, size: u64, mtime: i64, attempts: u8, reason: &str) -> Vec<u8> {
    let reason = &reason.as_bytes()[..reason.len().min(512)];
    let mut body = Vec::with_capacity(2 + rel.len() + 16 + 3 + reason.len());
    push_key(&mut body, rel, size, mtime);
    body.push(attempts);
    body.extend_from_slice(&(reason.len() as u16).to_le_bytes());
    body.extend_from_slice(reason);
    frame(RowKind::Failed as u8, &body)
}

/// A complete `TextVec` row (hybrid retrieval: the description's embedding).
pub fn encode_text_row(rel: &str, size: u64, mtime: i64, sidecar_hash: [u8; 16], vector: &[f32]) -> Vec<u8> {
    let mut body = Vec::with_capacity(2 + rel.len() + 16 + 18 + vector.len() * 4);
    push_key(&mut body, rel, size, mtime);
    body.extend_from_slice(&sidecar_hash);
    body.extend_from_slice(&(vector.len() as u16).to_le_bytes());
    for x in vector {
        body.extend_from_slice(&x.to_le_bytes());
    }
    frame(RowKind::TextVec as u8, &body)
}

/// Validate the row at `off`: magic, length within file and limit, checksum.
/// Returns `(kind byte, body range end)`.
fn verify_row_at(data: &[u8], off: usize) -> Option<(u8, usize)> {
    if off + ROW_HEADER_SIZE > data.len() || data[off..off + 4] != ROW_MAGIC {
        return None;
    }
    let len = u32::from_le_bytes([data[off + 4], data[off + 5], data[off + 6], data[off + 7]]);
    if len > MAX_ROW_BYTES {
        return None;
    }
    let end = off + ROW_HEADER_SIZE + len as usize;
    if end > data.len() {
        return None;
    }
    let stored = &data[off + 10..off + ROW_HEADER_SIZE];
    let computed = checksum(&data[off + 4..off + 10], &data[off + ROW_HEADER_SIZE..end]);
    (stored == computed).then_some((data[off + 8], end))
}

fn next_valid_row(data: &[u8], from: usize) -> Option<usize> {
    let finder = memmem::Finder::new(&ROW_MAGIC);
    let mut search = from;
    while search < data.len() {
        let hit = finder.find(&data[search..])? + search;
        if verify_row_at(data, hit).is_some() {
            return Some(hit);
        }
        search = hit + 1;
    }
    None
}

fn read_key(body: &[u8]) -> Option<(&str, u64, i64, usize)> {
    if body.len() < 2 {
        return None;
    }
    let pl = u16::from_le_bytes([body[0], body[1]]) as usize;
    let end = 2 + pl + 16;
    if body.len() < end {
        return None;
    }
    let rel = std::str::from_utf8(&body[2..2 + pl]).ok()?;
    let size = u64::from_le_bytes(body[2 + pl..10 + pl].try_into().ok()?);
    let mtime = i64::from_le_bytes(body[10 + pl..18 + pl].try_into().ok()?);
    Some((rel, size, mtime, end))
}

/// Decode a verified row body. `None` for a body that does not decode (the
/// caller counts it as a gap).
pub fn decode_row(kind: u8, body: &[u8]) -> Option<Option<RowRef<'_>>> {
    let kind = match RowKind::from_byte(kind) {
        Some(k) => k,
        None => return Some(None), // unknown kind: valid file, skipped row
    };
    let (rel, size, mtime, after) = read_key(body)?;
    let rest = &body[after..];
    let row = match kind {
        RowKind::Vector => {
            if rest.len() % 4 != 0 || rest.is_empty() {
                return None;
            }
            RowRef::Vector { rel, size, mtime, vector: rest }
        }
        RowKind::Failed => {
            if rest.len() < 3 {
                return None;
            }
            let attempts = rest[0];
            let rl = u16::from_le_bytes([rest[1], rest[2]]) as usize;
            if rest.len() < 3 + rl {
                return None;
            }
            let reason = std::str::from_utf8(&rest[3..3 + rl]).ok()?;
            RowRef::Failed { rel, size, mtime, attempts, reason }
        }
        RowKind::TextVec => {
            if rest.len() < 18 {
                return None;
            }
            let mut sidecar_hash = [0u8; 16];
            sidecar_hash.copy_from_slice(&rest[..16]);
            let dim = u16::from_le_bytes([rest[16], rest[17]]);
            let vector = &rest[18..];
            if vector.len() != dim as usize * 4 {
                return None;
            }
            RowRef::TextVec { rel, size, mtime, sidecar_hash, dim, vector }
        }
    };
    Some(Some(row))
}

/// One skipped byte range.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Gap {
    pub offset: u64,
    pub length: u64,
}

/// What a scan found besides the rows.
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct ScanReport {
    /// Rows accepted (any kind).
    pub rows: u64,
    pub unknown_rows: u64,
    pub gaps: Vec<Gap>,
    /// Offset the torn tail starts at (the file should be truncated here).
    pub torn_from: Option<u64>,
    /// End of the last accepted row — the next append offset.
    pub log_end: u64,
}

/// What a [`scan_frames`] sink made of one verified row body.
pub(super) enum Framed {
    Accepted,
    /// A row kind this build does not know: valid, skipped.
    Unknown,
    /// The checksum holds but the body does not decode.
    Bad,
}

/// Scan every row from `from`, handing each decoded row to `sink`. The sink
/// receives rows in file order, so "last one wins" supersession is the
/// sink's job (keep the latest per key).
pub fn scan_rows<'a>(data: &'a [u8], from: usize, mut sink: impl FnMut(RowRef<'a>)) -> ScanReport {
    scan_frames(data, from, |kind, _, body| match decode_row(kind, body) {
        Some(Some(row)) => {
            sink(row);
            Framed::Accepted
        }
        Some(None) => Framed::Unknown,
        None => Framed::Bad,
    })
}

/// Walk the framed rows from `from`: `sink(kind, body offset, body)` for each
/// row whose checksum holds. Resyncs after a damaged row and reports a torn
/// tail.
pub(super) fn scan_frames<'a>(
    data: &'a [u8],
    from: usize,
    mut sink: impl FnMut(u8, usize, &'a [u8]) -> Framed,
) -> ScanReport {
    let mut report = ScanReport::default();
    let mut off = from;
    while off < data.len() {
        let Some((kind, end)) = verify_row_at(data, off) else {
            match next_valid_row(data, off + 1) {
                Some(next) => {
                    report.gaps.push(Gap { offset: off as u64, length: (next - off) as u64 });
                    off = next;
                    continue;
                }
                None => {
                    report.torn_from = Some(off as u64);
                    break;
                }
            }
        };
        match sink(kind, off + ROW_HEADER_SIZE, &data[off + ROW_HEADER_SIZE..end]) {
            Framed::Accepted => report.rows += 1,
            Framed::Unknown => {
                report.rows += 1;
                report.unknown_rows += 1;
            }
            Framed::Bad => report.gaps.push(Gap { offset: off as u64, length: (end - off) as u64 }),
        }
        off = end;
    }
    report.log_end = report.torn_from.unwrap_or(off as u64);
    report
}

/// Convert raw little-endian f32 bytes into floats, appending to `out`.
pub fn push_f32_le(out: &mut Vec<f32>, bytes: &[u8]) {
    out.reserve(bytes.len() / 4);
    for c in bytes.chunks_exact(4) {
        out.push(f32::from_le_bytes([c[0], c[1], c[2], c[3]]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header() -> IndexHeader {
        IndexHeader { dim: 4, model_signature: 77, created_at: 1_790_812_800, flags: 0 }
    }

    fn file_with(rows: &[Vec<u8>]) -> Vec<u8> {
        let mut data = header().encode().to_vec();
        for r in rows {
            data.extend_from_slice(r);
        }
        data
    }

    fn collect(data: &[u8]) -> (Vec<String>, ScanReport) {
        let mut keys = Vec::new();
        let report = scan_rows(data, HEADER_SIZE, |row| {
            let k = match row {
                RowRef::Vector { rel, .. } => format!("v:{rel}"),
                RowRef::Failed { rel, attempts, reason, .. } => format!("f:{rel}:{attempts}:{reason}"),
                RowRef::TextVec { rel, dim, .. } => format!("t:{rel}:{dim}"),
            };
            keys.push(k);
        });
        (keys, report)
    }

    #[test]
    fn header_roundtrip_and_rejections() {
        let h = header();
        let bytes = h.encode();
        assert_eq!(IndexHeader::decode(&bytes).unwrap(), h);
        let mut bad = bytes;
        bad[12] ^= 1;
        assert!(IndexHeader::decode(&bad).unwrap_err().contains("checksum"));
        assert!(IndexHeader::decode(br#"{"version":4,"dimension":1152}"#).unwrap_err().contains("version 4"));
        let mut old = bytes;
        old[4] = 4;
        assert!(IndexHeader::decode(&old).unwrap_err().contains("version"));
    }

    #[test]
    fn rows_roundtrip_in_order() {
        let data = file_with(&[
            encode_vector_row("a.jpg", 10, 20, &[1.0, 0.0, 0.0, 0.0]),
            encode_failed_row("bad.png", 1, 2, 2, "decode failed"),
            encode_text_row("a.jpg", 10, 20, [9u8; 16], &[0.5, 0.5]),
        ]);
        let (keys, report) = collect(&data);
        assert_eq!(keys, vec!["v:a.jpg", "f:bad.png:2:decode failed", "t:a.jpg:2"]);
        assert_eq!(report.rows, 3);
        assert!(report.gaps.is_empty());
        assert!(report.torn_from.is_none());
        assert_eq!(report.log_end, data.len() as u64);
        // vector bytes decode back
        let mut got = Vec::new();
        scan_rows(&data, HEADER_SIZE, |row| {
            if let RowRef::Vector { vector, .. } = row {
                push_f32_le(&mut got, vector);
            }
        });
        assert_eq!(got, vec![1.0, 0.0, 0.0, 0.0]);
    }

    #[test]
    fn torn_tail_and_corrupt_middle() {
        let rows = [
            encode_vector_row("a.jpg", 1, 1, &[1.0; 4]),
            encode_vector_row("b.jpg", 1, 1, &[1.0; 4]),
            encode_vector_row("c.jpg", 1, 1, &[1.0; 4]),
        ];
        let full = file_with(&rows);
        // torn: cut into the last row
        let cut = &full[..full.len() - 7];
        let (keys, report) = collect(cut);
        assert_eq!(keys, vec!["v:a.jpg", "v:b.jpg"]);
        let b_end = HEADER_SIZE + rows[0].len() + rows[1].len();
        assert_eq!(report.torn_from, Some(b_end as u64));
        assert_eq!(report.log_end, b_end as u64);
        // corrupt middle: flip a byte inside b's body
        let mut rot = full.clone();
        rot[HEADER_SIZE + rows[0].len() + ROW_HEADER_SIZE + 5] ^= 0xFF;
        let (keys, report) = collect(&rot);
        assert_eq!(keys, vec!["v:a.jpg", "v:c.jpg"]);
        assert_eq!(report.gaps.len(), 1);
        assert_eq!(report.gaps[0].offset, (HEADER_SIZE + rows[0].len()) as u64);
        assert_eq!(report.gaps[0].length, rows[1].len() as u64);
        assert!(report.torn_from.is_none());
    }

    #[test]
    fn unknown_kind_is_skipped_not_fatal() {
        let mut row = encode_vector_row("a.jpg", 1, 1, &[1.0; 4]);
        row[8] = 200; // kind byte
        let sum = checksum(&row[4..10].to_vec(), &row[ROW_HEADER_SIZE..].to_vec());
        row[10..26].copy_from_slice(&sum);
        let data = file_with(&[row, encode_vector_row("b.jpg", 1, 1, &[1.0; 4])]);
        let (keys, report) = collect(&data);
        assert_eq!(keys, vec!["v:b.jpg"]);
        assert_eq!(report.unknown_rows, 1);
        assert!(report.gaps.is_empty());
    }
}
