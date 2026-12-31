//! Local record of what models have actually done on this machine.
//!
//! Every load writes one entry: which model, at what slot topology, on which
//! backend and llama.cpp build, what it allocated, and whether it worked.
//! Nothing is asked of the player and nothing leaves the machine — the app
//! already loads models constantly, so the data is a by-product.
//!
//! Why record rather than compute: the memory arithmetic depends on llama.cpp
//! internals that move between builds and differ per backend. The KV term is
//! exact today because it was checked against a real allocation report, but it
//! has been wrong twice, and the remaining overhead term is a constant someone
//! chose. A machine that has loaded a model knows more about it than any
//! formula does.
//!
//! **A failed load is the most valuable entry here.** An OOM is a measured
//! upper bound: no estimate should ever again claim that model fits at that
//! topology on this hardware.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::measure::{MeasuredFootprint, Placement};

/// How a load ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoadOutcome {
    /// Loaded and passed its warmup probe.
    Ok,
    /// Ran out of memory. A hard ceiling for this model at this topology.
    OutOfMemory,
    /// The engine cannot read this model at all — a newer architecture than
    /// the bundled llama.cpp understands. Unlike an OOM this does not depend
    /// on topology or on what else is running: it will never load here, at
    /// any size, until the engine is updated.
    Unsupported,
    /// Failed for some other reason (bad file, missing binary, crash).
    Failed,
}

/// One load, as it happened.
///
/// Stored in `userdata/cache/engine_measurements.json`. Any field added here
/// (or to [`MeasuredFootprint`]) needs a serde default, so entries written
/// before it existed keep loading.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineRun {
    /// Model filename, relative to `models/`.
    pub model: String,
    /// File size — with the name, enough to identify a model without hashing
    /// twenty gigabytes on every launch.
    pub file_bytes: u64,
    /// `MemoryBudget::history_backend`: a budget kind (`apple_unified`,
    /// `nvidia_dedicated`, `nvidia_unified`, …), or `simulated_<kind>` for a
    /// load made under the `AGENTIC_SIMULATE_*` developer knobs.
    pub backend: String,
    /// llama.cpp build, so entries from before an engine upgrade can be told
    /// apart from entries after it.
    pub llama_version: String,
    pub n_parallel: u32,
    pub per_slot_ctx: u32,
    pub outcome: LoadOutcome,
    /// Present when the allocation report was captured in full.
    pub measured: Option<MeasuredFootprint>,
    /// Usable memory ceiling at the time, for context on an OOM.
    pub budget_bytes: u64,
    /// Wall-clock seconds since the Unix epoch. Stamped by the caller.
    pub at: u64,
    /// This entry marks a story played to its END on this model — a stronger
    /// endorsement than a clean load. Written by `record_story_completion`;
    /// plain load entries leave it false.
    #[serde(default)]
    pub completed_story: bool,
}

/// Keep the log bounded; a heavy user loads a handful of models a day.
const MAX_RUNS: usize = 200;

/// The llama.cpp build this app ships against.
pub fn pinned_llama_version() -> String {
    include_str!("../../LLAMA_VERSION").trim().to_string()
}

/// The build that is actually running, as llama-server reported it.
///
/// Not the same thing as the pinned version, and the difference decides
/// whether recorded failures still apply. `find_llama_server_binary` prefers a
/// `models/llama-server` override over the bundled sidecar, so a developer or
/// a curious player can be running an entirely different llama.cpp than the
/// one the build shipped with — and a model that build cannot read may load
/// perfectly on theirs.
static RUNNING_BUILD: std::sync::RwLock<Option<String>> = std::sync::RwLock::new(None);

/// Record the build string llama-server printed (e.g. `b10948`).
pub fn set_running_llama_version(build: &str) {
    let build = build.trim();
    if build.is_empty() {
        return;
    }
    if let Ok(mut slot) = RUNNING_BUILD.write() {
        if slot.as_deref() != Some(build) {
            log::info!("llama.cpp build in use: {build}");
            *slot = Some(build.to_string());
        }
    }
}

/// Which engine build the history should be read and written against.
///
/// The observed build wins; the pinned constant is only a stand-in until a
/// server has started. This is what makes the three ways an engine can change
/// behave correctly on their own:
///
/// * the app ships a newer llama.cpp — new build string, so previous
///   "cannot read this model" entries stop matching and the model is offered
///   again, which is right, because it may now load;
/// * a player drops their own `llama-server` into `models/` — same, scoped to
///   whatever they built;
/// * nothing changes — entries keep applying.
///
/// No migration, no cache to invalidate, and nothing is ever marked on the
/// model file itself: a verdict is a fact about (model, machine, engine), and
/// changing any of the three simply stops matching.
pub fn effective_llama_version() -> String {
    RUNNING_BUILD
        .read()
        .ok()
        .and_then(|slot| slot.clone())
        .unwrap_or_else(pinned_llama_version)
}

/// Parse the llama.cpp build out of a llama-server output line.
///
/// Two spellings, because `models/llama-server` may be any build a user drops
/// in. The current one is the startup banner:
///
/// ```text
/// common_param: common_params_print_info: build 10948 (5f436dddb) with AppleClang ...
/// ```
///
/// which normalises to `b10948` — deliberately the same shape as
/// `LLAMA_VERSION`, so an observed build and the pinned fallback compare
/// like-for-like as history keys. Older builds printed `build_info:
/// b1394-fae3a2807` instead and are returned verbatim.
///
/// Note the banner is only emitted at `-lv 4`, which is exactly how the app
/// launches the server (`build_args`); the `--version` line is a *third*
/// spelling and is parsed separately in `get_llama_build_info`.
pub fn parse_build_info(line: &str) -> Option<String> {
    // Legacy: `build_info: b1394-fae3a2807`
    if let Some((_, rest)) = line.split_once("build_info:") {
        let build = rest.trim().split_whitespace().next()?;
        return (!build.is_empty()).then(|| build.to_string());
    }

    // Current: `... build 10948 (5f436dddb) with AppleClang ...`
    let rest = line.split_once("print_info: build ")?.1;
    let number = rest.trim().split_whitespace().next()?;
    (!number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
        .then(|| format!("b{number}"))
}

fn history_path() -> PathBuf {
    crate::fs::get_paths()
        .userdata
        .join("cache")
        .join("engine_measurements.json")
}

pub fn load_runs() -> Vec<EngineRun> {
    let path = history_path();
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    parse_runs(&text, &path.display().to_string())
}

/// Parse the history file one entry at a time.
///
/// A corrupt file is not worth failing a model load over; the history
/// rebuilds itself from the next run onwards. But entries are judged
/// individually: parsing the array as a whole meant one entry this build
/// cannot read — a field it does not know the shape of, written by a newer
/// build — discarded every other entry with it, and with them every proven
/// model on the machine.
fn parse_runs(text: &str, origin: &str) -> Vec<EngineRun> {
    let entries: Vec<serde_json::Value> = match serde_json::from_str(text) {
        Ok(entries) => entries,
        Err(e) => {
            log::warn!("Ignoring unreadable {origin}: {e}");
            return Vec::new();
        }
    };
    let total = entries.len();
    let runs: Vec<EngineRun> = entries
        .into_iter()
        .filter_map(|entry| serde_json::from_value(entry).ok())
        .collect();
    if runs.len() < total {
        log::warn!(
            "Skipped {} unreadable entries in {origin}",
            total - runs.len()
        );
    }
    runs
}

/// Append a run, trimming the oldest entries past [`MAX_RUNS`].
pub fn record_run(run: EngineRun) {
    let mut runs = load_runs();
    runs.push(run);
    let overflow = runs.len().saturating_sub(MAX_RUNS);
    if overflow > 0 {
        runs.drain(0..overflow);
    }
    save_runs(&runs);
}

fn save_runs(runs: &[EngineRun]) {
    let path = history_path();
    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            log::warn!("Could not create {}: {e}", parent.display());
            return;
        }
    }
    match serde_json::to_string_pretty(runs) {
        Ok(text) => {
            // Temp + rename: a half-written history should never replace a
            // good one, and this file is read on every fit estimate.
            let temp = path.with_extension("json.tmp");
            if std::fs::write(&temp, text).is_ok() {
                let _ = std::fs::rename(&temp, &path);
            }
        }
        Err(e) => log::warn!("Could not serialize engine history: {e}"),
    }
}

pub fn clear_runs() {
    let _ = std::fs::remove_file(history_path());
}

/// What the history says about running `model` at this topology.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryVerdict {
    /// Loaded successfully here, at this topology or a more demanding one.
    ///
    /// The numbers are those of the most recent such load that reported them
    /// in full; all zero (and `Placement::Unknown`) when none did. A total
    /// alone cannot be judged against a graphics card: `device_bytes` is the
    /// part that had to fit its VRAM, and `placement` says whether the rest
    /// was a deliberate spill to system RAM. Entries recorded before the
    /// split have a total and nothing else.
    Proven {
        total_bytes: u64,
        device_bytes: u64,
        placement: Placement,
    },
    /// Ran out of memory here, at this topology or a less demanding one.
    Refuted,
    /// The engine could not read the file at all. Topology-independent, so
    /// no smaller slot count or context will rescue it.
    Unsupported,
    /// Never tried, or only tried in ways that say nothing about this case.
    Unknown,
}

/// A run is *at least as demanding* as the target when it asked for as many
/// slots and as much context — so its success proves the target succeeds, and
/// its failure at a lighter setting proves the target fails.
fn at_least_as_demanding(run: &EngineRun, n_parallel: u32, per_slot_ctx: u32) -> bool {
    run.n_parallel >= n_parallel && run.per_slot_ctx >= per_slot_ctx
}

/// Consult a list of runs for a model, ignoring runs from a different
/// llama.cpp build or backend — the whole point is that those change the
/// memory calculus. Callers pass the runs, so the rules are testable without
/// touching the history file on disk.
pub(crate) fn verdict_in(
    runs: &[EngineRun],
    model: &str,
    file_bytes: u64,
    backend: &str,
    llama_version: &str,
    n_parallel: u32,
    per_slot_ctx: u32,
) -> HistoryVerdict {
    let relevant = runs.iter().filter(|run| {
        run.model == model
            && run.file_bytes == file_bytes
            && run.backend == backend
            && run.llama_version == llama_version
    });

    let mut proven: Option<HistoryVerdict> = None;
    let mut refuted = false;
    let mut unsupported = false;
    for run in relevant {
        // Topology-independent: if the engine could not read this file once,
        // it cannot read it at any slot count.
        if run.outcome == LoadOutcome::Unsupported {
            unsupported = true;
            continue;
        }
        match run.outcome {
            LoadOutcome::Ok if at_least_as_demanding(run, n_parallel, per_slot_ctx) => {
                proven = Some(proof_from(run, proven));
            }
            // It OOM'd asking for no more than we are about to ask for.
            LoadOutcome::OutOfMemory if !at_least_as_demanding(run, n_parallel, per_slot_ctx) => {
                refuted = true;
            }
            LoadOutcome::OutOfMemory
                if run.n_parallel == n_parallel && run.per_slot_ctx == per_slot_ctx =>
            {
                refuted = true;
            }
            _ => {}
        }
    }

    // "Cannot be read" is the only verdict a later success cannot overturn —
    // if it loaded afterwards, the engine changed, and entries are already
    // filtered to one llama.cpp build.
    if unsupported {
        return HistoryVerdict::Unsupported;
    }
    // Otherwise success outranks a stale failure: memory pressure varies, and
    // a load that worked is a fact about this machine that a previous OOM
    // under different conditions does not undo.
    match (proven, refuted) {
        (Some(proof), _) => proof,
        (None, true) => HistoryVerdict::Refuted,
        (None, false) => HistoryVerdict::Unknown,
    }
}

/// Fold one successful run into the proof gathered so far.
///
/// Runs are stored oldest first, and the newest one with a complete
/// allocation report wins: it is the best description of how this model sits
/// on this machine *now*. (A model that once loaded with layers on the CPU
/// and has since loaded entirely on the GPU should read as the latter.) A run
/// without numbers — a story-completion entry, or a load whose report could
/// not be parsed — still proves the model runs, but never displaces numbers
/// already found.
fn proof_from(run: &EngineRun, so_far: Option<HistoryVerdict>) -> HistoryVerdict {
    match run.measured.as_ref().filter(|m| m.complete) {
        Some(measured) => HistoryVerdict::Proven {
            total_bytes: measured.total_bytes(),
            device_bytes: measured.device_bytes,
            placement: measured.placement,
        },
        None => so_far.unwrap_or(HistoryVerdict::Proven {
            total_bytes: 0,
            device_bytes: 0,
            placement: Placement::Unknown,
        }),
    }
}

/// What the history says about *choosing* `model` for a launch.
///
/// Selection is a softer question than fit. [`verdict_in`] answers "will this
/// exact allocation succeed on the running engine?", so it rightly discards
/// entries from other llama.cpp builds. But a model that carried dialogue here
/// under last month's engine is still a model this player can trust — an
/// engine upgrade does not un-prove it. So for picking a model at story start:
///
/// * entries from the running build stay authoritative (a current refutation
///   beats any older success);
/// * with nothing decisive on the running build, an `Ok` from ANY build on
///   this backend still counts as Proven;
/// * condemnations never cross builds — a changed engine legitimately
///   un-condemns a model, and a wrong pick self-heals through engine-error
///   recovery, which records the refutation against the running build.
pub fn selection_verdict_for(
    model: &str,
    file_bytes: u64,
    backend: &str,
    n_parallel: u32,
    per_slot_ctx: u32,
) -> HistoryVerdict {
    selection_verdict_in(
        &load_runs(),
        model,
        file_bytes,
        backend,
        &effective_llama_version(),
        n_parallel,
        per_slot_ctx,
    )
}

/// What this machine has demonstrably held, and where it has demonstrably
/// broken — the calibration evidence for models never loaded here.
///
/// Only trustworthy entries count (the Qwen3.8 lesson): `capacity` comes from
/// `Ok` runs with a complete allocation report, `ceiling` from true-OOM runs
/// with one. `Failed` and `Unsupported` entries are excluded from ALL size
/// math — an engine that cannot read a file has said nothing about memory.
///
/// **Like is compared with like.** Where the GPU shares one pool with the
/// system (Apple Silicon), or there is no GPU, the figures are whole-load
/// totals. On a card with its own VRAM they are the *device* share of loads
/// that sat entirely on the card — a load that spilled to system RAM proves
/// nothing about how much the card holds, and its total (which includes the
/// RAM side) would make every dense model look like it fits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SizeBand {
    /// Largest measured figure the engine has successfully allocated here.
    pub demonstrated_capacity: Option<u64>,
    /// Smallest measured figure that has actually OOMed here.
    pub demonstrated_ceiling: Option<u64>,
    /// The figures are device (VRAM) bytes rather than whole-load totals.
    pub device_side: bool,
}

/// `dedicated` is [`crate::llm::hardware::BudgetKind::is_dedicated`] for the
/// budget the backend string came from.
pub fn size_band(backend: &str, dedicated: bool) -> SizeBand {
    size_band_in(&load_runs(), backend, dedicated)
}

/// What one run contributes to the band, or `None` when it says nothing
/// comparable.
fn band_bytes(run: &EngineRun, dedicated: bool) -> Option<u64> {
    let measured = run.measured.as_ref().filter(|m| m.complete)?;
    let total = measured.total_bytes();
    if total == 0 {
        return None;
    }
    if !dedicated {
        return Some(total);
    }
    let device_or_total = if measured.device_bytes > 0 {
        measured.device_bytes
    } else {
        total
    };
    match measured.placement {
        Placement::Full => Some(device_or_total),
        Placement::ExpertSpill | Placement::DenseSpill => None,
        // Recorded before placement was. A total within the card's budget
        // can only have been a full load; one beyond it was a spill the old
        // accounting could not see, and leaves the band.
        Placement::Unknown => (total <= run.budget_bytes).then_some(device_or_total),
    }
}

pub(crate) fn size_band_in(runs: &[EngineRun], backend: &str, dedicated: bool) -> SizeBand {
    let mut capacity: Option<u64> = None;
    let mut ceiling: Option<u64> = None;
    for run in runs.iter().filter(|run| run.backend == backend) {
        let Some(bytes) = band_bytes(run, dedicated) else {
            continue;
        };
        match run.outcome {
            LoadOutcome::Ok => capacity = Some(capacity.map_or(bytes, |c: u64| c.max(bytes))),
            LoadOutcome::OutOfMemory => {
                ceiling = Some(ceiling.map_or(bytes, |c: u64| c.min(bytes)))
            }
            // Says nothing about size.
            LoadOutcome::Failed | LoadOutcome::Unsupported => {}
        }
    }
    SizeBand {
        demonstrated_capacity: capacity,
        demonstrated_ceiling: ceiling,
        device_side: dedicated,
    }
}

/// Whether this model has ever carried a story to its END here.
///
/// Deliberately loose — any backend, any engine build, any topology. It is a
/// badge about the model's demonstrated usefulness ("a story finished on
/// this"), not a memory fact; the memory facts stay build- and
/// topology-scoped in the verdicts above.
pub fn has_completed_story(model: &str, file_bytes: u64) -> bool {
    load_runs()
        .iter()
        .any(|run| run.model == model && run.file_bytes == file_bytes && run.completed_story)
}

/// [`selection_verdict_for`] over a caller-supplied list (testable core).
pub(crate) fn selection_verdict_in(
    runs: &[EngineRun],
    model: &str,
    file_bytes: u64,
    backend: &str,
    current_build: &str,
    n_parallel: u32,
    per_slot_ctx: u32,
) -> HistoryVerdict {
    match verdict_in(
        runs,
        model,
        file_bytes,
        backend,
        current_build,
        n_parallel,
        per_slot_ctx,
    ) {
        HistoryVerdict::Unknown => {}
        decisive => return decisive,
    }

    let mut proven: Option<HistoryVerdict> = None;
    for run in runs.iter().filter(|run| {
        run.model == model
            && run.file_bytes == file_bytes
            && run.backend == backend
            && run.outcome == LoadOutcome::Ok
            && at_least_as_demanding(run, n_parallel, per_slot_ctx)
    }) {
        proven = Some(proof_from(run, proven));
    }
    proven.unwrap_or(HistoryVerdict::Unknown)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(outcome: LoadOutcome, n_parallel: u32, per_slot_ctx: u32, total: u64) -> EngineRun {
        EngineRun {
            model: "gemma-4-12b-it-Q8_0.gguf".into(),
            file_bytes: 12_670_000_000,
            backend: "apple_unified".into(),
            llama_version: "b10173".into(),
            n_parallel,
            per_slot_ctx,
            outcome,
            measured: Some(MeasuredFootprint {
                weights_bytes: total,
                complete: true,
                ..Default::default()
            }),
            budget_bytes: 51_000_000_000,
            at: 0,
            completed_story: false,
        }
    }

    /// A load on an 8 GB card (7.2 GiB usable), recorded with the split.
    fn card_run(placement: Placement, device: u64, host: u64) -> EngineRun {
        EngineRun {
            backend: "nvidia_dedicated".into(),
            budget_bytes: 7_730_000_000,
            measured: Some(MeasuredFootprint {
                weights_bytes: device + host,
                complete: true,
                device_bytes: device,
                host_bytes: host,
                placement,
                ..Default::default()
            }),
            ..run(LoadOutcome::Ok, 7, 8192, 0)
        }
    }

    // ── Device / host split ──────────────────────────────────────────────

    /// The live bug: a spilled load recorded as one 20 GB total raised the
    /// machine's "demonstrated capacity" to 20 GB, so every dense model up to
    /// that size was nudged toward "fits" on an 8 GB card.
    #[test]
    fn a_spilled_load_proves_nothing_about_the_card() {
        let runs = vec![
            card_run(Placement::Full, 5_000_000_000, 800_000_000),
            card_run(Placement::ExpertSpill, 6_300_000_000, 14_000_000_000),
            card_run(Placement::DenseSpill, 6_200_000_000, 15_000_000_000),
        ];
        let band = size_band_in(&runs, "nvidia_dedicated", true);
        assert!(band.device_side);
        // The full load's device share — not its total, and not the spills.
        assert_eq!(band.demonstrated_capacity, Some(5_000_000_000));
    }

    /// Entries written before the split carry a total and nothing else. One
    /// within the card's budget was a full load and stays; one beyond it can
    /// only have been a spill, and leaves the band.
    #[test]
    fn legacy_entries_beyond_the_cards_budget_leave_the_band() {
        let legacy = |total: u64| EngineRun {
            backend: "nvidia_dedicated".into(),
            budget_bytes: 7_730_000_000,
            ..run(LoadOutcome::Ok, 7, 8192, total)
        };
        let runs = vec![legacy(6_000_000_000), legacy(20_000_000_000)];
        let band = size_band_in(&runs, "nvidia_dedicated", true);
        assert_eq!(band.demonstrated_capacity, Some(6_000_000_000));
    }

    /// One pool has no "device share": a spilled load on unified memory still
    /// occupied all of it, so the whole total stands.
    #[test]
    fn a_single_pool_keeps_whole_load_totals() {
        let mut spilled = card_run(Placement::ExpertSpill, 6_000_000_000, 14_000_000_000);
        spilled.backend = "apple_unified".into();
        let band = size_band_in(&[spilled], "apple_unified", false);
        assert!(!band.device_side);
        assert_eq!(band.demonstrated_capacity, Some(20_000_000_000));
    }

    /// A proof carries the split of the load it came from, so a card can be
    /// judged on what it actually held.
    #[test]
    fn a_proof_carries_the_device_share_and_placement() {
        let runs = vec![card_run(Placement::ExpertSpill, 6_300_000_000, 14_000_000_000)];
        let verdict = verdict_in(
            &runs,
            "gemma-4-12b-it-Q8_0.gguf",
            12_670_000_000,
            "nvidia_dedicated",
            "b10173",
            7,
            8192,
        );
        assert_eq!(
            verdict,
            HistoryVerdict::Proven {
                total_bytes: 20_300_000_000,
                device_bytes: 6_300_000_000,
                placement: Placement::ExpertSpill,
            }
        );
    }

    /// The newest measured load describes the machine as it is now; a later
    /// entry without numbers (a story-completion mark) does not erase it.
    #[test]
    fn the_newest_measured_load_is_the_proof() {
        let completion = EngineRun {
            measured: None,
            completed_story: true,
            ..run(LoadOutcome::Ok, 7, 8192, 0)
        };
        let runs = vec![
            run(LoadOutcome::Ok, 7, 8192, 19_000_000_000),
            run(LoadOutcome::Ok, 7, 8192, 17_000_000_000),
            completion,
        ];
        assert!(matches!(
            verdict(&runs, 7, 8192),
            HistoryVerdict::Proven { total_bytes: 17_000_000_000, .. }
        ));
    }

    // ── Reading the file back ────────────────────────────────────────────

    /// Verbatim shape of an entry written before the split existed.
    const LEGACY_ENTRY: &str = r#"{
        "model": "gemma-4-E4B-it-UD-Q5_K_XL.gguf", "file_bytes": 6656154752,
        "backend": "apple_unified", "llama_version": "b11721",
        "n_parallel": 7, "per_slot_ctx": 8192, "outcome": "ok",
        "measured": {"weights_bytes": 6640000000, "kv_bytes": 1500000000,
                     "compute_bytes": 300000000, "output_bytes": 7000000, "complete": true},
        "budget_bytes": 51539607552, "at": 1760000000
    }"#;

    #[test]
    fn entries_from_before_the_split_still_load() {
        let runs = parse_runs(&format!("[{LEGACY_ENTRY}]"), "test");
        assert_eq!(runs.len(), 1);
        let measured = runs[0].measured.as_ref().unwrap();
        assert_eq!(measured.placement, Placement::Unknown);
        assert_eq!(measured.device_bytes, 0);
        assert!(!runs[0].completed_story);
    }

    /// One entry this build cannot read used to discard the whole file — and
    /// with it every proven model on the machine.
    #[test]
    fn one_unreadable_entry_does_not_cost_the_rest() {
        let unreadable = r#"{"model": "x.gguf", "outcome": "a_future_outcome"}"#;
        let runs = parse_runs(&format!("[{LEGACY_ENTRY}, {unreadable}, {LEGACY_ENTRY}]"), "test");
        assert_eq!(runs.len(), 2);
        assert!(parse_runs("not json", "test").is_empty());
    }

    /// The real `verdict_in` against the fixture identity `run()` builds.
    fn verdict(runs: &[EngineRun], n_parallel: u32, per_slot_ctx: u32) -> HistoryVerdict {
        verdict_in(
            runs,
            "gemma-4-12b-it-Q8_0.gguf",
            12_670_000_000,
            "apple_unified",
            "b10173",
            n_parallel,
            per_slot_ctx,
        )
    }

    /// The real `selection_verdict_in`, treating `current_build` as the
    /// running engine.
    fn selection(
        runs: &[EngineRun],
        current_build: &str,
        n_parallel: u32,
        per_slot_ctx: u32,
    ) -> HistoryVerdict {
        selection_verdict_in(
            runs,
            "gemma-4-12b-it-Q8_0.gguf",
            12_670_000_000,
            "apple_unified",
            current_build,
            n_parallel,
            per_slot_ctx,
        )
    }

    #[test]
    fn a_heavier_success_proves_a_lighter_configuration() {
        let runs = vec![run(LoadOutcome::Ok, 7, 8192, 17_000_000_000)];
        // Same topology, and anything less demanding than it.
        assert!(matches!(verdict(&runs, 7, 8192), HistoryVerdict::Proven { .. }));
        assert!(matches!(verdict(&runs, 4, 4096), HistoryVerdict::Proven { .. }));
    }

    #[test]
    fn a_lighter_success_says_nothing_about_a_heavier_configuration() {
        let runs = vec![run(LoadOutcome::Ok, 4, 4096, 9_000_000_000)];
        assert_eq!(verdict(&runs, 7, 8192), HistoryVerdict::Unknown);
    }

    /// The point of recording failures: an OOM at four slots means seven
    /// cannot be recommended, whatever the formula says.
    #[test]
    fn an_oom_refutes_every_heavier_configuration() {
        let runs = vec![run(LoadOutcome::OutOfMemory, 4, 4096, 0)];
        assert_eq!(verdict(&runs, 7, 8192), HistoryVerdict::Refuted);
        assert_eq!(verdict(&runs, 4, 4096), HistoryVerdict::Refuted);
    }

    #[test]
    fn an_oom_at_a_heavier_configuration_does_not_condemn_a_lighter_one() {
        let runs = vec![run(LoadOutcome::OutOfMemory, 7, 8192, 0)];
        assert_eq!(verdict(&runs, 4, 4096), HistoryVerdict::Unknown);
    }

    /// Memory pressure varies between launches, so one bad day must not
    /// permanently hide a model that has since been shown to work.
    #[test]
    fn a_later_success_outranks_an_earlier_oom() {
        let runs = vec![
            run(LoadOutcome::OutOfMemory, 7, 8192, 0),
            run(LoadOutcome::Ok, 7, 8192, 17_000_000_000),
        ];
        assert!(matches!(verdict(&runs, 7, 8192), HistoryVerdict::Proven { .. }));
    }

    #[test]
    fn history_is_bounded_and_keeps_the_newest() {
        let mut runs: Vec<EngineRun> = (0..MAX_RUNS + 10)
            .map(|i| {
                let mut r = run(LoadOutcome::Ok, 7, 8192, i as u64);
                r.at = i as u64;
                r
            })
            .collect();
        let overflow = runs.len().saturating_sub(MAX_RUNS);
        runs.drain(0..overflow);
        assert_eq!(runs.len(), MAX_RUNS);
        assert_eq!(runs[0].at, 10, "oldest entries are the ones dropped");
    }

    // ── Which engine a verdict belongs to ────────────────────────────────

    /// Verbatim from a real b10948 launch at `-lv 4`, which is how the app
    /// starts the server. This is the line that actually carries the build.
    const B10948_BANNER: &str = "0.21.516.117 I cmn  common_param: \
common_params_print_info: build 10948 (5f436dddb) with AppleClang 21.0.0.21000101 for Darwin arm64";

    /// Verbatim from a real b11721 launch (the 2026-10-18 bump), same shape.
    const B11721_BANNER: &str = "0.03.760.111 I cmn  common_param: \
common_params_print_info: build 11721 (ff5a23376) with AppleClang 21.0.0.21000101 for Darwin arm64";

    /// Verbatim from a real b12242 launch (the 2026-11-10 bump), same shape.
    const B12242_BANNER: &str = "0.03.516.684 I cmn  common_param: \
common_params_print_info: build 12242 (3b4d6ab3f) with AppleClang 21.0.0.21000101 for Darwin arm64";

    #[test]
    fn build_info_is_read_from_the_engines_own_output() {
        // Current spelling, normalised to the `bN` shape LLAMA_VERSION uses so
        // an observed build and the pinned fallback are comparable as keys.
        assert_eq!(parse_build_info(B10948_BANNER).as_deref(), Some("b10948"));
        assert_eq!(parse_build_info(B11721_BANNER).as_deref(), Some("b11721"));
        assert_eq!(parse_build_info(B12242_BANNER).as_deref(), Some("b12242"));

        // Older builds printed this instead; a user-supplied models/llama-server
        // may still be one of them.
        assert_eq!(
            parse_build_info("[21:12:36.089 stderr] build_info: b1394-fae3a2807").as_deref(),
            Some("b1394-fae3a2807")
        );

        assert_eq!(parse_build_info("srv llama_server: model loaded"), None);
        assert_eq!(parse_build_info("build_info:   "), None);
        // The semantic version on the `--version` line is not a build number.
        assert_eq!(parse_build_info("version: 0.4.0-dev (build 10948, commit 5f436dddb)"), None);
    }

    // NOTE: asserting that the banner actually reaches `RUNNING_BUILD` lives in
    // `the_running_build_outranks_the_pinned_constant` rather than here.
    // `RUNNING_BUILD` is process-global and cargo runs tests in parallel, so a
    // second test writing it would race the one that already owns it.

    /// The scenario that makes this matter: the app ships one build, the
    /// player runs another. `find_llama_server_binary` prefers a
    /// `models/llama-server` override, so this is not hypothetical — it is
    /// how this repo's own dev setup runs.
    #[test]
    fn a_recorded_verdict_belongs_to_the_engine_that_produced_it() {
        let unsupported_on_old = EngineRun {
            llama_version: "b10173".into(),
            outcome: LoadOutcome::Unsupported,
            ..run(LoadOutcome::Unsupported, 7, 8192, 0)
        };

        // Same engine: the verdict applies.
        let same = [&unsupported_on_old]
            .iter()
            .filter(|r| r.llama_version == "b10173")
            .count();
        assert_eq!(same, 1);

        // A newer engine — shipped by an update, or built by the player —
        // simply does not match, so the model is offered again rather than
        // being permanently condemned by an engine nobody is running.
        let newer = [&unsupported_on_old]
            .iter()
            .filter(|r| r.llama_version == "b1394-fae3a2807")
            .count();
        assert_eq!(newer, 0);
    }

    /// Only a fingerprint-verified OOM is a memory ceiling. A load that
    /// failed for unexplained reasons — a crash, a bad binary — teaches
    /// nothing about size, so it must never mark a model "won't fit".
    #[test]
    fn an_unexplained_failure_never_refutes() {
        let runs = vec![run(LoadOutcome::Failed, 4, 4096, 0)];
        assert_eq!(verdict(&runs, 7, 8192), HistoryVerdict::Unknown);
        assert_eq!(verdict(&runs, 4, 4096), HistoryVerdict::Unknown);
    }

    /// Nor does "the engine cannot read this file" say anything about size:
    /// it is its own verdict, not a refutation — the Qwen3.8 case, which
    /// fails on b10173 because it is too NEW, not too big.
    #[test]
    fn unsupported_is_its_own_verdict_not_a_size_limit() {
        let runs = vec![run(LoadOutcome::Unsupported, 7, 8192, 0)];
        assert_eq!(verdict(&runs, 4, 4096), HistoryVerdict::Unsupported);
        assert_ne!(verdict(&runs, 4, 4096), HistoryVerdict::Refuted);
    }

    /// The calibration band is built from trustworthy evidence only: real
    /// allocations that succeeded (capacity) or truly OOMed (ceiling).
    /// Failed/Unsupported entries — the Qwen3.8 class — never feed it, and
    /// an OOM without a complete allocation report proves nothing measurable.
    #[test]
    fn the_size_band_uses_only_measured_ok_and_oom_evidence() {
        let runs = vec![
            run(LoadOutcome::Ok, 7, 8192, 26_000_000_000),
            run(LoadOutcome::Ok, 4, 8192, 20_000_000_000),
            run(LoadOutcome::OutOfMemory, 7, 8192, 40_000_000_000),
            // A failure with numbers attached still is not memory evidence.
            run(LoadOutcome::Failed, 7, 8192, 99_000_000_000),
            run(LoadOutcome::Unsupported, 7, 8192, 1_000_000_000),
            // An OOM whose report never landed proves nothing measurable.
            EngineRun {
                measured: None,
                ..run(LoadOutcome::OutOfMemory, 7, 8192, 0)
            },
        ];
        let band = size_band_in(&runs, "apple_unified", false);
        assert_eq!(band.demonstrated_capacity, Some(26_000_000_000));
        assert_eq!(band.demonstrated_ceiling, Some(40_000_000_000));
        // A different backend's evidence does not transfer.
        let other = size_band_in(&runs, "nvidia_dedicated", true);
        assert_eq!(other.demonstrated_capacity, None);
        assert_eq!(other.demonstrated_ceiling, None);
    }

    // ── Selection: version-independent where that is safe ────────────────

    /// The screenshot bug's fix: a model that carried dialogue under an older
    /// engine build is still the player's proven model after an upgrade.
    #[test]
    fn an_ok_from_an_older_build_still_recommends_the_model() {
        let runs = vec![run(LoadOutcome::Ok, 7, 8192, 17_000_000_000)]; // b10173
        assert!(matches!(
            selection(&runs, "b1394-fae3a2807", 7, 8192),
            HistoryVerdict::Proven { .. }
        ));
    }

    /// But the running engine keeps the last word: a refutation recorded on
    /// the build actually in use beats any older success.
    #[test]
    fn a_current_build_refutation_beats_an_older_builds_success() {
        let runs = vec![
            run(LoadOutcome::Ok, 7, 8192, 17_000_000_000), // b10173
            EngineRun {
                llama_version: "b1394-fae3a2807".into(),
                ..run(LoadOutcome::OutOfMemory, 7, 8192, 0)
            },
        ];
        assert_eq!(
            selection(&runs, "b1394-fae3a2807", 7, 8192),
            HistoryVerdict::Refuted
        );
    }

    /// Condemnations never cross builds — the Qwen3.8 case: "too new for
    /// b10173" says nothing about the next engine, so selection offers the
    /// model again rather than mistaking an unsupported file for a size limit.
    #[test]
    fn selection_condemnations_never_cross_builds() {
        let runs = vec![run(LoadOutcome::Unsupported, 7, 8192, 0)]; // b10173
        assert_eq!(
            selection(&runs, "b1394-fae3a2807", 7, 8192),
            HistoryVerdict::Unknown
        );
    }

    /// Old-build successes still respect topology: proving four slots says
    /// nothing about seven.
    #[test]
    fn an_older_builds_success_still_respects_topology() {
        let runs = vec![run(LoadOutcome::Ok, 4, 4096, 9_000_000_000)]; // b10173
        assert_eq!(
            selection(&runs, "b1394-fae3a2807", 7, 8192),
            HistoryVerdict::Unknown
        );
    }

    /// Sole owner of the process-global `RUNNING_BUILD` — see the note by
    /// `build_info_is_read_from_the_engines_own_output`.
    #[test]
    fn the_running_build_outranks_the_pinned_constant() {
        // Before any server has started, the pinned value stands in.
        assert!(!effective_llama_version().is_empty());
        set_running_llama_version("b9999-deadbeef");
        assert_eq!(effective_llama_version(), "b9999-deadbeef");
        // Blank output never clobbers a known-good value.
        set_running_llama_version("   ");
        assert_eq!(effective_llama_version(), "b9999-deadbeef");

        // The end-to-end path that was broken until b10948: the real launch
        // banner must parse *and* land in the global. Matching only the old
        // `build_info:` spelling left this unset, so every recorded verdict was
        // attributed to the pinned constant instead of the engine that produced
        // it — including for a `models/llama-server` override, which is the
        // entire reason the field exists.
        let observed = parse_build_info(B10948_BANNER).expect("launch banner parses");
        set_running_llama_version(&observed);
        assert_eq!(effective_llama_version(), "b10948");
    }

    #[test]
    fn entries_round_trip_through_json() {
        let runs = vec![run(LoadOutcome::OutOfMemory, 7, 8192, 0)];
        let text = serde_json::to_string(&runs).unwrap();
        let parsed: Vec<EngineRun> = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed[0].outcome, LoadOutcome::OutOfMemory);
        assert_eq!(parsed[0].n_parallel, 7);
        assert!(text.contains("out_of_memory"), "outcome should be snake_case");
    }
}
