//! Local text embedding provider using ONNX Runtime.
//!
//! Provides text embedding generation via ONNX Runtime, enabling semantic
//! search independent of the story LLM. Adapted from the memvid reference
//! implementation (Apache 2.0).
//!
//! The shipped model is BGE-small-en-v1.5 ([`EmbedModelSpec::bge_small`]);
//! other models are described by an [`EmbedModelSpec`] (pooling, dimension,
//! padding, query/document prefixes) so the retrieval bake-off can run them
//! through the same code. The model is lazy-loaded on first embed call and
//! kept loaded permanently (CPU-only). Output vectors are always
//! L2-normalized to unit length.

use ndarray::{Array, IxDyn};
use ort::session::{builder::GraphOptimizationLevel, Session, SessionInputValue};
use ort::value::Tensor;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use tokenizers::tokenizer::{Tokenizer, TruncationParams};
use tokenizers::{PaddingDirection, PaddingParams, PaddingStrategy, TruncationDirection, TruncationStrategy};

// ============================================================================
// Stderr Suppression for macOS
// ============================================================================
// ONNX Runtime on macOS emits "Context leak detected, msgtracer returned -1"
// warnings from Apple's tracing infrastructure. These are harmless but noisy.

#[cfg(target_os = "macos")]
mod stderr_suppress {
    use std::fs::File;
    use std::io;
    use std::os::unix::io::{AsRawFd, RawFd};

    pub struct StderrSuppressor {
        original_stderr: RawFd,
        _dev_null: File,
    }

    impl StderrSuppressor {
        pub fn new() -> io::Result<Self> {
            let dev_null = File::open("/dev/null")?;
            let original_stderr = unsafe { libc::dup(2) };
            if original_stderr == -1 {
                return Err(io::Error::last_os_error());
            }
            let result = unsafe { libc::dup2(dev_null.as_raw_fd(), 2) };
            if result == -1 {
                unsafe { libc::close(original_stderr) };
                return Err(io::Error::last_os_error());
            }
            Ok(Self {
                original_stderr,
                _dev_null: dev_null,
            })
        }
    }

    impl Drop for StderrSuppressor {
        fn drop(&mut self) {
            unsafe {
                libc::dup2(self.original_stderr, 2);
                libc::close(self.original_stderr);
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod stderr_suppress {
    pub struct StderrSuppressor;
    impl StderrSuppressor {
        pub fn new() -> std::io::Result<Self> {
            Ok(Self)
        }
    }
}

// ============================================================================
// Global ONNX Runtime Initialization
// ============================================================================

static ORT_INIT: LazyLock<()> = LazyLock::new(|| {
    let _stderr_guard = stderr_suppress::StderrSuppressor::new().ok();
    // Force ONNX Runtime global environment init
    let _ = Session::builder();
    log::debug!("ONNX Runtime global environment initialized");
});

fn ensure_ort_init() {
    LazyLock::force(&ORT_INIT);
}

// ============================================================================
// Constants
// ============================================================================

/// Maximum sequence length for BGE-small (standard BERT limit).
const MAX_SEQUENCE_LENGTH: usize = 512;

/// Producer version of the caption vectors, part of
/// [`TextEmbedder::model_signature`]: bump it when the same model files would
/// yield different vectors.
pub const TEXT_ENCODE_REVISION: u32 = 1;

/// BGE-small-en-v1.5 embedding dimension.
pub const BGE_SMALL_DIMENSION: usize = 384;

/// The default model's `models.yml` name.
pub const BGE_SMALL_ID: &str = "bge-small-en-v1.5";

// ============================================================================
// Model spec
// ============================================================================

/// How a model's token hidden states become one vector (used only when the
/// graph does not already output a pooled `sentence_embedding`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pooling {
    /// The first token's hidden state (BERT-style, BGE).
    Cls,
    /// Mean over the unmasked tokens.
    Mean,
    /// The last unmasked token's hidden state (decoder-style, Qwen3).
    LastToken,
}

/// Everything that differs between embedding models. The default model is
/// [`EmbedModelSpec::bge_small`]. A player picks another one in `models.yml`
/// (`text_embedding`), by name ([`EmbedModelSpec::named`]) or field by field
/// ([`EmbedModelSpec::from_registry`]).
#[derive(Debug, Clone, PartialEq)]
pub struct EmbedModelSpec {
    /// The model's name: shown in the Transparency Pane and stored in the
    /// memory sidecar's header.
    pub id: String,
    /// Output dimension. Below the model's native width it is a Matryoshka
    /// truncation (first `dimension` values, re-normalised).
    pub dimension: usize,
    pub pooling: Pooling,
    /// Truncation limit in tokens.
    pub max_tokens: usize,
    /// Pad every call to `max_tokens` (BGE: keeps its vectors byte-stable)
    /// instead of to the text's own length.
    pub fixed_padding: bool,
    pub pad_token: String,
    pub pad_id: u32,
    /// Prepended by [`TextEmbedder::embed_query`] / [`TextEmbedder::embed_document`].
    pub query_prefix: String,
    pub document_prefix: String,
    /// ONNX intra-op threads.
    pub threads: usize,
}

impl EmbedModelSpec {
    /// BGE-small-en-v1.5: 384-dim, CLS pooling, no prefixes. Fixed 512-token
    /// padding and 4 threads are what the shipped vectors were made with.
    pub fn bge_small() -> Self {
        Self {
            id: BGE_SMALL_ID.into(),
            dimension: BGE_SMALL_DIMENSION,
            pooling: Pooling::Cls,
            max_tokens: MAX_SEQUENCE_LENGTH,
            fixed_padding: true,
            pad_token: "[PAD]".into(),
            pad_id: 0,
            query_prefix: String::new(),
            document_prefix: String::new(),
            threads: 4,
        }
    }

    /// Qwen3-Embedding-0.6B (ONNX export): native 1024-dim, last-token
    /// pooling, instruction-prefixed queries, plain documents. The tokenizer
    /// appends `<|endoftext|>` itself.
    pub fn qwen3_embedding_0_6b(dimension: usize) -> Self {
        Self {
            id: "qwen3-embedding-0.6b".into(),
            dimension,
            pooling: Pooling::LastToken,
            max_tokens: MAX_SEQUENCE_LENGTH,
            fixed_padding: false,
            pad_token: "<|endoftext|>".into(),
            pad_id: 151643,
            query_prefix: "Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:".into(),
            document_prefix: String::new(),
            threads: default_threads(),
        }
    }

    /// EmbeddingGemma 2 (text-only ONNX export): native 768-dim; the graph
    /// outputs the pooled `sentence_embedding`. Task prompts on both sides.
    pub fn embedding_gemma_2(dimension: usize) -> Self {
        Self {
            id: "embeddinggemma-2".into(),
            dimension,
            pooling: Pooling::Mean,
            max_tokens: MAX_SEQUENCE_LENGTH,
            fixed_padding: false,
            pad_token: "<pad>".into(),
            pad_id: 0,
            query_prefix: "task: search result | query: ".into(),
            document_prefix: "title: none | text: ".into(),
            threads: default_threads(),
        }
    }

    /// A model the app has a description for, by its `models.yml` name, at
    /// its native dimension.
    pub fn named(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            BGE_SMALL_ID => Some(Self::bge_small()),
            "qwen3-embedding-0.6b" => Some(Self::qwen3_embedding_0_6b(1024)),
            "embeddinggemma-2" => Some(Self::embedding_gemma_2(768)),
            _ => None,
        }
    }

    /// The model `models.yml` describes, plus what was wrong with the
    /// description. A description that can't be used gives the default model
    /// and says why, so a typo never leaves memory search broken.
    ///
    /// `model:` starts from a known model; with no `model:` the fields
    /// describe an unknown one (BERT-style defaults: CLS pooling, `[PAD]`).
    /// Any model but the default must name its own files (`model_path` and
    /// `tokenizer_path`): the default paths hold BGE-small.
    pub fn from_registry(registry: &crate::fs::model_registry::ResolvedTextEmbedding) -> (Self, Vec<String>) {
        let mut problems = Vec::new();
        let described = registry.model.is_some()
            || registry.dimension.is_some()
            || registry.pooling.is_some()
            || registry.max_tokens.is_some()
            || registry.query_prefix.is_some()
            || registry.document_prefix.is_some()
            || registry.pad_token.is_some()
            || registry.pad_id.is_some();
        if !described {
            return (Self::bge_small(), problems);
        }

        let mut spec = match registry.model.as_deref() {
            Some(name) => match Self::named(name) {
                Some(spec) => spec,
                None if registry.dimension.is_some() => Self {
                    id: name.trim().to_string(),
                    fixed_padding: false,
                    threads: default_threads(),
                    ..Self::bge_small()
                },
                None => {
                    problems.push(format!(
                        "text_embedding.model \"{name}\" is not a model this app knows, and no dimension is given"
                    ));
                    return (Self::bge_small(), problems);
                }
            },
            None => Self {
                id: "custom".to_string(),
                fixed_padding: false,
                threads: default_threads(),
                ..Self::bge_small()
            },
        };
        if let Some(dimension) = registry.dimension {
            if dimension == 0 || dimension > 8192 {
                problems.push(format!("text_embedding.dimension {dimension} is out of range (1-8192)"));
                return (Self::bge_small(), problems);
            }
            spec.dimension = dimension;
        }
        if let Some(pooling) = registry.pooling.as_deref() {
            spec.pooling = match pooling.trim().to_ascii_lowercase().as_str() {
                "cls" => Pooling::Cls,
                "mean" => Pooling::Mean,
                "last_token" => Pooling::LastToken,
                other => {
                    problems.push(format!(
                        "text_embedding.pooling \"{other}\" is not cls, mean or last_token"
                    ));
                    return (Self::bge_small(), problems);
                }
            };
        }
        if let Some(max_tokens) = registry.max_tokens {
            if max_tokens == 0 || max_tokens > 8192 {
                problems.push(format!("text_embedding.max_tokens {max_tokens} is out of range (1-8192)"));
                return (Self::bge_small(), problems);
            }
            spec.max_tokens = max_tokens;
        }
        if let Some(prefix) = &registry.query_prefix {
            spec.query_prefix = prefix.clone();
        }
        if let Some(prefix) = &registry.document_prefix {
            spec.document_prefix = prefix.clone();
        }
        if let Some(token) = &registry.pad_token {
            spec.pad_token = token.clone();
        }
        if let Some(id) = registry.pad_id {
            spec.pad_id = id;
        }

        if spec != Self::bge_small() && !registry.own_files {
            problems.push(
                "text_embedding describes another model but model_path and tokenizer_path are not set"
                    .to_string(),
            );
            return (Self::bge_small(), problems);
        }
        (spec, problems)
    }
}

fn default_threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(8)
}

// ============================================================================
// TextEmbedder
// ============================================================================

/// Local text embedding provider via ONNX Runtime.
///
/// Lazy-loads the ONNX session and tokenizer on first call. Once loaded, the
/// model stays in memory (CPU-only) for the lifetime of the process.
pub struct TextEmbedder {
    model_path: PathBuf,
    tokenizer_path: PathBuf,
    spec: EmbedModelSpec,
    /// What was wrong with the `models.yml` description, if anything
    /// ([`EmbedModelSpec::from_registry`]). Logged once at startup.
    description_problems: Vec<String>,
    /// [`Self::model_signature`] of the loaded files, kept so a recall
    /// doesn't re-read them.
    loaded_signature: Option<u64>,
    session: Option<Session>,
    tokenizer: Option<Tokenizer>,
}

impl std::fmt::Debug for TextEmbedder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TextEmbedder")
            .field("model_path", &self.model_path)
            .field("model", &self.spec.id)
            .field("loaded", &self.session.is_some())
            .finish()
    }
}

impl TextEmbedder {
    /// A BGE-small embedder. Does NOT load models yet — that happens on first embed call.
    pub fn new(model_path: PathBuf, tokenizer_path: PathBuf) -> Self {
        Self::with_spec(model_path, tokenizer_path, EmbedModelSpec::bge_small())
    }

    /// An embedder for any described model (bake-off).
    pub fn with_spec(model_path: PathBuf, tokenizer_path: PathBuf, spec: EmbedModelSpec) -> Self {
        Self {
            model_path,
            tokenizer_path,
            spec,
            description_problems: Vec::new(),
            loaded_signature: None,
            session: None,
            tokenizer: None,
        }
    }

    /// The files the model registry names (code default <- `models.yml`), so
    /// the embedder loads exactly what the downloader fetched. Registry paths
    /// are relative to `models_dir` (an absolute override stays absolute).
    pub fn from_registry(models_dir: &Path) -> Self {
        let registry = crate::fs::resolve_models().text_embedding;
        let (spec, problems) = EmbedModelSpec::from_registry(&registry);
        // A description that was refused falls back to the default model, so
        // it must load the default files too.
        let (model_path, tokenizer_path) = if problems.is_empty() {
            (registry.model_path, registry.tokenizer_path)
        } else {
            (
                crate::fs::model_registry::TEXT_EMBEDDING_MODEL_PATH.to_string(),
                crate::fs::model_registry::TEXT_EMBEDDING_TOKENIZER_PATH.to_string(),
            )
        };
        let mut embedder =
            Self::with_spec(models_dir.join(model_path), models_dir.join(tokenizer_path), spec);
        embedder.description_problems = problems;
        embedder
    }

    /// Problems found in the `models.yml` description (empty when it was used).
    pub fn description_problems(&self) -> &[String] {
        &self.description_problems
    }

    /// The embedding dimension (384 for BGE-small).
    pub fn dimension(&self) -> usize {
        self.spec.dimension
    }

    pub fn spec(&self) -> &EmbedModelSpec {
        &self.spec
    }

    /// Fingerprint of what produces this embedder's vectors: the model and
    /// tokenizer files and, for any model but the default, its description.
    /// Stored on every caption row of `image_vectors.bin` and in the header
    /// of every memory sidecar, so vectors from another model are never mixed
    /// in. Content only, like the image model's, so it is the same on every
    /// machine. `None` while the model isn't downloaded.
    ///
    /// The default model's fingerprint is the files alone: the caption
    /// vectors shipped with the sample stories carry it.
    pub fn model_signature(&self) -> Option<u64> {
        if let Some(signature) = self.loaded_signature {
            return Some(signature);
        }
        let mut hasher = blake3::Hasher::new();
        hasher.update(&TEXT_ENCODE_REVISION.to_le_bytes());
        if self.spec != EmbedModelSpec::bge_small() {
            let s = &self.spec;
            let description = format!(
                "{}\u{1f}{}\u{1f}{:?}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
                s.id, s.dimension, s.pooling, s.max_tokens, s.fixed_padding, s.pad_token,
                s.pad_id, s.query_prefix, s.document_prefix
            );
            hasher.update(description.as_bytes());
        }
        for (name, path) in [("model", &self.model_path), ("tokenizer", &self.tokenizer_path)] {
            hasher.update(name.as_bytes());
            if !crate::analysis::clip::hash_file_sample(&mut hasher, path) {
                return None;
            }
        }
        let digest = hasher.finalize();
        Some(u64::from_le_bytes(digest.as_bytes()[..8].try_into().expect("8 bytes")))
    }

    /// Whether the ONNX session is loaded.
    pub fn is_loaded(&self) -> bool {
        self.session.is_some()
    }

    /// Ensure the ONNX model file exists, returning its path or a structured
    /// "model missing" error that the frontend can detect and trigger a download.
    fn ensure_model_file(&self) -> Result<PathBuf, String> {
        let path = self.model_path.clone();
        if path.exists() {
            return Ok(path);
        }
        Err(format!(
            "MODEL_MISSING:text_embedding:Text embedding model not found at {}",
            path.display(),
        ))
    }

    /// Ensure the tokenizer file exists, returning its path or a structured
    /// "model missing" error that the frontend can detect and trigger a download.
    fn ensure_tokenizer_file(&self) -> Result<PathBuf, String> {
        let path = self.tokenizer_path.clone();
        if path.exists() {
            return Ok(path);
        }
        Err(format!(
            "MODEL_MISSING:text_embedding:Tokenizer not found at {}",
            path.display(),
        ))
    }

    /// Load the model if needed and return its fingerprint
    /// ([`Self::model_signature`]), read once per load.
    pub fn loaded_signature(&mut self) -> Result<u64, String> {
        self.ensure_loaded()?;
        if self.loaded_signature.is_none() {
            self.loaded_signature = self.model_signature();
        }
        self.loaded_signature
            .ok_or_else(|| "The memory model's files could not be read".to_string())
    }

    /// Lazy-load the ONNX session and tokenizer if not already loaded.
    fn ensure_loaded(&mut self) -> Result<(), String> {
        if self.session.is_some() && self.tokenizer.is_some() {
            return Ok(());
        }

        ensure_ort_init();

        // Load ONNX session
        if self.session.is_none() {
            let model_path = self.ensure_model_file()?;
            if crate::fs::breadcrumb::is_skipped(&model_path) {
                return Err(crate::fs::breadcrumb::skipped_message(&model_path));
            }
            let _crumb = crate::fs::breadcrumb::begin("model_load", &model_path);
            let _stderr_guard = stderr_suppress::StderrSuppressor::new().ok();

            let session = Session::builder()
                .map_err(|e| format!("ONNX session builder failed: {e}"))?
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .map_err(|e| format!("ONNX optimization level failed: {e}"))?
                .with_intra_threads(self.spec.threads)
                .map_err(|e| format!("ONNX intra threads failed: {e}"))?
                .commit_from_file(&model_path)
                .map_err(|e| format!("Failed to load ONNX model from {}: {e}", model_path.display()))?;

            log::info!("Loaded text embedding model {}: {}", self.spec.id, model_path.display());
            self.session = Some(session);
        }

        // Load tokenizer
        if self.tokenizer.is_none() {
            let tokenizer_path = self.ensure_tokenizer_file()?;

            let mut tokenizer = Tokenizer::from_file(&tokenizer_path)
                .map_err(|e| format!("Failed to load tokenizer from {}: {e}", tokenizer_path.display()))?;

            // Fixed padding to max_tokens (BGE, byte-stable) or none beyond
            // the text's own length (one text per call).
            tokenizer.with_padding(Some(PaddingParams {
                strategy: if self.spec.fixed_padding {
                    PaddingStrategy::Fixed(self.spec.max_tokens)
                } else {
                    PaddingStrategy::BatchLongest
                },
                direction: PaddingDirection::Right,
                pad_to_multiple_of: None,
                pad_id: self.spec.pad_id,
                pad_type_id: 0,
                pad_token: self.spec.pad_token.clone(),
            }));

            // Configure truncation
            tokenizer
                .with_truncation(Some(TruncationParams {
                    max_length: self.spec.max_tokens,
                    strategy: TruncationStrategy::LongestFirst,
                    stride: 0,
                    direction: TruncationDirection::Right,
                }))
                .map_err(|e| format!("Tokenizer truncation config failed: {e}"))?;

            log::info!("Loaded tokenizer: {}", tokenizer_path.display());
            self.tokenizer = Some(tokenizer);
        }

        Ok(())
    }

    /// Embed a text as-is (no prefix), returning an L2-normalized vector of
    /// [`Self::dimension`] values. For BGE this is both the query and the
    /// document embedding; prefixed models use [`Self::embed_query`] /
    /// [`Self::embed_document`].
    pub fn embed_text(&mut self, text: &str) -> Result<Vec<f32>, String> {
        self.embed_raw(text)
    }

    /// Embed a search query (the model's query prefix applied).
    pub fn embed_query(&mut self, text: &str) -> Result<Vec<f32>, String> {
        if self.spec.query_prefix.is_empty() {
            return self.embed_raw(text);
        }
        let prefixed = format!("{}{}", self.spec.query_prefix, text);
        self.embed_raw(&prefixed)
    }

    /// Embed a document / passage (the model's document prefix applied).
    pub fn embed_document(&mut self, text: &str) -> Result<Vec<f32>, String> {
        if self.spec.document_prefix.is_empty() {
            return self.embed_raw(text);
        }
        let prefixed = format!("{}{}", self.spec.document_prefix, text);
        self.embed_raw(&prefixed)
    }

    fn embed_raw(&mut self, text: &str) -> Result<Vec<f32>, String> {
        self.ensure_loaded()?;

        let spec = self.spec.clone();
        let session = self.session.as_mut().unwrap();
        let tokenizer = self.tokenizer.as_ref().unwrap();

        // Tokenize
        let encoding = tokenizer
            .encode(text, true)
            .map_err(|e| format!("Tokenization failed: {e}"))?;

        let input_ids: Vec<i64> = encoding.get_ids().iter().map(|&id| id as i64).collect();
        let attention_mask: Vec<i64> = encoding.get_attention_mask().iter().map(|&m| m as i64).collect();
        let token_type_ids: Vec<i64> = encoding.get_type_ids().iter().map(|&t| t as i64).collect();
        let seq_len = input_ids.len();
        let real_len = attention_mask.iter().filter(|&&m| m == 1).count().max(1);

        // Feed every input the graph declares, by name. Decoder-style
        // exports (Qwen3) also declare empty `past_key_values.*` caches.
        let tensor_2d = |name: &str, v: Vec<i64>| -> Result<SessionInputValue<'static>, String> {
            let arr = Array::from_shape_vec((1, seq_len), v).map_err(|e| format!("{name} array: {e}"))?;
            Ok(Tensor::from_array(arr).map_err(|e| format!("{name} tensor: {e}"))?.into())
        };
        let declared: Vec<(String, Vec<i64>)> = session
            .inputs()
            .iter()
            .map(|i| {
                let dims: Vec<i64> = i.dtype().tensor_shape().map(|s| s.to_vec()).unwrap_or_default();
                (i.name().to_string(), dims)
            })
            .collect();
        let mut inputs: Vec<(String, SessionInputValue<'static>)> = Vec::with_capacity(declared.len());
        for (name, dims) in declared {
            let value = match name.as_str() {
                "input_ids" => tensor_2d(&name, input_ids.clone())?,
                "attention_mask" => tensor_2d(&name, attention_mask.clone())?,
                "token_type_ids" => tensor_2d(&name, token_type_ids.clone())?,
                "position_ids" => tensor_2d(&name, (0..seq_len as i64).collect())?,
                n if n.starts_with("past_key_values.") => {
                    // Empty cache: batch 1, zero past length, fixed dims kept.
                    let shape: Vec<usize> = dims
                        .iter()
                        .enumerate()
                        .map(|(k, &d)| if d >= 0 { d as usize } else if k == 0 { 1 } else { 0 })
                        .collect();
                    let arr = Array::<f32, _>::from_shape_vec(IxDyn(&shape), Vec::new())
                        .map_err(|e| format!("{name} array: {e}"))?;
                    Tensor::from_array(arr).map_err(|e| format!("{name} tensor: {e}"))?.into()
                }
                other => return Err(format!("Embedding model {} declares an unsupported input '{other}'", spec.id)),
            };
            inputs.push((name, value));
        }

        // A graph that already pools (EmbeddingGemma's `sentence_embedding`)
        // wins; otherwise pool the first output's hidden states.
        let output_names: Vec<String> = session.outputs().iter().map(|o| o.name().to_string()).collect();
        let pooled_name = output_names.iter().find(|n| n.as_str() == "sentence_embedding").cloned();
        let hidden_name = output_names.first().cloned().unwrap_or_else(|| "last_hidden_state".to_string());

        let outputs = session.run(inputs).map_err(|e| format!("ONNX inference failed: {e}"))?;

        let native: Vec<f32> = if let Some(name) = pooled_name {
            let (_shape, data) = outputs
                .get(&name)
                .ok_or_else(|| format!("No output '{name}' from ONNX model"))?
                .try_extract_tensor::<f32>()
                .map_err(|e| format!("Failed to extract embedding tensor: {e}"))?;
            data.to_vec()
        } else {
            let (shape, data) = outputs
                .get(&hidden_name)
                .ok_or_else(|| format!("No output '{hidden_name}' from ONNX model"))?
                .try_extract_tensor::<f32>()
                .map_err(|e| format!("Failed to extract embedding tensor: {e}"))?;
            let width = *shape.last().unwrap_or(&0) as usize;
            if width == 0 || data.len() < seq_len * width {
                return Err(format!("Unexpected hidden-state shape {shape:?} for {} tokens", seq_len));
            }
            let row = |t: usize| &data[t * width..(t + 1) * width];
            match spec.pooling {
                Pooling::Cls => row(0).to_vec(),
                Pooling::LastToken => row(real_len - 1).to_vec(),
                Pooling::Mean => {
                    let mut acc = vec![0.0f32; width];
                    for t in 0..seq_len {
                        if attention_mask[t] == 1 {
                            for (a, v) in acc.iter_mut().zip(row(t)) {
                                *a += v;
                            }
                        }
                    }
                    acc.iter().map(|v| v / real_len as f32).collect()
                }
            }
        };

        if native.len() < spec.dimension {
            return Err(format!(
                "Expected at least {}-dim embedding from {}, got {}-dim",
                spec.dimension,
                spec.id,
                native.len()
            ));
        }
        // Matryoshka truncation (a no-op at the native width), then normalise.
        let embedding = &native[..spec.dimension];

        if embedding.iter().any(|v| !v.is_finite()) {
            return Err("Embedding contains non-finite values".to_string());
        }

        Ok(l2_normalize(embedding))
    }

    /// Embed multiple texts as-is. Returns embeddings in the same order as inputs.
    pub fn embed_batch(&mut self, texts: &[&str]) -> Result<Vec<Vec<f32>>, String> {
        texts.iter().map(|text| self.embed_text(text)).collect()
    }

    /// Embed stored texts (memories, descriptions), in input order.
    pub fn embed_documents(&mut self, texts: &[&str]) -> Result<Vec<Vec<f32>>, String> {
        texts.iter().map(|text| self.embed_document(text)).collect()
    }

    /// Embed search queries, in input order.
    pub fn embed_queries(&mut self, texts: &[&str]) -> Result<Vec<Vec<f32>>, String> {
        texts.iter().map(|text| self.embed_query(text)).collect()
    }
}

// ============================================================================
// Utilities
// ============================================================================

/// L2-normalize a vector to unit length.
fn l2_normalize(v: &[f32]) -> Vec<f32> {
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm.is_finite() && norm > 1e-10 {
        v.iter().map(|x| x / norm).collect()
    } else {
        vec![0.0; v.len()]
    }
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn l2_normalize_produces_unit_vector() {
        let v = vec![3.0, 4.0];
        let n = l2_normalize(&v);
        let mag: f32 = n.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((mag - 1.0).abs() < 1e-5);
        assert!((n[0] - 0.6).abs() < 1e-5);
        assert!((n[1] - 0.8).abs() < 1e-5);
    }

    fn described(yaml: &str) -> (EmbedModelSpec, Vec<String>) {
        let config = crate::fs::model_registry::parse_models_yml(yaml).unwrap();
        EmbedModelSpec::from_registry(&config.resolve().text_embedding)
    }

    const OWN_FILES: &str = "  model_path: embeddings/other/model.onnx\n  tokenizer_path: embeddings/other/tokenizer.json\n";

    #[test]
    fn no_description_is_the_default_model() {
        for yaml in ["{}", "text_embedding:\n  model_url: https://mirror.example.com/bge.onnx\n"] {
            let (spec, problems) = described(yaml);
            assert_eq!(spec, EmbedModelSpec::bge_small());
            assert!(problems.is_empty(), "{problems:?}");
        }
        // Naming the default needs no files of its own.
        let (spec, problems) = described("text_embedding:\n  model: bge-small-en-v1.5\n");
        assert_eq!(spec, EmbedModelSpec::bge_small());
        assert!(problems.is_empty());
    }

    #[test]
    fn a_known_model_is_picked_by_name() {
        let (spec, problems) =
            described(&format!("text_embedding:\n  model: EmbeddingGemma-2\n{OWN_FILES}"));
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(spec, EmbedModelSpec::named("embeddinggemma-2").unwrap());
        assert_eq!(spec.dimension, 768);

        let (spec, _) = described(&format!("text_embedding:\n  model: qwen3-embedding-0.6b\n{OWN_FILES}"));
        assert_eq!(spec.dimension, 1024);
    }

    #[test]
    fn an_unknown_model_is_described_field_by_field() {
        let (spec, problems) = described(&format!(
            "text_embedding:\n  model: my-multilingual\n  dimension: 768\n  pooling: mean\n  max_tokens: 256\n  query_prefix: \"query: \"\n  document_prefix: \"passage: \"\n  pad_token: \"<pad>\"\n  pad_id: 1\n{OWN_FILES}"
        ));
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(spec.id, "my-multilingual");
        assert_eq!(spec.dimension, 768);
        assert_eq!(spec.pooling, Pooling::Mean);
        assert_eq!(spec.max_tokens, 256);
        // The trailing space is part of the prefix and must survive.
        assert_eq!(spec.query_prefix, "query: ");
        assert_eq!(spec.document_prefix, "passage: ");
        assert_eq!(spec.pad_token, "<pad>");
        assert_eq!(spec.pad_id, 1);
        assert!(!spec.fixed_padding);
    }

    #[test]
    fn a_bad_description_falls_back_to_the_default_and_says_why() {
        for (yaml, expect) in [
            (format!("text_embedding:\n  model: nonsense\n{OWN_FILES}"), "not a model this app knows"),
            (format!("text_embedding:\n  dimension: 0\n{OWN_FILES}"), "out of range"),
            (format!("text_embedding:\n  dimension: 768\n  pooling: max\n{OWN_FILES}"), "pooling"),
            (format!("text_embedding:\n  dimension: 768\n  max_tokens: 0\n{OWN_FILES}"), "max_tokens"),
            // Another model at the default paths would be read as BGE-small.
            ("text_embedding:\n  model: embeddinggemma-2\n".to_string(), "model_path and tokenizer_path"),
        ] {
            let (spec, problems) = described(&yaml);
            assert_eq!(spec, EmbedModelSpec::bge_small(), "{yaml}");
            assert!(problems.len() == 1 && problems[0].contains(expect), "{yaml}: {problems:?}");
        }
    }

    #[test]
    fn the_fingerprint_follows_the_description() {
        let dir = tempfile::tempdir().unwrap();
        let model = dir.path().join("model.onnx");
        let tokenizer = dir.path().join("tokenizer.json");
        std::fs::write(&model, b"model bytes").unwrap();
        std::fs::write(&tokenizer, b"{}").unwrap();
        let sig = |spec: EmbedModelSpec| {
            TextEmbedder::with_spec(model.clone(), tokenizer.clone(), spec)
                .model_signature()
                .expect("files exist")
        };
        let default = sig(EmbedModelSpec::bge_small());
        assert_eq!(default, sig(EmbedModelSpec::bge_small()));
        // Same files, another description: other vectors, other fingerprint.
        let mean = EmbedModelSpec { pooling: Pooling::Mean, ..EmbedModelSpec::bge_small() };
        assert_ne!(default, sig(mean));
        let prefixed = EmbedModelSpec { document_prefix: "passage: ".into(), ..EmbedModelSpec::bge_small() };
        assert_ne!(default, sig(prefixed));
        // Same description, another file under the same name.
        std::fs::write(&model, b"other bytes").unwrap();
        assert_ne!(default, sig(EmbedModelSpec::bge_small()));
    }

    #[test]
    fn l2_normalize_zero_vector() {
        let v = vec![0.0, 0.0, 0.0];
        let n = l2_normalize(&v);
        assert!(n.iter().all(|&x| x == 0.0));
    }

    #[test]
    fn embedder_new_does_not_load() {
        let embedder = TextEmbedder::new(
            PathBuf::from("/nonexistent/model.onnx"),
            PathBuf::from("/nonexistent/tokenizer.json"),
        );
        assert!(!embedder.is_loaded());
        assert_eq!(embedder.dimension(), BGE_SMALL_DIMENSION);
    }

    #[test]
    fn embedder_missing_model_gives_structured_error() {
        let mut embedder = TextEmbedder::new(
            PathBuf::from("/tmp/no_such_dir/model.onnx"),
            PathBuf::from("/tmp/no_such_dir/tokenizer.json"),
        );
        let err = embedder.embed_text("hello").unwrap_err();
        // The frontend detects this marker and offers the download dialog.
        assert!(
            err.starts_with("MODEL_MISSING:text_embedding:"),
            "Error should carry the MODEL_MISSING marker: {err}"
        );
    }

    /// The BGE vectors must not move. Stored vectors (every
    /// `.mv2.embeddings.bin`, every `image_vectors.bin`) are compared with
    /// newly embedded queries, and their fingerprint covers the model files
    /// and the description, not this code. A change to the tokenizing,
    /// padding, pooling or normalizing would make old vectors match badly
    /// with no error anywhere.
    ///
    /// Values recorded from the pre-spec code on 2026-10-17, on Apple
    /// Silicon. Other CPUs give the same vectors except for the last bits
    /// (measured on x64 and on Windows on Arm: under 1e-7 per component),
    /// which no similarity search can see. So the comparison allows
    /// `BGE_STABLE_TOLERANCE`. The components are around 1e-2, so a
    /// different pooling or tokenizing lands far outside it. Skips when the
    /// model is not on disk.
    #[test]
    fn bge_vectors_are_stable() {
        /// Over 100 times the largest difference measured between CPUs.
        const BGE_STABLE_TOLERANCE: f32 = 1e-5;
        let models = Path::new(env!("CARGO_MANIFEST_DIR")).join("../models");
        let mut embedder = TextEmbedder::from_registry(&models);
        if !embedder.model_path.exists() {
            eprintln!("bge_vectors_are_stable: SKIPPED (no model)");
            return;
        }
        let expected: [(&str, [u32; 6]); 3] = [
            ("a photo of a cat", [0x3cb60159, 0x3b55caae, 0x3c53de7a, 0x3d9eeee6, 0xbc17cff1, 0xbc3e7e57]),
            ("woman looking away from camera", [0x3d63a260, 0x3d1fb2b0, 0xbbbbb631, 0x3cda9dd3, 0x3d6ee0a9, 0x3d3f99e9]),
            ("city", [0x3d5aae3a, 0xbd3dc973, 0x3d691197, 0xbc6ba4d0, 0xbd06fa4b, 0xbad6d87d]),
        ];
        for (text, bits) in expected {
            let v = embedder.embed_text(text).unwrap();
            assert_eq!(v.len(), BGE_SMALL_DIMENSION);
            for (i, want) in bits.iter().map(|b| f32::from_bits(*b)).enumerate() {
                assert!(
                    (v[i] - want).abs() <= BGE_STABLE_TOLERANCE,
                    "BGE vector moved for {text:?}: component {i} is {} (0x{:08x}), recorded {want} (0x{:08x})",
                    v[i],
                    v[i].to_bits(),
                    want.to_bits(),
                );
            }
            // embed_query / embed_document are the same for BGE (no prefixes).
            assert_eq!(embedder.embed_query(text).unwrap(), v);
            assert_eq!(embedder.embed_document(text).unwrap(), v);
        }
    }

    #[test]
    fn prefixes_apply_per_side() {
        let qwen = EmbedModelSpec::qwen3_embedding_0_6b(1024);
        assert!(qwen.query_prefix.starts_with("Instruct:"));
        assert!(qwen.document_prefix.is_empty());
        let gemma = EmbedModelSpec::embedding_gemma_2(768);
        assert!(gemma.query_prefix.starts_with("task: search result"));
        assert!(gemma.document_prefix.starts_with("title: none"));
        assert!(EmbedModelSpec::bge_small().query_prefix.is_empty());
    }

    /// Probe (ignored): prints a model's ONNX input/output names and the bit
    /// patterns of a few embeddings. `EMBED_PROBE_MODEL` / `EMBED_PROBE_TOKENIZER`
    /// point it at another model with `EMBED_PROBE_SPEC` = bge | qwen3 | gemma2;
    /// default = the registry's BGE files.
    /// `cargo test -q --lib text_embed::tests::probe -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn probe() {
        let models = Path::new(env!("CARGO_MANIFEST_DIR")).join("../models");
        let spec = match std::env::var("EMBED_PROBE_SPEC").as_deref() {
            Ok("qwen3") => EmbedModelSpec::qwen3_embedding_0_6b(1024),
            Ok("gemma2") => EmbedModelSpec::embedding_gemma_2(768),
            _ => EmbedModelSpec::bge_small(),
        };
        let mut embedder = match (std::env::var("EMBED_PROBE_MODEL"), std::env::var("EMBED_PROBE_TOKENIZER")) {
            (Ok(m), Ok(t)) => TextEmbedder::with_spec(PathBuf::from(m), PathBuf::from(t), spec),
            _ => TextEmbedder::from_registry(&models),
        };
        if !embedder.model_path.exists() {
            println!("probe: SKIPPED (no model at {})", embedder.model_path.display());
            return;
        }
        let t0 = std::time::Instant::now();
        embedder.ensure_loaded().unwrap();
        println!("loaded {} in {:.1} s", embedder.spec.id, t0.elapsed().as_secs_f32());
        let session = embedder.session.as_ref().unwrap();
        for i in session.inputs().iter().take(6) {
            println!("input  {} {:?}", i.name(), i.dtype());
        }
        for o in session.outputs().iter().take(3) {
            println!("output {} {:?}", o.name(), o.dtype());
        }
        for text in ["a photo of a cat", "woman looking away from camera", "city"] {
            let t0 = std::time::Instant::now();
            let v = embedder.embed_query(text).unwrap();
            let ms = t0.elapsed().as_secs_f32() * 1000.0;
            let bits: Vec<String> = v.iter().take(6).map(|x| format!("0x{:08x}", x.to_bits())).collect();
            println!("{text:?} dim {} {ms:.0} ms first6 [{}]", v.len(), bits.join(", "));
        }
        // Sanity: a query should sit closer to a matching passage than to an unrelated one.
        let q = embedder.embed_query("city").unwrap();
        let yes = embedder.embed_document("A wide street view of commercial buildings, vehicles and a crosswalk.").unwrap();
        let no = embedder.embed_document("Two infants lie on a patterned blanket, viewed from above.").unwrap();
        let dot = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
        println!("city vs street {:.3} · city vs infants {:.3}", dot(&q, &yes), dot(&q, &no));
        // `EMBED_PROBE_DUMP=<file>`: full vectors as JSON for a reference check
        // against a Python implementation of the same model.
        if let Ok(path) = std::env::var("EMBED_PROBE_DUMP") {
            let json = format!(
                "{{\"query_city\":{:?},\"doc_street\":{:?},\"doc_infants\":{:?}}}",
                q, yes, no
            );
            std::fs::write(&path, json).unwrap();
            println!("dumped vectors to {path}");
        }
    }

    #[test]
    fn registry_embedder_uses_registry_paths() {
        // The embedder must load the same files the downloader fetches.
        let embedder = TextEmbedder::from_registry(Path::new("/app/models"));
        let registry = crate::fs::resolve_models().text_embedding;
        assert_eq!(embedder.model_path, Path::new("/app/models").join(registry.model_path));
        assert_eq!(
            embedder.tokenizer_path,
            Path::new("/app/models").join(registry.tokenizer_path)
        );
    }
}
