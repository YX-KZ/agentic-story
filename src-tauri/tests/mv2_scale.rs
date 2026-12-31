//! `.mv2` scale gate and measurement harness.
//!
//! Built with `harness = false` so the same binary is both the fast gated
//! test and the measurement tool:
//!
//! * no arguments (what `cargo test` / `pnpm test:rust` runs): the FAST GATE —
//!   a few thousand per-line writes, asserting bytes per frame ≤ budget, zero
//!   waste, reopen equality, torn-tail recovery, mid-file corruption skip,
//!   and snapshot-vs-rebuild equality. Exit code is the verdict.
//! * `long <scratch-dir>`: the LONG MODE (never run by plain `cargo test`;
//!   the `#[ignore]` equivalent) — runs the whole invocation and prints
//!   the 100k / 300k / 500k / 1M table.
//! * the individual modes of the 2026-09-30 research harness, kept so every
//!   row stays comparable: `gen-real`, `gen-bulk`, `bench`, `inspect`,
//!   `open` (the former `clip` mode lives in `tests/media_scale.rs`).
//!
//! The synthetic generator (`generate`, seed `0x9E37_79B9_7F4A_7C15`) is
//! unchanged from `examples/mv2_scale_bench.rs` of stage 2; only the writer
//! replica `dialogue_insert` follows the app's writer (the dialogue text is
//! stored once, in `search_text`). Run from `src-tauri/`:
//!
//!   cargo test --release --test mv2_scale                       # fast gate
//!   cargo test --release --test mv2_scale -- long $S            # full table
//!   cargo test --release --test mv2_scale -- gen-bulk $S/x.mv2 100000
//!
//! Never touches `userdata/`, `characters/` or `stories/`.

use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use agentic_story_lib::memory::constants::{
    HEADER_SIZE, RECORD_HEADER_SIZE, SNAPSHOT_TAIL_THRESHOLD, STORY_ID_KEY,
};
use agentic_story_lib::memory::format::header::{Header, HeaderCodec};
use agentic_story_lib::memory::format::record::{
    decode_body, decode_header, encode_frame_record, encode_tombstone_record, verify_record,
    BodyDecode, FrameMeta, RecordBody,
};
use agentic_story_lib::memory::frame::{CanonicalEncoding, FrameInsert, FrameStatus};
use agentic_story_lib::memory::index_snapshot::snapshot_path;
use agentic_story_lib::memory::recall_scope::{ScopeFilter, ScopeMode};
use agentic_story_lib::memory::search::semantic::{recall_mask, EmbeddingCache};
use agentic_story_lib::memory::{
    AgenticFrameKind, DialogueFrame, FrameBuilder, IndexSource, MemoryStore, TimelineQuery,
};

// ---------------------------------------------------------------------------
// Counting allocator (live heap bytes + peak)
// ---------------------------------------------------------------------------

struct Counting;
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = System.alloc(l);
        if !p.is_null() {
            let now = LIVE.fetch_add(l.size(), Ordering::Relaxed) + l.size();
            PEAK.fetch_max(now, Ordering::Relaxed);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        System.dealloc(p, l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        let q = System.realloc(p, l, new);
        if !q.is_null() {
            if new >= l.size() {
                let now = LIVE.fetch_add(new - l.size(), Ordering::Relaxed) + (new - l.size());
                PEAK.fetch_max(now, Ordering::Relaxed);
            } else {
                LIVE.fetch_sub(l.size() - new, Ordering::Relaxed);
            }
        }
        q
    }
}
#[global_allocator]
static GLOBAL: Counting = Counting;

fn live_mb() -> f64 {
    LIVE.load(Ordering::Relaxed) as f64 / 1_048_576.0
}
fn reset_peak() {
    PEAK.store(LIVE.load(Ordering::Relaxed), Ordering::Relaxed);
}
fn peak_mb() -> f64 {
    PEAK.load(Ordering::Relaxed) as f64 / 1_048_576.0
}
fn rss_mb() -> f64 {
    let out = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok();
    out.and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|kb| kb / 1024.0)
        .unwrap_or(-1.0)
}

// ---------------------------------------------------------------------------
// Deterministic synthetic content (byte-for-byte the stage-2 generator)
// ---------------------------------------------------------------------------

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn range(&mut self, lo: usize, hi: usize) -> usize {
        lo + (self.next() % ((hi - lo + 1) as u64)) as usize
    }
    fn chance(&mut self, pct: u64) -> bool {
        self.next() % 100 < pct
    }
}

const WORDS: &[&str] = &[
    "the", "corner", "street", "night", "lantern", "quiet", "guard", "cell", "rain", "whisper",
    "remember", "yesterday", "promise", "coffee", "ledger", "warden", "escape", "window", "key",
    "trust", "fear", "laugh", "shadow", "radio", "letter", "mother", "harbor", "ticket", "train",
    "silver", "coin", "map", "bridge", "hunger", "morning", "patrol", "secret", "dream", "river",
    "stone", "glass", "echo", "candle", "garden", "wolf", "signal", "mirror", "thread", "anchor",
    "I", "you", "we", "they", "said", "think", "maybe", "always", "never", "because", "before",
    "after", "again", "still", "really", "honestly", "please", "sorry", "thanks", "okay",
];

fn words(rng: &mut Rng, n: usize) -> String {
    let mut s = String::with_capacity(n * 6);
    for i in 0..n {
        if i > 0 {
            s.push(' ');
        }
        s.push_str(WORDS[(rng.next() % WORDS.len() as u64) as usize]);
        if i % 11 == 10 {
            s.push('.');
        }
    }
    s
}

const CHARACTERS: &[&str] = &["sarah", "briggs", "viktor", "esmeralda"];
const SELF_ID: &str = "sarah"; // the store under test belongs to sarah

/// One synthetic frame plus the bookkeeping the bulk writer needs.
struct Spec {
    insert: FrameInsert,
    /// For deleted-later frames (bulk path appends the tombstone directly).
    delete: bool,
}

/// Replicates `MemoryStore::put_dialogue` (memory/dialogue/storage.rs) so the
/// real-writer and bulk paths produce byte-identical records. Since the
/// log-structured format the text is stored once (R1): the payload JSON
/// carries the structured fields with the text blanked.
fn dialogue_insert(d: DialogueFrame, witnesses: &[&str], story: &str, ts: i64) -> FrameInsert {
    let (kind, search, speaker, beat, addressee) = match &d {
        DialogueFrame::Exact { speaker, text, beat, addressee, .. } => (
            AgenticFrameKind::Utterance,
            text.clone(),
            Some(speaker.clone()),
            beat.clone(),
            addressee.clone(),
        ),
        DialogueFrame::Generated { speaker, beat, addressee, .. } => (
            AgenticFrameKind::Utterance,
            beat.clone(),
            Some(speaker.clone()),
            Some(beat.clone()),
            addressee.clone(),
        ),
        DialogueFrame::PlayerInput { text, addressee, .. } => {
            (AgenticFrameKind::PlayerInput, text.clone(), None, None, addressee.clone())
        }
    };
    let mut b = FrameBuilder::new(kind)
        .payload_json(&d.without_text())
        .unwrap()
        .search_text(&search);
    if let Some(sp) = speaker {
        b = b.tag("speaker", &sp);
    }
    if let Some(bt) = beat {
        b = b.extra("agentic:beat", &bt);
    }
    if let Some(ad) = addressee {
        b = b.extra("agentic:addressee", &ad);
    }
    b = if witnesses.is_empty() { b.public() } else { b.witnessed_by(witnesses) };
    // Explicit stamp (ambient stamping would do the same; explicit wins).
    b = b.extra(STORY_ID_KEY, story);
    let mut ins = b.build();
    ins.timestamp = Some(ts);
    ins
}

/// Generates `n` frames in a deterministic play pattern: sessions of 60
/// exchanges (player input + reply, 1 extra third-party line per 2
/// exchanges), a session outcome per session, a summary every 5th session,
/// a `# memory_event:` every 20 exchanges, a superseding fact every 30
/// exchanges, a horizon marker every 10 sessions, a deleted frame every
/// 2,000 frames. 70% of sessions belong to one long-running story.
fn generate(n: usize, mut sink: impl FnMut(Spec)) {
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    let mut ts: i64 = 1_790_812_800; // 2026-10-01T00:00:00Z
    let mut count = 0usize;
    let mut session = 0usize;
    let mut fact_ids: BTreeMap<String, u64> = BTreeMap::new();
    let mut emit = |spec: Spec, count: &mut usize| {
        *count += 1;
        sink(spec);
    };

    while count < n {
        let story = if session % 10 < 7 {
            "the_long_story".to_string()
        } else {
            format!("side_story_{}", session % 4)
        };
        let room = session % 3 == 0; // every third session is a 3-character room
        let witnesses: Vec<&str> = if room {
            vec![SELF_ID, "briggs", "viktor", "player"]
        } else {
            vec![SELF_ID, "player"]
        };
        let sid = format!("session_{}", ts * 1000);

        for ex in 0..60 {
            if count >= n {
                break;
            }
            ts += 45;
            // player input (~80 bytes)
            let nw = rng.range(8, 20);
            let text = words(&mut rng, nw);
            emit(
                Spec {
                    insert: dialogue_insert(
                        DialogueFrame::PlayerInput {
                            text,
                            input_mode: "keyboard".into(),
                            addressee: Some("Sarah".into()),
                        },
                        &witnesses,
                        &story,
                        ts,
                    ),
                    delete: false,
                },
                &mut count,
            );
            if count >= n {
                break;
            }
            ts += 20;
            // reply (~500 bytes)
            let nw = rng.range(50, 130);
            let text = words(&mut rng, nw);
            emit(
                Spec {
                    insert: dialogue_insert(
                        DialogueFrame::Exact {
                            speaker: "Sarah".into(),
                            text,
                            beat: Some(words(&mut rng, 8)),
                            internal: None,
                            expression: Some("thoughtful".into()),
                            addressee: Some("player".into()),
                        },
                        &witnesses,
                        &story,
                        ts,
                    ),
                    delete: count % 2000 == 1999,
                },
                &mut count,
            );
            if room && ex % 2 == 0 && count < n {
                ts += 15;
                let other = CHARACTERS[1 + (rng.next() % 2) as usize];
                let nw = rng.range(40, 110);
                let text = words(&mut rng, nw);
                emit(
                    Spec {
                        insert: dialogue_insert(
                            DialogueFrame::Exact {
                                speaker: other.to_string(),
                                text,
                                beat: Some(words(&mut rng, 6)),
                                internal: None,
                                expression: None,
                                addressee: Some("player".into()),
                            },
                            &witnesses,
                            &story,
                            ts,
                        ),
                        delete: false,
                    },
                    &mut count,
                );
            }
            if ex % 20 == 19 && count < n {
                // # memory_event: (write_salient_frame recipe, session.rs)
                let text = words(&mut rng, 25);
                let mut ins = FrameBuilder::new(AgenticFrameKind::MemoryEvent)
                    .payload(text.as_bytes())
                    .search_text(&text)
                    .tag("session", &sid)
                    .extra(STORY_ID_KEY, &story)
                    .witnessed_by(&witnesses)
                    .build();
                ins.timestamp = Some(ts);
                emit(Spec { insert: ins, delete: false }, &mut count);
            }
            if ex % 30 == 29 && count < n {
                // superseding fact (facts.rs recipe)
                let slot = if rng.chance(50) { "mood" } else { "last_topic" };
                let value = serde_json::json!({"Text": words(&mut rng, 2)}).to_string();
                let mut b = FrameBuilder::new(AgenticFrameKind::Fact)
                    .payload(value.as_bytes())
                    .extra("agentic:fact:entity", "self")
                    .extra("agentic:fact:slot", slot)
                    .extra("agentic:fact:value", &value)
                    .extra(STORY_ID_KEY, &story)
                    .search_text(&format!("self {slot}"));
                if let Some(old) = fact_ids.get(slot) {
                    b = b.supersedes(*old);
                }
                fact_ids.insert(slot.to_string(), count as u64);
                let mut ins = b.build();
                ins.timestamp = Some(ts);
                emit(Spec { insert: ins, delete: false }, &mut count);
            }
        }
        // session outcome
        if count < n {
            ts += 30;
            let text = "The player left this adventure partway through, near \"cell block\".";
            let payload = serde_json::json!({"completed": false, "last_knot": "cell_block"});
            let mut ins = FrameBuilder::new(AgenticFrameKind::SessionOutcome)
                .payload(payload.to_string().as_bytes())
                .search_text(text)
                .tag("session", &sid)
                .extra(STORY_ID_KEY, &story)
                .witnessed_by(&witnesses)
                .build();
            ins.timestamp = Some(ts);
            emit(Spec { insert: ins, delete: false }, &mut count);
        }
        if session % 5 == 4 && count < n {
            let text = words(&mut rng, 80);
            let mut ins = FrameBuilder::new(AgenticFrameKind::MemorySummary)
                .payload(text.as_bytes())
                .search_text(&text)
                .tag("session", &sid)
                .extra(STORY_ID_KEY, &story)
                .witnessed_by(&witnesses)
                .build();
            ins.timestamp = Some(ts);
            emit(Spec { insert: ins, delete: false }, &mut count);
        }
        if session % 10 == 9 && count < n {
            let mut ins = FrameBuilder::new(AgenticFrameKind::HorizonMarker)
                .payload(sid.as_bytes())
                .tag("session", &sid)
                .extra(STORY_ID_KEY, &story)
                .system_only()
                .build();
            ins.timestamp = Some(ts);
            emit(Spec { insert: ins, delete: false }, &mut count);
        }
        session += 1;
        ts += 86_400 - 60 * 65; // next day
    }
}

// ---------------------------------------------------------------------------
// gen-real: the real writer, one line = one durable record
// ---------------------------------------------------------------------------

/// `commit_every` is accepted for row parity with stage 1–2 (`app-exact` =
/// 1): every put is already durable, so it only inserts a `flush()` (a
/// no-op) every N frames.
fn gen_real(out: &Path, n: usize, app_exact: bool, commit_every: usize) {
    let _ = std::fs::remove_file(out);
    let _ = std::fs::remove_file(snapshot_path(out));
    let t0 = Instant::now();
    let mut store = MemoryStore::create(out).expect("create");
    store.set_ambient_story_id("the_long_story");
    let mut deletes: Vec<u64> = Vec::new();
    let mut i = 0u64;
    let mut flushes = 0usize;
    let mut last_report = Instant::now();
    let mut err: Option<String> = None;
    let mut put_ns: Vec<u128> = Vec::with_capacity(n);
    generate(n, |spec| {
        if err.is_some() {
            return;
        }
        if spec.delete {
            deletes.push(i);
        }
        let t = Instant::now();
        if let Err(e) = store.put_frame(spec.insert) {
            err = Some(format!("put_frame at {i}: {e}"));
            return;
        }
        put_ns.push(t.elapsed().as_nanos());
        if app_exact || (commit_every > 0 && (i as usize + 1) % commit_every == 0) {
            if let Err(e) = store.flush() {
                err = Some(format!("flush at {i}: {e}"));
                return;
            }
            flushes += 1;
        }
        i += 1;
        if last_report.elapsed().as_secs() >= 10 {
            let len = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0);
            eprintln!(
                "  [gen-real] {i} frames, {:.1}s, file {:.1} MB, heap {:.0} MB",
                t0.elapsed().as_secs_f64(),
                len as f64 / 1e6,
                live_mb()
            );
            last_report = Instant::now();
        }
    });
    if let Some(e) = err {
        println!("gen-real ERROR: {e}");
    }
    for d in &deletes {
        let _ = store.mark_deleted(*d);
    }
    store.write_index_snapshot().expect("snapshot");
    let frames = store.frame_count();
    drop(store);
    put_ns.sort_unstable();
    let pct = |p: f64| put_ns.get(((put_ns.len() as f64 * p) as usize).min(put_ns.len().saturating_sub(1))).copied().unwrap_or(0) as f64 / 1e6;
    let mean = put_ns.iter().sum::<u128>() as f64 / 1e6 / put_ns.len().max(1) as f64;
    let len = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0);
    println!(
        "gen-real: {frames} frames in {:.1}s (app_exact={app_exact}, explicit flushes={flushes}), file {} bytes ({:.1} MB, {:.0} B/frame) | put+fsync per line: mean {:.1} ms, p50 {:.1} ms, p99 {:.1} ms, max {:.1} ms",
        t0.elapsed().as_secs_f64(),
        len,
        len as f64 / 1e6,
        len as f64 / frames.max(1) as f64,
        mean,
        pct(0.50),
        pct(0.99),
        pct(1.0)
    );
}

// ---------------------------------------------------------------------------
// gen-bulk: one-pass writer using the crate's record codec, one fsync
// ---------------------------------------------------------------------------

fn gen_bulk(out: &Path, n: usize) {
    let _ = std::fs::remove_file(out);
    let _ = std::fs::remove_file(snapshot_path(out));
    let t0 = Instant::now();
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(out)
        .expect("create");
    let header = Header::new(*b"mv2-scale-bulk!!", 1_790_812_800);
    HeaderCodec::write(&mut file, &header).unwrap();
    let mut w = std::io::BufWriter::with_capacity(8 << 20, &mut file);
    let mut seq = 0u64;
    let mut id = 0u64;
    let mut payload_bytes = 0u64;
    let mut tombstones: Vec<u64> = Vec::new();
    generate(n, |spec| {
        let ins = spec.insert;
        let meta = FrameMeta::from_insert(id, ins.timestamp.unwrap_or(0), &ins, CanonicalEncoding::Plain);
        let (rec, _) = encode_frame_record(seq, &meta, &ins.payload).unwrap();
        w.write_all(&rec).unwrap();
        payload_bytes += ins.payload.len() as u64;
        seq += 1;
        if spec.delete {
            tombstones.push(id);
        }
        id += 1;
    });
    for t in &tombstones {
        w.write_all(&encode_tombstone_record(seq, *t).unwrap()).unwrap();
        seq += 1;
    }
    w.flush().unwrap();
    drop(w);
    file.sync_all().unwrap();
    let len = file.metadata().unwrap().len();
    drop(file);
    let write_s = t0.elapsed().as_secs_f64();
    // First open = cold rebuild of the frame list from the log; the engine
    // writes the .idx snapshot itself when the log is long enough.
    let t = Instant::now();
    let mut store = MemoryStore::open(out).expect("open");
    let open_s = t.elapsed().as_secs_f64();
    let report = store.take_open_report().unwrap();
    assert!(matches!(report.index, IndexSource::Rebuilt { .. }));
    assert!(report.is_clean(), "{report:?}");
    if !snapshot_path(out).exists() {
        store.write_index_snapshot().unwrap();
    }
    let frames = store.frame_count();
    drop(store);
    println!(
        "gen-bulk: {} frames in {:.1}s, file {} bytes ({:.1} MB, {:.0} B/frame; payloads {} B = {:.0} B/frame, record overhead {} B/frame) | cold .idx rebuild (open, no snapshot) {:.3} s | .idx {} bytes",
        frames,
        write_s,
        len,
        len as f64 / 1e6,
        len as f64 / frames.max(1) as f64,
        payload_bytes,
        payload_bytes as f64 / frames.max(1) as f64,
        RECORD_HEADER_SIZE,
        open_s,
        std::fs::metadata(snapshot_path(out)).map(|m| m.len()).unwrap_or(0)
    );
}

// ---------------------------------------------------------------------------
// inspect: read-only layout analysis (forward scan with the record codec)
// ---------------------------------------------------------------------------

struct Inspection {
    len: u64,
    frames: usize,
    active: usize,
    zstd: usize,
    payload: u64,
    search_text: u64,
    tags_meta: u64,
    records: u64,
    dead: u64,
    gaps: usize,
    kinds: BTreeMap<String, usize>,
}

fn inspect_bytes(bytes: &[u8]) -> Inspection {
    let mut hb = [0u8; HEADER_SIZE];
    hb.copy_from_slice(&bytes[..HEADER_SIZE]);
    HeaderCodec::decode(&hb).expect("header");
    let mut off = HEADER_SIZE;
    let mut ins = Inspection {
        len: bytes.len() as u64,
        frames: 0,
        active: 0,
        zstd: 0,
        payload: 0,
        search_text: 0,
        tags_meta: 0,
        records: 0,
        dead: 0,
        gaps: 0,
        kinds: BTreeMap::new(),
    };
    let mut deleted = 0usize;
    while off < bytes.len() {
        let valid = decode_header(&bytes[off..]).and_then(|h| {
            let end = off + RECORD_HEADER_SIZE + h.len as usize;
            (end <= bytes.len() && verify_record(&bytes[off..end])).then_some((h, end))
        });
        let Some((h, end)) = valid else {
            // dead bytes until the next valid record (or EOF)
            let mut next = off + 1;
            let mut found = None;
            while next + 4 <= bytes.len() {
                if &bytes[next..next + 4] == b"MV2R" {
                    if let Some(h2) = decode_header(&bytes[next..]) {
                        let e2 = next + RECORD_HEADER_SIZE + h2.len as usize;
                        if e2 <= bytes.len() && verify_record(&bytes[next..e2]) {
                            found = Some(next);
                            break;
                        }
                    }
                }
                next += 1;
            }
            let stop = found.unwrap_or(bytes.len());
            ins.dead += (stop - off) as u64;
            ins.gaps += 1;
            off = stop;
            continue;
        };
        ins.records += 1;
        if let Ok(BodyDecode::Known(body)) = decode_body(h.type_byte, &bytes[off + RECORD_HEADER_SIZE..end]) {
            match body {
                RecordBody::Frame { meta, payload_len, .. } => {
                    ins.frames += 1;
                    ins.payload += payload_len as u64;
                    if meta.canonical_encoding == CanonicalEncoding::Zstd {
                        ins.zstd += 1;
                    }
                    ins.search_text += meta.search_text.as_ref().map_or(0, |s| s.len()) as u64;
                    ins.tags_meta += meta
                        .extra_metadata
                        .iter()
                        .map(|(k, v)| k.len() + v.len())
                        .sum::<usize>() as u64
                        + meta.tags.iter().map(|t| t.len()).sum::<usize>() as u64;
                    *ins.kinds.entry(meta.kind.unwrap_or_else(|| "?".into())).or_default() += 1;
                }
                RecordBody::Tombstone { .. } => deleted += 1,
                RecordBody::Supersede { .. } => {}
            }
        }
        off = end;
    }
    ins.active = ins.frames.saturating_sub(deleted);
    ins
}

fn inspect(path: &Path) {
    let bytes = std::fs::read(path).expect("read");
    let i = inspect_bytes(&bytes);
    println!("inspect {}", path.display());
    println!(
        "  file {} B | records {} | frames {} (≥{} active by tombstone count, zstd {}) | payload {} B ({:.0}/frame) | search_text {} B ({:.0}/frame) | tags+meta {} B ({:.0}/frame) | per-record header {} B | DEAD {} B ({:.2}%, {} gap(s))",
        i.len, i.records, i.frames, i.active, i.zstd, i.payload,
        i.payload as f64 / i.frames.max(1) as f64,
        i.search_text, i.search_text as f64 / i.frames.max(1) as f64,
        i.tags_meta, i.tags_meta as f64 / i.frames.max(1) as f64,
        RECORD_HEADER_SIZE, i.dead, 100.0 * i.dead as f64 / i.len.max(1) as f64, i.gaps
    );
    println!("  bytes per frame (whole file / frames): {:.0}", i.len as f64 / i.frames.max(1) as f64);
    println!("  kinds: {:?}", i.kinds);
    let idx = snapshot_path(path);
    if idx.exists() {
        println!("  .idx snapshot: {} B", std::fs::metadata(&idx).map(|m| m.len()).unwrap_or(0));
    }
}

// ---------------------------------------------------------------------------
// bench
// ---------------------------------------------------------------------------

fn file_len(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

/// Copy a store AND its snapshot (if any) to `dst`.
fn copy_store(src: &Path, dst: &Path) {
    let _ = std::fs::remove_file(dst);
    let _ = std::fs::remove_file(snapshot_path(dst));
    std::fs::copy(src, dst).expect("copy");
    if snapshot_path(src).exists() {
        std::fs::copy(snapshot_path(src), snapshot_path(dst)).expect("copy idx");
    }
}

fn remove_store(p: &Path) {
    let _ = std::fs::remove_file(p);
    let _ = std::fs::remove_file(snapshot_path(p));
}

fn unit_vec(rng: &mut Rng, dim: usize) -> Vec<f32> {
    let mut v: Vec<f32> = (0..dim).map(|_| (rng.next() % 20001) as f32 / 10000.0 - 1.0).collect();
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    for x in &mut v {
        *x /= norm;
    }
    v
}

fn hash_text(text: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
}

/// Offsets of the first `k` records' starts (for corruption injection).
fn record_offsets(path: &Path, k: usize) -> Vec<u64> {
    let mut f = File::open(path).unwrap();
    let mut out = Vec::new();
    let mut off = HEADER_SIZE as u64;
    let len = file_len(path);
    let mut hdr = [0u8; RECORD_HEADER_SIZE];
    while out.len() < k && off + RECORD_HEADER_SIZE as u64 <= len {
        f.seek(SeekFrom::Start(off)).unwrap();
        f.read_exact(&mut hdr).unwrap();
        let h = decode_header(&hdr).expect("valid header");
        out.push(off);
        off += RECORD_HEADER_SIZE as u64 + h.len as u64;
    }
    out
}

/// Offset of the record that starts at or after the middle of the log.
fn middle_record_offset(path: &Path) -> (u64, u64) {
    let bytes = std::fs::read(path).unwrap();
    let mut off = HEADER_SIZE;
    let mid = bytes.len() / 2;
    loop {
        let h = decode_header(&bytes[off..]).expect("valid header");
        let end = off + RECORD_HEADER_SIZE + h.len as usize;
        if off >= mid || end >= bytes.len() {
            return (off as u64, end as u64);
        }
        off = end;
    }
}

fn bench(src: &Path, dual: usize) {
    let work = src.with_extension("work.mv2");
    copy_store(src, &work);
    println!("\n=== bench {} ===", src.display());

    // 1. open, warm snapshot ------------------------------------------
    reset_peak();
    let heap0 = live_mb();
    let t = Instant::now();
    let mut store = match MemoryStore::open(&work) {
        Ok(s) => s,
        Err(e) => {
            println!("open: FAILED after {:.2} s: {e}", t.elapsed().as_secs_f64());
            remove_store(&work);
            return;
        }
    };
    let open_warm_s = t.elapsed().as_secs_f64();
    let n_total = store.frame_count();
    let heap_frames = live_mb() - heap0;
    let warm_report = store.take_open_report().unwrap();
    println!(
        "open (warm .idx): {} frames | {:.3} s ({:?}) | frame list resident heap {:.1} MB ({:.0} B/frame) | peak during open {:.1} MB | rss {:.0} MB",
        n_total,
        open_warm_s,
        warm_report.index,
        heap_frames,
        heap_frames * 1_048_576.0 / n_total as f64,
        peak_mb() - heap0,
        rss_mb()
    );
    drop(store);

    // 1b. open, cold (no snapshot) ------------------------------------
    std::fs::remove_file(snapshot_path(&work)).unwrap();
    reset_peak();
    let heap0 = live_mb();
    let t = Instant::now();
    let mut store = MemoryStore::open(&work).expect("cold open");
    let open_cold_s = t.elapsed().as_secs_f64();
    let cold_report = store.take_open_report().unwrap();
    println!(
        "open (cold, .idx rebuilt from the log): {:.3} s ({:?}) | peak during open {:.1} MB | .idx written {} B",
        open_cold_s,
        cold_report.index,
        peak_mb() - heap0,
        file_len(&snapshot_path(&work))
    );
    let len_before = file_len(&work);

    // 2. one line = one put + fsync ------------------------------------
    let mut put_times = Vec::new();
    let mut growth = Vec::new();
    for k in 0..5 {
        let ins = dialogue_insert(
            DialogueFrame::PlayerInput { text: format!("bench line {k}"), input_mode: "keyboard".into(), addressee: None },
            &[SELF_ID, "player"],
            "the_long_story",
            1_900_000_000 + k,
        );
        let before = file_len(&work);
        let t = Instant::now();
        store.put_frame(ins).expect("put");
        put_times.push(t.elapsed().as_secs_f64());
        growth.push(file_len(&work) as i64 - before as i64);
    }
    println!(
        "put + fsync (1 line): {:.1} ms mean over {} (min {:.1}, max {:.1}) | file growth per put {:?} B | file {} -> {} B",
        1e3 * put_times.iter().sum::<f64>() / put_times.len() as f64,
        put_times.len(),
        1e3 * put_times.iter().cloned().fold(f64::MAX, f64::min),
        1e3 * put_times.iter().cloned().fold(0.0, f64::max),
        growth,
        len_before,
        file_len(&work)
    );

    // 3. dual-write: one utterance into 1 + (dual-1) stores, then a whole
    //    60-exchange session into the same stores -------------------------
    if dual > 1 {
        let mut others = Vec::new();
        for i in 1..dual {
            let p = src.with_extension(format!("dual{i}.mv2"));
            copy_store(src, &p);
            others.push(MemoryStore::open(&p).expect("open dual"));
        }
        let t = Instant::now();
        let ins = dialogue_insert(
            DialogueFrame::Exact { speaker: "Sarah".into(), text: words(&mut Rng(7), 90), beat: None, internal: None, expression: None, addressee: Some("player".into()) },
            &[SELF_ID, "briggs", "viktor", "player"],
            "the_long_story",
            1_900_000_100,
        );
        store.put_frame(ins.clone()).unwrap();
        for o in &mut others {
            o.put_frame(ins.clone()).unwrap();
        }
        println!("store_dialogue-equivalent into {dual} stores: {:.1} ms", 1e3 * t.elapsed().as_secs_f64());

        // A 60-exchange session: 120 lines into every store.
        let mut rng = Rng(11);
        let before: u64 = file_len(&work) + others.iter().map(|o| file_len(o.path())).sum::<u64>();
        let t = Instant::now();
        for ex in 0..60 {
            let ts = 1_900_001_000 + ex * 65;
            let n_in = rng.range(8, 20);
            let input = dialogue_insert(
                DialogueFrame::PlayerInput { text: words(&mut rng, n_in), input_mode: "keyboard".into(), addressee: Some("Sarah".into()) },
                &[SELF_ID, "briggs", "viktor", "player"],
                "the_long_story",
                ts,
            );
            let n_reply = rng.range(50, 130);
            let reply_text = words(&mut rng, n_reply);
            let reply = dialogue_insert(
                DialogueFrame::Exact { speaker: "Sarah".into(), text: reply_text, beat: Some(words(&mut rng, 8)), internal: None, expression: Some("thoughtful".into()), addressee: Some("player".into()) },
                &[SELF_ID, "briggs", "viktor", "player"],
                "the_long_story",
                ts + 20,
            );
            for line in [input, reply] {
                store.put_frame(line.clone()).unwrap();
                for o in &mut others {
                    o.put_frame(line.clone()).unwrap();
                }
            }
        }
        let session_s = t.elapsed().as_secs_f64();
        let after: u64 = file_len(&work) + others.iter().map(|o| file_len(o.path())).sum::<u64>();
        println!(
            "60-exchange session (120 lines) into {dual} stores: {:.2} s wall ({:.1} ms per line-into-all-stores) | bytes written {} ({:.0} KB)",
            session_s,
            1e3 * session_s / 120.0,
            after - before,
            (after - before) as f64 / 1e3
        );
        drop(others);
        for i in 1..dual {
            remove_store(&src.with_extension(format!("dual{i}.mv2")));
        }
    }

    // 4. embeddings sidecar -------------------------------------------
    let dim = 384;
    let mut rng = Rng(42);
    let heap0 = live_mb();
    let t = Instant::now();
    let mut cache = EmbeddingCache::new();
    let mut with_text = 0usize;
    for f in store.frames() {
        if f.status == FrameStatus::Active {
            if let Some(s) = &f.search_text {
                if !s.is_empty() {
                    cache.insert(f.id, hash_text(s), unit_vec(&mut rng, dim));
                    with_text += 1;
                }
            }
        }
    }
    let build_s = t.elapsed().as_secs_f64();
    let heap_cache = live_mb() - heap0;
    let side = work.with_extension("work.mv2.embeddings.bin");
    let t = Instant::now();
    cache.save_to_file(&side).expect("save");
    let save_s = t.elapsed().as_secs_f64();
    let side_len = file_len(&side);
    let t = Instant::now();
    cache.insert(u64::MAX - 1, 1, unit_vec(&mut rng, dim));
    cache.save_to_file(&side).expect("append");
    let append_s = t.elapsed().as_secs_f64();
    drop(cache);
    let heap0 = live_mb();
    reset_peak();
    let t = Instant::now();
    let mut cache = EmbeddingCache::load_from_file(&side).expect("load");
    let load_s = t.elapsed().as_secs_f64();
    let heap_loaded = live_mb() - heap0;
    println!(
        "sidecar: {} entries | build {:.2} s | first save (full) {:.3} s, {} B ({:.0} B/entry) | per-utterance append save {:.1} ms | load {:.3} s | resident {:.1} MB ({:.0} B/entry, peak {:.1} MB) | rss {:.0} MB",
        cache.len(), build_s, save_s, side_len, side_len as f64 / with_text.max(1) as f64, 1e3 * append_s, load_s, heap_loaded, heap_loaded * 1_048_576.0 / with_text.max(1) as f64, peak_mb() - heap0, rss_mb()
    );
    let _ = heap_cache;
    let t = Instant::now();
    cache.save_to_file(&side).expect("noop save");
    let noop_s = t.elapsed().as_secs_f64();

    // 5. recall: eligibility mask + masked matrix search ---------------
    let scope = ScopeFilter::resolve(&store, ScopeMode::Horizon, "the_long_story");
    let t = Instant::now();
    let first = recall_mask(&store, Some(SELF_ID), &mut cache, None, None, Some(&scope));
    let mask_first_s = t.elapsed().as_secs_f64();
    drop(first);
    let t = Instant::now();
    let mask = recall_mask(&store, Some(SELF_ID), &mut cache, None, None, Some(&scope));
    let mask_s = t.elapsed().as_secs_f64();
    let q = unit_vec(&mut rng, dim);
    let t = Instant::now();
    for _ in 0..50 {
        let r = cache.search_masked(&q, 6, &mask.eligible);
        std::hint::black_box(r);
    }
    let search_s = t.elapsed().as_secs_f64() / 50.0;
    println!(
        "recall: eligibility mask first call {:.1} ms, steady {:.1} ms ({} eligible, {} uncached) | one masked search top-6 {:.1} ms | no-op save {:.2} ms => per recall_moments call (mask + 3 queries) ~{:.0} ms (excl. ONNX query embed)",
        1e3 * mask_first_s, 1e3 * mask_s, mask.eligible_count, mask.uncached.len(), 1e3 * search_s, 1e3 * noop_s, 1e3 * (mask_s + search_s * 3.0 + noop_s)
    );
    drop(cache);

    // 6. timeline / salient / facts / horizon -------------------------
    let t = Instant::now();
    let all = store.timeline(&TimelineQuery::default());
    let full_scan_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let recent = store.timeline(&TimelineQuery { limit: Some(3), reverse: true, kind_prefix: Some("agentic:dialogue:".into()), ..Default::default() });
    let recent_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let mut sal = 0;
    for kind in ["agentic:memory:event", "agentic:memory:outcome", "agentic:memory:summary"] {
        sal += store.timeline(&TimelineQuery { limit: Some(3), reverse: true, kind_prefix: Some(kind.into()), ..Default::default() }).len();
    }
    let salient_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let filt = store.timeline_filtered(SELF_ID, &TimelineQuery { kind_prefix: Some("agentic:dialogue:".into()), ..Default::default() });
    let filtered_s = t.elapsed().as_secs_f64();
    println!(
        "timeline: full scan {:.1} ms ({} entries) | reverse limit-3 dialogue {:.3} ms ({}) | get_salient_frames (3 kinds) {:.2} ms ({}) | timeline_filtered full {:.1} ms ({})",
        1e3 * full_scan_s, all.len(), 1e3 * recent_s, recent.len(), 1e3 * salient_s, sal, 1e3 * filtered_s, filt.len()
    );
    drop(all);
    drop(filt);
    let t = Instant::now();
    let hot = store.get_fact("self", "mood");
    let hot_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let miss = store.get_fact("player", "called_name");
    let miss_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let all_facts = store.facts_for("self");
    let for_s = t.elapsed().as_secs_f64();
    println!(
        "facts: get_fact hot slot {:.3} ms ({}) | get_fact missing slot (full reverse scan) {:.2} ms ({}) | facts_for(entity) full scan {:.2} ms ({} slots)",
        1e3 * hot_s, hot.is_some(), 1e3 * miss_s, miss.is_some(), 1e3 * for_s, all_facts.len()
    );
    let t = Instant::now();
    let f1 = ScopeFilter::resolve(&store, ScopeMode::Horizon, "the_long_story");
    let h_hit_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let f2 = ScopeFilter::resolve(&store, ScopeMode::Horizon, "story_without_markers");
    let h_miss_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let hidden = store.frames().iter().filter(|f| f1.hides(f)).count();
    let hides_s = t.elapsed().as_secs_f64();
    println!(
        "horizon: resolve (marker exists) {:.3} ms | resolve (no marker for story => full reverse scan) {:.2} ms | hides() pass over all frames {:.1} ms ({} hidden)",
        1e3 * h_hit_s, 1e3 * h_miss_s, 1e3 * hides_s, hidden
    );
    let _ = f2;

    // 7. END summary transcript scan ----------------------------------
    let since = store.frames().last().map(|f| f.timestamp - 3600).unwrap_or(0);
    let t = Instant::now();
    let mut lines = 0usize;
    for f in store.frames() {
        if f.timestamp < since || f.status != FrameStatus::Active {
            continue;
        }
        if f.search_text.as_deref().map_or(false, |s| !s.is_empty()) {
            lines += 1;
        }
    }
    println!("finalize: transcript scan over all frames {:.1} ms ({} lines in last hour)", 1e3 * t.elapsed().as_secs_f64(), lines);

    // 8. random payload read -------------------------------------------
    let t = Instant::now();
    let mut bytes = 0usize;
    for k in 0..100u64 {
        let id = (k * 7919) % n_total as u64;
        bytes += store.frame_payload(id).map(|p| p.len()).unwrap_or(0);
    }
    println!("payload read: 100 random frames {:.2} ms ({} B)", 1e3 * t.elapsed().as_secs_f64(), bytes);
    drop(store);

    // 9. crash recovery: torn tail (cut 100 bytes into the last record) ---
    let crash = src.with_extension("crash.mv2");
    copy_store(src, &crash);
    {
        let len = file_len(&crash);
        let f = OpenOptions::new().write(true).open(&crash).unwrap();
        f.set_len(len - 100).unwrap();
    }
    let t = Instant::now();
    match MemoryStore::open(&crash) {
        Ok(mut s) => {
            let r = s.take_open_report().unwrap();
            println!(
                "crash-recovery (torn tail, 100 B cut; warm .idx): opened in {:.3} s with {} frames (was {}), {} B dropped, {} gap(s), index {:?}",
                t.elapsed().as_secs_f64(), s.frame_count(), n_total, r.truncated_bytes, r.gaps.len(), r.index
            );
        }
        Err(e) => println!("crash-recovery (torn tail): FAILED to open after {:.2} s: {e}", t.elapsed().as_secs_f64()),
    }
    remove_store(&crash);
    // Same, without a snapshot (cold rebuild + truncation).
    copy_store(src, &crash);
    let _ = std::fs::remove_file(snapshot_path(&crash));
    {
        let len = file_len(&crash);
        let f = OpenOptions::new().write(true).open(&crash).unwrap();
        f.set_len(len - 100).unwrap();
    }
    let t = Instant::now();
    match MemoryStore::open(&crash) {
        Ok(mut s) => {
            let r = s.take_open_report().unwrap();
            println!(
                "crash-recovery (torn tail, no .idx): opened in {:.3} s with {} frames, {} B dropped",
                t.elapsed().as_secs_f64(), s.frame_count(), r.truncated_bytes
            );
        }
        Err(e) => println!("crash-recovery (torn tail, no .idx): FAILED {e}"),
    }
    remove_store(&crash);

    // 10. corrupt middle record ----------------------------------------
    copy_store(src, &crash);
    let _ = std::fs::remove_file(snapshot_path(&crash));
    let (mid_off, mid_end) = middle_record_offset(&crash);
    {
        let mut f = OpenOptions::new().write(true).open(&crash).unwrap();
        f.seek(SeekFrom::Start(mid_off + 50)).unwrap();
        f.write_all(b"BITROT").unwrap();
    }
    let t = Instant::now();
    match MemoryStore::open(&crash) {
        Ok(mut s) => {
            let r = s.take_open_report().unwrap();
            println!(
                "corrupt middle record (6 B flipped at {}): opened in {:.3} s with {} frames, {} gap(s) [{} B at {}], lost ids {:?}, {} B truncated",
                mid_off + 50,
                t.elapsed().as_secs_f64(),
                s.frame_count(),
                r.gaps.len(),
                r.gaps.first().map(|g| g.length).unwrap_or(0),
                r.gaps.first().map(|g| g.offset).unwrap_or(0),
                r.lost_frame_ids,
                r.truncated_bytes
            );
            assert!(r.gaps.first().map_or(false, |g| g.offset == mid_off && g.length == mid_end - mid_off));
        }
        Err(e) => println!("corrupt middle record: FAILED {e}"),
    }
    remove_store(&crash);
    remove_store(&work);
    let _ = std::fs::remove_file(&side);
    println!("peak heap this run {:.0} MB, rss now {:.0} MB", peak_mb(), rss_mb());
}

fn open_mode(path: &Path) {
    let work = path.with_extension("open.mv2");
    copy_store(path, &work);
    let t = Instant::now();
    match MemoryStore::open(&work) {
        Ok(mut s) => println!(
            "open {} (warm .idx): OK {} frames in {:.2} s ({:?})",
            path.display(), s.frame_count(), t.elapsed().as_secs_f64(), s.take_open_report().unwrap().index
        ),
        Err(e) => println!("open {}: FAILED after {:.2} s: {e}", path.display(), t.elapsed().as_secs_f64()),
    }
    let _ = std::fs::remove_file(snapshot_path(&work));
    let t = Instant::now();
    match MemoryStore::open(&work) {
        Ok(mut s) => println!(
            "open {} (cold, rebuilt): OK {} frames in {:.2} s ({:?})",
            path.display(), s.frame_count(), t.elapsed().as_secs_f64(), s.take_open_report().unwrap().index
        ),
        Err(e) => println!("open {} (cold): FAILED after {:.2} s: {e}", path.display(), t.elapsed().as_secs_f64()),
    }
    remove_store(&work);
}

// ---------------------------------------------------------------------------
// The fast gate (what `cargo test` runs)
// ---------------------------------------------------------------------------

/// Upper bound on whole-file bytes per frame for the synthetic stream
/// (measured ≈ 790 B/frame; stage 2 was 1,170 B with the text stored twice).
const BYTES_PER_FRAME_BUDGET: f64 = 1_000.0;
const GATE_FRAMES: usize = 2_000;

fn fast_gate() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("gate.mv2");
    let t0 = Instant::now();

    // 1. per-line writes: bytes/frame ≤ budget, zero waste.
    let mut deletes = Vec::new();
    let expected_frames;
    let frames_before;
    {
        let mut store = MemoryStore::create(&path).unwrap();
        store.set_ambient_story_id("the_long_story");
        let mut i = 0u64;
        generate(GATE_FRAMES, |spec| {
            if spec.delete {
                deletes.push(i);
            }
            let id = store.put_frame(spec.insert).unwrap();
            assert_eq!(id, i, "frame ids must be dense and assigned at append");
            i += 1;
        });
        for d in &deletes {
            store.mark_deleted(*d).unwrap();
        }
        expected_frames = store.frame_count();
        assert_eq!(expected_frames, GATE_FRAMES);
        assert_eq!(file_len(&path), store.log_len(), "file must end exactly at the last record");
        frames_before = store.frames().to_vec();
    }
    let bytes = std::fs::read(&path).unwrap();
    let ins = inspect_bytes(&bytes);
    assert_eq!(ins.frames, GATE_FRAMES);
    assert_eq!(ins.dead, 0, "no dead bytes");
    assert_eq!(ins.gaps, 0);
    let per_frame = bytes.len() as f64 / GATE_FRAMES as f64;
    assert!(
        per_frame <= BYTES_PER_FRAME_BUDGET,
        "bytes per frame {per_frame:.0} exceeds budget {BYTES_PER_FRAME_BUDGET}"
    );

    // 2. reopen equality (cold: no snapshot was written below the threshold).
    assert!(GATE_FRAMES < SNAPSHOT_TAIL_THRESHOLD as usize);
    assert!(!snapshot_path(&path).exists());
    {
        let mut store = MemoryStore::open(&path).unwrap();
        let report = store.take_open_report().unwrap();
        assert!(report.is_clean(), "{report:?}");
        assert!(matches!(report.index, IndexSource::Rebuilt { .. }));
        assert_eq!(store.frames(), &frames_before[..]);
        for d in &deletes {
            assert_eq!(store.frames()[*d as usize].status, FrameStatus::Deleted);
        }
        // Payloads read back and dialogue text rehydrates from search_text.
        let line = store.dialogue_payload(1).unwrap();
        assert_eq!(line.text(), store.frames()[1].search_text.as_deref().unwrap());
        // 3. snapshot vs rebuild equality.
        store.write_index_snapshot().unwrap();
    }
    assert!(snapshot_path(&path).exists());
    {
        let mut store = MemoryStore::open(&path).unwrap();
        let report = store.take_open_report().unwrap();
        assert_eq!(report.index, IndexSource::Snapshot { replayed_records: 0 });
        assert_eq!(store.frames(), &frames_before[..]);
        // Append past the snapshot: the tail replays on top of it.
        store.put_frame(FrameInsert::new(b"after snapshot".to_vec()).kind("gate")).unwrap();
    }
    {
        let mut store = MemoryStore::open(&path).unwrap();
        let report = store.take_open_report().unwrap();
        assert_eq!(report.index, IndexSource::Snapshot { replayed_records: 1 });
        assert_eq!(store.frame_count(), GATE_FRAMES + 1);
        assert_eq!(store.frames()[..GATE_FRAMES], frames_before[..]);
    }

    // 4. torn tail: cut into the last record; open drops it and reports.
    let torn = dir.path().join("torn.mv2");
    copy_store(&path, &torn);
    let full_len = file_len(&torn);
    OpenOptions::new().write(true).open(&torn).unwrap().set_len(full_len - 100).unwrap();
    {
        let mut store = MemoryStore::open(&torn).unwrap();
        let report = store.take_open_report().unwrap();
        assert!(report.truncated_bytes > 0 && report.gaps.is_empty(), "{report:?}");
        assert_eq!(store.frame_count(), GATE_FRAMES, "exactly the torn record is gone");
        assert_eq!(file_len(&torn), store.log_len());
        assert_eq!(store.frames()[..GATE_FRAMES], frames_before[..]);
        // The store keeps working after recovery.
        store.put_frame(FrameInsert::new(b"after recovery".to_vec()).kind("gate")).unwrap();
    }
    {
        let mut store = MemoryStore::open(&torn).unwrap();
        assert!(store.take_open_report().unwrap().is_clean());
        assert_eq!(store.frame_count(), GATE_FRAMES + 1);
    }

    // 5. corrupt middle record: skipped, reported, ids stay dense.
    let rot = dir.path().join("rot.mv2");
    copy_store(&path, &rot);
    let _ = std::fs::remove_file(snapshot_path(&rot));
    let offsets = record_offsets(&rot, 1001);
    let victim = offsets[1000];
    {
        let mut f = OpenOptions::new().write(true).open(&rot).unwrap();
        f.seek(SeekFrom::Start(victim + 40)).unwrap();
        f.write_all(b"ROT").unwrap();
    }
    {
        let mut store = MemoryStore::open(&rot).unwrap();
        let report = store.take_open_report().unwrap();
        assert_eq!(report.truncated_bytes, 0);
        assert_eq!(report.gaps.len(), 1, "{report:?}");
        assert_eq!(report.gaps[0].offset, victim);
        assert_eq!(report.lost_frame_ids, vec![1000]);
        assert_eq!(store.frame_count(), GATE_FRAMES + 1);
        assert_eq!(store.frames()[1000].status, FrameStatus::Deleted);
        assert_eq!(store.frames()[999], frames_before[999]);
        assert_eq!(store.frames()[1001], frames_before[1001]);
        assert!(store.frame_payload(1001).is_ok());
    }

    println!(
        "mv2_scale fast gate: OK — {GATE_FRAMES} per-line writes, {per_frame:.0} B/frame (budget {BYTES_PER_FRAME_BUDGET:.0}), 0 dead bytes, reopen/snapshot/torn-tail/corrupt-middle checks passed in {:.1} s",
        t0.elapsed().as_secs_f64()
    );
}

// ---------------------------------------------------------------------------
// The long mode
// ---------------------------------------------------------------------------

fn long_mode(scratch: &Path) {
    std::fs::create_dir_all(scratch).unwrap();
    let p = |name: &str| scratch.join(name);
    println!("== stage 3: gen-real 3k app-exact + inspect ==");
    gen_real(&p("appexact_3k.mv2"), 3000, true, 0);
    inspect(&p("appexact_3k.mv2"));
    println!("\n== gen-real 10k per-line ==");
    gen_real(&p("real_10k.mv2"), 10000, false, 30);
    inspect(&p("real_10k.mv2"));
    for (name, n) in [("bulk_100k.mv2", 100_000usize), ("bulk_300k.mv2", 300_000), ("bulk_500k.mv2", 500_000), ("bulk_1m.mv2", 1_000_000)] {
        println!("\n== gen-bulk {n} ==");
        gen_bulk(&p(name), n);
    }
    bench(&p("real_10k.mv2"), 4);
    bench(&p("bulk_100k.mv2"), 4);
    bench(&p("bulk_300k.mv2"), 4);
    bench(&p("bulk_500k.mv2"), 4);
    println!("\n== open 1M ==");
    open_mode(&p("bulk_1m.mv2"));
    inspect(&p("bulk_1m.mv2"));
    // Scratch hygiene: drop every store over 500 MB.
    for name in ["bulk_500k.mv2", "bulk_1m.mv2", "bulk_300k.mv2", "bulk_100k.mv2"] {
        let f = p(name);
        if file_len(&f) > 500_000_000 {
            remove_store(&f);
            println!("removed {} (> 500 MB)", f.display());
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    // `cargo test` passes harness flags we do not understand; ignore them.
    let args: Vec<String> = args
        .into_iter()
        .skip(1)
        .filter(|a| !a.starts_with("--") && a != "-q")
        .collect();
    if args.is_empty() {
        fast_gate();
        return;
    }
    let mode = args[0].as_str();
    let path = PathBuf::from(args.get(1).cloned().unwrap_or_default());
    match mode {
        "long" => long_mode(&path),
        "gen-real" => {
            let n: usize = args[2].parse().unwrap();
            let app_exact = args.get(3).map_or(false, |a| a == "app-exact");
            let every = if args.get(3).map_or(false, |a| a == "commit-every") {
                args[4].parse().unwrap()
            } else {
                0
            };
            gen_real(&path, n, app_exact, every);
        }
        "gen-bulk" => gen_bulk(&path, args[2].parse().unwrap()),
        "inspect" => inspect(&path),
        "open" => open_mode(&path),
        // The `clip` mode (synthetic v4 JSON index timing) moved to
        // `tests/media_scale.rs -- bench` when the index became format 5.
        "bench" => {
            let dual = if args.get(2).map_or(false, |a| a == "dual") { args[3].parse().unwrap() } else { 1 };
            bench(&path, dual);
        }
        other => {
            eprintln!("unknown mode {other}; see the file header");
            std::process::exit(2);
        }
    }
}
