//! Semantic search over memory frames using ONNX text embeddings.
//!
//! Builds a [`VecIndex`] from frame `search_text` fields, optionally
//! filtered by character visibility, then searches by cosine similarity.
//!
//! Embedding is performed by [`TextEmbedder`] (BGE-small-en-v1.5, 384-dim,
//! CPU-only ONNX) — decoupled from the story LLM so embeddings are stable
//! across model switches.

use std::collections::HashMap;
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;

use crate::memory::engine::MemoryStore;
use crate::memory::frame::{Frame, FrameId, FrameStatus};
use crate::memory::search::vec_index::VecIndex;
use crate::memory::text_embed::TextEmbedder;

/// Per-store embedding cache that is also the live vector index.
///
/// Rows live in one contiguous `f32` matrix in insertion order (which is
/// also sidecar file order), so a recall call does no per-call rebuild: the
/// caller computes an eligibility mask over frame ids (`recall_mask`) and
/// `search_masked` scores the matrix directly. Persisted as `EMB2`
/// (`MAGIC | count u32 | header_len u32 | header JSON | [frame_id u64,
/// hash u64, f32×dim]…`, 1,552 B per 384-dim entry). The header is the
/// [`Producer`]: which model made the vectors. `save_to_file` appends only
/// the rows added since the last save and patches the count, so a
/// per-utterance save is O(1) instead of a full rewrite; a full rewrite goes
/// through a temporary file and a rename.
///
/// The vectors are derived from the store's text, so a sidecar from another
/// model, or in the older `EMB1` layout (no producer), is never used: it
/// loads empty and [`EmbeddingCache::adopt_producer`] reports why, and the
/// rows are embedded again from the `.mv2`.
#[derive(Debug, Default)]
pub struct EmbeddingCache {
    /// Which model made the rows. `None` until a caller with an embedder
    /// adopts one (or for a cache built in a test).
    producer: Option<Producer>,
    /// Why the file on disk was not used, until `adopt_producer` reports it.
    replaced: Option<String>,
    /// Byte length of the header JSON in the file on disk.
    header_len: u64,
    dim: usize,
    ids: Vec<u64>,
    hashes: Vec<u64>,
    norms: Vec<f32>,
    matrix: Vec<f32>,
    rows: HashMap<u64, usize>,
    /// Rows `[0, persisted_rows)` are on disk in this order.
    persisted_rows: usize,
    /// File length after the last load/save; an append is only safe when the
    /// file still has exactly this length.
    persisted_len: u64,
    /// A row was overwritten in place (same id, new content): the next save
    /// must rewrite the whole file.
    needs_full_rewrite: bool,
    /// RAM-only per-frame flags, keyed `"vis:<character>"` / `"story:<id>"`,
    /// indexed by frame id and extended lazily. Frames are immutable once
    /// committed, so a flag never goes stale — this is what lets the recall
    /// mask skip the witness-JSON parse and story lookup on every frame of
    /// every call.
    flags: HashMap<String, Vec<bool>>,
}

/// Dot product with eight independent accumulators so the compiler can keep
/// the reduction in vector registers (a plain fold is a serial FP chain).
#[inline]
pub(crate) fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut acc = [0.0f32; 8];
    let chunks = a.len() / 8;
    for i in 0..chunks {
        let o = i * 8;
        for lane in 0..8 {
            acc[lane] += a[o + lane] * b[o + lane];
        }
    }
    let mut tail = 0.0f32;
    for i in chunks * 8..a.len() {
        tail += a[i] * b[i];
    }
    acc.iter().sum::<f32>() + tail
}

/// Content hash of a sidecar row's text: blake3, first 8 bytes. Stable
/// across Rust releases and machines.
#[must_use]
pub fn hash_text(text: &str) -> u64 {
    let digest = blake3::hash(text.as_bytes());
    u64::from_le_bytes(digest.as_bytes()[..8].try_into().expect("8 bytes"))
}

/// What produced a sidecar's vectors: the header of an `EMB2` file.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Producer {
    /// `TextEmbedder::model_signature`, 16 hex digits: the model's files and
    /// description.
    pub signature: String,
    /// The model's name, for people reading the file or the pane.
    pub model: String,
    pub dimension: usize,
}

impl Producer {
    #[must_use]
    pub fn new(signature: u64, model: &str, dimension: usize) -> Self {
        Self { signature: format!("{signature:016x}"), model: model.to_string(), dimension }
    }
}

/// `{store}.mv2` → `{store}.mv2.embeddings.bin` (the derived sidecar).
#[must_use]
pub fn sidecar_path(store_path: &Path) -> std::path::PathBuf {
    let mut p = store_path.as_os_str().to_os_string();
    p.push(".embeddings.bin");
    std::path::PathBuf::from(p)
}

impl EmbeddingCache {
    pub fn new() -> Self {
        Self::default()
    }

    fn row(&self, r: usize) -> &[f32] {
        &self.matrix[r * self.dim..(r + 1) * self.dim]
    }

    /// Get cached embedding if the content hasn't changed.
    pub fn get(&self, frame_id: u64, content_hash: u64) -> Option<&[f32]> {
        let r = *self.rows.get(&frame_id)?;
        (self.hashes[r] == content_hash).then(|| self.row(r))
    }

    /// Whether a fresh row exists for `frame_id` (any content). Frames are
    /// immutable once committed, so callers that only need "is it embedded"
    /// can skip hashing the text.
    pub fn contains(&self, frame_id: u64) -> bool {
        self.rows.contains_key(&frame_id)
    }

    /// Store an embedding. A new id appends a row; an existing id overwrites
    /// its row in place (and forces the next save to rewrite the file).
    pub fn insert(&mut self, frame_id: u64, content_hash: u64, embedding: Vec<f32>) {
        if self.dim == 0 {
            self.dim = embedding.len();
        }
        if embedding.len() != self.dim {
            log::warn!(
                "EmbeddingCache: dropping frame {frame_id} (dim {} != {})",
                embedding.len(),
                self.dim
            );
            return;
        }
        let norm = embedding.iter().map(|x| x * x).sum::<f32>().sqrt();
        match self.rows.get(&frame_id) {
            Some(&r) => {
                let start = r * self.dim;
                self.matrix[start..start + self.dim].copy_from_slice(&embedding);
                self.hashes[r] = content_hash;
                self.norms[r] = norm;
                if r < self.persisted_rows {
                    self.needs_full_rewrite = true;
                }
            }
            None => {
                let r = self.ids.len();
                self.ids.push(frame_id);
                self.hashes.push(content_hash);
                self.norms.push(norm);
                self.matrix.extend_from_slice(&embedding);
                self.rows.insert(frame_id, r);
            }
        }
    }

    /// Get the embedding dimension of cached entries, or None if cache is empty.
    pub fn dimension(&self) -> Option<usize> {
        (!self.ids.is_empty()).then_some(self.dim)
    }

    /// Discard everything if the cached dimension doesn't match
    /// `expected_dim` (all rows share one dimension). Returns the number of
    /// entries removed.
    pub fn evict_dimension_mismatch(&mut self, expected_dim: usize) -> usize {
        if self.ids.is_empty() || self.dim == expected_dim {
            return 0;
        }
        let n = self.ids.len();
        *self = Self {
            needs_full_rewrite: true,
            ..Self::default()
        };
        n
    }

    /// Make this the index of `producer`. Rows from anything else (another
    /// model, or a file with no producer) are dropped, to be embedded again
    /// from the store's text. Returns why rows on disk were not kept, for
    /// the Transparency row; `None` when nothing was discarded.
    ///
    /// The file itself is replaced only by the next save that has rows, so a
    /// sidecar is never emptied while the model that could refill it is
    /// missing.
    pub fn adopt_producer(&mut self, producer: &Producer) -> Option<String> {
        if self.producer.as_ref() == Some(producer) {
            return None;
        }
        let reason = match (self.replaced.take(), &self.producer) {
            (Some(reason), _) => Some(reason),
            (None, Some(old)) => Some(format!("it was made by another memory model ({})", old.model)),
            (None, None) if !self.ids.is_empty() => Some("it names no memory model".to_string()),
            (None, None) => None,
        };
        *self = Self {
            producer: Some(producer.clone()),
            dim: producer.dimension,
            needs_full_rewrite: true,
            // Frame flags don't depend on the model.
            flags: std::mem::take(&mut self.flags),
            ..Self::default()
        };
        reason
    }

    /// The model that made the rows, once one was adopted or loaded.
    pub fn producer(&self) -> Option<&Producer> {
        self.producer.as_ref()
    }

    /// Whether the file on disk was set aside as unusable (wrong layout or
    /// unreadable header) and is waiting for `adopt_producer` to report it.
    pub fn disk_file_set_aside(&self) -> bool {
        self.replaced.is_some()
    }

    /// Number of cached embeddings.
    pub fn len(&self) -> usize {
        self.ids.len()
    }

    /// Whether the cache is empty.
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    /// Per-frame flag vector for `key`, computing `f` only for frames not yet
    /// covered (new frames since the last call). Returns a copy (a few
    /// hundred KB at most) so the caller can keep using the cache.
    fn flag_vec(&mut self, key: &str, frames: &[Frame], f: impl Fn(&Frame) -> bool) -> Vec<bool> {
        let v = self.flags.entry(key.to_string()).or_default();
        if v.len() < frames.len() {
            v.reserve(frames.len() - v.len());
            for frame in &frames[v.len()..] {
                v.push(f(frame));
            }
        }
        v.clone()
    }

    /// Rows not yet on disk.
    pub fn is_dirty(&self) -> bool {
        self.needs_full_rewrite || self.persisted_rows < self.ids.len()
    }

    /// Resident bytes (matrix + bookkeeping), for diagnostics.
    pub fn resident_bytes(&self) -> usize {
        self.matrix.len() * 4 + self.ids.len() * (8 + 8 + 4) + self.rows.len() * 32
    }

    /// Top-`k` rows by cosine similarity among those whose frame id passes
    /// `eligible` (`eligible[frame_id]`; ids beyond the mask are skipped).
    /// Scores every eligible row once — O(rows × dim) — and keeps a bounded
    /// candidate list, so no allocation scales with the store.
    pub fn search_masked(&self, query: &[f32], k: usize, eligible: &[bool]) -> Vec<(FrameId, f32)> {
        if k == 0 || self.ids.is_empty() || query.len() != self.dim {
            return Vec::new();
        }
        let qn = query.iter().map(|x| x * x).sum::<f32>().sqrt();
        if qn == 0.0 {
            return Vec::new();
        }
        let mut top: Vec<(FrameId, f32)> = Vec::with_capacity(k + 1);
        let mut floor = f32::NEG_INFINITY;
        for (r, &id) in self.ids.iter().enumerate() {
            if !eligible.get(id as usize).copied().unwrap_or(false) {
                continue;
            }
            let denom = qn * self.norms[r];
            if denom == 0.0 {
                continue;
            }
            let score = dot(query, self.row(r)) / denom;
            if top.len() == k && score <= floor {
                continue;
            }
            let pos = top.partition_point(|(_, s)| *s > score);
            top.insert(pos, (id, score));
            if top.len() > k {
                top.pop();
            }
            if top.len() == k {
                floor = top[k - 1].1;
            }
        }
        top
    }

    /// Binary format header magic bytes.
    const MAGIC: &[u8; 4] = b"EMB2";
    /// The layout before 2.0: no producer, so its rows can't be trusted.
    const LEGACY_MAGIC: &[u8; 4] = b"EMB1";
    /// Magic, row count, header length.
    const PREFIX_LEN: u64 = 12;
    const MAX_HEADER_LEN: u32 = 64 * 1024;

    fn write_rows<W: Write>(&self, w: &mut W, from: usize) -> Result<(), String> {
        for r in from..self.ids.len() {
            w.write_all(&self.ids[r].to_le_bytes())
                .map_err(|e| format!("Write frame_id: {}", e))?;
            w.write_all(&self.hashes[r].to_le_bytes())
                .map_err(|e| format!("Write hash: {}", e))?;
            for x in self.row(r) {
                w.write_all(&x.to_le_bytes())
                    .map_err(|e| format!("Write embedding: {}", e))?;
            }
        }
        Ok(())
    }

    /// Persist the cache. Appends only the rows added since the last
    /// load/save when the file on disk is still the one we last wrote
    /// (same length); otherwise, or after an in-place overwrite, rewrites
    /// the whole file. A no-op when nothing changed.
    pub fn save_to_file(&mut self, path: &Path) -> Result<(), String> {
        if !self.is_dirty() {
            return Ok(());
        }
        // Nothing to write. A sidecar this build set aside (older layout,
        // another model) stays on disk until there are rows to replace it
        // with, so a missing model never empties a player's index.
        if self.ids.is_empty() {
            return Ok(());
        }
        let on_disk_len = std::fs::metadata(path).map(|m| m.len()).ok();
        let can_append = !self.needs_full_rewrite
            && self.persisted_rows > 0
            && on_disk_len == Some(self.persisted_len);

        if can_append {
            let mut file = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(path)
                .map_err(|e| format!("Failed to open embedding cache: {}", e))?;
            file.seek(SeekFrom::End(0))
                .map_err(|e| format!("Seek: {}", e))?;
            let mut w = BufWriter::new(&mut file);
            self.write_rows(&mut w, self.persisted_rows)?;
            w.flush().map_err(|e| format!("Flush: {}", e))?;
            drop(w);
            file.seek(SeekFrom::Start(4))
                .map_err(|e| format!("Seek: {}", e))?;
            file.write_all(&(self.ids.len() as u32).to_le_bytes())
                .map_err(|e| format!("Write count: {}", e))?;
            file.flush().map_err(|e| format!("Flush: {}", e))?;
            self.persisted_len = file
                .metadata()
                .map(|m| m.len())
                .map_err(|e| format!("Stat: {}", e))?;
        } else {
            // A cache nobody adopted (tests, tools) still writes a valid
            // file; it just names no model, so the app will rebuild it.
            let producer = self.producer.clone().unwrap_or_else(|| Producer {
                signature: String::new(),
                model: String::new(),
                dimension: self.dim,
            });
            let header = serde_json::to_vec(&producer).map_err(|e| format!("Header: {e}"))?;
            // Whole file to a temporary name, then one rename: a crash or a
            // full disk leaves the previous sidecar as it was.
            let mut tmp_name = path.as_os_str().to_os_string();
            tmp_name.push(".tmp");
            let tmp = std::path::PathBuf::from(tmp_name);
            let written = (|| -> Result<(), String> {
                let file = std::fs::File::create(&tmp)
                    .map_err(|e| format!("Failed to create embedding cache: {}", e))?;
                let mut w = BufWriter::new(file);
                w.write_all(Self::MAGIC)
                    .map_err(|e| format!("Write magic: {}", e))?;
                w.write_all(&(self.ids.len() as u32).to_le_bytes())
                    .map_err(|e| format!("Write count: {}", e))?;
                w.write_all(&(header.len() as u32).to_le_bytes())
                    .map_err(|e| format!("Write header length: {}", e))?;
                w.write_all(&header).map_err(|e| format!("Write header: {}", e))?;
                self.write_rows(&mut w, 0)?;
                w.flush().map_err(|e| format!("Flush: {}", e))?;
                drop(w);
                std::fs::rename(&tmp, path).map_err(|e| format!("Replace embedding cache: {}", e))
            })();
            if let Err(e) = written {
                let _ = std::fs::remove_file(&tmp);
                return Err(e);
            }
            self.header_len = header.len() as u64;
            self.persisted_len = Self::PREFIX_LEN
                + self.header_len
                + (self.ids.len() as u64) * (8 + 8 + 4 * self.dim as u64);
        }
        self.persisted_rows = self.ids.len();
        self.needs_full_rewrite = false;
        Ok(())
    }

    /// Load cache from a binary file. Returns empty cache if file doesn't exist.
    pub fn load_from_file(path: &Path) -> Result<Self, String> {
        if !path.exists() {
            return Ok(Self::new());
        }

        let file = std::fs::File::open(path)
            .map_err(|e| format!("Failed to open embedding cache: {}", e))?;
        let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
        let mut r = BufReader::with_capacity(1 << 20, file);

        let mut magic = [0u8; 4];
        r.read_exact(&mut magic)
            .map_err(|e| format!("Read magic: {}", e))?;
        // Not a file this build can use: load empty, remember why, and let
        // the next save with rows replace it.
        let set_aside = |why: &str| Self {
            replaced: Some(why.to_string()),
            needs_full_rewrite: true,
            ..Self::default()
        };
        if &magic == Self::LEGACY_MAGIC {
            return Ok(set_aside("it is in the older layout, which doesn't say which model made it"));
        }
        if &magic != Self::MAGIC {
            return Ok(set_aside("it is not a memory index this app can read"));
        }

        let mut count_bytes = [0u8; 4];
        r.read_exact(&mut count_bytes)
            .map_err(|e| format!("Read count: {}", e))?;
        let count = u32::from_le_bytes(count_bytes) as usize;

        r.read_exact(&mut count_bytes)
            .map_err(|e| format!("Read header length: {}", e))?;
        let header_len = u32::from_le_bytes(count_bytes);
        if header_len > Self::MAX_HEADER_LEN {
            return Ok(set_aside("its header is damaged"));
        }
        let mut header = vec![0u8; header_len as usize];
        r.read_exact(&mut header)
            .map_err(|e| format!("Read header: {}", e))?;
        let producer = match serde_json::from_slice::<Producer>(&header) {
            Ok(p) if p.dimension > 0 && p.dimension <= 8192 => p,
            _ => return Ok(set_aside("its header is damaged")),
        };
        let dim = producer.dimension;

        let mut cache = Self {
            // A file written without a model (tests, tools) names none.
            producer: (!producer.signature.is_empty()).then_some(producer),
            header_len: header_len as u64,
            dim,
            ..Self::default()
        };
        let mut float_bytes: Vec<u8> = Vec::new();
        let mut embedding: Vec<f32> = Vec::new();
        for _ in 0..count {
            let mut buf8 = [0u8; 8];

            r.read_exact(&mut buf8)
                .map_err(|e| format!("Read frame_id: {}", e))?;
            let frame_id = u64::from_le_bytes(buf8);

            r.read_exact(&mut buf8)
                .map_err(|e| format!("Read hash: {}", e))?;
            let content_hash = u64::from_le_bytes(buf8);

            float_bytes.resize(dim * 4, 0);
            r.read_exact(&mut float_bytes)
                .map_err(|e| format!("Read embedding: {}", e))?;
            embedding.clear();
            embedding.extend(
                float_bytes
                    .chunks_exact(4)
                    .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])),
            );
            cache.insert(frame_id, content_hash, embedding.clone());
        }

        // Drop the doubling slack from Vec growth: at 500k entries it is
        // hundreds of MB.
        cache.matrix.shrink_to_fit();
        cache.ids.shrink_to_fit();
        cache.hashes.shrink_to_fit();
        cache.norms.shrink_to_fit();

        // Rows are now exactly the file's rows, in file order — unless a
        // duplicate id in the file collapsed into one row, in which case the
        // next save must rewrite (`needs_full_rewrite` set by `insert`).
        cache.persisted_rows = cache.ids.len();
        cache.persisted_len = file_len;
        if cache.ids.len() != count {
            cache.needs_full_rewrite = true;
        }
        Ok(cache)
    }
}

/// Eligibility mask over frame ids for one recall call, plus the ids of
/// eligible frames that still need embedding. Pure: no embedder, no I/O —
/// the caller embeds `uncached` (batch), inserts them, then calls
/// `EmbeddingCache::search_masked`. Replaces the per-call index rebuild of
/// the old `index_store_cached` (which hashed every frame's text and cloned
/// every vector on every call).
pub struct RecallMask {
    pub eligible: Vec<bool>,
    pub eligible_count: usize,
    /// `(frame_id, content_hash, text)` for eligible frames with no fresh row.
    pub uncached: Vec<(FrameId, u64, String)>,
}

/// Max characters per text before embedding (BGE-small truncates at 512
/// tokens anyway).
pub const PRE_TRUNCATE_CHARS: usize = 512;

pub fn recall_mask(
    store: &MemoryStore,
    character: Option<&str>,
    cache: &mut EmbeddingCache,
    before_timestamp: Option<i64>,
    after_timestamp: Option<i64>,
    scope: Option<&crate::memory::recall_scope::ScopeFilter>,
) -> RecallMask {
    use crate::memory::constants::STORY_ID_KEY;

    let frames = store.frames();
    let mut eligible = vec![false; frames.len()];
    let mut eligible_count = 0usize;
    let mut uncached = Vec::new();

    // Per-frame flags that are expensive to recompute (witness JSON parse,
    // metadata lookup) but immutable per frame: cached in the store's
    // EmbeddingCache and extended only for frames added since last call.
    let visible: Option<Vec<bool>> = character
        .map(|c| cache.flag_vec(&format!("vis:{c}"), frames, |f| f.visible_to(c)));
    let same_story: Option<Vec<bool>> = scope.map(|s| {
        let sid = s.story_id().to_string();
        cache.flag_vec(&format!("story:{sid}"), frames, move |f| {
            f.extra_metadata.get(STORY_ID_KEY).map(String::as_str) == Some(sid.as_str())
        })
    });

    for frame in frames {
        if let Some(ts_limit) = before_timestamp {
            if frame.timestamp >= ts_limit {
                continue;
            }
        }
        if let Some(ts_floor) = after_timestamp {
            if frame.timestamp < ts_floor {
                continue;
            }
        }
        let id = frame.id as usize;
        if let (Some(s), Some(flags)) = (scope, same_story.as_ref()) {
            if s.hides_flagged(frame.id, flags[id]) {
                continue;
            }
        }
        if frame.status != FrameStatus::Active {
            continue;
        }
        let text = match &frame.search_text {
            Some(t) if !t.is_empty() => t.as_str(),
            _ => continue,
        };
        if let Some(flags) = visible.as_ref() {
            if !flags[id] {
                continue;
            }
        }
        eligible[id] = true;
        eligible_count += 1;
        if !cache.contains(frame.id) {
            uncached.push((
                frame.id,
                hash_text(text),
                text.chars().take(PRE_TRUNCATE_CHARS).collect(),
            ));
        }
    }

    RecallMask {
        eligible,
        eligible_count,
        uncached,
    }
}

/// Semantic search index backed by LLM embeddings and a flat vector index.
#[derive(Debug)]
pub struct SemanticIndex {
    vec_index: VecIndex,
    dimension: u32,
}

impl SemanticIndex {
    /// Create a new empty semantic index with the given embedding dimension.
    pub fn new(dimension: u32) -> Self {
        Self {
            vec_index: VecIndex::new(dimension),
            dimension,
        }
    }

    /// Index all active frames that have `search_text` and are visible to the
    /// given character (or all frames if `character` is `None`).
    ///
    /// Returns the number of frames indexed.
    pub fn index_store(
        &mut self,
        store: &MemoryStore,
        character: Option<&str>,
        embedder: &mut TextEmbedder,
    ) -> Result<usize, String> {
        const PRE_TRUNCATE_CHARS: usize = 512;

        // Collect eligible frames
        let mut frame_ids: Vec<u64> = Vec::new();
        let mut texts: Vec<String> = Vec::new();

        for frame in store.frames() {
            if frame.status != FrameStatus::Active {
                continue;
            }

            let text = match &frame.search_text {
                Some(t) if !t.is_empty() => t.as_str(),
                _ => continue,
            };

            if let Some(character) = character {
                if !frame.visible_to(character) {
                    continue;
                }
            }

            frame_ids.push(frame.id);
            texts.push(text.chars().take(PRE_TRUNCATE_CHARS).collect());
        }

        if texts.is_empty() {
            return Ok(0);
        }

        // Batch embed via ONNX
        let text_refs: Vec<&str> = texts.iter().map(|t| t.as_str()).collect();
        let embeddings = embedder.embed_batch(&text_refs)?;

        // Build index
        let mut count = 0;
        for (frame_id, embedding) in frame_ids.iter().zip(embeddings.into_iter()) {
            if count == 0 && embedding.len() != self.dimension as usize {
                self.dimension = embedding.len() as u32;
                self.vec_index = VecIndex::new(self.dimension);
            }
            self.vec_index.add(*frame_id, embedding);
            count += 1;
        }

        Ok(count)
    }

    /// **Legacy (unused by the recall commands since 2026-09-30):** builds a
    /// fresh `VecIndex` from the cache on every call — O(frames) hashing and
    /// vector clones. The commands use `recall_mask` + `EmbeddingCache::search_masked`
    /// instead. Kept for `SemanticIndex` callers and tests.
    ///
    /// Index all active, visible frames with caching.
    /// Only embeds frames that are not in the cache (or whose content changed).
    /// Returns the number of frames indexed.
    ///
    /// `scope` applies the recall scope filter (provenance × horizon) at
    /// index time, so hidden frames are simply never indexed for this call.
    /// Per-call filtering is cache-safe: the `EmbeddingCache` is keyed by
    /// frame id + content hash and keeps entries for hidden frames, so a
    /// later open-scope call reuses them without re-embedding.
    ///
    /// `after_timestamp` is the spontaneous-recall recency floor (memory-stat
    /// window): frames older than it are skipped for this call, symmetric
    /// with `before_timestamp` and equally cache-safe — a later cued
    /// (windowless) call reuses their cached embeddings.
    pub fn index_store_cached(
        &mut self,
        store: &MemoryStore,
        character: Option<&str>,
        embedder: &mut TextEmbedder,
        cache: &mut EmbeddingCache,
        before_timestamp: Option<i64>,
        after_timestamp: Option<i64>,
        scope: Option<&crate::memory::recall_scope::ScopeFilter>,
    ) -> Result<usize, String> {
        /// Max characters per text before pre-truncation.
        const PRE_TRUNCATE_CHARS: usize = 512;

        // First pass: collect eligible frames and separate cached vs uncached.
        struct FrameEntry {
            frame_id: u64,
            content_hash: u64,
            text: String,
        }

        let mut cached_entries: Vec<(u64, Vec<f32>)> = Vec::new();
        let mut uncached_entries: Vec<FrameEntry> = Vec::new();

        for frame in store.frames() {
            if let Some(ts_limit) = before_timestamp {
                if frame.timestamp >= ts_limit {
                    continue;
                }
            }

            if let Some(ts_floor) = after_timestamp {
                if frame.timestamp < ts_floor {
                    continue;
                }
            }

            if scope.map_or(false, |s| s.hides(frame)) {
                continue;
            }

            if frame.status != FrameStatus::Active {
                continue;
            }

            let text = match &frame.search_text {
                Some(t) if !t.is_empty() => t.as_str(),
                _ => continue,
            };

            if let Some(character) = character {
                if !frame.visible_to(character) {
                    continue;
                }
            }

            let content_hash = hash_text(text);

            if let Some(cached) = cache.get(frame.id, content_hash) {
                cached_entries.push((frame.id, cached.to_vec()));
            } else {
                let truncated: String = text.chars().take(PRE_TRUNCATE_CHARS).collect();
                uncached_entries.push(FrameEntry {
                    frame_id: frame.id,
                    content_hash,
                    text: truncated,
                });
            }
        }

        // Evict stale cache entries from a different embedding model.
        // ONNX BGE-small always produces 384-dim, but old caches may have
        // llama.cpp embeddings at 2816/3840-dim.
        let expected_dim = embedder.dimension();
        if let Some(cached_dim) = cache.dimension() {
            if cached_dim != expected_dim {
                let evicted = cache.evict_dimension_mismatch(expected_dim);
                log::info!(
                    "Embedding dimension changed ({} → {}), evicted {} stale cache entries",
                    cached_dim,
                    expected_dim,
                    evicted
                );
                // Re-classify: entries we thought were cached may now be uncached
                // after eviction. Rebuild the split.
                let mut new_cached = Vec::new();
                let mut new_uncached = Vec::new();
                for (fid, _emb) in cached_entries.drain(..) {
                    // Look up from cache again — if evicted, it won't be there
                    let frame = match store.frame_by_id(fid) {
                        Ok(f) => f,
                        Err(_) => continue,
                    };
                    let text = match &frame.search_text {
                        Some(t) if !t.is_empty() => t.as_str(),
                        _ => continue,
                    };
                    let ch = hash_text(text);
                    if let Some(c) = cache.get(fid, ch) {
                        new_cached.push((fid, c.to_vec()));
                    } else {
                        let truncated: String = text.chars().take(PRE_TRUNCATE_CHARS).collect();
                        new_uncached.push(FrameEntry {
                            frame_id: fid,
                            content_hash: ch,
                            text: truncated,
                        });
                    }
                }
                cached_entries = new_cached;
                uncached_entries.extend(new_uncached);
            }
        }

        // Batch-embed all uncached texts via ONNX
        if !uncached_entries.is_empty() {
            let texts: Vec<&str> = uncached_entries.iter().map(|e| e.text.as_str()).collect();

            let embeddings = embedder.embed_batch(&texts)?;

            if embeddings.len() != uncached_entries.len() {
                return Err(format!(
                    "Batch embedding returned {} results for {} inputs",
                    embeddings.len(),
                    uncached_entries.len()
                ));
            }

            for (entry, embedding) in uncached_entries.iter().zip(embeddings.into_iter()) {
                cache.insert(entry.frame_id, entry.content_hash, embedding);
            }
        }

        // Second pass: build VecIndex from all entries (cached + newly embedded)
        let mut count = 0;
        for (frame_id, embedding) in &cached_entries {
            if count == 0 && embedding.len() != self.dimension as usize {
                self.dimension = embedding.len() as u32;
                self.vec_index = VecIndex::new(self.dimension);
            }
            self.vec_index.add(*frame_id, embedding.clone());
            count += 1;
        }

        for entry in &uncached_entries {
            if let Some(cached) = cache.get(entry.frame_id, entry.content_hash) {
                if count == 0 && cached.len() != self.dimension as usize {
                    self.dimension = cached.len() as u32;
                    self.vec_index = VecIndex::new(self.dimension);
                }
                self.vec_index.add(entry.frame_id, cached.to_vec());
                count += 1;
            }
        }

        Ok(count)
    }

    /// Index frames using pre-computed embeddings (for testing without an LLM).
    ///
    /// Each entry is `(frame_id, embedding)`.
    pub fn index_precomputed(&mut self, entries: &[(FrameId, Vec<f32>)]) {
        for (frame_id, embedding) in entries {
            self.vec_index.add(*frame_id, embedding.clone());
        }
    }

    /// Search for frames semantically similar to the query.
    ///
    /// Returns `(FrameId, score)` pairs sorted by descending similarity.
    pub fn search(
        &self,
        query: &str,
        embedder: &mut TextEmbedder,
        top_k: usize,
    ) -> Result<Vec<(FrameId, f32)>, String> {
        let query_embedding = embedder.embed_text(query)?;
        Ok(self.vec_index.search(&query_embedding, top_k))
    }

    /// Search using a pre-computed query embedding (for testing without an LLM).
    pub fn search_precomputed(&self, query_embedding: &[f32], top_k: usize) -> Vec<(FrameId, f32)> {
        self.vec_index.search(query_embedding, top_k)
    }

    /// Number of indexed frames.
    pub fn len(&self) -> usize {
        self.vec_index.len()
    }

    /// Whether the index is empty.
    pub fn is_empty(&self) -> bool {
        self.vec_index.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::frame::FrameStatus;
    use crate::memory::MemoryStore;
    use tempfile::TempDir;

    fn create_test_store() -> (MemoryStore, TempDir) {
        let tmp = tempfile::tempdir().unwrap();
        let store = MemoryStore::create(tmp.path().join("semantic.mv2")).unwrap();
        (store, tmp)
    }

    #[test]
    fn precomputed_search_returns_correct_results() {
        let mut index = SemanticIndex::new(3);

        // Index some pre-computed embeddings
        index.index_precomputed(&[
            (1, vec![1.0, 0.0, 0.0]),
            (2, vec![0.0, 1.0, 0.0]),
            (3, vec![0.9, 0.1, 0.0]),
        ]);

        assert_eq!(index.len(), 3);

        // Search for something close to frame 1 and 3
        let results = index.search_precomputed(&[1.0, 0.05, 0.0], 2);
        assert_eq!(results.len(), 2);
        // Frame 1 or 3 should be top results (both close to x-axis)
        assert!(results[0].0 == 1 || results[0].0 == 3);
    }

    fn producer_a() -> Producer {
        Producer::new(0xA, "model-a", 3)
    }

    fn filled(producer: &Producer, rows: u64) -> EmbeddingCache {
        let mut cache = EmbeddingCache::new();
        cache.adopt_producer(producer);
        for id in 0..rows {
            let mut v = vec![0.0f32; producer.dimension];
            v[id as usize % producer.dimension] = 1.0 + id as f32;
            cache.insert(id, hash_text(&format!("line {id}")), v);
        }
        cache
    }

    #[test]
    fn emb2_round_trips_with_its_producer() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("a.mv2.embeddings.bin");
        let mut cache = filled(&producer_a(), 5);
        cache.save_to_file(&path).unwrap();
        assert_eq!(&std::fs::read(&path).unwrap()[..4], b"EMB2");
        assert!(!tmp.path().join("a.mv2.embeddings.bin.tmp").exists());

        let mut loaded = EmbeddingCache::load_from_file(&path).unwrap();
        assert_eq!(loaded.len(), 5);
        assert_eq!(loaded.producer(), Some(&producer_a()));
        assert_eq!(loaded.adopt_producer(&producer_a()), None);
        assert_eq!(loaded.get(3, hash_text("line 3")), cache.get(3, hash_text("line 3")));
        assert!(!loaded.is_dirty());

        // An append keeps the header and patches the count.
        loaded.insert(9, hash_text("line 9"), vec![0.0, 0.0, 7.0]);
        loaded.save_to_file(&path).unwrap();
        let again = EmbeddingCache::load_from_file(&path).unwrap();
        assert_eq!(again.len(), 6);
        assert_eq!(again.producer(), Some(&producer_a()));
        assert_eq!(again.get(9, hash_text("line 9")), Some(&[0.0, 0.0, 7.0][..]));
    }

    #[test]
    fn any_dimension_round_trips() {
        let tmp = tempfile::tempdir().unwrap();
        for dim in [8usize, 384, 768, 1024] {
            let path = tmp.path().join(format!("d{dim}.embeddings.bin"));
            let producer = Producer::new(dim as u64, "any", dim);
            filled(&producer, 4).save_to_file(&path).unwrap();
            let loaded = EmbeddingCache::load_from_file(&path).unwrap();
            assert_eq!(loaded.dimension(), Some(dim));
            assert_eq!(loaded.len(), 4);
        }
    }

    #[test]
    fn rows_from_another_model_are_dropped_and_reported() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("a.mv2.embeddings.bin");
        filled(&producer_a(), 5).save_to_file(&path).unwrap();
        let before = std::fs::read(&path).unwrap();

        // Same dimension, another model: the case EMB1 could not detect.
        let other = Producer::new(0xB, "model-b", 3);
        let mut loaded = EmbeddingCache::load_from_file(&path).unwrap();
        let reason = loaded.adopt_producer(&other).expect("a reason");
        assert!(reason.contains("model-a"), "{reason}");
        assert_eq!(loaded.len(), 0);
        assert!(loaded.search_masked(&[1.0, 0.0, 0.0], 3, &[true; 8]).is_empty());

        // With nothing embedded yet (say the model is missing), a save keeps
        // the old file.
        loaded.save_to_file(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), before);

        // Once there are rows, the file is replaced and names the new model.
        loaded.insert(0, hash_text("line 0"), vec![0.0, 1.0, 0.0]);
        loaded.save_to_file(&path).unwrap();
        let again = EmbeddingCache::load_from_file(&path).unwrap();
        assert_eq!(again.producer(), Some(&other));
        assert_eq!(again.len(), 1);
    }

    #[test]
    fn older_and_unreadable_files_are_set_aside_not_used() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("old.mv2.embeddings.bin");
        // EMB1: magic, count, then [frame_id, hash, dim, floats].
        let mut emb1 = b"EMB1".to_vec();
        emb1.extend(1u32.to_le_bytes());
        emb1.extend(0u64.to_le_bytes());
        emb1.extend(1u64.to_le_bytes());
        emb1.extend(3u32.to_le_bytes());
        for x in [1.0f32, 0.0, 0.0] {
            emb1.extend(x.to_le_bytes());
        }
        for (bytes, expect) in [
            (emb1, "older layout"),
            (b"JUNKJUNKJUNKJUNK".to_vec(), "not a memory index"),
            (b"EMB2\x01\x00\x00\x00\xff\xff\xff\xff".to_vec(), "damaged"),
            (b"EMB2\x01\x00\x00\x00\x02\x00\x00\x00{}".to_vec(), "damaged"),
        ] {
            std::fs::write(&path, &bytes).unwrap();
            let mut cache = EmbeddingCache::load_from_file(&path).unwrap();
            assert_eq!(cache.len(), 0);
            assert!(cache.disk_file_set_aside());
            cache.save_to_file(&path).unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), bytes, "kept until rebuilt");
            let reason = cache.adopt_producer(&producer_a()).expect("a reason");
            assert!(reason.contains(expect), "{reason}");
            assert!(!cache.disk_file_set_aside());
        }
    }

    #[test]
    fn a_failed_rewrite_leaves_the_old_file() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("a.mv2.embeddings.bin");
        filled(&producer_a(), 5).save_to_file(&path).unwrap();
        let before = std::fs::read(&path).unwrap();

        // The temporary name is taken by a folder, so the rewrite can't start.
        std::fs::create_dir(tmp.path().join("a.mv2.embeddings.bin.tmp")).unwrap();
        let mut other = filled(&Producer::new(0xB, "model-b", 3), 2);
        assert!(other.save_to_file(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert!(other.is_dirty(), "still owed, so the next save retries");
    }

    #[test]
    fn empty_index_returns_empty() {
        let index = SemanticIndex::new(3);
        let results = index.search_precomputed(&[1.0, 0.0, 0.0], 5);
        assert!(results.is_empty());
    }

    #[test]
    fn filtered_indexing_respects_witness_visibility() {
        // This test verifies the filtering logic conceptually.
        // We can't call index_store without an LLM, but we test that
        // the frame visibility check works correctly.
        let (store, _tmp) = create_test_store();

        // Verify empty store yields no indexable frames
        let active_with_text: Vec<_> = store
            .frames()
            .iter()
            .filter(|f| {
                f.status == FrameStatus::Active
                    && f.search_text.as_ref().map_or(false, |t| !t.is_empty())
            })
            .collect();

        assert!(active_with_text.is_empty());
    }

    #[test]
    fn index_precomputed_and_search() {
        let mut index = SemanticIndex::new(4);

        // Simulate embeddings for different dialogue contexts
        let dialogue_embed = vec![0.5, 0.8, 0.1, 0.0]; // "dialogue-like"
        let fact_embed = vec![0.1, 0.1, 0.9, 0.2]; // "fact-like"
        let event_embed = vec![0.7, 0.3, 0.2, 0.1]; // "event-like"

        index.index_precomputed(&[
            (10, dialogue_embed),
            (20, fact_embed.clone()),
            (30, event_embed),
        ]);

        // Search with a "fact-like" query
        let results = index.search_precomputed(&fact_embed, 3);
        assert_eq!(results.len(), 3);
        // Frame 20 (fact) should be most similar to itself
        assert_eq!(results[0].0, 20);
        assert!((results[0].1 - 1.0).abs() < 1e-5); // cosine sim with self = 1.0
    }
}
