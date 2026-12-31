//! Tests for download engine and settings logic.
//!
//! This is a standalone crate that re-declares minimal types to avoid
//! linking against ONNX Runtime (which prevents the main crate's test
//! binary from linking on this machine).

use serde::{Deserialize, Serialize};
use serde_json::json;

// ═══════════════════════════════════════════════════════════════════════
// Minimal type re-declarations (must match main crate exactly)
// ═══════════════════════════════════════════════════════════════════════

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum DownloadState {
    Queued,
    Downloading,
    Verifying,
    Complete,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum ModelRole {
    TextEmbedding,
    Vlm,
    Clip,
    ChatLlm,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DownloadProgress {
    model_id: String,
    model_name: String,
    filename: String,
    file_index: u32,
    file_count: u32,
    percent: f64,
    bytes_downloaded: u64,
    bytes_total: u64,
    speed: f64,
    state: DownloadState,
    error: Option<String>,
}

// ── Model registry mirror (see fs::model_registry) ────────────────────
//
// Model URLs/paths are code-default constants overridden by an optional
// `models.yml`. The override-file *format* (YAML in the app) is irrelevant to
// the resolution logic, so we exercise the same resolve() rules here via JSON.

const VLM_MODEL_URL: &str =
    "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q5_K_M.gguf";
const VLM_MMPROJ_URL: &str =
    "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/mmproj-F16.gguf";
const VLM_MODEL_PATH: &str = "analysis/gemma-4-E4B-it-Q5_K_M.gguf";
const VLM_MMPROJ_PATH: &str = "analysis/mmproj-gemma-4-E4B-it-F16.gguf";

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct VlmOverride {
    model_url: Option<String>,
    model_path: Option<String>,
    mmproj_url: Option<String>,
    mmproj_path: Option<String>,
}

/// Mirror of the optional `models.yml` override layer (VLM slice + token).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct ModelsConfig {
    hf_token: Option<String>,
    vlm: VlmOverride,
}

struct ResolvedVlm {
    model_url: String,
    model_path: String,
    mmproj_url: String,
    mmproj_path: String,
}

fn blank_to_none(over: &Option<String>) -> Option<String> {
    over.as_ref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}
fn or_default(over: &Option<String>, default: &str) -> String {
    blank_to_none(over).unwrap_or_else(|| default.to_string())
}

impl ModelsConfig {
    fn resolved_vlm(&self) -> ResolvedVlm {
        ResolvedVlm {
            model_url: or_default(&self.vlm.model_url, VLM_MODEL_URL),
            model_path: or_default(&self.vlm.model_path, VLM_MODEL_PATH),
            mmproj_url: or_default(&self.vlm.mmproj_url, VLM_MMPROJ_URL),
            mmproj_path: or_default(&self.vlm.mmproj_path, VLM_MMPROJ_PATH),
        }
    }
    fn hf_token(&self) -> Option<String> {
        blank_to_none(&self.hf_token)
    }
}

/// Mirror of `download::is_huggingface_url` — an HF token is sent only here.
fn is_huggingface_url(url: &str) -> bool {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(String::from))
        .map(|h| h == "huggingface.co" || h.ends_with(".huggingface.co"))
        .unwrap_or(false)
}

// ── Pure logic re-implementations ──────────────────────────────────────

const KNOWN_HOSTS: &[&str] = &[
    "huggingface.co",
    "cdn-lfs.huggingface.co",
    "xethub.hf.co",
    "civitai.com",
];

fn classify_download_url(url_str: &str) -> &'static str {
    if let Ok(parsed) = url::Url::parse(url_str) {
        if let Some(host) = parsed.host_str() {
            for known in KNOWN_HOSTS {
                if host == *known || host.ends_with(&format!(".{}", known)) {
                    return "info";
                }
            }
        }
    }
    "warning"
}

fn extract_domain(url_str: &str) -> String {
    url::Url::parse(url_str)
        .ok()
        .and_then(|u| u.host_str().map(String::from))
        .unwrap_or_else(|| "unknown".into())
}

// ═══════════════════════════════════════════════════════════════════════
// 1a. URL Classification
// ═══════════════════════════════════════════════════════════════════════

#[test]
fn classify_huggingface_main() {
    assert_eq!(classify_download_url(
        "https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/main/onnx/model.onnx"
    ), "info");
}

#[test]
fn classify_huggingface_cdn() {
    assert_eq!(classify_download_url("https://cdn-lfs.huggingface.co/repos/foo/bar"), "info");
}

#[test]
fn classify_civitai() {
    assert_eq!(classify_download_url("https://civitai.com/api/download/models/12345"), "info");
}

#[test]
fn classify_xet_cdn_hosts() {
    assert_eq!(classify_download_url("https://cas-server.xethub.hf.co/v1/reconstructions/abc"), "info");
    assert_eq!(classify_download_url("https://transfer.xethub.hf.co/xorbs/default/abc"), "info");
    assert_eq!(classify_download_url("https://cas-bridge.xethub.hf.co/xet-bridge-us/abc"), "info");
}

#[test]
fn classify_unknown_host_is_warning() {
    assert_eq!(classify_download_url("https://sketchy-site.ru/model.gguf"), "warning");
}

#[test]
fn classify_garbage_url_is_warning() {
    assert_eq!(classify_download_url("not-a-url"), "warning");
}

#[test]
fn classify_empty_string() {
    assert_eq!(classify_download_url(""), "warning");
}

// ═══════════════════════════════════════════════════════════════════════
// 1a. Domain Extraction
// ═══════════════════════════════════════════════════════════════════════

#[test]
fn extract_domain_huggingface() {
    assert_eq!(extract_domain("https://huggingface.co/BAAI/model.onnx"), "huggingface.co");
}

#[test]
fn extract_domain_garbage() {
    assert_eq!(extract_domain("garbage"), "unknown");
}

#[test]
fn extract_domain_with_port() {
    assert_eq!(extract_domain("http://localhost:8080/model.onnx"), "localhost");
}

// ═══════════════════════════════════════════════════════════════════════
// 1b. DownloadState serialization
// ═══════════════════════════════════════════════════════════════════════

#[test]
fn download_state_serializes_snake_case() {
    assert_eq!(serde_json::to_string(&DownloadState::Downloading).unwrap(), r#""downloading""#);
    assert_eq!(serde_json::to_string(&DownloadState::Complete).unwrap(), r#""complete""#);
    assert_eq!(serde_json::to_string(&DownloadState::Cancelled).unwrap(), r#""cancelled""#);
    assert_eq!(serde_json::to_string(&DownloadState::Queued).unwrap(), r#""queued""#);
    assert_eq!(serde_json::to_string(&DownloadState::Failed).unwrap(), r#""failed""#);
    assert_eq!(serde_json::to_string(&DownloadState::Verifying).unwrap(), r#""verifying""#);
}

#[test]
fn download_progress_round_trips() {
    let p = DownloadProgress {
        model_id: "TextEmbedding".into(),
        model_name: "BGE-small".into(),
        filename: "model.onnx".into(),
        file_index: 1, file_count: 2,
        percent: 42.5,
        bytes_downloaded: 1000, bytes_total: 2000,
        speed: 500.0,
        state: DownloadState::Downloading,
        error: None,
    };
    let json = serde_json::to_string(&p).unwrap();
    let parsed: DownloadProgress = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.model_id, "TextEmbedding");
    assert_eq!(parsed.state, DownloadState::Downloading);
    assert!((parsed.percent - 42.5).abs() < f64::EPSILON);
    assert!(parsed.error.is_none());
}

#[test]
fn download_progress_with_error() {
    let p = DownloadProgress {
        model_id: "Vlm".into(), model_name: "".into(), filename: "".into(),
        file_index: 0, file_count: 0, percent: 0.0,
        bytes_downloaded: 0, bytes_total: 0, speed: 0.0,
        state: DownloadState::Failed,
        error: Some("HTTP 500".into()),
    };
    let json = serde_json::to_string(&p).unwrap();
    assert!(json.contains(r#""error":"HTTP 500""#));
}

// ═══════════════════════════════════════════════════════════════════════
// 1b. ModelRole deserialization (used by Tauri command)
// ═══════════════════════════════════════════════════════════════════════

#[test]
fn model_role_deserializes_all_variants() {
    assert_eq!(serde_json::from_value::<ModelRole>(json!("text_embedding")).unwrap(), ModelRole::TextEmbedding);
    assert_eq!(serde_json::from_value::<ModelRole>(json!("vlm")).unwrap(), ModelRole::Vlm);
    assert_eq!(serde_json::from_value::<ModelRole>(json!("clip")).unwrap(), ModelRole::Clip);
    assert_eq!(serde_json::from_value::<ModelRole>(json!("chat_llm")).unwrap(), ModelRole::ChatLlm);
}

#[test]
fn model_role_rejects_unknown() {
    assert!(serde_json::from_value::<ModelRole>(json!("banana")).is_err());
}

#[test]
fn model_role_rejects_camel_case() {
    assert!(serde_json::from_value::<ModelRole>(json!("textEmbedding")).is_err());
}

// ═══════════════════════════════════════════════════════════════════════
// 1c. Settings serialization & migration
// ═══════════════════════════════════════════════════════════════════════

#[test]
fn empty_models_config_resolves_to_code_defaults() {
    // No models.yml ⇒ everyone (including upgraders) gets the built-in default.
    let cfg = ModelsConfig::default();
    let vlm = cfg.resolved_vlm();
    assert_eq!(vlm.model_url, VLM_MODEL_URL);
    assert_eq!(vlm.model_path, VLM_MODEL_PATH);
    assert_eq!(vlm.mmproj_url, VLM_MMPROJ_URL);
    assert_eq!(vlm.mmproj_path, VLM_MMPROJ_PATH);
    assert!(cfg.hf_token().is_none());
}

#[test]
fn override_wins_and_survives_default_changes() {
    // A filled-in override is honored and persists regardless of code defaults.
    let json = r#"{
        "vlm": { "model_url": "https://mirror.example.com/my-vlm.gguf", "model_path": "analysis/my-vlm.gguf" }
    }"#;
    let cfg: ModelsConfig = serde_json::from_str(json).unwrap();
    let vlm = cfg.resolved_vlm();
    assert_eq!(vlm.model_url, "https://mirror.example.com/my-vlm.gguf");
    assert_eq!(vlm.model_path, "analysis/my-vlm.gguf");
    // Untouched fields still fall back to code defaults.
    assert_eq!(vlm.mmproj_url, VLM_MMPROJ_URL);
    assert_eq!(vlm.mmproj_path, VLM_MMPROJ_PATH);
}

#[test]
fn blank_override_strings_fall_back_to_defaults() {
    let json = r#"{ "vlm": { "model_url": "", "model_path": "   " }, "hf_token": "" }"#;
    let cfg: ModelsConfig = serde_json::from_str(json).unwrap();
    let vlm = cfg.resolved_vlm();
    assert_eq!(vlm.model_url, VLM_MODEL_URL);
    assert_eq!(vlm.model_path, VLM_MODEL_PATH);
    assert!(cfg.hf_token().is_none());
}

#[test]
fn hf_token_only_for_huggingface_hosts() {
    assert!(is_huggingface_url(
        "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/x.gguf"
    ));
    assert!(is_huggingface_url("https://cdn-lfs.huggingface.co/repos/foo"));
    assert!(!is_huggingface_url("https://mirror.example.com/my-vlm.gguf"));
    assert!(!is_huggingface_url("https://evil-huggingface.co.attacker.net/x"));
}

// ═══════════════════════════════════════════════════════════════════════
// 1d. MODEL_MISSING error format
// ═══════════════════════════════════════════════════════════════════════

fn parse_model_missing(err: &str) -> Option<(&str, &str)> {
    if !err.starts_with("MODEL_MISSING:") { return None; }
    let rest = &err["MODEL_MISSING:".len()..];
    let colon = rest.find(':')?;
    Some((&rest[..colon], &rest[colon+1..]))
}

#[test]
fn model_missing_text_embedding() {
    let err = "MODEL_MISSING:text_embedding:Text embedding model not found at /foo/bar";
    let (role, msg) = parse_model_missing(err).unwrap();
    assert_eq!(role, "text_embedding");
    assert!(msg.contains("not found"));
}

#[test]
fn model_missing_clip() {
    let err = "MODEL_MISSING:clip:Visual encoder not found: /models/analysis/siglip2-so400m/visual.onnx";
    let (role, msg) = parse_model_missing(err).unwrap();
    assert_eq!(role, "clip");
    assert!(msg.contains("Visual encoder"));
}

#[test]
fn model_missing_vlm() {
    let err = "MODEL_MISSING:vlm:VLM model not found: /models/analysis/gemma.gguf";
    let (role, _) = parse_model_missing(err).unwrap();
    assert_eq!(role, "vlm");
}

#[test]
fn non_model_missing_returns_none() {
    assert!(parse_model_missing("Some other error").is_none());
    assert!(parse_model_missing("").is_none());
    assert!(parse_model_missing("CLIP model not loaded").is_none());
}

// ═══════════════════════════════════════════════════════════════════════
// 9a. Full settings.json migration
// ═══════════════════════════════════════════════════════════════════════

#[test]
fn stale_models_block_in_settings_json_does_not_affect_resolution() {
    // An OLD settings.json carrying the now-removed `models` block with stale
    // (gated) URLs, plus the dropped media_analysis model paths. The new struct
    // ignores those unknown keys, and model resolution is driven entirely by the
    // registry (models.yml + code defaults) — so the upgrader gets the CURRENT
    // default VLM URL, not the stale one. This is the upgrade bug fix.
    let old = r#"{
        "llm":{"model_path":null,"temperature":0.7,"top_p":0.9,"max_tokens":512,"thinking_budget":1024,"context_size":8192,"gpu_layers":-1},
        "ui":{"font_size":16,"ui_scale":1.0,"high_contrast":false,"reduce_motion":false,"input_method":"text"},
        "metronome":{"visual_feedback":"none","haptic_feedback":false},
        "media_analysis":{"auto_analyze":false,"vlm_model":"analysis/old-stale.gguf","clip_use_gpu":true,"custom_models":[]},
        "models":{"vlm":{"model_url":"https://huggingface.co/bartowski/gemma-3-4b-it-GGUF/resolve/main/old.gguf"}},
        "last_story":null,"last_character":null
    }"#;

    // The new settings struct ignores unknown keys (`models`, media_analysis
    // model paths), so an old file still loads.
    #[derive(Deserialize)]
    #[allow(dead_code)]
    struct MediaAnalysis {
        auto_analyze: bool,
        clip_use_gpu: bool,
    }
    #[derive(Deserialize)]
    #[allow(dead_code)]
    struct Settings {
        media_analysis: MediaAnalysis,
        last_story: Option<String>,
    }
    let s: Settings = serde_json::from_str(old).unwrap();
    assert!(s.media_analysis.clip_use_gpu);
    assert!(s.last_story.is_none());

    // Resolution ignores settings.json entirely — the upgrader gets the current
    // ungated default, never the stale `bartowski` URL above.
    let vlm = ModelsConfig::default().resolved_vlm();
    assert_eq!(vlm.model_url, VLM_MODEL_URL);
    assert!(!vlm.model_url.contains("bartowski"));
}
