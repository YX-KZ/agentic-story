//! Frame payload reading for `MemoryStore`.
//!
//! Adapted from Memvid v2.0.139 (memvid-core, Apache-2.0) `src/memvid/frame.rs` — drops document chunking, media
//! manifest, MIME-based preview logic. Keeps BlobReader and raw payload access.

use std::fs::File;
use std::io::{self, Cursor, Read, Seek, SeekFrom};

use crate::memory::constants::{HEADER_SIZE, MAX_FRAME_BYTES};
use crate::memory::engine::lifecycle::{decode_canonical_bytes, MemoryStore};
use crate::memory::error::{MemoryError, Result};
use crate::memory::frame::{CanonicalEncoding, Frame, FrameId};

/// Streaming reader over canonical frame bytes.
///
/// For plain payloads the reader clones the file handle to avoid disturbing the
/// store's primary cursor. For Zstd payloads the data is decompressed into memory.
pub struct BlobReader {
    inner: BlobReaderInner,
}

enum BlobReaderInner {
    File {
        file: File,
        start: u64,
        len: u64,
        pos: u64,
    },
    Memory(Cursor<Vec<u8>>),
}

impl BlobReader {
    fn from_file(file: File, start: u64, len: u64) -> Self {
        Self {
            inner: BlobReaderInner::File {
                file,
                start,
                len,
                pos: 0,
            },
        }
    }

    fn from_memory(bytes: Vec<u8>) -> Self {
        Self {
            inner: BlobReaderInner::Memory(Cursor::new(bytes)),
        }
    }

    /// Returns the total number of bytes available.
    #[must_use]
    pub fn len(&self) -> u64 {
        match &self.inner {
            BlobReaderInner::File { len, .. } => *len,
            BlobReaderInner::Memory(cursor) => cursor.get_ref().len() as u64,
        }
    }

    /// Returns `true` if there are no bytes to read.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Read for BlobReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match &mut self.inner {
            BlobReaderInner::File {
                file,
                start,
                len,
                pos,
            } => {
                let remaining = len.saturating_sub(*pos);
                if remaining == 0 {
                    return Ok(0);
                }
                #[allow(clippy::cast_possible_truncation)]
                let to_read = remaining.min(buf.len() as u64) as usize;
                file.seek(SeekFrom::Start(*start + *pos))?;
                let read = file.read(&mut buf[..to_read])?;
                *pos += read as u64;
                Ok(read)
            }
            BlobReaderInner::Memory(cursor) => cursor.read(buf),
        }
    }
}

impl Seek for BlobReader {
    fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
        match &mut self.inner {
            BlobReaderInner::File {
                file: _,
                start: _,
                len,
                pos,
            } => {
                let absolute = match position {
                    SeekFrom::Start(offset) => offset,
                    SeekFrom::End(delta) => {
                        let end = *len as i64;
                        let result = end.checked_add(delta).ok_or_else(|| {
                            io::Error::new(io::ErrorKind::InvalidInput, "seek overflow")
                        })?;
                        if result < 0 {
                            return Err(io::Error::new(
                                io::ErrorKind::InvalidInput,
                                "seek before start",
                            ));
                        }
                        result as u64
                    }
                    SeekFrom::Current(delta) => {
                        let current = *pos as i64;
                        let result = current.checked_add(delta).ok_or_else(|| {
                            io::Error::new(io::ErrorKind::InvalidInput, "seek overflow")
                        })?;
                        if result < 0 {
                            return Err(io::Error::new(
                                io::ErrorKind::InvalidInput,
                                "seek before start",
                            ));
                        }
                        result as u64
                    }
                };

                if absolute > *len {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "seek beyond end",
                    ));
                }

                *pos = absolute;
                Ok(*pos)
            }
            BlobReaderInner::Memory(cursor) => cursor.seek(position),
        }
    }
}

// ---------------------------------------------------------------------------
// Public reader API on MemoryStore
// ---------------------------------------------------------------------------

impl MemoryStore {
    /// Retrieve a frame by its ID.
    pub fn frame_by_id(&self, frame_id: FrameId) -> Result<&Frame> {
        let index =
            usize::try_from(frame_id).map_err(|_| MemoryError::FrameNotFound { frame_id })?;
        self.frames
            .get(index)
            .ok_or(MemoryError::FrameNotFound { frame_id })
    }

    /// The in-memory frame list (dense: index = frame id).
    #[must_use]
    pub fn frames(&self) -> &[Frame] {
        &self.frames
    }

    /// Read the raw canonical payload bytes for a frame, decompressing if needed.
    pub fn frame_payload(&mut self, frame_id: FrameId) -> Result<Vec<u8>> {
        let frame = self.frame_by_id(frame_id)?.clone();
        self.frame_canonical_bytes(&frame)
    }

    /// Read and deserialise a JSON payload from a frame.
    pub fn frame_payload_json<T: serde::de::DeserializeOwned>(
        &mut self,
        frame_id: FrameId,
    ) -> Result<T> {
        let bytes = self.frame_payload(frame_id)?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    /// Get a streaming `BlobReader` for a frame's payload.
    pub fn blob_reader(&mut self, frame_id: FrameId) -> Result<BlobReader> {
        let frame = self.frame_by_id(frame_id)?.clone();
        self.blob_reader_from_frame(&frame)
    }

    fn blob_reader_from_frame(&mut self, frame: &Frame) -> Result<BlobReader> {
        match frame.canonical_encoding {
            CanonicalEncoding::Plain => {
                let file = self.file.try_clone()?;
                Ok(BlobReader::from_file(
                    file,
                    frame.payload_offset,
                    frame.payload_length,
                ))
            }
            CanonicalEncoding::Zstd => {
                let bytes = self.frame_canonical_bytes(frame)?;
                Ok(BlobReader::from_memory(bytes))
            }
        }
    }

    fn frame_canonical_bytes(&mut self, frame: &Frame) -> Result<Vec<u8>> {
        let raw = self.read_frame_payload_bytes(frame)?;
        decode_canonical_bytes(&raw, frame.canonical_encoding, frame.id)
    }

    fn read_frame_payload_bytes(&mut self, frame: &Frame) -> Result<Vec<u8>> {
        if frame.payload_length == 0 {
            return Ok(Vec::new());
        }
        self.validate_frame_bounds(frame)?;
        self.file.seek(SeekFrom::Start(frame.payload_offset))?;
        #[allow(clippy::cast_possible_truncation)]
        let mut buf = vec![0u8; frame.payload_length as usize];
        self.file.read_exact(&mut buf)?;
        Ok(buf)
    }

    fn validate_frame_bounds(&mut self, frame: &Frame) -> Result<()> {
        if frame.payload_length == 0 {
            return Ok(());
        }
        if frame.payload_length > MAX_FRAME_BYTES {
            return Err(MemoryError::InvalidFrame {
                frame_id: frame.id,
                reason: "payload length exceeds maximum",
            });
        }

        if frame.payload_offset < HEADER_SIZE as u64 {
            return Err(MemoryError::InvalidFrame {
                frame_id: frame.id,
                reason: "payload overlaps the header",
            });
        }

        let frame_end = frame
            .payload_offset
            .checked_add(frame.payload_length)
            .ok_or(MemoryError::InvalidFrame {
                frame_id: frame.id,
                reason: "payload range overflow",
            })?;

        if frame_end > self.log_len {
            return Err(MemoryError::InvalidFrame {
                frame_id: frame.id,
                reason: "payload extends past the log",
            });
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::engine::lifecycle::MemoryStore;
    use crate::memory::frame::FrameInsert;

    #[test]
    fn read_payload() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_read.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .put_frame(FrameInsert::new(b"hello world".to_vec()))
            .unwrap();

        let payload = store.frame_payload(0).unwrap();
        assert_eq!(payload, b"hello world");
    }

    #[test]
    fn read_payload_json() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_json.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let data = serde_json::json!({"key": "value", "num": 42});
        store
            .put_frame(FrameInsert::new(Vec::new()).payload_json(&data).unwrap())
            .unwrap();

        let result: serde_json::Value = store.frame_payload_json(0).unwrap();
        assert_eq!(result["key"], "value");
        assert_eq!(result["num"], 42);
    }

    #[test]
    fn read_compressed_payload() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_zstd.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let text = "The quick brown fox jumps over the lazy dog. ".repeat(100);
        store
            .put_frame(FrameInsert::new(text.as_bytes().to_vec()).compress())
            .unwrap();

        let payload = store.frame_payload(0).unwrap();
        assert_eq!(payload, text.as_bytes());

        // Verify compression actually reduced size
        let frame = store.frame_by_id(0).unwrap();
        assert!(frame.payload_length < text.len() as u64);
    }

    #[test]
    fn blob_reader_works() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_blob.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .put_frame(FrameInsert::new(b"blob data".to_vec()))
            .unwrap();

        let mut reader = store.blob_reader(0).unwrap();
        assert_eq!(reader.len(), 9);

        let mut buf = Vec::new();
        reader.read_to_end(&mut buf).unwrap();
        assert_eq!(buf, b"blob data");
    }

    #[test]
    fn frame_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_notfound.mv2");
        let store = MemoryStore::create(&path).unwrap();

        let err = store.frame_by_id(999).unwrap_err();
        assert!(matches!(err, MemoryError::FrameNotFound { frame_id: 999 }));
    }
}
