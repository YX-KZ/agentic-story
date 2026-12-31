//! Media-index scale gate and measurement harness
//! (the 10k-image character plan).
//!
//! Built with `harness = false` so the same binary is both the fast gated test
//! and the measurement tool:
//!
//! * no arguments (what `cargo test` / `pnpm test:rust` runs): the FAST GATE —
//!   synthetic 1152-dim rows: the bounded top-k search equals a sort-based
//!   reference, a prefix-restricted search never returns a row outside the
//!   prefix, and a 2k-row search stays under 10 ms. Exit code is the verdict.
//! * `encode <image_dir> [n] [--chunk N]` (model-gated: skips when
//!   `../models/analysis/siglip2-so400m` is absent): per-image cost of decode,
//!   resize-to-384, full preprocess and ONNX inference on real photos; peak
//!   heap for a chunk preprocessed in parallel vs one at a time; whether the
//!   visual export accepts a batch dimension.
//! * `bench <scratch_dir> <n>`: index load cost for the v4 JSON file vs a flat
//!   binary matrix, search cost full vs prefix-restricted at `n` rows.
//! * `walk <dir>`: one walk + one `metadata()` per image.
//! * `index <dir> [--stop-after N]` (model-gated): the real streaming build
//!   on a real folder, writing its `image_vectors.bin`; `--stop-after N`
//!   cancels after N batches so a rerun demonstrates resume.
//! * `batchcheck <image_dir> [n] [--batch B]` (model-gated): cosine between
//!   each photo's batched and one-image embedding. Found 2026-11-15 that the
//!   export mixes a batch's images (0.56 at B = 16), which is why the build
//!   runs one image per call; rerun it before batching a new export.
//! * `retrieval <photo_dir> <queries.txt> [--out report.html] [--limit n] [--ab]`
//!   (model-gated): CLIP-only top-7 per query on a real folder, printed and
//!   written as an HTML contact sheet with thumbnails. `--ab` adds the hybrid
//!   arms — four columns per query: CLIP only, CLIP + `a photo of …`
//!   template, hybrid (CLIP ⊕ BGE ranking of the sidecar descriptions, RRF),
//!   hybrid + template — plus the text-only top-7 and the CLIP∩hybrid
//!   overlap, using the fusion code the app ships (`media_index::rrf_fuse`).
//!   Needs sidecars: run the app's "Describing images" pass on the folder
//!   first. A human judges the report (the app always searches hybrid —
//!   2026-10-17 verdict, setting removed 2026-11-15).
//!
//! Run from `src-tauri/`:
//!
//!   cargo test --release --test media_scale                      # fast gate
//!   cargo test --release --test media_scale -- encode ../characters/x/media 200
//!   cargo test --release --test media_scale -- bench $S 10000
//!
//! The harness reads photo folders and never writes into them; reports and
//! thumbnails go to the `--out` location or the scratch dir.

use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::BinaryHeap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use agentic_story_lib::analysis::clip::{preprocess_image, ClipModel, CLIP_INPUT_SIZE};
use agentic_story_lib::analysis::format::sidecar_read_path;
use agentic_story_lib::analysis::image_vectors_file::vectors_path;
use agentic_story_lib::analysis::media_index::{
    caption_of, clip_query_text, description_for_embedding, discover_images, rrf_fuse, HybridText, IndexModels, MediaIndex,
    MediaIndexSet, RowFilter, SearchOptions, HYBRID_POOL, RRF_K, TEXT_DIM, TEXT_RRF_WEIGHT,
};
use agentic_story_lib::fs::{is_image, is_reserved_media_path, is_reserved_thumbnail, walk_files};
use agentic_story_lib::memory::text_embed::{EmbedModelSpec, TextEmbedder};

// ---------------------------------------------------------------------------
// Counting allocator (live heap bytes + peak)
// ---------------------------------------------------------------------------

struct Counting;
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = System.alloc(l);
        if !p.is_null() {
            let now = LIVE.fetch_add(l.size(), Ordering::Relaxed) + l.size();
            PEAK.fetch_max(now, Ordering::Relaxed);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        System.dealloc(p, l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        let q = System.realloc(p, l, new);
        if !q.is_null() {
            if new >= l.size() {
                let now = LIVE.fetch_add(new - l.size(), Ordering::Relaxed) + (new - l.size());
                PEAK.fetch_max(now, Ordering::Relaxed);
            } else {
                LIVE.fetch_sub(l.size() - new, Ordering::Relaxed);
            }
        }
        q
    }
}
#[global_allocator]
static GLOBAL: Counting = Counting;

fn live_mb() -> f64 {
    LIVE.load(Ordering::Relaxed) as f64 / 1_048_576.0
}
fn reset_peak() {
    PEAK.store(LIVE.load(Ordering::Relaxed), Ordering::Relaxed);
}
fn peak_mb() -> f64 {
    PEAK.load(Ordering::Relaxed) as f64 / 1_048_576.0
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const DIM: usize = 1152;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
}

fn unit_vec(rng: &mut Rng, dim: usize) -> Vec<f32> {
    let mut v: Vec<f32> = (0..dim).map(|_| (rng.next() % 20001) as f32 / 10000.0 - 1.0).collect();
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    for x in &mut v {
        *x /= norm;
    }
    v
}

fn model_dir() -> Option<PathBuf> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../models/analysis/siglip2-so400m");
    // Canonical, like the app's resolved path: the CLIP model signature
    // currently hashes the directory path, so `src-tauri/../models` would
    // not match indexes the app built.
    let dir = dir.canonicalize().ok()?;
    dir.join("visual.onnx").exists().then_some(dir)
}

/// What the app stores and looks rows up under.
fn index_models(clip: &ClipModel) -> IndexModels {
    let models_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../models");
    let embedder = TextEmbedder::from_registry(&models_root);
    IndexModels {
        dimension: clip.embedding_dim() as u32,
        image: clip.model_signature(),
        text: embedder.model_signature(),
        text_dimension: embedder.dimension() as u32,
    }
}

fn images_in(dir: &Path) -> Vec<(String, PathBuf)> {
    walk_files(dir)
        .into_iter()
        .filter(|f| is_image(&f.path) && !is_reserved_media_path(&f.relative) && !is_reserved_thumbnail(&f.relative))
        .map(|f| (f.relative, f.path))
        .collect()
}

fn pct(sorted_ms: &[f64], p: f64) -> f64 {
    if sorted_ms.is_empty() {
        return 0.0;
    }
    let i = ((sorted_ms.len() as f64 * p) as usize).min(sorted_ms.len() - 1);
    sorted_ms[i]
}

fn summary(label: &str, mut ms: Vec<f64>) {
    ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mean = ms.iter().sum::<f64>() / ms.len().max(1) as f64;
    println!(
        "  {label:<28} mean {mean:7.1} ms  p50 {:7.1}  p90 {:7.1}  max {:7.1}  (n={})",
        pct(&ms, 0.5),
        pct(&ms, 0.9),
        pct(&ms, 1.0),
        ms.len()
    );
}

/// Flat row-major matrix of unit vectors: the shape the v5 index keeps in RAM.
struct Flat {
    dim: usize,
    rows: Vec<f32>,
    keys: Vec<String>,
}

impl Flat {
    fn n(&self) -> usize {
        self.rows.len() / self.dim
    }
    fn row(&self, r: usize) -> &[f32] {
        &self.rows[r * self.dim..(r + 1) * self.dim]
    }
}

#[derive(PartialEq)]
struct Scored(f32, u32);
impl Eq for Scored {}
impl PartialOrd for Scored {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Scored {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        // Reverse on score so the heap's top is the WORST kept candidate.
        o.0.partial_cmp(&self.0).unwrap_or(std::cmp::Ordering::Equal).then(self.1.cmp(&o.1))
    }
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

/// Bounded top-k over a row range (what the v5 search does).
fn top_k_rows(flat: &Flat, query: &[f32], rows: impl Iterator<Item = usize>, k: usize) -> Vec<(u32, f32)> {
    let mut heap: BinaryHeap<Scored> = BinaryHeap::with_capacity(k + 1);
    for r in rows {
        let s = dot(query, flat.row(r));
        if heap.len() < k {
            heap.push(Scored(s, r as u32));
        } else if let Some(worst) = heap.peek() {
            if s > worst.0 {
                heap.pop();
                heap.push(Scored(s, r as u32));
            }
        }
    }
    let mut out: Vec<(u32, f32)> = heap.into_iter().map(|s| (s.1, s.0)).collect();
    out.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    out
}

fn synthetic_flat(n: usize, seed: u64) -> Flat {
    let mut rng = Rng(seed);
    let mut rows = Vec::with_capacity(n * DIM);
    let mut keys = Vec::with_capacity(n);
    for i in 0..n {
        rows.extend_from_slice(&unit_vec(&mut rng, DIM));
        // 40% of rows under outfit/casual/, the rest spread over other folders.
        let folder = if i % 5 < 2 { "outfit/casual" } else if i % 5 == 2 { "outfit/casual2" } else { "loose" };
        keys.push(format!("{folder}/img_{i:06}.jpg"));
    }
    Flat { dim: DIM, rows, keys }
}

// ---------------------------------------------------------------------------
// Fast gate
// ---------------------------------------------------------------------------

fn fast_gate() {
    let t0 = Instant::now();
    let n = 2_000;
    let flat = synthetic_flat(n, 0x5EED);
    let mut rng = Rng(99);
    let q = unit_vec(&mut rng, DIM);

    // 1. bounded top-k == sort-based reference
    let got = top_k_rows(&flat, &q, 0..n, 7);
    let mut reference: Vec<(u32, f32)> = (0..n).map(|r| (r as u32, dot(&q, flat.row(r)))).collect();
    reference.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    reference.truncate(7);
    assert_eq!(got.iter().map(|x| x.0).collect::<Vec<_>>(), reference.iter().map(|x| x.0).collect::<Vec<_>>());

    // 2. prefix restriction never leaks: casual/ must not match casual2/
    let prefix = "outfit/casual/";
    let in_prefix: Vec<usize> = (0..n).filter(|r| flat.keys[*r].starts_with(prefix)).collect();
    assert!(in_prefix.len() > 100);
    let scoped = top_k_rows(&flat, &q, in_prefix.iter().copied(), 7);
    for (r, _) in &scoped {
        assert!(flat.keys[*r as usize].starts_with(prefix), "{}", flat.keys[*r as usize]);
    }
    assert!(scoped.iter().all(|(r, _)| !flat.keys[*r as usize].starts_with("outfit/casual2/")));

    // 3. speed: 2k rows well under 10 ms in release; the debug build (what
    //    `pnpm test:rust` runs) is ~10× slower on the unoptimised dot loop.
    let t = Instant::now();
    for _ in 0..20 {
        std::hint::black_box(top_k_rows(&flat, &q, 0..n, 7));
    }
    let per = t.elapsed().as_secs_f64() * 1e3 / 20.0;
    let bound_ms = if cfg!(debug_assertions) { 100.0 } else { 10.0 };
    assert!(per < bound_ms, "2k-row search took {per:.2} ms (bound {bound_ms} ms)");

    println!(
        "media_scale fast gate: OK — bounded top-k == reference, prefix scoping tight, 2k-row search {per:.2} ms, in {:.2} s",
        t0.elapsed().as_secs_f64()
    );
}

// ---------------------------------------------------------------------------
// encode: real per-image costs
// ---------------------------------------------------------------------------

fn encode_mode(dir: &Path, n: usize, chunk: usize) {
    let Some(model_dir) = model_dir() else {
        println!("encode: SKIPPED (no model at ../models/analysis/siglip2-so400m)");
        return;
    };
    let images = images_in(dir);
    if images.is_empty() {
        println!("encode: no images under {}", dir.display());
        return;
    }
    let sample: Vec<PathBuf> = images.iter().take(n).map(|(_, p)| p.clone()).collect();
    println!("encode: {} images under {} (sampling {})", images.len(), dir.display(), sample.len());

    let t = Instant::now();
    let clip = ClipModel::load(&model_dir).expect("load clip");
    println!("  model load {:.2} s, dim {}", t.elapsed().as_secs_f64(), clip.embedding_dim());

    // Image geometry of the sample
    let mut mp = Vec::new();
    for p in sample.iter().take(20) {
        if let Ok(r) = image::ImageReader::open(p).and_then(|r| r.with_guessed_format()) {
            if let Ok((w, h)) = r.into_dimensions() {
                mp.push(w as f64 * h as f64 / 1e6);
            }
        }
    }
    if !mp.is_empty() {
        let mean = mp.iter().sum::<f64>() / mp.len() as f64;
        println!("  sample megapixels: mean {mean:.1}, max {:.1}", mp.iter().cloned().fold(0.0, f64::max));
    }

    // Per-image stages
    let mut decode_ms = Vec::new();
    let mut resize_ms = Vec::new();
    let mut pre_ms = Vec::new();
    let mut infer_ms = Vec::new();
    for p in &sample {
        let t = Instant::now();
        let img = match image::open(p) {
            Ok(i) => i,
            Err(e) => {
                println!("  skip {}: {e}", p.display());
                continue;
            }
        };
        decode_ms.push(t.elapsed().as_secs_f64() * 1e3);
        let t = Instant::now();
        let resized = img.resize_exact(CLIP_INPUT_SIZE, CLIP_INPUT_SIZE, image::imageops::FilterType::Triangle);
        std::hint::black_box(&resized);
        resize_ms.push(t.elapsed().as_secs_f64() * 1e3);
        drop(img);
        drop(resized);
        let t = Instant::now();
        let tensor = preprocess_image(p).expect("preprocess");
        pre_ms.push(t.elapsed().as_secs_f64() * 1e3);
        let t = Instant::now();
        let emb = clip.encode_preprocessed(tensor).expect("infer");
        infer_ms.push(t.elapsed().as_secs_f64() * 1e3);
        std::hint::black_box(emb);
    }
    summary("decode (image::open)", decode_ms);
    summary("resize_exact 384 (Triangle)", resize_ms);
    summary("preprocess total", pre_ms.clone());
    summary("ONNX inference (1 image)", infer_ms.clone());
    let per_image = pct(&{ let mut v = pre_ms.clone(); v.sort_by(|a, b| a.partial_cmp(b).unwrap()); v }, 0.5)
        + pct(&{ let mut v = infer_ms.clone(); v.sort_by(|a, b| a.partial_cmp(b).unwrap()); v }, 0.5);
    println!(
        "  => sequential p50 per image ≈ {per_image:.0} ms; 10,000 images ≈ {:.1} min",
        per_image * 10_000.0 / 60_000.0
    );

    // Chunk preprocessing: parallel (global rayon) vs sequential, peak heap
    let chunk_paths: Vec<PathBuf> = sample.iter().take(chunk).cloned().collect();
    reset_peak();
    let base = live_mb();
    let t = Instant::now();
    let tensors: Vec<Vec<f32>> = {
        use rayon::prelude::*;
        chunk_paths.par_iter().filter_map(|p| preprocess_image(p).ok()).collect()
    };
    let par_s = t.elapsed().as_secs_f64();
    let par_peak = peak_mb() - base;
    drop(tensors);
    reset_peak();
    let base = live_mb();
    let t = Instant::now();
    let mut tensors = Vec::new();
    for p in &chunk_paths {
        if let Ok(t) = preprocess_image(p) {
            tensors.push(t);
        }
    }
    let seq_s = t.elapsed().as_secs_f64();
    let seq_peak = peak_mb() - base;
    println!(
        "  chunk of {}: parallel preprocess {:.2} s (peak +{:.0} MB) | sequential {:.2} s (peak +{:.0} MB) | tensors alone {:.0} MB",
        chunk_paths.len(),
        par_s,
        par_peak,
        seq_s,
        seq_peak,
        tensors.len() as f64 * 3.0 * 384.0 * 384.0 * 4.0 / 1_048_576.0
    );
    // Inference over the chunk, sequential (the only path today)
    let t = Instant::now();
    for tensor in tensors {
        std::hint::black_box(clip.encode_preprocessed(tensor).expect("infer"));
    }
    println!("  chunk inference (sequential) {:.2} s", t.elapsed().as_secs_f64());

    // Batch-dimension probe
    for b in [1usize, 8, 16] {
        let t = Instant::now();
        match clip.probe_batch_dim(b) {
            Ok(rows) => println!(
                "  batch dim {b}: OK, {rows} embeddings in {:.0} ms ({:.0} ms/image)",
                t.elapsed().as_secs_f64() * 1e3,
                t.elapsed().as_secs_f64() * 1e3 / b as f64
            ),
            Err(e) => println!("  batch dim {b}: REJECTED ({})", e.lines().next().unwrap_or("")),
        }
    }
}

/// `batchcheck <image_dir> [n] [--batch B]`: does the batched visual call
/// (`encode_preprocessed_batch`, what the index build uses) give the same
/// embedding per image as the one-image call? Prints the cosine between the
/// two for every image, by position in its batch. Anything well below 1.0
/// means the indexed rows are not the image's real embedding.
fn batchcheck_mode(dir: &Path, n: usize, batch: usize) {
    let Some(model_dir) = model_dir() else {
        println!("batchcheck: SKIPPED (no model)");
        return;
    };
    let clip = ClipModel::load(&model_dir).expect("load clip");
    let mut images = images_in(dir);
    images.truncate(n);
    println!("batchcheck: {} images, batch {batch}", images.len());
    let cos = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
    let mut worst = 1.0f32;
    for chunk in images.chunks(batch.max(1)) {
        let tensors: Vec<Vec<f32>> = chunk.iter().map(|(_, p)| preprocess_image(p).expect("preprocess")).collect();
        let single: Vec<Vec<f32>> =
            tensors.iter().map(|t| clip.encode_preprocessed(t.clone()).expect("single")).collect();
        let batched = clip.encode_preprocessed_batch(tensors).expect("batched");
        for (pos, ((rel, _), (s, b))) in chunk.iter().zip(single.iter().zip(&batched)).enumerate() {
            let c = cos(s, b);
            worst = worst.min(c);
            // Which single-image embedding does this batched row look like most?
            let (nearest, nearest_cos) = single
                .iter()
                .enumerate()
                .map(|(i, v)| (i, cos(v, b)))
                .fold((0usize, f32::MIN), |best, cur| if cur.1 > best.1 { cur } else { best });
            println!(
                "  pos {pos:>2}  cos(single, batched) {c:.4}  nearest single: pos {nearest} ({nearest_cos:.4})  {rel}"
            );
        }
    }
    println!("batchcheck: worst cosine {worst:.4} ({})", if worst > 0.999 { "batched == single" } else { "MISMATCH" });
}

// ---------------------------------------------------------------------------
// bench: index load + search shapes
// ---------------------------------------------------------------------------

fn bench_mode(scratch: &Path, n: usize) {
    std::fs::create_dir_all(scratch).unwrap();
    let flat = synthetic_flat(n, 0xB0B);

    // The real index: append in batches of 16 (the build's shape), reopen
    // (load + scan + match by content), search full and prefix-scoped. The
    // photos are tiny unique files, so hashing them costs next to nothing.
    const MODELS: IndexModels =
        IndexModels { dimension: DIM as u32, image: 0xC11F, text: None, text_dimension: TEXT_DIM as u32 };
    let details = scratch.join("details.json");
    let _ = std::fs::remove_file(&details);
    let folder = scratch.join("index_folder");
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    {
        for (r, key) in flat.keys.iter().enumerate() {
            let path = folder.join(key);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, r.to_le_bytes()).unwrap();
        }
        let (mut index, _) = MediaIndex::open(&folder, Some(details.clone()), MODELS);
        let pending = index.reconcile(&discover_images(&folder)).pending;
        assert_eq!(pending.len(), n);
        let t = Instant::now();
        for (c, chunk) in pending.chunks(16).enumerate() {
            let rows: Vec<_> =
                chunk.iter().enumerate().map(|(i, img)| (img.clone(), flat.row(c * 16 + i).to_vec())).collect();
            index.append_batch(&rows, &[]).expect("append");
        }
        println!("append {n} rows in batches of 16 (one fsync each): {:.2} s", t.elapsed().as_secs_f64());
    }
    let v5_len = std::fs::metadata(vectors_path(&folder)).unwrap().len();
    reset_peak();
    let base = live_mb();
    let t = Instant::now();
    let walk = discover_images(&folder);
    let (mut index, report) = MediaIndex::open(&folder, Some(details.clone()), MODELS);
    assert!(index.reconcile(&walk).pending.is_empty());
    let v5_load = t.elapsed().as_secs_f64();
    let v5_resident = live_mb() - base;
    let v5_peak = peak_mb() - base;
    assert!(report.set_aside.is_none() && report.gaps.is_empty() && report.truncated_bytes == 0, "{report:?}");
    assert_eq!(index.len(), n);
    let mut rng = Rng(7);
    let q = unit_vec(&mut rng, DIM);
    let t = Instant::now();
    for _ in 0..10 {
        std::hint::black_box(index.search(&q, &RowFilter::All, 7));
    }
    let v5_search = t.elapsed().as_secs_f64() * 1e3 / 10.0;
    let scoped = RowFilter::Prefixes(vec!["outfit/casual/".into()]);
    let t = Instant::now();
    for _ in 0..10 {
        std::hint::black_box(index.search(&q, &scoped, 7));
    }
    let v5_prefix = t.elapsed().as_secs_f64() * 1e3 / 10.0;
    drop(index);
    println!(
        "real index at {n} rows: file {:.1} MB ({:.0} B/row) | walk + open + match {:.3} s | resident {:.0} MB (peak {:.0} MB) | search top-7 full {:.2} ms | prefix {:.2} ms",
        v5_len as f64 / 1e6,
        v5_len as f64 / n as f64,
        v5_load,
        v5_resident,
        v5_peak,
        v5_search,
        v5_prefix
    );
    let _ = std::fs::remove_dir_all(&folder);

    // Flat binary prototype (what the v5 numbers were predicted from)
    let bin = scratch.join("flat.bin");
    {
        use std::io::Write;
        let f = std::fs::File::create(&bin).unwrap();
        let mut w = std::io::BufWriter::with_capacity(8 << 20, f);
        for r in 0..n {
            let k = flat.keys[r].as_bytes();
            w.write_all(&(k.len() as u16).to_le_bytes()).unwrap();
            w.write_all(k).unwrap();
            w.write_all(&(r as u64).to_le_bytes()).unwrap();
            w.write_all(&(0i64).to_le_bytes()).unwrap();
            for x in flat.row(r) {
                w.write_all(&x.to_le_bytes()).unwrap();
            }
        }
        w.flush().unwrap();
    }
    let bin_len = std::fs::metadata(&bin).unwrap().len();
    reset_peak();
    let base = live_mb();
    let t = Instant::now();
    let bytes = std::fs::read(&bin).unwrap();
    let mut rows = Vec::with_capacity(n * DIM);
    let mut keys = Vec::with_capacity(n);
    let mut off = 0usize;
    while off < bytes.len() {
        let kl = u16::from_le_bytes([bytes[off], bytes[off + 1]]) as usize;
        off += 2;
        keys.push(String::from_utf8_lossy(&bytes[off..off + kl]).into_owned());
        off += kl + 16;
        for i in 0..DIM {
            let b = &bytes[off + i * 4..off + i * 4 + 4];
            rows.push(f32::from_le_bytes([b[0], b[1], b[2], b[3]]));
        }
        off += DIM * 4;
    }
    drop(bytes);
    let bin_load = t.elapsed().as_secs_f64();
    let loaded = Flat { dim: DIM, rows, keys };
    let bin_resident = live_mb() - base;
    let bin_peak = peak_mb() - base;
    let t = Instant::now();
    for _ in 0..10 {
        std::hint::black_box(top_k_rows(&loaded, &q, 0..n, 7));
    }
    let full_search = t.elapsed().as_secs_f64() * 1e3 / 10.0;
    let in_prefix: Vec<usize> = (0..n).filter(|r| loaded.keys[*r].starts_with("outfit/casual/")).collect();
    let t = Instant::now();
    for _ in 0..10 {
        std::hint::black_box(top_k_rows(&loaded, &q, in_prefix.iter().copied(), 7));
    }
    let prefix_search = t.elapsed().as_secs_f64() * 1e3 / 10.0;
    println!(
        "flat binary at {n} rows: file {:.1} MB ({:.0} B/row) | load+parse {:.3} s | resident {:.0} MB (peak {:.0} MB) | search top-7 full {:.2} ms | prefix ({} rows) {:.2} ms",
        bin_len as f64 / 1e6,
        bin_len as f64 / n as f64,
        bin_load,
        bin_resident,
        bin_peak,
        full_search,
        in_prefix.len(),
        prefix_search
    );
    let _ = std::fs::remove_file(&bin);
    let _ = std::fs::remove_dir_all(&folder);
}

// ---------------------------------------------------------------------------
// walk: discovery cost
// ---------------------------------------------------------------------------

fn walk_mode(dir: &Path) {
    let t = Instant::now();
    let files = walk_files(dir);
    let walk_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let mut images = 0usize;
    let mut bytes = 0u64;
    for f in &files {
        if is_image(&f.path) && !is_reserved_media_path(&f.relative) && !is_reserved_thumbnail(&f.relative) {
            if let Ok(m) = std::fs::metadata(&f.path) {
                images += 1;
                bytes += m.len();
            }
        }
    }
    let stat_s = t.elapsed().as_secs_f64();
    println!(
        "walk {}: {} files in {:.3} s | {} images, one metadata() each in {:.3} s ({:.1} µs/image) | {:.1} GB",
        dir.display(),
        files.len(),
        walk_s,
        images,
        stat_s,
        stat_s * 1e6 / images.max(1) as f64,
        bytes as f64 / 1e9
    );
}

// ---------------------------------------------------------------------------
// index: the real streaming build on a real folder (resumable, cancellable)
// ---------------------------------------------------------------------------

/// Runs exactly what `build_media_index` runs for one folder, writing the
/// folder's own `image_vectors.bin`. `--stop-after N` cancels after N batches
/// to exercise resume; rerun without it to finish. Peak heap is reported.
fn index_mode(dir: &Path, stop_after: Option<u64>) {
    use agentic_story_lib::analysis::media_index::{build_pending, BuildOptions};
    let Some(model_dir) = model_dir() else {
        println!("index: SKIPPED (no model)");
        return;
    };
    let clip = ClipModel::load(&model_dir).expect("load clip");
    let t = Instant::now();
    let (mut index, report) = MediaIndex::open(dir, None, index_models(&clip));
    let walk = discover_images(dir);
    let found = index.reconcile(&walk);
    let pending = found.pending;
    println!(
        "index {}: open {:.0} ms ({} rows loaded, set aside={:?}, truncated {} B, {} gap(s)) | walk {} images | {} live, {} pending, {} unused rows, {} failed",
        dir.display(),
        t.elapsed().as_secs_f64() * 1e3,
        report.rows_loaded,
        report.set_aside,
        report.truncated_bytes,
        report.gaps.len(),
        walk.len(),
        index.len(),
        pending.len(),
        index.unused_rows(),
        index.failed_count()
    );
    let total = pending.len();
    let shared = std::sync::Arc::new(std::sync::RwLock::new(index));
    let opts = BuildOptions::default();
    let cancel = opts.cancel.clone();
    reset_peak();
    let base = live_mb();
    let t = Instant::now();
    let mut batches = 0u64;
    let report = build_pending(&shared, &clip, pending, &opts, |e| {
        batches += 1;
        eprint!("\r  {}/{} ({} failed) {:.0} s", e.done, e.total, e.failed, t.elapsed().as_secs_f64());
        if stop_after.is_some_and(|n| batches >= n) {
            cancel.store(true, Ordering::Relaxed);
        }
    })
    .expect("build");
    eprintln!();
    let secs = t.elapsed().as_secs_f64();
    println!(
        "  embedded {} / {} ({} failed, cancelled={}) in {:.1} s ({:.0} ms/image) | {} batches, {:.1} MB appended | peak heap +{:.0} MB | file {:.1} MB",
        report.embedded,
        total,
        report.failed,
        report.cancelled,
        secs,
        secs * 1e3 / report.embedded.max(1) as f64,
        report.batches,
        report.bytes_appended as f64 / 1e6,
        peak_mb() - base,
        std::fs::metadata(vectors_path(dir)).map(|m| m.len()).unwrap_or(0) as f64 / 1e6
    );
}

// ---------------------------------------------------------------------------
// retrieval: CLIP-only baseline on a real folder
// ---------------------------------------------------------------------------

/// Retrieval report on a real folder. CLIP-only by default; `ab` adds the
/// hybrid arms (CLIP ranking fused with a BGE-small ranking of the VLM
/// sidecar descriptions, `rrf_fuse`) and the `a photo of …` query template,
/// four columns per query, using the same fusion code the app ships.
fn retrieval_mode(photo_dir: &Path, queries_file: &Path, out: Option<PathBuf>, limit: Option<usize>, ab: bool) {
    let Some(model_dir) = model_dir() else {
        println!("retrieval: SKIPPED (no model)");
        return;
    };
    let queries: Vec<String> = std::fs::read_to_string(queries_file)
        .expect("read queries")
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect();
    let mut images = images_in(photo_dir);
    if let Some(l) = limit {
        images.truncate(l);
    }
    println!("retrieval: {} images, {} queries{}", images.len(), queries.len(), if ab { ", A/B arms on" } else { "" });
    let clip = ClipModel::load(&model_dir).expect("load clip");

    // Index in chunks of 32 so RAM stays flat (the shape Phase 2 ships).
    let t = Instant::now();
    let mut flat = Flat { dim: clip.embedding_dim(), rows: Vec::with_capacity(images.len() * DIM), keys: Vec::new() };
    for chunk in images.chunks(32) {
        let paths: Vec<PathBuf> = chunk.iter().map(|(_, p)| p.clone()).collect();
        let embs = clip.encode_image_batch(&paths).expect("encode");
        for ((rel, _), emb) in chunk.iter().zip(embs) {
            if emb.is_empty() {
                continue;
            }
            flat.rows.extend_from_slice(&emb);
            flat.keys.push(rel.clone());
        }
        eprint!("\r  indexed {}/{} ({:.0} s)", flat.n(), images.len(), t.elapsed().as_secs_f64());
    }
    eprintln!();
    println!("  indexed {} images in {:.1} s ({:.0} ms/image)", flat.n(), t.elapsed().as_secs_f64(), t.elapsed().as_secs_f64() * 1e3 / flat.n().max(1) as f64);

    // Descriptions (A/B only): one BGE vector per described photo, keyed by
    // the CLIP row, exactly what the app's text pass stores as TextVec rows.
    let mut descriptions: Vec<Option<String>> = vec![None; flat.n()];
    let mut text = Flat { dim: TEXT_DIM, rows: Vec::new(), keys: Vec::new() };
    let mut text_row_of: Vec<Option<u32>> = vec![None; flat.n()];
    let mut embedder = ab.then(|| {
        let models_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../models");
        TextEmbedder::from_registry(&models_root)
    });
    if let Some(embedder) = embedder.as_mut() {
        let t = Instant::now();
        for r in 0..flat.n() {
            let src = &images.iter().find(|(k, _)| *k == flat.keys[r]).unwrap().1;
            let Some(sidecar) = sidecar_read_path(src) else { continue };
            let Ok(content) = std::fs::read_to_string(&sidecar) else { continue };
            let desc = description_for_embedding(&content);
            if desc.is_empty() {
                continue;
            }
            match embedder.embed_text(&desc) {
                Ok(v) => {
                    text_row_of[r] = Some(text.n() as u32);
                    text.rows.extend_from_slice(&v);
                    text.keys.push(flat.keys[r].clone());
                    descriptions[r] = Some(desc);
                }
                Err(e) => eprintln!("  text embed failed for {}: {e}", flat.keys[r]),
            }
        }
        println!(
            "  described photos: {} of {} ({:.1} s); {} without a sidecar — run the app's Describing images pass first for a full A/B",
            text.n(),
            flat.n(),
            t.elapsed().as_secs_f64(),
            flat.n() - text.n()
        );
    }

    let out_path = out.unwrap_or_else(|| std::env::temp_dir().join("media_retrieval_report.html"));
    let thumbs = out_path.with_extension("thumbs");
    std::fs::create_dir_all(&thumbs).unwrap();
    let title = if ab { "CLIP vs hybrid retrieval A/B" } else { "CLIP retrieval baseline" };
    let mut html = format!("<!doctype html><meta charset=utf-8><title>{title}</title><style>body{{font:14px system-ui;background:#111;color:#ddd}}table{{border-collapse:collapse}}td,th{{vertical-align:top;padding:6px;text-align:left}}th{{color:#8cf;white-space:nowrap}}img{{height:150px;display:block}}small{{color:#999;display:block;max-width:220px}}</style><h1>{title}</h1>");
    html.push_str(&format!("<p>{} images from {}{}</p>", flat.n(), photo_dir.display(), if ab { format!(", {} with descriptions", text.n()) } else { String::new() }));
    if ab {
        html.push_str("<p>Per query, four top-7 lists. Judge which column is right; play always uses the hybrid search.</p>");
    }

    let thumb_for = |rel: &str| -> PathBuf {
        let src = &images.iter().find(|(k, _)| k == rel).unwrap().1;
        let thumb = thumbs.join(rel.replace('/', "__") + ".jpg");
        if !thumb.exists() {
            if let Ok(img) = image::open(src) {
                let _ = img.thumbnail(320, 320).to_rgb8().save(&thumb);
            }
        }
        thumb
    };

    // One column: (label, rows best first with a score to show).
    struct Column {
        label: &'static str,
        rows: Vec<(u32, f32)>,
    }

    for q in &queries {
        let t = Instant::now();
        let clip_plain = clip.encode_text(&clip_query_text(q, false)).expect("encode text");
        let clip_templ = clip.encode_text(&clip_query_text(q, true)).expect("encode text");
        let pool = if ab { HYBRID_POOL.max(7) } else { 7 };
        let top_plain = top_k_rows(&flat, &clip_plain, 0..flat.n(), pool);
        let top_templ = top_k_rows(&flat, &clip_templ, 0..flat.n(), pool);
        let mut columns = vec![
            Column { label: "CLIP only", rows: top_plain.iter().take(7).copied().collect() },
            Column { label: "CLIP + template", rows: top_templ.iter().take(7).copied().collect() },
        ];
        let mut text_top: Vec<(u32, f32)> = Vec::new();
        if let Some(embedder) = embedder.as_mut() {
            let tq = embedder.embed_text(q).expect("embed query");
            // Text ranking in CLIP-row ids.
            text_top = top_k_rows(&text, &tq, 0..text.n(), pool)
                .into_iter()
                .map(|(tr, s)| (flat.keys.iter().position(|k| *k == text.keys[tr as usize]).unwrap() as u32, s))
                .collect();
            let text_ids: Vec<u32> = text_top.iter().map(|(r, _)| *r).collect();
            for (label, clip_top) in [("Hybrid", &top_plain), ("Hybrid + template", &top_templ)] {
                let clip_ids: Vec<u32> = clip_top.iter().map(|(r, _)| *r).collect();
                let fused = rrf_fuse(&[&clip_ids, &text_ids], RRF_K);
                columns.push(Column { label, rows: fused.into_iter().take(7).collect() });
            }
        }

        println!("\n  [{q}] ({:.1} ms)", t.elapsed().as_secs_f64() * 1e3);
        for c in &columns {
            println!("    {}:", c.label);
            for (r, s) in &c.rows {
                println!("      {s:.3}  {}", flat.keys[*r as usize]);
            }
        }
        if ab && columns.len() == 4 {
            let a: std::collections::HashSet<u32> = columns[0].rows.iter().map(|(r, _)| *r).collect();
            let h: std::collections::HashSet<u32> = columns[2].rows.iter().map(|(r, _)| *r).collect();
            println!("    overlap CLIP-only ∩ hybrid: {} of 7", a.intersection(&h).count());
            println!("    text-only top-7 (reference):");
            for (r, s) in text_top.iter().take(7) {
                println!("      {s:.3}  {}", flat.keys[*r as usize]);
            }
        }

        html.push_str(&format!("<h2>{}</h2><table>", html_escape(q)));
        for c in &columns {
            html.push_str(&format!("<tr><th>{}</th>", c.label));
            for (r, s) in &c.rows {
                let rel = &flat.keys[*r as usize];
                let desc = descriptions[*r as usize]
                    .as_deref()
                    .map(|d| d.chars().take(140).collect::<String>())
                    .unwrap_or_default();
                html.push_str(&format!(
                    "<td><img src=\"{}\"><small>{:.3} · {}</small><small>{}</small></td>",
                    thumb_for(rel).display(),
                    s,
                    html_escape(rel),
                    html_escape(&desc)
                ));
            }
            html.push_str("</tr>");
        }
        html.push_str("</table>");
    }
    std::fs::write(&out_path, html).expect("write report");
    println!("\n  report: {}", out_path.display());
}

/// Time the VLM's per-photo preparation (`vlm::prepare_image`: decode +
/// EXIF orientation + Lanczos3 shrink to 1024 + JPEG q95) — the step that
/// took ~10 s per 12 MP photo in a dev build before the image crates were
/// optimized in `profile.dev`. Run WITHOUT `--release` to measure dev.
fn vlmprep_mode(dir: &Path, n: usize) {
    let images: Vec<_> = images_in(dir).into_iter().take(n).collect();
    let build = if cfg!(debug_assertions) { "dev" } else { "release" };
    let mut ms = Vec::new();
    for (rel, path) in &images {
        let t = Instant::now();
        let (jpeg, raw) = agentic_story_lib::analysis::vlm::prepare_image(path).expect("prepare");
        let took = t.elapsed().as_secs_f64() * 1e3;
        println!("  {rel}: {:.0} ms ({} KB -> {} KB)", took, raw / 1024, jpeg.len() / 1024);
        ms.push(took);
    }
    summary(&format!("vlm prepare_image ({build} build)"), ms);
}

/// Diagnose hybrid search on real index files (copies — never touches the
/// originals, so the app can keep running): the description-vector ranking
/// for `query` across the given folders, each hit's similarity, and whether
/// each hit's stored vector was built from that photo's own sidecar (stored
/// blake3 hash == hash of the sidecar on disk). Also the image-search top 10.
/// `hybriddebug … --not "<terms>"`: for each penalty strength, the top 7 on
/// each side with every photo's similarity to the strongest negative term —
/// the numeric read-out behind the tester's strength sliders.
fn negative_sweep(query: &str, terms: &[String], folders: &[PathBuf]) {
    let Some(model_dir) = model_dir() else {
        println!("hybriddebug --not: SKIPPED (no model)");
        return;
    };
    let clip = ClipModel::load(&model_dir).expect("load clip");
    let models_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../models");
    let mut embedder = TextEmbedder::from_registry(&models_root);
    let cq = clip.encode_text(query).expect("clip query");
    let tq = embedder.embed_text(query).expect("embed query");
    let cneg: Vec<Vec<f32>> = terms.iter().map(|t| clip.encode_text(t).expect("clip term")).collect();
    let tneg: Vec<Vec<f32>> = terms.iter().map(|t| embedder.embed_text(t).expect("embed term")).collect();
    let models = index_models(&clip);
    let indexes: Vec<(PathBuf, MediaIndex)> =
        folders.iter().map(|folder| (folder.clone(), MediaIndex::snapshot(folder, models))).collect();
    let short = |folder: &Path, key: &str| {
        let f = folder.display().to_string();
        let tail: Vec<&str> = f.rsplit('/').take(2).collect();
        format!("{}/{}/{key}", tail[1], tail[0])
    };
    println!("query {query:?}, media_not {terms:?}");

    // Separation check (diagnosis only): split photos by whether their
    // description mentions a child word, and compare their similarity to the
    // negative term on each side. If the two groups overlap heavily, no
    // weight can filter by this term.
    let child_words = ["child", "children", "kid", "kids", "boy", "boys", "girl", "girls", "toddler", "baby", "babies", "infant"];
    let mut groups: [[Vec<f32>; 2]; 2] = Default::default(); // [side][mentions]
    for (folder, index) in &indexes {
        for (row, path, _) in index.text_candidates() {
            let key = index.key(row).to_string();
            let real = folder.join(&key);
            let _ = path;
            let Some(text) = sidecar_read_path(&real).and_then(|p| std::fs::read_to_string(p).ok()) else { continue };
            let lower = text.to_lowercase();
            let mentions = lower
                .split(|c: char| !c.is_alphanumeric())
                .any(|w| child_words.contains(&w));
            let img = index.clip_negative_score(row, &cneg);
            groups[0][mentions as usize].push(img);
            let rows = index.search_text_with_negative(&tq, &tneg, 0.0, &RowFilter::Prefixes(vec![key.clone()]), 1);
            if let Some(&(_, _, _, n)) = rows.first() {
                groups[1][mentions as usize].push(n);
            }
        }
    }
    let pct = |v: &mut Vec<f32>, p: f64| -> f32 {
        if v.is_empty() { return f32::NAN; }
        v.sort_by(|a, b| a.partial_cmp(b).unwrap());
        v[((v.len() - 1) as f64 * p).round() as usize]
    };
    for (s, side) in ["image", "description"].iter().enumerate() {
        let (mut no, mut yes) = (groups[s][0].clone(), groups[s][1].clone());
        println!(
            "  {side:<11} similarity to {terms:?}:  WITH child words n={:<4} p10 {:.3}  p50 {:.3}  p90 {:.3}   WITHOUT n={:<4} p10 {:.3}  p50 {:.3}  p90 {:.3}",
            yes.len(), pct(&mut yes, 0.1), pct(&mut yes, 0.5), pct(&mut yes, 0.9),
            no.len(), pct(&mut no, 0.1), pct(&mut no, 0.5), pct(&mut no, 0.9),
        );
    }

    for weight in [0.3f32, 0.6, 1.0, 1.5, 2.0] {
        for side in ["image", "description"] {
            let mut hits: Vec<(f32, f32, f32, String)> = Vec::new(); // adjusted, pos, neg, key
            for (folder, index) in &indexes {
                let rows = if side == "image" {
                    index.search_with_negative(&cq, &cneg, weight, &RowFilter::All, 7)
                } else {
                    index.search_text_with_negative(&tq, &tneg, weight, &RowFilter::All, 7)
                };
                for (r, adj, pos, neg) in rows {
                    hits.push((adj, pos, neg, short(folder, index.key(r))));
                }
            }
            hits.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
            println!("\n  strength {weight:.1} · {side} side (top 7: adjusted = query − strength × not):");
            for (adj, pos, neg, key) in hits.iter().take(7) {
                println!("    {adj:+.3}  query {pos:.3}  not {neg:.3}  {key}");
            }
        }
    }
}

fn hybriddebug_mode(query: &str, folders: &[PathBuf], find: Option<&str>) {
    let Some(model_dir) = model_dir() else {
        println!("hybriddebug: SKIPPED (no model)");
        return;
    };
    let clip = ClipModel::load(&model_dir).expect("load clip");
    let models_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../models");
    let mut embedder = TextEmbedder::from_registry(&models_root);
    let tq = embedder.embed_text(query).expect("embed query");
    let cq = clip.encode_text(query).expect("clip query");
    let models = index_models(&clip);

    let mut text_hits: Vec<(f32, String, String, bool)> = Vec::new(); // sim, folder, key, hash_ok
    let mut clip_hits: Vec<(f32, String, String)> = Vec::new();
    let mut set = MediaIndexSet::new();
    for folder in folders {
        let index = MediaIndex::snapshot(folder, models);
        println!("{}: {} live photos, {} with description vectors", folder.display(), index.len(), index.text_rows());
        let stored: std::collections::HashMap<u32, Option<[u8; 16]>> =
            index.text_candidates().into_iter().map(|(r, _, h)| (r, h)).collect();
        // `--find` ranks every photo so the named one's place is known.
        let pool = if find.is_some() { index.len() } else { 30 };
        for (row, sim) in index.search_text(&tq, &RowFilter::All, pool) {
            let key = index.key(row).to_string();
            let real = folder.join(&key);
            let hash_ok = sidecar_read_path(&real)
                .and_then(|p| std::fs::read(p).ok())
                .map(|bytes| caption_of(&bytes).map(|(hash, _)| hash) == stored.get(&row).copied().flatten())
                .unwrap_or(false);
            text_hits.push((sim, folder.display().to_string(), key, hash_ok));
        }
        for (row, sim) in index.search(&cq, &RowFilter::All, pool) {
            clip_hits.push((sim, folder.display().to_string(), index.key(row).to_string()));
        }
        set.insert(std::sync::Arc::new(std::sync::RwLock::new(index)));
    }
    // What play gets: the app's own hybrid search over the same indexes.
    let opts = SearchOptions {
        negative_terms: &[],
        image_negative_weight: 0.0,
        hybrid: Some(HybridText { query: &tq, negatives: &[], negative_weight: 0.0, rrf_weight: TEXT_RRF_WEIGHT }),
        template: false,
    };
    let fused = set.search(&clip, query, 7, &[], &opts).expect("hybrid search");
    println!("\nHybrid top 7 for {query:?} (app search code):");
    for (i, r) in fused.iter().enumerate() {
        println!(
            "  {}. {}  fused {:.4}  img #{}  desc #{}",
            i + 1,
            r.filename,
            r.fused_score.unwrap_or(f32::NAN),
            r.clip_rank.map(|n| n.to_string()).unwrap_or("—".into()),
            r.text_rank.map(|n| n.to_string()).unwrap_or("—".into())
        );
    }
    text_hits.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    clip_hits.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    if let Some(name) = find {
        let place = |hits: Vec<(f32, &String)>| match hits.iter().position(|(_, k)| k.ends_with(name)) {
            Some(i) => format!("rank {} of {}, similarity {:.3} (top 1: {:.3}, rank 30: {:.3})", i + 1, hits.len(), hits[i].0, hits[0].0, hits.get(29).map(|h| h.0).unwrap_or(f32::NAN)),
            None => "not found".to_string(),
        };
        println!("\n{name} for {query:?}:");
        println!("  image search:       {}", place(clip_hits.iter().map(|h| (h.0, &h.2)).collect()));
        println!("  description search: {}", place(text_hits.iter().map(|h| (h.0, &h.2)).collect()));
    }
    println!("\nDescription search for {query:?} (top 15):");
    for (i, (sim, folder, key, ok)) in text_hits.iter().take(15).enumerate() {
        let short = folder.rsplit('/').take(2).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("/");
        println!("  {:>2}. {sim:.3}  {}  {short}/{key}", i + 1, if *ok { "vector=own sidecar" } else { "VECTOR/SIDECAR MISMATCH" });
    }
    println!("\nImage search for {query:?} (top 10):");
    for (i, (sim, folder, key)) in clip_hits.iter().take(10).enumerate() {
        let short = folder.rsplit('/').take(2).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("/");
        println!("  {:>2}. {sim:.3}  {short}/{key}", i + 1);
    }
}

// ---------------------------------------------------------------------------
// embedbake — text-embedder bake-off (plan: one better embedder for every
// text search). Every candidate embeds the same photo descriptions (and,
// with --memory, the same memory frames) through the app's `TextEmbedder`,
// then each query is scored on the Media Search Tester's label set
// (`userdata/search_eval/<scope>.json`): precision@7, MRR, recall@30 for the
// description-only ranking and for hybrid (RRF with the folder's real CLIP
// index). Cost per model: load time, descriptions/s, query ms (cold, warm
// p50/p95 against the 500 ms search bar), resident RAM.
// ---------------------------------------------------------------------------

#[derive(serde::Deserialize)]
struct LabelSet {
    queries: Vec<LabelQuery>,
}

#[derive(serde::Deserialize)]
struct LabelQuery {
    query: String,
    #[serde(default)]
    negative: Option<String>,
    correct: Vec<String>,
    #[serde(default)]
    pool: Vec<String>,
}

struct Arm {
    label: &'static str,
    model: PathBuf,
    tokenizer: PathBuf,
    spec: EmbedModelSpec,
}

/// Candidate embedders present under `models/embeddings/` (missing files
/// are skipped, so the bake-off runs on whatever is downloaded).
fn embed_arms() -> Vec<Arm> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../models/embeddings");
    let bge_m = root.join("bge-small-en-v1.5.onnx");
    let bge_t = root.join("bge-small-en-v1.5_tokenizer.json");
    let qwen = root.join("qwen3-embedding-0.6b");
    let gemma = root.join("embeddinggemma-2");
    let arms = vec![
        Arm { label: "bge-small (shipped, fixed 512 pad)", model: bge_m.clone(), tokenizer: bge_t.clone(), spec: EmbedModelSpec::bge_small() },
        Arm {
            label: "bge-small, dynamic padding",
            model: bge_m,
            tokenizer: bge_t,
            spec: EmbedModelSpec { fixed_padding: false, ..EmbedModelSpec::bge_small() },
        },
        Arm { label: "qwen3-0.6b int8 (1024)", model: qwen.join("model_int8.onnx"), tokenizer: qwen.join("tokenizer.json"), spec: EmbedModelSpec::qwen3_embedding_0_6b(1024) },
        Arm { label: "qwen3-0.6b int8 (MRL 512)", model: qwen.join("model_int8.onnx"), tokenizer: qwen.join("tokenizer.json"), spec: EmbedModelSpec::qwen3_embedding_0_6b(512) },
        Arm { label: "qwen3-0.6b fp32 (1024)", model: qwen.join("model.onnx"), tokenizer: qwen.join("tokenizer.json"), spec: EmbedModelSpec::qwen3_embedding_0_6b(1024) },
        Arm {
            // Qwen's docs recommend a task-specific instruction; the default
            // is the generic web-search one.
            label: "qwen3-0.6b fp32, photo instruction",
            model: qwen.join("model.onnx"),
            tokenizer: qwen.join("tokenizer.json"),
            spec: EmbedModelSpec {
                query_prefix: "Instruct: Given a short request for a photo, retrieve descriptions of photos that show what is requested\nQuery:".into(),
                ..EmbedModelSpec::qwen3_embedding_0_6b(1024)
            },
        },
        Arm { label: "embeddinggemma-2 fp32 (768)", model: gemma.join("model.onnx"), tokenizer: gemma.join("tokenizer.json"), spec: EmbedModelSpec::embedding_gemma_2(768) },
        Arm { label: "embeddinggemma-2 fp32 (MRL 256)", model: gemma.join("model.onnx"), tokenizer: gemma.join("tokenizer.json"), spec: EmbedModelSpec::embedding_gemma_2(256) },
        Arm { label: "embeddinggemma-2 int8 (768)", model: gemma.join("int8/model.onnx"), tokenizer: gemma.join("tokenizer.json"), spec: EmbedModelSpec::embedding_gemma_2(768) },
    ];
    arms.into_iter().filter(|a| a.model.exists() && a.tokenizer.exists()).collect()
}

/// A label path is content-root-relative (`characters/x/media/a.jpg`); a
/// harness key is the photo's full path.
fn label_matches(label: &str, key: &str) -> bool {
    label == key || key.ends_with(&format!("/{label}"))
}

struct QueryScore {
    precision7: f64,
    mrr: f64,
    recall30: f64,
}

fn score_ranking(ranked_keys: &[&str], correct: &[String]) -> Option<QueryScore> {
    if correct.is_empty() {
        return None;
    }
    let hit = |k: &str| correct.iter().any(|c| label_matches(c, k));
    let top7 = ranked_keys.iter().take(7).filter(|k| hit(k)).count();
    let first = ranked_keys.iter().take(30).position(|k| hit(k));
    let found30 = ranked_keys.iter().take(30).filter(|k| hit(k)).count();
    Some(QueryScore {
        precision7: top7 as f64 / 7.0,
        mrr: first.map(|i| 1.0 / (i as f64 + 1.0)).unwrap_or(0.0),
        recall30: found30 as f64 / correct.len() as f64,
    })
}

const SEARCH_BAR_MS: f64 = 500.0;

/// RRF with the description side weighted `w`× the image side:
/// `score = 1/(k + rank_clip) + w/(k + rank_desc)`.
fn weighted_rrf(clip: &[&str], desc: &[&str], w: f64) -> Vec<String> {
    let mut scores: std::collections::HashMap<&str, f64> = std::collections::HashMap::new();
    for (i, k) in clip.iter().enumerate() {
        *scores.entry(k).or_default() += 1.0 / (RRF_K as f64 + i as f64 + 1.0);
    }
    for (i, k) in desc.iter().enumerate() {
        *scores.entry(k).or_default() += w / (RRF_K as f64 + i as f64 + 1.0);
    }
    let mut out: Vec<(&str, f64)> = scores.into_iter().collect();
    out.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.0.cmp(b.0)));
    out.into_iter().map(|(k, _)| k.to_string()).collect()
}

/// Process resident set in MB (`ps`): the ONNX session's weights live
/// outside the Rust allocator, so `live_mb` misses them.
fn rss_mb() -> f64 {
    std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|kb| kb / 1024.0)
        .unwrap_or(0.0)
}

#[allow(clippy::too_many_arguments)]
fn embedbake_mode(
    folders: &[PathBuf],
    labels: Option<PathBuf>,
    queries_file: Option<PathBuf>,
    memory: Option<PathBuf>,
    mem_queries_file: Option<PathBuf>,
    out: Option<PathBuf>,
    limit: Option<usize>,
    arms_filter: Option<String>,
    sidecars: Option<PathBuf>,
) {
    // `--sidecars <root>`: read descriptions from a scratch describe run
    // (`<root>/<content-relative folder>/<rel>.txt`) instead of the real
    // sidecars, so a prompt experiment is scored on the same labels.
    let content_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").canonicalize().unwrap();
    let scratch_dir = |folder: &Path| -> Option<PathBuf> {
        let root = sidecars.as_ref()?;
        let rel = folder
            .canonicalize()
            .ok()
            .and_then(|f| f.strip_prefix(&content_root).ok().map(Path::to_path_buf))
            .unwrap_or_else(|| PathBuf::from(folder.file_name().unwrap_or_default()));
        Some(root.join(rel))
    };
    let mut without_scratch = 0usize;
    let Some(model_dir) = model_dir() else {
        println!("embedbake: SKIPPED (no CLIP model)");
        return;
    };
    let arms: Vec<Arm> = embed_arms()
        .into_iter()
        .filter(|a| arms_filter.as_deref().map_or(true, |f| a.label.contains(f)))
        .collect();
    if arms.is_empty() {
        println!("embedbake: SKIPPED (no embedding models under models/embeddings)");
        return;
    }

    // Queries: the label set's, plus --queries lines, else a built-in list.
    let label_set: Option<LabelSet> = labels.as_ref().map(|p| {
        serde_json::from_str(&std::fs::read_to_string(p).expect("read labels")).expect("parse labels")
    });
    let mut queries: Vec<LabelQuery> = label_set.map(|s| s.queries).unwrap_or_default();
    if let Some(qf) = &queries_file {
        for line in std::fs::read_to_string(qf).expect("read queries").lines() {
            let q = line.trim();
            if !q.is_empty() && !q.starts_with('#') && !queries.iter().any(|l| l.query == q) {
                queries.push(LabelQuery { query: q.to_string(), negative: None, correct: vec![], pool: vec![] });
            }
        }
    }
    if queries.is_empty() {
        for q in ["city", "a woman looking away from the camera", "eating at a table", "night", "close-up of a face", "a child playing", "a dog", "snow", "beach", "someone holding a phone", "a car on a street", "a group of people"] {
            queries.push(LabelQuery { query: q.to_string(), negative: None, correct: vec![], pool: vec![] });
        }
    }
    // Every folder's real CLIP index (a character root, a story folder —
    // the same set the app searches at once), opened from scratch copies
    // like hybriddebug. Photos are keyed by full path so two folders with
    // the same relative layout stay distinct.
    let clip = ClipModel::load(&model_dir).expect("load clip");
    let clip_queries: Vec<Vec<f32>> = queries.iter().map(|q| clip.encode_text(&q.query).expect("clip query")).collect();
    // Described photos: (full path, description for embedding, full description).
    let mut docs: Vec<(String, String, String)> = Vec::new();
    // Per query, every folder's CLIP hits (full path, score); cut globally below.
    let mut clip_hits: Vec<Vec<(String, f32)>> = vec![Vec::new(); queries.len()];
    let models = index_models(&clip);
    for folder in folders {
        let index = MediaIndex::snapshot(folder, models);
        assert!(!index.is_empty(), "{} has no image vectors (run the app on it first)", folder.display());
        let full = |key: &str| folder.join(key).display().to_string();
        let scratch = scratch_dir(folder);
        for (row, _, _) in index.text_candidates() {
            if limit.is_some_and(|l| docs.len() >= l) {
                break;
            }
            let key = index.key(row).to_string();
            let source = match &scratch {
                Some(dir) => {
                    let p = sidecar_read_path(&dir.join(&key));
                    if p.is_none() {
                        without_scratch += 1;
                    }
                    p
                }
                None => sidecar_read_path(&folder.join(&key)),
            };
            let Some(text) = source.and_then(|p| std::fs::read_to_string(p).ok()) else { continue };
            docs.push((full(&key), description_for_embedding(&text), text));
        }
        for (qi, cq) in clip_queries.iter().enumerate() {
            for (r, s) in index.search(cq, &RowFilter::All, HYBRID_POOL) {
                clip_hits[qi].push((full(index.key(r)), s));
            }
        }
    }
    // A label file can span several scopes; a labelled query whose correct
    // photos all live elsewhere says nothing about these folders.
    queries.retain(|q| q.correct.is_empty() || q.correct.iter().any(|c| docs.iter().any(|(k, _, _)| label_matches(c, k))));
    let labelled = queries.iter().filter(|q| !q.correct.is_empty()).count();
    let folder_list: Vec<String> = folders.iter().map(|f| f.display().to_string()).collect();
    println!(
        "embedbake: {} described photos in {}, {} queries ({labelled} labelled), {} embedders{}",
        docs.len(),
        folder_list.join(" + "),
        queries.len(),
        arms.len(),
        sidecars
            .as_ref()
            .map(|r| format!(" · descriptions from {} ({without_scratch} photos had none there and were skipped)", r.display()))
            .unwrap_or_default()
    );
    let clip_rankings: Vec<Vec<String>> = queries
        .iter()
        .enumerate()
        .map(|(qi, _)| {
            let mut hits = std::mem::take(&mut clip_hits[qi]);
            hits.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
            hits.into_iter().take(HYBRID_POOL).map(|(k, _)| k).collect()
        })
        .collect();
    // The image side on its own, as a reference line for the summary.
    let clip_scores: Vec<QueryScore> = queries
        .iter()
        .zip(&clip_rankings)
        .filter_map(|(q, ranking)| {
            let refs: Vec<&str> = ranking.iter().map(String::as_str).collect();
            score_ranking(&refs, &q.correct)
        })
        .collect();
    if labelled > 0 {
        let n = clip_scores.len() as f64;
        println!(
            "  CLIP only (image side): precision@7 {:.3} · MRR {:.3} · recall@30 {:.3}",
            clip_scores.iter().map(|s| s.precision7).sum::<f64>() / n,
            clip_scores.iter().map(|s| s.mrr).sum::<f64>() / n,
            clip_scores.iter().map(|s| s.recall30).sum::<f64>() / n
        );
        for q in &queries {
            let in_folder = q.correct.iter().filter(|c| docs.iter().any(|(k, _, _)| label_matches(c, k))).count();
            println!("  [{}] {} correct, {} of them described photos in this folder", q.query, q.correct.len(), in_folder);
        }
    }

    // Memory frames (optional): a read-only scratch copy of the store.
    let mut mem_docs: Vec<(String, String)> = Vec::new(); // (kind, text as recall embeds it)
    let mut mem_queries: Vec<String> = Vec::new();
    if let Some(store_path) = &memory {
        use agentic_story_lib::memory::frame::FrameStatus;
        use agentic_story_lib::memory::search::semantic::PRE_TRUNCATE_CHARS;
        let copy_dir = std::env::temp_dir().join(format!("embedbake_mem_{}", std::process::id()));
        std::fs::create_dir_all(&copy_dir).unwrap();
        let copy = copy_dir.join(store_path.file_name().unwrap());
        std::fs::copy(store_path, &copy).expect("copy store");
        let store = agentic_story_lib::memory::MemoryStore::open_read_only(&copy).expect("open store copy");
        for f in store.frames() {
            if f.status != FrameStatus::Active {
                continue;
            }
            let Some(text) = f.search_text.as_deref().filter(|t| !t.is_empty()) else { continue };
            mem_docs.push((f.kind.clone().unwrap_or_default(), text.chars().take(PRE_TRUNCATE_CHARS).collect()));
        }
        drop(store);
        let _ = std::fs::remove_dir_all(&copy_dir);
        mem_queries = mem_queries_file
            .as_ref()
            .map(|p| std::fs::read_to_string(p).expect("read memory queries").lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty() && !l.starts_with('#')).collect())
            .unwrap_or_else(|| vec!["what did we talk about last time".into(), "something that made you laugh".into(), "a promise".into(), "where we first met".into(), "what you are afraid of".into()]);
        println!("  memory: {} active frames with text from {}, {} queries", mem_docs.len(), store_path.display(), mem_queries.len());
    }

    let out_path = out.unwrap_or_else(|| PathBuf::from("embedbake_report.html"));
    let mut html = String::from("<!doctype html><meta charset=utf-8><title>Text embedder bake-off</title><style>body{font:14px system-ui;background:#111;color:#ddd}table{border-collapse:collapse}td,th{vertical-align:top;padding:6px;text-align:left}th{color:#8cf;white-space:nowrap}img{height:120px;display:block}small{color:#999;display:block;max-width:180px}td.ok img{outline:4px solid #4c4}td.bad img{outline:4px solid #c44}pre{color:#bbb;white-space:pre-wrap}</style><h1>Text embedder bake-off</h1>");
    html.push_str(&format!("<p>{} described photos from {} · {} queries ({labelled} labelled) · search bar {SEARCH_BAR_MS} ms per query</p>", docs.len(), html_escape(&folder_list.join(" + ")), queries.len()));
    let thumb = |key: &str| key.to_string();

    struct ArmResult {
        label: String,
        dim: usize,
        load_s: f64,
        docs_per_s: f64,
        cold_ms: f64,
        warm_p50: f64,
        warm_p95: f64,
        ram_mb: f64,
        desc: Option<(f64, f64, f64)>,   // mean precision@7, MRR, recall@30
        hybrid: Option<(f64, f64, f64)>,
        per_query: Vec<(Vec<String>, Vec<String>)>, // (desc top, hybrid top) keys
        mem_top: Vec<Vec<(usize, f32)>>,           // per memory query: (doc idx, score)
    }
    let mut results: Vec<ArmResult> = Vec::new();

    for arm in &arms {
        println!("\n== {}", arm.label);
        let ram_before = rss_mb();
        let mut embedder = TextEmbedder::with_spec(arm.model.clone(), arm.tokenizer.clone(), arm.spec.clone());
        let t = Instant::now();
        let cold = {
            let t0 = Instant::now();
            if let Err(e) = embedder.embed_query("warm up") {
                println!("  FAILED to load/embed: {e}");
                continue;
            }
            t0.elapsed().as_secs_f64() * 1e3
        };
        let load_s = t.elapsed().as_secs_f64();
        let dim = embedder.dimension();

        // Documents.
        let t = Instant::now();
        let mut flat = Flat { dim, rows: Vec::with_capacity(docs.len() * dim), keys: Vec::new() };
        for (i, (key, text, _)) in docs.iter().enumerate() {
            match embedder.embed_document(text) {
                Ok(v) => {
                    flat.rows.extend_from_slice(&v);
                    flat.keys.push(key.clone());
                }
                Err(e) => println!("  embed failed for {key}: {e}"),
            }
            if i % 100 == 99 {
                eprint!("\r  embedded {}/{} ({:.0} s)", i + 1, docs.len(), t.elapsed().as_secs_f64());
            }
        }
        eprintln!();
        let docs_per_s = flat.n() as f64 / t.elapsed().as_secs_f64().max(1e-9);
        // Resident growth while this model is loaded (the previous arm's
        // session is dropped before the next loads, so this is per model).
        let ram_mb = rss_mb() - ram_before;

        // Queries: timing (warm) + rankings + scores.
        let mut warm: Vec<f64> = Vec::new();
        let mut desc_scores: Vec<QueryScore> = Vec::new();
        let mut hyb_scores: Vec<QueryScore> = Vec::new();
        // Description-weight sweep (plan Phase D): RRF where the description
        // side's reciprocal rank counts `w` times the image side's.
        const DESC_WEIGHTS: [f64; 5] = [1.0, 1.5, 2.0, 3.0, 5.0];
        let mut sweep: Vec<Vec<QueryScore>> = (0..DESC_WEIGHTS.len()).map(|_| Vec::new()).collect();
        let mut per_query = Vec::new();
        for (qi, q) in queries.iter().enumerate() {
            let t0 = Instant::now();
            let qv = embedder.embed_query(&q.query).expect("embed query");
            warm.push(t0.elapsed().as_secs_f64() * 1e3);
            let desc_top: Vec<String> = top_k_rows(&flat, &qv, 0..flat.n(), HYBRID_POOL).into_iter().map(|(r, _)| flat.keys[r as usize].clone()).collect();
            let desc_refs: Vec<&str> = desc_top.iter().map(String::as_str).collect();
            let clip_refs: Vec<&str> = clip_rankings[qi].iter().map(String::as_str).collect();
            let hybrid_top: Vec<String> = rrf_fuse(&[&clip_refs, &desc_refs], RRF_K).into_iter().map(|(k, _)| k.to_string()).collect();
            let desc_score = score_ranking(&desc_refs, &q.correct);
            let hyb_refs: Vec<&str> = hybrid_top.iter().map(String::as_str).collect();
            let hyb_score = score_ranking(&hyb_refs, &q.correct);
            let clip_score = score_ranking(&clip_refs, &q.correct);
            if let (Some(c), Some(d), Some(h)) = (&clip_score, &desc_score, &hyb_score) {
                println!("  [{}] precision@7  image {:.3} · description {:.3} · hybrid {:.3}", q.query, c.precision7, d.precision7, h.precision7);
            }
            for (wi, w) in DESC_WEIGHTS.iter().enumerate() {
                let weighted = weighted_rrf(&clip_refs, &desc_refs, *w);
                let refs: Vec<&str> = weighted.iter().map(String::as_str).collect();
                if let Some(s) = score_ranking(&refs, &q.correct) {
                    sweep[wi].push(s);
                }
            }
            if let Some(s) = desc_score {
                desc_scores.push(s);
            }
            if let Some(s) = hyb_score {
                hyb_scores.push(s);
            }
            per_query.push((desc_top, hybrid_top));
        }
        if !sweep[0].is_empty() {
            let line: Vec<String> = DESC_WEIGHTS
                .iter()
                .zip(&sweep)
                .map(|(w, v)| {
                    let n = v.len() as f64;
                    format!("×{w}: {:.3}/{:.3}/{:.3}", v.iter().map(|s| s.precision7).sum::<f64>() / n, v.iter().map(|s| s.mrr).sum::<f64>() / n, v.iter().map(|s| s.recall30).sum::<f64>() / n)
                })
                .collect();
            println!("  description weight sweep (p@7/MRR/r@30): {}", line.join(" · "));
        }
        let mut sorted = warm.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let (p50, p95) = (pct(&sorted, 0.5), pct(&sorted, 0.95));
        let mean3 = |v: &[QueryScore]| {
            (!v.is_empty()).then(|| {
                let n = v.len() as f64;
                (v.iter().map(|s| s.precision7).sum::<f64>() / n, v.iter().map(|s| s.mrr).sum::<f64>() / n, v.iter().map(|s| s.recall30).sum::<f64>() / n)
            })
        };

        // Memory arm.
        let mut mem_top = Vec::new();
        if !mem_docs.is_empty() {
            let t = Instant::now();
            let mut mflat = Flat { dim, rows: Vec::with_capacity(mem_docs.len() * dim), keys: Vec::new() };
            for (i, (_, text)) in mem_docs.iter().enumerate() {
                let v = embedder.embed_document(text).expect("embed frame");
                mflat.rows.extend_from_slice(&v);
                mflat.keys.push(i.to_string());
            }
            println!("  memory: {} frames embedded in {:.1} s ({:.0} frames/s)", mflat.n(), t.elapsed().as_secs_f64(), mflat.n() as f64 / t.elapsed().as_secs_f64().max(1e-9));
            for mq in &mem_queries {
                let qv = embedder.embed_query(mq).expect("embed memory query");
                mem_top.push(top_k_rows(&mflat, &qv, 0..mflat.n(), 5).into_iter().map(|(r, s)| (r as usize, s)).collect());
            }
        }

        let bar = if p95 <= SEARCH_BAR_MS { "PASS" } else { "FAIL" };
        println!("  dim {dim} · load+cold {load_s:.1} s (cold query {cold:.0} ms) · {docs_per_s:.1} descriptions/s · query warm p50 {p50:.0} ms p95 {p95:.0} ms [{bar} {SEARCH_BAR_MS} ms bar] · +{ram_mb:.0} MB RAM");
        if let Some((p, m, r)) = mean3(&desc_scores) {
            println!("  description-only: precision@7 {p:.3} · MRR {m:.3} · recall@30 {r:.3}");
        }
        if let Some((p, m, r)) = mean3(&hyb_scores) {
            println!("  hybrid (RRF with CLIP): precision@7 {p:.3} · MRR {m:.3} · recall@30 {r:.3}");
        }
        results.push(ArmResult { label: arm.label.to_string(), dim, load_s, docs_per_s, cold_ms: cold, warm_p50: p50, warm_p95: p95, ram_mb, desc: mean3(&desc_scores), hybrid: mean3(&hyb_scores), per_query, mem_top });
    }

    // Summary table.
    println!("\n{:<36} {:>5} {:>7} {:>8} {:>7} {:>7} {:>7} {:>6}  {:<28} {:<28}", "model", "dim", "load s", "desc/s", "cold", "p50", "p95", "RAM", "desc p@7 / MRR / r@30", "hybrid p@7 / MRR / r@30");
    html.push_str("<h2>Summary</h2><table><tr><th>model</th><th>dim</th><th>load s</th><th>descriptions/s</th><th>cold query ms</th><th>warm p50</th><th>warm p95</th><th>bar</th><th>+RAM MB</th><th>description-only p@7 / MRR / r@30</th><th>hybrid p@7 / MRR / r@30</th></tr>");
    let fmt3 = |s: &Option<(f64, f64, f64)>| s.map(|(p, m, r)| format!("{p:.3} / {m:.3} / {r:.3}")).unwrap_or_else(|| "— (no labels)".into());
    for r in &results {
        let bar = if r.warm_p95 <= SEARCH_BAR_MS { "PASS" } else { "FAIL" };
        println!("{:<36} {:>5} {:>7.1} {:>8.1} {:>7.0} {:>7.0} {:>7.0} {:>6.0}  {:<28} {:<28}", r.label, r.dim, r.load_s, r.docs_per_s, r.cold_ms, r.warm_p50, r.warm_p95, r.ram_mb, fmt3(&r.desc), fmt3(&r.hybrid));
        html.push_str(&format!("<tr><td>{}</td><td>{}</td><td>{:.1}</td><td>{:.1}</td><td>{:.0}</td><td>{:.0}</td><td>{:.0}</td><td>{bar}</td><td>{:.0}</td><td>{}</td><td>{}</td></tr>", html_escape(&r.label), r.dim, r.load_s, r.docs_per_s, r.cold_ms, r.warm_p50, r.warm_p95, r.ram_mb, fmt3(&r.desc), fmt3(&r.hybrid)));
    }
    html.push_str("</table>");

    // Per-query top 7 per model (description-only and hybrid rows).
    let desc_of = |key: &str| docs.iter().find(|(k, _, _)| k == key).map(|(_, _, d)| d.chars().take(120).collect::<String>()).unwrap_or_default();
    for (qi, q) in queries.iter().enumerate() {
        html.push_str(&format!("<h2>{}{}</h2>", html_escape(&q.query), q.negative.as_deref().map(|n| format!(" <small>media_not: {}</small>", html_escape(n))).unwrap_or_default()));
        if !q.correct.is_empty() {
            html.push_str(&format!("<p>{} correct of {} judged</p>", q.correct.len(), q.pool.len()));
        }
        html.push_str("<table>");
        html.push_str("<tr><th>CLIP only (reference)</th>");
        for key in clip_rankings[qi].iter().take(7) {
            let cls = if q.correct.is_empty() { "" } else if q.correct.iter().any(|c| label_matches(c, key)) { "ok" } else if q.pool.iter().any(|p| label_matches(p, key)) { "bad" } else { "" };
            html.push_str(&format!("<td class=\"{cls}\"><img src=\"{}\"><small>{}</small></td>", thumb(key), html_escape(key)));
        }
        html.push_str("</tr>");
        for r in &results {
            let (desc_top, hybrid_top) = &r.per_query[qi];
            for (arm_label, top) in [("description-only", desc_top), ("hybrid", hybrid_top)] {
                html.push_str(&format!("<tr><th>{}<br><small>{arm_label}</small></th>", html_escape(&r.label)));
                for key in top.iter().take(7) {
                    let cls = if q.correct.is_empty() { "" } else if q.correct.iter().any(|c| label_matches(c, key)) { "ok" } else if q.pool.iter().any(|p| label_matches(p, key)) { "bad" } else { "" };
                    html.push_str(&format!("<td class=\"{cls}\"><img src=\"{}\"><small>{}</small><small>{}</small></td>", thumb(key), html_escape(key), html_escape(&desc_of(key))));
                }
                html.push_str("</tr>");
            }
        }
        html.push_str("</table>");
    }

    // Memory recall side-by-side.
    if !mem_docs.is_empty() {
        html.push_str("<h1>Memory recall</h1>");
        for (mi, mq) in mem_queries.iter().enumerate() {
            html.push_str(&format!("<h2>{}</h2><table><tr>", html_escape(mq)));
            for r in &results {
                html.push_str(&format!("<th>{}</th>", html_escape(&r.label)));
            }
            html.push_str("</tr><tr>");
            for r in &results {
                html.push_str("<td><ol>");
                for (di, s) in r.mem_top.get(mi).map(|v| v.as_slice()).unwrap_or(&[]) {
                    let (kind, text) = &mem_docs[*di];
                    html.push_str(&format!("<li><small>{s:.3} · {}</small><pre>{}</pre></li>", html_escape(kind), html_escape(&text.chars().take(220).collect::<String>())));
                }
                html.push_str("</ol></td>");
            }
            html.push_str("</tr></table>");
        }
    }
    std::fs::write(&out_path, html).expect("write report");
    println!("\n  report: {}", out_path.display());
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

// ---------------------------------------------------------------------------

fn main() {
    let args: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with("--") || ["--out", "--limit", "--chunk", "--stop-after", "--ab", "--not", "--find", "--labels", "--queries", "--memory", "--mem-queries", "--arms", "--sidecars", "--batch"].contains(&a.as_str()))
        .collect();
    // cargo test passes harness flags we do not understand; bare `-q` etc. are dropped above.
    if args.is_empty() || args[0] == "-q" {
        fast_gate();
        return;
    }
    let flag = |name: &str| -> Option<String> {
        args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
    };
    match args[0].as_str() {
        "encode" => {
            let dir = PathBuf::from(&args[1]);
            let n: usize = args.get(2).and_then(|a| a.parse().ok()).unwrap_or(100);
            let chunk: usize = flag("--chunk").and_then(|c| c.parse().ok()).unwrap_or(24);
            encode_mode(&dir, n, chunk);
        }
        "bench" => bench_mode(&PathBuf::from(&args[1]), args[2].parse().unwrap()),
        "walk" => walk_mode(&PathBuf::from(&args[1])),
        "hybriddebug" => {
            // `--not "<terms>"` switches to the negative-strength sweep;
            // `--find <file>` reports that photo's rank on each side.
            let not = flag("--not");
            let find = flag("--find");
            let folders: Vec<PathBuf> = args[2..]
                .iter()
                .filter(|a| {
                    !["--not", "--find"].contains(&a.as_str())
                        && Some(a.as_str()) != not.as_deref()
                        && Some(a.as_str()) != find.as_deref()
                })
                .map(PathBuf::from)
                .collect();
            match not {
                Some(n) => negative_sweep(&args[1], &agentic_story_lib::analysis::media_index::negative_terms(&n), &folders),
                None => hybriddebug_mode(&args[1], &folders, find.as_deref()),
            }
        }
        "embedbake" => embedbake_mode(
            // Positional folders: everything that is neither a flag nor a flag's value.
            &{
                let valued = ["--labels", "--queries", "--memory", "--mem-queries", "--out", "--limit", "--arms", "--sidecars"];
                let mut folders = Vec::new();
                let mut skip = false;
                for a in &args[1..] {
                    if skip {
                        skip = false;
                        continue;
                    }
                    if valued.contains(&a.as_str()) {
                        skip = true;
                        continue;
                    }
                    if !a.starts_with("--") {
                        folders.push(PathBuf::from(a));
                    }
                }
                folders
            },
            flag("--labels").map(PathBuf::from),
            flag("--queries").map(PathBuf::from),
            flag("--memory").map(PathBuf::from),
            flag("--mem-queries").map(PathBuf::from),
            flag("--out").map(PathBuf::from),
            flag("--limit").and_then(|l| l.parse().ok()),
            flag("--arms"),
            flag("--sidecars").map(PathBuf::from),
        ),
        "vlmprep" => vlmprep_mode(
            &PathBuf::from(&args[1]),
            args.get(2).and_then(|a| a.parse().ok()).unwrap_or(5),
        ),
        "index" => index_mode(&PathBuf::from(&args[1]), flag("--stop-after").and_then(|n| n.parse().ok())),
        "batchcheck" => batchcheck_mode(
            &PathBuf::from(&args[1]),
            args.get(2).and_then(|a| a.parse().ok()).unwrap_or(32),
            flag("--batch").and_then(|b| b.parse().ok()).unwrap_or(16),
        ),
        "retrieval" => retrieval_mode(
            &PathBuf::from(&args[1]),
            &PathBuf::from(&args[2]),
            flag("--out").map(PathBuf::from),
            flag("--limit").and_then(|l| l.parse().ok()),
            args.iter().any(|a| a == "--ab"),
        ),
        other => {
            eprintln!("unknown mode {other}; see the file header");
            std::process::exit(2);
        }
    }
}
