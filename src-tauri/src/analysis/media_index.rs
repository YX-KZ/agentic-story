//! Per-folder image vector index with merged, folder-scoped search.
//!
//! One index per root folder (a character folder, a story folder — the whole
//! story minus its `characters/` cast, 2026-10-11), kept in two files:
//!
//! * `<root>/image_vectors.bin` (`image_vectors_file.rs`) — the vectors, slow
//!   to make, keyed by the content of the image or caption. It ships with the
//!   folder, so every player searches the author's vectors.
//! * `userdata/cache/image_files/<root>.json` (`image_files.rs`) — which file
//!   holds which content. Quick to rebuild, local to this PC.
//!
//! In RAM it is one contiguous `f32` matrix plus one relative-path key per
//! row. Search is a dot product per row (rows are L2-normalised) into a
//! bounded top-k heap; a folder restriction is a key-prefix range, so the
//! top-7 for an outfit is always inside the outfit.
//!
//! Only content without a vector ever reaches the model. Building is
//! streamed: a small preprocessing pool feeds ONNX inference, each batch is
//! appended and synced before the next, and the in-memory index grows as
//! batches land so search works on a partial index. A crash or cancel resumes
//! from the first photo without a row.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};

use super::clip::ClipModel;
use super::clip_index_file::{self as legacy, push_f32_le, Gap};
use super::image_files::{FailedImage, ImageFile, ImageFiles, Stamped};
use super::image_vectors_file::{
    self as vectors, content_hash, vectors_path, ContentHash, Contents, VectorKey, VectorKind,
};

/// An image found by the folder walk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredImage {
    /// Folder-relative, forward-slash path (the row key).
    pub rel: String,
    pub path: PathBuf,
    pub size: u64,
    pub mtime: i64,
    /// Content hash, filled in by [`MediaIndex::reconcile`] (zero before).
    pub hash: ContentHash,
}

/// Discover image files in a folder, recursing into subfolders, with one
/// `metadata()` per image.
///
/// Routes through the shared [`crate::fs::walk_files`] walker (so subfolder
/// images — e.g. character outfits — are never skipped) and keeps only real
/// images via [`crate::fs::is_image`], excluding reserved/hidden directories
/// ([`crate::fs::is_reserved_media_path`] — LoRA training sets etc. must not
/// enter the index) and reserved thumbnails. When `dir` is a story root
/// ([`crate::fs::is_story_root`]) its story-owned cast (`characters/`) is
/// skipped too: a cast member is indexed from its own root, only when loaded,
/// so the story's index never holds (or double-embeds) character media.
pub fn discover_images(dir: &Path) -> Vec<DiscoveredImage> {
    let story_root = crate::fs::is_story_root(dir);
    crate::fs::walk_files(dir)
        .into_iter()
        .filter(|f| {
            crate::fs::is_image(&f.path)
                && !crate::fs::is_reserved_media_path(&f.relative)
                && !crate::fs::is_reserved_thumbnail(&f.relative)
                && !(story_root && crate::fs::is_story_cast_path(&f.relative))
                // A file the user chose to skip after it took the app down
                // (fs/breadcrumb.rs) is invisible to CLIP and the VLM alike.
                && !crate::fs::breadcrumb::is_skipped(&f.path)
        })
        .filter_map(|f| {
            let meta = std::fs::metadata(&f.path).ok()?;
            Some(DiscoveredImage {
                rel: f.relative,
                path: f.path,
                size: meta.len(),
                mtime: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0),
                hash: ContentHash::default(),
            })
        })
        .collect()
}

/// Retry a failed photo while it is unchanged only this many times.
pub const FAILED_MAX_ATTEMPTS: u8 = 2;

/// Result from a search query.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaSearchResult {
    /// Bare file name of the matched media (not the index-relative path), so the
    /// frontend can correlate results to candidate descriptions keyed by
    /// filename. Use `path` for the actual file location.
    pub filename: String,
    /// Full path to the media file (includes any subfolder, e.g. an outfit dir).
    pub path: String,
    /// Folder this result came from.
    pub folder: String,
    /// Raw cosine-style similarity score used for ranking/debugging.
    pub similarity: f32,
    /// Positive-query similarity before any negative-query penalty.
    #[serde(default)]
    pub raw_similarity: f32,
    /// Similarity to the negative query when `media_not` is used.
    #[serde(default)]
    pub negative_similarity: Option<f32>,
    /// Penalty subtracted from the positive score when `media_not` is used.
    #[serde(default)]
    pub negative_penalty: Option<f32>,
    /// Hybrid retrieval only: reciprocal-rank-fusion score the cut was made on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fused_score: Option<f32>,
    /// Hybrid only: 1-based rank in the CLIP pool (absent = outside it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_rank: Option<u32>,
    /// Hybrid only: 1-based rank in the description-text pool.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_rank: Option<u32>,
    /// Hybrid only: description-text similarity when in that pool.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_similarity: Option<f32>,
    /// Hybrid with `media_not` only: the description's highest similarity to
    /// a negative term (the description-side penalty is weight × this).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_negative_similarity: Option<f32>,
}

/// An unusable vector file, moved out of the way.
#[derive(Debug, Clone, Serialize)]
pub struct SetAside {
    pub reason: String,
    /// The name it was kept under, in the same folder.
    pub kept_as: String,
}

/// What opening an index found. The command layer turns it into
/// Transparency rows.
#[derive(Debug, Clone, Default, Serialize)]
pub struct OpenReport {
    pub folder: String,
    /// The vector file was damaged or from a newer app.
    pub set_aside: Option<SetAside>,
    /// The vector file was not opened (a link, locked); the reason.
    pub refused: Option<String>,
    pub rows_loaded: u64,
    /// Rows made with other models than the ones installed here.
    pub other_model_rows: u64,
    pub unknown_rows: u64,
    pub truncated_bytes: u64,
    pub gaps: Vec<Gap>,
}

/// Which rows a search scores.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RowFilter {
    All,
    /// Relative-path prefixes, each ending in `/` (or empty = whole index).
    Prefixes(Vec<String>),
}

/// Bare file name of a (possibly subfoldered) relative path key.
fn basename_of(rel: &str) -> String {
    Path::new(rel)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel.to_string())
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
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

/// Highest similarity of `v` to any negative vector (0 when there are none).
/// One vector per `media_not` term: "child, toddler" embedded as one string
/// blurs both terms; the max keeps each term's full strength.
fn max_similarity(negatives: &[Vec<f32>], v: &[f32]) -> f32 {
    negatives
        .iter()
        .map(|n| dot(n, v))
        .fold(None, |best: Option<f32>, s| Some(best.map_or(s, |b| b.max(s))))
        .unwrap_or(0.0)
}

/// The `media_not` penalty for one photo: `weight × neg`, where `neg` is the
/// photo's highest similarity to any negative term.
///
/// Measured 2026-10-05 (`media_scale -- hybriddebug --not child`, 917 real
/// photos, 690 of them described with children): CLIP barely separates
/// "child" photos from the rest (median 0.033 vs 0.025, heavy overlap), so a
/// strong image-side weight punishes every photo of people and lets
/// unrelated photos rise; BGE description vectors separate them well (median
/// 0.560 vs 0.477). A median-relative variant was tried and rejected: when
/// the excluded concept is the majority, it stops penalising.
pub fn negative_penalty(neg: f32, weight: f32) -> f32 {
    weight * neg
}

/// Rank `(row, pos, neg)` by `pos − negative_penalty(neg)`; returns
/// `(row, adjusted, pos, neg)` best first.
fn penalised_top_k(scored: Vec<(u32, f32, f32)>, weight: f32, top_k: usize) -> Vec<(u32, f32, f32, f32)> {
    let mut top = TopK::new(top_k);
    let mut parts: HashMap<u32, (f32, f32)> = HashMap::with_capacity(scored.len());
    for (r, pos, neg) in scored {
        top.offer(pos - negative_penalty(neg, weight), r);
        parts.insert(r, (pos, neg));
    }
    top.into_sorted()
        .into_iter()
        .map(|(r, adj)| {
            let (p, n) = parts[&r];
            (r, adj, p, n)
        })
        .collect()
}

/// Strength of the `media_not` penalty on the image side:
/// `score = sim(query) − weight × max sim(negative term)`.
pub const IMAGE_NEGATIVE_WEIGHT: f32 = 0.3;
/// Strength of the `media_not` penalty on the description side (hybrid).
/// BGE similarities sit in a narrower band than CLIP's, so this is tuned
/// separately (Media Search Tester sliders, dev builds).
pub const TEXT_NEGATIVE_WEIGHT: f32 = 0.3;

/// Split a `media_not` value into its terms (comma-separated, trimmed,
/// empties dropped).
pub fn negative_terms(media_not: &str) -> Vec<String> {
    media_not
        .split(',')
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect()
}

/// The description side of a hybrid search: the query's text vector plus
/// its negative terms' text vectors and penalty strength.
pub struct HybridText<'a> {
    pub query: &'a [f32],
    pub negatives: &'a [Vec<f32>],
    pub negative_weight: f32,
    /// Weight of the description ranking in the fusion ([`TEXT_RRF_WEIGHT`]
    /// in play; the tester's dev slider overrides it).
    pub rrf_weight: f32,
}

/// Everything besides the query and scope that shapes a search.
pub struct SearchOptions<'a> {
    /// `media_not` terms (see [`negative_terms`]); empty = no penalty.
    pub negative_terms: &'a [String],
    pub image_negative_weight: f32,
    /// `Some` = hybrid search (CLIP fused with description vectors).
    pub hybrid: Option<HybridText<'a>>,
    /// Wrap the CLIP query as `a photo of …` (A/B arm only).
    pub template: bool,
}

/// Bounded top-k: keeps the k best `(score, row)` seen so far.
struct TopK {
    k: usize,
    heap: std::collections::BinaryHeap<std::cmp::Reverse<(OrdF32, u32)>>,
}

#[derive(PartialEq, Clone, Copy)]
struct OrdF32(f32);
impl Eq for OrdF32 {}
impl PartialOrd for OrdF32 {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for OrdF32 {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        self.0.partial_cmp(&o.0).unwrap_or(std::cmp::Ordering::Equal)
    }
}

impl TopK {
    fn new(k: usize) -> Self {
        Self { k, heap: std::collections::BinaryHeap::with_capacity(k + 1) }
    }
    fn offer(&mut self, score: f32, row: u32) {
        if self.k == 0 {
            return;
        }
        if self.heap.len() < self.k {
            self.heap.push(std::cmp::Reverse((OrdF32(score), row)));
        } else if let Some(std::cmp::Reverse((worst, _))) = self.heap.peek() {
            if score > worst.0 {
                self.heap.pop();
                self.heap.push(std::cmp::Reverse((OrdF32(score), row)));
            }
        }
    }
    fn into_sorted(self) -> Vec<(u32, f32)> {
        let mut out: Vec<(u32, f32)> = self.heap.into_iter().map(|r| ((r.0).1, (r.0).0 .0)).collect();
        out.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        out
    }
}

/// Dimension of the description text embeddings made by the default memory
/// model (BGE-small). An index holds captions at whatever dimension its
/// memory model has ([`IndexModels::text_dimension`]); this is the default,
/// and the size of the caption vectors shipped with the sample stories.
pub const TEXT_DIM: usize = crate::memory::text_embed::BGE_SMALL_DIMENSION;

/// The models an index is searched with. Rows made by any other model stay
/// in the file, unused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexModels {
    /// Image vector length.
    pub dimension: u32,
    /// [`ClipModel::model_signature`].
    pub image: u64,
    /// `TextEmbedder::model_signature`; `None` while that model isn't
    /// downloaded (captions are then neither loaded nor stored).
    pub text: Option<u64>,
    /// Caption vector length: the memory model's dimension ([`TEXT_DIM`] for
    /// the default model). Caption rows of any other length, or made by
    /// another model, stay in the file unused and are embedded again.
    pub text_dimension: u32,
}

/// A caption vector attached to a live image row (hybrid retrieval).
#[derive(Debug, Clone, Copy)]
struct TextRow {
    /// Row index into `text_matrix`.
    slot: u32,
    /// Hash of the caption text the vector was built from.
    hash: ContentHash,
}

/// `image_vectors.bin` as read at open, kept until the walk says which rows
/// are wanted.
#[derive(Default)]
struct Stored {
    data: Vec<u8>,
    images: HashMap<ContentHash, Range<usize>>,
    captions: HashMap<ContentHash, Range<usize>>,
}

/// The vector index of a single root folder.
pub struct MediaIndex {
    pub folder_path: PathBuf,
    models: IndexModels,
    /// The local file-details cache; `None` for a folder outside the user
    /// folder (its images are read again each time).
    details_path: Option<PathBuf>,
    details: ImageFiles,
    /// Never write to the folder or the cache (a measurement on real data).
    read_only: bool,
    stored: Stored,
    /// Contents with a row for the current models in `image_vectors.bin`.
    images_on_file: HashSet<ContentHash>,
    captions_on_file: HashSet<ContentHash>,
    /// Rows in the file replaced by a later one.
    superseded_rows: u64,
    /// `rows × dimension`, contiguous, L2-normalised rows.
    matrix: Vec<f32>,
    keys: Vec<String>,
    hashes: Vec<ContentHash>,
    /// Rows replaced or removed while the index is open stay in the matrix
    /// and are never searched.
    alive: Vec<bool>,
    /// Live rows only.
    by_key: BTreeMap<String, u32>,
    /// Caption vectors, `slots × TEXT_DIM`, keyed by the image row they
    /// belong to. Live only while that row is.
    text_matrix: Vec<f32>,
    text_of: HashMap<u32, TextRow>,
}

impl std::fmt::Debug for MediaIndex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MediaIndex")
            .field("folder", &self.folder_path)
            .field("live", &self.by_key.len())
            .field("unused", &self.unused_rows())
            .field("failed", &self.details.failed.len())
            .finish()
    }
}

/// What matching the images on disk to the stored vectors found.
#[derive(Debug, Default)]
pub struct Reconciled {
    /// Images that need the model, with their content hash filled in.
    pub pending: Vec<DiscoveredImage>,
    /// Images recognised by reading them, because their size or time was
    /// new here (a fresh download, an install), and found in the file.
    pub recognised: usize,
    /// Images that could not be read.
    pub unreadable: Vec<String>,
}

/// What [`MediaIndex::carry_over`] took from a retired `.clip_index.bin`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct CarryOver {
    pub images: usize,
    pub captions: usize,
}

fn read_stamp(path: &Path) -> Option<(u64, i64)> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some((meta.len(), mtime.as_secs() as i64))
}

fn hash_file(path: &Path) -> std::io::Result<ContentHash> {
    let mut hasher = blake3::Hasher::new();
    std::io::copy(&mut File::open(path)?, &mut hasher)?;
    Ok(hasher.finalize().as_bytes()[..16].try_into().expect("16 bytes"))
}

fn floats(bytes: &[u8]) -> Vec<f32> {
    let mut v = Vec::with_capacity(bytes.len() / 4);
    push_f32_le(&mut v, bytes);
    v
}

/// The text of a sidecar that gets embedded, and its hash. `None` = nothing
/// to embed. Line endings don't count: they are a checkout detail.
pub fn caption_of(sidecar: &[u8]) -> Option<(ContentHash, String)> {
    let text = description_for_embedding(&String::from_utf8_lossy(sidecar).replace("\r\n", "\n"));
    (!text.is_empty()).then(|| (content_hash(text.as_bytes()), text))
}

/// One image's details: reused when its size and time are unchanged, else
/// read from disk. The flag says the image itself had to be read.
fn inspect(img: &DiscoveredImage, known: Option<&ImageFile>) -> std::io::Result<(ImageFile, bool)> {
    let kept = known.and_then(|k| k.image.hash_if_unchanged(img.size, img.mtime));
    let hash = match kept {
        Some(hash) => hash,
        None => hash_file(&img.path)?,
    };
    let caption = super::format::sidecar_read_path(&img.path).and_then(|path| {
        let (size, mtime) = read_stamp(&path)?;
        let hash = match known.and_then(|k| k.caption).and_then(|c| c.hash_if_unchanged(size, mtime)) {
            Some(hash) => hash,
            None => caption_of(&std::fs::read(&path).ok()?)?.0,
        };
        Some(Stamped { size, mtime, hash })
    });
    Ok((ImageFile { image: Stamped { size: img.size, mtime: img.mtime, hash }, caption }, kept.is_none()))
}

impl MediaIndex {
    /// An index with no rows for `folder`.
    pub fn empty(folder: PathBuf, details_path: Option<PathBuf>, models: IndexModels) -> Self {
        Self {
            folder_path: folder,
            models,
            details_path,
            details: ImageFiles::default(),
            read_only: false,
            stored: Stored::default(),
            images_on_file: HashSet::new(),
            captions_on_file: HashSet::new(),
            superseded_rows: 0,
            matrix: Vec::new(),
            keys: Vec::new(),
            hashes: Vec::new(),
            alive: Vec::new(),
            by_key: BTreeMap::new(),
            text_matrix: Vec::new(),
            text_of: HashMap::new(),
        }
    }

    /// Read the folder's `image_vectors.bin` and its local file details.
    /// Nothing is searchable until [`Self::reconcile`] matches the images on
    /// disk to the rows. A missing file is an empty index; an unusable one
    /// (damaged, from a newer app) is set aside; a torn tail is truncated and
    /// a bad row skipped, all reported. Never runs a model.
    pub fn open(folder: &Path, details_path: Option<PathBuf>, models: IndexModels) -> (Self, OpenReport) {
        Self::open_with(folder, details_path, models, false)
    }

    /// The folder's index as it stands, writing nothing anywhere.
    pub fn snapshot(folder: &Path, models: IndexModels) -> Self {
        let (mut index, _) = Self::open_with(folder, None, models, true);
        index.reconcile(&discover_images(folder));
        index
    }

    fn open_with(
        folder: &Path,
        details_path: Option<PathBuf>,
        models: IndexModels,
        read_only: bool,
    ) -> (Self, OpenReport) {
        let mut index = Self::empty(folder.to_path_buf(), details_path, models);
        index.read_only = read_only;
        let mut report = OpenReport { folder: folder.display().to_string(), ..Default::default() };
        if let Some(path) = &index.details_path {
            index.details = ImageFiles::load(path);
        }
        if index.details.failed_with != models.image {
            index.details.failed.clear();
            index.details.failed_with = models.image;
        }

        let path = vectors_path(folder);
        let data = match vectors::read(&path) {
            Contents::Usable(data) => data,
            Contents::Missing => return (index, report),
            Contents::Refused(message) => {
                report.refused = Some(message);
                return (index, report);
            }
            Contents::Unusable(reason) => {
                let kept_as = if read_only { Ok(String::new()) } else { vectors::set_aside(&path) };
                match kept_as {
                    Ok(name) => report.set_aside = Some(SetAside { reason, kept_as: name }),
                    Err(e) => report.refused = Some(format!("{reason}, and it can't be moved aside: {e}")),
                }
                return (index, report);
            }
        };
        let rows = vectors::scan(&data);
        let image_bytes = models.dimension as usize * 4;
        for (key, range) in rows.latest {
            match key.kind {
                VectorKind::Image if key.signature == models.image && range.len() == image_bytes => {
                    index.images_on_file.insert(key.hash);
                    index.stored.images.insert(key.hash, range);
                }
                VectorKind::Caption
                    if Some(key.signature) == models.text
                        && range.len() == models.text_dimension as usize * 4 =>
                {
                    index.captions_on_file.insert(key.hash);
                    index.stored.captions.insert(key.hash, range);
                }
                _ => report.other_model_rows += 1,
            }
        }
        index.superseded_rows = rows.superseded;
        report.rows_loaded = rows.report.rows;
        report.unknown_rows = rows.report.unknown_rows;
        report.gaps = rows.report.gaps;
        if let Some(torn) = rows.report.torn_from {
            report.truncated_bytes = data.len() as u64 - torn;
            if !read_only {
                if let Ok(f) = OpenOptions::new().write(true).open(&path) {
                    let _ = f.set_len(torn);
                    let _ = f.sync_all();
                }
            }
        }
        index.stored.data = data;
        (index, report)
    }

    /// Append one row to the in-memory lists (not the file). A live row with
    /// the same key is replaced.
    fn push_row(&mut self, rel: &str, hash: ContentHash, vector: &[f32]) -> u32 {
        self.remove_live(rel);
        let row = self.keys.len() as u32;
        self.matrix.extend_from_slice(vector);
        self.keys.push(rel.to_string());
        self.hashes.push(hash);
        self.alive.push(true);
        self.by_key.insert(rel.to_string(), row);
        row
    }

    fn remove_live(&mut self, rel: &str) {
        if let Some(old) = self.by_key.remove(rel) {
            self.alive[old as usize] = false;
            self.text_of.remove(&old);
        }
    }

    /// Number of live (searchable) rows.
    pub fn len(&self) -> usize {
        self.by_key.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_key.is_empty()
    }

    pub fn failed_count(&self) -> usize {
        self.details.failed.len()
    }

    /// Relative key of a row.
    pub fn key(&self, row: u32) -> &str {
        &self.keys[row as usize]
    }

    /// Absolute path of a row, with the OS's own separators: search results
    /// carry it to the frontend, where the user sees and copies it. The key
    /// keeps `/`, and the folder may arrive from the frontend with `/` too.
    pub fn full_path(&self, row: u32) -> PathBuf {
        crate::fs::native_separators(self.folder_path.join(&self.keys[row as usize]))
    }

    fn row(&self, r: u32) -> &[f32] {
        let d = self.models.dimension as usize;
        &self.matrix[r as usize * d..(r as usize + 1) * d]
    }

    /// CLIP similarity of a live row to an (L2-normalised) query vector.
    pub fn clip_score(&self, row: u32, query: &[f32]) -> f32 {
        dot(query, self.row(row))
    }

    // ── Caption rows (hybrid retrieval) ───────────────────────────────────

    /// Length of this index's caption vectors (the memory model's dimension).
    pub fn text_dim(&self) -> usize {
        (self.models.text_dimension as usize).max(1)
    }

    fn text_row(&self, slot: u32) -> &[f32] {
        let dim = self.text_dim();
        &self.text_matrix[slot as usize * dim..(slot as usize + 1) * dim]
    }

    /// Attach (or replace) the caption vector of an image row in memory.
    fn set_text_row(&mut self, row: u32, hash: ContentHash, vector: &[f32]) {
        let slot = (self.text_matrix.len() / self.text_dim()) as u32;
        self.text_matrix.extend_from_slice(vector);
        self.text_of.insert(row, TextRow { slot, hash });
    }

    /// A caption vector already held, from the file or another image with
    /// the same caption.
    fn known_caption(&self, hash: &ContentHash) -> Option<Vec<f32>> {
        if let Some(range) = self.stored.captions.get(hash) {
            return Some(floats(&self.stored.data[range.clone()]));
        }
        let slot = self.text_of.values().find(|t| t.hash == *hash)?.slot;
        Some(self.text_row(slot).to_vec())
    }

    /// Give a live row the vector of its current caption when one is on
    /// file; drop a vector that belongs to an earlier caption.
    fn attach_caption(&mut self, rel: &str) {
        let Some(&row) = self.by_key.get(rel) else { return };
        let wanted = self.details.files.get(rel).and_then(|f| f.caption).map(|c| c.hash);
        if self.text_of.get(&row).map(|t| t.hash) == wanted {
            return;
        }
        self.text_of.remove(&row);
        let Some(hash) = wanted.filter(|h| self.captions_on_file.contains(h)) else { return };
        if let Some(vector) = self.known_caption(&hash) {
            self.set_text_row(row, hash, &vector);
        }
    }

    /// Live rows that carry a caption vector.
    pub fn text_rows(&self) -> usize {
        self.text_of.len()
    }

    /// Every live row with its absolute path and the hash of the caption its
    /// vector was built from (`None` = no caption vector yet). The text pass
    /// reads each sidecar and embeds only when the hash differs.
    pub fn text_candidates(&self) -> Vec<(u32, PathBuf, Option<ContentHash>)> {
        self.by_key
            .values()
            .map(|&r| (r, self.full_path(r), self.text_of.get(&r).map(|t| t.hash)))
            .collect()
    }

    /// Append caption vectors for live image rows (one write, one fsync) and
    /// attach them in memory. Returns bytes appended.
    pub fn append_text_batch(&mut self, rows: &[(u32, ContentHash, Vec<f32>)]) -> Result<u64, String> {
        if rows.is_empty() {
            return Ok(0);
        }
        let signature = self.models.text.ok_or("the caption model was not available when this folder was opened")?;
        let mut bytes = Vec::new();
        let mut written = HashSet::new();
        let text_dim = self.text_dim();
        for (_, hash, vector) in rows {
            if vector.len() == text_dim && !self.captions_on_file.contains(hash) && written.insert(*hash) {
                let key = VectorKey { kind: VectorKind::Caption, hash: *hash, signature };
                bytes.extend_from_slice(&vectors::encode_row(&key, vector));
            }
        }
        self.write_rows(&bytes)?;
        self.captions_on_file.extend(written);
        for (row, hash, vector) in rows {
            if self.alive[*row as usize] && vector.len() == text_dim {
                self.set_text_row(*row, *hash, vector);
            }
        }
        Ok(bytes.len() as u64)
    }

    /// Top-k rows by description similarity among the filtered rows that
    /// carry a text vector.
    pub fn search_text(&self, query: &[f32], filter: &RowFilter, top_k: usize) -> Vec<(u32, f32)> {
        let mut top = TopK::new(top_k);
        for r in self.filtered_rows(filter) {
            if let Some(t) = self.text_of.get(&r) {
                top.offer(dot(query, self.text_row(t.slot)), r);
            }
        }
        top.into_sorted()
    }

    /// Description ranking with the `media_not` penalty, the mirror of
    /// [`MediaIndex::search_with_negative`] over the rows that carry a
    /// description vector. Returns `(row, adjusted, pos, neg)`.
    pub fn search_text_with_negative(
        &self,
        query: &[f32],
        negatives: &[Vec<f32>],
        weight: f32,
        filter: &RowFilter,
        top_k: usize,
    ) -> Vec<(u32, f32, f32, f32)> {
        let scored: Vec<(u32, f32, f32)> = self
            .filtered_rows(filter)
            .into_iter()
            .filter_map(|r| {
                let t = self.text_of.get(&r)?;
                let v = self.text_row(t.slot);
                Some((r, dot(query, v), max_similarity(negatives, v)))
            })
            .collect();
        penalised_top_k(scored, weight, top_k)
    }

    /// Match the images on disk to the stored vectors BY CONTENT. An image
    /// whose size and time are unchanged keeps the hash remembered for it;
    /// any other is read once and hashed. Every image whose content has a
    /// vector becomes searchable, whatever its name or file time; the rest
    /// are returned as pending. Remembers the result in the local details.
    pub fn reconcile(&mut self, walk: &[DiscoveredImage]) -> Reconciled {
        use rayon::prelude::*;
        let known = &self.details.files;
        let inspected: Vec<_> = walk.par_iter().map(|img| inspect(img, known.get(&img.rel))).collect();

        let mut out = Reconciled::default();
        let before = std::mem::take(&mut self.details.files);
        let mut read_now: HashSet<&str> = HashSet::new();
        for (img, result) in walk.iter().zip(inspected) {
            match result {
                Ok((file, was_read)) => {
                    if was_read {
                        read_now.insert(&img.rel);
                    }
                    self.details.files.insert(img.rel.clone(), file);
                }
                Err(e) => {
                    log::warn!("[CLIP] can't read {}: {e}", img.path.display());
                    out.unreadable.push(img.rel.clone());
                }
            }
        }

        let gone: Vec<String> = self
            .by_key
            .iter()
            .filter(|(rel, &r)| self.details.files.get(*rel).map(|f| f.image.hash) != Some(self.hashes[r as usize]))
            .map(|(rel, _)| rel.clone())
            .collect();
        // Rows keep their place in the matrix, so a renamed image is still
        // found here by its content.
        let row_of_hash: HashMap<ContentHash, u32> =
            self.by_key.values().map(|&r| (self.hashes[r as usize], r)).collect();
        for rel in gone {
            self.remove_live(&rel);
        }

        for img in walk {
            let Some(hash) = self.details.files.get(&img.rel).map(|f| f.image.hash) else { continue };
            if !self.by_key.contains_key(&img.rel) {
                let vector = match (self.stored.images.get(&hash), row_of_hash.get(&hash)) {
                    (Some(range), _) => Some(floats(&self.stored.data[range.clone()])),
                    (None, Some(&r)) => Some(self.row(r).to_vec()),
                    (None, None) => None,
                };
                let Some(vector) = vector else {
                    let failed = self.details.failed.get(&img.rel);
                    if !failed.is_some_and(|f| f.hash == hash && f.attempts >= FAILED_MAX_ATTEMPTS) {
                        out.pending.push(DiscoveredImage { hash, ..img.clone() });
                    }
                    continue;
                };
                self.push_row(&img.rel, hash, &vector);
                out.recognised += read_now.contains(img.rel.as_str()) as usize;
            }
            self.attach_caption(&img.rel);
        }

        let files = &self.details.files;
        let failed_before = self.details.failed.len();
        self.details.failed.retain(|rel, f| files.get(rel).is_some_and(|now| now.image.hash == f.hash));
        if before != self.details.files || failed_before != self.details.failed.len() {
            self.save_details();
        }
        self.release_stored(&out.pending);
        out
    }

    /// Free the file bytes, keeping only the caption vectors of images that
    /// still wait for the model.
    fn release_stored(&mut self, pending: &[DiscoveredImage]) {
        let mut kept = Stored::default();
        for img in pending {
            let Some(hash) = self.details.files.get(&img.rel).and_then(|f| f.caption).map(|c| c.hash) else { continue };
            if let (Some(range), false) = (self.stored.captions.get(&hash), kept.captions.contains_key(&hash)) {
                let start = kept.data.len();
                kept.data.extend_from_slice(&self.stored.data[range.clone()]);
                kept.captions.insert(hash, start..kept.data.len());
            }
        }
        self.stored = kept;
    }

    /// The details are a cache: failing to save them costs a re-read later.
    fn save_details(&self) {
        if let (Some(path), false) = (&self.details_path, self.read_only) {
            if let Err(e) = self.details.save(path) {
                log::warn!("[CLIP] file details not saved: {e}");
            }
        }
    }

    fn write_rows(&self, rows: &[u8]) -> Result<(), String> {
        if self.read_only {
            return Err("this index was opened read-only".into());
        }
        if rows.is_empty() {
            return Ok(());
        }
        vectors::append(&vectors_path(&self.folder_path), rows)
    }

    /// Append a batch of vectors to `image_vectors.bin` (one write, one
    /// fsync) and to the in-memory index, and remember the failures. Returns
    /// bytes appended.
    pub fn append_batch(
        &mut self,
        vectors: &[(DiscoveredImage, Vec<f32>)],
        failures: &[(DiscoveredImage, String)],
    ) -> Result<u64, String> {
        let mut bytes = Vec::new();
        let mut written = HashSet::new();
        for (img, vector) in vectors {
            if !self.images_on_file.contains(&img.hash) && written.insert(img.hash) {
                let key = VectorKey { kind: VectorKind::Image, hash: img.hash, signature: self.models.image };
                bytes.extend_from_slice(&vectors::encode_row(&key, vector));
            }
        }
        self.write_rows(&bytes)?;
        self.images_on_file.extend(written);
        let mut failed_changed = !failures.is_empty();
        for (img, vector) in vectors {
            self.push_row(&img.rel, img.hash, vector);
            self.attach_caption(&img.rel);
            failed_changed |= self.details.failed.remove(&img.rel).is_some();
        }
        for (img, reason) in failures {
            let attempts = self.details.failed.get(&img.rel).map_or(0, |f| f.attempts).saturating_add(1);
            self.details
                .failed
                .insert(img.rel.clone(), FailedImage { hash: img.hash, attempts, reason: reason.clone() });
        }
        if failed_changed {
            self.save_details();
        }
        Ok(bytes.len() as u64)
    }

    /// Take the vectors a retired `.clip_index.bin` holds for `pending`
    /// images, so nobody re-indexes after the format change, then remove it.
    /// `None` when the folder has no such file. Its rows are trusted the way
    /// the old code did: same path, size and modified time.
    pub fn carry_over(&mut self, pending: &mut Vec<DiscoveredImage>) -> Result<Option<CarryOver>, String> {
        let path = legacy::index_path(&self.folder_path);
        if crate::fs::entry_kind(&path) != crate::fs::EntryKind::File {
            return Ok(None);
        }
        let data = std::fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
        let mut carried = CarryOver::default();
        let usable = legacy::IndexHeader::decode(&data)
            .is_ok_and(|h| h.dim == self.models.dimension && h.model_signature == self.models.image);
        if usable {
            let mut images: HashMap<&str, ((u64, i64), &[u8])> = HashMap::new();
            let mut captions: HashMap<&str, ([u8; 16], &[u8])> = HashMap::new();
            legacy::scan_rows(&data, legacy::HEADER_SIZE, |row| match row {
                legacy::RowRef::Vector { rel, size, mtime, vector } => {
                    images.insert(rel, ((size, mtime), vector));
                }
                legacy::RowRef::TextVec { rel, sidecar_hash, vector, .. } => {
                    captions.insert(rel, (sidecar_hash, vector));
                }
                legacy::RowRef::Failed { .. } => {}
            });

            let width = self.models.dimension as usize * 4;
            let mut found: Vec<(DiscoveredImage, Vec<f32>)> = Vec::new();
            let mut rest: Vec<DiscoveredImage> = Vec::new();
            for img in pending.iter() {
                match images.get(img.rel.as_str()) {
                    Some((stamp, vector))
                        if vector.len() == width
                            && crate::fs::stored_path::same_file_stamp(*stamp, (img.size, img.mtime)) =>
                    {
                        found.push((img.clone(), floats(vector)));
                    }
                    _ => rest.push(img.clone()),
                }
            }
            self.append_batch(&found, &[])?;
            carried.images = found.len();
            *pending = rest;

            // The old file's captions were made by the default model and
            // carry no signature, so they are only carried over for it.
            if self.models.text.is_some() && self.text_dim() == TEXT_DIM {
                let mut rows = Vec::new();
                for (row, image, attached) in self.text_candidates() {
                    let Some((old_hash, vector)) = captions.get(self.key(row)) else { continue };
                    if attached.is_some() || vector.len() != TEXT_DIM * 4 {
                        continue;
                    }
                    // The old file hashed the whole sidecar, not its text.
                    let sidecar = super::format::sidecar_read_path(&image).and_then(|p| std::fs::read(p).ok());
                    let Some(sidecar) = sidecar.filter(|bytes| content_hash(bytes) == *old_hash) else { continue };
                    if let Some((hash, _)) = caption_of(&sidecar) {
                        rows.push((row, hash, floats(vector)));
                    }
                }
                self.append_text_batch(&rows)?;
                carried.captions = rows.len();
            }
        }
        std::fs::remove_file(&path).map_err(|e| format!("remove {}: {e}", path.display()))?;
        Ok(Some(carried))
    }

    /// Contents present in the folder, as image and caption hashes.
    fn wanted(&self) -> (HashSet<ContentHash>, HashSet<ContentHash>) {
        let files = || self.details.files.values();
        (files().map(|f| f.image.hash).collect(), files().filter_map(|f| f.caption).map(|c| c.hash).collect())
    }

    /// Rows in the file no image or caption in the folder uses. Rows of
    /// other models are not counted: they may be the author's.
    pub fn unused_rows(&self) -> u64 {
        let (images, captions) = self.wanted();
        self.superseded_rows
            + self.images_on_file.difference(&images).count() as u64
            + self.captions_on_file.difference(&captions).count() as u64
    }

    /// Unused rows past `max(256, live / 4)` ⇒ rewrite the file.
    pub fn needs_compaction(&self) -> bool {
        self.unused_rows() > (self.by_key.len() as u64 / 4).max(256)
    }

    /// Rewrite the file without its unused rows (temp file, fsync, rename).
    pub fn compact(&mut self) -> Result<CompactReport, String> {
        if self.read_only {
            return Err("this index was opened read-only".into());
        }
        let path = vectors_path(&self.folder_path);
        let Contents::Usable(data) = vectors::read(&path) else {
            return Err(format!("{} can't be read", path.display()));
        };
        let rows = vectors::scan(&data);
        let (images, captions) = self.wanted();
        let (image_signature, text_signature) = (self.models.image, self.models.text);
        let keep = |key: &VectorKey| match key.kind {
            VectorKind::Image => key.signature != image_signature || images.contains(&key.hash),
            VectorKind::Caption => Some(key.signature) != text_signature || captions.contains(&key.hash),
        };
        let rows_after = rows.latest.keys().filter(|k| keep(k)).count() as u64;
        let out = vectors::compacted(&data, &rows, keep);
        crate::fs::write_atomic(&path, &out).map_err(|e| format!("rewrite {}: {e}", path.display()))?;
        self.images_on_file.retain(|h| images.contains(h));
        self.captions_on_file.retain(|h| captions.contains(h));
        self.superseded_rows = 0;
        Ok(CompactReport { rows_before: rows.report.rows, rows_after, bytes: out.len() as u64 })
    }

    /// Rows the filter admits, in row order (dedup across prefixes).
    fn filtered_rows(&self, filter: &RowFilter) -> Vec<u32> {
        match filter {
            RowFilter::All => (0..self.keys.len() as u32).filter(|&r| self.alive[r as usize]).collect(),
            RowFilter::Prefixes(prefixes) => {
                if prefixes.iter().any(|p| p.is_empty()) {
                    return self.filtered_rows(&RowFilter::All);
                }
                let mut rows: Vec<u32> = Vec::new();
                for p in prefixes {
                    rows.extend(self.by_key.range(p.clone()..).take_while(|(k, _)| k.starts_with(p.as_str())).map(|(_, &r)| r));
                }
                rows.sort_unstable();
                rows.dedup();
                rows
            }
        }
    }

    /// Top-k rows by dot product with `query` among the filtered rows.
    pub fn search(&self, query: &[f32], filter: &RowFilter, top_k: usize) -> Vec<(u32, f32)> {
        let mut top = TopK::new(top_k);
        for r in self.filtered_rows(filter) {
            top.offer(dot(query, self.row(r)), r);
        }
        top.into_sorted()
    }

    /// Top-k by `pos − weight · neg`, where `neg` is the row's highest
    /// similarity to any `media_not` term ([`negative_penalty`]). Returns
    /// `(row, adjusted, pos, neg)`.
    pub fn search_with_negative(
        &self,
        query: &[f32],
        negatives: &[Vec<f32>],
        weight: f32,
        filter: &RowFilter,
        top_k: usize,
    ) -> Vec<(u32, f32, f32, f32)> {
        let scored: Vec<(u32, f32, f32)> = self
            .filtered_rows(filter)
            .into_iter()
            .map(|r| (r, dot(query, self.row(r)), max_similarity(negatives, self.row(r))))
            .collect();
        penalised_top_k(scored, weight, top_k)
    }

    /// Highest CLIP similarity of a row to any of `negatives` (0 when none).
    pub fn clip_negative_score(&self, row: u32, negatives: &[Vec<f32>]) -> f32 {
        max_similarity(negatives, self.row(row))
    }

    /// Resolve an absolute folder prefix against this index root:
    /// `None` = the prefix does not touch this index, `Some("")` = whole
    /// index, `Some("outfit/casual/")` = that subtree.
    ///
    /// A prefix ABOVE the root does not pull this index in (2026-10-11): each
    /// index is one owner (a story or a character), and a story-owned cast
    /// member's index sits under its story's root — the story scope must not
    /// reach it. Name the character's own folder (or a folder inside it).
    pub fn prefix_for(&self, absolute_prefix: &str) -> Option<String> {
        let root = normalize_path(&self.folder_path.display().to_string());
        let p = normalize_path(absolute_prefix);
        if p == root {
            return Some(String::new());
        }
        if let Some(rest) = p.strip_prefix(&format!("{root}/")) {
            return Some(format!("{rest}/"));
        }
        None
    }
}

/// `\` → `/`, trailing slashes stripped.
fn normalize_path(p: &str) -> String {
    let s = p.replace('\\', "/");
    s.trim_end_matches('/').to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct CompactReport {
    pub rows_before: u64,
    pub rows_after: u64,
    pub bytes: u64,
}

// ---------------------------------------------------------------------------
// Streaming build
// ---------------------------------------------------------------------------

/// Tuning for a streaming build. Measured 2026-10-03 (12 MP JPEGs, M1 Ultra,
/// CPU): inference ≈ 360 ms/image alone, 247 ms/image at batch 16; decode +
/// resize ≈ 110 ms; so two preprocessing threads stay ahead of inference
/// and peak RAM is ≈ 2 batches of tensors + 2 decoded photos.
#[derive(Debug, Clone)]
pub struct BuildOptions {
    pub batch: usize,
    pub preprocess_threads: usize,
    pub cancel: Arc<AtomicBool>,
}

impl Default for BuildOptions {
    fn default() -> Self {
        Self { batch: 16, preprocess_threads: 2, cancel: Arc::new(AtomicBool::new(false)) }
    }
}

/// Progress after each batch lands on disk.
#[derive(Debug, Clone)]
pub struct BatchEvent {
    pub done: usize,
    pub total: usize,
    pub failed: usize,
    pub current_file: String,
    pub bytes_appended: u64,
    /// Files that failed for the FIRST time in this batch, `(rel, reason)`.
    /// A retry of an already-listed failure is not news, so it isn't here:
    /// the caller warns once per file, on the attempt, never on later runs.
    pub new_failures: Vec<(String, String)>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct BuildReport {
    pub embedded: usize,
    pub failed: usize,
    pub cancelled: bool,
    pub bytes_appended: u64,
    pub batches: u64,
}

/// Embed `pending` into `index`, batch by batch. The index's write lock is
/// held only while a batch is appended, so searches on the live rows keep
/// working throughout. `sink` sees one event per batch.
pub fn build_pending(
    index: &Arc<RwLock<MediaIndex>>,
    clip: &ClipModel,
    pending: Vec<DiscoveredImage>,
    opts: &BuildOptions,
    mut sink: impl FnMut(&BatchEvent),
) -> Result<BuildReport, String> {
    let total = pending.len();
    let mut report = BuildReport::default();
    if total == 0 {
        return Ok(report);
    }
    let batch = opts.batch.max(1);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(opts.preprocess_threads.max(1))
        .build()
        .map_err(|e| format!("preprocessing pool: {e}"))?;
    let (tx, rx) = std::sync::mpsc::sync_channel::<(DiscoveredImage, Result<Vec<f32>, String>)>(batch * 2);
    let cancel = opts.cancel.clone();
    let producer_pending = pending;
    pool.spawn(move || {
        use rayon::prelude::*;
        producer_pending.into_par_iter().for_each(|img| {
            if cancel.load(Ordering::Relaxed) {
                return;
            }
            let result = super::clip::preprocess_image(&img.path);
            // A closed receiver means the consumer stopped; nothing to do.
            let _ = tx.send((img, result));
        });
    });

    let mut done = 0usize;
    let mut buffered: Vec<(DiscoveredImage, Vec<f32>)> = Vec::with_capacity(batch);
    let mut failures: Vec<(DiscoveredImage, String)> = Vec::new();
    let mut finished = false;
    while !finished {
        // Fill one batch (or drain what is left).
        while buffered.len() < batch {
            match rx.recv() {
                Ok((img, Ok(tensor))) => buffered.push((img, tensor)),
                Ok((img, Err(reason))) => failures.push((img, reason)),
                Err(_) => {
                    finished = true;
                    break;
                }
            }
            if buffered.len() + failures.len() + done >= total {
                finished = true;
                break;
            }
        }
        if opts.cancel.load(Ordering::Relaxed) {
            report.cancelled = true;
            break;
        }
        if buffered.is_empty() && failures.is_empty() {
            continue;
        }
        let imgs: Vec<DiscoveredImage> = buffered.iter().map(|(i, _)| i.clone()).collect();
        let tensors: Vec<Vec<f32>> = buffered.drain(..).map(|(_, t)| t).collect();
        // One image per visual call. The SigLIP2 export accepts a `[B, …]`
        // batch but mixes the images of a batch into each other's output
        // (measured 2026-11-15, `media_scale -- batchcheck`: cosine to the
        // one-image embedding as low as 0.56 at B = 16, 0.80 at B = 2), so
        // the batch here is only the append + fsync unit.
        let embeddings: Vec<Vec<f32>> =
            tensors.into_iter().map(|t| clip.encode_preprocessed(t)).collect::<Result<_, _>>()?;
        let vectors: Vec<(DiscoveredImage, Vec<f32>)> = imgs.into_iter().zip(embeddings).collect();
        let current = vectors.last().or_else(|| None).map(|(i, _)| i.rel.clone())
            .or_else(|| failures.last().map(|(i, _)| i.rel.clone()))
            .unwrap_or_default();
        let new_failures: Vec<(String, String)>;
        let bytes = {
            let mut guard = index.write().map_err(|_| "index lock poisoned".to_string())?;
            new_failures = failures
                .iter()
                .filter(|(img, _)| !guard.details.failed.contains_key(&img.rel))
                .map(|(img, reason)| (img.rel.clone(), reason.clone()))
                .collect();
            guard.append_batch(&vectors, &failures)?
        };
        done += vectors.len() + failures.len();
        report.embedded += vectors.len();
        report.failed += failures.len();
        report.bytes_appended += bytes;
        report.batches += 1;
        failures.clear();
        sink(&BatchEvent { done, total, failed: report.failed, current_file: current, bytes_appended: bytes, new_failures });
        if done >= total {
            break;
        }
    }
    Ok(report)
}

// ---------------------------------------------------------------------------
// Hybrid retrieval: description text rows + rank fusion
// ---------------------------------------------------------------------------

/// Reciprocal-rank-fusion constant (Cormack et al.): `score = Σ 1/(k + rank)`.
pub const RRF_K: f32 = 60.0;
/// Candidates taken from each ranking before fusion.
pub const HYBRID_POOL: usize = 30;

/// The CLIP text query, optionally wrapped in the SigLIP-style template
/// (`a photo of …`) — an A/B arm, never assumed. Queries that already read
/// like a caption ("a …", "an …", "the …", "photo …") are left alone.
pub fn clip_query_text(query: &str, template: bool) -> String {
    let q = query.trim();
    if !template {
        return q.to_string();
    }
    let lower = q.to_lowercase();
    if ["a ", "an ", "the ", "photo"].iter().any(|p| lower.starts_with(p)) {
        return q.to_string();
    }
    format!("a photo of {q}")
}

/// How much the description ranking counts against the image ranking in
/// the hybrid fusion (`score = 1/(k+rank_clip) + TEXT_RRF_WEIGHT/(k+rank_desc)`).
///
/// Measured 2026-10-17/18 on the owner's labelled sets (precision@7):
/// test_trainer, 4 queries — equal weight 0.536, ×3 0.714, ×5 0.750,
/// description-only 0.714; sarah_grocery + story, 10 queries — equal 0.314,
/// ×2–×5 0.357, description-only 0.314. The image side is wrong on most
/// non-visual queries, so it only gets a say when it agrees strongly; it
/// still wins purely visual ones ("shot from behind", "man, wearing
/// sunglasses").
pub const TEXT_RRF_WEIGHT: f32 = 5.0;

/// Reciprocal rank fusion of several rankings (each a list of ids, best
/// first), equal weights. Returns `(id, fused score)` best first; an id
/// missing from a ranking simply contributes nothing from it.
pub fn rrf_fuse<T: Copy + Eq + std::hash::Hash + Ord>(rankings: &[&[T]], k: f32) -> Vec<(T, f32)> {
    let weighted: Vec<(&[T], f32)> = rankings.iter().map(|r| (*r, 1.0)).collect();
    rrf_fuse_weighted(&weighted, k)
}

/// [`rrf_fuse`] with a weight per ranking: `Σ weight / (k + rank + 1)`.
pub fn rrf_fuse_weighted<T: Copy + Eq + std::hash::Hash + Ord>(rankings: &[(&[T], f32)], k: f32) -> Vec<(T, f32)> {
    let mut score: HashMap<T, f32> = HashMap::new();
    for (ranking, weight) in rankings {
        for (rank, id) in ranking.iter().enumerate() {
            *score.entry(*id).or_insert(0.0) += weight / (k + rank as f32 + 1.0);
        }
    }
    let mut out: Vec<(T, f32)> = score.into_iter().collect();
    out.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    out
}

/// Turn per-index candidate lists (each index contributes its own top
/// [`HYBRID_POOL`]) into the two GLOBAL rankings the fusion uses: sorted by
/// score across all indices, deduplicated by path, and cut to `pool`.
///
/// The cut is what keeps a small index honest: a folder with 2 photos
/// always places both in its own top 30 of both searches, and without the
/// global cut those photos appear in BOTH fused lists — which reciprocal
/// rank fusion rewards over a first place in one list (2026-10-04: test
/// patterns from a 2-photo folder outranked the right photos for "woman
/// looking away from camera").
pub fn global_rankings(
    mut clip: Vec<(String, f32)>,
    mut text: Vec<(String, f32)>,
    pool: usize,
) -> (Vec<String>, Vec<String>) {
    let rank = |list: &mut Vec<(String, f32)>| -> Vec<String> {
        list.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let mut seen = std::collections::HashSet::new();
        list.iter()
            .filter(|(p, _)| seen.insert(p.clone()))
            .take(pool)
            .map(|(p, _)| p.clone())
            .collect()
    };
    (rank(&mut clip), rank(&mut text))
}

/// The part of a sidecar that is embedded: the description paragraph (the
/// first section of the description-first format), capped so the 512-token
/// BGE window is never exceeded.
pub fn description_for_embedding(sidecar: &str) -> String {
    let parsed = super::format::parse_sidecar(sidecar);
    let first = parsed.description.split("\n\n").next().unwrap_or("").trim();
    let text = if first.is_empty() { parsed.description.trim() } else { first };
    text.chars().take(1500).collect()
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct TextBuildReport {
    pub embedded: usize,
    pub unchanged: usize,
    pub without_sidecar: usize,
    pub failed: usize,
    pub bytes_appended: u64,
    pub cancelled: bool,
}

/// Embed the captions of live image rows that have no vector for their
/// current text, in batches appended + synced like image batches. Reads one
/// sidecar per live row; runs in the background index pass.
pub fn build_text_rows(
    index: &Arc<RwLock<MediaIndex>>,
    embed: &mut dyn FnMut(&str) -> Result<Vec<f32>, String>,
    cancel: &AtomicBool,
    batch: usize,
) -> Result<TextBuildReport, String> {
    let (candidates, text_dim) = {
        let guard = index.read().map_err(|_| "index lock poisoned".to_string())?;
        (guard.text_candidates(), guard.text_dim())
    };
    let mut report = TextBuildReport::default();
    let mut pending: Vec<(u32, ContentHash, Vec<f32>)> = Vec::new();
    let batch = batch.max(1);
    for (row, path, stored) in candidates {
        if cancel.load(Ordering::Relaxed) {
            report.cancelled = true;
            break;
        }
        let Some(sidecar) = super::format::sidecar_read_path(&path) else {
            report.without_sidecar += 1;
            continue;
        };
        let Ok(bytes) = std::fs::read(&sidecar) else {
            report.without_sidecar += 1;
            continue;
        };
        let Some((hash, text)) = caption_of(&bytes) else {
            report.without_sidecar += 1;
            continue;
        };
        if stored == Some(hash) {
            report.unchanged += 1;
            continue;
        }
        match embed(&text) {
            Ok(v) if v.len() == text_dim => pending.push((row, hash, v)),
            Ok(_) => report.failed += 1,
            Err(e) => {
                log::warn!("text embedding failed for {}: {e}", path.display());
                report.failed += 1;
            }
        }
        if pending.len() >= batch {
            let mut guard = index.write().map_err(|_| "index lock poisoned".to_string())?;
            report.bytes_appended += guard.append_text_batch(&pending)?;
            report.embedded += pending.len();
            pending.clear();
        }
    }
    if !pending.is_empty() {
        let mut guard = index.write().map_err(|_| "index lock poisoned".to_string())?;
        report.bytes_appended += guard.append_text_batch(&pending)?;
        report.embedded += pending.len();
    }
    Ok(report)
}

// ---------------------------------------------------------------------------
// Index set (merged, folder-scoped search)
// ---------------------------------------------------------------------------

/// Collection of indices for merged cross-folder search.
#[derive(Default)]
pub struct MediaIndexSet {
    indices: HashMap<String, Arc<RwLock<MediaIndex>>>,
}

/// The rows of `index` a search scoped to `folder_prefixes` scores: every
/// row when the prefixes are empty, `None` when none of them lies inside
/// this index (skip it).
fn row_filter(index: &MediaIndex, folder_prefixes: &[String]) -> Option<RowFilter> {
    if folder_prefixes.is_empty() {
        return Some(RowFilter::All);
    }
    let rels: Vec<String> = folder_prefixes.iter().filter_map(|p| index.prefix_for(p)).collect();
    (!rels.is_empty()).then_some(RowFilter::Prefixes(rels))
}

impl MediaIndexSet {
    pub fn new() -> Self {
        Self::default()
    }

    /// Insert (or replace) the index for its folder.
    pub fn insert(&mut self, index: Arc<RwLock<MediaIndex>>) {
        let key = index.read().map(|i| i.folder_path.display().to_string()).unwrap_or_default();
        self.indices.insert(key, index);
    }

    pub fn get(&self, folder: &Path) -> Option<Arc<RwLock<MediaIndex>>> {
        self.indices.get(&folder.display().to_string()).cloned()
    }

    pub fn clear(&mut self) {
        self.indices.clear();
    }

    /// Every loaded index with its folder key.
    pub fn entries(&self) -> Vec<(String, Arc<RwLock<MediaIndex>>)> {
        self.indices.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
    }

    /// Search every index whose root the prefixes touch (all of them when
    /// `folder_prefixes` is empty), merge, dedupe by path, truncate.
    ///
    /// CLIP-only unless `opts.hybrid` carries the query's description-text
    /// embedding: then CLIP's top [`HYBRID_POOL`] and the description
    /// ranking's top [`HYBRID_POOL`] (same folder scope) are fused by
    /// reciprocal rank before the cut to `top_k`. `media_not` terms penalise
    /// both rankings (`weight × max term similarity`, per side). `template`
    /// wraps the CLIP query as `a photo of …` ([`clip_query_text`]). With no
    /// hybrid and no template the results equal the CLIP-only search.
    pub fn search(
        &self,
        clip: &ClipModel,
        query: &str,
        top_k: usize,
        folder_prefixes: &[String],
        opts: &SearchOptions<'_>,
    ) -> Result<Vec<MediaSearchResult>, String> {
        let hybrid = opts.hybrid.as_ref();
        let query_embedding = clip.encode_text(&clip_query_text(query, opts.template))?;
        let clip_negatives: Vec<Vec<f32>> = opts
            .negative_terms
            .iter()
            .map(|t| clip.encode_text(t))
            .collect::<Result<_, _>>()?;
        let neg_embedding = (!clip_negatives.is_empty()).then_some(clip_negatives);
        let image_weight = opts.image_negative_weight;
        let pool = if hybrid.is_some() { top_k.max(HYBRID_POOL) } else { top_k };

        // One CLIP-scored hit per (index, row); text hits carry their CLIP
        // score too so the fused list reports CLIP similarity uniformly.
        let mut clip_hits: Vec<MediaSearchResult> = Vec::new();
        let mut text_hits: Vec<(String, f32)> = Vec::new(); // (path, text similarity)
        let mut by_path: HashMap<String, MediaSearchResult> = HashMap::new();
        for (folder_key, index) in &self.indices {
            let index = index.read().map_err(|_| "index lock poisoned".to_string())?;
            let Some(filter) = row_filter(&index, folder_prefixes) else { continue };
            let make = |r: u32, pos: f32, neg: Option<f32>| MediaSearchResult {
                filename: basename_of(index.key(r)),
                path: index.full_path(r).display().to_string(),
                folder: folder_key.clone(),
                similarity: match neg {
                    Some(n) => pos - negative_penalty(n, image_weight),
                    None => pos,
                },
                raw_similarity: pos,
                negative_similarity: neg,
                negative_penalty: neg.map(|n| negative_penalty(n, image_weight)),
                fused_score: None,
                clip_rank: None,
                text_rank: None,
                text_similarity: None,
                text_negative_similarity: None,
            };
            match &neg_embedding {
                Some(negs) => {
                    for (r, _adj, pos, n) in index.search_with_negative(&query_embedding, negs, image_weight, &filter, pool) {
                        clip_hits.push(make(r, pos, Some(n)));
                    }
                }
                None => {
                    for (r, s) in index.search(&query_embedding, &filter, pool) {
                        clip_hits.push(make(r, s, None));
                    }
                }
            }
            if let Some(h) = hybrid {
                // Description ranking, penalised by the same terms on the
                // description side; ranked by the adjusted score.
                let rows: Vec<(u32, f32, f32, Option<f32>)> = if h.negatives.is_empty() {
                    index.search_text(h.query, &filter, pool).into_iter().map(|(r, s)| (r, s, s, None)).collect()
                } else {
                    index
                        .search_text_with_negative(h.query, h.negatives, h.negative_weight, &filter, pool)
                        .into_iter()
                        .map(|(r, adj, pos, n)| (r, adj, pos, Some(n)))
                        .collect()
                };
                for (r, adj, text_pos, text_neg) in rows {
                    let pos = index.clip_score(r, &query_embedding);
                    let neg = neg_embedding.as_ref().map(|n| index.clip_negative_score(r, n));
                    let mut hit = make(r, pos, neg);
                    hit.text_similarity = Some(text_pos);
                    hit.text_negative_similarity = text_neg;
                    text_hits.push((hit.path.clone(), adj));
                    by_path.entry(hit.path.clone()).or_insert(hit);
                }
            }
        }
        for hit in &clip_hits {
            // A text hit already carries its description scores; keep those.
            by_path.entry(hit.path.clone()).or_insert_with(|| hit.clone());
        }

        let desc = |a: f32, b: f32| b.partial_cmp(&a).unwrap_or(std::cmp::Ordering::Equal);
        // CLIP ranking across indices, deduped by full path (keyed on path,
        // not filename, so two subfolder images with the same basename both
        // survive).
        clip_hits.sort_by(|a, b| desc(a.similarity, b.similarity));
        let mut seen = std::collections::HashSet::new();
        clip_hits.retain(|r| seen.insert(r.path.clone()));

        if hybrid.is_none() {
            clip_hits.truncate(top_k);
            return Ok(clip_hits);
        }

        let clip_scored: Vec<(String, f32)> = clip_hits.iter().map(|h| (h.path.clone(), h.similarity)).collect();
        let (clip_ranking, text_ranking) = global_rankings(clip_scored, text_hits.clone(), HYBRID_POOL);
        let clip_ranking: Vec<&str> = clip_ranking.iter().map(String::as_str).collect();
        let text_ranking: Vec<&str> = text_ranking.iter().map(String::as_str).collect();
        let text_weight = hybrid.map(|h| h.rrf_weight).unwrap_or(TEXT_RRF_WEIGHT);
        let fused = rrf_fuse_weighted(&[(&clip_ranking[..], 1.0), (&text_ranking[..], text_weight)], RRF_K);
        let mut out = Vec::with_capacity(top_k);
        for (path, score) in fused.into_iter().take(top_k) {
            let Some(mut hit) = by_path.remove(path) else { continue };
            hit.fused_score = Some(score);
            hit.clip_rank = clip_ranking.iter().position(|p| *p == path).map(|i| i as u32 + 1);
            hit.text_rank = text_ranking.iter().position(|p| *p == path).map(|i| i as u32 + 1);
            out.push(hit);
        }
        Ok(out)
    }

    /// DEV TOOLING — the union of the CLIP top-`pool` and the description
    /// top-`pool` inside `folder_prefixes`, each hit carrying its rank on
    /// both sides (absent = outside that side's pool). No `media_not`, no
    /// fusion. The Media Search Tester's label mode shows this pool so a
    /// human can mark the correct photos for a query (pooled relevance
    /// judgements: a photo neither side retrieves is never shown and counts
    /// as unjudged). Ordered by the better of the two ranks.
    pub fn label_pool(
        &self,
        clip: &ClipModel,
        query: &str,
        text_query: &[f32],
        folder_prefixes: &[String],
        pool: usize,
    ) -> Result<Vec<MediaSearchResult>, String> {
        let query_embedding = clip.encode_text(query)?;
        let mut clip_scored: Vec<(String, f32)> = Vec::new();
        let mut text_scored: Vec<(String, f32)> = Vec::new();
        let mut by_path: HashMap<String, MediaSearchResult> = HashMap::new();
        for (folder_key, index) in &self.indices {
            let index = index.read().map_err(|_| "index lock poisoned".to_string())?;
            let Some(filter) = row_filter(&index, folder_prefixes) else { continue };
            let make = |r: u32, pos: f32| MediaSearchResult {
                filename: basename_of(index.key(r)),
                path: index.full_path(r).display().to_string(),
                folder: folder_key.clone(),
                similarity: pos,
                raw_similarity: pos,
                negative_similarity: None,
                negative_penalty: None,
                fused_score: None,
                clip_rank: None,
                text_rank: None,
                text_similarity: None,
                text_negative_similarity: None,
            };
            for (r, s) in index.search(&query_embedding, &filter, pool) {
                let hit = make(r, s);
                clip_scored.push((hit.path.clone(), s));
                by_path.entry(hit.path.clone()).or_insert(hit);
            }
            for (r, s) in index.search_text(text_query, &filter, pool) {
                let hit = make(r, index.clip_score(r, &query_embedding));
                text_scored.push((hit.path.clone(), s));
                by_path.entry(hit.path.clone()).or_insert(hit).text_similarity = Some(s);
            }
        }
        let (clip_ranking, text_ranking) = global_rankings(clip_scored, text_scored, pool);
        for (i, path) in clip_ranking.iter().enumerate() {
            if let Some(hit) = by_path.get_mut(path) {
                hit.clip_rank = Some(i as u32 + 1);
            }
        }
        for (i, path) in text_ranking.iter().enumerate() {
            if let Some(hit) = by_path.get_mut(path) {
                hit.text_rank = Some(i as u32 + 1);
            }
        }
        let mut out: Vec<MediaSearchResult> = by_path
            .into_values()
            .filter(|h| h.clip_rank.is_some() || h.text_rank.is_some())
            .collect();
        out.sort_by(|a, b| {
            let best = |h: &MediaSearchResult| h.clip_rank.unwrap_or(u32::MAX).min(h.text_rank.unwrap_or(u32::MAX));
            best(a).cmp(&best(b)).then_with(|| a.path.cmp(&b.path))
        });
        Ok(out)
    }

    /// Live rows across all folders.
    pub fn total_entries(&self) -> usize {
        self.indices.values().map(|i| i.read().map(|i| i.len()).unwrap_or(0)).sum()
    }

    pub fn folder_count(&self) -> usize {
        self.indices.len()
    }
}

/// Index status information returned by the build commands.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaIndexStatus {
    pub folders_indexed: u32,
    /// Rows searchable right now (from disk + whatever has landed).
    pub total_images: u32,
    /// Photos still to embed when the command returned.
    pub new_images: u32,
    /// Whether a background build is running after this status was taken.
    #[serde(default)]
    pub build_running: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    const D: u32 = 4;
    const SIG: u64 = 0xA5;
    const TEXT_SIG: u64 = 0xB6;
    const MODELS: IndexModels =
        IndexModels { dimension: D, image: SIG, text: Some(TEXT_SIG), text_dimension: TEXT_DIM as u32 };

    /// An image that exists only in memory (search tests).
    fn img(rel: &str) -> DiscoveredImage {
        DiscoveredImage {
            rel: rel.to_string(),
            path: PathBuf::from(format!("/x/{rel}")),
            size: 1,
            mtime: 1,
            hash: content_hash(rel.as_bytes()),
        }
    }

    fn unit(seed: u32) -> Vec<f32> {
        let mut v: Vec<f32> = (0..D).map(|i| ((seed * 31 + i * 7) % 13) as f32 - 6.0).collect();
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
        v.iter_mut().for_each(|x| *x /= n);
        v
    }

    /// A content folder and its local details, on disk.
    struct Folder {
        dir: tempfile::TempDir,
    }

    impl Folder {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            std::fs::create_dir_all(dir.path().join("sarah")).unwrap();
            Self { dir }
        }
        fn root(&self) -> PathBuf {
            self.dir.path().join("sarah")
        }
        fn details(&self) -> PathBuf {
            self.dir.path().join("cache/sarah.json")
        }
        fn vectors(&self) -> PathBuf {
            vectors_path(&self.root())
        }
        fn write(&self, rel: &str, content: &str) {
            let path = self.root().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
        /// What a download or install does: same bytes, new file time.
        fn touch(&self, rel: &str, secs: u64) {
            let file = OpenOptions::new().write(true).open(self.root().join(rel)).unwrap();
            file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs)).unwrap();
        }
        fn open_as(&self, models: IndexModels) -> (MediaIndex, Reconciled, OpenReport) {
            let (mut index, report) = MediaIndex::open(&self.root(), Some(self.details()), models);
            let found = index.reconcile(&discover_images(&self.root()));
            (index, found, report)
        }
        fn open(&self) -> (MediaIndex, Reconciled, OpenReport) {
            self.open_as(MODELS)
        }
        /// Open and "run the models" on whatever still needs them. Returns
        /// the index and how many images and captions that was.
        fn index(&self) -> (MediaIndex, usize, usize) {
            let (index, found, _) = self.open();
            let shared = Arc::new(RwLock::new(index));
            let vectors: Vec<_> = found.pending.iter().map(|i| (i.clone(), unit(i.hash[0] as u32))).collect();
            shared.write().unwrap().append_batch(&vectors, &[]).unwrap();
            let mut embed = |text: &str| Ok(tvec(text.len() as u32));
            let text = build_text_rows(&shared, &mut embed, &AtomicBool::new(false), 2).unwrap();
            (Arc::try_unwrap(shared).unwrap().into_inner().unwrap(), vectors.len(), text.embedded)
        }
    }

    fn rels(images: &[DiscoveredImage]) -> Vec<&str> {
        images.iter().map(|i| i.rel.as_str()).collect()
    }

    #[test]
    fn a_shipped_folder_needs_no_model_on_another_machine() {
        let f = Folder::new();
        for name in ["a", "b", "outfit/01/c"] {
            f.write(&format!("{name}.jpg"), name);
            f.write(&format!("{name}.txt"), &format!("Photo {name}.\nSecond line.\n"));
        }
        let (author, images, captions) = f.index();
        assert_eq!((images, captions), (3, 3));
        let shipped = std::fs::read(f.vectors()).unwrap();
        let text = String::from_utf8_lossy(&shipped);
        assert!(!text.contains("a.jpg") && !text.contains("outfit"), "the shipped file names no path");

        // Another PC: no local details, new file times, Windows line endings.
        std::fs::remove_file(f.details()).unwrap();
        for (i, name) in ["a", "b", "outfit/01/c"].iter().enumerate() {
            f.write(&format!("{name}.txt"), &format!("Photo {name}.\r\nSecond line.\r\n"));
            f.touch(&format!("{name}.jpg"), 1_000_000 + i as u64);
        }
        let (player, found, _) = f.open();
        assert_eq!((found.pending.len(), found.recognised), (0, 3));
        assert_eq!((player.len(), player.text_rows()), (3, 3));
        for (rel, &r) in &player.by_key {
            assert_eq!(player.row(r), author.row(author.by_key[rel]), "{rel}: the author's own vector");
        }
        let (_, images, captions) = f.index();
        assert_eq!((images, captions), (0, 0));
        assert_eq!(std::fs::read(f.vectors()).unwrap(), shipped, "opening writes nothing to it");
        // The next open recognises them by size and time, reading no image.
        assert_eq!(f.open().1.recognised, 0);
    }

    #[test]
    fn only_new_or_edited_images_reach_the_model() {
        let f = Folder::new();
        for name in ["a", "b", "c"] {
            f.write(&format!("{name}.jpg"), name);
        }
        f.index();
        let before = std::fs::read(f.vectors()).unwrap();

        f.write("mine.jpg", "the player's own");
        f.write("b.jpg", "b, edited");
        let (_, found, _) = f.open();
        assert_eq!(rels(&found.pending), ["b.jpg", "mine.jpg"]);
        f.index();
        let after = std::fs::read(f.vectors()).unwrap();
        assert!(after.starts_with(&before), "new rows go at the end; earlier ones are untouched");

        // A rename, a move and a copy are the same image.
        std::fs::rename(f.root().join("a.jpg"), f.root().join("renamed.jpg")).unwrap();
        std::fs::create_dir_all(f.root().join("outfit")).unwrap();
        std::fs::rename(f.root().join("c.jpg"), f.root().join("outfit/c.jpg")).unwrap();
        f.write("copy of mine.jpg", "the player's own");
        let (index, found, _) = f.open();
        assert!(found.pending.is_empty(), "{:?}", found.pending);
        assert_eq!(index.len(), 5);
        assert_eq!(std::fs::read(f.vectors()).unwrap(), after);

        // The moved image's path is spelled with the OS's own separators
        // (on Windows the `/` of its key must not show through).
        let moved = index
            .text_candidates()
            .into_iter()
            .map(|(_, path, _)| path)
            .find(|path| path.ends_with("outfit/c.jpg"))
            .unwrap();
        let spelled: PathBuf = [f.root(), "outfit".into(), "c.jpg".into()].iter().collect();
        assert_eq!(moved.to_string_lossy(), spelled.to_string_lossy());
    }

    #[test]
    fn an_open_index_follows_renames_edits_and_deletions() {
        let f = Folder::new();
        f.write("a.jpg", "a");
        f.write("b.jpg", "b");
        let (mut index, _, _) = f.index();
        std::fs::rename(f.root().join("a.jpg"), f.root().join("z.jpg")).unwrap();
        std::fs::remove_file(f.root().join("b.jpg")).unwrap();
        f.write("new.jpg", "new");
        let found = index.reconcile(&discover_images(&f.root()));
        assert_eq!(rels(&found.pending), ["new.jpg"]);
        assert_eq!(index.by_key.keys().collect::<Vec<_>>(), ["z.jpg"]);
        assert_eq!(index.unused_rows(), 1);
    }

    #[test]
    fn a_damaged_or_missing_details_file_costs_no_model_run() {
        let f = Folder::new();
        f.write("a.jpg", "a");
        f.index();
        std::fs::write(f.details(), b"{ damaged").unwrap();
        let (index, found, _) = f.open();
        assert_eq!((index.len(), found.pending.len(), found.recognised), (1, 0, 1));
    }

    #[test]
    fn an_edited_caption_replaces_only_the_caption_vector() {
        let f = Folder::new();
        f.write("a.jpg", "a");
        f.write("a.txt", "Old words.");
        f.index();
        f.write("a.txt", "Entirely different, longer words.");
        let (index, found, _) = f.open();
        assert_eq!((found.pending.len(), index.text_rows()), (0, 0), "the old caption's vector is not used");
        let (index, images, captions) = f.index();
        assert_eq!((images, captions, index.text_rows()), (0, 1, 1));
        // An edited image keeps its caption vector once it is embedded again.
        f.write("a.jpg", "a, edited");
        let (index, images, captions) = f.index();
        assert_eq!((images, captions, index.text_rows()), (1, 0, 1));
    }

    #[test]
    fn failures_are_retried_once_and_again_after_an_edit() {
        let f = Folder::new();
        f.write("bad.jpg", "broken");
        let fail = |f: &Folder| {
            let (mut index, found, _) = f.open();
            let failures: Vec<_> = found.pending.iter().map(|i| (i.clone(), "decode".to_string())).collect();
            index.append_batch(&[], &failures).unwrap();
            failures.len()
        };
        assert_eq!([fail(&f), fail(&f), fail(&f)], [1, 1, 0]);
        assert!(!f.vectors().exists(), "failures stay on this PC");
        f.write("bad.jpg", "replaced");
        assert_eq!(fail(&f), 1);
        // Another model gets its own attempts.
        assert_eq!(f.open_as(IndexModels { image: SIG + 1, ..MODELS }).1.pending.len(), 1);
    }

    #[test]
    fn another_models_rows_are_kept_and_come_back() {
        let f = Folder::new();
        f.write("a.jpg", "a");
        f.write("a.txt", "Words.");
        f.index();
        let shipped = std::fs::read(f.vectors()).unwrap();

        let other = IndexModels { dimension: 2, image: SIG + 1, text: None, text_dimension: TEXT_DIM as u32 };
        let (mut index, found, report) = f.open_as(other);
        assert_eq!((found.pending.len(), report.other_model_rows), (1, 2));
        index.append_batch(&[(found.pending[0].clone(), vec![0.6, 0.8])], &[]).unwrap();
        assert!(std::fs::read(f.vectors()).unwrap().starts_with(&shipped));
        index.compact().unwrap();
        assert!(f.open_as(other).1.pending.is_empty());

        let (index, found, _) = f.open();
        assert_eq!((found.pending.len(), index.text_rows()), (0, 1), "the author's rows survived the cleanup");
    }

    #[test]
    fn another_memory_model_at_another_size_gets_its_own_caption_vectors() {
        let f = Folder::new();
        f.write("a.jpg", "a");
        f.write("a.txt", "Words.");
        f.write("b.jpg", "b");
        f.write("b.txt", "Other words.");
        f.index();
        let shipped = std::fs::read(f.vectors()).unwrap();

        // A memory model with 6-number vectors; the image model is the same.
        let other = IndexModels { text: Some(TEXT_SIG + 1), text_dimension: 6, ..MODELS };
        let small = |seed: u32| {
            let mut v = vec![0.0f32; 6];
            v[seed as usize % 6] = 1.0;
            v
        };
        let run = |f: &Folder| {
            let (index, found, _) = f.open_as(other);
            assert!(found.pending.is_empty(), "image vectors don't depend on the memory model");
            let shared = Arc::new(RwLock::new(index));
            let mut embed = |text: &str| Ok(small(text.len() as u32));
            let text = build_text_rows(&shared, &mut embed, &AtomicBool::new(false), 2).unwrap();
            (Arc::try_unwrap(shared).unwrap().into_inner().unwrap(), text.embedded)
        };
        let (index, _, _) = f.open_as(other);
        assert_eq!((index.text_dim(), index.text_rows()), (6, 0), "the default model's captions are not used");
        let (index, embedded) = run(&f);
        assert_eq!((embedded, index.text_rows()), (2, 2));
        let row_a = index.by_key["a.jpg"];
        let hits = index.search_text(&small("Words.".len() as u32), &RowFilter::All, 1);
        assert_eq!(hits[0].0, row_a);
        assert!(std::fs::read(f.vectors()).unwrap().starts_with(&shipped), "the shipped rows are still there");
        assert_eq!(run(&f).1, 0, "embedded once");

        // Back on the default model: its rows are still valid.
        let (index, found, _) = f.open();
        assert_eq!((found.pending.len(), index.text_dim(), index.text_rows()), (0, TEXT_DIM, 2));
    }

    #[test]
    fn an_unusable_vector_file_is_set_aside_not_deleted() {
        let f = Folder::new();
        f.write("a.jpg", "a");
        std::fs::write(f.vectors(), b"something else").unwrap();
        // Read-only use leaves it alone.
        assert!(MediaIndex::snapshot(&f.root(), MODELS).is_empty());
        assert!(f.vectors().exists());
        let (_, found, report) = f.open();
        let aside = report.set_aside.unwrap();
        assert!(aside.reason.contains("shorter") && !f.vectors().exists());
        assert_eq!(std::fs::read(f.root().join(aside.kept_as)).unwrap(), b"something else");
        assert_eq!(found.pending.len(), 1);
    }

    #[test]
    fn torn_tail_is_truncated_and_reported() {
        let f = Folder::new();
        f.write("a.jpg", "a");
        f.write("b.jpg", "b");
        f.index();
        let len = std::fs::metadata(f.vectors()).unwrap().len();
        OpenOptions::new().write(true).open(f.vectors()).unwrap().set_len(len - 5).unwrap();
        let (index, found, report) = f.open();
        assert_eq!((index.len(), found.pending.len()), (1, 1));
        assert!(report.truncated_bytes > 0);
        // and appending continues cleanly
        f.index();
        let (index, _, report) = f.open();
        assert_eq!((index.len(), report.truncated_bytes, report.gaps.len()), (2, 0, 0));
    }

    #[test]
    fn a_retired_index_carries_over_without_the_model() {
        let f = Folder::new();
        for name in ["same", "edited", "new"] {
            f.write(&format!("{name}.jpg"), name);
            f.write(&format!("{name}.txt"), name);
        }
        let walk = discover_images(&f.root());
        let stamp = |rel: &str| walk.iter().find(|i| i.rel == rel).map(|i| (i.size, i.mtime)).unwrap();
        let (size, mtime) = stamp("same.jpg");
        let old = |signature: u64| {
            let header = legacy::IndexHeader { dim: D, model_signature: signature, created_at: 0, flags: 0 };
            let mut data = header.encode().to_vec();
            data.extend(legacy::encode_vector_row("same.jpg", size, mtime, &unit(1)));
            data.extend(legacy::encode_text_row("same.jpg", size, mtime, content_hash(b"same"), &tvec(1)));
            data.extend(legacy::encode_vector_row("edited.jpg", size + 99, mtime, &unit(2)));
            data.extend(legacy::encode_failed_row("new.jpg", 1, 1, 2, "decode"));
            std::fs::write(legacy::index_path(&f.root()), data).unwrap();
        };
        old(SIG);
        let (mut index, mut found, _) = f.open();
        let carried = index.carry_over(&mut found.pending).unwrap();
        assert_eq!(carried, Some(CarryOver { images: 1, captions: 1 }));
        assert_eq!(rels(&found.pending), ["edited.jpg", "new.jpg"]);
        assert!(!legacy::index_path(&f.root()).exists());
        assert_eq!(index.carry_over(&mut found.pending).unwrap(), None);
        let (index, found, _) = f.open();
        assert_eq!((index.len(), index.text_rows(), found.pending.len()), (1, 1, 2));
        assert_eq!(index.row(index.by_key["same.jpg"]), unit(1));

        // One made by another model has nothing to give; it still goes.
        old(SIG + 1);
        let (mut index, mut found, _) = f.open();
        assert_eq!(index.carry_over(&mut found.pending).unwrap(), Some(CarryOver::default()));
        assert!(!legacy::index_path(&f.root()).exists());
    }

    #[test]
    fn prefix_scoping_and_bounded_top_k() {
        let dir = tempfile::tempdir().unwrap();
        let (mut index, _) = MediaIndex::open(dir.path(), None, MODELS);
        let rels = ["outfit/casual/a.jpg", "outfit/casual/b.jpg", "outfit/casual2/c.jpg", "loose.jpg", "outfit/formal/d.jpg"];
        let rows: Vec<(DiscoveredImage, Vec<f32>)> = rels.iter().enumerate().map(|(i, r)| (img(r), unit(i as u32 + 1))).collect();
        index.append_batch(&rows, &[]).unwrap();
        let q = unit(2);
        let all = index.search(&q, &RowFilter::All, 10);
        assert_eq!(all.len(), 5);
        // reference order
        let mut reference: Vec<(u32, f32)> = (0..5u32).map(|r| (r, dot(&q, index.row(r)))).collect();
        reference.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
        assert_eq!(all.iter().map(|x| x.0).collect::<Vec<_>>(), reference.iter().map(|x| x.0).collect::<Vec<_>>());
        let scoped = index.search(&q, &RowFilter::Prefixes(vec!["outfit/casual/".into()]), 10);
        let keys: Vec<&str> = scoped.iter().map(|(r, _)| index.key(*r)).collect();
        assert_eq!(keys.len(), 2);
        assert!(keys.iter().all(|k| k.starts_with("outfit/casual/")));
        // absolute prefix resolution
        let root = dir.path().display().to_string();
        assert_eq!(index.prefix_for(&root), Some(String::new()));
        assert_eq!(index.prefix_for(&format!("{root}/outfit/casual")), Some("outfit/casual/".into()));
        assert_eq!(index.prefix_for(&format!("{root}/outfit/casual/")), Some("outfit/casual/".into()));
        // A prefix above the root (a story root over its cast member's index)
        // does not pull the index in.
        assert_eq!(index.prefix_for(dir.path().parent().unwrap().to_str().unwrap()), None);
        assert_eq!(index.prefix_for("/somewhere/else"), None);
        let with_neg = index.search_with_negative(&q, &[unit(3)], IMAGE_NEGATIVE_WEIGHT, &RowFilter::All, 2);
        assert_eq!(with_neg.len(), 2);
    }

    #[test]
    fn compaction_drops_rows_nothing_uses() {
        let f = Folder::new();
        for i in 0..300 {
            f.write(&format!("p{i}.jpg"), &format!("photo {i}"));
        }
        f.index();
        for i in 0..290 {
            f.write(&format!("p{i}.jpg"), &format!("photo {i}, retouched"));
        }
        let (mut index, _, _) = f.index();
        assert_eq!(index.unused_rows(), 290);
        assert!(index.needs_compaction());
        let before_len = std::fs::metadata(f.vectors()).unwrap().len();
        let expect: Vec<(String, Vec<f32>)> = index.by_key.iter().map(|(k, &r)| (k.clone(), index.row(r).to_vec())).collect();
        let report = index.compact().unwrap();
        assert_eq!((report.rows_before, report.rows_after, index.unused_rows()), (590, 300, 0));
        assert!(std::fs::metadata(f.vectors()).unwrap().len() < before_len);
        let (reopened, found, rep) = f.open();
        assert!(rep.gaps.is_empty() && rep.truncated_bytes == 0 && found.pending.is_empty());
        for (k, v) in expect {
            assert_eq!(reopened.row(reopened.by_key[&k]), &v[..], "{k}");
        }
    }

    #[test]
    fn discover_images_walks_subfolders_and_skips_reserved() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("outfit/01")).unwrap();
        std::fs::create_dir_all(dir.path().join("lora")).unwrap();
        for rel in ["a.jpg", "outfit/01/b.png", "lora/train.png", "thumbnail.png", "notes.txt"] {
            std::fs::write(dir.path().join(rel), b"x").unwrap();
        }
        let found: Vec<String> = discover_images(dir.path()).into_iter().map(|i| i.rel).collect();
        assert_eq!(found, vec!["a.jpg", "outfit/01/b.png"]);
    }

    #[test]
    fn discover_images_on_a_story_root_covers_the_whole_story_minus_its_cast() {
        let dir = tempfile::tempdir().unwrap();
        let story = dir.path().join("demo");
        for sub in ["media/evidence", "scenes", "characters/bob", "props/characters"] {
            std::fs::create_dir_all(story.join(sub)).unwrap();
        }
        for rel in [
            "demo.ink",
            "a.jpg",
            "media/evidence/letter.png",
            "scenes/b.png",
            "props/characters/statue.png",
            "characters/bob/front.png",
            "thumbnail.png",
        ] {
            std::fs::write(story.join(rel), b"x").unwrap();
        }
        let found: Vec<String> = discover_images(&story).into_iter().map(|i| i.rel).collect();
        assert_eq!(found, vec!["a.jpg", "media/evidence/letter.png", "props/characters/statue.png", "scenes/b.png"]);
        // The cast member's own root is indexed whole, as character media.
        let cast: Vec<String> = discover_images(&story.join("characters/bob")).into_iter().map(|i| i.rel).collect();
        assert_eq!(cast, vec!["front.png"]);
        // A folder that is not a story root keeps a top-level characters/ (no .ink).
        std::fs::remove_file(story.join("demo.ink")).unwrap();
        let plain: Vec<String> = discover_images(&story).into_iter().map(|i| i.rel).collect();
        assert!(plain.contains(&"characters/bob/front.png".to_string()));
    }

    #[test]
    fn story_scope_does_not_reach_a_cast_members_index() {
        let dir = tempfile::tempdir().unwrap();
        let story = dir.path().join("demo");
        let cast_root = story.join("characters/bob");
        std::fs::create_dir_all(&cast_root).unwrap();
        let (story_index, _) = MediaIndex::open(&story, None, MODELS);
        let (cast_index, _) = MediaIndex::open(&cast_root, None, MODELS);
        let story_abs = story.display().to_string();
        let cast_abs = cast_root.display().to_string();
        // Story scope: the story's own index whole; the cast index untouched.
        assert_eq!(story_index.prefix_for(&story_abs), Some(String::new()));
        assert_eq!(cast_index.prefix_for(&story_abs), None);
        // Character scope (its own root, or an outfit inside it) reaches it.
        assert_eq!(cast_index.prefix_for(&cast_abs), Some(String::new()));
        assert_eq!(cast_index.prefix_for(&format!("{cast_abs}/outfit/01")), Some("outfit/01/".into()));
        // A story subfolder scopes the story index's subtree.
        assert_eq!(story_index.prefix_for(&format!("{story_abs}/media/evidence")), Some("media/evidence/".into()));
    }

    // ── Hybrid retrieval ──────────────────────────────────────────────────

    fn tvec(seed: u32) -> Vec<f32> {
        let mut v: Vec<f32> = (0..TEXT_DIM as u32).map(|i| ((seed * 17 + i * 3) % 11) as f32 - 5.0).collect();
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
        v.iter_mut().for_each(|x| *x /= n);
        v
    }

    #[test]
    fn rrf_puts_a_text_first_clip_last_photo_in_the_fused_top() {
        // CLIP ranks photo 20 last of 20; the description ranking puts it first.
        let clip: Vec<u32> = (1..=20).collect();
        let text: Vec<u32> = vec![20, 3, 7];
        let fused = rrf_fuse(&[&clip, &text], RRF_K);
        let top7: Vec<u32> = fused.iter().take(7).map(|(id, _)| *id).collect();
        assert!(top7.contains(&20), "fused top-7 {top7:?} should hold the text-first photo");
        // Agreement wins: photo 3 is high in both lists.
        assert_eq!(top7[0], 3);
        // Ties are broken deterministically by id.
        let a = rrf_fuse(&[&[1u32, 2][..], &[2u32, 1][..]], RRF_K);
        assert_eq!(a[0].0, 1);

        // The shipped weight: the description-first photo climbs from third
        // (equal weight) to second, past a photo that is mid-pack on both
        // sides; agreement still wins.
        let position = |fused: &[(u32, f32)], id: u32| fused.iter().position(|(p, _)| *p == id).unwrap();
        assert_eq!(position(&fused, 20), 2);
        let weighted = rrf_fuse_weighted(&[(&clip[..], 1.0), (&text[..], TEXT_RRF_WEIGHT)], RRF_K);
        assert_eq!(weighted[0].0, 3);
        assert_eq!(position(&weighted, 20), 1);
        assert_eq!(TEXT_RRF_WEIGHT, 5.0, "re-measure before changing the shipped weight");
    }

    #[test]
    fn negative_terms_split_and_trim() {
        assert_eq!(negative_terms("child, toddler ,, hat"), vec!["child", "toddler", "hat"]);
        assert!(negative_terms("  ,  ").is_empty());
    }

    #[test]
    fn negative_penalty_uses_the_strongest_term_and_scales_with_weight() {
        let dir = tempfile::tempdir().unwrap();
        let (mut index, _) = MediaIndex::open(dir.path(), None, MODELS);
        // Two photos equally close to the query; "kid" is also exactly the
        // second negative term's vector.
        let q = vec![1.0, 0.0, 0.0, 0.0];
        let kid = vec![0.6, 0.8, 0.0, 0.0];
        let adult = vec![0.6, 0.0, 0.8, 0.0];
        index.append_batch(&[(img("kid.jpg"), kid.clone()), (img("adult.jpg"), adult.clone())], &[]).unwrap();
        let unrelated_term = vec![0.0, 0.0, 0.0, 1.0];
        let child_term = vec![0.0, 1.0, 0.0, 0.0];
        let negs = vec![unrelated_term, child_term];

        let hits = index.search_with_negative(&q, &negs, 0.3, &RowFilter::All, 2);
        assert_eq!(index.key(hits[0].0), "adult.jpg");
        let kid_hit = hits.iter().find(|h| index.key(h.0) == "kid.jpg").unwrap();
        let adult_hit = hits.iter().find(|h| index.key(h.0) == "adult.jpg").unwrap();
        // Max over terms: the child term's full similarity (0.8), not an average.
        assert!((kid_hit.3 - 0.8).abs() < 1e-5);
        assert!((kid_hit.1 - (0.6 - 0.3 * 0.8)).abs() < 1e-5);
        assert!((adult_hit.1 - 0.6).abs() < 1e-5, "no similarity to the terms, no penalty");

        // Stronger weight ⇒ bigger gap.
        let gap = |w: f32| {
            let h = index.search_with_negative(&q, &negs, w, &RowFilter::All, 2);
            h[0].1 - h[1].1
        };
        assert!(gap(1.5) > gap(0.3));
        // No negatives: plain similarity.
        let none = index.search_with_negative(&q, &[], 1.0, &RowFilter::All, 2);
        assert!((none[0].1 - 0.6).abs() < 1e-5 && (none[1].1 - 0.6).abs() < 1e-5);
    }

    #[test]
    fn description_side_negative_demotes_a_matching_description() {
        let dir = tempfile::tempdir().unwrap();
        let (mut index, _) = MediaIndex::open(dir.path(), None, MODELS);
        let walk = ["a.jpg", "b.jpg"].map(img);
        index.append_batch(&[(walk[0].clone(), unit(1)), (walk[1].clone(), unit(2))], &[]).unwrap();
        let (ra, rb) = (index.by_key["a.jpg"], index.by_key["b.jpg"]);
        // a's description is the query exactly; b's is slightly worse but
        // a's also matches the negative term.
        let query = tvec(1);
        index.append_text_batch(&[(ra, [1u8; 16], tvec(1)), (rb, [2u8; 16], tvec(2))]).unwrap();
        let plain = index.search_text(&query, &RowFilter::All, 2);
        assert_eq!(plain[0].0, ra);
        let with_neg = index.search_text_with_negative(&query, &[tvec(1)], 3.0, &RowFilter::All, 2);
        assert_eq!(with_neg[0].0, rb, "the description matching the negative drops");
        let a = with_neg.iter().find(|h| h.0 == ra).unwrap();
        assert!((a.2 - a.3).abs() < 1e-5, "pos and neg are the same vector here");
    }

    #[test]
    fn small_index_cannot_ride_both_pools_into_the_fused_top() {
        // Big folder: 40 photos per search, image and description rankings
        // mostly disagree (as on real photos). Small folder: 2 test patterns
        // that are weak in BOTH searches but, per index, always in its own top
        // 30 of each.
        let mut clip: Vec<(String, f32)> = (0..40).map(|i| (format!("big/{i}"), 0.08 - i as f32 * 0.0005)).collect();
        let mut text: Vec<(String, f32)> = (0..40).map(|i| (format!("big/{}", 100 + i), 0.73 - i as f32 * 0.001)).collect();
        // One photo is high in both — agreement should still win.
        clip.push(("big/agree".into(), 0.079));
        text.push(("big/agree".into(), 0.729));
        clip.extend([("small/a".to_string(), 0.049), ("small/b".to_string(), 0.042)]);
        text.extend([("small/a".to_string(), 0.50), ("small/b".to_string(), 0.49)]);

        let (c, t) = global_rankings(clip.clone(), text.clone(), HYBRID_POOL);
        assert_eq!(c.len(), HYBRID_POOL);
        assert!(!c.iter().any(|p| p.starts_with("small/")), "weak photos are cut from the image pool");
        assert!(!t.iter().any(|p| p.starts_with("small/")), "weak photos are cut from the description pool");
        let cr: Vec<&str> = c.iter().map(String::as_str).collect();
        let tr: Vec<&str> = t.iter().map(String::as_str).collect();
        let fused = rrf_fuse(&[&cr, &tr], RRF_K);
        let top7: Vec<&str> = fused.iter().take(7).map(|(p, _)| *p).collect();
        assert_eq!(top7[0], "big/agree");
        assert!(!top7.iter().any(|p| p.starts_with("small/")));

        // The bug this guards against: uncut per-index lists let the two weak
        // photos appear in both rankings and outrank single-list leaders.
        let mut uncut_c = clip.clone();
        uncut_c.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
        let mut uncut_t = text.clone();
        uncut_t.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
        let uc: Vec<&str> = uncut_c.iter().map(|(p, _)| p.as_str()).collect();
        let ut: Vec<&str> = uncut_t.iter().map(|(p, _)| p.as_str()).collect();
        let bad = rrf_fuse(&[&uc, &ut], RRF_K);
        let bad_top7: Vec<&str> = bad.iter().take(7).map(|(p, _)| *p).collect();
        assert!(bad_top7.iter().any(|p| p.starts_with("small/")), "the old behavior is reproduced: {bad_top7:?}");
    }

    #[test]
    fn clip_query_template_only_wraps_bare_queries() {
        assert_eq!(clip_query_text("woman looking away", false), "woman looking away");
        assert_eq!(clip_query_text("woman looking away", true), "a photo of woman looking away");
        assert_eq!(clip_query_text("a woman on the beach", true), "a woman on the beach");
        assert_eq!(clip_query_text("The dock at dusk", true), "The dock at dusk");
        assert_eq!(clip_query_text("photo of a dog", true), "photo of a dog");
    }

    #[test]
    fn description_for_embedding_takes_the_first_paragraph() {
        let sidecar = "A woman looks off to one side.\n\nThe sign says OPEN.\n\nportrait, outdoors\n";
        assert_eq!(description_for_embedding(sidecar), "A woman looks off to one side.");
        let long = "x".repeat(2000);
        assert_eq!(description_for_embedding(&long).chars().count(), 1500);
        assert_eq!(description_for_embedding(""), "");
    }

    #[test]
    fn text_search_and_hybrid_merge_are_scoped() {
        let dir = tempfile::tempdir().unwrap();
        let (mut index, _) = MediaIndex::open(dir.path(), None, MODELS);
        let walk = ["outfit/casual/a.jpg", "outfit/casual/b.jpg", "loose/c.jpg"].map(img);
        index.append_batch(&[(walk[0].clone(), unit(1)), (walk[1].clone(), unit(2)), (walk[2].clone(), unit(3))], &[]).unwrap();
        let rows: Vec<u32> = walk.iter().map(|w| index.by_key[&w.rel]).collect();
        index.append_text_batch(&[(rows[0], [1u8; 16], tvec(1)), (rows[2], [3u8; 16], tvec(3))]).unwrap();
        // Query equal to c's text vector: c wins unscoped, is excluded by the scope.
        let hits = index.search_text(&tvec(3), &RowFilter::All, 5);
        assert_eq!(hits[0].0, rows[2]);
        let scoped = index.search_text(&tvec(3), &RowFilter::Prefixes(vec!["outfit/casual/".into()]), 5);
        assert_eq!(scoped.iter().map(|(r, _)| *r).collect::<Vec<_>>(), vec![rows[0]]);
        assert_eq!(index.clip_score(rows[1], &unit(2)), dot(&unit(2), &unit(2)));
    }

    /// The row the build stores for a photo is that photo's own embedding,
    /// whatever else was indexed alongside it. Guards the 2026-11-15 defect:
    /// a `[B, …]` visual call returned rows mixed across the batch (cosine
    /// to the real embedding down to 0.56), which put the right photo last.
    /// Model-gated: skips without the SigLIP2 files or real photos.
    #[test]
    fn built_rows_equal_the_one_image_embedding() {
        let model_dir = PathBuf::from("../models/analysis/siglip2-so400m");
        if !model_dir.join("visual.onnx").exists() {
            eprintln!("Skipping: ONNX models not found");
            return;
        }
        let photos: Vec<PathBuf> = crate::fs::walk_files(Path::new("../stories"))
            .into_iter()
            .chain(crate::fs::walk_files(Path::new("../characters")))
            .filter(|f| crate::fs::is_image(&f.path))
            .map(|f| f.path)
            .filter(|p| super::super::clip::preprocess_image(p).is_ok())
            .take(4)
            .collect();
        if photos.len() < 2 {
            eprintln!("Skipping: fewer than two real photos found");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        for (i, p) in photos.iter().enumerate() {
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("jpg");
            std::fs::copy(p, dir.path().join(format!("{i}.{ext}"))).unwrap();
        }
        let clip = ClipModel::load(&model_dir).unwrap();
        let (mut index, _) = MediaIndex::open(
            dir.path(),
            None,
            IndexModels {
                dimension: clip.embedding_dim() as u32,
                image: clip.model_signature(),
                text: None,
                text_dimension: TEXT_DIM as u32,
            },
        );
        let walk = discover_images(dir.path());
        let pending = index.reconcile(&walk).pending;
        assert_eq!(pending.len(), photos.len());
        let shared = Arc::new(RwLock::new(index));
        build_pending(&shared, &clip, pending, &BuildOptions::default(), |_| {}).unwrap();
        let index = shared.read().unwrap();
        for img in &walk {
            let own = clip.encode_image(&img.path).unwrap();
            let cosine = index.clip_score(index.by_key[&img.rel], &own);
            assert!(cosine > 0.999, "{}: stored row vs own embedding cosine {cosine}", img.rel);
        }
    }
}
