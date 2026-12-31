//! Constants of the log-structured `.mv2` format (format 3, 2026-09-30).
//!
//! A store is an immutable 4 KiB header followed by an append-only sequence
//! of self-describing records. There is no WAL region, table of contents,
//! footer, or commit step: `put_frame` appends one record and fsyncs it.
//! Layout details live in `format/header.rs` and `format/record.rs`.

/// File magic for `.mv2` memories.
pub const MAGIC: [u8; 4] = *b"MV2\0";
/// Size of the fixed header written once at create and never modified.
pub const HEADER_SIZE: usize = 4096;
/// Format major version. A different major refuses to open (never recreates).
pub const SPEC_MAJOR: u8 = 3;
/// Format minor version. A newer minor from a future build still opens;
/// records of unknown type or body version are skipped and reported.
pub const SPEC_MINOR: u8 = 0;
/// Combined two-byte format version stored in the header (`0x0300`).
pub const SPEC_VERSION: u16 = ((SPEC_MAJOR as u16) << 8) | SPEC_MINOR as u16;

/// Magic that opens every record. The reader resyncs on it after a bad
/// record, so it must never change within a major version.
pub const RECORD_MAGIC: [u8; 4] = *b"MV2R";
/// Fixed record header: magic 4 + len 4 + type 1 + flags 1 + seq 8 + checksum 16.
pub const RECORD_HEADER_SIZE: usize = 34;
/// Bytes of the blake3 digest kept per record (truncated).
pub const RECORD_CHECKSUM_LEN: usize = 16;
/// Largest record body the reader accepts; a header claiming more is
/// treated as corruption and resynced past.
pub const MAX_RECORD_BYTES: u64 = 256 * 1024 * 1024;

/// Every `put_frame` fsyncs before returning (D3, R3): a line is durable
/// when the player sees it stored. Flush points (knot change, session end,
/// quit, window close, idle) exist as the safety net should this ever be
/// relaxed on a slow-fsync platform; they cost nothing while it is `true`.
pub const FSYNC_PER_PUT: bool = true;

/// Records appended since the last `.mv2.idx` snapshot that trigger a new
/// snapshot (D2). Snapshots are otherwise written at session end only —
/// never per knot or per line, so no path ever rewrites O(frames) per put.
pub const SNAPSHOT_TAIL_THRESHOLD: u64 = 5_000;

/// Extra-metadata key carrying the story a frame was recorded under.
/// Stamped ambiently on every frame written through a session store
/// (see `MemoryStore::set_ambient_story_id`); the Memory Horizon and
/// recall scope modes filter on it.
pub const STORY_ID_KEY: &str = "agentic:story_id";

/// Extra-metadata key carrying who a dialogue line was directed at (display
/// name, or `"player"`). Written by `put_dialogue`; read by the compaction
/// labeller and the self-anchor test.
pub const ADDRESSEE_KEY: &str = "agentic:addressee";

/// Tag prefix carrying who spoke a frame. `FrameBuilder::tag` stores tags as
/// `"<key>:<value>"`, so a speaker tag is the literal `"speaker:Sarah"`.
pub const SPEAKER_TAG_PREFIX: &str = "speaker:";

/// Kind given to the placeholder that fills a frame id whose record was
/// unreadable (skipped during replay). Placeholders are `Deleted`, carry no
/// text, and keep ids dense so references into the list stay valid.
pub const LOST_FRAME_KIND: &str = "agentic:system:lost";

/// Safety limit for individual frame payload reads.
pub const MAX_FRAME_BYTES: u64 = 256 * 1024 * 1024;
/// Default search text truncation limit.
pub const DEFAULT_SEARCH_TEXT_LIMIT: usize = 32_768;
