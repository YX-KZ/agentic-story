//! Are image and description vectors portable between machines?
//!
//! One machine exports the vectors the app's own encoders produce for the
//! git-tracked images, their captions and a fixed query list; another machine
//! exports its own set; `compare` then answers the question that matters for
//! shipping an index: does a search rank the same when the stored vectors came
//! from the other machine?
//!
//! Built with `harness = false`:
//!
//! * no arguments (what `cargo test` runs): a fast check of the comparison
//!   maths. No model needed.
//! * `export <out.json> [--models DIR] [--label TEXT] [--provider cpu|cuda|coreml]`
//! * `compare <shipped.json> <player.json>`: exit code 1 when the pair fails.
//!
//! Only git-tracked images are read, so a result file never names a private
//! picture. `--provider` moves the IMAGE encoder only: captions and queries
//! always use the app's CPU path, because that is where the app runs them.
//! GPU providers need the matching build, e.g. `--features ort/cuda`.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use agentic_story_lib::analysis::clip::{l2_normalize, preprocess_image, ClipModel, CLIP_INPUT_SIZE};
use agentic_story_lib::analysis::format::sidecar_read_path;
use agentic_story_lib::analysis::media_index::{
    clip_query_text, description_for_embedding, rrf_fuse_weighted, HYBRID_POOL, RRF_K, TEXT_RRF_WEIGHT,
};
use agentic_story_lib::fs::{is_image, is_reserved_thumbnail};
use agentic_story_lib::memory::text_embed::TextEmbedder;
use base64::Engine;
use serde::{Deserialize, Serialize};

/// What the app asks for: the media planner reads a short list of candidates.
const TOP_K: usize = 7;

// Pass marks, fixed before any result was seen.
const MIN_VECTOR_COSINE: f32 = 0.99;
const MIN_TOP1_AGREEMENT: f32 = 0.95;
const MIN_TOP7_OVERLAP: f32 = 0.95;

const QUERIES: [&str; 24] = [
    "angry woman shouting",
    "woman laughing",
    "bored expression",
    "arms crossed, suspicious look",
    "waving goodbye",
    "counting money at a cash register",
    "cooking on a grill",
    "writing in a notebook",
    "tired and exhausted",
    "thinking, looking down",
    "pointing at the door, get out",
    "holding a mysterious box",
    "man swinging a kettlebell",
    "man doing push-ups",
    "holding a plank",
    "rowing machine workout",
    "warming up before exercise",
    "standing up from the rowing machine",
    "portrait of a woman smiling",
    "a forest landscape",
    "mountains and sky",
    "water, lake or ocean",
    "a city at night",
    "abstract background",
];

#[derive(Serialize, Deserialize)]
struct Row {
    /// blake3 of the source bytes: rows are compared only when it matches.
    source: String,
    /// blake3 of the decoded and resized pixels the model saw (images only).
    /// Equal here but different vectors = the model runtime differs;
    /// different here = the image decoder differs.
    #[serde(default)]
    pixels: String,
    /// base64 of little-endian f32.
    vector: String,
}

#[derive(Serialize, Deserialize)]
struct Export {
    label: String,
    os: String,
    arch: String,
    cpu_features: Vec<String>,
    provider: String,
    /// GPU providers only: could the whole image model run without falling
    /// back to the CPU?
    #[serde(default)]
    fully_on_provider: Option<bool>,
    #[serde(default)]
    provider_note: String,
    model_signature: String,
    image_ms_each: f64,
    images: BTreeMap<String, Row>,
    captions: BTreeMap<String, Row>,
    clip_queries: BTreeMap<String, Row>,
    caption_queries: BTreeMap<String, Row>,
}

fn pack(v: &[f32]) -> String {
    let bytes: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn unpack(s: &str) -> Vec<f32> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(s).expect("vector is base64");
    bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn hash(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex()[..32].to_string()
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() {
        return f32::NAN;
    }
    dot(a, b) / (dot(a, a).sqrt() * dot(b, b).sqrt())
}

/// The instructions that decide how int8 models are computed.
fn cpu_features() -> Vec<String> {
    #[allow(unused_mut)]
    let mut found: Vec<String> = Vec::new();
    #[cfg(target_arch = "x86_64")]
    {
        macro_rules! probe { ($($f:tt),*) => { $( if std::is_x86_feature_detected!($f) { found.push($f.to_string()); } )* } }
        probe!("avx2", "avx512f", "avx512vnni", "avxvnni");
    }
    #[cfg(target_arch = "aarch64")]
    {
        macro_rules! probe { ($($f:tt),*) => { $( if std::arch::is_aarch64_feature_detected!($f) { found.push($f.to_string()); } )* } }
        probe!("dotprod", "i8mm", "sve");
    }
    found
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().expect("repo root").to_path_buf()
}

fn tracked_images() -> Vec<String> {
    let out = std::process::Command::new("git")
        .args(["ls-files", "-z", "characters", "stories"])
        .current_dir(repo_root())
        .output()
        .expect("git ls-files");
    assert!(out.status.success(), "git ls-files failed: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout)
        .split('\0')
        .filter(|p| !p.is_empty() && is_image(Path::new(p)))
        // `characters/<id>/thumbnail.*`, `stories/<id>/thumbnail.*`: never indexed.
        .filter(|p| !is_reserved_thumbnail(p.splitn(3, '/').nth(2).unwrap_or(p)))
        .map(str::to_string)
        .collect()
}

fn find_models(arg: Option<String>) -> PathBuf {
    if let Some(dir) = arg {
        return PathBuf::from(dir);
    }
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default();
    [repo_root().join("models"), Path::new(&home).join("Documents/AgenticStory/models")]
        .into_iter()
        .find(|d| d.join("analysis/siglip2-so400m/visual.onnx").exists())
        .expect("image-search model not found: pass --models <folder holding analysis/ and embeddings/>")
}

type Session = ort::session::Session;

/// The image encoder on a GPU provider. Tried strictly first (no CPU
/// fallback), so the result says whether the GPU really ran the whole model.
fn gpu_session(provider: &str, model: &Path) -> (Session, bool, String) {
    let build = |strict: bool| -> Result<Session, String> {
        let ep = match provider {
            "cuda" => ort::ep::CUDA::default().build(),
            "coreml" => ort::ep::CoreML::default().build(),
            other => panic!("unknown provider {other}"),
        }
        .error_on_failure();
        let mut b = Session::builder()
            .map_err(|e| e.to_string())?
            .with_execution_providers([ep])
            .map_err(|e| e.to_string())?;
        if strict {
            b = b.with_disable_cpu_fallback().map_err(|e| e.to_string())?;
        }
        b.commit_from_file(model).map_err(|e| e.to_string())
    };
    match build(true) {
        Ok(s) => (s, true, String::new()),
        Err(strict_error) => match build(false) {
            Ok(s) => (s, false, strict_error),
            Err(e) => {
                eprintln!("{provider} is not usable here: {e}\n(strict attempt: {strict_error})");
                std::process::exit(2);
            }
        },
    }
}

fn gpu_encode(session: &mut Session, pixels: Vec<f32>) -> Vec<f32> {
    let side = CLIP_INPUT_SIZE as usize;
    let input = ort::value::Tensor::from_array(([1usize, 3, side, side], pixels)).expect("input tensor");
    let outputs = session.run(ort::inputs!["pixel_values" => input]).expect("image encoder run");
    let (_, data) = outputs[outputs.len() - 1].try_extract_tensor::<f32>().expect("embedding");
    let mut v = data.to_vec();
    l2_normalize(&mut v);
    v
}

fn export(out: &Path, models: PathBuf, label: String, provider: String) {
    println!("models: {}", models.display());
    let clip_dir = models.join("analysis/siglip2-so400m");
    let clip = ClipModel::load(&clip_dir).expect("load image-search model");
    let mut text = TextEmbedder::from_registry(&models);
    let mut gpu = (provider != "cpu").then(|| gpu_session(&provider, &clip_dir.join("visual.onnx")));

    let mut images = BTreeMap::new();
    let mut captions = BTreeMap::new();
    let mut encode_ms = 0.0;
    let root = repo_root();
    for rel in tracked_images() {
        let path = root.join(&rel);
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let pixels = match preprocess_image(&path) {
            Ok(p) => p,
            Err(e) => {
                println!("  skipped {rel}: {e}");
                continue;
            }
        };
        let pixel_hash = hash(&pixels.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>());
        let t = Instant::now();
        let vector = match gpu.as_mut() {
            Some((session, _, _)) => gpu_encode(session, pixels),
            None => clip.encode_preprocessed(pixels).expect("encode image"),
        };
        encode_ms += t.elapsed().as_secs_f64() * 1000.0;
        images.insert(rel.clone(), Row { source: hash(&bytes), pixels: pixel_hash, vector: pack(&vector) });

        if let Some(raw) = sidecar_read_path(&path).and_then(|p| std::fs::read(p).ok()) {
            // Line endings are a checkout detail, not a different caption.
            let caption = description_for_embedding(&String::from_utf8_lossy(&raw).replace("\r\n", "\n"));
            if !caption.is_empty() {
                let v = text.embed_document(&caption).expect("embed caption");
                captions.insert(rel, Row { source: hash(caption.as_bytes()), pixels: String::new(), vector: pack(&v) });
            }
        }
    }

    let mut clip_queries = BTreeMap::new();
    let mut caption_queries = BTreeMap::new();
    for q in QUERIES {
        let source = hash(q.as_bytes());
        let v = clip.encode_text(&clip_query_text(q, false)).expect("encode query");
        clip_queries.insert(q.to_string(), Row { source: source.clone(), pixels: String::new(), vector: pack(&v) });
        let v = text.embed_query(q).expect("embed query");
        caption_queries.insert(q.to_string(), Row { source, pixels: String::new(), vector: pack(&v) });
    }

    let (fully_on_provider, provider_note) = match gpu {
        Some((_, full, note)) => (Some(full), note),
        None => (None, String::new()),
    };
    let result = Export {
        label,
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        cpu_features: cpu_features(),
        provider,
        fully_on_provider,
        provider_note,
        model_signature: format!("{:#018x}", clip.model_signature()),
        image_ms_each: encode_ms / images.len().max(1) as f64,
        images,
        captions,
        clip_queries,
        caption_queries,
    };
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent).expect("create output folder");
    }
    std::fs::write(out, serde_json::to_string_pretty(&result).expect("serialize")).expect("write result");
    println!(
        "{} images ({:.0} ms each), {} captions, {} queries → {}",
        result.images.len(),
        result.image_ms_each,
        result.captions.len(),
        QUERIES.len(),
        out.display()
    );
    if result.fully_on_provider == Some(false) {
        println!("NOTE: part of the image model ran on the CPU: {}", result.provider_note);
    }
}

type Vectors = BTreeMap<String, Vec<f32>>;

fn vectors(rows: &BTreeMap<String, Row>, keep: &HashSet<String>) -> Vectors {
    rows.iter().filter(|(k, _)| keep.contains(*k)).map(|(k, r)| (k.clone(), unpack(&r.vector))).collect()
}

/// Keys present on both sides with the same source bytes.
fn shared(a: &BTreeMap<String, Row>, b: &BTreeMap<String, Row>) -> HashSet<String> {
    a.iter().filter(|(k, r)| b.get(*k).is_some_and(|o| o.source == r.source)).map(|(k, _)| k.clone()).collect()
}

fn rank<'a>(rows: &'a Vectors, query: &[f32], k: usize) -> Vec<&'a str> {
    let mut scored: Vec<(&str, f32)> = rows.iter().map(|(key, v)| (key.as_str(), dot(v, query))).collect();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(b.0)));
    scored.into_iter().take(k).map(|(key, _)| key).collect()
}

/// The app's hybrid search: image ranking fused with caption ranking.
fn fused<'a>(images: &'a Vectors, captions: &'a Vectors, clip_q: &[f32], caption_q: &[f32]) -> Vec<&'a str> {
    let by_image = rank(images, clip_q, HYBRID_POOL);
    let by_caption = rank(captions, caption_q, HYBRID_POOL);
    rrf_fuse_weighted(&[(&by_image[..], 1.0), (&by_caption[..], TEXT_RRF_WEIGHT)], RRF_K)
        .into_iter()
        .take(TOP_K)
        .map(|(k, _)| k)
        .collect()
}

#[derive(Default)]
struct Agreement {
    top1: usize,
    overlap: f32,
    n: usize,
}

impl Agreement {
    fn add(&mut self, a: &[&str], b: &[&str]) -> bool {
        let same_first = a.first() == b.first();
        self.top1 += same_first as usize;
        let common = a.iter().filter(|k| b.contains(k)).count();
        self.overlap += common as f32 / a.len().max(1) as f32;
        self.n += 1;
        same_first && common == a.len()
    }
    fn top1_share(&self) -> f32 {
        self.top1 as f32 / self.n.max(1) as f32
    }
    fn mean_overlap(&self) -> f32 {
        self.overlap / self.n.max(1) as f32
    }
    fn line(&self, name: &str) -> String {
        format!("| {name} | {}/{} | {:.1}% |", self.top1, self.n, self.mean_overlap() * 100.0)
    }
}

/// Prints `| what | compared | bit-identical | lowest cosine | mean cosine |`,
/// returns the lowest cosine.
fn vector_line(name: &str, a: &Vectors, b: &Vectors) -> f32 {
    let mut lowest = 1.0f32;
    let mut worst = "";
    let (mut sum, mut identical) = (0.0, 0);
    for (k, va) in a {
        let c = cosine(va, &b[k]);
        sum += c;
        identical += (va == &b[k]) as usize;
        if c.is_nan() || c < lowest {
            lowest = c;
            worst = k;
        }
    }
    println!("| {name} | {} | {identical} | {lowest:.6} {worst} | {:.6} |", a.len(), sum / a.len().max(1) as f32);
    lowest
}

fn describe(e: &Export) -> String {
    let on = match e.fully_on_provider {
        Some(true) => " (whole model)",
        Some(false) => " (PARTLY ON CPU)",
        None => "",
    };
    format!(
        "{} — {}/{} {}{on} [{}], {:.0} ms per image",
        e.label,
        e.os,
        e.arch,
        e.provider,
        e.cpu_features.join(" "),
        e.image_ms_each
    )
}

fn compare(shipped: &Export, player: &Export) -> bool {
    println!("- shipped index from: {}", describe(shipped));
    println!("- player's machine:   {}", describe(player));
    if shipped.model_signature != player.model_signature {
        println!("\nFAIL: different model files ({} vs {})", shipped.model_signature, player.model_signature);
        return false;
    }
    let image_keys = shared(&shipped.images, &player.images);
    let caption_keys = shared(&shipped.captions, &player.captions);
    if image_keys.is_empty() || caption_keys.is_empty() {
        println!("\nFAIL: nothing to compare");
        return false;
    }
    let same_pixels = image_keys.iter().filter(|k| shipped.images[*k].pixels == player.images[*k].pixels).count();
    println!("- images decoded to identical pixels: {same_pixels}/{}\n", image_keys.len());

    let queries: HashSet<String> = QUERIES.iter().map(|q| q.to_string()).collect();
    let (si, pi) = (vectors(&shipped.images, &image_keys), vectors(&player.images, &image_keys));
    let (sc, pc) = (vectors(&shipped.captions, &caption_keys), vectors(&player.captions, &caption_keys));
    let (sq, pq) = (vectors(&shipped.clip_queries, &queries), vectors(&player.clip_queries, &queries));
    let (scq, pcq) = (vectors(&shipped.caption_queries, &queries), vectors(&player.caption_queries, &queries));

    println!("| vectors | compared | bit-identical | lowest cosine | mean cosine |\n|---|---|---|---|---|");
    let lowest_image = vector_line("images", &si, &pi);
    let lowest_caption = vector_line("captions", &sc, &pc);
    vector_line("image-search queries", &sq, &pq);
    vector_line("caption-search queries", &scq, &pcq);

    // The player's queries are always computed on the player's machine; only
    // the stored vectors change hands.
    let (mut image, mut caption, mut both) = (Agreement::default(), Agreement::default(), Agreement::default());
    let mut changed = Vec::new();
    for q in QUERIES {
        let (cq, tq) = (&pq[q], &pcq[q]);
        image.add(&rank(&pi, cq, TOP_K), &rank(&si, cq, TOP_K));
        caption.add(&rank(&pc, tq, TOP_K), &rank(&sc, tq, TOP_K));
        let (own, theirs) = (fused(&pi, &pc, cq, tq), fused(&si, &sc, cq, tq));
        if !both.add(&own, &theirs) {
            changed.push(format!("- \"{q}\": own {own:?}, shipped {theirs:?}"));
        }
    }
    println!("\n| search | same top result | top-{TOP_K} overlap |\n|---|---|---|");
    println!("{}", image.line("images only"));
    println!("{}", caption.line("captions only"));
    println!("{}", both.line("combined (what the app uses)"));
    if !changed.is_empty() {
        println!("\nCombined searches whose top {TOP_K} changed:\n{}", changed.join("\n"));
    }

    let pass = lowest_image >= MIN_VECTOR_COSINE
        && lowest_caption >= MIN_VECTOR_COSINE
        && [&image, &both].iter().all(|a| a.top1_share() >= MIN_TOP1_AGREEMENT && a.mean_overlap() >= MIN_TOP7_OVERLAP);
    println!(
        "\n{}: pass marks are cosine ≥ {MIN_VECTOR_COSINE} for every stored vector, and for image-only and combined search the same top result in ≥ {:.0}% of queries and ≥ {:.0}% top-{TOP_K} overlap",
        if pass { "PASS" } else { "FAIL" },
        MIN_TOP1_AGREEMENT * 100.0,
        MIN_TOP7_OVERLAP * 100.0
    );
    pass
}

fn self_check() {
    let v = vec![0.6f32, -0.8, 1.5e-7];
    assert_eq!(unpack(&pack(&v)), v);
    assert!((cosine(&v, &v) - 1.0).abs() < 1e-6);
    let rows: Vectors = [("a", [1.0, 0.0]), ("b", [0.0, 1.0]), ("c", [0.7, 0.7])]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_vec()))
        .collect();
    assert_eq!(rank(&rows, &[1.0, 0.1], 2), ["a", "c"]);
    let mut agreement = Agreement::default();
    assert!(agreement.add(&["a", "c"], &["a", "c"]));
    assert!(!agreement.add(&["a", "c"], &["c", "b"]));
    assert_eq!((agreement.top1, agreement.n, agreement.mean_overlap()), (1, 2, 0.75));
    println!("vector_portability: comparison maths ok (run with `export` / `compare` to measure)");
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned());
    // Relative paths are relative to the repository, whatever cargo's cwd is.
    let at = |i: usize| repo_root().join(args.get(i).expect("missing file argument"));
    let load = |p: PathBuf| -> Export {
        let text = std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
        serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
    };
    match args.first().map(String::as_str) {
        Some("export") => export(
            &at(1),
            find_models(flag("--models")),
            flag("--label").unwrap_or_else(|| "unlabelled".into()),
            flag("--provider").unwrap_or_else(|| "cpu".into()),
        ),
        Some("compare") => {
            if !compare(&load(at(1)), &load(at(2))) {
                std::process::exit(1);
            }
        }
        _ => self_check(),
    }
}
