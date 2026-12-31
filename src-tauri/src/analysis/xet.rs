//! Xet-protocol download transport for huggingface.co files.
//!
//! HF's plain `/resolve/` CDN path (cas-bridge.xethub.hf.co) enforces tight
//! anonymous per-IP quotas — heavy or shared-IP users get HTTP 403 with no
//! recourse besides an account token. The xet protocol is HF's intended
//! client path and stays open to anonymous users:
//!
//! 1. Probe the resolve URL with `Accept: application/vnd.xet-fileinfo+json`
//!    → `{hash, refreshUrl}` (+ `X-Linked-Size` header) for xet-backed files.
//! 2. HF's `xet-client` exchanges `refreshUrl` for short-lived anonymous CAS
//!    read tokens and fetches deduplicated chunks from
//!    cas-server.xethub.hf.co / transfer.xethub.hf.co.
//!
//! Reconstruct into the one durable `.part` file, resuming at its validated
//! prefix. Old chunk caches are read-only import sources, reclaimed after a
//! durable write; new downloads never write a second model-sized disk cache.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use reqwest::header::{HeaderMap, HeaderValue};
use serde::Deserialize;
use xet_client::cas_client::auth::DirectRefreshRouteTokenRefresher;
#[cfg(test)]
use xet_client::chunk_cache::get_cache;
use xet_client::chunk_cache::{CacheConfig, CacheRange, ChunkCache, DiskCache};
use xet_client::common::http_client::build_http_client;
use xet_data::processing::{configurations::TranslatorConfig, FileDownloadSession, XetFileInfo};
#[cfg(test)]
use xet_data::progress_tracking::GroupProgressReport;
use xet_runtime::{config::XetConfig, core::XetContext};

use super::download_storage::{self as storage, DownloadError, ErrorKind, PartialFile};
use super::xet_network::{MeteredClient, NetworkMeter};

/// Content type HF returns from a `/resolve/` URL when the file is xet-backed
/// and the client sends it in `Accept`.
pub const XET_FILEINFO_CONTENT_TYPE: &str = "application/vnd.xet-fileinfo+json";

// ─── Pure logic (unit-testable, no I/O) ─────────────────────────────────

/// JSON body of the fileinfo probe response (camelCase on the wire).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct XetFileInfoResponse {
    hash: String,
    refresh_url: String,
    /// HF has served this as both a number and a string; tolerate either.
    #[serde(default)]
    size: Option<serde_json::Value>,
}

/// Everything needed to download one xet-backed file.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedXetFile {
    pub hash: String,
    pub refresh_url: String,
    pub size: u64,
}

/// True when a response `Content-Type` announces xet fileinfo
/// (tolerates parameters like `;charset=utf-8`).
pub fn is_xet_fileinfo_content_type(content_type: Option<&str>) -> bool {
    content_type
        .map(|ct| ct.trim_start().starts_with(XET_FILEINFO_CONTENT_TYPE))
        .unwrap_or(false)
}

/// Parse the fileinfo JSON, falling back to the `X-Linked-Size` header when
/// the body omits the size. Rejects a `refreshUrl` on any host other than
/// huggingface.co — that URL later carries the user's `hf_token`, which must
/// never leave HF (same invariant as `download::is_huggingface_url`).
pub fn parse_xet_fileinfo(
    body: &str,
    x_linked_size: Option<&str>,
) -> Result<ParsedXetFile, String> {
    let info: XetFileInfoResponse =
        serde_json::from_str(body).map_err(|e| format!("Invalid xet fileinfo JSON: {}", e))?;

    if !crate::analysis::download::is_huggingface_url(&info.refresh_url) {
        return Err(format!(
            "Xet refreshUrl is not a huggingface.co URL: {}",
            info.refresh_url
        ));
    }

    let body_size = info.size.as_ref().and_then(|v| match v {
        serde_json::Value::Number(n) => n.as_u64(),
        serde_json::Value::String(s) => s.parse().ok(),
        _ => None,
    });
    let size = body_size
        .or_else(|| x_linked_size.and_then(|s| s.trim().parse().ok()))
        .ok_or_else(|| "Xet fileinfo has no usable size (body or X-Linked-Size)".to_string())?;

    Ok(ParsedXetFile {
        hash: info.hash,
        refresh_url: info.refresh_url,
        size,
    })
}

/// The improved plain-path 403 message for huggingface.co URLs. HF's CDN
/// returns 403 (not 429) when the anonymous per-IP download quota runs out.
pub fn hf_anonymous_403_hint() -> String {
    "HTTP 403: Forbidden — Hugging Face rate-limits anonymous downloads per IP \
     address, and this network appears to have hit that quota. Wait a while and \
     retry, or add a free-account hf_token to userdata/models.yml (it is only \
     ever sent to huggingface.co)."
        .to_string()
}

// ─── Probe ──────────────────────────────────────────────────────────────

/// Ask a huggingface.co `/resolve/` URL whether the file is xet-backed.
///
/// Returns `Ok(Some(..))` for xet files, `Ok(None)` when the server answers
/// with anything else (non-xet file — use the plain path), and `Err` on
/// transport failure (caller falls back to the plain path; not fatal).
pub async fn probe_xet_fileinfo(
    client: &reqwest::Client,
    url: &str,
    hf_token: Option<&str>,
) -> Result<Option<ParsedXetFile>, String> {
    let mut request = client.get(url).header("Accept", XET_FILEINFO_CONTENT_TYPE);
    if let Some(token) = hf_token {
        if crate::analysis::download::is_huggingface_url(url) {
            request = request.header("Authorization", format!("Bearer {}", token));
        }
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Xet probe failed: {}", e))?;

    if !response.status().is_success() {
        // Gated repo, rate limit, missing file… let the plain path surface it.
        return Ok(None);
    }

    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    if !is_xet_fileinfo_content_type(content_type.as_deref()) {
        // Not a xet file — the body would be the file bytes; drop unread.
        return Ok(None);
    }

    let x_linked_size = response
        .headers()
        .get("x-linked-size")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let body = response
        .text()
        .await
        .map_err(|e| format!("Xet fileinfo read failed: {}", e))?;

    parse_xet_fileinfo(&body, x_linked_size.as_deref()).map(Some)
}

// ─── Session ────────────────────────────────────────────────────────────

pub(crate) fn owned_legacy_cache(models: &Path, url: &str) -> Option<PathBuf> {
    let root = models.join(".xet-cache");
    if root
        .symlink_metadata()
        .is_ok_and(|m| m.file_type().is_symlink())
    {
        return None;
    }
    if !root.is_dir() {
        return None;
    }
    let owner = std::fs::read(models.join(".xet-cache-source.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<String>(&b).ok());
    // Before owner records existed, this dedicated cache held only downloads.
    (owner.is_none() || owner.as_deref() == Some(url)).then_some(root)
}

pub(crate) fn cleanup_download_cache(models: &Path, url: &str) -> bool {
    let owner_path = models.join(".xet-cache-source.json");
    let owner = std::fs::read(&owner_path)
        .ok()
        .and_then(|b| serde_json::from_slice::<String>(&b).ok());
    if owner.as_deref() != Some(url) {
        return true;
    }
    if let Err(e) = std::fs::remove_dir_all(models.join(".xet-cache")) {
        if e.kind() != std::io::ErrorKind::NotFound {
            log::warn!("Download cache cleanup pending: {e}");
            return false; // Keep ownership so the next visit can retry safely.
        }
    }
    if let Err(e) = std::fs::remove_file(owner_path) {
        log::warn!("Download cache owner cleanup pending: {e}");
        return false;
    }
    true
}

/// Keep the same source's chunks across retries/restarts. Adopt an unowned
/// legacy cache without deleting it, so upgrading preserves partial models.
pub(crate) fn prepare_download_cache(models: &Path, url: &str) -> Result<bool, String> {
    if models
        .join(".xet-cache")
        .symlink_metadata()
        .is_ok_and(|m| m.file_type().is_symlink())
    {
        return Err("Download cache is a symbolic link; it was not modified. Restore the cache directory before resuming.".into());
    }
    let owner = models.join(".xet-cache-source.json");
    let previous = match std::fs::read(&owner) {
        Ok(bytes) => Some(
            serde_json::from_slice::<String>(&bytes)
                .map_err(|e| format!("Invalid download cache source: {e}"))?,
        ),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    let changed = previous.as_deref().is_some_and(|source| source != url);
    if changed {
        match std::fs::remove_dir_all(models.join(".xet-cache")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("Cannot replace download cache: {e}")),
        }
    }
    if previous.as_deref() != Some(url) {
        crate::analysis::download_resume::write_json(&owner, &url)?;
    }
    Ok(changed)
}

/// Test fixture only: write an old-style chunk cache so the resume regression
/// can exercise the production read-only importer. Never used by downloads.
#[cfg(test)]
async fn cached_download_session(
    config: TranslatorConfig,
    cache_dir: &Path,
) -> Result<(Arc<FileDownloadSession>, Arc<NetworkMeter>), String> {
    let cache = get_cache(
        &config.ctx.config,
        &CacheConfig {
            cache_directory: cache_dir.to_path_buf(),
            cache_size: 256_000_000,
        },
    )
    .map_err(|e| format!("Cannot open Xet download cache: {e}"))?;
    let client = xet_data::processing::create_remote_client(
        &config,
        config
            .session
            .session_id
            .as_deref()
            .unwrap_or("model_download"),
        false,
    )
    .await
    .map_err(|e| format!("Cannot build Xet download client: {e}"))?;
    let meter = Arc::new(NetworkMeter::default());
    let client = Arc::new(MeteredClient {
        inner: client,
        meter: meter.clone(),
    });
    let session = FileDownloadSession::from_client(&config.ctx, client, Some(cache));
    Ok((session, meter))
}

fn download_context() -> Result<XetContext, String> {
    let config = XetConfig::new()
        .with_config("chunk_cache.size_bytes", 0u64)
        .and_then(|c| c.with_config("reconstruction.download_buffer_size", "256mb"))
        .and_then(|c| c.with_config("reconstruction.download_buffer_perfile_size", "0mb"))
        .and_then(|c| c.with_config("reconstruction.download_buffer_limit", "256mb"))
        .and_then(|c| c.with_config("reconstruction.min_prefetch_buffer", "64mb"))
        .and_then(|c| c.with_config("reconstruction.min_reconstruction_fetch_size", "64mb"))
        .and_then(|c| c.with_config("reconstruction.max_reconstruction_fetch_size", "256mb"))
        .map_err(|e| format!("Cannot configure Xet reconstruction buffers: {e}"))?;
    Ok(XetContext::from_external(
        tokio::runtime::Handle::current(),
        config,
    ))
}

async fn build_session(
    file: &ParsedXetFile,
    headers: HeaderMap,
    cache_root: &Path,
    legacy: Option<&Path>,
) -> storage::Result<(
    Arc<FileDownloadSession>,
    Arc<NetworkMeter>,
    Option<Arc<LegacyCache>>,
)> {
    // Also keep the library's metadata/staging directories in the app layout.
    std::env::set_var("HF_XET_CACHE", cache_root);
    let ctx = download_context().map_err(|e| DownloadError::new(ErrorKind::Source, e))?;
    let session_id = uuid::Uuid::new_v4().to_string();
    // The HF credential is attached only to the previously validated refresh
    // URL. CAS requests use the returned short-lived read token.
    let client =
        build_http_client(&ctx, &session_id, None, Some(Arc::new(headers))).map_err(|e| {
            DownloadError::new(ErrorKind::Network, format!("Xet token client failed: {e}"))
        })?;
    let refresher = Arc::new(DirectRefreshRouteTokenRefresher::new(
        ctx.clone(),
        file.refresh_url.clone(),
        client,
        None,
    ));
    let jwt = refresher.get_cas_jwt().await.map_err(|e| {
        DownloadError::new(
            ErrorKind::Network,
            format!("Xet token exchange failed: {e}"),
        )
    })?;
    let config = xet_data::processing::data_client::default_config(
        &ctx,
        jwt.cas_url,
        Some((jwt.access_token, jwt.exp)),
        Some(refresher),
        None,
    )
    .map_err(|e| DownloadError::new(ErrorKind::Source, format!("Xet configuration failed: {e}")))?;
    streaming_session(config, legacy.map(|root| root.join("chunks")).as_deref()).await
}

async fn streaming_session(
    config: TranslatorConfig,
    legacy: Option<&Path>,
) -> storage::Result<(
    Arc<FileDownloadSession>,
    Arc<NetworkMeter>,
    Option<Arc<LegacyCache>>,
)> {
    let legacy = legacy
        .filter(|root| root.is_dir())
        .map(|root| {
            let capacity = storage::legacy_bytes(Some(root)).saturating_add(256_000_000);
            // The disk reader validates each existing entry against this setting
            // too, independently of CacheConfig. Enabling its reader does not
            // enable writes: only the read-only adapter reaches the session.
            let reader_config = (*config.ctx.config)
                .clone()
                .with_config("chunk_cache.size_bytes", capacity)
                .map_err(|e| DownloadError::new(ErrorKind::Storage, e.to_string()))?;
            let cache = DiskCache::initialize(
                &reader_config,
                &CacheConfig {
                    cache_directory: root.into(),
                    cache_size: capacity,
                },
            )
            .map_err(|e| {
                DownloadError::new(
                    ErrorKind::Storage,
                    format!("Cannot read saved Xet cache: {e}. Saved data has been kept."),
                )
            })?;
            Ok::<_, DownloadError>(Arc::new(LegacyCache {
                inner: cache,
                root: root.into(),
                consumed: Mutex::new(Default::default()),
            }))
        })
        .transpose()?;
    let client = xet_data::processing::create_remote_client(
        &config,
        config
            .session
            .session_id
            .as_deref()
            .unwrap_or("model_download"),
        false,
    )
    .await
    .map_err(|e| {
        DownloadError::new(
            ErrorKind::Network,
            format!("Cannot build Xet download client: {e}"),
        )
    })?;
    let meter = Arc::new(NetworkMeter::default());
    let client = Arc::new(MeteredClient {
        inner: client,
        meter: meter.clone(),
    });
    let session = FileDownloadSession::from_client(
        &config.ctx,
        client,
        legacy.clone().map(|c| c as Arc<dyn ChunkCache>),
    );
    Ok((session, meter, legacy))
}

/// The pinned cache API has no eviction method. Track the key directories it
/// actually reads and unlink those only after a reconstruction window has
/// been fsynced/checkpointed. Repeated references may be fetched again, but a
/// stopped import always retains its durable model prefix. put is a no-op,
/// including library background puts, so cleanup cannot race new disk writes.
struct LegacyCache {
    inner: DiskCache,
    root: PathBuf,
    consumed: Mutex<std::collections::HashSet<PathBuf>>,
}

impl LegacyCache {
    fn release_consumed(&self) -> storage::Result<()> {
        let keys = std::mem::take(&mut *self.consumed.lock().unwrap());
        for key in keys {
            let dir = self.root.join(key);
            match std::fs::remove_dir_all(&dir) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(DownloadError::io(&dir, e)),
            }
        }
        Ok(())
    }
}

#[async_trait::async_trait]
impl ChunkCache for LegacyCache {
    async fn get(
        &self,
        key: &xet_client::cas_types::Key,
        range: &xet_client::cas_types::ChunkRange,
    ) -> std::result::Result<Option<CacheRange>, xet_client::chunk_cache::error::ChunkCacheError>
    {
        let result = self.inner.get(key, range).await?;
        if result.is_some() {
            use base64::Engine;
            // xet-client 1.5.3 disk::key_dir: URL_SAFE(hash bytes + prefix).
            let mut bytes = key.hash.as_bytes().to_vec();
            bytes.extend_from_slice(key.prefix.as_bytes());
            let encoded = base64::engine::general_purpose::URL_SAFE.encode(bytes);
            self.consumed
                .lock()
                .unwrap()
                .insert(PathBuf::from(&encoded[..2]).join(encoded));
        }
        Ok(result)
    }
    async fn put(
        &self,
        _: &xet_client::cas_types::Key,
        _: &xet_client::cas_types::ChunkRange,
        _: &[u32],
        _: &[u8],
    ) -> std::result::Result<(), xet_client::chunk_cache::error::ChunkCacheError> {
        Ok(())
    }
}

// ─── Download ───────────────────────────────────────────────────────────

/// Byte progress includes both HTTP reads and restored cache hits,
/// independently of reconstruction/writes. The transfer total is discovered
/// in batches, so it is NOT a whole-file denominator until completion.
/// Speed comes only from the separate network meter, never this report's
/// cache-inclusive rate. Percentage uses reconstructed bytes / known size.
#[cfg(test)]
fn transfer_progress(
    report: &GroupProgressReport,
    file_size: u64,
    network_speed: f64,
) -> (u64, f64, f64) {
    (
        report.total_transfer_bytes_completed,
        network_speed,
        crate::analysis::download::file_progress_percent(report.total_bytes_completed, file_size),
    )
}

/// Append the remaining Xet range to the validated partial, reporting live
/// network progress even during disk writes. The shared coordinator verifies
/// and installs it; this transport never promotes a file on its own.
pub(crate) async fn download_into(
    file: &ParsedXetFile,
    hf_token: Option<&str>,
    partial: &mut PartialFile,
    cancel: &AtomicBool,
    cache_root: &Path,
    legacy: Option<&Path>,
    mut on_progress: impl FnMut(u64, u64, f64, f64),
) -> storage::Result<()> {
    // refresh_url was validated as huggingface.co in parse_xet_fileinfo, so
    // attaching the HF token here honors the never-leaves-HF rule. The CAS
    // servers only ever see the crate's short-lived read tokens.
    let mut headers = HeaderMap::new();
    if let Some(token) = hf_token {
        let value = HeaderValue::from_str(&format!("Bearer {}", token)).map_err(|e| {
            DownloadError::new(
                ErrorKind::Source,
                format!("Invalid hf_token header value: {e}"),
            )
        })?;
        headers.insert("authorization", value);
    }

    let (session, network, legacy_cache) = super::download_transfer::with_phase(
        build_session(file, headers, cache_root, legacy),
        cancel,
        || {
            on_progress(
                partial.written,
                file.size,
                0.0,
                super::download::file_progress_percent(partial.written, file.size),
            )
        },
    )
    .await?;
    stream_into(
        &session,
        &network,
        legacy_cache.as_deref(),
        file,
        partial,
        cancel,
        &mut on_progress,
    )
    .await
}

async fn stream_into(
    session: &Arc<FileDownloadSession>,
    network: &NetworkMeter,
    legacy: Option<&LegacyCache>,
    file: &ParsedXetFile,
    partial: &mut PartialFile,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(u64, u64, f64, f64),
) -> storage::Result<()> {
    let file_info = XetFileInfo::new(file.hash.clone(), file.size);
    let restored = partial.written;
    let mut interval = tokio::time::interval(crate::analysis::download::DOWNLOAD_PROGRESS_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // Legacy conversion windows bound duplicate disk data to 64 MiB plus
    // library chunk granularity. Normal downloads use one continuous stream.
    while partial.written < file.size {
        storage::cancelled(cancel)?;
        let end = if legacy.is_some() {
            (partial.written + 64 * 1024 * 1024).min(file.size)
        } else {
            file.size
        };
        let (id, mut stream) = session
            .download_stream(&file_info, Some(partial.written..end))
            .await
            .map_err(|e| {
                DownloadError::new(
                    ErrorKind::Network,
                    format!("Xet reconstruction failed: {e}"),
                )
            })?;
        loop {
            // DownloadStream::next takes a queued item before awaiting its
            // payload. It is NOT cancellation-safe: retain this exact future
            // across timer ticks instead of losing an in-flight chunk.
            let chunk = {
                let next = stream.next();
                tokio::pin!(next);
                loop {
                    tokio::select! {
                        chunk = &mut next => break chunk.map_err(|e| DownloadError::new(ErrorKind::Network, format!("Xet download interrupted: {e}")))?,
                        _ = interval.tick() => {
                            storage::cancelled(cancel)?;
                            partial.check_space()?;
                            let report = session.report();
                            on_progress(restored.saturating_add(report.total_transfer_bytes_completed), file.size, network.speed(),
                                super::download::file_progress_percent(restored.saturating_add(report.total_bytes_completed), file.size));
                        }
                    }
                }
            };
            match chunk {
                Some(bytes) => {
                    let write = partial.write(&bytes, cancel);
                    tokio::pin!(write);
                    loop {
                        tokio::select! {
                            result = &mut write => { result?; break; }
                            _ = interval.tick() => {
                                // A slow fsync must not hide live network
                                // arrivals. Finish any in-flight disk write
                                // before releasing the command on cancellation.
                                let report = session.report();
                                on_progress(restored.saturating_add(report.total_transfer_bytes_completed), file.size, network.speed(),
                                    super::download::file_progress_percent(restored.saturating_add(report.total_bytes_completed), file.size));
                            }
                        }
                    }
                }
                None => break,
            }
        }
        drop(stream);
        session.unregister_stream_abort_callback(id);
        if partial.written != end {
            return Err(DownloadError::new(
                ErrorKind::Network,
                format!(
                    "Xet reconstruction ended at {} before requested range end {end}",
                    partial.written
                ),
            ));
        }
        partial.save().await?;
        if let Some(legacy) = legacy {
            legacy.release_consumed()?;
        }
    }
    session.finalize().await.map_err(|e| {
        DownloadError::new(ErrorKind::Network, format!("Xet finalization failed: {e}"))
    })?;
    on_progress(
        restored.saturating_add(session.report().total_transfer_bytes_completed),
        file.size,
        network.speed(),
        100.0,
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "multi_thread")]
    async fn legacy_cache_resumes_a_prefix_without_network_and_is_consumed() {
        use sha2::{Digest, Sha256};
        use std::io::Write;
        use xet_data::processing::{FileUploadSession, Sha256Policy};

        let dir = tempfile::tempdir().unwrap();
        let cache_dir = dir.path().join("chunks");
        let cas_dir = dir.path().join("source");
        let ctx = download_context().unwrap();
        let config = TranslatorConfig::local_config(&ctx, &cas_dir).unwrap();
        let data: Vec<u8> = (0u32..250_000)
            .flat_map(|n| n.wrapping_mul(2654435761).to_le_bytes())
            .collect();
        // Produce a real local Xet object, without network or user model data.
        let upload = FileUploadSession::new(Arc::new(config.clone()))
            .await
            .unwrap();
        let (_, mut cleaner) = upload
            .start_clean(
                Some("fixture".into()),
                Some(data.len() as u64),
                Sha256Policy::Compute,
            )
            .unwrap();
        cleaner.add_data(&data).await.unwrap();
        let (info, _) = cleaner.finish().await.unwrap();
        upload.finalize().await.unwrap();

        let (first, first_network) = cached_download_session(config.clone(), &cache_dir)
            .await
            .unwrap();
        let first_path = dir.path().join("first.bin");
        first.download_file(&info, &first_path).await.unwrap();
        assert_eq!(std::fs::read(first_path).unwrap(), data);
        assert!(
            first_network.bytes() > 0,
            "cache misses must report source bytes"
        );
        first.finalize().await.unwrap();
        drop(first);
        // Cache puts are background tasks. Wait for their atomic files to land.
        // Each is written as `.<name>.<random>.tmp` and renamed into place:
        // a temp file is not landed yet, and may be gone by the time it is read.
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let bytes: u64 = crate::fs::walk_files(&cache_dir)
                    .iter()
                    .filter(|f| f.path.extension().is_none_or(|ext| ext != "tmp"))
                    .filter_map(|f| f.path.metadata().ok())
                    .map(|m| m.len())
                    .sum();
                if bytes >= data.len() as u64 {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("real chunks must be saved to disk");

        // Preserve the source footer/index for metadata lookup, but invalidate
        // its first chunk header. Any attempt to fetch that chunk now fails.
        let source_chunks = crate::fs::walk_files(&cas_dir.join("xet/xorbs/xorbs"));
        assert!(!source_chunks.is_empty());
        for chunk in source_chunks {
            // Local CAS marks its immutable objects read-only.
            let mut permissions = chunk.path.metadata().unwrap().permissions();
            permissions.set_readonly(false);
            std::fs::set_permissions(&chunk.path, permissions).unwrap();
            std::fs::OpenOptions::new()
                .write(true)
                .open(chunk.path)
                .unwrap()
                .write_all(&[255; 8])
                .unwrap();
        }
        let fresh_ctx = download_context().unwrap();
        let fresh_config = TranslatorConfig::local_config(&fresh_ctx, &cas_dir).unwrap();
        let (resumed, resumed_network, legacy) =
            streaming_session(fresh_config.clone(), Some(&cache_dir))
                .await
                .unwrap();
        let resumed_path = dir.path().join("resumed.bin");
        let mut source = storage::Source::new("https://example.com/model.bin");
        source.size = Some(data.len() as u64);
        source.sha256 = Some(crate::analysis::download::hex_bytes(&Sha256::digest(&data)));
        source.xet_hash = Some(info.hash().into());
        let cancel = AtomicBool::new(false);
        let mut partial = PartialFile::open(
            &resumed_path,
            source,
            Some(cache_dir.clone()),
            false,
            &cancel,
        )
        .await
        .unwrap();
        partial.write(&data[..123_457], &cancel).await.unwrap();
        partial.save().await.unwrap();
        let parsed = ParsedXetFile {
            hash: info.hash().into(),
            refresh_url: String::new(),
            size: data.len() as u64,
        };
        stream_into(
            &resumed,
            &resumed_network,
            legacy.as_deref(),
            &parsed,
            &mut partial,
            &cancel,
            |_, _, _, _| {},
        )
        .await
        .expect("remaining range must reuse old chunks");
        partial
            .verify_and_promote(&cancel, |_, _| {})
            .await
            .unwrap();
        assert_eq!(std::fs::read(resumed_path).unwrap(), data);
        assert!(
            crate::fs::walk_files(&cache_dir).is_empty(),
            "consumed cache must not occupy a second model copy"
        );
        assert!(
            resumed.report().total_transfer_bytes_completed > 0,
            "restored cache still advances progress"
        );
        assert_eq!(
            resumed_network.bytes(),
            0,
            "cache restoration must not report network bytes"
        );
        assert_eq!(resumed_network.speed(), 0.0);
        drop(resumed);

        // Negative control: the same source really is unusable without cache.
        let uncached = FileDownloadSession::new(Arc::new(fresh_config), None)
            .await
            .unwrap();
        assert!(uncached
            .download_file(&info, &dir.path().join("uncached.bin"))
            .await
            .is_err());
    }

    #[test]
    fn cache_survives_retry_restart_and_upgrade_until_a_different_source() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join(".xet-cache");
        std::fs::create_dir(&cache).unwrap();
        std::fs::write(cache.join("saved-chunk"), b"cached data").unwrap();
        assert!(!prepare_download_cache(dir.path(), "https://example.com/a").unwrap());
        assert!(!prepare_download_cache(dir.path(), "https://example.com/a").unwrap());
        assert_eq!(
            std::fs::read(cache.join("saved-chunk")).unwrap(),
            b"cached data"
        );
        assert!(prepare_download_cache(dir.path(), "https://example.com/b").unwrap());
        assert!(!cache.exists());
        assert!(!prepare_download_cache(dir.path(), "https://example.com/b").unwrap());
    }

    #[test]
    fn received_bytes_and_speed_advance_independently_of_disk_writes() {
        let mut report = GroupProgressReport {
            total_bytes_completed: 64_000_000,
            total_bytes_completion_rate: Some(900_000_000.0),
            total_transfer_bytes_completed: 80_000_000,
            total_transfer_bytes_completion_rate: Some(12_000_000.0),
            ..Default::default()
        };
        const FILE_SIZE: u64 = 640_000_000;
        assert_eq!(
            transfer_progress(&report, FILE_SIZE, 0.0),
            (80_000_000, 0.0, 10.0)
        );
        // Incoming data advances the display while file completion is frozen.
        report.total_transfer_bytes_completed += 3_000_000;
        assert_eq!(
            transfer_progress(&report, FILE_SIZE, 12_000_000.0),
            (83_000_000, 12_000_000.0, 10.0)
        );
        // A file-write burst must not change either transfer reading.
        report.total_bytes_completed += 256_000_000;
        assert_eq!(
            transfer_progress(&report, FILE_SIZE, 12_000_000.0),
            (83_000_000, 12_000_000.0, 50.0)
        );
        // Discovery of another batch's transfer size must not alter the count.
        report.total_transfer_bytes += 500_000_000;
        assert_eq!(
            transfer_progress(&report, FILE_SIZE, 12_000_000.0),
            (83_000_000, 12_000_000.0, 50.0)
        );
        // The upstream rate (whether absent or dominated by cache hits) is ignored.
        report.total_transfer_bytes_completion_rate = None;
        assert_eq!(
            transfer_progress(&report, FILE_SIZE, 12_000_000.0),
            (83_000_000, 12_000_000.0, 50.0)
        );
        report.total_transfer_bytes_completed += 2_000_000_000;
        report.total_transfer_bytes_completion_rate = Some(9_000_000_000.0);
        assert_eq!(
            transfer_progress(&report, FILE_SIZE, 12_000_000.0).1,
            12_000_000.0
        );
        assert_eq!(transfer_progress(&report, 0, 0.0).2, 0.0);
        report.total_bytes_completed = FILE_SIZE + 1;
        assert_eq!(transfer_progress(&report, FILE_SIZE, 0.0).2, 100.0);
    }

    #[test]
    fn content_type_detection() {
        assert!(is_xet_fileinfo_content_type(Some(
            "application/vnd.xet-fileinfo+json"
        )));
        assert!(is_xet_fileinfo_content_type(Some(
            "application/vnd.xet-fileinfo+json; charset=utf-8"
        )));
        assert!(!is_xet_fileinfo_content_type(Some("application/json")));
        assert!(!is_xet_fileinfo_content_type(Some(
            "application/octet-stream"
        )));
        assert!(!is_xet_fileinfo_content_type(None));
    }

    #[test]
    fn parse_happy_path_numeric_size() {
        let body = r#"{"hash":"abc123","refreshUrl":"https://huggingface.co/api/models/x/y/xet-read-token/main","size":42}"#;
        let parsed = parse_xet_fileinfo(body, None).unwrap();
        assert_eq!(parsed.hash, "abc123");
        assert_eq!(parsed.size, 42);
    }

    #[test]
    fn parse_string_size() {
        let body = r#"{"hash":"abc","refreshUrl":"https://huggingface.co/api/x","size":"1000"}"#;
        assert_eq!(parse_xet_fileinfo(body, None).unwrap().size, 1000);
    }

    #[test]
    fn parse_size_from_header_fallback() {
        let body = r#"{"hash":"abc","refreshUrl":"https://huggingface.co/api/x"}"#;
        assert_eq!(parse_xet_fileinfo(body, Some("777")).unwrap().size, 777);
    }

    #[test]
    fn parse_no_size_anywhere_errors() {
        let body = r#"{"hash":"abc","refreshUrl":"https://huggingface.co/api/x"}"#;
        assert!(parse_xet_fileinfo(body, None).is_err());
    }

    #[test]
    fn parse_rejects_non_hf_refresh_url() {
        let body = r#"{"hash":"abc","refreshUrl":"https://evil.example.com/token","size":1}"#;
        let err = parse_xet_fileinfo(body, None).unwrap_err();
        assert!(err.contains("not a huggingface.co URL"));
    }

    #[test]
    fn parse_malformed_json_errors() {
        assert!(parse_xet_fileinfo("not json", None).is_err());
    }

    #[test]
    fn hint_mentions_token_and_config_file() {
        let hint = hf_anonymous_403_hint();
        assert!(hint.contains("hf_token"));
        assert!(hint.contains("models.yml"));
        assert!(hint.contains("403"));
    }

    /// Live-network smoke test of the full xet path: probe → token exchange →
    /// chunk download → rename + stamp. Ignored so CI stays offline; run with
    /// `cargo test xet_live -- --ignored --nocapture`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn xet_live_download_small_file() {
        // A small (~2 MB) xet-backed file from a repo already in our registry.
        let url = "https://huggingface.co/onnx-community/siglip2-so400m-patch14-384-ONNX/resolve/main/tokenizer.json";
        let client = reqwest::Client::new();

        let info = probe_xet_fileinfo(&client, url, None)
            .await
            .expect("probe transport")
            .expect("file should be xet-backed");
        assert!(info.size > 0);
        assert!(info.refresh_url.starts_with("https://huggingface.co/"));

        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("tokenizer.json");
        let cancel = AtomicBool::new(false);
        let mut calls = 0u32;
        let mut last_done = 0;
        let mut last_total = 0;
        let prepared =
            super::super::download_transfer::prepare(&client, url, &dest, None, &cancel, None)
                .await
                .unwrap();
        assert!(
            prepared.source.sha256.is_some(),
            "HF publisher hash must reach normal downloads"
        );
        super::super::download_transfer::run(&client, prepared, dir.path(), &cancel, None, |p| {
            if p.state != super::super::download::DownloadState::Downloading {
                return;
            }
            let (done, total, percent) = (p.bytes, p.total, p.percent);
            calls += 1;
            assert!(done >= last_done, "transferred bytes never go backwards");
            assert_eq!(total, info.size, "known final model size stays constant");
            assert!((0.0..=100.0).contains(&percent));
            last_done = done;
            last_total = total;
        })
        .await
        .expect("xet download");

        let meta = std::fs::metadata(&dest).expect("file exists");
        assert_eq!(meta.len(), info.size, "downloaded size matches fileinfo");
        assert!(calls >= 1, "progress callback fired");
        assert!(last_done > 0);
        assert_eq!(last_total, info.size, "final model size is retained");
        // Identity stamp written — skip-if-exists will trust this file.
        let stamp = dir.path().join("tokenizer.json.download.json");
        assert!(stamp.exists(), "download stamp written");
        assert!(
            !dir.path().join(".xet-cache").exists(),
            "successful install removes temporary cache"
        );
        assert!(!storage::part_path(&dest).exists());
        assert!(!storage::checkpoint_path(&dest).exists());

        // Non-xet file (plain git blob) must probe to None, not error.
        let plain = "https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/main/tokenizer.json";
        let none = probe_xet_fileinfo(&client, plain, None)
            .await
            .expect("probe transport");
        assert!(none.is_none(), "non-xet file should fall to the plain path");
    }
}
