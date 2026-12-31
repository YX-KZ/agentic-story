//! SigLIP2 embedding model via ONNX Runtime
//!
//! Loads SigLIP2 So400m (or compatible) ONNX models for image and text embedding.
//! Runs on CPU by default to keep GPU free for LLM inference.
//!
//! SigLIP2 uses sigmoid loss (not softmax like CLIP), but the encoder embeddings
//! still need downstream score calibration. Raw cosine values are useful for
//! ranking, not as direct 0.0-1.0 confidence scores.
//!
//! Model directory structure:
//! ```text
//! models/analysis/siglip2-so400m/
//!   visual.onnx      # Visual encoder (renamed from vision_model_int8.onnx)
//!   textual.onnx     # Text encoder (renamed from text_model_int8.onnx)
//!   tokenizer.json   # HuggingFace tokenizers format (SentencePiece-based)
//! ```

use std::path::{Path, PathBuf};
use std::sync::Once;
use std::fs;

use ndarray::{Array, IxDyn};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

// SigLIP2 image preprocessing constants
const IMAGE_SIZE: u32 = 384;
const IMAGE_MEAN: [f32; 3] = [0.5, 0.5, 0.5];
const IMAGE_STD: [f32; 3] = [0.5, 0.5, 0.5];

// SigLIP2 tokenizer constants
const CONTEXT_LENGTH: usize = 64;
const PAD_TOKEN_ID: i64 = 0;

/// Ensure ONNX Runtime is initialized exactly once.
static ORT_INIT: Once = Once::new();

fn ensure_ort_initialized() {
    ORT_INIT.call_once(|| {
        let ok = ort::init().with_name("AgenticStory").commit();
        if !ok {
            log::warn!("ONNX Runtime init returned false (may be harmless if already initialized)");
        }
    });
}

/// SigLIP2 text tokenizer using the HuggingFace tokenizers library.
///
/// Wraps a SentencePiece-based tokenizer loaded from tokenizer.json.
/// SigLIP2 uses: pad=0, eos=1, bos=2, max_length=64, add_eos=true.
pub struct SigLipTokenizer {
    tokenizer: tokenizers::Tokenizer,
}

impl SigLipTokenizer {
    /// Load tokenizer from tokenizer.json in the model directory.
    pub fn load(model_dir: &Path) -> Result<Self, String> {
        let tokenizer_path = model_dir.join("tokenizer.json");
        if !tokenizer_path.exists() {
            return Err(format!(
                "tokenizer.json not found at {}",
                tokenizer_path.display()
            ));
        }

        let mut tokenizer = tokenizers::Tokenizer::from_file(&tokenizer_path)
            .map_err(|e| format!("Failed to load tokenizer.json: {}", e))?;

        // Configure padding to max_length=64 with pad_id=0
        let pad_params = tokenizers::PaddingParams {
            strategy: tokenizers::PaddingStrategy::Fixed(CONTEXT_LENGTH),
            pad_id: PAD_TOKEN_ID as u32,
            pad_token: "<pad>".to_string(),
            ..Default::default()
        };
        tokenizer.with_padding(Some(pad_params));

        // Configure truncation to max_length=64
        let trunc_params = tokenizers::TruncationParams {
            max_length: CONTEXT_LENGTH,
            ..Default::default()
        };
        tokenizer
            .with_truncation(Some(trunc_params))
            .map_err(|e| format!("Failed to set truncation: {}", e))?;

        Ok(Self { tokenizer })
    }

    /// Tokenize text for SigLIP2: returns i64 token IDs padded to CONTEXT_LENGTH (64).
    ///
    /// SigLIP2 does NOT use attention_mask — only input_ids are passed to the model.
    pub fn tokenize(&self, text: &str) -> Result<Vec<i64>, String> {
        let encoding = self
            .tokenizer
            .encode(text, true)
            .map_err(|e| format!("Tokenization failed: {}", e))?;

        let ids: Vec<i64> = encoding.get_ids().iter().map(|&id| id as i64).collect();
        Ok(ids)
    }
}

/// Combined SigLIP2 model with visual and text encoders.
pub struct ClipModel {
    visual_session: std::sync::Mutex<ort::session::Session>,
    textual_session: std::sync::Mutex<ort::session::Session>,
    tokenizer: SigLipTokenizer,
    embedding_dim: usize,
    model_dir: PathBuf,
    model_signature: u64,
}

impl ClipModel {
    /// Load SigLIP2 model from a directory containing visual.onnx, textual.onnx,
    /// and tokenizer.json.
    ///
    /// Always the ONNX Runtime CPU execution provider: one engine with
    /// identical behaviour on macOS, Windows and Linux, and the GPU stays
    /// free for llama-server (2026-10-03).
    pub fn load(model_dir: &Path) -> Result<Self, String> {
        ensure_ort_initialized();

        let visual_path = model_dir.join("visual.onnx");
        let textual_path = model_dir.join("textual.onnx");

        if !visual_path.exists() {
            return Err(format!(
                "MODEL_MISSING:clip:Visual encoder not found: {}",
                visual_path.display()
            ));
        }
        if !textual_path.exists() {
            return Err(format!(
                "MODEL_MISSING:clip:Text encoder not found: {}",
                textual_path.display()
            ));
        }

        log::info!(
            "Loading SigLIP2 visual encoder from {}",
            visual_path.display()
        );
        let visual_session = Self::build_session(&visual_path)?;

        log::info!(
            "Loading SigLIP2 text encoder from {}",
            textual_path.display()
        );
        let textual_session = Self::build_session(&textual_path)?;

        let tokenizer = SigLipTokenizer::load(model_dir)?;

        // Determine embedding dimension from the visual model's output shape.
        // Default to 1152 (SigLIP2 So400m) if we can't determine it.
        let embedding_dim = visual_session
            .outputs()
            .first()
            .and_then(|o| {
                o.dtype().tensor_shape().and_then(|shape| {
                    shape
                        .last()
                        .and_then(|d| if *d > 0 { Some(*d as usize) } else { None })
                })
            })
            .unwrap_or(1152);

        // Log output tensor info for debugging
        for (i, output) in visual_session.outputs().iter().enumerate() {
            log::info!(
                "SigLIP2 visual output[{}]: name={}, dtype={:?}",
                i,
                output.name(),
                output.dtype()
            );
        }
        for (i, output) in textual_session.outputs().iter().enumerate() {
            log::info!(
                "SigLIP2 textual output[{}]: name={}, dtype={:?}",
                i,
                output.name(),
                output.dtype()
            );
        }

        log::info!("SigLIP2 model loaded: {}D embeddings (CPU)", embedding_dim);

        Ok(Self {
            visual_session: std::sync::Mutex::new(visual_session),
            textual_session: std::sync::Mutex::new(textual_session),
            tokenizer,
            embedding_dim,
            model_dir: model_dir.to_path_buf(),
            model_signature: compute_model_signature(model_dir),
        })
    }

    fn build_session(model_path: &Path) -> Result<ort::session::Session, String> {
        if crate::fs::breadcrumb::is_skipped(model_path) {
            return Err(crate::fs::breadcrumb::skipped_message(model_path));
        }
        // ONNX Runtime parses the file in-process: breadcrumb it.
        let _crumb = crate::fs::breadcrumb::begin("model_load", model_path);
        // Use cores - 2 for ONNX intra-op parallelism, keeping 2 free for UI/system.
        let num_threads = std::thread::available_parallelism()
            .map(|n| n.get().saturating_sub(2).max(2))
            .unwrap_or(4);

        ort::session::Session::builder()
            .map_err(|e| format!("Failed to create session builder: {}", e))?
            .with_intra_threads(num_threads)
            .map_err(|e| format!("Failed to set threads: {}", e))?
            .commit_from_file(model_path)
            .map_err(|e| format!("Failed to load ONNX model {}: {}", model_path.display(), e))
    }

    /// Get the embedding dimension.
    pub fn embedding_dim(&self) -> usize {
        self.embedding_dim
    }

    /// Embed a single image → normalized f32 vector.
    pub fn encode_image(&self, image_path: &Path) -> Result<Vec<f32>, String> {
        let tensor_data = preprocess_image(image_path)?;

        let input_array = Array::from_shape_vec(
            IxDyn(&[1, 3, IMAGE_SIZE as usize, IMAGE_SIZE as usize]),
            tensor_data,
        )
        .map_err(|e| format!("Failed to create input tensor: {}", e))?;

        let input_value = ort::value::Tensor::from_array(input_array)
            .map_err(|e| format!("Failed to create ort tensor: {}", e))?;

        let mut session = self
            .visual_session
            .lock()
            .map_err(|e| format!("Failed to lock visual session: {}", e))?;

        let outputs = session
            .run(ort::inputs!["pixel_values" => input_value])
            .map_err(|e| format!("Visual encoder inference failed: {}", e))?;

        // Log all output tensor shapes
        for i in 0..outputs.len() {
            if let Ok((shape, _)) = outputs[i].try_extract_tensor::<f32>() {
                log::info!("SigLIP2 visual output[{}] shape: {:?}", i, shape);
            }
        }

        // SigLIP2 separate vision model: last output should be pooler_output [batch, 1152]
        let output_idx = outputs.len() - 1;
        let output_tensor = &outputs[output_idx];

        let (shape, data) = output_tensor
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Failed to extract visual embedding: {}", e))?;

        log::info!(
            "SigLIP2 visual embedding[{}] shape: {:?}, first 5: {:?}",
            output_idx,
            shape,
            &data[..5.min(data.len())]
        );

        let mut embedding: Vec<f32> = data.to_vec();
        l2_normalize(&mut embedding);
        Ok(embedding)
    }

    /// Embed a batch of images → Vec of (index, normalized f32 vector).
    ///
    /// Preprocessing (load + resize + normalize) runs in parallel via rayon.
    /// ONNX inference is sequential (single session) but uses all available cores internally.
    /// Returns results paired with their original index; failed images are skipped.
    pub fn encode_image_batch(&self, paths: &[PathBuf]) -> Result<Vec<Vec<f32>>, String> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }

        // Phase 1: Parallel preprocessing (disk I/O + decode + resize + normalize)
        let preprocessed: Vec<Option<Vec<f32>>> = paths
            .par_iter()
            .map(|path| match preprocess_image(path) {
                Ok(tensor) => Some(tensor),
                Err(e) => {
                    log::warn!("Failed to preprocess {}: {}", path.display(), e);
                    None
                }
            })
            .collect();

        // Phase 2: Sequential ONNX inference (session is mutex-protected)
        let mut session = self
            .visual_session
            .lock()
            .map_err(|e| format!("Failed to lock visual session: {}", e))?;

        let mut results = Vec::with_capacity(paths.len());

        for (i, tensor_opt) in preprocessed.into_iter().enumerate() {
            match tensor_opt {
                Some(tensor_data) => {
                    let input_array = Array::from_shape_vec(
                        IxDyn(&[1, 3, IMAGE_SIZE as usize, IMAGE_SIZE as usize]),
                        tensor_data,
                    )
                    .map_err(|e| format!("Failed to create input tensor: {}", e))?;

                    let input_value = ort::value::Tensor::from_array(input_array)
                        .map_err(|e| format!("Failed to create ort tensor: {}", e))?;

                    let outputs = session
                        .run(ort::inputs!["pixel_values" => input_value])
                        .map_err(|e| {
                            format!("Visual encoder failed for {}: {}", paths[i].display(), e)
                        })?;

                    let output_idx = outputs.len() - 1;
                    let (_, data) = outputs[output_idx]
                        .try_extract_tensor::<f32>()
                        .map_err(|e| format!("Failed to extract embedding: {}", e))?;

                    let mut embedding: Vec<f32> = data.to_vec();
                    l2_normalize(&mut embedding);
                    results.push(embedding);
                }
                None => {
                    // Push empty vec for failed images — caller handles via content_hash check
                    results.push(Vec::new());
                }
            }
        }

        Ok(results)
    }

    /// Embed a text query → normalized f32 vector.
    ///
    /// The text is lowercased first: SigLIP2 was trained on lowercased text.
    /// Measured on 930 real photos, "City" scored nearly every photo the same
    /// (top 9 within 0.088–0.091, infants among them) while "city" ranked
    /// buildings and streets first (top 0.114).
    pub fn encode_text(&self, text: &str) -> Result<Vec<f32>, String> {
        let token_ids = self.tokenizer.tokenize(&text.to_lowercase())?;

        let input_array = Array::from_shape_vec(IxDyn(&[1, CONTEXT_LENGTH]), token_ids)
            .map_err(|e| format!("Failed to create text input tensor: {}", e))?;

        let input_value = ort::value::Tensor::from_array(input_array)
            .map_err(|e| format!("Failed to create ort tensor: {}", e))?;

        let mut session = self
            .textual_session
            .lock()
            .map_err(|e| format!("Failed to lock textual session: {}", e))?;

        let outputs = session
            .run(ort::inputs!["input_ids" => input_value])
            .map_err(|e| format!("Text encoder inference failed: {}", e))?;

        // Log all output tensor shapes
        for i in 0..outputs.len() {
            if let Ok((shape, _)) = outputs[i].try_extract_tensor::<f32>() {
                log::info!("SigLIP2 text output[{}] shape: {:?}", i, shape);
            }
        }

        // SigLIP2 separate text model: last output should be pooler_output [batch, 1152]
        let output_idx = outputs.len() - 1;
        let output_tensor = &outputs[output_idx];

        let (shape, data) = output_tensor
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Failed to extract text embedding: {}", e))?;

        log::info!(
            "SigLIP2 text embedding[{}] shape: {:?}, first 5: {:?}",
            output_idx,
            shape,
            &data[..5.min(data.len())]
        );

        let mut embedding: Vec<f32> = data.to_vec();
        l2_normalize(&mut embedding);
        Ok(embedding)
    }

    /// Run one preprocessed tensor (`3 × 384 × 384` floats, layout from
    /// [`preprocess_image`]) through the visual encoder. Returns the
    /// L2-normalised embedding. The measurement harness uses it to time
    /// inference apart from decoding.
    pub fn encode_preprocessed(&self, tensor: Vec<f32>) -> Result<Vec<f32>, String> {
        let input_array = Array::from_shape_vec(
            IxDyn(&[1, 3, IMAGE_SIZE as usize, IMAGE_SIZE as usize]),
            tensor,
        )
        .map_err(|e| format!("Failed to create input tensor: {}", e))?;
        let input_value = ort::value::Tensor::from_array(input_array)
            .map_err(|e| format!("Failed to create ort tensor: {}", e))?;
        let mut session = self
            .visual_session
            .lock()
            .map_err(|e| format!("Failed to lock visual session: {}", e))?;
        let outputs = session
            .run(ort::inputs!["pixel_values" => input_value])
            .map_err(|e| format!("Visual encoder inference failed: {}", e))?;
        let (_, data) = outputs[outputs.len() - 1]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Failed to extract embedding: {}", e))?;
        let mut embedding: Vec<f32> = data.to_vec();
        l2_normalize(&mut embedding);
        Ok(embedding)
    }

    /// MEASUREMENT ONLY — never index with this. Runs preprocessed tensors
    /// through the visual encoder in one `[B, 3, 384, 384]` call. The export
    /// accepts the shape and is ≈ 30% faster per image at B = 16, but for
    /// B > 1 every row is contaminated by the other images of its batch
    /// (measured 2026-11-15 on 30 real photos: cosine to the one-image
    /// embedding 0.56–0.99 at B = 16; identical at B = 1). Kept so
    /// `media_scale -- batchcheck` can re-test a future export.
    pub fn encode_preprocessed_batch(&self, tensors: Vec<Vec<f32>>) -> Result<Vec<Vec<f32>>, String> {
        if tensors.is_empty() {
            return Ok(Vec::new());
        }
        let b = tensors.len();
        let per = 3 * (IMAGE_SIZE as usize) * (IMAGE_SIZE as usize);
        let mut stacked = Vec::with_capacity(b * per);
        for t in tensors {
            if t.len() != per {
                return Err(format!("tensor has {} values, expected {per}", t.len()));
            }
            stacked.extend_from_slice(&t);
        }
        let input_array = Array::from_shape_vec(IxDyn(&[b, 3, IMAGE_SIZE as usize, IMAGE_SIZE as usize]), stacked)
            .map_err(|e| format!("Failed to create input tensor: {}", e))?;
        let input_value = ort::value::Tensor::from_array(input_array)
            .map_err(|e| format!("Failed to create ort tensor: {}", e))?;
        let mut session = self
            .visual_session
            .lock()
            .map_err(|e| format!("Failed to lock visual session: {}", e))?;
        let outputs = session
            .run(ort::inputs!["pixel_values" => input_value])
            .map_err(|e| format!("Visual encoder inference failed: {}", e))?;
        let (shape, data) = outputs[outputs.len() - 1]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Failed to extract embedding: {}", e))?;
        let dim = *shape.last().unwrap_or(&(self.embedding_dim as i64)) as usize;
        if data.len() != b * dim {
            return Err(format!("batch output has {} values for {b} × {dim}", data.len()));
        }
        Ok(data
            .chunks_exact(dim)
            .map(|c| {
                let mut v = c.to_vec();
                l2_normalize(&mut v);
                v
            })
            .collect())
    }

    /// Probe whether the visual export accepts a batch dimension of `batch`
    /// (`[batch, 3, 384, 384]`): runs a zero tensor and returns the number of
    /// embeddings produced, or the runtime's error. Measurement only.
    pub fn probe_batch_dim(&self, batch: usize) -> Result<usize, String> {
        let n = batch * 3 * (IMAGE_SIZE as usize) * (IMAGE_SIZE as usize);
        let input_array = Array::from_shape_vec(
            IxDyn(&[batch, 3, IMAGE_SIZE as usize, IMAGE_SIZE as usize]),
            vec![0.0f32; n],
        )
        .map_err(|e| format!("Failed to create input tensor: {}", e))?;
        let input_value = ort::value::Tensor::from_array(input_array)
            .map_err(|e| format!("Failed to create ort tensor: {}", e))?;
        let mut session = self
            .visual_session
            .lock()
            .map_err(|e| format!("Failed to lock visual session: {}", e))?;
        let outputs = session
            .run(ort::inputs!["pixel_values" => input_value])
            .map_err(|e| format!("batch {batch}: {}", e))?;
        let (shape, _) = outputs[outputs.len() - 1]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Failed to extract embedding: {}", e))?;
        Ok(shape.first().copied().unwrap_or(0) as usize)
    }

    /// Get the model directory path.
    pub fn model_dir(&self) -> &Path {
        &self.model_dir
    }

    /// Fingerprint of the loaded model files for cache invalidation.
    pub fn model_signature(&self) -> u64 {
        self.model_signature
    }
}

/// Producer version of the image rows, part of the model signature: bump it
/// when the same model files would now yield different image embeddings, so
/// the rows written by the old code stop matching and each folder is
/// re-indexed.
///
/// 2 (2026-11-15): one image per visual call. Revision 1 indexed in batches
/// of 16, which the export answers with rows mixed across the batch.
pub const IMAGE_ENCODE_REVISION: u32 = 2;

/// Side length of the model's square input (SigLIP2 so400m-384).
pub const CLIP_INPUT_SIZE: u32 = IMAGE_SIZE;

/// Preprocess an image for SigLIP2: decode upright under the shared limits
/// (`crate::media::decode`), resize once to 384×384 with bilinear
/// antialiasing (the model card's `resample = 2`, no crop), rescale 1/255 and
/// normalize with mean/std 0.5 to [-1, 1]. Channel-first `[3, 384, 384]`.
pub fn preprocess_image(path: &Path) -> Result<Vec<f32>, String> {
    let img = crate::media::decode::decode_oriented(path)?;

    // Resize directly to 384x384 (SigLIP2 uses simple resize, not resize+crop)
    let resized = img.resize_exact(
        IMAGE_SIZE,
        IMAGE_SIZE,
        image::imageops::FilterType::Triangle, // bilinear
    );

    let rgb = resized.to_rgb8();

    // Convert to float, normalize: (pixel/255 - 0.5) / 0.5 => [-1, 1]
    // Channel-first layout [C, H, W]
    let pixel_count = (IMAGE_SIZE * IMAGE_SIZE) as usize;
    let mut tensor = vec![0.0f32; 3 * pixel_count];
    for (i, pixel) in rgb.pixels().enumerate() {
        let [r, g, b] = pixel.0;
        tensor[i] = (r as f32 / 255.0 - IMAGE_MEAN[0]) / IMAGE_STD[0];
        tensor[pixel_count + i] = (g as f32 / 255.0 - IMAGE_MEAN[1]) / IMAGE_STD[1];
        tensor[2 * pixel_count + i] = (b as f32 / 255.0 - IMAGE_MEAN[2]) / IMAGE_STD[2];
    }

    Ok(tensor)
}

/// L2-normalize a vector in place.
pub fn l2_normalize(v: &mut [f32]) {
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

/// Cosine similarity between two vectors.
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0f32;
    let mut norm_a = 0.0f32;
    let mut norm_b = 0.0f32;

    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }

    let denom = norm_a.sqrt() * norm_b.sqrt();
    if denom == 0.0 {
        0.0
    } else {
        dot / denom
    }
}

/// Map a raw cosine-style score into the unit interval for UI display.
///
/// Ranking should still use the raw score.
pub fn normalize_similarity(score: f32) -> f32 {
    ((score + 1.0) * 0.5).clamp(0.0, 1.0)
}

/// Feed a model file's size and a hash of its first and last MiB (the whole
/// file when smaller) to `hasher`. False, and nothing fed, when it can't be
/// opened.
pub(crate) fn hash_file_sample(hasher: &mut blake3::Hasher, path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    const SAMPLE: u64 = 1 << 20;
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    hasher.update(&len.to_le_bytes());
    let mut buf = Vec::new();
    if len <= 2 * SAMPLE {
        let _ = file.read_to_end(&mut buf);
    } else {
        let _ = (&mut file).take(SAMPLE).read_to_end(&mut buf);
        if file.seek(SeekFrom::Start(len - SAMPLE)).is_ok() {
            let _ = file.take(SAMPLE).read_to_end(&mut buf);
        }
    }
    hasher.update(&buf);
    true
}

/// Fingerprint of the model files, stored on every image row of
/// `image_vectors.bin`.
///
/// Content only — never the folder's path or the files' mtimes. The user
/// folder can be moved or copied to another drive (`fs/user_folder.rs`), and
/// either would otherwise read as "a different model" and throw away every
/// index. Each file contributes its name, size, and a hash of its first and
/// last MiB (the whole file when smaller): enough to tell models apart without
/// reading hundreds of MB over a network share on every load.
fn compute_model_signature(model_dir: &Path) -> u64 {
    let mut hasher = blake3::Hasher::new();
    hasher.update(&IMAGE_ENCODE_REVISION.to_le_bytes());
    for filename in [
        "visual.onnx",
        "textual.onnx",
        "tokenizer.json",
        "config.json",
        "preprocessor_config.json",
    ] {
        hasher.update(filename.as_bytes());
        hash_file_sample(&mut hasher, &model_dir.join(filename));
    }
    let digest = hasher.finalize();
    u64::from_le_bytes(digest.as_bytes()[..8].try_into().expect("8 bytes"))
}

/// Status information about the embedding model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipStatus {
    pub loaded: bool,
    pub model_dir: Option<String>,
    pub embedding_dim: usize,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_signature_survives_a_move_but_not_a_new_model() {
        let dir = tempfile::tempdir().unwrap();
        let write = |root: &Path, visual: &[u8]| {
            std::fs::create_dir_all(root).unwrap();
            std::fs::write(root.join("visual.onnx"), visual).unwrap();
            std::fs::write(root.join("config.json"), b"{}").unwrap();
        };
        let big: Vec<u8> = (0..3_000_000u32).map(|i| i as u8).collect();
        let a = dir.path().join("Documents/AgenticStory/models/siglip");
        let b = dir.path().join("nas/AgenticStory/models/siglip");
        write(&a, &big);
        write(&b, &big); // new path, new mtimes, same files
        assert_eq!(compute_model_signature(&a), compute_model_signature(&b));

        let mut other = big.clone();
        *other.last_mut().unwrap() ^= 1;
        let c = dir.path().join("c");
        write(&c, &other);
        assert_ne!(compute_model_signature(&a), compute_model_signature(&c));
    }

    #[test]
    fn test_l2_normalize() {
        let mut v = vec![3.0, 4.0];
        l2_normalize(&mut v);
        assert!((v[0] - 0.6).abs() < 1e-6);
        assert!((v[1] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn test_l2_normalize_zero_vector() {
        let mut v = vec![0.0, 0.0, 0.0];
        l2_normalize(&mut v);
        assert_eq!(v, vec![0.0, 0.0, 0.0]);
    }

    #[test]
    fn test_cosine_similarity_identical() {
        let a = vec![1.0, 2.0, 3.0];
        let score = cosine_similarity(&a, &a);
        assert!((score - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_cosine_similarity_orthogonal() {
        let a = vec![1.0, 0.0];
        let b = vec![0.0, 1.0];
        let score = cosine_similarity(&a, &b);
        assert!(score.abs() < 1e-6);
    }

    #[test]
    fn test_normalize_similarity() {
        assert!((normalize_similarity(-1.0) - 0.0).abs() < 1e-6);
        assert!((normalize_similarity(0.0) - 0.5).abs() < 1e-6);
        assert!((normalize_similarity(1.0) - 1.0).abs() < 1e-6);
        assert!((normalize_similarity(1.5) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_tokenizer_load_and_encode() {
        let model_dir = std::path::PathBuf::from("../models/analysis/siglip2-so400m");
        if !model_dir.join("tokenizer.json").exists() {
            eprintln!("Skipping tokenizer test: model files not found");
            return;
        }

        let tokenizer = SigLipTokenizer::load(&model_dir).unwrap();
        let tokens = tokenizer.tokenize("a photo of a cat").unwrap();

        // Should be padded to CONTEXT_LENGTH
        assert_eq!(tokens.len(), CONTEXT_LENGTH);
        // Should have non-pad tokens at the start
        assert!(tokens.iter().filter(|&&t| t != PAD_TOKEN_ID).count() > 1);
        // Last non-pad token should be EOS (1)
        let non_pad: Vec<i64> = tokens
            .iter()
            .copied()
            .filter(|&t| t != PAD_TOKEN_ID)
            .collect();
        assert_eq!(*non_pad.last().unwrap(), 1, "Last token should be EOS");
    }

    #[test]
    fn test_model_load_and_text_encode() {
        let model_dir = std::path::PathBuf::from("../models/analysis/siglip2-so400m");
        if !model_dir.join("visual.onnx").exists() {
            eprintln!("Skipping model test: ONNX models not found");
            return;
        }

        let model = ClipModel::load(&model_dir).unwrap();
        assert_eq!(model.embedding_dim(), 1152);

        let emb = model.encode_text("a photo of a cat").unwrap();
        assert_eq!(emb.len(), 1152);

        // Should be normalized (L2 norm ≈ 1.0)
        let norm: f32 = emb.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!(
            (norm - 1.0).abs() < 0.01,
            "Expected unit norm, got {}",
            norm
        );

        // Different texts should give different embeddings
        let emb2 = model.encode_text("a burning building at night").unwrap();
        let sim = cosine_similarity(&emb, &emb2);
        assert!(
            sim < 0.95,
            "Different texts should have different embeddings, sim={}",
            sim
        );
    }

    #[test]
    fn test_image_encode() {
        let model_dir = std::path::PathBuf::from("../models/analysis/siglip2-so400m");
        if !model_dir.join("visual.onnx").exists() {
            eprintln!("Skipping image test: ONNX models not found");
            return;
        }

        let stories_dir = std::path::PathBuf::from("../stories");
        let image = find_test_image(&stories_dir);
        if image.is_none() {
            eprintln!("Skipping image test: no test images found");
            return;
        }
        let image_path = image.unwrap();

        let model = ClipModel::load(&model_dir).unwrap();
        let emb = model.encode_image(&image_path).unwrap();
        assert_eq!(emb.len(), 1152);

        let norm: f32 = emb.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!(
            (norm - 1.0).abs() < 0.01,
            "Expected unit norm, got {}",
            norm
        );
    }

    #[test]
    fn test_text_image_similarity() {
        let model_dir = std::path::PathBuf::from("../models/analysis/siglip2-so400m");
        if !model_dir.join("visual.onnx").exists() {
            eprintln!("Skipping similarity test: ONNX models not found");
            return;
        }

        let stories_dir = std::path::PathBuf::from("../stories");
        let image = find_test_image(&stories_dir);
        if image.is_none() {
            eprintln!("Skipping similarity test: no test images found");
            return;
        }
        let image_path = image.unwrap();

        let model = ClipModel::load(&model_dir).unwrap();
        let img_emb = model.encode_image(&image_path).unwrap();
        let text_emb = model.encode_text("a photograph").unwrap();

        let sim = cosine_similarity(&img_emb, &text_emb);
        assert!(
            sim > 0.0,
            "Image-text similarity should be positive, got {}",
            sim
        );
        eprintln!(
            "Image-text similarity for {:?}: {:.4}",
            image_path.file_name().unwrap(),
            sim
        );
    }

    /// Find any image file in a directory tree for testing — routes through the
    /// shared recursive walker so test discovery matches production.
    fn find_test_image(dir: &Path) -> Option<PathBuf> {
        crate::fs::walk_files(dir)
            .into_iter()
            .map(|f| f.path)
            .find(|p| crate::fs::is_image(p))
    }
}
