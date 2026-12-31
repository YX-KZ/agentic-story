//! On-disk codec for `image_vectors.bin`, the one file that holds a character's
//! or story's image and caption vectors.
//!
//! It sits in the folder's root and is meant to travel with it: every row is
//! keyed by the CONTENT it was made from, never by a path, a file time or
//! anything about the machine. So a download, an unzip or a rename keeps every
//! vector, and players search the author's vectors instead of slightly
//! different ones computed on their own CPU. What is quick to recompute (paths,
//! sizes, times) lives in the local `image_files.rs` cache and never ships.
//!
//! ```text
//! Header (48 B, written once): [magic "AIVF" 4][version u16 = 1][reserved 26][blake3-16 of bytes 0..32]
//! Row: the framing of clip_index_file.rs ([magic][len][kind][flags][blake3-16][body])
//!   kind 1 Image  : [blake3-16 of the image file]  [image model signature u64][dim × f32 LE]
//!   kind 2 Caption: [blake3-16 of the caption text][text model signature u64] [dim × f32 LE]
//! ```
//!
//! Append-only. The last row for a (kind, hash, signature) wins. The signature
//! is per row, so a player on another model adds rows of their own and the
//! author's stay usable for everyone else. An unknown row kind is skipped.
//! Derived data, but slow to make and
//! possibly someone else's work: a file that can't be read is set aside, not
//! deleted.

use std::collections::HashMap;
use std::io::{Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};

use super::clip_index_file::{frame, scan_frames, Framed, ScanReport, ROW_HEADER_SIZE};
use crate::fs::{entry_kind, linked_file_error, EntryKind};

pub const VECTORS_FILENAME: &str = "image_vectors.bin";
pub const HEADER_MAGIC: [u8; 4] = *b"AIVF";
pub const FORMAT_VERSION: u16 = 1;
pub const HEADER_SIZE: usize = 48;
const HEADER_HASHED: usize = 32;
/// Largest file opened (about 180,000 described photos). The file can come
/// from a stranger's download and is read into memory whole.
pub const MAX_FILE_BYTES: u64 = 1 << 30;

/// blake3-16 of an image file's bytes, or of a caption's embedded text.
pub type ContentHash = [u8; 16];

pub fn content_hash(bytes: &[u8]) -> ContentHash {
    blake3::hash(bytes).as_bytes()[..16].try_into().expect("16 bytes")
}

/// `{folder}/image_vectors.bin`.
#[must_use]
pub fn vectors_path(folder: &Path) -> PathBuf {
    folder.join(VECTORS_FILENAME)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VectorKind {
    Image = 1,
    Caption = 2,
}

/// What a vector was made from, and by which model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct VectorKey {
    pub kind: VectorKind,
    pub hash: ContentHash,
    pub signature: u64,
}

pub fn encode_header() -> [u8; HEADER_SIZE] {
    let mut b = [0u8; HEADER_SIZE];
    b[..4].copy_from_slice(&HEADER_MAGIC);
    b[4..6].copy_from_slice(&FORMAT_VERSION.to_le_bytes());
    let digest = blake3::hash(&b[..HEADER_HASHED]);
    b[HEADER_HASHED..].copy_from_slice(&digest.as_bytes()[..HEADER_SIZE - HEADER_HASHED]);
    b
}

/// Why a file can't be used, or `Ok`.
pub fn check_header(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < HEADER_SIZE {
        return Err("file shorter than its header".into());
    }
    if bytes[..4] != HEADER_MAGIC {
        return Err("not an image vector file".into());
    }
    let version = u16::from_le_bytes([bytes[4], bytes[5]]);
    if version != FORMAT_VERSION {
        return Err(format!("format version {version}, this build reads {FORMAT_VERSION}"));
    }
    let digest = blake3::hash(&bytes[..HEADER_HASHED]);
    if bytes[HEADER_HASHED..HEADER_SIZE] != digest.as_bytes()[..HEADER_SIZE - HEADER_HASHED] {
        return Err("header checksum mismatch".into());
    }
    Ok(())
}

pub fn encode_row(key: &VectorKey, vector: &[f32]) -> Vec<u8> {
    let bytes: Vec<u8> = vector.iter().flat_map(|x| x.to_le_bytes()).collect();
    encode_row_bytes(key, &bytes)
}

fn encode_row_bytes(key: &VectorKey, vector: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(24 + vector.len());
    body.extend_from_slice(&key.hash);
    body.extend_from_slice(&key.signature.to_le_bytes());
    body.extend_from_slice(vector);
    frame(key.kind as u8, &body)
}

/// Every stored vector is L2-normalised. Anything else (NaN, infinity, a
/// vector scaled to win every search) is not one the app wrote.
fn is_unit_vector(bytes: &[u8]) -> bool {
    let sum: f32 = bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .map(|x| x * x)
        .sum();
    sum.is_finite() && (0.98..=1.02).contains(&sum)
}

/// The usable rows of a file: the byte range of the newest vector per key.
#[derive(Debug, Default)]
pub struct Rows {
    pub latest: HashMap<VectorKey, Range<usize>>,
    /// Rows replaced by a later one for the same key.
    pub superseded: u64,
    pub report: ScanReport,
}

/// Index the rows of `data`, whose header was checked.
pub fn scan(data: &[u8]) -> Rows {
    let mut latest: HashMap<VectorKey, Range<usize>> = HashMap::new();
    let mut superseded = 0;
    let report = scan_frames(data, HEADER_SIZE, |kind, offset, body| {
        let kind = match kind {
            1 => VectorKind::Image,
            2 => VectorKind::Caption,
            _ => return Framed::Unknown,
        };
        if body.len() <= 24 || (body.len() - 24) % 4 != 0 || !is_unit_vector(&body[24..]) {
            return Framed::Bad;
        }
        let key = VectorKey {
            kind,
            hash: body[..16].try_into().expect("16 bytes"),
            signature: u64::from_le_bytes(body[16..24].try_into().expect("8 bytes")),
        };
        if latest.insert(key, offset + 24..offset + body.len()).is_some() {
            superseded += 1;
        }
        Framed::Accepted
    });
    Rows { latest, superseded, report }
}

/// What is at a folder's `image_vectors.bin`.
#[derive(Debug)]
pub enum Contents {
    Missing,
    Usable(Vec<u8>),
    /// Damaged, from a newer app, or too large; the reason.
    Unusable(String),
    /// A symbolic link or a folder: never read, written or moved; the message.
    Refused(String),
}

pub fn read(path: &Path) -> Contents {
    match entry_kind(path) {
        EntryKind::Missing => return Contents::Missing,
        EntryKind::File => {}
        EntryKind::Link => return Contents::Refused(linked_file_error(VECTORS_FILENAME, "content")),
        EntryKind::Dir | EntryKind::Other => {
            return Contents::Refused(format!("{VECTORS_FILENAME} is not a file"));
        }
    }
    match std::fs::metadata(path) {
        Ok(m) if m.len() > MAX_FILE_BYTES => {
            return Contents::Unusable(format!("larger than {} MB", MAX_FILE_BYTES >> 20));
        }
        Ok(_) => {}
        Err(e) => return Contents::Refused(format!("can't read {VECTORS_FILENAME}: {e}")),
    }
    match std::fs::read(path) {
        // A file that can't be read right now (locked, share offline) is not
        // a damaged one: leave it where it is.
        Err(e) => Contents::Refused(format!("can't read {VECTORS_FILENAME}: {e}")),
        Ok(data) => match check_header(&data) {
            Ok(()) => Contents::Usable(data),
            Err(reason) => Contents::Unusable(reason),
        },
    }
}

/// Move an unusable file out of the way, keeping it. Returns its new name.
pub fn set_aside(path: &Path) -> std::io::Result<String> {
    let mut n = 1;
    loop {
        let name = format!("{VECTORS_FILENAME}.unusable-{n}");
        let target = path.with_file_name(&name);
        if entry_kind(&target) == EntryKind::Missing {
            std::fs::rename(path, target)?;
            return Ok(name);
        }
        n += 1;
    }
}

/// Append framed rows, creating the file when missing. Always writes at the
/// current end, whatever an earlier read saw: the folder may have been
/// replaced by an updated download while the story was open.
pub fn append(path: &Path, rows: &[u8]) -> Result<(), String> {
    let mut file = match entry_kind(path) {
        EntryKind::Missing => {
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .map_err(|e| format!("create {}: {e}", path.display()))?;
            f.write_all(&encode_header()).map_err(|e| e.to_string())?;
            f
        }
        EntryKind::File => {
            use std::io::Read;
            let mut f = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(path)
                .map_err(|e| format!("open {}: {e}", path.display()))?;
            let mut header = Vec::with_capacity(HEADER_SIZE);
            (&mut f).take(HEADER_SIZE as u64).read_to_end(&mut header).map_err(|e| e.to_string())?;
            check_header(&header).map_err(|reason| format!("{}: {reason}", path.display()))?;
            f.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
            f
        }
        EntryKind::Link => return Err(linked_file_error(VECTORS_FILENAME, "content")),
        EntryKind::Dir | EntryKind::Other => return Err(format!("{VECTORS_FILENAME} is not a file")),
    };
    file.write_all(rows).map_err(|e| format!("write {}: {e}", path.display()))?;
    file.sync_data().map_err(|e| e.to_string())
}

/// `data` rewritten with the newest row of each key `keep` accepts, in file
/// order.
pub fn compacted(data: &[u8], rows: &Rows, keep: impl Fn(&VectorKey) -> bool) -> Vec<u8> {
    let mut kept: Vec<(&VectorKey, &Range<usize>)> = rows.latest.iter().filter(|(k, _)| keep(k)).collect();
    kept.sort_by_key(|(_, range)| range.start);
    let mut out = encode_header().to_vec();
    for (key, range) in kept {
        out.extend_from_slice(&encode_row_bytes(key, &data[range.clone()]));
    }
    out
}

/// What [`merge_shipped`] did.
#[derive(Debug, PartialEq, Eq)]
pub enum Merged {
    /// Every shipped vector was already there, unchanged.
    UpToDate,
    Created,
    /// Rows appended to the player's file.
    Added(usize),
}

/// Bring the vectors a build ships into the player's copy of the folder. The
/// shipped vector wins for an image both have, so every player searches the
/// same ones; vectors of the player's own photos are kept.
pub fn merge_shipped(shipped: &Path, dest: &Path) -> Result<Merged, String> {
    let source = match read(shipped) {
        Contents::Usable(data) => data,
        other => return Err(format!("bundled {}: {other:?}", shipped.display())),
    };
    let current = match read(dest) {
        Contents::Usable(data) => data,
        Contents::Refused(message) => return Err(message),
        missing_or_unusable => {
            if let Contents::Unusable(_) = missing_or_unusable {
                set_aside(dest).map_err(|e| e.to_string())?;
            }
            crate::fs::write_atomic(dest, &source).map_err(|e| e.to_string())?;
            return Ok(Merged::Created);
        }
    };
    let (ours, theirs) = (scan(&source), scan(&current));
    let mut missing: Vec<(&VectorKey, &Range<usize>)> = ours
        .latest
        .iter()
        .filter(|(key, range)| theirs.latest.get(*key).map(|r| &current[r.clone()]) != Some(&source[(*range).clone()]))
        .collect();
    if missing.is_empty() {
        return Ok(Merged::UpToDate);
    }
    missing.sort_by_key(|(_, range)| range.start);
    let rows: Vec<u8> = missing.iter().flat_map(|(key, range)| encode_row_bytes(key, &source[(*range).clone()])).collect();
    append(dest, &rows)?;
    Ok(Merged::Added(missing.len()))
}

/// Bytes one row of `dim` floats takes.
pub const fn row_bytes(dim: usize) -> usize {
    ROW_HEADER_SIZE + 24 + dim * 4
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(kind: VectorKind, id: u8, signature: u64) -> VectorKey {
        VectorKey { kind, hash: [id; 16], signature }
    }

    fn file(rows: &[(VectorKey, [f32; 2])]) -> Vec<u8> {
        let mut data = encode_header().to_vec();
        for (k, v) in rows {
            data.extend_from_slice(&encode_row(k, v));
        }
        data
    }

    fn vector(data: &[u8], rows: &Rows, k: &VectorKey) -> Vec<f32> {
        let mut out = Vec::new();
        super::super::clip_index_file::push_f32_le(&mut out, &data[rows.latest[k].clone()]);
        out
    }

    const IMG: VectorKind = VectorKind::Image;

    #[test]
    fn newest_row_wins_per_content_and_model() {
        let (a, a_other_model, caption) = (key(IMG, 1, 7), key(IMG, 1, 8), key(VectorKind::Caption, 1, 7));
        let data = file(&[(a, [1.0, 0.0]), (a_other_model, [0.6, 0.8]), (caption, [0.8, 0.6]), (a, [0.0, 1.0])]);
        let rows = scan(&data);
        assert_eq!((rows.latest.len(), rows.superseded, rows.report.rows), (3, 1, 4));
        assert_eq!(vector(&data, &rows, &a), [0.0, 1.0]);
        assert_eq!(vector(&data, &rows, &a_other_model), [0.6, 0.8]);
        assert_eq!(vector(&data, &rows, &caption), [0.8, 0.6]);
        assert_eq!(encode_row(&a, &[1.0, 0.0]).len(), row_bytes(2));
    }

    #[test]
    fn invalid_numbers_and_unknown_kinds_are_skipped() {
        let good = key(IMG, 3, 7);
        let mut data = file(&[(key(IMG, 1, 7), [f32::NAN, 0.0]), (key(IMG, 2, 7), [100.0, 0.0])]);
        data.extend_from_slice(&frame(99, b"from a newer build"));
        data.extend_from_slice(&frame(1, b"too short"));
        data.extend_from_slice(&encode_row(&good, &[1.0, 0.0]));
        let rows = scan(&data);
        assert_eq!(rows.latest.keys().collect::<Vec<_>>(), [&good]);
        assert_eq!((rows.report.unknown_rows, rows.report.gaps.len()), (1, 3));
    }

    #[test]
    fn header_says_why_a_file_is_unusable() {
        assert!(check_header(&encode_header()).is_ok());
        assert!(check_header(b"short").unwrap_err().contains("shorter"));
        assert!(check_header(&[0u8; 64]).unwrap_err().contains("not an image vector file"));
        let mut newer = encode_header();
        newer[4] = 2;
        assert!(check_header(&newer).unwrap_err().contains("version 2"));
        let mut damaged = encode_header();
        damaged[20] ^= 1;
        assert!(check_header(&damaged).unwrap_err().contains("checksum"));
    }

    #[test]
    fn shipped_vectors_win_and_player_rows_survive_the_merge() {
        let dir = tempfile::tempdir().unwrap();
        let (shipped, dest) = (dir.path().join("shipped.bin"), dir.path().join(VECTORS_FILENAME));
        let (both, ours_only, theirs_only) = (key(IMG, 1, 7), key(IMG, 2, 7), key(IMG, 3, 7));
        std::fs::write(&shipped, file(&[(both, [1.0, 0.0]), (ours_only, [0.6, 0.8])])).unwrap();

        assert_eq!(merge_shipped(&shipped, &dest).unwrap(), Merged::Created);
        assert_eq!(std::fs::read(&dest).unwrap(), std::fs::read(&shipped).unwrap());

        std::fs::write(&dest, file(&[(both, [0.0, 1.0]), (theirs_only, [0.8, 0.6])])).unwrap();
        assert_eq!(merge_shipped(&shipped, &dest).unwrap(), Merged::Added(2));
        let data = std::fs::read(&dest).unwrap();
        let rows = scan(&data);
        assert_eq!(vector(&data, &rows, &both), [1.0, 0.0], "the author's vector wins");
        assert_eq!(vector(&data, &rows, &ours_only), [0.6, 0.8]);
        assert_eq!(vector(&data, &rows, &theirs_only), [0.8, 0.6], "the player's photo stays");

        // Every later launch writes nothing.
        assert_eq!(merge_shipped(&shipped, &dest).unwrap(), Merged::UpToDate);
        assert_eq!(std::fs::read(&dest).unwrap(), data);
    }

    #[test]
    fn an_unusable_file_is_kept_beside_the_shipped_one() {
        let dir = tempfile::tempdir().unwrap();
        let (shipped, dest) = (dir.path().join("shipped.bin"), dir.path().join(VECTORS_FILENAME));
        std::fs::write(&shipped, file(&[(key(IMG, 1, 7), [1.0, 0.0])])).unwrap();
        std::fs::write(dir.path().join("image_vectors.bin.unusable-1"), b"earlier").unwrap();
        std::fs::write(&dest, b"garbage").unwrap();
        assert_eq!(merge_shipped(&shipped, &dest).unwrap(), Merged::Created);
        assert_eq!(std::fs::read(dir.path().join("image_vectors.bin.unusable-1")).unwrap(), b"earlier");
        assert_eq!(std::fs::read(dir.path().join("image_vectors.bin.unusable-2")).unwrap(), b"garbage");
    }

    #[test]
    fn append_never_lands_inside_a_file_that_was_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(VECTORS_FILENAME);
        let (a, b, c) = (key(IMG, 1, 7), key(IMG, 2, 7), key(IMG, 3, 7));
        append(&path, &encode_row(&a, &[1.0, 0.0])).unwrap();
        // An update unzips over the folder while the story is open.
        std::fs::write(&path, file(&[(a, [1.0, 0.0]), (b, [0.6, 0.8])])).unwrap();
        append(&path, &encode_row(&c, &[0.0, 1.0])).unwrap();
        let rows = scan(&std::fs::read(&path).unwrap());
        assert_eq!((rows.latest.len(), rows.report.gaps.len()), (3, 0));
        // A file this build can't read is never appended to.
        std::fs::write(&path, b"garbage").unwrap();
        assert!(append(&path, &encode_row(&c, &[0.0, 1.0])).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"garbage");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_neither_read_nor_written() {
        let dir = tempfile::tempdir().unwrap();
        let (real, path) = (dir.path().join("real.bin"), dir.path().join(VECTORS_FILENAME));
        std::fs::write(&real, file(&[])).unwrap();
        std::os::unix::fs::symlink(&real, &path).unwrap();
        assert!(matches!(read(&path), Contents::Refused(m) if m.contains("symbolic link")));
        assert!(append(&path, b"x").is_err());
        assert_eq!(std::fs::read(&real).unwrap(), file(&[]));
    }
}
