//! Model registry: the single source of truth for which models the app uses
//! and where to download them from.
//!
//! Two layers, resolved newest-wins:
//!
//! 1. **Code defaults** — the `*_URL` / `*_PATH` constants below. Shipped with the
//!    build. Changing one here updates the default for *everyone* on the next
//!    launch, including users upgrading from an older build — because these
//!    values are NOT persisted into `userdata/settings.json` anymore (which is
//!    what caused stale default-model URLs to survive upgrades).
//! 2. **`userdata/models.yml`** — the player's overrides. Ships blank with
//!    explanatory comments. Filled-in values win over the code defaults and
//!    survive upgrades, so a custom build (high/low-VRAM, alternate vendors,
//!    private repos via `hf_token`) can be shared as a single file without
//!    touching player settings. The Model Manager writes choices made in the
//!    GUI here ([`update_models_config`]); hand edits work too.
//!
//! Resolution is `models.yml override (if non-blank) else code default`. The
//! downloader and the runtime loaders both resolve through here, so they can
//! never disagree.
//!
//! **Upgrade policy:** a blank field follows the code default, so a player who
//! never chose a model moves to a new default on upgrade; a filled field is the
//! player's and is honored. For image analysis, blank picks the best installed
//! pair (`analysis::vlm_select`); for the chat family, choosing the current
//! default stores blank. A default's old files are listed in
//! [`RETIRED_VLM_DEFAULTS`], which drives the "newer default available" offer
//! and the "remove old models" cleanup — nothing is ever deleted automatically.

use std::collections::{BTreeMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};

use serde::{Deserialize, Serialize};

use super::paths::get_paths;
use crate::analysis::models::CustomModel;

// ─── Code defaults (single source of truth) ──────────────────────────────

pub const TEXT_EMBEDDING_MODEL_URL: &str =
    "https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/main/onnx/model.onnx";
pub const TEXT_EMBEDDING_TOKENIZER_URL: &str =
    "https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/main/tokenizer.json";
pub const TEXT_EMBEDDING_MODEL_PATH: &str = "embeddings/bge-small-en-v1.5.onnx";
pub const TEXT_EMBEDDING_TOKENIZER_PATH: &str = "embeddings/bge-small-en-v1.5_tokenizer.json";

// When you change VLM_MODEL_PATH or VLM_MMPROJ_PATH, append the old pair to
// RETIRED_VLM_DEFAULTS so upgraders are offered the new one and can clean up.
//
// This is the one-size fallback, not what a machine normally gets: every
// download path (launcher offer, Model Manager tiers, Download All Missing
// Models) picks the quant for the machine's memory from VLM_TIERS; this pair
// is fetched only when it is that recommendation, already pinned, or offline.
pub const VLM_MODEL_URL: &str =
    "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q5_K_M.gguf";
pub const VLM_MMPROJ_URL: &str =
    "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/mmproj-F16.gguf";
pub const VLM_MODEL_PATH: &str = "analysis/gemma-4-E4B-it-Q5_K_M.gguf";
// Filename matches the actual bytes at VLM_MMPROJ_URL (F16 — the repo ships no
// Q8_0 mmproj). The old default said "Q8_0" while downloading F16 data.
pub const VLM_MMPROJ_PATH: &str = "analysis/mmproj-gemma-4-E4B-it-F16.gguf";
/// Image tokens per picture for analysis. llama.cpp gives Gemma 4 about 280
/// by default; at 560 it read busy scenes correctly where 280 misread them
/// (an office chair seen as a "couch"), for ~0.5 s more per photo. Measured
/// 2026-10-04 on 12 real photos.
pub const VLM_IMAGE_TOKENS: u32 = 560;

/// Public ungated SigLIP2 ONNX repo (resolve/main base).
pub const SIGLIP2_ONNX_BASE: &str =
    "https://huggingface.co/onnx-community/siglip2-so400m-patch14-384-ONNX/resolve/main";
/// A previously-shipped private SigLIP2 repo that returns 401 to anonymous users.
/// Kept so an override that still points here is transparently rewritten.
pub const OLD_PRIVATE_SIGLIP2_REPO: &str =
    "https://huggingface.co/alexwww94/SigLIP2-so400m-patch14-384-ONNX";

pub const CLIP_VISUAL_URL: &str =
    "https://huggingface.co/onnx-community/siglip2-so400m-patch14-384-ONNX/resolve/main/onnx/vision_model_int8.onnx";
pub const CLIP_TEXTUAL_URL: &str =
    "https://huggingface.co/onnx-community/siglip2-so400m-patch14-384-ONNX/resolve/main/onnx/text_model_int8.onnx";
pub const CLIP_TOKENIZER_URL: &str =
    "https://huggingface.co/onnx-community/siglip2-so400m-patch14-384-ONNX/resolve/main/tokenizer.json";
pub const CLIP_PATH: &str = "analysis/siglip2-so400m";

/// Download size of a file behind one of the built-in URLs above, so a
/// prompt can say how big a download is before anything is requested.
/// Measured 2026-12-26. `None` for any other URL (a mirror, another model):
/// its size is only known once the download starts.
pub fn known_download_bytes(url: &str) -> Option<u64> {
    match url {
        TEXT_EMBEDDING_MODEL_URL => Some(133_093_490),
        TEXT_EMBEDDING_TOKENIZER_URL => Some(711_396),
        CLIP_VISUAL_URL => Some(434_199_287),
        CLIP_TEXTUAL_URL => Some(711_126_655),
        CLIP_TOKENIZER_URL => Some(34_363_039),
        _ => None,
    }
}

/// Hugging Face repo the model browser opens, and the family the app is tuned
/// against.
///
/// A **folder**, not a file: the repo fixes the model family, and the app
/// picks the quantization from it that suits the player's machine. One repo
/// carries the whole ladder — ~21 chat quants from about 4 GB to 24 GB — plus
/// the optional vision projector and speculative-decoding head, so everything
/// the download flow offers comes from a single pointer.
///
/// Gemma 4 E4B is the default because it is the smallest member of the family
/// that still runs the full seven-slot dialogue topology on an 8–16 GB
/// machine. Point `chat_llm.repo` in `userdata/models.yml` at any other GGUF
/// repo to change families.
pub const CHAT_LLM_REPO: &str = "unsloth/gemma-4-E4B-it-GGUF";

/// A chat repo's smaller sibling in the same family: where a story's request
/// resolves when no size of the requested repo fits the machine (not whole,
/// not with its experts in RAM). Walked transitively, so the 31B reaches
/// E4B on a small card. E4B has no sibling — below it the app runs nothing.
/// Decided 2026-11-17: a machine under
/// the 26B's minimum spec plays E4B automatically, with the requested sizes
/// still listed for a player who knows better.
pub const SMALL_SIBLING: &[(&str, &str)] = &[
    ("unsloth/gemma-4-31B-it-GGUF", "unsloth/gemma-4-26B-A4B-it-GGUF"),
    ("unsloth/gemma-4-26B-A4B-it-GGUF", "unsloth/gemma-4-E4B-it-GGUF"),
];

/// The smaller sibling of `repo` (a bare `org/repo` id or any Hugging Face
/// URL into it), or `None` when it is the smallest of its line or unknown.
pub fn small_sibling(repo: &str) -> Option<&'static str> {
    let id = crate::analysis::repo::derive_repo_id(repo)?;
    SMALL_SIBLING
        .iter()
        .find(|(larger, _)| larger.eq_ignore_ascii_case(&id))
        .map(|(_, smaller)| *smaller)
}

// ─── Image-analysis tiers ──────────────────────────────────────────────────

/// A size tier for the image-analysis model: a Hugging Face repo (a model
/// family at every quantization, plus its vision projector); the quant is
/// picked per machine by the fit estimator, exactly as for chat models.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct VlmTier {
    pub id: &'static str,
    pub label: &'static str,
    pub repo: &'static str,
    /// One line for the picker: who it is for and what it costs.
    pub blurb: &'static str,
}

/// The tiers the launcher offers when images lack descriptions (and the
/// Model Manager lists). Measured 2026-10-18 on 42 labelled photos:
/// the 26B-A4B follows the
/// description rules the small model ignores (facing, gaze, eyes closed,
/// no filler) at every quant down to 2-bit, and lifts retrieval; it is
/// ~2.5× slower per photo. `low` is the code default (`VLM_MODEL_URL`).
pub const VLM_TIERS: &[VlmTier] = &[
    VlmTier {
        id: "low",
        label: "Gemma 4 E4B",
        repo: "unsloth/gemma-4-E4B-it-GGUF",
        blurb: "Good for entry level GPUs.",
    },
    VlmTier {
        id: "medium",
        label: "Gemma 4 26B",
        repo: "unsloth/gemma-4-26B-A4B-it-GGUF",
        blurb: "Better for GPUs with more RAM. Slower, but more accurate.",
    },
    VlmTier {
        id: "high",
        label: "Gemma 4 31B",
        repo: "unsloth/gemma-4-31B-it-GGUF",
        blurb: "Needs a GPU with lots of RAM. Very slow, but the most accurate.",
    },
];

/// Whether a tier that fits is still too slow to recommend on this kind of
/// memory. The 31B is dense: every token reads the whole file, so on an RTX
/// Spark's shared memory it fits a 64 GB carve-out and generates at about
/// 9 tokens/s (measured 2026-12-15). The 26B-A4B reads
/// only its active experts. The 31B stays listed for a player who wants it.
pub fn vlm_tier_too_slow(tier_id: &str, kind: crate::llm::hardware::BudgetKind) -> bool {
    tier_id == "high" && kind == crate::llm::hardware::BudgetKind::NvidiaUnified
}

// ─── Retired defaults (upgrade offer + cleanup) ──────────────────────────

/// A VLM pair that used to be the code default.
#[derive(Debug, Clone, Copy)]
pub struct RetiredVlm {
    /// Shown to the player ("Keep my current one: <label>").
    pub label: &'static str,
    pub model_path: &'static str,
    pub mmproj_path: &'static str,
    /// Where it was downloaded from, when known — written into `models.yml` if
    /// the player keeps it, so the file stays shareable.
    pub model_url: Option<&'static str>,
    pub mmproj_url: Option<&'static str>,
}

/// Every former default VLM pair, oldest first. Append the outgoing pair
/// whenever `VLM_MODEL_PATH` / `VLM_MMPROJ_PATH` change.
pub const RETIRED_VLM_DEFAULTS: &[RetiredVlm] = &[
    // The settings.json-era default, before the registry existed.
    RetiredVlm {
        label: "Qwen3 VL 4B",
        model_path: "analysis/Qwen3-VL-4B-Instruct-Q4_K_M.gguf",
        mmproj_path: "analysis/mmproj-Qwen3-VL-4B-F16.gguf",
        model_url: None,
        mmproj_url: None,
    },
    // Same model; the projector was saved under a "Q8_0" name while the bytes
    // were F16. Renamed on 2026-07-02 (P2G.1).
    RetiredVlm {
        label: "Gemma 4 E4B (older vision projector file)",
        model_path: "analysis/gemma-4-E4B-it-Q5_K_M.gguf",
        mmproj_path: "analysis/mmproj-gemma-4-E4B-it-Q8_0.gguf",
        model_url: Some(
            "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q5_K_M.gguf",
        ),
        mmproj_url: Some(
            "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/mmproj-F16.gguf",
        ),
    },
];

// ─── models.yml override schema (all fields optional / blank = use default) ──

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct TextEmbeddingOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokenizer_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokenizer_path: Option<String>,
    /// A model the app has a description for (`bge-small-en-v1.5`,
    /// `qwen3-embedding-0.6b`, `embeddinggemma-2`), or any name for a model
    /// described by the fields below.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Vector size. Below the model's own size it keeps the first values
    /// (for models trained to allow that).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dimension: Option<usize>,
    /// `cls`, `mean` or `last_token`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pooling: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<usize>,
    /// Text put in front of a search query / a stored text. Kept exactly as
    /// written: a trailing space is often part of it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query_prefix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_prefix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pad_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pad_id: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct VlmOverride {
    /// A model **family** for image analysis: a Hugging Face GGUF repo
    /// (`org/name` or a huggingface.co link) that ships a vision projector.
    /// The Model Manager's "Download an image analysis model" and the launch-time
    /// offer then recommend the size from this family that fits the
    /// machine, instead of the built-in tiers ([`VLM_TIERS`]). Does not pin
    /// a pair by itself (`model_path` / `mmproj_path` do that).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mmproj_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mmproj_path: Option<String>,
    /// Replacement for the built-in image-description prompt
    /// (`analysis::vlm::DEFAULT_VLM_PROMPT`). Blank/missing ⇒ built-in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// Image tokens the vision projector produces per picture (llama-server
    /// `--image-min-tokens`/`--image-max-tokens`). Missing ⇒
    /// [`VLM_IMAGE_TOKENS`]; 0 ⇒ the model's own default.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_tokens: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct ClipOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visual_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub textual_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokenizer_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct ChatLlmOverride {
    /// Hugging Face repo the model browser lists. Accepts `org/repo` or any
    /// URL into it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    /// Optional default chat model download URL (a build may ship one).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_url: Option<String>,
    /// Where that chat model lands under models/.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_path: Option<String>,
}

/// Parsed `userdata/models.yml`. Missing file or parse error ⇒ all defaults.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct ModelsConfig {
    /// Hugging Face access token, sent only to `huggingface.co` hosts (for
    /// private/gated repos). Blank ⇒ anonymous downloads.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hf_token: Option<String>,
    pub text_embedding: TextEmbeddingOverride,
    pub vlm: VlmOverride,
    pub clip: ClipOverride,
    pub chat_llm: ChatLlmOverride,
    /// Extra models surfaced in the Model Manager / VLM comparison tool.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub custom_models: Vec<CustomModel>,
    /// Top-level keys this build doesn't know (a newer build's settings, or a
    /// typo). Kept so a GUI save never silently drops them.
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_yaml::Value>,
}

// ─── Resolved registry (code default <- models.yml override) ─────────────

#[derive(Debug, Clone, Serialize)]
pub struct ResolvedTextEmbedding {
    pub model_url: String,
    pub model_path: String,
    pub tokenizer_url: String,
    pub tokenizer_path: String,
    /// `models.yml` names both files itself. Required for any model but the
    /// default: the default paths hold BGE-small.
    pub own_files: bool,
    // The model's description, as written in `models.yml` (all unset = the
    // default model). Read by `EmbedModelSpec::from_registry`.
    pub model: Option<String>,
    pub dimension: Option<usize>,
    pub pooling: Option<String>,
    pub max_tokens: Option<usize>,
    pub query_prefix: Option<String>,
    pub document_prefix: Option<String>,
    pub pad_token: Option<String>,
    pub pad_id: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ResolvedVlm {
    /// `vlm.repo` from models.yml (a family for the size recommendation), or
    /// `None` for the built-in tiers.
    pub repo: Option<String>,
    pub model_url: String,
    pub model_path: String,
    pub mmproj_url: String,
    pub mmproj_path: String,
    /// The `models.yml` prompt override, or `None` for the built-in prompt.
    /// Resolve the prompt to send with `analysis::vlm::analysis_prompt()`.
    pub prompt: Option<String>,
    /// Image tokens per picture; `None` = the model's own default.
    pub image_tokens: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ResolvedClip {
    pub visual_url: String,
    pub textual_url: String,
    pub tokenizer_url: String,
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ResolvedChatLlm {
    /// Repo the model browser lists. Always set — falls back to
    /// [`CHAT_LLM_REPO`].
    pub repo: String,
    pub default_url: Option<String>,
    pub default_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedModels {
    pub text_embedding: ResolvedTextEmbedding,
    pub vlm: ResolvedVlm,
    pub clip: ResolvedClip,
    pub chat_llm: ResolvedChatLlm,
    pub hf_token: Option<String>,
}

/// Trim a YAML string override; treat empty/whitespace as "not set".
fn or_default(over: &Option<String>, default: &str) -> String {
    blank_to_none(over).unwrap_or_else(|| default.to_string())
}

/// Normalize an optional override: `Some("")`/whitespace ⇒ `None`.
pub fn blank_to_none(over: &Option<String>) -> Option<String> {
    over.as_ref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

/// Rewrite a CLIP url that still points at the old private repo to the public one.
fn effective_clip_url(configured: &str, suffix: &str) -> String {
    if configured.starts_with(OLD_PRIVATE_SIGLIP2_REPO) {
        format!("{}/{}", SIGLIP2_ONNX_BASE, suffix)
    } else {
        configured.to_string()
    }
}

impl ModelsConfig {
    /// Merge this override layer over the code defaults.
    pub fn resolve(&self) -> ResolvedModels {
        ResolvedModels {
            text_embedding: ResolvedTextEmbedding {
                model_url: or_default(&self.text_embedding.model_url, TEXT_EMBEDDING_MODEL_URL),
                model_path: or_default(&self.text_embedding.model_path, TEXT_EMBEDDING_MODEL_PATH),
                tokenizer_url: or_default(
                    &self.text_embedding.tokenizer_url,
                    TEXT_EMBEDDING_TOKENIZER_URL,
                ),
                tokenizer_path: or_default(
                    &self.text_embedding.tokenizer_path,
                    TEXT_EMBEDDING_TOKENIZER_PATH,
                ),
                own_files: blank_to_none(&self.text_embedding.model_path).is_some()
                    && blank_to_none(&self.text_embedding.tokenizer_path).is_some(),
                model: blank_to_none(&self.text_embedding.model),
                dimension: self.text_embedding.dimension,
                pooling: blank_to_none(&self.text_embedding.pooling),
                max_tokens: self.text_embedding.max_tokens,
                query_prefix: self.text_embedding.query_prefix.clone().filter(|p| !p.is_empty()),
                document_prefix: self.text_embedding.document_prefix.clone().filter(|p| !p.is_empty()),
                pad_token: blank_to_none(&self.text_embedding.pad_token),
                pad_id: self.text_embedding.pad_id,
            },
            vlm: ResolvedVlm {
                repo: blank_to_none(&self.vlm.repo),
                model_url: or_default(&self.vlm.model_url, VLM_MODEL_URL),
                model_path: or_default(&self.vlm.model_path, VLM_MODEL_PATH),
                mmproj_url: or_default(&self.vlm.mmproj_url, VLM_MMPROJ_URL),
                mmproj_path: or_default(&self.vlm.mmproj_path, VLM_MMPROJ_PATH),
                prompt: blank_to_none(&self.vlm.prompt),
                image_tokens: match self.vlm.image_tokens.unwrap_or(VLM_IMAGE_TOKENS) {
                    0 => None,
                    n => Some(n),
                },
            },
            clip: ResolvedClip {
                visual_url: effective_clip_url(
                    &or_default(&self.clip.visual_url, CLIP_VISUAL_URL),
                    "onnx/vision_model_int8.onnx",
                ),
                textual_url: effective_clip_url(
                    &or_default(&self.clip.textual_url, CLIP_TEXTUAL_URL),
                    "onnx/text_model_int8.onnx",
                ),
                tokenizer_url: effective_clip_url(
                    &or_default(&self.clip.tokenizer_url, CLIP_TOKENIZER_URL),
                    "tokenizer.json",
                ),
                path: or_default(&self.clip.path, CLIP_PATH),
            },
            chat_llm: ResolvedChatLlm {
                repo: or_default(&self.chat_llm.repo, CHAT_LLM_REPO),
                default_url: blank_to_none(&self.chat_llm.default_url),
                default_path: blank_to_none(&self.chat_llm.default_path),
            },
            hf_token: blank_to_none(&self.hf_token),
        }
    }

    /// Blank strings become "not set", so a rewrite drops `key: ""` lines
    /// rather than preserving them as live-but-empty overrides.
    fn normalized(mut self) -> Self {
        for field in [
            &mut self.hf_token,
            &mut self.text_embedding.model_url,
            &mut self.text_embedding.model_path,
            &mut self.text_embedding.tokenizer_url,
            &mut self.text_embedding.tokenizer_path,
            &mut self.text_embedding.model,
            &mut self.text_embedding.pooling,
            &mut self.text_embedding.pad_token,
            &mut self.vlm.model_url,
            &mut self.vlm.model_path,
            &mut self.vlm.mmproj_url,
            &mut self.vlm.mmproj_path,
            &mut self.vlm.prompt,
            &mut self.clip.visual_url,
            &mut self.clip.textual_url,
            &mut self.clip.tokenizer_url,
            &mut self.clip.path,
            &mut self.chat_llm.repo,
            &mut self.chat_llm.default_url,
            &mut self.chat_llm.default_path,
        ] {
            *field = blank_to_none(field);
        }
        self
    }

    /// Whether the player has chosen a VLM (any model/projector field set).
    /// A prompt-only override still follows the default model.
    pub fn vlm_overridden(&self) -> bool {
        [
            &self.vlm.model_url,
            &self.vlm.model_path,
            &self.vlm.mmproj_url,
            &self.vlm.mmproj_path,
        ]
        .iter()
        .any(|field| blank_to_none(field).is_some())
    }
}

// ─── GUI edits (pure: operate on a config, persisted by update_models_config) ──

/// A VLM pair chosen in the Model Manager.
#[derive(Debug, Clone, Deserialize)]
pub struct VlmChoice {
    pub model_path: String,
    pub mmproj_path: String,
    pub model_url: Option<String>,
    pub mmproj_url: Option<String>,
}

/// Point the VLM at `choice`, or back at the app default with `None`.
///
/// Blank means automatic (`analysis::vlm_select`): the best installed pair,
/// which need not be the built-in default. So naming the default pair pins it
/// like any other. The prompt override is untouched either way.
pub fn set_vlm_choice(cfg: &mut ModelsConfig, choice: Option<VlmChoice>) {
    match choice {
        None => {
            cfg.vlm.model_url = None;
            cfg.vlm.model_path = None;
            cfg.vlm.mmproj_url = None;
            cfg.vlm.mmproj_path = None;
        }
        Some(choice) => {
            cfg.vlm.model_path = Some(choice.model_path);
            cfg.vlm.mmproj_path = Some(choice.mmproj_path);
            cfg.vlm.model_url = choice.model_url;
            cfg.vlm.mmproj_url = choice.mmproj_url;
        }
    }
}

/// Set the chat model family (`org/repo`), or back to the app default with
/// `None`. Choosing the default repo stores blank.
pub fn set_chat_repo(cfg: &mut ModelsConfig, repo: Option<String>) {
    cfg.chat_llm.repo = repo.filter(|r| !r.eq_ignore_ascii_case(CHAT_LLM_REPO));
}

// ─── Upgrade offer + cleanup ─────────────────────────────────────────────

/// The VLM side of "what changed since the last upgrade".
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct VlmUpgradeStatus {
    /// A newer default is available and the player never chose a VLM, but the
    /// new default isn't downloaded yet while an older default is.
    pub offer: Option<VlmUpgradeOffer>,
    /// Former default files that nothing uses any more.
    pub cleanup: Vec<RetiredFile>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VlmUpgradeOffer {
    /// Label of the older default that is installed.
    pub installed_label: String,
    pub retired_model_path: String,
    pub retired_mmproj_path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RetiredFile {
    /// Relative to `models/`.
    pub path: String,
    pub size_bytes: u64,
}

/// Normalize a path for comparison against registry paths (relative to
/// `models/`, forward slashes).
pub fn normalize_model_ref(path: &str, models_dir: &Path) -> String {
    super::stored_path::rebase(path, models_dir)
}

/// Decide the upgrade offer and cleanup list.
///
/// `size_of(path)` returns the file's size if it exists under `models/`.
/// `referenced` holds every model path something still points at (settings,
/// story preferences), normalized with [`normalize_model_ref`]; the resolved
/// registry is added here. `tuned_pair_ready`: a Gemma 4 pair (such as the
/// player's chat model with its image reader) already does the job, so there
/// is nothing newer to download and the old files are free to go.
pub fn vlm_upgrade_status(
    cfg: &ModelsConfig,
    size_of: impl Fn(&str) -> Option<u64>,
    referenced: &HashSet<String>,
    tuned_pair_ready: bool,
) -> VlmUpgradeStatus {
    let resolved = cfg.resolve().vlm;
    let installed = |path: &str| size_of(path).is_some();

    let offer = if !cfg.vlm_overridden()
        && !tuned_pair_ready
        && !(installed(VLM_MODEL_PATH) && installed(VLM_MMPROJ_PATH))
    {
        RETIRED_VLM_DEFAULTS
            .iter()
            .rev()
            .find(|old| installed(old.model_path) && installed(old.mmproj_path))
            .map(|old| VlmUpgradeOffer {
                installed_label: old.label.to_string(),
                retired_model_path: old.model_path.to_string(),
                retired_mmproj_path: old.mmproj_path.to_string(),
            })
    } else {
        None
    };

    // Only once the model in use is actually here — until then an old file may
    // still be what the analysis loader falls back to.
    let mut cleanup = Vec::new();
    let own_pair_ready = installed(&resolved.model_path) && installed(&resolved.mmproj_path);
    if own_pair_ready || tuned_pair_ready {
        let mut seen = HashSet::new();
        for old in RETIRED_VLM_DEFAULTS {
            for path in [old.model_path, old.mmproj_path] {
                let in_use = path == VLM_MODEL_PATH
                    || path == VLM_MMPROJ_PATH
                    || path == resolved.model_path
                    || path == resolved.mmproj_path
                    || referenced.contains(path);
                if in_use || !seen.insert(path) {
                    continue;
                }
                if let Some(size_bytes) = size_of(path) {
                    cleanup.push(RetiredFile { path: path.to_string(), size_bytes });
                }
            }
        }
    }

    VlmUpgradeStatus { offer, cleanup }
}

/// Look up a retired default by its pair.
pub fn retired_vlm(model_path: &str, mmproj_path: &str) -> Option<&'static RetiredVlm> {
    RETIRED_VLM_DEFAULTS
        .iter()
        .find(|old| old.model_path == model_path && old.mmproj_path == mmproj_path)
}

// ─── Cached accessor, reload, and writes ─────────────────────────────────

static MODELS_CONFIG: RwLock<Option<ModelsConfig>> = RwLock::new(None);
/// The parse error from the last read, shown in the Model Manager.
static MODELS_FILE_ERROR: RwLock<Option<String>> = RwLock::new(None);
/// Serializes read-modify-write cycles on the file.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Load `userdata/models.yml`, caching the result. A missing file, empty file,
/// or parse error all resolve to an empty (all-defaults) config — the registry
/// must never block startup just because the override file is malformed.
pub fn get_models_config() -> ModelsConfig {
    {
        let guard = MODELS_CONFIG.read().unwrap();
        if let Some(cfg) = guard.as_ref() {
            return cfg.clone();
        }
    }
    reload_models_config()
}

/// Re-read `models.yml` from disk, replacing the cache. Hand edits to the
/// VLM and chat repo take effect from here; the image-search and memory
/// models are loaded once per process and still need a restart.
pub fn reload_models_config() -> ModelsConfig {
    let (cfg, error) = load_models_config(&models_yml_path());
    *MODELS_CONFIG.write().unwrap() = Some(cfg.clone());
    *MODELS_FILE_ERROR.write().unwrap() = error;
    cfg
}

/// The YAML error that made the last read fall back to defaults, if any.
pub fn models_file_error() -> Option<String> {
    MODELS_FILE_ERROR.read().unwrap().clone()
}

/// The fully-resolved registry (code defaults <- models.yml override).
pub fn resolve_models() -> ResolvedModels {
    get_models_config().resolve()
}

pub fn models_yml_path() -> PathBuf {
    get_paths().userdata.join("models.yml")
}

/// Parse the file's text. Comment-only and empty files are an empty config.
pub(crate) fn parse_models_yml(text: &str) -> Result<ModelsConfig, serde_yaml::Error> {
    let only_comments = text.lines().all(|line| {
        let line = line.trim();
        line.is_empty() || line.starts_with('#')
    });
    if only_comments {
        return Ok(ModelsConfig::default());
    }
    serde_yaml::from_str(text)
}

fn load_models_config(path: &Path) -> (ModelsConfig, Option<String>) {
    let content = match std::fs::read_to_string(path) {
        Ok(c) => c,
        Err(_) => return (ModelsConfig::default(), None),
    };
    match parse_models_yml(&content) {
        Ok(cfg) => (cfg, None),
        Err(e) => {
            log::warn!("models.yml: parse error, falling back to built-in defaults: {e}");
            (ModelsConfig::default(), Some(e.to_string()))
        }
    }
}

/// Apply `edit` to `models.yml` and save it, then refresh the cache.
///
/// Refuses to save over a file that doesn't parse, so a hand edit with a typo
/// is never replaced by defaults. The file is re-rendered in the template's
/// layout; if it held anything the rendering would not reproduce (hand-written
/// comments, custom layout), the previous text is kept as `models.yml.bak`.
pub fn update_models_config(edit: impl FnOnce(&mut ModelsConfig)) -> Result<ModelsConfig, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let cfg = update_models_file(&models_yml_path(), edit)?;
    *MODELS_CONFIG.write().unwrap() = Some(cfg.clone());
    *MODELS_FILE_ERROR.write().unwrap() = None;
    Ok(cfg)
}

fn backup_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.bak", path.display()))
}

fn update_models_file(
    path: &Path,
    edit: impl FnOnce(&mut ModelsConfig),
) -> Result<ModelsConfig, String> {
    let existing = match std::fs::read_to_string(path) {
        Ok(text) => Some(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
    };
    let mut cfg = match existing.as_deref() {
        Some(text) => parse_models_yml(text)
            .map_err(|e| {
                format!(
                    "{} has a YAML error, so it was not changed: {e}. Fix or delete the file, then try again.",
                    path.display()
                )
            })?
            .normalized(),
        None => ModelsConfig::default(),
    };
    let canonical_before = render_models_yml(&cfg);

    edit(&mut cfg);
    let cfg = cfg.normalized();
    let rendered = render_models_yml(&cfg);

    if let Some(text) = &existing {
        if *text == rendered {
            return Ok(cfg);
        }
        if *text != canonical_before && !is_untouched_template(text) {
            std::fs::write(backup_path(path), text)
                .map_err(|e| format!("Could not back up {}: {e}", path.display()))?;
        }
    }

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let mut file = atomic_write_file::AtomicWriteFile::open(path)
        .map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    file.write_all(rendered.as_bytes())
        .map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    file.commit()
        .map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    Ok(cfg)
}

// ─── The file's layout: header + documented sections ─────────────────────
//
// Each section is its documentation plus a commented example. Rendering keeps
// every section's documentation and swaps the example for live YAML when the
// section has values — so the file stays self-documenting after the GUI
// writes it, and the untouched template is simply the empty config rendered.

const TEMPLATE_HEADER: &str = r##"# ════════════════════════════════════════════════════════════════════════════
#  models.yml — which AI models Agentic Story uses, and where they come from
# ════════════════════════════════════════════════════════════════════════════
#
# Everything here is OPTIONAL. The app ships sensible built-in defaults; this
# file only exists so you can override them.
#
# HOW IT WORKS
#   - The Model Manager (in the app) saves your choices here for you — pick a
#     different image analysis model or chat model family there and this file
#     updates. You can also edit it by hand.
#   - Every setting starts commented out (#) or blank ("") = built-in default.
#     Built-in defaults follow app updates: when a new version ships a better
#     model, you get it. A value you fill in is kept across updates.
#   - To override one by hand: delete the leading "# " from that line AND from
#     its section header (e.g. "vlm:"), then fill in a value. Indent with
#     spaces, never tabs — this is YAML.
#   - Hand edits are picked up the next time you open the Model Manager (the
#     clip and text_embedding models: after an app restart).
#   - A typo that breaks the YAML makes the app ignore the WHOLE file and use
#     the defaults (the error is written to userdata/logs/app.log), and the
#     Model Manager won't save over it until it's fixed. Nothing crashes.
#   - When the Model Manager saves, it rewrites this file in this layout.
#     Comments you added yourself are not carried over; the previous version
#     is kept as models.yml.bak.
#   - Share the file to share a setup (a low-VRAM build, a different model
#     vendor, a private repo...).
#
# PATHS
#   "..._path" values are relative to the app's models/ folder
#   (e.g. analysis/my-vlm.gguf -> models/analysis/my-vlm.gguf). The vision
#   model paths also accept an absolute path.
#   "..._url" values are where the Model Manager downloads that file from. If
#   you copy a file into models/ yourself, set only the _path.
#
# What is NOT here: which chat model size you picked and your play preferences
# live in settings.json (Settings / Model Manager in the app).
"##;

struct TemplateSection {
    /// Top-level YAML key this section documents.
    key: &'static str,
    doc: &'static str,
    /// Commented-out example, shown while the section has no values.
    example: &'static str,
}

const TEMPLATE_SECTIONS: &[TemplateSection] = &[
    TemplateSection {
        key: "hf_token",
        doc: r##"# ─── Hugging Face token ─────────────────────────────────────────────────────
# Only needed to download from private or gated Hugging Face repos. Sent only
# to huggingface.co, never anywhere else. Leave blank for anonymous downloads.
#
"##,
        example: "# hf_token: hf_xxx\n",
    },
    TemplateSection {
        key: "vlm",
        doc: r##"# ─── vlm: image analysis (vision model) ─────────────────────────────────────
# Writes a text description (.txt next to each image) for every story and
# character image, so the story can pick fitting pictures. Runs on launch for
# images that don't have a description yet. Pick one in the Model Manager
# (Image Analysis Model), or set it here.
#
# Left blank, the app picks the best model you have: the largest Gemma 4 that
# fits your memory and has its vision projector. A Gemma 4 chat model can do
# this job, so usually only its projector (about 1 GB) has to be downloaded.
# If you have none, the app offers the size that fits your memory, and only
# when you have images without a description.
# The model is a PAIR of GGUF files: the language model + its vision projector
# ("mmproj"). They must come from the same model family — override both.
# If the pair named here isn't installed, the app picks one as if this were
# blank. An older default analysis model is never picked that way.
#
# repo: a FAMILY of vision models instead of one file — a Hugging Face GGUF
# repo ("org/name" or a huggingface.co link) that ships a vision projector
# ("mmproj"), e.g. unsloth/gemma-4-12B-it-GGUF. The Model Manager's "Download an
# image analysis model" and the launch-time offer then recommend the size from THAT
# family that fits your memory, instead of the built-in Gemma 4 sizes (E4B /
# 26B / 31B). Setting repo alone changes nothing until you download from it;
# model_path + mmproj_path still name the exact pair in use.
#
# image_tokens: how much picture detail the model sees (default 560; 0 = the
# model's own default, ~280 for Gemma 4). More is slower but reads busy scenes
# and text better.
#
# prompt: replaces the built-in instructions the vision model gets for each
# image. The example below IS the built-in prompt — uncomment it as a starting
# point. Blank or missing = built-in prompt (recommended). Your prompt MUST ask
# for the answer in this shape, or the app can't read it (a warning appears in
# the Transparency Pane, Ctrl+D):
#     DESCRIPTION:  <prose describing the image>
#     TEXT:         <optional: any readable text in the image, quoted>
#     TAGS:         <comma-separated tags>
# Images that already have a .txt description are NOT redone when the model or
# prompt changes. To redo them, delete their .txt files (copy any you wrote
# yourself first): the app describes every image without one the next time the
# launcher opens. To redo one image, open its description in the Media Search
# Tester (Authoring Tools) and choose "Re-analyze with VLM".
#
"##,
        // Generated from the built-in prompt: see `vlm_template_example`.
        example: "",
    },
    TemplateSection {
        key: "clip",
        doc: r##"# ─── clip: image search ─────────────────────────────────────────────────────
# Matches images to what's happening in the story. ONNX files in a folder
# (visual.onnx, textual.onnx, tokenizer.json).
#
# The app is built around SigLIP2 so400m (384px). Use these only to point at a
# mirror or another copy of that same model — a different model gives wrong
# search results. Changes apply after an app restart.
#
"##,
        example: r##"# clip:
#   visual_url:    ""
#   textual_url:   ""
#   tokenizer_url: ""
#   path:          ""   # folder under models/, e.g. analysis/siglip2-so400m
"##,
    },
    TemplateSection {
        key: "text_embedding",
        doc: r##"# ─── text_embedding: memory search ──────────────────────────────────────────
# Lets characters recall relevant memories. Small ONNX model + tokenizer.
#
# The default is BGE-small-en-v1.5 (English, 384 values per memory). To point
# at a mirror or another copy of it, set only the urls or paths.
#
# TO USE A DIFFERENT MODEL (another language, a larger model), name its files
# AND describe it. Both paths are required: the default paths hold BGE-small.
#   model: one the app already knows (bge-small-en-v1.5, qwen3-embedding-0.6b,
#          embeddinggemma-2), or any name of your own for another ONNX model.
#   dimension: values per memory. Required for a model the app doesn't know.
#          Smaller than the model's own size keeps the first values, for
#          models trained to allow that.
#   pooling: cls, mean or last_token (how the model's output becomes one
#          vector; its model card says which).
#   max_tokens, pad_token, pad_id: the tokenizer's limits and padding.
#   query_prefix, document_prefix: text some models want in front of a search
#          and in front of a stored memory. Quote them; spaces count.
#
# Your memories are stored as text and are never changed by this. The search
# index beside each one (the .embeddings.bin file) and the image description
# index are rebuilt for the new model the first time they are used; the
# Transparency Pane (Ctrl+D) shows it. Switching back rebuilds them again.
# A description the app can't use is reported there too, and the default
# model is used instead. Changes apply after an app restart.
#
"##,
        example: r##"# text_embedding:
#   model_url:      ""
#   model_path:     ""   # e.g. embeddings/my-embedder.onnx
#   tokenizer_url:  ""
#   tokenizer_path: ""
#   model:          ""   # e.g. embeddinggemma-2
#   dimension:      768
#   pooling:        mean
#   max_tokens:     512
#   query_prefix:   "task: search result | query: "
#   document_prefix: "title: none | text: "
#   pad_token:      "<pad>"
#   pad_id:         0
"##,
    },
    TemplateSection {
        key: "chat_llm",
        doc: r##"# ─── chat_llm: the model the characters talk with ───────────────────────────
# repo is the Hugging Face repo the in-app model browser lists, e.g.
# unsloth/gemma-4-12b-it-GGUF. It's a FOLDER, not a file: the app picks the
# size that fits this machine, and offers the repo's vision projector (mmproj)
# and speedup model (MTP) alongside it. Change it in the Model Manager
# ("Model family"), or set it here. The size you picked stays in settings.json,
# because the right size depends on each computer's memory.
#
"##,
        example: r##"# chat_llm:
#   repo:         ""
#   default_url:  ""   # optional: pin one exact chat model file instead
#   default_path: ""   # where that file lands under models/
"##,
    },
    TemplateSection {
        key: "custom_models",
        doc: r##"# ─── custom_models: extra entries in the Model Manager ──────────────────────
# Lists models you've placed in models/ yourself, so the Model Manager and the
# VLM comparison tool can see them. model_type is Clip, Vlm or VlmMmproj.
#
"##,
        example: r##"# custom_models:
#   - id: my-vlm
#     name: My Custom VLM
#     model_type: Vlm
#     format: gguf
#     path: analysis/my-vlm.gguf
"##,
    },
];

const EXTRA_SECTION_DOC: &str = r##"# ─── other settings ─────────────────────────────────────────────────────────
# Kept as written. This version of the app doesn't use them (they may be for a
# newer version, or contain a typo).
#
"##;

/// Serialize one top-level key as a YAML block.
fn yaml_block(key: &str, value: serde_yaml::Value) -> String {
    let mut map = serde_yaml::Mapping::new();
    map.insert(serde_yaml::Value::String(key.to_string()), value);
    serde_yaml::to_string(&map).unwrap_or_default()
}

/// The commented `vlm:` example: every field blank, `image_tokens` at its
/// default, and `prompt` set to the built-in prompt — so uncommenting it is a
/// no-op that a creator can then edit, and the template can never drift from
/// what the app actually sends.
fn vlm_template_example() -> String {
    let mut out = String::from(
        "# vlm:\n\
         #   repo:        \"\"   # a GGUF repo (family) with a vision projector, e.g. unsloth/gemma-4-12B-it-GGUF\n\
         #   model_url:   \"\"   # download URL of the model .gguf\n\
         #   model_path:  \"\"   # e.g. analysis/my-vlm.gguf\n\
         #   mmproj_url:  \"\"   # download URL of the matching projector .gguf\n\
         #   mmproj_path: \"\"   # e.g. analysis/my-vlm-mmproj.gguf\n",
    );
    out.push_str(&format!(
        "#   image_tokens: {VLM_IMAGE_TOKENS}   # picture detail; 0 = the model's own default\n"
    ));
    out.push_str("#   prompt: |\n");
    for line in crate::analysis::vlm::DEFAULT_VLM_PROMPT.lines() {
        if line.trim().is_empty() {
            out.push_str("#\n");
        } else {
            out.push_str("#     ");
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

/// Render `cfg` as the documented file. The empty config renders to exactly
/// [`models_yml_template`].
pub fn render_models_yml(cfg: &ModelsConfig) -> String {
    let as_map = match serde_yaml::to_value(cfg) {
        Ok(serde_yaml::Value::Mapping(map)) => map,
        _ => serde_yaml::Mapping::new(),
    };
    let live = |key: &str| -> Option<serde_yaml::Value> {
        let value = as_map.get(key)?.clone();
        let empty = match &value {
            serde_yaml::Value::Null => true,
            serde_yaml::Value::Mapping(m) => m.is_empty(),
            serde_yaml::Value::Sequence(s) => s.is_empty(),
            _ => false,
        };
        (!empty).then_some(value)
    };

    let mut out = String::from(TEMPLATE_HEADER);
    for section in TEMPLATE_SECTIONS {
        out.push_str("\n\n");
        out.push_str(section.doc);
        match live(section.key) {
            Some(value) => out.push_str(&yaml_block(section.key, value)),
            None if section.key == "vlm" => out.push_str(&vlm_template_example()),
            None => out.push_str(section.example),
        }
    }
    if !cfg.extra.is_empty() {
        out.push_str("\n\n");
        out.push_str(EXTRA_SECTION_DOC);
        for (key, value) in &cfg.extra {
            out.push_str(&yaml_block(key, value.clone()));
        }
    }
    out
}

/// The commented blank template written if `models.yml` is absent.
pub fn models_yml_template() -> String {
    render_models_yml(&ModelsConfig::default())
}

/// Write the commented blank template if `models.yml` does not exist yet, or
/// refresh it when it is still an untouched older template (nothing but
/// comments and blank lines — no setting was ever filled in), so improved
/// documentation reaches existing installs. A file with any live YAML line is
/// the player's and is only rewritten by an explicit Model Manager save.
pub fn write_models_template_if_missing() {
    let path = models_yml_path();
    let template = models_yml_template();
    if let Ok(existing) = std::fs::read_to_string(&path) {
        if existing == template || !is_untouched_template(&existing) {
            return;
        }
    } else if path.exists() {
        return; // unreadable — leave it alone
    }
    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            eprintln!("models.yml: could not create {:?}: {e}", parent);
            return;
        }
    }
    if let Err(e) = std::fs::write(&path, template) {
        eprintln!("models.yml: could not write template {:?}: {e}", path);
    }
}

/// An app-written template nobody has edited: it starts with the template
/// banner and every line is a comment or blank.
fn is_untouched_template(content: &str) -> bool {
    content.trim_start().starts_with("# ")
        && content.contains("models.yml")
        && content.lines().all(|line| {
            let line = line.trim();
            line.is_empty() || line.starts_with('#')
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_siblings_chain_down_to_e4b() {
        assert_eq!(
            small_sibling("unsloth/gemma-4-31B-it-GGUF"),
            Some("unsloth/gemma-4-26B-A4B-it-GGUF")
        );
        // Any form of the repo's address works, including a file URL.
        assert_eq!(
            small_sibling("https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q4_K_S.gguf"),
            Some("unsloth/gemma-4-E4B-it-GGUF")
        );
        assert_eq!(small_sibling("https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF"), Some(CHAT_LLM_REPO));
        assert_eq!(small_sibling(CHAT_LLM_REPO), None);
        assert_eq!(small_sibling("unsloth/Qwen3.8-27B-GGUF"), None);
        assert_eq!(small_sibling(""), None);
        // Every sibling is itself in the table or the floor, so the walk ends.
        for (_, smaller) in SMALL_SIBLING {
            assert!(
                *smaller == CHAT_LLM_REPO || SMALL_SIBLING.iter().any(|(larger, _)| larger == smaller),
                "{smaller} leads nowhere"
            );
        }
    }

    #[test]
    fn default_downloads_have_known_sizes_and_custom_ones_do_not() {
        let resolved = ModelsConfig::default().resolve();
        let memory = known_download_bytes(&resolved.text_embedding.model_url).unwrap()
            + known_download_bytes(&resolved.text_embedding.tokenizer_url).unwrap();
        assert_eq!(memory, 133_804_886);
        let image_search: u64 = [
            &resolved.clip.visual_url,
            &resolved.clip.textual_url,
            &resolved.clip.tokenizer_url,
        ]
        .into_iter()
        .map(|url| known_download_bytes(url).unwrap())
        .sum();
        assert_eq!(image_search, 1_179_688_981);
        assert_eq!(known_download_bytes("https://mirror.example.com/bge.onnx"), None);
    }

    #[test]
    fn a_memory_model_description_round_trips() {
        let yaml = "text_embedding:\n  model: my-multilingual\n  model_path: embeddings/m/model.onnx\n  tokenizer_path: embeddings/m/tokenizer.json\n  dimension: 768\n  pooling: mean\n  max_tokens: 256\n  query_prefix: \"query: \"\n  document_prefix: \"passage: \"\n  pad_token: <pad>\n  pad_id: 1\n";
        let cfg = serde_yaml::from_str::<ModelsConfig>(yaml).unwrap().normalized();
        let parsed = parse_models_yml(&render_models_yml(&cfg)).unwrap();
        assert_eq!(parsed.text_embedding, cfg.text_embedding);
        let resolved = parsed.resolve().text_embedding;
        assert!(resolved.own_files);
        assert_eq!(resolved.dimension, Some(768));
        assert_eq!(resolved.query_prefix.as_deref(), Some("query: "));
        // The download URLs stay the defaults unless named: the files are the
        // player's own.
        assert_eq!(resolved.model_path, "embeddings/m/model.onnx");
    }

    #[test]
    fn empty_config_resolves_to_code_defaults() {
        let resolved = ModelsConfig::default().resolve();
        assert_eq!(resolved.vlm.model_url, VLM_MODEL_URL);
        assert_eq!(resolved.vlm.model_path, VLM_MODEL_PATH);
        assert_eq!(resolved.clip.visual_url, CLIP_VISUAL_URL);
        assert_eq!(resolved.text_embedding.model_url, TEXT_EMBEDDING_MODEL_URL);
        assert!(resolved.chat_llm.default_url.is_none());
        assert!(resolved.hf_token.is_none());
    }

    #[test]
    fn override_wins_over_default() {
        let yaml = r#"
hf_token: hf_secret
vlm:
  model_url: "https://example.com/my-vlm.gguf"
  model_path: "analysis/my-vlm.gguf"
"#;
        let cfg: ModelsConfig = serde_yaml::from_str(yaml).unwrap();
        let resolved = cfg.resolve();
        assert_eq!(resolved.vlm.model_url, "https://example.com/my-vlm.gguf");
        assert_eq!(resolved.vlm.model_path, "analysis/my-vlm.gguf");
        // Untouched fields still fall back to code defaults.
        assert_eq!(resolved.vlm.mmproj_url, VLM_MMPROJ_URL);
        assert_eq!(resolved.hf_token.as_deref(), Some("hf_secret"));
    }

    #[test]
    fn blank_strings_fall_back_to_defaults() {
        let yaml = r#"
vlm:
  model_url: ""
  model_path: "   "
hf_token: ""
"#;
        let cfg: ModelsConfig = serde_yaml::from_str(yaml).unwrap();
        let resolved = cfg.resolve();
        assert_eq!(resolved.vlm.model_url, VLM_MODEL_URL);
        assert_eq!(resolved.vlm.model_path, VLM_MODEL_PATH);
        assert!(resolved.hf_token.is_none());
    }

    #[test]
    fn old_private_clip_repo_is_rewritten() {
        let yaml = format!(
            "clip:\n  visual_url: \"{}/onnx/vision_model_int8.onnx\"\n",
            OLD_PRIVATE_SIGLIP2_REPO
        );
        let cfg: ModelsConfig = serde_yaml::from_str(&yaml).unwrap();
        let resolved = cfg.resolve();
        assert_eq!(resolved.clip.visual_url, CLIP_VISUAL_URL);
    }

    #[test]
    fn vlm_prompt_override_is_optional() {
        assert!(ModelsConfig::default().resolve().vlm.prompt.is_none());

        let blank: ModelsConfig = serde_yaml::from_str("vlm:\n  prompt: \"  \"\n").unwrap();
        assert!(blank.resolve().vlm.prompt.is_none());

        let yaml = "vlm:\n  prompt: |\n    Describe it.\n\n    DESCRIPTION:\n    TAGS:\n";
        let cfg: ModelsConfig = serde_yaml::from_str(yaml).unwrap();
        let resolved = cfg.resolve();
        assert_eq!(
            resolved.vlm.prompt.as_deref(),
            Some("Describe it.\n\nDESCRIPTION:\nTAGS:")
        );
        // A prompt-only override leaves the model pair on its defaults.
        assert_eq!(resolved.vlm.model_path, VLM_MODEL_PATH);
        assert!(!cfg.vlm_overridden());
    }

    /// `vlm.repo` is a family pointer for the size recommendation: it
    /// resolves, survives a round trip through the rendered file, and does
    /// not count as pinning a pair.
    #[test]
    fn vlm_repo_family_round_trips_and_does_not_pin() {
        let cfg: ModelsConfig = serde_yaml::from_str("vlm:\n  repo: unsloth/gemma-4-12B-it-GGUF\n").unwrap();
        assert_eq!(cfg.resolve().vlm.repo.as_deref(), Some("unsloth/gemma-4-12B-it-GGUF"));
        assert!(!cfg.vlm_overridden(), "a family is not a pinned pair");
        let rendered = render_models_yml(&cfg);
        assert!(rendered.contains("vlm:\n  repo: unsloth/gemma-4-12B-it-GGUF\n"), "{rendered}");
        let back: ModelsConfig = serde_yaml::from_str(&rendered).unwrap();
        assert_eq!(back.vlm, cfg.vlm);
        let blank: ModelsConfig = serde_yaml::from_str("vlm:\n  repo: \"  \"\n").unwrap();
        assert_eq!(blank.resolve().vlm.repo, None);
    }

    #[test]
    fn template_example_prompt_parses_when_uncommented() {
        // Uncommenting the documented vlm block must yield valid YAML with the
        // example prompt — the instructions tell players to do exactly that.
        let uncommented: String = models_yml_template()
            .lines()
            .skip_while(|l| !l.starts_with("# vlm:"))
            .take_while(|l| !l.starts_with("# ─── clip"))
            .filter_map(|l| l.strip_prefix("# ").or_else(|| (l == "#").then_some("")))
            .filter(|l| !l.trim_start().starts_with('#'))
            .collect::<Vec<_>>()
            .join("\n");
        let cfg: ModelsConfig = serde_yaml::from_str(&uncommented).unwrap();
        let resolved = cfg.resolve().vlm;
        let prompt = resolved.prompt.expect("example prompt");
        for section in ["DESCRIPTION:", "TEXT:", "TAGS:"] {
            assert!(prompt.contains(section), "{section} missing from the example prompt");
        }
        // The example IS the built-in prompt (modulo YAML's trailing newline),
        // and its image_tokens is the default — uncommenting changes nothing.
        assert_eq!(prompt.trim_end(), crate::analysis::vlm::DEFAULT_VLM_PROMPT.trim_end());
        assert_eq!(resolved.image_tokens, Some(VLM_IMAGE_TOKENS));
    }

    #[test]
    fn image_tokens_default_override_and_off() {
        assert_eq!(ModelsConfig::default().resolve().vlm.image_tokens, Some(VLM_IMAGE_TOKENS));
        let cfg: ModelsConfig = serde_yaml::from_str("vlm:\n  image_tokens: 1120\n").unwrap();
        assert_eq!(cfg.resolve().vlm.image_tokens, Some(1120));
        let cfg: ModelsConfig = serde_yaml::from_str("vlm:\n  image_tokens: 0\n").unwrap();
        assert_eq!(cfg.resolve().vlm.image_tokens, None);
        assert!(!cfg.vlm_overridden(), "image detail alone is not a different model");
    }

    #[test]
    fn only_untouched_templates_are_refreshed() {
        let old_template = "# models.yml — model registry overrides.\n#\n# vlm:\n#   model_url: \"\"\n\n";
        assert!(is_untouched_template(old_template));
        assert!(is_untouched_template(&models_yml_template()));
        let edited = format!("{old_template}vlm:\n  model_path: analysis/mine.gguf\n");
        assert!(!is_untouched_template(&edited));
        assert!(!is_untouched_template("hf_token: hf_x\n"));
        assert!(!is_untouched_template(""));
    }

    #[test]
    fn template_is_valid_yaml_and_resolves_to_defaults() {
        // The shipped template is fully commented, so it parses to an empty
        // config that resolves to the code defaults.
        let cfg: ModelsConfig = parse_models_yml(&models_yml_template()).unwrap();
        let resolved = cfg.resolve();
        assert_eq!(resolved.vlm.model_url, VLM_MODEL_URL);
    }

    // ─── Rendering ───────────────────────────────────────────────────────

    fn full_config() -> ModelsConfig {
        let yaml = r#"
hf_token: hf_secret
vlm:
  model_path: my-vlm.gguf
  mmproj_path: mmproj-my-vlm.gguf
  model_url: https://huggingface.co/org/my-vlm-GGUF/resolve/main/my-vlm.gguf
  prompt: |
    Describe it.

    DESCRIPTION:
    TAGS:
clip:
  path: analysis/siglip2-mirror
text_embedding:
  model_url: https://mirror.example.com/bge.onnx
chat_llm:
  repo: unsloth/gemma-4-12b-it-GGUF
custom_models:
  - id: my-vlm
    name: My VLM
    model_type: Vlm
    format: gguf
    path: analysis/my-vlm.gguf
"#;
        serde_yaml::from_str::<ModelsConfig>(yaml).unwrap().normalized()
    }

    #[test]
    fn rendering_every_section_round_trips() {
        let cfg = full_config();
        let rendered = render_models_yml(&cfg);
        let parsed = parse_models_yml(&rendered).unwrap();
        assert_eq!(parsed.hf_token, cfg.hf_token);
        assert_eq!(parsed.vlm, cfg.vlm);
        assert_eq!(parsed.clip, cfg.clip);
        assert_eq!(parsed.text_embedding, cfg.text_embedding);
        assert_eq!(parsed.chat_llm, cfg.chat_llm);
        assert_eq!(parsed.custom_models.len(), 1);
        // Docs survive for every section, live or not.
        for section in TEMPLATE_SECTIONS {
            assert!(rendered.contains(section.doc), "{} docs missing", section.key);
        }
        // Rendering what we parsed is stable.
        assert_eq!(render_models_yml(&parsed.normalized()), rendered);
    }

    #[test]
    fn unset_sections_keep_their_commented_example() {
        let mut cfg = ModelsConfig::default();
        set_chat_repo(&mut cfg, Some("unsloth/gemma-4-12b-it-GGUF".into()));
        let rendered = render_models_yml(&cfg);
        assert!(rendered.contains("chat_llm:\n  repo: unsloth/gemma-4-12b-it-GGUF\n"));
        for section in TEMPLATE_SECTIONS.iter().filter(|s| s.key != "chat_llm") {
            assert!(rendered.contains(section.example), "{} example missing", section.key);
        }
    }

    #[test]
    fn unknown_top_level_keys_survive_a_rewrite() {
        let cfg: ModelsConfig =
            serde_yaml::from_str("future_setting:\n  enabled: true\nvlm:\n  model_path: a.gguf\n")
                .unwrap();
        assert!(cfg.extra.contains_key("future_setting"));
        let parsed = parse_models_yml(&render_models_yml(&cfg.normalized())).unwrap();
        assert!(parsed.extra.contains_key("future_setting"));
        assert_eq!(parsed.vlm.model_path.as_deref(), Some("a.gguf"));
    }

    // ─── GUI edits ───────────────────────────────────────────────────────

    #[test]
    fn choosing_the_default_pair_pins_it_because_blank_is_automatic() {
        let mut cfg = full_config();
        set_vlm_choice(
            &mut cfg,
            Some(VlmChoice {
                model_path: VLM_MODEL_PATH.into(),
                mmproj_path: VLM_MMPROJ_PATH.into(),
                model_url: Some(VLM_MODEL_URL.into()),
                mmproj_url: None,
            }),
        );
        assert_eq!(cfg.vlm.model_path.as_deref(), Some(VLM_MODEL_PATH));
        set_vlm_choice(&mut cfg, None);
        assert!(!cfg.vlm_overridden());
        // The prompt override is not a model choice and stays.
        assert!(cfg.vlm.prompt.is_some());

        set_chat_repo(&mut cfg, Some(CHAT_LLM_REPO.to_string()));
        assert!(cfg.chat_llm.repo.is_none());
    }

    #[test]
    fn choosing_another_pair_pins_it() {
        let mut cfg = ModelsConfig::default();
        set_vlm_choice(
            &mut cfg,
            Some(VlmChoice {
                model_path: "x.gguf".into(),
                mmproj_path: "mmproj-x.gguf".into(),
                model_url: None,
                mmproj_url: Some("https://huggingface.co/o/x/resolve/main/mmproj.gguf".into()),
            }),
        );
        assert!(cfg.vlm_overridden());
        let resolved = cfg.resolve().vlm;
        assert_eq!(resolved.model_path, "x.gguf");
        assert_eq!(resolved.mmproj_path, "mmproj-x.gguf");
        set_vlm_choice(&mut cfg, None);
        assert!(!cfg.vlm_overridden());
    }

    // ─── File writes ─────────────────────────────────────────────────────

    #[test]
    fn writes_create_the_file_and_skip_backup_for_templates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("models.yml");
        std::fs::write(&path, models_yml_template()).unwrap();

        update_models_file(&path, |cfg| set_chat_repo(cfg, Some("org/repo-GGUF".into()))).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(parse_models_yml(&text).unwrap().chat_llm.repo.as_deref(), Some("org/repo-GGUF"));
        assert!(!backup_path(&path).exists(), "an untouched template needs no backup");

        // Resetting goes back to exactly the template.
        update_models_file(&path, |cfg| set_chat_repo(cfg, None)).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), models_yml_template());

        // Missing file: created.
        std::fs::remove_file(&path).unwrap();
        update_models_file(&path, |cfg| set_chat_repo(cfg, Some("org/r".into()))).unwrap();
        assert!(path.exists());
    }

    #[test]
    fn hand_edited_files_are_backed_up() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("models.yml");
        let hand = "# my notes about this setup\nvlm:\n  model_path: mine.gguf  # the good one\n  mmproj_path: mmproj-mine.gguf\n";
        std::fs::write(&path, hand).unwrap();

        let cfg = update_models_file(&path, |cfg| set_chat_repo(cfg, Some("org/r".into()))).unwrap();
        assert_eq!(std::fs::read_to_string(backup_path(&path)).unwrap(), hand);
        // The hand-set VLM survives the GUI save.
        assert_eq!(cfg.vlm.model_path.as_deref(), Some("mine.gguf"));

        // Now canonical: a second save doesn't clobber the backup.
        std::fs::write(backup_path(&path), "sentinel").unwrap();
        update_models_file(&path, |cfg| set_chat_repo(cfg, None)).unwrap();
        assert_eq!(std::fs::read_to_string(backup_path(&path)).unwrap(), "sentinel");
    }

    #[test]
    fn a_file_with_a_yaml_error_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("models.yml");
        let broken = "vlm:\n  model_path: [unclosed\n";
        std::fs::write(&path, broken).unwrap();
        let err = update_models_file(&path, |cfg| set_chat_repo(cfg, Some("org/r".into())))
            .unwrap_err();
        assert!(err.contains("YAML error"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), broken);
        assert!(!backup_path(&path).exists());
    }

    // ─── Upgrade offer + cleanup ─────────────────────────────────────────

    const QWEN: &RetiredVlm = &RETIRED_VLM_DEFAULTS[0];

    fn disk(files: &[&str]) -> impl Fn(&str) -> Option<u64> {
        let files: Vec<String> = files.iter().map(|f| f.to_string()).collect();
        move |path: &str| files.iter().any(|f| f == path).then_some(1_000)
    }

    #[test]
    fn upgrade_is_offered_only_to_players_who_never_chose() {
        let old_only = disk(&[QWEN.model_path, QWEN.mmproj_path]);
        let status = vlm_upgrade_status(&ModelsConfig::default(), &old_only, &HashSet::new(), false);
        let offer = status.offer.expect("offer");
        assert_eq!(offer.retired_model_path, QWEN.model_path);
        // The new default isn't installed yet, so nothing is cleanup.
        assert!(status.cleanup.is_empty());

        // A player who chose a VLM is never nagged.
        let mut chose = ModelsConfig::default();
        set_vlm_choice(
            &mut chose,
            Some(VlmChoice {
                model_path: QWEN.model_path.into(),
                mmproj_path: QWEN.mmproj_path.into(),
                model_url: None,
                mmproj_url: None,
            }),
        );
        assert!(vlm_upgrade_status(&chose, &old_only, &HashSet::new(), false).offer.is_none());

        // New default already here: no offer.
        let both = disk(&[QWEN.model_path, QWEN.mmproj_path, VLM_MODEL_PATH, VLM_MMPROJ_PATH]);
        assert!(vlm_upgrade_status(&ModelsConfig::default(), &both, &HashSet::new(), false).offer.is_none());

        // The chat model already does the job: no offer, old files can go.
        let status = vlm_upgrade_status(&ModelsConfig::default(), &old_only, &HashSet::new(), true);
        assert!(status.offer.is_none());
        assert_eq!(status.cleanup.len(), 2);
    }

    #[test]
    fn cleanup_lists_only_unreferenced_retired_files() {
        let q8 = RETIRED_VLM_DEFAULTS[1];
        let everything = disk(&[
            QWEN.model_path,
            QWEN.mmproj_path,
            q8.mmproj_path,
            VLM_MODEL_PATH,
            VLM_MMPROJ_PATH,
        ]);
        let status = vlm_upgrade_status(&ModelsConfig::default(), &everything, &HashSet::new(), false);
        let paths: Vec<&str> = status.cleanup.iter().map(|f| f.path.as_str()).collect();
        // The Q8-era entry shares the current default model file: never offered.
        assert_eq!(paths, vec![QWEN.model_path, QWEN.mmproj_path, q8.mmproj_path]);

        // Referenced by settings or a story preference: kept.
        let referenced: HashSet<String> = [QWEN.model_path.to_string()].into();
        let status = vlm_upgrade_status(&ModelsConfig::default(), &everything, &referenced, false);
        assert!(!status.cleanup.iter().any(|f| f.path == QWEN.model_path));

        // Pinned in models.yml ("Keep my current one"): kept.
        let mut kept = ModelsConfig::default();
        set_vlm_choice(
            &mut kept,
            Some(VlmChoice {
                model_path: QWEN.model_path.into(),
                mmproj_path: QWEN.mmproj_path.into(),
                model_url: None,
                mmproj_url: None,
            }),
        );
        let status = vlm_upgrade_status(&kept, &everything, &HashSet::new(), false);
        assert_eq!(status.cleanup.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec![q8.mmproj_path]);
    }

    #[test]
    fn model_refs_normalize_against_the_models_dir() {
        let dir = Path::new("/data/models");
        assert_eq!(normalize_model_ref("/data/models/analysis/x.gguf", dir), "analysis/x.gguf");
        assert_eq!(normalize_model_ref("./x.gguf", dir), "x.gguf");
        assert_eq!(normalize_model_ref("analysis\\x.gguf", dir), "analysis/x.gguf");
    }
}
