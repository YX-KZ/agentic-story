//! Model registry for media analysis models (CLIP + VLM).
//!
//! Tracks built-in and user-added models, their download status,
//! and provides model info for the UI.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// Type of analysis model.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum ModelType {
    /// CLIP model for visual search (ONNX, runs on CPU)
    Clip,
    /// VLM model for description generation (GGUF, runs on GPU)
    Vlm,
    /// VLM vision projector (GGUF, paired with VLM)
    VlmMmproj,
}

/// Information about an analysis model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelInfo {
    /// Unique identifier (e.g., "siglip2-so400m")
    pub id: String,
    /// Display name
    pub name: String,
    /// Model type
    pub model_type: ModelType,
    /// File format (ONNX or GGUF)
    pub format: String,
    /// Approximate size in bytes
    pub size_bytes: u64,
    /// Whether this model is installed locally
    pub installed: bool,
    /// Local path (if installed)
    pub local_path: Option<String>,
    /// Whether this is a built-in model (vs user-added)
    pub builtin: bool,
    /// Purpose description
    pub purpose: String,
}

/// Custom model entry from user settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomModel {
    pub id: String,
    pub name: String,
    pub model_type: ModelType,
    pub format: String,
    pub path: String,
}

/// Get the list of built-in analysis models.
pub fn builtin_models() -> Vec<ModelInfo> {
    vec![
        ModelInfo {
            id: "siglip2-so400m".to_string(),
            name: "SigLIP2 So400m (Required)".to_string(),
            model_type: ModelType::Clip,
            format: "ONNX".to_string(),
            size_bytes: 1_100_000_000,
            installed: false,
            local_path: None,
            builtin: true,
            purpose: "Visual search embedding — sigmoid scoring (CPU)".to_string(),
        },
        ModelInfo {
            id: "gemma-4-E4B-it-Q5_K_M".to_string(),
            name: "Gemma 4 E4B (Default)".to_string(),
            model_type: ModelType::Vlm,
            format: "GGUF".to_string(),
            size_bytes: 3_200_000_000,
            installed: false,
            local_path: None,
            builtin: true,
            purpose: "Image description generation — minimum recommended VLM (GPU)".to_string(),
        },
        ModelInfo {
            // F16 matches the actual bytes at the default mmproj URL (the old
            // id claimed Q8_0 for F16 data).
            id: "mmproj-gemma-4-E4B-it-F16".to_string(),
            name: "Gemma 4 E4B mmproj".to_string(),
            model_type: ModelType::VlmMmproj,
            format: "GGUF".to_string(),
            size_bytes: 800_000_000,
            installed: false,
            local_path: None,
            builtin: true,
            purpose: "Vision projector for Gemma 4 E4B".to_string(),
        },
    ]
}

/// Check which models are installed in the given models directory.
pub fn check_installed(models: &mut [ModelInfo], models_dir: &std::path::Path) {
    let analysis_dir = models_dir.join("analysis");

    for model in models.iter_mut() {
        let path = match model.model_type {
            ModelType::Clip => {
                // CLIP model is a directory with visual.onnx, textual.onnx
                let dir = analysis_dir.join(&model.id);
                if dir.join("visual.onnx").exists() && dir.join("textual.onnx").exists() {
                    Some(dir)
                } else {
                    None
                }
            }
            ModelType::Vlm | ModelType::VlmMmproj => {
                // GGUF model is a single file
                let candidates = [
                    analysis_dir.join(format!("{}.gguf", model.id)),
                    analysis_dir.join(format!("{}-f16.gguf", model.id)),
                ];
                candidates.into_iter().find(|p| p.exists())
            }
        };

        if let Some(path) = path {
            model.installed = true;
            model.local_path = Some(path.display().to_string());
        }
    }
}

/// List all available models (built-in + custom), with install status.
pub fn list_models(models_dir: &std::path::Path, custom_models: &[CustomModel]) -> Vec<ModelInfo> {
    let mut models = builtin_models();
    check_installed(&mut models, models_dir);

    // Add custom models
    for custom in custom_models {
        let path = PathBuf::from(&custom.path);
        models.push(ModelInfo {
            id: custom.id.clone(),
            name: custom.name.clone(),
            model_type: custom.model_type.clone(),
            format: custom.format.clone(),
            size_bytes: path.metadata().map(|m| m.len()).unwrap_or(0),
            installed: path.exists(),
            local_path: Some(custom.path.clone()),
            builtin: false,
            purpose: "User-added model".to_string(),
        });
    }

    models
}
