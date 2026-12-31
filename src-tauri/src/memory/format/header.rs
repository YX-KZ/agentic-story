//! The immutable 4 KiB `.mv2` header (format 3).
//!
//! Written once at create and never modified afterwards: no counters,
//! offsets, or checksums of the rest of the file live here, so no append
//! ever touches it and a torn write can never damage it. Everything after
//! the header is a sequence of self-describing records (`record.rs`).
//!
//! ```text
//! [0..4]   magic "MV2\0"
//! [4..6]   version u16 LE (0x0300 = major 3, minor 0)
//! [6]      major, [7] minor (same values, readable without decoding)
//! [8..24]  store uuid (16 bytes; the derived .idx snapshot must match it)
//! [24..32] created_at i64 LE (unix seconds)
//! [32..48] blake3(bytes 0..32) truncated to 16 bytes
//! [48..4096] zero (reserved)
//! ```

use std::io::{Read, Seek, SeekFrom, Write};

use crate::memory::constants::{HEADER_SIZE, MAGIC, SPEC_MAJOR, SPEC_MINOR};
use crate::memory::error::{MemoryError, Result};

const VERSION_OFFSET: usize = 4;
const MAJOR_OFFSET: usize = 6;
const MINOR_OFFSET: usize = 7;
const UUID_OFFSET: usize = 8;
const CREATED_OFFSET: usize = 24;
const CHECKSUM_OFFSET: usize = 32;
const CHECKSUM_END: usize = 48;

/// Decoded header fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Header {
    pub major: u8,
    pub minor: u8,
    pub uuid: [u8; 16],
    pub created_at: i64,
}

impl Header {
    /// A header for a store created by this build.
    #[must_use]
    pub fn new(uuid: [u8; 16], created_at: i64) -> Self {
        Self {
            major: SPEC_MAJOR,
            minor: SPEC_MINOR,
            uuid,
            created_at,
        }
    }

    /// True when the file was written by a later minor of this major: it
    /// opens, and records this build does not know are skipped and reported.
    #[must_use]
    pub fn newer_minor(&self) -> bool {
        self.major == SPEC_MAJOR && self.minor > SPEC_MINOR
    }
}

/// Encoder/decoder for the fixed header region.
pub struct HeaderCodec;

impl HeaderCodec {
    /// Encodes a header into its canonical 4 KiB byte representation.
    #[must_use]
    pub fn encode(header: &Header) -> [u8; HEADER_SIZE] {
        let mut buf = [0u8; HEADER_SIZE];
        buf[..4].copy_from_slice(&MAGIC);
        let version = ((header.major as u16) << 8) | header.minor as u16;
        buf[VERSION_OFFSET..VERSION_OFFSET + 2].copy_from_slice(&version.to_le_bytes());
        buf[MAJOR_OFFSET] = header.major;
        buf[MINOR_OFFSET] = header.minor;
        buf[UUID_OFFSET..UUID_OFFSET + 16].copy_from_slice(&header.uuid);
        buf[CREATED_OFFSET..CREATED_OFFSET + 8].copy_from_slice(&header.created_at.to_le_bytes());
        let digest = blake3::hash(&buf[..CHECKSUM_OFFSET]);
        buf[CHECKSUM_OFFSET..CHECKSUM_END].copy_from_slice(&digest.as_bytes()[..16]);
        buf
    }

    /// Writes the header at the start of the file.
    pub fn write<W: Write + Seek>(mut writer: W, header: &Header) -> Result<()> {
        writer.seek(SeekFrom::Start(0))?;
        writer.write_all(&Self::encode(header))?;
        Ok(())
    }

    /// Reads and validates the header from the start of the file.
    pub fn read<R: Read + Seek>(mut reader: R) -> Result<Header> {
        let mut buf = [0u8; HEADER_SIZE];
        reader.seek(SeekFrom::Start(0))?;
        reader.read_exact(&mut buf).map_err(|_| MemoryError::InvalidHeader {
            reason: "file shorter than the 4 KiB header".into(),
        })?;
        Self::decode(&buf)
    }

    /// Decodes and validates header bytes. Magic and checksum failures are
    /// `InvalidHeader`; another major version is `UnsupportedFormat`. Both
    /// mean the caller must not recreate the file.
    pub fn decode(bytes: &[u8; HEADER_SIZE]) -> Result<Header> {
        if bytes[..4] != MAGIC {
            return Err(MemoryError::InvalidHeader {
                reason: "magic mismatch (not a .mv2 memory file)".into(),
            });
        }
        let major = bytes[MAJOR_OFFSET];
        let minor = bytes[MINOR_OFFSET];
        if major != SPEC_MAJOR {
            let message = if major > SPEC_MAJOR {
                format!(
                    "this memory file (format {major}.{minor}) requires a newer version of Agentic Story"
                )
            } else {
                format!(
                    "this memory file was written in format {major}.{minor}; this build reads format {SPEC_MAJOR} only and keeps the file untouched"
                )
            };
            return Err(MemoryError::UnsupportedFormat {
                found_major: major,
                found_minor: minor,
                message,
            });
        }
        let version = u16::from_le_bytes([bytes[VERSION_OFFSET], bytes[VERSION_OFFSET + 1]]);
        if version != ((major as u16) << 8 | minor as u16) {
            return Err(MemoryError::InvalidHeader {
                reason: "version field disagrees with major/minor bytes".into(),
            });
        }
        let digest = blake3::hash(&bytes[..CHECKSUM_OFFSET]);
        if bytes[CHECKSUM_OFFSET..CHECKSUM_END] != digest.as_bytes()[..16] {
            return Err(MemoryError::ChecksumMismatch { context: "header" });
        }
        let mut uuid = [0u8; 16];
        uuid.copy_from_slice(&bytes[UUID_OFFSET..UUID_OFFSET + 16]);
        let mut created = [0u8; 8];
        created.copy_from_slice(&bytes[CREATED_OFFSET..CREATED_OFFSET + 8]);
        Ok(Header {
            major,
            minor,
            uuid,
            created_at: i64::from_le_bytes(created),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_checksum() {
        let header = Header::new([7u8; 16], 1_790_812_800);
        let bytes = HeaderCodec::encode(&header);
        assert_eq!(HeaderCodec::decode(&bytes).unwrap(), header);
        let mut bad = bytes;
        bad[UUID_OFFSET] ^= 1;
        assert!(matches!(
            HeaderCodec::decode(&bad),
            Err(MemoryError::ChecksumMismatch { context: "header" })
        ));
    }

    #[test]
    fn other_major_is_unsupported_not_invalid() {
        let header = Header::new([1u8; 16], 0);
        let mut bytes = HeaderCodec::encode(&header);
        bytes[MAJOR_OFFSET] = 4;
        bytes[VERSION_OFFSET + 1] = 4;
        match HeaderCodec::decode(&bytes) {
            Err(MemoryError::UnsupportedFormat { found_major: 4, message, .. }) => {
                assert!(message.contains("newer version of Agentic Story"));
            }
            other => panic!("unexpected: {other:?}"),
        }
        // The old 0x0201 layout: refused with the "older build" message.
        let mut old = [0u8; HEADER_SIZE];
        old[..4].copy_from_slice(&MAGIC);
        old[4] = 0x01;
        old[5] = 0x02;
        old[6] = 2;
        old[7] = 1;
        match HeaderCodec::decode(&old) {
            Err(MemoryError::UnsupportedFormat { found_major: 2, .. }) => {}
            other => panic!("unexpected: {other:?}"),
        }
    }

    #[test]
    fn newer_minor_opens() {
        let mut header = Header::new([1u8; 16], 0);
        header.minor = SPEC_MINOR + 1;
        let bytes = HeaderCodec::encode(&header);
        let decoded = HeaderCodec::decode(&bytes).unwrap();
        assert!(decoded.newer_minor());
    }
}
