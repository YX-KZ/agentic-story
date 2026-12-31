//! Log-structured `.mv2` memory storage for Agentic Story (format 3).
//!
//! Originally adapted from the memvid reference implementation (Apache 2.0);
//! since 2026-10-01 the on-disk layout is our own: an immutable 4 KiB
//! header followed by an append-only log of self-describing, checksummed
//! records. A line is one record plus one fsync at any store size; opening
//! is a forward scan (or a replay of the tail past the derived `.mv2.idx`
//! snapshot); a torn tail is dropped and a bad record mid-file is skipped,
//! both reported.

pub mod constants;
pub mod dialogue;
pub mod engine;
pub mod error;
pub mod fixture;
pub mod format;
pub mod frame;
pub mod index_snapshot;
pub mod lock;
pub mod query;
pub mod recall;
pub mod recall_scope;
pub mod search;
pub mod session;
pub mod text;
pub mod text_embed;

pub use engine::{BlobReader, Gap, IndexSource, MemoryStore, OpenReport};
pub use error::{MemoryError, Result};
pub use frame::{AgenticFrameKind, Frame, FrameBuilder, FrameInsert};

pub use dialogue::storage::{
    is_choice_input_mode, player_line_label, DialogueFrame, CHOICE_INPUT_MODE,
};
pub use query::facts::FactValue;
pub use query::relationships::RelationshipView;
pub use query::timeline::{TimelineEntry, TimelineQuery};
pub use recall::format::{format_memory_for_prompt, RetrievedMemory};
pub use recall::sharpness::{compute_memory_clarity, MemoryClarity};
pub use frame::kinds::{is_salient_kind, SALIENT_KINDS};
pub use recall_scope::{build_scope_filter, ScopeFilter, ScopeMode};
pub use session::{SalientWrite, SessionManager};

pub use search::semantic::SemanticIndex;
pub use search::vec_index::VecIndex;
