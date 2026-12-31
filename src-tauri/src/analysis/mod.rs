//! Media analysis pipeline: CLIP search + VLM description generation
//!
//! Uses OpenCLIP via ONNX Runtime (CPU) for instant visual search,
//! and VLM via llama-server (GPU) for generating .txt sidecar descriptions.

pub mod clip;
pub mod clip_index_file;
pub mod download;
pub mod download_resume;
pub(crate) mod download_storage;
mod download_transfer;
pub mod format;
pub mod image_files;
pub mod image_vectors_file;
pub mod media_index;
pub mod model_meta_cache;
pub mod models;
pub mod pipeline;
pub mod repo;
pub mod vlm;
pub mod vlm_select;
pub mod xet;
mod xet_network;

pub use clip::ClipModel;
pub use format::{detect_sidecar_format, format_sidecar, parse_vlm_output, write_sidecar};
pub use media_index::{MediaIndex, MediaIndexSet, MediaSearchResult};
