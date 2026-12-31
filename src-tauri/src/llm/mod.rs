//! LLM integration module
//!
//! Provides llama-server subprocess management and HTTP client for chat completions.
//!
//! # Architecture
//!
//! ```text
//! ┌─────────────────────────────────────────┐
//! │  Tauri Commands                         │
//! │  (llm_commands.rs)                      │
//! └──────────────┬──────────────────────────┘
//!                │
//! ┌──────────────┴──────────────────────────┐
//! │  LlamaServer (server.rs)                │
//! │  - Process lifecycle                    │
//! │  - Health monitoring                    │
//! └──────────────┬──────────────────────────┘
//!                │ spawn/manage
//! ┌──────────────┴──────────────────────────┐
//! │  llama-server (separate process)        │
//! │  - HTTP server (localhost:port)         │
//! │  - /v1/chat/completions                 │
//! └──────────────┬──────────────────────────┘
//!                │ HTTP
//! ┌──────────────┴──────────────────────────┐
//! │  LlamaClient (client.rs)                │
//! │  - Chat completions (streaming)         │
//! │  - Model queries                        │
//! └─────────────────────────────────────────┘
//! ```

pub mod child_log;
pub mod client;
pub mod engine_error;
pub mod fit;
pub mod gguf;
pub mod hardware;
pub mod history;
pub mod measure;
pub mod server;
pub mod loading;
pub mod structured;
pub mod types;

pub use client::LlamaClient;
pub use server::{
    kill_server_at_exit, kill_stale_server, DraftConfig, LlamaServer, ServerConfig,
    SpeculationStatus,
    DEFAULT_DRAFT_N_MAX, LLAMA_BATCH_SIZE, SPEC_TYPE_MTP,
};
pub use types::*;
