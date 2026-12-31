//! One durable, final-layout partial per download. Checkpoints follow fsync;
//! installation follows a whole-file checksum, never an engine load.

use serde::{Deserialize, Serialize};
use super::download::Sha256Hasher;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

pub const CHECKPOINT_BYTES: u64 = 16 * 1024 * 1024;
pub const SPACE_RESERVE: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum ErrorKind {
    Cancelled,
    Network,
    Storage,
    Integrity,
    Source,
}

#[derive(Debug, Clone)]
pub struct DownloadError {
    pub kind: ErrorKind,
    pub message: String,
}
pub type Result<T> = std::result::Result<T, DownloadError>;

impl std::fmt::Display for DownloadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl DownloadError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
    pub fn cancelled() -> Self {
        Self::new(ErrorKind::Cancelled, "Download cancelled")
    }
    pub fn io(path: &Path, e: io::Error) -> Self {
        // ENOSPC/EDQUOT on Unix; ERROR_DISK_FULL/HANDLE_DISK_FULL on Windows.
        #[cfg(unix)]
        let full = matches!(e.raw_os_error(), Some(28 | 69 | 122));
        #[cfg(windows)]
        let full = matches!(e.raw_os_error(), Some(39 | 112 | 1816));
        #[cfg(not(any(unix, windows)))]
        let full = false;
        let message = if full {
            format!("Not enough disk space or disk quota at {}. Free space and Resume download; saved progress is retained. ({e})", path.display())
        } else {
            format!("Cannot save download at {}: {e}. Saved progress is retained; restore access and Resume download.", path.display())
        };
        Self::new(ErrorKind::Storage, message)
    }
}

pub fn cancelled(cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Ordering::Relaxed) {
        Err(DownloadError::cancelled())
    } else {
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Source {
    pub url: String,
    /// Pinned HF commit URL, or original URL guarded by the HTTP entity tag.
    pub request_url: String,
    pub size: Option<u64>,
    pub sha256: Option<String>,
    pub etag: Option<String>,
    pub xet_hash: Option<String>,
}

impl Source {
    pub fn new(url: &str) -> Self {
        Self {
            url: url.into(),
            request_url: url.into(),
            size: None,
            sha256: None,
            etag: None,
            xet_hash: None,
        }
    }
    pub fn resumable(&self) -> bool {
        self.sha256.is_some() || self.etag.is_some() || self.xet_hash.is_some()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Block {
    end: u64,
    sha256: String,
}

/// A shortcut for an unchanged, fully checkpointed partial, not an integrity
/// guarantee. The publisher SHA-256 remains mandatory for this fast path.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
struct PartialFingerprint {
    length: u64,
    modified_nanos: u128,
    created_nanos: Option<u128>,
    changed_nanos: Option<i128>,
}

impl PartialFingerprint {
    fn read(meta: &std::fs::Metadata) -> Option<Self> {
        #[cfg(unix)]
        let changed_nanos = {
            use std::os::unix::fs::MetadataExt;
            Some(i128::from(meta.ctime()) * 1_000_000_000 + i128::from(meta.ctime_nsec()))
        };
        #[cfg(not(unix))]
        let changed_nanos = None;
        Some(Self {
            length: meta.len(),
            modified_nanos: modified_nanos(meta)?,
            created_nanos: meta
                .created()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos()),
            changed_nanos,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Checkpoint {
    pub source: Source,
    blocks: Vec<Block>,
    /// Written before rename; lets a new process finish a half-committed install.
    verified_sha256: Option<String>,
    rejected: bool,
    #[serde(default)]
    fingerprint: Option<PartialFingerprint>,
}
impl Checkpoint {
    pub fn len(&self) -> u64 {
        self.blocks.last().map_or(0, |b| b.end)
    }
}

pub fn part_path(dest: &Path) -> PathBuf {
    dest.with_extension(
        dest.extension()
            .map(|e| format!("{}.part", e.to_string_lossy()))
            .unwrap_or_else(|| "part".into()),
    )
}
pub fn checkpoint_path(dest: &Path) -> PathBuf {
    PathBuf::from(format!("{}.resume.json", part_path(dest).display()))
}
pub fn stamp_path(dest: &Path) -> PathBuf {
    PathBuf::from(format!("{}.download.json", dest.display()))
}

fn atomic_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let mut file =
        atomic_write_file::AtomicWriteFile::open(path).map_err(|e| DownloadError::io(path, e))?;
    serde_json::to_writer(&mut file, value).map_err(|e| {
        DownloadError::new(
            ErrorKind::Storage,
            format!(
                "Cannot save download checkpoint {}: {e}. Saved progress is retained.",
                path.display()
            ),
        )
    })?;
    file.commit().map_err(|e| DownloadError::io(path, e))
}

pub fn read_checkpoint(dest: &Path) -> Result<Option<Checkpoint>> {
    let path = checkpoint_path(dest);
    match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|e| {
            DownloadError::new(
                ErrorKind::Storage,
                format!(
                    "Cannot read saved download {}: {e}. The partial file has been kept.",
                    path.display()
                ),
            )
        }),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(DownloadError::io(&path, e)),
    }
}

pub fn saved_source(dest: &Path, url: &str, expected_sha: Option<&str>) -> Result<Option<Source>> {
    Ok(read_checkpoint(dest)?
        .filter(|c| {
            c.source.url == url
                && expected_sha.is_none_or(|sha| c.source.sha256.as_deref() == Some(sha))
        })
        .map(|c| c.source))
}

pub fn saved_bytes(dest: &Path, source: &Source) -> Result<u64> {
    Ok(read_checkpoint(dest)?
        .filter(|c| &c.source == source && !c.rejected)
        .map_or(0, |c| {
            c.len()
                .min(part_path(dest).metadata().map_or(0, |m| m.len()))
        }))
}

/// Persist the resolved identity of not-yet-started shards too. A resumed
/// plan must not combine yesterday's first shard with today's second shard.
pub fn record_source(dest: &Path, source: &Source) -> Result<()> {
    if dest.exists() || part_path(dest).exists() || checkpoint_path(dest).exists() {
        return Ok(());
    }
    let parent = dest.parent().unwrap();
    std::fs::create_dir_all(parent).map_err(|e| DownloadError::io(parent, e))?;
    atomic_json(
        &checkpoint_path(dest),
        &Checkpoint {
            source: source.clone(),
            blocks: vec![],
            verified_sha256: None,
            rejected: false,
            fingerprint: None,
        },
    )
}

/// Files written by the old Xet cache are disposable and never installed
/// models. The caller supplies this only after validating cache ownership.
pub fn legacy_bytes(root: Option<&Path>) -> u64 {
    root.map_or(0, |root| {
        crate::fs::walk_files(root).iter().fold(0u64, |n, f| {
            n.saturating_add(
                f.path
                    .metadata()
                    .map_or(0, |m| allocated_bytes(&f.path, &m)),
            )
        })
    })
}

fn allocated_bytes(_path: &Path, meta: &std::fs::Metadata) -> u64 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.blocks().saturating_mul(512)
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCompressedFileSizeW(path: *const u16, high: *mut u32) -> u32;
            fn SetLastError(code: u32);
            fn GetLastError() -> u32;
        }
        let wide: Vec<u16> = _path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut high = 0u32;
        // SAFETY: valid NUL-terminated input and writable output, synchronous.
        // Credit zero on error rather than overestimating reclaimable storage.
        let low = unsafe {
            SetLastError(0);
            let low = GetCompressedFileSizeW(wide.as_ptr(), &mut high);
            if low == u32::MAX && GetLastError() != 0 {
                return 0;
            }
            low
        };
        let _ = meta;
        (u64::from(high) << 32) | u64::from(low)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = meta;
        0
    }
}

pub fn space_required(remaining: u64) -> u64 {
    remaining.saturating_add(SPACE_RESERVE)
}

pub fn check_available(
    path: &Path,
    available: u64,
    remaining: u64,
    reclaimable: u64,
) -> Result<()> {
    let needed = space_required(remaining);
    if available.saturating_add(reclaimable) < needed {
        let additional = needed.saturating_sub(available.saturating_add(reclaimable));
        return Err(DownloadError::new(ErrorKind::Storage, format!(
            "Not enough disk space at {}: {:.2} GB available, {:.2} GB remaining plus {:.2} GB working reserve. Free at least {:.2} GB more and Resume download. Saved progress is retained.",
            path.display(), available as f64 / 1e9, remaining as f64 / 1e9,
            SPACE_RESERVE as f64 / 1e9, additional as f64 / 1e9)));
    }
    Ok(())
}

pub fn check_space(path: &Path, remaining: u64, legacy: Option<&Path>) -> Result<()> {
    let available = fs2::available_space(path).map_err(|e| DownloadError::io(path, e))?;
    check_available(path, available, remaining, legacy_bytes(legacy))
}

/// Reclaim old cache only under space pressure. Prefer consumed cache entries
/// in the Xet adapter; a still-needed evicted entry can be fetched again. The
/// durable .part is never an eviction candidate.
pub fn make_write_room(path: &Path, additional: u64, legacy: Option<&Path>) -> Result<()> {
    let mut available = fs2::available_space(path).map_err(|e| DownloadError::io(path, e))?;
    let needed = space_required(additional);
    if available < needed {
        if let Some(root) = legacy {
            for file in crate::fs::walk_files(root) {
                if available >= needed {
                    break;
                }
                std::fs::remove_file(&file.path).map_err(|e| DownloadError::io(&file.path, e))?;
                available = fs2::available_space(path).map_err(|e| DownloadError::io(path, e))?;
            }
            log::info!("Reclaimed old download cache to preserve disk working space");
        }
    }
    check_available(path, available, additional, 0)
}

pub struct PartialFile {
    pub dest: PathBuf,
    pub path: PathBuf,
    pub checkpoint: Checkpoint,
    file: Option<tokio::fs::File>,
    pub written: u64,
    pub resume_scanned_bytes: u64,
    block_hash: Sha256Hasher,
    block_len: u64,
    legacy: Option<PathBuf>,
    #[cfg(test)]
    pub failure: Option<TestFailure>,
}

#[cfg(test)]
#[derive(Clone, Copy)]
pub enum TestFailure {
    WriteAfter(u64),
    Sync,
    Checkpoint,
}

impl PartialFile {
    /// Reuse unchanged checkpointed data when final publisher verification is
    /// available; otherwise validate every saved block. Legacy
    /// URL-marked prefixes may be imported when a publisher hash will verify
    /// the resulting file. An unrecorded Xet .part needs cache-owner proof too.
    pub async fn open(
        dest: &Path,
        source: Source,
        legacy: Option<PathBuf>,
        import_legacy: bool,
        cancel: &AtomicBool,
    ) -> Result<Self> {
        cancelled(cancel)?;
        let path = part_path(dest);
        if path
            .symlink_metadata()
            .is_ok_and(|m| m.file_type().is_symlink())
        {
            return Err(DownloadError::new(
                ErrorKind::Storage,
                format!(
                    "Partial download {} is a symbolic link; it was not modified.",
                    path.display()
                ),
            ));
        }
        let parent = dest.parent().ok_or_else(|| {
            DownloadError::new(ErrorKind::Storage, "Download destination has no parent")
        })?;
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| DownloadError::io(parent, e))?;
        let saved = read_checkpoint(dest)?;
        let matching = saved
            .as_ref()
            .is_some_and(|c| c.source == source && !c.rejected && source.resumable());
        let mut checkpoint = if matching {
            saved.unwrap()
        } else {
            Checkpoint {
                source,
                blocks: vec![],
                verified_sha256: None,
                rejected: false,
                fingerprint: None,
            }
        };
        let mut file = tokio::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)
            .await
            .map_err(|e| DownloadError::io(&path, e))?;
        let metadata = file
            .metadata()
            .await
            .map_err(|e| DownloadError::io(&path, e))?;
        let actual_len = metadata.len();
        let fingerprint = PartialFingerprint::read(&metadata);
        let checkpoint_end = checkpoint.len();
        let valid_prefix = checkpoint.blocks.iter().try_fold(0, |start, block| {
            (block.end > start
                && block.end - start <= CHECKPOINT_BYTES
                && block.end <= actual_len
                && checkpoint.source.size.is_none_or(|size| block.end <= size))
            .then_some(block.end)
        });
        let unchanged = matching
            && checkpoint.source.sha256.is_some()
            && checkpoint.fingerprint.is_some()
            && checkpoint.fingerprint == fingerprint
            && valid_prefix == Some(actual_len);
        // A killed writer can leave up to one block beyond the synced
        // checkpoint. Check its committed boundary instead of rereading the
        // entire prefix. Final publisher verification still covers every byte.
        let interrupted_tail = matching
            && checkpoint.source.sha256.is_some()
            && checkpoint_end > 0
            && valid_prefix == Some(checkpoint_end)
            && actual_len > checkpoint_end
            && actual_len - checkpoint_end <= CHECKPOINT_BYTES
            && checkpoint
                .fingerprint
                .as_ref()
                .zip(fingerprint.as_ref())
                .is_some_and(|(saved, now)| {
                    saved.length == checkpoint_end
                        && saved.created_nanos.is_some()
                        && saved.created_nanos == now.created_nanos
                });
        let marker_matches = std::fs::read_to_string(format!("{}.url", path.display()))
            .ok()
            .is_some_and(|url| url == checkpoint.source.url);
        let import = !matching
            && saved_source(dest, &checkpoint.source.url, None)?.is_none()
            && checkpoint.source.sha256.is_some()
            && (marker_matches || import_legacy);
        let mut validated = Vec::new();
        let mut start = 0u64;
        let mut resume_scanned_bytes = 0;
        let mut buffer = vec![0u8; 1024 * 1024];
        let mut boundary_valid = false;
        if interrupted_tail {
            let last = checkpoint.blocks.last().unwrap();
            let boundary_start = checkpoint.blocks.iter().rev().nth(1).map_or(0, |b| b.end);
            file.seek(io::SeekFrom::Start(boundary_start))
                .await
                .map_err(|e| DownloadError::io(&path, e))?;
            let hash = hash_range(
                &mut file,
                last.end - boundary_start,
                &mut buffer,
                cancel,
                &path,
            )
            .await?;
            resume_scanned_bytes += last.end - boundary_start;
            boundary_valid = hash == last.sha256;
            if !boundary_valid {
                file.seek(io::SeekFrom::Start(0))
                    .await
                    .map_err(|e| DownloadError::io(&path, e))?;
            }
        }
        if unchanged || boundary_valid {
            validated = checkpoint.blocks.clone();
            start = checkpoint_end;
        } else if import {
            while start < actual_len.min(checkpoint.source.size.unwrap_or(actual_len)) {
                let end = (start + CHECKPOINT_BYTES)
                    .min(actual_len)
                    .min(checkpoint.source.size.unwrap_or(actual_len));
                let hash = hash_range(&mut file, end - start, &mut buffer, cancel, &path).await?;
                resume_scanned_bytes += end - start;
                validated.push(Block { end, sha256: hash });
                start = end;
            }
        } else if matching {
            for block in &checkpoint.blocks {
                cancelled(cancel)?;
                if block.end <= start
                    || block.end - start > CHECKPOINT_BYTES
                    || block.end > actual_len
                    || checkpoint.source.size.is_some_and(|size| block.end > size)
                {
                    break;
                }
                let hash =
                    hash_range(&mut file, block.end - start, &mut buffer, cancel, &path).await?;
                resume_scanned_bytes += block.end - start;
                if hash != block.sha256 {
                    break;
                }
                validated.push(block.clone());
                start = block.end;
            }
        }
        checkpoint.blocks = validated;
        checkpoint.verified_sha256 = None;
        file.set_len(start)
            .await
            .map_err(|e| DownloadError::io(&path, e))?;
        file.seek(io::SeekFrom::Start(start))
            .await
            .map_err(|e| DownloadError::io(&path, e))?;
        file.sync_all()
            .await
            .map_err(|e| DownloadError::io(&path, e))?;
        checkpoint.fingerprint = PartialFingerprint::read(
            &file
                .metadata()
                .await
                .map_err(|e| DownloadError::io(&path, e))?,
        );
        atomic_json(&checkpoint_path(dest), &checkpoint)?;
        Ok(Self {
            dest: dest.into(),
            path,
            checkpoint,
            file: Some(file),
            written: start,
            resume_scanned_bytes,
            block_hash: Sha256Hasher::new(),
            block_len: 0,
            legacy,
            #[cfg(test)]
            failure: None,
        })
    }

    pub fn source(&self) -> &Source {
        &self.checkpoint.source
    }
    pub fn remaining(&self) -> u64 {
        self.source()
            .size
            .unwrap_or(self.written)
            .saturating_sub(self.written)
    }

    pub fn check_space(&self) -> Result<()> {
        check_space(
            self.path.parent().unwrap(),
            self.remaining(),
            self.legacy.as_deref(),
        )
    }

    pub fn update_source(&mut self, source: Source) -> Result<()> {
        self.checkpoint.source = source;
        atomic_json(&checkpoint_path(&self.dest), &self.checkpoint)
    }

    pub async fn reset(&mut self) -> Result<()> {
        let file = self.file.as_mut().unwrap();
        file.set_len(0)
            .await
            .map_err(|e| DownloadError::io(&self.path, e))?;
        file.seek(io::SeekFrom::Start(0))
            .await
            .map_err(|e| DownloadError::io(&self.path, e))?;
        file.sync_all()
            .await
            .map_err(|e| DownloadError::io(&self.path, e))?;
        self.written = 0;
        self.block_len = 0;
        self.block_hash = Sha256Hasher::new();
        self.checkpoint.blocks.clear();
        self.checkpoint.verified_sha256 = None;
        self.checkpoint.rejected = false;
        self.checkpoint.fingerprint = None;
        atomic_json(&checkpoint_path(&self.dest), &self.checkpoint)
    }

    pub async fn write(&mut self, mut data: &[u8], cancel: &AtomicBool) -> Result<()> {
        if self
            .source()
            .size
            .is_some_and(|size| data.len() as u64 > size.saturating_sub(self.written))
        {
            return Err(DownloadError::new(
                ErrorKind::Integrity,
                "Server sent more bytes than the expected file size. Partial download retained.",
            ));
        }
        while !data.is_empty() {
            cancelled(cancel)?;
            if self.block_len == 0 {
                self.check_space()?;
                make_write_room(
                    self.path.parent().unwrap(),
                    CHECKPOINT_BYTES.min(self.remaining().max(data.len() as u64)),
                    self.legacy.as_deref(),
                )?;
            }
            let n = data.len().min((CHECKPOINT_BYTES - self.block_len) as usize);
            #[cfg(test)]
            if let Some(TestFailure::WriteAfter(limit)) = self.failure {
                if self.written.saturating_add(n as u64) > limit {
                    let keep = limit.saturating_sub(self.written).min(n as u64) as usize;
                    self.file
                        .as_mut()
                        .unwrap()
                        .write_all(&data[..keep])
                        .await
                        .unwrap();
                    self.file.as_mut().unwrap().flush().await.unwrap();
                    return Err(DownloadError::io(
                        &self.path,
                        io::Error::from_raw_os_error(28),
                    ));
                }
            }
            self.file
                .as_mut()
                .unwrap()
                .write_all(&data[..n])
                .await
                .map_err(|e| DownloadError::io(&self.path, e))?;
            self.block_hash.update(&data[..n]);
            self.block_len += n as u64;
            self.written += n as u64;
            data = &data[n..];
            if self.block_len == CHECKPOINT_BYTES {
                self.save().await?;
            }
        }
        Ok(())
    }

    pub async fn save(&mut self) -> Result<()> {
        let file = self.file.as_mut().unwrap();
        file.flush()
            .await
            .map_err(|e| DownloadError::io(&self.path, e))?;
        #[cfg(test)]
        if matches!(self.failure, Some(TestFailure::Sync)) {
            return Err(DownloadError::io(
                &self.path,
                io::Error::from_raw_os_error(28),
            ));
        }
        file.sync_all()
            .await
            .map_err(|e| DownloadError::io(&self.path, e))?;
        let mut next = self.checkpoint.clone();
        if self.block_len > 0 {
            next.blocks.push(Block {
                end: self.written,
                sha256: self.block_hash.clone().finish_hex(),
            });
        }
        next.fingerprint = PartialFingerprint::read(
            &file
                .metadata()
                .await
                .map_err(|e| DownloadError::io(&self.path, e))?,
        );
        #[cfg(test)]
        if matches!(self.failure, Some(TestFailure::Checkpoint)) {
            return Err(DownloadError::io(
                &checkpoint_path(&self.dest),
                io::Error::from_raw_os_error(28),
            ));
        }
        atomic_json(&checkpoint_path(&self.dest), &next)?;
        self.checkpoint = next;
        self.block_hash = Sha256Hasher::new();
        self.block_len = 0;
        Ok(())
    }

    /// Preserve data on network/cancel errors. A failed save supersedes a
    /// network error so it cannot accidentally trigger another transport.
    pub async fn interrupted(&mut self, error: DownloadError) -> DownloadError {
        if error.kind == ErrorKind::Storage {
            return error;
        }
        self.save().await.err().unwrap_or(error)
    }

    pub async fn verify_and_promote(
        &mut self,
        cancel: &AtomicBool,
        mut progress: impl FnMut(u64, u64),
    ) -> Result<String> {
        self.save().await?;
        let actual_size = self
            .file
            .as_ref()
            .unwrap()
            .metadata()
            .await
            .map_err(|e| DownloadError::io(&self.path, e))?
            .len();
        if actual_size != self.written || self.source().size.is_some_and(|size| size != actual_size)
        {
            return Err(DownloadError::new(
                ErrorKind::Integrity,
                "Download is incomplete. Resume to receive the remaining bytes.",
            ));
        }
        // Close the writer before rename, including on Windows.
        drop(self.file.take());
        let actual = hash_file(&self.path, cancel, &mut progress).await?;
        if self
            .source()
            .sha256
            .as_ref()
            .is_some_and(|expected| expected != &actual)
        {
            self.reject()?;
            return Err(DownloadError::new(ErrorKind::Integrity, format!(
                "Model verification failed: SHA-256 does not match the expected file (expected {}, received {}). The file was not installed. Resume will download this file again.",
                self.source().sha256.as_deref().unwrap(), actual)));
        }
        if self
            .dest
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("gguf"))
        {
            if let Err(e) = crate::llm::gguf::validate_download(&self.path) {
                self.reject()?;
                return Err(DownloadError::new(ErrorKind::Integrity, format!("Model verification failed: {e}. The file was not installed. Resume will download this file again.")));
            }
        }
        cancelled(cancel)?;
        if self.dest.exists() {
            return Err(DownloadError::new(ErrorKind::Source, format!(
                "A file appeared at {} during the download. Both it and the verified partial have been kept; resolve the destination conflict before resuming.", self.dest.display())));
        }
        self.checkpoint.verified_sha256 = Some(actual.clone());
        atomic_json(&checkpoint_path(&self.dest), &self.checkpoint)?;
        // No cross-volume copy fallback. Both names have the same parent.
        std::fs::rename(&self.path, &self.dest).map_err(|e| DownloadError::io(&self.dest, e))?;
        sync_parent(&self.dest)?;
        finish_install(&self.dest, &self.checkpoint)?;
        Ok(actual)
    }

    fn reject(&mut self) -> Result<()> {
        self.checkpoint.rejected = true;
        atomic_json(&checkpoint_path(&self.dest), &self.checkpoint)
    }
}

async fn hash_range(
    file: &mut tokio::fs::File,
    size: u64,
    buffer: &mut [u8],
    cancel: &AtomicBool,
    path: &Path,
) -> Result<String> {
    let mut hash = Sha256Hasher::new();
    let mut left = size;
    while left > 0 {
        cancelled(cancel)?;
        let n = left.min(buffer.len() as u64) as usize;
        file.read_exact(&mut buffer[..n])
            .await
            .map_err(|e| DownloadError::io(path, e))?;
        hash.update(&buffer[..n]);
        left -= n as u64;
    }
    Ok(hash.finish_hex())
}

pub async fn hash_file(
    path: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64, u64),
) -> Result<String> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| DownloadError::io(path, e))?;
    let total = file
        .metadata()
        .await
        .map_err(|e| DownloadError::io(path, e))?
        .len();
    let mut hash = Sha256Hasher::new();
    let mut buf = vec![0u8; 1024 * 1024];
    let mut done = 0;
    let mut last = std::time::Instant::now();
    progress(0, total);
    loop {
        cancelled(cancel)?;
        let n = file
            .read(&mut buf)
            .await
            .map_err(|e| DownloadError::io(path, e))?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        done += n as u64;
        if last.elapsed() >= super::download::DOWNLOAD_PROGRESS_INTERVAL {
            progress(done, total);
            last = std::time::Instant::now();
        }
    }
    if done != total {
        return Err(DownloadError::new(
            ErrorKind::Integrity,
            "File size changed during verification",
        ));
    }
    progress(done, total);
    Ok(hash.finish_hex())
}

#[derive(Serialize, Deserialize)]
pub struct VerifiedStamp {
    pub url: String,
    pub request_url: String,
    pub size: u64,
    pub sha256: String,
    pub expected_sha256: Option<String>,
    pub modified_nanos: u128,
}

fn modified_nanos(meta: &std::fs::Metadata) -> Option<u128> {
    meta.modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_nanos())
}

pub fn installed_matches(dest: &Path, url: &str) -> bool {
    let Ok(bytes) = std::fs::read(stamp_path(dest)) else {
        return false;
    };
    let Ok(stamp) = serde_json::from_slice::<VerifiedStamp>(&bytes) else {
        return false;
    };
    let Ok(meta) = dest.metadata() else {
        return false;
    };
    // Seconds, not nanos, and with the shared tolerance: a model folder copied
    // to another drive or a NAS keeps whole-second mtimes at best, and an
    // exact match would force a full re-hash of every multi-GB model.
    let secs = |nanos: u128| (nanos / 1_000_000_000) as i64;
    stamp.url == url
        && modified_nanos(&meta).is_some_and(|now| {
            crate::fs::stored_path::same_file_stamp(
                (stamp.size, secs(stamp.modified_nanos)),
                (meta.len(), secs(now)),
            )
        })
}

pub fn installed_source(dest: &Path) -> Option<Source> {
    let stamp: VerifiedStamp =
        serde_json::from_slice(&std::fs::read(stamp_path(dest)).ok()?).ok()?;
    Some(Source {
        url: stamp.url,
        request_url: stamp.request_url,
        size: Some(stamp.size),
        sha256: stamp.expected_sha256,
        etag: None,
        xet_hash: None,
    })
}

pub async fn verify_existing(dest: &Path, source: &Source, cancel: &AtomicBool) -> Result<bool> {
    if !dest.exists() {
        return Ok(false);
    }
    // Finalization recovery owns a dest+checkpoint combination. In all other
    // cases protect an existing installed/hand-placed model from replacement.
    if read_checkpoint(dest)?.is_some_and(|c| c.verified_sha256.is_some()) {
        return Ok(false);
    }
    let same_url = super::download::download_stamp_url(dest).as_deref() == Some(&source.url);
    if !same_url && source.sha256.is_none() {
        return Err(DownloadError::new(ErrorKind::Source, format!("A model already exists at {} and its source cannot be verified. Rename or remove it before downloading a different file here.", dest.display())));
    }
    let actual = hash_file(dest, cancel, |_, _| {}).await?;
    let size = dest
        .metadata()
        .map_err(|e| DownloadError::io(dest, e))?
        .len();
    if source.sha256.as_ref().is_some_and(|sha| sha != &actual)
        || source.size.is_some_and(|n| n != size)
    {
        return Err(DownloadError::new(ErrorKind::Integrity, format!("The existing file at {} does not match this download. It has been kept; rename or remove it before retrying.", dest.display())));
    }
    if dest
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("gguf"))
    {
        crate::llm::gguf::validate_download(dest)
            .map_err(|e| DownloadError::new(ErrorKind::Integrity, e))?;
    }
    let checkpoint = Checkpoint {
        source: source.clone(),
        blocks: vec![],
        verified_sha256: Some(actual),
        rejected: false,
        fingerprint: None,
    };
    finish_install(dest, &checkpoint)?;
    Ok(true)
}

fn finish_install(dest: &Path, checkpoint: &Checkpoint) -> Result<()> {
    let meta = dest.metadata().map_err(|e| DownloadError::io(dest, e))?;
    let stamp = VerifiedStamp {
        url: checkpoint.source.url.clone(),
        request_url: checkpoint.source.request_url.clone(),
        size: meta.len(),
        sha256: checkpoint.verified_sha256.clone().unwrap(),
        expected_sha256: checkpoint.source.sha256.clone(),
        modified_nanos: modified_nanos(&meta).unwrap_or_default(),
    };
    atomic_json(&stamp_path(dest), &stamp)?;
    // Cleanup is idempotent, and a failure must not turn a verified installed
    // model into a failed transfer. A later visit retries these exact paths.
    cleanup_sidecars(dest);
    Ok(())
}

pub fn cleanup_sidecars(dest: &Path) -> bool {
    let mut complete = true;
    for path in [
        part_path(dest),
        checkpoint_path(dest),
        PathBuf::from(format!("{}.url", part_path(dest).display())),
    ] {
        if let Err(e) = std::fs::remove_file(&path) {
            if e.kind() != io::ErrorKind::NotFound {
                complete = false;
                log::warn!("Download cleanup pending at {}: {e}", path.display());
            }
        }
    }
    complete
}

/// No body request is needed if a process died after rename but before stamp
/// or journal cleanup. Rehash the final file against the committed digest.
pub async fn recover_install(
    dest: &Path,
    url: &str,
    cancel: &AtomicBool,
    progress: impl FnMut(u64, u64),
) -> Result<bool> {
    let Some(checkpoint) = read_checkpoint(dest)? else {
        return Ok(false);
    };
    if checkpoint.source.url != url || part_path(dest).exists() || !dest.exists() {
        return Ok(false);
    }
    let Some(expected) = checkpoint.verified_sha256.as_deref() else {
        return Ok(false);
    };
    if hash_file(dest, cancel, progress).await? != expected {
        return Err(DownloadError::new(ErrorKind::Integrity, "Installed file changed during interrupted finalization. The download was not marked complete."));
    }
    finish_install(dest, &checkpoint)?;
    Ok(true)
}

fn sync_parent(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        let parent = path.parent().unwrap();
        std::fs::File::open(parent)
            .and_then(|f| f.sync_all())
            .map_err(|e| DownloadError::io(parent, e))?;
    }
    // Windows has no directory handle to fsync; NTFS journals the rename.
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    // Expected digests come from sha2 — an independent implementation, so every
    // test also cross-checks the ring-backed production hasher.
    use super::super::download::hex_bytes;
    use sha2::{Digest, Sha256};

    /// Opt-in CPU/cached-file benchmark; no user models or disk-speed claim.
    #[tokio::test]
    #[ignore]
    async fn benchmark_download_verification() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("verification.bin");
        let data = vec![42u8; 128 * 1024 * 1024];
        std::fs::write(&path, &data).unwrap();
        let expected = hex_bytes(&Sha256::digest(&data));
        let start = std::time::Instant::now();
        let mut hasher = Sha256Hasher::new();
        hasher.update(&data);
        assert_eq!(hasher.finish_hex(), expected);
        let memory_seconds = start.elapsed().as_secs_f64();
        let start = std::time::Instant::now();
        let actual = hash_file(&path, &AtomicBool::new(false), |_, _| {})
            .await
            .unwrap();
        let file_seconds = start.elapsed().as_secs_f64();
        assert_eq!(actual, expected);
        println!("verification benchmark: memory hash {:.1} MB/s; cached-file verification {:.1} MB/s ({file_seconds:.3}s)", data.len() as f64 / 1e6 / memory_seconds, data.len() as f64 / 1e6 / file_seconds);
    }

    fn source(data: &[u8]) -> Source {
        let mut source = Source::new("https://example.com/model.bin");
        source.size = Some(data.len() as u64);
        source.sha256 = Some(hex_bytes(&Sha256::digest(data)));
        source
    }

    #[tokio::test]
    async fn restart_trusts_only_durable_blocks_then_renames_the_same_file() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let data = b"a verified model";
        let source = source(data);
        let cancel = AtomicBool::new(false);
        let mut part = PartialFile::open(&dest, source.clone(), None, false, &cancel)
            .await
            .unwrap();
        part.write(&data[..5], &cancel).await.unwrap();
        part.save().await.unwrap();
        part.write(b"uncommitted tail", &cancel).await.unwrap_err(); // exceeds expected size
                                                                     // Simulate a process killed after writing but before checkpointing.
        part.file
            .as_mut()
            .unwrap()
            .write_all(b"tail")
            .await
            .unwrap();
        part.file.as_mut().unwrap().flush().await.unwrap();
        drop(part);
        let mut resumed = PartialFile::open(&dest, source, None, false, &cancel)
            .await
            .unwrap();
        assert_eq!(resumed.written, 5);
        assert_eq!(std::fs::read(&resumed.path).unwrap(), &data[..5]);
        resumed.write(&data[5..], &cancel).await.unwrap();
        #[cfg(unix)]
        let inode = {
            use std::os::unix::fs::MetadataExt;
            resumed.path.metadata().unwrap().ino()
        };
        resumed
            .verify_and_promote(&cancel, |_, _| {})
            .await
            .unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), data);
        assert!(!part_path(&dest).exists());
        assert!(!checkpoint_path(&dest).exists());
        assert!(installed_matches(&dest, "https://example.com/model.bin"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(
                inode,
                dest.metadata().unwrap().ino(),
                "promotion must be a rename, not a second allocation"
            );
        }
    }

    #[tokio::test]
    async fn partial_write_sync_and_checkpoint_disk_full_keep_the_previous_checkpoint() {
        for failure in [
            TestFailure::WriteAfter(5),
            TestFailure::Sync,
            TestFailure::Checkpoint,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let dest = dir.path().join("model.bin");
            let data = b"abcdefghij";
            let source = source(data);
            let cancel = AtomicBool::new(false);
            let mut part = PartialFile::open(&dest, source.clone(), None, false, &cancel)
                .await
                .unwrap();
            part.write(&data[..3], &cancel).await.unwrap();
            part.save().await.unwrap();
            part.failure = Some(failure);
            let result = match failure {
                TestFailure::WriteAfter(_) => part.write(&data[3..], &cancel).await,
                _ => {
                    part.write(&data[3..], &cancel).await.unwrap();
                    part.save().await
                }
            };
            let error = result.unwrap_err();
            assert_eq!(error.kind, ErrorKind::Storage);
            assert_eq!(part.interrupted(error).await.kind, ErrorKind::Storage);
            drop(part);
            assert_eq!(read_checkpoint(&dest).unwrap().unwrap().len(), 3);
            let mut resumed = PartialFile::open(&dest, source, None, false, &cancel)
                .await
                .unwrap();
            assert_eq!(resumed.written, 3);
            resumed.write(&data[3..], &cancel).await.unwrap();
            resumed
                .verify_and_promote(&cancel, |_, _| {})
                .await
                .unwrap();
            assert_eq!(std::fs::read(dest).unwrap(), data);
        }
    }

    #[tokio::test]
    async fn same_size_disk_corruption_discards_only_the_damaged_tail() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let data = b"abcdefghij";
        let cancel = AtomicBool::new(false);
        let mut part = PartialFile::open(&dest, source(data), None, false, &cancel)
            .await
            .unwrap();
        part.write(&data[..5], &cancel).await.unwrap();
        part.save().await.unwrap();
        part.write(&data[5..], &cancel).await.unwrap();
        part.save().await.unwrap();
        drop(part);
        std::fs::write(part_path(&dest), b"abcdeXXXXX").unwrap();
        let resumed = PartialFile::open(&dest, source(data), None, false, &cancel)
            .await
            .unwrap();
        assert_eq!(resumed.written, 5);
        assert!(resumed.resume_scanned_bytes > 0);
        assert_eq!(std::fs::read(part_path(&dest)).unwrap(), b"abcde");
    }

    #[tokio::test]
    async fn interrupted_tail_checks_only_the_boundary_with_safe_corruption_fallbacks() {
        for (corrupt_at, publisher_hash) in [
            (None, true),
            (Some(5), true),
            (Some(0), true),
            (None, false),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let dest = dir.path().join("model.bin");
            let data = b"abcdefghijkl";
            let cancel = AtomicBool::new(false);
            let mut source = source(data);
            if !publisher_hash {
                source.sha256 = None;
                source.etag = Some("\"fixture\"".into());
            }
            let mut part = PartialFile::open(&dest, source.clone(), None, false, &cancel)
                .await
                .unwrap();
            part.write(&data[..5], &cancel).await.unwrap();
            part.save().await.unwrap();
            part.write(&data[5..10], &cancel).await.unwrap();
            part.save().await.unwrap();
            part.write(&data[10..], &cancel).await.unwrap();
            if let Some(offset) = corrupt_at {
                part.file
                    .as_mut()
                    .unwrap()
                    .seek(io::SeekFrom::Start(offset))
                    .await
                    .unwrap();
                part.file.as_mut().unwrap().write_all(b"X").await.unwrap();
            }
            // Simulate process exit with real data beyond the atomic checkpoint.
            part.file.as_mut().unwrap().flush().await.unwrap();
            drop(part);
            let mut resumed = PartialFile::open(&dest, source, None, false, &cancel)
                .await
                .unwrap();
            let expected_end = if corrupt_at == Some(5) { 5 } else { 10 };
            assert_eq!(resumed.written, expected_end);
            assert_eq!(
                resumed.path.metadata().unwrap().len(),
                expected_end,
                "uncommitted tail is discarded"
            );
            assert_eq!(
                resumed.resume_scanned_bytes,
                if !publisher_hash {
                    10
                } else if corrupt_at == Some(5) {
                    15
                } else {
                    5
                }
            );
            resumed
                .write(&data[expected_end as usize..], &cancel)
                .await
                .unwrap();
            let result = resumed.verify_and_promote(&cancel, |_, _| {}).await;
            if corrupt_at == Some(0) {
                // The bounded resume check is not proof about earlier bytes.
                // Even corruption there must never pass final installation.
                assert_eq!(result.unwrap_err().kind, ErrorKind::Integrity);
                assert!(!dest.exists());
            } else {
                result.unwrap();
                assert_eq!(std::fs::read(&dest).unwrap(), data);
            }
        }
    }

    #[tokio::test]
    async fn unchanged_checkpoint_resumes_without_reading_saved_data_and_still_verifies() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let data = vec![42u8; 2 * 1024 * 1024];
        let cancel = AtomicBool::new(false);
        let source = source(&data);
        let mut part = PartialFile::open(&dest, source.clone(), None, false, &cancel)
            .await
            .unwrap();
        part.write(&data[..1024 * 1024], &cancel).await.unwrap();
        part.save().await.unwrap();
        drop(part);
        let mut resumed = PartialFile::open(&dest, source, None, false, &cancel)
            .await
            .unwrap();
        assert_eq!(resumed.written, 1024 * 1024);
        assert_eq!(
            resumed.resume_scanned_bytes, 0,
            "unchanged saved model bytes must not be reread"
        );
        resumed.write(&data[1024 * 1024..], &cancel).await.unwrap();
        resumed
            .verify_and_promote(&cancel, |_, _| {})
            .await
            .unwrap();
        assert_eq!(std::fs::read(dest).unwrap(), data);
    }

    #[tokio::test]
    async fn old_checkpoints_scan_once_and_sources_without_a_checksum_always_scan() {
        for publisher_hash in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let dest = dir.path().join("model.bin");
            let cancel = AtomicBool::new(false);
            let mut source = source(b"abcdefghij");
            source.etag = Some("\"fixture\"".into());
            if !publisher_hash {
                source.sha256 = None;
            }
            let mut part = PartialFile::open(&dest, source.clone(), None, false, &cancel)
                .await
                .unwrap();
            part.write(b"abcde", &cancel).await.unwrap();
            part.save().await.unwrap();
            drop(part);
            // A real pre-optimization checkpoint has no fingerprint field.
            let mut old: serde_json::Value =
                serde_json::from_slice(&std::fs::read(checkpoint_path(&dest)).unwrap()).unwrap();
            old.as_object_mut().unwrap().remove("fingerprint");
            atomic_json(&checkpoint_path(&dest), &old).unwrap();
            let resumed = PartialFile::open(&dest, source.clone(), None, false, &cancel)
                .await
                .unwrap();
            assert_eq!(resumed.resume_scanned_bytes, 5);
            drop(resumed);
            let resumed = PartialFile::open(&dest, source, None, false, &cancel)
                .await
                .unwrap();
            assert_eq!(resumed.written, 5);
            assert_eq!(
                resumed.resume_scanned_bytes,
                if publisher_hash { 0 } else { 5 }
            );
        }
    }

    #[tokio::test]
    async fn publisher_mismatch_is_uninstalled_and_retry_does_not_trust_the_bad_copy() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let mut part = PartialFile::open(&dest, source(b"correct"), None, false, &cancel)
            .await
            .unwrap();
        part.write(b"invalid", &cancel).await.unwrap();
        part.save().await.unwrap();
        drop(part);
        let mut part = PartialFile::open(&dest, source(b"correct"), None, false, &cancel)
            .await
            .unwrap();
        assert_eq!(part.resume_scanned_bytes, 0);
        assert_eq!(
            part.verify_and_promote(&cancel, |_, _| {})
                .await
                .unwrap_err()
                .kind,
            ErrorKind::Integrity
        );
        assert!(!dest.exists());
        assert!(!stamp_path(&dest).exists());
        assert!(part_path(&dest).exists());
        drop(part);
        let resumed = PartialFile::open(&dest, source(b"correct"), None, false, &cancel)
            .await
            .unwrap();
        assert_eq!(resumed.written, 0);
    }

    #[tokio::test]
    async fn crash_between_rename_and_stamp_recovers_without_another_download() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let source = source(b"data");
        let mut part = PartialFile::open(&dest, source.clone(), None, false, &cancel)
            .await
            .unwrap();
        part.write(b"data", &cancel).await.unwrap();
        part.save().await.unwrap();
        part.checkpoint.verified_sha256 = source.sha256.clone();
        atomic_json(&checkpoint_path(&dest), &part.checkpoint).unwrap();
        drop(part);
        std::fs::rename(part_path(&dest), &dest).unwrap();
        assert!(!stamp_path(&dest).exists());
        assert!(recover_install(&dest, &source.url, &cancel, |_, _| {})
            .await
            .unwrap());
        assert!(installed_matches(&dest, &source.url));
        assert!(!checkpoint_path(&dest).exists());
    }

    #[tokio::test]
    async fn legacy_http_prefix_is_imported_only_with_source_proof_and_final_hash() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let source = source(b"abcdefghij");
        std::fs::write(part_path(&dest), b"abcde").unwrap();
        std::fs::write(format!("{}.url", part_path(&dest).display()), &source.url).unwrap();
        let cancel = AtomicBool::new(false);
        let mut part = PartialFile::open(&dest, source, None, false, &cancel)
            .await
            .unwrap();
        assert_eq!(part.written, 5);
        part.write(b"fghij", &cancel).await.unwrap();
        part.verify_and_promote(&cancel, |_, _| {}).await.unwrap();
        assert_eq!(std::fs::read(dest).unwrap(), b"abcdefghij");
    }

    #[test]
    fn hundred_gigabyte_model_budget_counts_only_remaining_data_plus_bounded_reserve() {
        let gb = 1_000_000_000;
        let path = Path::new("models");
        assert!(check_available(path, 100 * gb + SPACE_RESERVE, 100 * gb, 0).is_ok());
        assert!(check_available(path, 60 * gb + SPACE_RESERVE, 100 * gb - 40 * gb, 0).is_ok());
        assert!(check_available(path, 59 * gb, 60 * gb, 0).is_err());
        // Old chunks can be converted using a bounded amount of extra space.
        assert!(check_available(path, SPACE_RESERVE, 100 * gb, 100 * gb).is_ok());
        assert!(check_available(path, u64::MAX - 1, u64::MAX, 0).is_err());
    }

    #[tokio::test]
    async fn cancellation_during_verification_keeps_a_complete_resumable_partial() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let mut part = PartialFile::open(&dest, source(b"data"), None, false, &cancel)
            .await
            .unwrap();
        part.write(b"data", &cancel).await.unwrap();
        let error = part
            .verify_and_promote(&cancel, |_, _| cancel.store(true, Ordering::Relaxed))
            .await
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::Cancelled);
        assert!(!dest.exists());
        assert_eq!(read_checkpoint(&dest).unwrap().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn installed_fingerprint_detects_changes_and_never_overwrites_another_model() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let source = source(b"model data");
        let cancel = AtomicBool::new(false);
        let mut part = PartialFile::open(&dest, source.clone(), None, false, &cancel)
            .await
            .unwrap();
        part.write(b"model data", &cancel).await.unwrap();
        part.verify_and_promote(&cancel, |_, _| {}).await.unwrap();
        assert!(!installed_matches(
            &dest,
            "https://example.com/different-model"
        ));
        std::fs::write(&dest, b"changed!!!").unwrap();
        // Same size: the change shows only as a newer mtime, and edits come
        // later than the copy tolerance (stored_path::MTIME_TOLERANCE_SECS).
        std::fs::File::options()
            .write(true)
            .open(&dest)
            .unwrap()
            .set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(60))
            .unwrap();
        assert!(!installed_matches(&dest, &source.url));
        assert!(verify_existing(&dest, &source, &cancel).await.is_err());
        assert_eq!(std::fs::read(dest).unwrap(), b"changed!!!");
    }

    #[tokio::test]
    async fn destination_created_during_transfer_is_preserved_with_the_partial() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let mut part = PartialFile::open(&dest, source(b"new model"), None, false, &cancel)
            .await
            .unwrap();
        part.write(b"new model", &cancel).await.unwrap();
        std::fs::write(&dest, b"another model").unwrap();
        assert_eq!(
            part.verify_and_promote(&cancel, |_, _| {})
                .await
                .unwrap_err()
                .kind,
            ErrorKind::Source
        );
        assert_eq!(std::fs::read(dest).unwrap(), b"another model");
        assert_eq!(std::fs::read(part.path).unwrap(), b"new model");
    }
}
