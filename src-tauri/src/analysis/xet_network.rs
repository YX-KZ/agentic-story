//! Measure CAS response-body traffic, separately from Xet's cache-inclusive
//! progress. Cache hits never call Client::get_file_term_data.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::Bytes;
use xet_client::cas_client::{adaptive_concurrency::ConnectionPermit, Client, ProgressCallback, URLProvider};
use xet_client::cas_types::{BatchQueryReconstructionResponse, FileChunkHashesResponse, FileRange, QueryReconstructionResponseV2};
use xet_client::error::Result;
use xet_core_structures::{merklehash::MerkleHash, metadata_shard::file_structs::MDBFileInfo, xorb_object::SerializedXorbObject};

const WARMUP: Duration = Duration::from_secs(1);
const WINDOW: Duration = Duration::from_secs(3);
const STALL: Duration = Duration::from_secs(2);

#[derive(Default)]
pub(super) struct NetworkMeter(Mutex<NetworkSamples>);

#[derive(Default)]
struct NetworkSamples {
    bytes: u64,
    first_read: Option<Instant>,
    last_read: Option<Instant>,
    samples: VecDeque<(Instant, u64)>,
}

impl NetworkSamples {
    fn record_at(&mut self, delta: u64, now: Instant) {
        if delta == 0 { return; }
        if self.last_read.is_none_or(|last| now.duration_since(last) >= STALL) {
            self.samples.clear();
            self.samples.push_back((now, self.bytes));
            self.first_read = Some(now);
        }
        self.last_read = Some(now);
        self.bytes = self.bytes.saturating_add(delta);
    }

    fn speed_at(&mut self, now: Instant) -> f64 {
        let Some(first) = self.first_read else { return 0.0; };
        if now.duration_since(first) < WARMUP
            || self.last_read.is_none_or(|last| now.duration_since(last) >= STALL)
        {
            return 0.0;
        }
        // Sample on UI ticks, not every read: memory stays bounded even when
        // many parallel HTTP requests report thousands of callbacks per second.
        if self.samples.back().is_none_or(|(at, _)| *at < now) {
            self.samples.push_back((now, self.bytes));
        }
        while self.samples.len() > 2 && now.duration_since(self.samples[1].0) >= WINDOW {
            self.samples.pop_front();
        }
        let (start, bytes) = self.samples[0];
        self.bytes.saturating_sub(bytes) as f64 / now.duration_since(start).as_secs_f64()
    }
}

impl NetworkMeter {
    pub(super) fn speed(&self) -> f64 {
        self.0.lock().unwrap().speed_at(Instant::now())
    }

    fn callback(self: &Arc<Self>, downstream: Option<ProgressCallback>) -> ProgressCallback {
        let meter = self.clone();
        Arc::new(move |delta, completed, total| {
            meter.0.lock().unwrap().record_at(delta, Instant::now());
            if let Some(callback) = &downstream { callback(delta, completed, total); }
        })
    }

    #[cfg(test)]
    pub(super) fn bytes(&self) -> u64 { self.0.lock().unwrap().bytes }
}

/// Preserve all CAS behavior, wrapping only the model-body progress callback.
/// Metadata requests, token exchange, disk scans, and cache hits never enter
/// the meter. Parallel requests contribute to one aggregate byte counter.
pub(super) struct MeteredClient {
    pub inner: Arc<dyn Client>,
    pub meter: Arc<NetworkMeter>,
}

#[async_trait::async_trait]
impl Client for MeteredClient {
    async fn get_file_term_data(&self, url: Box<dyn URLProvider>, permit: ConnectionPermit,
        progress: Option<ProgressCallback>, size: Option<usize>) -> Result<(Bytes, Vec<u32>)> {
        self.inner.get_file_term_data(url, permit, Some(self.meter.callback(progress)), size).await
    }

    async fn get_file_reconstruction_info(&self, hash: &MerkleHash) -> Result<Option<(MDBFileInfo, Option<MerkleHash>)>> {
        self.inner.get_file_reconstruction_info(hash).await
    }
    async fn get_reconstruction(&self, hash: &MerkleHash, range: Option<FileRange>) -> Result<Option<QueryReconstructionResponseV2>> {
        self.inner.get_reconstruction(hash, range).await
    }
    async fn batch_get_reconstruction(&self, hashes: &[MerkleHash]) -> Result<BatchQueryReconstructionResponse> {
        self.inner.batch_get_reconstruction(hashes).await
    }
    async fn acquire_download_permit(&self) -> Result<ConnectionPermit> { self.inner.acquire_download_permit().await }
    async fn query_for_global_dedup_shard(&self, prefix: &str, hash: &MerkleHash) -> Result<Option<Bytes>> {
        self.inner.query_for_global_dedup_shard(prefix, hash).await
    }
    async fn acquire_upload_permit(&self) -> Result<ConnectionPermit> { self.inner.acquire_upload_permit().await }
    async fn upload_shard(&self, data: Bytes, permit: ConnectionPermit) -> Result<bool> {
        self.inner.upload_shard(data, permit).await
    }
    async fn upload_xorb(&self, prefix: &str, xorb: SerializedXorbObject,
        progress: Option<ProgressCallback>, permit: ConnectionPermit) -> Result<u64> {
        self.inner.upload_xorb(prefix, xorb, progress, permit).await
    }
    async fn get_file_chunk_hashes(&self, hash: &MerkleHash, ranges: Vec<FileRange>) -> Result<FileChunkHashesResponse> {
        self.inner.get_file_chunk_hashes(hash, ranges).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metered_callback_preserves_progress_and_sums_parallel_streams() {
        let meter = Arc::new(NetworkMeter::default());
        let observed = Arc::new(Mutex::new(Vec::new()));
        let sink = observed.clone();
        let callback = meter.callback(Some(Arc::new(move |delta, done, total| {
            sink.lock().unwrap().push((delta, done, total));
        })));
        let other_stream = meter.callback(None);
        callback(100, 100, 1_000);
        other_stream(200, 200, 2_000);
        callback(50, 150, 1_000);
        assert_eq!(meter.bytes(), 350);
        assert_eq!(*observed.lock().unwrap(), [(100, 100, 1_000), (50, 150, 1_000)]);
    }

    #[test]
    fn network_warmup_excludes_disk_scan_and_resets_after_stall() {
        let start = Instant::now();
        let mut samples = NetworkSamples::default();
        assert_eq!(samples.speed_at(start + Duration::from_secs(60)), 0.0);
        let transfer = start + Duration::from_secs(120);
        // Ten reads over a second at 10 MB/s, after two minutes scanning disk.
        for i in 0..10 {
            samples.record_at(1_000_000, transfer + Duration::from_millis(i * 100));
            assert_eq!(samples.speed_at(transfer + Duration::from_millis(i * 100)), 0.0);
        }
        assert_eq!(samples.speed_at(transfer + WARMUP), 10_000_000.0);
        assert_eq!(samples.speed_at(transfer + Duration::from_secs(3)), 0.0);
        // Reconnect starts a new window, with no stale fast/slow history.
        let reconnect = transfer + Duration::from_secs(20);
        for i in 0..10 { samples.record_at(200_000, reconnect + Duration::from_millis(i * 100)); }
        assert_eq!(samples.speed_at(reconnect + Duration::from_millis(900)), 0.0);
        assert_eq!(samples.speed_at(reconnect + WARMUP), 2_000_000.0);
    }

    #[test]
    fn rolling_rate_handles_parallel_reads_and_irregular_polling() {
        let start = Instant::now();
        for interval in [100, 250, 500] {
            let mut samples = NetworkSamples::default();
            for ms in (0..10_000).step_by(50) {
                let now = start + Duration::from_millis(ms);
                for _ in 0..4 { samples.record_at(125_000, now); }
                if ms % interval == 0 { samples.speed_at(now); }
            }
            let speed = samples.speed_at(start + Duration::from_secs(10));
            assert!((speed / 10_000_000.0 - 1.0).abs() < 0.03, "{speed}");
            assert!(samples.samples.len() <= 33);
        }
    }
}
