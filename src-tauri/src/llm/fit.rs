//! Will this model run on this machine?
//!
//! Turns a candidate model's size and attention geometry into a verdict
//! against the machine's [`MemoryBudget`], so the browser can rank downloads
//! and mark one as recommended instead of listing 23 quants and wishing the
//! player luck.
//!
//! The number that surprises people is the **KV cache**, because it scales
//! with the slot count, not just the model. The app runs `3 + K` slots (see
//! the slot contract), so a 12B at 8192 per-slot context reserves eight times
//! the KV a single-slot benchmark would suggest. Quoting weights alone is how
//! a model that "should fit" OOMs at load.

use super::gguf::WeightSplit;
use super::hardware::MemoryBudget;
use super::history::{HistoryVerdict, SizeBand};
use super::measure::Placement;

/// How much confidence the verdict deserves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FitBasis {
    /// A real load of this exact file was measured on reference hardware.
    Measured,
    /// An estimate, tightened by what other models have measurably done on
    /// this machine (see `history::SizeBand`).
    Calibrated,
    /// Derived from file size and GGUF geometry.
    Estimated,
    /// Neither the budget nor the geometry was available.
    Unknown,
}

/// Whether a candidate is expected to run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FitVerdict {
    Fits,
    /// Runs, with part of the model in system RAM instead of on the graphics
    /// card: a Mixture-of-Experts model whose attention fits the card while
    /// its expert tensors do not. Slower than `Fits`, and a different thing
    /// from a dense model that only partly fits — that one is `WontFit`,
    /// because its attention runs on the CPU. Only ever given on a card with
    /// its own VRAM.
    FitsSpill,
    /// Runs with a spill, but the spilled part needs most of the system RAM
    /// the machine can spare — little headroom for whatever else the player
    /// has open. Hidden like `Tight`, and never recommended.
    TightSpill,
    /// Expected to load with little headroom — plausible, not safe.
    Tight,
    WontFit,
    Unknown,
}

/// A fit estimate, with its parts kept separate so the UI can explain itself.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FitEstimate {
    pub verdict: FitVerdict,
    pub basis: FitBasis,
    pub weights_bytes: u64,
    pub kv_bytes: u64,
    pub overhead_bytes: u64,
    pub required_bytes: u64,
    pub budget_bytes: u64,
    /// Slot topology the estimate assumed, so UI copy can name it.
    pub n_parallel: u32,
    pub per_slot_ctx: u32,
    /// The part of `required_bytes` that has to fit `budget_bytes`. Equal to
    /// `required_bytes` wherever the split is unknown or there is one pool.
    #[serde(default)]
    pub device_bytes: u64,
    /// The part that sits in system RAM instead. Zero when unknown.
    #[serde(default)]
    pub host_bytes: u64,
    /// `host_bytes` as a share of the whole load, for a `FitsSpill` or
    /// `TightSpill` verdict whose split is known; zero otherwise.
    #[serde(default)]
    pub spill_fraction: f32,
    /// System RAM the spilled part may occupy (`MemoryBudget::host_usable_bytes`)
    /// on a card with its own VRAM; zero on one memory pool. What
    /// `host_bytes` is judged against.
    #[serde(default)]
    pub host_budget_bytes: u64,
    /// Whole layers the estimate expects llama.cpp's fitter to leave on the
    /// CPU (a dense spill). Zero for a full load or a pure expert spill.
    #[serde(default)]
    pub cpu_layers: u32,
    /// A `FitsSpill` that keeps most of the load on the graphics card
    /// ([`FitEstimate::is_light_spill`]). It plays fast, so the screens show
    /// it as fitting, without the "slower" of a heavier spill. Set by
    /// [`assess`]; false for every other verdict.
    #[serde(default)]
    pub light_spill: bool,
}

/// Up to this share of a load in system RAM ([`FitEstimate::spill_fraction`])
/// a spill is *light*: most of the model is still on the graphics card, and
/// it plays fast. A light spill is shown as fitting and recommended ahead of
/// a heavier one, whatever their widths.
///
/// A Mixture-of-Experts model reads only a few experts per generated token,
/// so tokens per second fall gently with the share off the card; prompt
/// processing reads every expert and falls faster.
///
/// The line is drawn between the four- and five-bit sizes of Gemma 4
/// 26B-A4B on a 16 GB card, measured on an RTX 5080 laptop at seven slots
/// with the MTP head (2026-12-30, `scripts/moebench` test L):
///
/// | bits | share, estimated | share, loaded | tokens/s | 1.4k prompt |
/// |---|---|---|---|---|
/// | 4 | 0.36 | 0.32 | 60 | 1.3 s |
/// | 5 | 0.46 | 0.43 | 45 | 1.9 s |
/// | 6 | 0.50 | 0.47 | 46 | 2.2 s |
///
/// Five and six bits still play (the 8 GB minimum runs at a third of
/// that), but a turn takes a third longer and every helper call waits on
/// the slower prompt, for a width whose gain over four bits is small. The
/// share compared is the *estimate's*, which runs about 0.04 above the
/// load's own on this card.
pub const LIGHT_SPILL_MAX_FRACTION: f32 = 0.40;

impl FitEstimate {
    /// Whether this is a spill that leaves most of the load on the card. A
    /// spill whose split is unknown reports a share of zero; that is not
    /// evidence of a light one.
    pub fn is_light_spill(&self) -> bool {
        self.verdict == FitVerdict::FitsSpill
            && self.spill_fraction > 0.0
            && self.spill_fraction <= LIGHT_SPILL_MAX_FRACTION
    }
}

/// A speculative-decoding (MTP) head that loads beside the model, split the
/// way llama.cpp's fitter places it: its layers on the card, its input
/// embedding in RAM. Gemma 4 26B-A4B's Q8_0 head measured 425 MiB on the
/// card and 272 MiB mapped in RAM; the draft context allocates no KV cache
/// of its own (its blocks are nextn layers).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DraftFit {
    pub device_bytes: u64,
    pub host_bytes: u64,
}

impl DraftFit {
    /// A head's footprint from its file size alone, in the proportions the
    /// one measured load showed (440 MiB file → 425 MiB on the card, 272 MiB
    /// mapped in RAM: the card's share is about the file, the embedding
    /// about five eighths of it). A head is small, so the error is smaller;
    /// a tensor-table read per candidate would cost more than it tells.
    pub fn from_file_bytes(file_bytes: u64) -> Self {
        DraftFit {
            device_bytes: file_bytes,
            host_bytes: file_bytes * 5 / 8,
        }
    }
}

/// Everything a verdict is worked out from.
pub struct FitInputs<'a> {
    /// Size of the model file(s).
    pub weights_bytes: u64,
    /// `None` when the geometry could not be read; see [`estimate_fit`].
    pub kv_bytes_per_slot: Option<u64>,
    pub per_slot_ctx: u32,
    pub n_parallel: u32,
    pub budget: &'a MemoryBudget,
    /// The model is a Mixture-of-Experts. Its expert tensors are what
    /// llama.cpp's fitter moves to system RAM, and what makes a load with
    /// layers on the CPU still usable (measured: 14.5 t/s on an 8 GB laptop
    /// card).
    pub moe: bool,
    /// Where the file's weights go on a card with its own VRAM — exact for a
    /// file on disk, estimated from the header for one that is not. `None`
    /// when neither could be read: everything is then assumed to want the
    /// card, and no spill is estimated.
    pub split: Option<WeightSplit>,
    /// The player pinned a GPU-layer count. llama.cpp then places exactly
    /// that many layers and its fitter does nothing, so no spill happens.
    pub layers_pinned: bool,
    /// Transformer blocks in the model (`block_count` in its header). What a
    /// dense spill is sized in: when even the part that cannot move fails to
    /// fit the card, the fitter moves whole layers to the CPU. `None` when
    /// the header was not read — then no dense spill is estimated.
    pub block_count: Option<u64>,
    /// The draft head that will load beside the model, when one pairs and
    /// speculation is on for this backend. Its bytes count on both sides.
    pub draft: Option<DraftFit>,
}

/// Fixed runtime cost: llama.cpp's compute and output buffers, the Metal/CUDA
/// context, and this app's own footprint. Deliberately generous — being
/// pessimistic costs a user one quant tier, while being optimistic costs them
/// a failed load after a 20 GB download.
const BASE_OVERHEAD_BYTES: u64 = 1_250 * 1024 * 1024;

/// Extra scratch proportional to model size (larger graphs, bigger buffers).
const WEIGHTS_OVERHEAD_FRACTION: f64 = 0.05;

/// Below this share of the budget a load is expected to succeed comfortably.
const FITS_CEILING: f64 = 0.85;

/// Bytes of KV cache for the whole slot pool.
///
/// Per-slot cost comes from [`crate::llm::gguf::GgufKvGeometry::kv_cache_bytes`],
/// which accounts for sliding-window layers; multiplying a single
/// bytes-per-token figure by the context would overstate an
/// interleaved-attention model by an order of magnitude.
pub fn kv_cache_bytes(per_slot_bytes: u64, n_parallel: u32) -> u64 {
    per_slot_bytes.saturating_mul(n_parallel as u64)
}

/// Estimate whether a model fits, from its file size and KV cost.
///
/// `kv_bytes_per_slot` of `None` means the geometry could not be read (a
/// truncated remote header, say); the KV term is then unknown and the verdict
/// is only allowed to be `WontFit` — if the weights alone already exceed the
/// budget, no KV figure could rescue it — or `Unknown`.
pub fn estimate_fit(
    weights_bytes: u64,
    kv_bytes_per_slot: Option<u64>,
    per_slot_ctx: u32,
    n_parallel: u32,
    budget: &MemoryBudget,
) -> FitEstimate {
    let overhead =
        BASE_OVERHEAD_BYTES + (weights_bytes as f64 * WEIGHTS_OVERHEAD_FRACTION) as u64;
    let kv = kv_bytes_per_slot
        .map(|per_slot| kv_cache_bytes(per_slot, n_parallel))
        .unwrap_or(0);
    let required = weights_bytes.saturating_add(kv).saturating_add(overhead);

    let verdict = if budget.usable_bytes == 0 {
        FitVerdict::Unknown
    } else if kv_bytes_per_slot.is_none() {
        // Weights plus overhead alone busting the budget is conclusive; short
        // of that, an unknown KV term could still tip it either way.
        if weights_bytes.saturating_add(overhead) > budget.usable_bytes {
            FitVerdict::WontFit
        } else {
            FitVerdict::Unknown
        }
    } else {
        band_verdict(required, budget.usable_bytes)
    };

    FitEstimate {
        verdict,
        basis: if verdict == FitVerdict::Unknown {
            FitBasis::Unknown
        } else {
            FitBasis::Estimated
        },
        weights_bytes,
        kv_bytes: kv,
        overhead_bytes: overhead,
        required_bytes: required,
        budget_bytes: budget.usable_bytes,
        n_parallel,
        per_slot_ctx,
        device_bytes: required,
        host_bytes: 0,
        spill_fraction: 0.0,
        host_budget_bytes: 0,
        cpu_layers: 0,
        light_spill: false,
    }
}

/// Fits / Tight / WontFit from how much of the budget `bytes` would take.
fn band_verdict(bytes: u64, usable_bytes: u64) -> FitVerdict {
    let ratio = bytes as f64 / usable_bytes as f64;
    if ratio <= FITS_CEILING {
        FitVerdict::Fits
    } else if ratio <= 1.0 {
        FitVerdict::Tight
    } else {
        FitVerdict::WontFit
    }
}

/// The estimate for loading the whole model onto the GPU.
///
/// On a card with its own VRAM, and when the file's split is known, only
/// the card's share is set against the budget: the input embeddings stay in
/// system RAM on every load (3.3 GiB of Gemma 4 E4B's 6.2), less the copy a
/// tied output head keeps on the card.
fn estimate_from(inputs: &FitInputs) -> FitEstimate {
    let mut estimate = estimate_fit(
        inputs.weights_bytes,
        inputs.kv_bytes_per_slot,
        inputs.per_slot_ctx,
        inputs.n_parallel,
        inputs.budget,
    );
    let budget = inputs.budget;
    let dedicated = budget.kind.is_dedicated();
    if dedicated {
        estimate.host_budget_bytes = budget.host_usable_bytes;
    }
    // Only where the formula reached a verdict from complete numbers.
    let complete = inputs.kv_bytes_per_slot.is_some() && estimate.verdict != FitVerdict::Unknown;
    if let Some(split) = inputs.split.filter(|_| dedicated && complete) {
        let host_only = split
            .host_input_bytes
            .saturating_sub(split.device_input_bytes);
        estimate.device_bytes = estimate.required_bytes.saturating_sub(host_only);
        estimate.host_bytes = split.host_input_bytes;
    }
    // The draft head loads beside the model on every full load: its layers
    // on the card, its input embedding in RAM.
    if let Some(draft) = inputs.draft.filter(|_| complete) {
        estimate.required_bytes += draft.device_bytes + draft.host_bytes;
        estimate.device_bytes += draft.device_bytes;
        estimate.host_bytes += draft.host_bytes;
        if !dedicated {
            // One pool: everything counts against it.
            estimate.device_bytes = estimate.required_bytes;
            estimate.host_bytes = 0;
        }
    }
    if complete && (inputs.split.is_some() || inputs.draft.is_some()) {
        let judged = if dedicated {
            estimate.device_bytes
        } else {
            estimate.required_bytes
        };
        estimate.verdict = band_verdict(judged, budget.usable_bytes);
    }
    estimate
}

/// Graph scratch on the card for a spilled load. Measured at 497 MiB (CUDA)
/// and 515 MiB (Metal) on Gemma 4 26B-A4B at batch 512; padded a fifth.
const SPILL_COMPUTE_BYTES: u64 = 600 * 1024 * 1024;

/// Device memory llama.cpp's fitter insists on leaving free. Its own
/// default, not ours — which is why the spill rule uses it instead of
/// [`FITS_CEILING`].
const FITTER_MARGIN_BYTES: u64 = 1024 * 1024 * 1024;

/// llama-server's own resident memory beside the tensors it maps: the
/// process, its tokenizer, batch buffers. About a GiB on the measured loads.
/// Added to the host share before it is judged against the RAM budget.
pub const SPILL_SERVER_OVERHEAD_BYTES: u64 = 1024 * 1024 * 1024;

/// Up to this share of `MemoryBudget::host_usable_bytes` a spilled load is
/// `FitsSpill`; up to [`SPILL_TIGHT_SHARE`] it is `TightSpill`; beyond that
/// `WontFit`. Pinned by `calibration_min_spec_gradient` against the 2080
/// laptop's recorded loads: 3-bit comfortable, 4-bit tight, 5 and 6 bits
/// out — the in-app run of 2026-11-17.
const SPILL_COMFORTABLE_SHARE: f64 = 0.60;
const SPILL_TIGHT_SHARE: f64 = 0.85;

/// Beyond this share of layers on the CPU the load is no longer "a MoE with
/// its experts in RAM" but a model mostly running on the CPU; no spill is
/// offered and the whole-model verdict stands.
const MAX_CPU_LAYER_SHARE: f64 = 0.25;

/// FitsSpill / TightSpill / WontFit from how much of the RAM budget the
/// spilled part would take. No RAM budget (one pool, or RAM that could not
/// be read) is RAM that cannot be promised.
pub(crate) fn spill_verdict(need_bytes: u64, host_usable_bytes: u64) -> FitVerdict {
    if host_usable_bytes == 0 {
        return FitVerdict::WontFit;
    }
    let share = need_bytes as f64 / host_usable_bytes as f64;
    if share <= SPILL_COMFORTABLE_SHARE {
        FitVerdict::FitsSpill
    } else if share <= SPILL_TIGHT_SHARE {
        FitVerdict::TightSpill
    } else {
        FitVerdict::WontFit
    }
}

/// The estimate for running a Mixture-of-Experts model with its experts in
/// system RAM, or `None` when that is not what would happen.
///
/// What llama.cpp's fitter does when the whole model does not fit, in the
/// order it tries them:
///
/// 1. keep every layer's attention and dense weights on the card and move
///    expert tensors to RAM until the rest fits — so the card must hold the
///    part that cannot move:
///
///    ```text
///    dense weights + the output head's copy of the embedding
///      + KV cache (f16) + compute scratch + the draft head's layers
///      ≤  usable VRAM − 1 GiB
///    ```
///
/// 2. when even that does not fit, move whole layers to the CPU (a *dense*
///    spill) — what an 8 GB card does at the app's 7 × 8192 topology, where
///    the f16 KV cache alone is 3.1 GiB. Modelled as whole layers of
///    `(dense + KV) / block_count` each, up to [`MAX_CPU_LAYER_SHARE`].
///
/// Whatever room the card has left takes experts back. The host side —
/// input embeddings, the experts that overflowed, the moved layers, the
/// draft head's embedding — plus [`SPILL_SERVER_OVERHEAD_BYTES`] is then
/// judged against the RAM budget by [`spill_verdict`]. The result carries
/// the split for all three verdicts, so a refusal can say how much RAM it
/// was short by.
///
/// The KV cache is counted at f16 because that is what the launcher passes.
/// (A q8_0 cache measured +25 % on the 2080 and keeps every layer on the
/// card; the launch rule is deferred.)
///
/// Never for a dense model (no experts to move), on one memory pool (nowhere
/// to move them), or with a pinned layer count (the fitter is off).
fn spill_estimate(inputs: &FitInputs) -> Option<FitEstimate> {
    let budget = inputs.budget;
    if !budget.kind.is_dedicated() || inputs.layers_pinned {
        return None;
    }
    let split = inputs.split.filter(|split| split.expert_bytes > 0)?;
    let kv = kv_cache_bytes(inputs.kv_bytes_per_slot?, inputs.n_parallel);
    let draft_device = inputs.draft.map(|d| d.device_bytes).unwrap_or(0);
    let draft_host = inputs.draft.map(|d| d.host_bytes).unwrap_or(0);

    let dense = inputs
        .weights_bytes
        .saturating_sub(split.expert_bytes)
        .saturating_sub(split.host_input_bytes);
    let mut floor = dense + split.device_input_bytes + kv + SPILL_COMPUTE_BYTES + draft_device;
    let bar = budget.usable_bytes.checked_sub(FITTER_MARGIN_BYTES)?;

    // Dense spill: whole layers to the CPU until the floor fits.
    let mut cpu_layers = 0u32;
    let mut moved = 0u64;
    if floor > bar {
        let blocks = inputs.block_count.filter(|blocks| *blocks > 0)?;
        let per_layer = (dense + kv) / blocks;
        if per_layer == 0 {
            return None;
        }
        let needed = (floor - bar).div_ceil(per_layer);
        if needed as f64 > blocks as f64 * MAX_CPU_LAYER_SHARE {
            return None;
        }
        cpu_layers = needed as u32;
        moved = needed * per_layer;
        floor -= moved;
    }
    // The fitter fills what is left of the card with experts, front to back.
    let on_card = split.expert_bytes.min(bar - floor);
    let overflow = split.expert_bytes - on_card;
    if overflow == 0 && cpu_layers == 0 {
        // Nothing would spill; the whole-model verdict stands.
        return None;
    }

    let device = floor + on_card;
    let host = split.host_input_bytes + overflow + moved + draft_host;
    let verdict = spill_verdict(host + SPILL_SERVER_OVERHEAD_BYTES, budget.host_usable_bytes);
    Some(FitEstimate {
        verdict,
        basis: FitBasis::Estimated,
        weights_bytes: inputs.weights_bytes,
        kv_bytes: kv,
        overhead_bytes: SPILL_COMPUTE_BYTES,
        required_bytes: device + host,
        budget_bytes: budget.usable_bytes,
        n_parallel: inputs.n_parallel,
        per_slot_ctx: inputs.per_slot_ctx,
        device_bytes: device,
        host_bytes: host,
        spill_fraction: host as f32 / (device + host) as f32,
        host_budget_bytes: budget.host_usable_bytes,
        cpu_layers,
        light_spill: false,
    })
}

/// The verdict for a model: this machine's own history first, the formula
/// only where the history is silent.
///
/// The order matters. A model that has **loaded here** is proof, and its
/// measured footprint replaces the estimate. A model that has **run out of
/// memory here** is proof of the opposite, and no arithmetic should be allowed
/// to talk us back into recommending it. Only a model never tried gets an
/// estimate, tightened by what other models have measurably done here
/// (`band`) — and, where the whole model does not comfortably fit a graphics
/// card, the estimate for running it with its experts in system RAM
/// ([`spill_estimate`]).
pub fn assess(inputs: &FitInputs, history: HistoryVerdict, band: &SizeBand) -> FitEstimate {
    let mut estimate = assess_placement(inputs, history, band);
    estimate.light_spill = estimate.is_light_spill();
    estimate
}

fn assess_placement(inputs: &FitInputs, history: HistoryVerdict, band: &SizeBand) -> FitEstimate {
    match history {
        // Measured totals of zero come from runs that succeeded before the
        // allocation report could be parsed; they still prove it loads.
        HistoryVerdict::Proven {
            total_bytes,
            device_bytes,
            placement,
        } if total_bytes > 0 => fit_from_measurement(inputs, total_bytes, device_bytes, placement),
        HistoryVerdict::Proven { .. } => {
            let mut estimate = estimate_from(inputs);
            estimate.verdict = FitVerdict::Fits;
            estimate.basis = FitBasis::Measured;
            estimate
        }
        // Refused for memory, or unreadable by this engine. Either way it
        // will not run here, and the browser explains which it was.
        HistoryVerdict::Refuted | HistoryVerdict::Unsupported => {
            let mut estimate = estimate_from(inputs);
            estimate.verdict = FitVerdict::WontFit;
            estimate.basis = FitBasis::Measured;
            estimate
        }
        HistoryVerdict::Unknown => {
            let whole = refine_with_band(estimate_from(inputs), band);
            if whole.verdict == FitVerdict::Fits {
                return whole;
            }
            match spill_estimate(inputs) {
                // A spill that RAM cannot hold does not make a model that
                // might still squeeze onto the card any less likely to.
                Some(spill) if spill.verdict == FitVerdict::WontFit
                    && whole.verdict != FitVerdict::WontFit => whole,
                Some(spill) => spill,
                None => whole,
            }
        }
    }
}

/// Tighten an ESTIMATED verdict with what this machine has demonstrably done.
///
/// The estimator's overhead term is a deliberately pessimistic constant; the
/// history holds real allocations. A never-run model whose estimated
/// requirement is no more than the largest total the engine has actually
/// held here gets one step of benefit (Tight → Fits, WontFit → Tight — one
/// step, because ambient memory pressure varies between launches). One whose
/// requirement meets a total that has actually OOMed here is refused
/// outright. Measured verdicts are already better evidence and pass through
/// untouched; the band itself never contains Failed/Unsupported entries
/// (`history::size_band` — an unreadable file says nothing about memory).
///
/// Device bytes are compared with device bytes and whole loads with whole
/// loads: on a card with its own VRAM the band holds what the *card* has
/// held, so the estimate's device share is what is set against it.
pub fn refine_with_band(mut estimate: FitEstimate, band: &SizeBand) -> FitEstimate {
    if estimate.basis != FitBasis::Estimated
        || matches!(estimate.verdict, FitVerdict::FitsSpill | FitVerdict::TightSpill)
    {
        return estimate;
    }
    let comparable = if band.device_side {
        estimate.device_bytes
    } else {
        estimate.required_bytes
    };
    if let Some(ceiling) = band.demonstrated_ceiling {
        if comparable >= ceiling {
            estimate.verdict = FitVerdict::WontFit;
            estimate.basis = FitBasis::Calibrated;
            return estimate;
        }
    }
    if let Some(capacity) = band.demonstrated_capacity {
        if comparable <= capacity {
            estimate.verdict = match estimate.verdict {
                FitVerdict::Tight => FitVerdict::Fits,
                FitVerdict::WontFit => FitVerdict::Tight,
                other => other,
            };
            estimate.basis = FitBasis::Calibrated;
        }
    }
    estimate
}

/// Build a verdict from a real measured footprint, bypassing the estimator.
///
/// A number from an actual load beats any formula, so a measured entry keeps
/// its own `required_bytes` and is labelled [`FitBasis::Measured`] in the UI.
///
/// With one memory pool the whole load is set against the budget. On a card
/// with its own VRAM the load's *placement* decides:
///
/// * **Full** — the device share is what the card held; judge that.
/// * **Expert spill** — it ran with its experts in RAM: `FitsSpill`, or
///   `TightSpill` when the measured host share takes most of the RAM
///   budget ([`spill_verdict`]). Never `WontFit`: it loaded.
/// * **Dense spill** — layers ran on the CPU. For a Mixture-of-Experts model
///   that is judged like an expert spill (most of its weights were headed
///   for RAM anyway); for a dense model it is `WontFit`, however cleanly it
///   loaded.
/// * **Unknown** (an entry from before placement was recorded, or a log
///   without the lines) — judged on its whole total, as it always was. One
///   that exceeds the card can only have spilled, and is treated as a dense
///   spill.
///
/// A pinned layer count turns llama.cpp's fitter off, so a spill measured
/// without the pin says nothing about a load with it.
pub fn fit_from_measurement(
    inputs: &FitInputs,
    measured_total_bytes: u64,
    measured_device_bytes: u64,
    placement: Placement,
) -> FitEstimate {
    let usable = inputs.budget.usable_bytes;
    let dedicated = inputs.budget.kind.is_dedicated();
    let may_spill = !inputs.layers_pinned;

    // The split is only meaningful when the load recorded one.
    let (device, host) = if measured_device_bytes > 0 {
        (
            measured_device_bytes,
            measured_total_bytes.saturating_sub(measured_device_bytes),
        )
    } else {
        (measured_total_bytes, 0)
    };
    let moe = inputs.moe || inputs.split.is_some_and(|split| split.expert_bytes > 0);
    let host_usable = inputs.budget.host_usable_bytes;
    let spilled = |runs_acceptably: bool| {
        if runs_acceptably && may_spill {
            match spill_verdict(host + SPILL_SERVER_OVERHEAD_BYTES, host_usable) {
                // The RAM budget is a reserve rule; the load itself is a
                // fact. Over the line it reads tight, not impossible.
                FitVerdict::WontFit => FitVerdict::TightSpill,
                verdict => verdict,
            }
        } else {
            FitVerdict::WontFit
        }
    };

    let verdict = if usable == 0 {
        FitVerdict::Unknown
    } else if !dedicated {
        band_verdict(measured_total_bytes, usable)
    } else {
        match placement {
            Placement::Full => band_verdict(device, usable),
            Placement::ExpertSpill => spilled(true),
            Placement::DenseSpill => spilled(moe),
            Placement::Unknown if measured_total_bytes <= usable => {
                band_verdict(measured_total_bytes, usable)
            }
            Placement::Unknown => spilled(moe),
        }
    };

    // What had to fit the budget: the card's share of a full load, otherwise
    // the whole thing.
    let on_budget = dedicated && placement != Placement::Unknown;
    FitEstimate {
        verdict,
        basis: if verdict == FitVerdict::Unknown {
            FitBasis::Unknown
        } else {
            FitBasis::Measured
        },
        weights_bytes: inputs.weights_bytes,
        kv_bytes: measured_total_bytes.saturating_sub(inputs.weights_bytes),
        overhead_bytes: 0,
        required_bytes: measured_total_bytes,
        budget_bytes: usable,
        n_parallel: inputs.n_parallel,
        per_slot_ctx: inputs.per_slot_ctx,
        device_bytes: if on_budget { device } else { measured_total_bytes },
        host_bytes: if on_budget { host } else { 0 },
        spill_fraction: if on_budget
            && matches!(verdict, FitVerdict::FitsSpill | FitVerdict::TightSpill)
            && measured_total_bytes > 0
        {
            host as f32 / measured_total_bytes as f32
        } else {
            0.0
        },
        host_budget_bytes: if dedicated { host_usable } else { 0 },
        cpu_layers: 0,
        light_spill: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::hardware::BudgetKind;

    const GB: u64 = 1024 * 1024 * 1024;

    fn budget(usable_gb: f64) -> MemoryBudget {
        let usable = (usable_gb * GB as f64) as u64;
        MemoryBudget::single_pool(BudgetKind::AppleUnified, usable * 4 / 3, usable, "test".into())
    }

    /// Gemma 4 12B at 8192 per-slot context, as llama-server reports it:
    /// 608 MiB per slot (128 MiB across 8 full-attention layers + 480 MiB
    /// across 40 window-capped ones).
    const GEMMA_12B_KV_PER_SLOT: u64 = 608 * 1024 * 1024;

    #[test]
    fn kv_scales_with_the_whole_slot_pool() {
        let seven_slots = kv_cache_bytes(GEMMA_12B_KV_PER_SLOT, 7);
        assert_eq!(seven_slots, GEMMA_12B_KV_PER_SLOT * 7);
        // 4.16 GiB across the pool — matching llama.cpp's own allocation.
        assert_eq!(seven_slots, (896 + 3360) * 1024 * 1024);
    }

    /// The scenario the whole scalability effort started from: Gemma 4 12B
    /// Q8_0 (12.67 GB) on a 24 GB Mac, whose GPU may wire down ~67% ⇒ 16.1 GB.
    /// One slot is already snug; the seven a story actually opens push it over.
    /// Slot count, not file size, is what decides it.
    #[test]
    fn a_model_that_fits_alone_can_fail_at_full_slot_count() {
        let weights = 12_670_000_000;
        let mac_24gb = budget(24.0 * 0.67);
        let single = estimate_fit(weights, Some(GEMMA_12B_KV_PER_SLOT), 8192, 1, &mac_24gb);
        let full = estimate_fit(weights, Some(GEMMA_12B_KV_PER_SLOT), 8192, 7, &mac_24gb);
        assert_eq!(single.verdict, FitVerdict::Tight);
        assert_eq!(full.verdict, FitVerdict::WontFit);
        // The KV term alone is the difference between the two.
        assert_eq!(full.kv_bytes - single.kv_bytes, GEMMA_12B_KV_PER_SLOT * 6);
    }

    #[test]
    fn verdict_bands_follow_the_budget_ratio() {
        // Weights only, no KV term, on a budget sized to land in each band.
        let weights = 10 * GB;
        let overhead = BASE_OVERHEAD_BYTES + (weights as f64 * WEIGHTS_OVERHEAD_FRACTION) as u64;
        let required = weights + overhead;

        let comfortable = (required as f64 / 0.5) as u64;
        let snug = (required as f64 / 0.95) as u64;
        let short = (required as f64 / 1.5) as u64;

        let at = |usable: u64| {
            estimate_fit(
                weights,
                Some(0),
                8192,
                7,
                &MemoryBudget::single_pool(BudgetKind::Unknown, usable, usable, "test".into()),
            )
            .verdict
        };
        assert_eq!(at(comfortable), FitVerdict::Fits);
        assert_eq!(at(snug), FitVerdict::Tight);
        assert_eq!(at(short), FitVerdict::WontFit);
    }

    #[test]
    fn an_unknown_budget_yields_an_unknown_verdict() {
        let unknown = MemoryBudget::unknown();
        let estimate = estimate_fit(8 * GB, Some(GEMMA_12B_KV_PER_SLOT), 8192, 7, &unknown);
        assert_eq!(estimate.verdict, FitVerdict::Unknown);
        assert_eq!(estimate.basis, FitBasis::Unknown);
    }

    /// Missing geometry must not silently read as "fits" — but weights that
    /// already blow the budget are conclusive without it.
    #[test]
    fn missing_geometry_stays_unknown_unless_the_weights_alone_are_too_big() {
        assert_eq!(
            estimate_fit(8 * GB, None, 8192, 7, &budget(24.0)).verdict,
            FitVerdict::Unknown
        );
        assert_eq!(
            estimate_fit(40 * GB, None, 8192, 7, &budget(24.0)).verdict,
            FitVerdict::WontFit
        );
    }

    // ── History overrules the formula ────────────────────────────────────

    /// A 12 GB model at the app's topology — the inputs most tests share.
    fn inputs(budget: &MemoryBudget) -> FitInputs<'_> {
        FitInputs {
            weights_bytes: 12 * GB,
            kv_bytes_per_slot: Some(GEMMA_12B_KV_PER_SLOT),
            per_slot_ctx: 8192,
            n_parallel: 7,
            budget,
            moe: false,
            split: None,
            layers_pinned: false,
            block_count: None,
            draft: None,
        }
    }

    const NO_BAND: SizeBand = SizeBand {
        demonstrated_capacity: None,
        demonstrated_ceiling: None,
        device_side: false,
    };

    /// A load recorded before the device/host split: a total and nothing else.
    fn proven(total_bytes: u64) -> HistoryVerdict {
        HistoryVerdict::Proven {
            total_bytes,
            device_bytes: 0,
            placement: Placement::Unknown,
        }
    }

    /// A model this machine has already run must not be talked out of by an
    /// estimate — being pessimistic is fine until it contradicts a fact.
    #[test]
    fn a_proven_model_fits_even_when_the_estimate_says_otherwise() {
        let tight = budget(17.5);
        let estimated =
            estimate_fit(12 * GB, Some(GEMMA_12B_KV_PER_SLOT), 8192, 7, &tight);
        assert_eq!(estimated.verdict, FitVerdict::WontFit);

        let proven = assess(&inputs(&tight), proven(14 * GB), &NO_BAND);
        assert_eq!(proven.verdict, FitVerdict::Fits);
        assert_eq!(proven.basis, FitBasis::Measured);
        assert_eq!(proven.required_bytes, 14 * GB);
    }

    /// And the converse, which is the whole reason failures are recorded: an
    /// OOM here is a ceiling no formula may argue past.
    #[test]
    fn a_refuted_model_never_fits_however_good_the_estimate_looks() {
        let roomy = budget(64.0);
        assert_eq!(
            estimate_fit(12 * GB, Some(GEMMA_12B_KV_PER_SLOT), 8192, 7, &roomy).verdict,
            FitVerdict::Fits
        );

        let refuted = assess(&inputs(&roomy), HistoryVerdict::Refuted, &NO_BAND);
        assert_eq!(refuted.verdict, FitVerdict::WontFit);
        assert_eq!(refuted.basis, FitBasis::Measured);
    }

    /// A success recorded before the allocation report could be parsed still
    /// proves the model loads, even though it carries no total.
    #[test]
    fn a_proven_run_without_numbers_still_counts_as_fitting() {
        let verdict = assess(&inputs(&budget(17.5)), proven(0), &NO_BAND);
        assert_eq!(verdict.verdict, FitVerdict::Fits);
        assert_eq!(verdict.basis, FitBasis::Measured);
    }

    #[test]
    fn an_unknown_history_leaves_the_estimate_alone() {
        let tight = budget(17.5);
        let plain = estimate_fit(12 * GB, Some(GEMMA_12B_KV_PER_SLOT), 8192, 7, &tight);
        let with_history = assess(&inputs(&tight), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(with_history.verdict, plain.verdict);
        assert_eq!(with_history.basis, FitBasis::Estimated);
    }

    /// The estimator is deliberately pessimistic, so a real load can come in
    /// under it. Where we have measured a model, that number decides.
    #[test]
    fn a_measurement_outranks_the_estimate() {
        let weights = 12 * GB;
        // Sized so the estimate lands just over the line and the measurement
        // comfortably under it — the case where guessing costs a usable model.
        let tight_budget = budget(17.5);
        let measured =
            fit_from_measurement(&inputs(&tight_budget), 14 * GB, 0, Placement::Unknown);
        let estimated =
            estimate_fit(weights, Some(GEMMA_12B_KV_PER_SLOT), 8192, 7, &tight_budget);
        assert_eq!(measured.verdict, FitVerdict::Fits);
        assert_eq!(measured.basis, FitBasis::Measured);
        assert_eq!(estimated.verdict, FitVerdict::WontFit);
        assert_eq!(estimated.basis, FitBasis::Estimated);
    }

    // ── Calibration band ────────────────────────────────────────────────

    fn band(capacity_gb: Option<u64>, ceiling_gb: Option<u64>) -> SizeBand {
        SizeBand {
            demonstrated_capacity: capacity_gb.map(|g| g * GB),
            demonstrated_ceiling: ceiling_gb.map(|g| g * GB),
            device_side: false,
        }
    }

    /// A never-run model asking for less than the machine has actually held
    /// gets one step of benefit — the pessimistic overhead constant is what
    /// the band exists to correct.
    #[test]
    fn demonstrated_capacity_upgrades_an_estimate_one_step() {
        let tight_budget = budget(17.5);
        let estimate =
            estimate_fit(12 * GB, Some(GEMMA_12B_KV_PER_SLOT), 8192, 7, &tight_budget);
        assert_eq!(estimate.verdict, FitVerdict::WontFit);
        let refined = refine_with_band(estimate, &band(Some(30), None));
        // One step only: WontFit becomes Tight, never a clean Fits.
        assert_eq!(refined.verdict, FitVerdict::Tight);
        assert_eq!(refined.basis, FitBasis::Calibrated);
    }

    /// A requirement at or past a total that has actually OOMed here is
    /// refused outright, whatever the formula thought.
    #[test]
    fn a_demonstrated_ceiling_overrules_an_optimistic_estimate() {
        let roomy_budget = budget(64.0);
        let estimate =
            estimate_fit(20 * GB, Some(GEMMA_12B_KV_PER_SLOT), 8192, 7, &roomy_budget);
        assert_eq!(estimate.verdict, FitVerdict::Fits);
        let refined = refine_with_band(estimate.clone(), &band(None, Some(21)));
        assert_eq!(refined.verdict, FitVerdict::WontFit);
        assert_eq!(refined.basis, FitBasis::Calibrated);
    }

    /// Measured verdicts are stronger evidence than the band and pass
    /// through untouched.
    #[test]
    fn the_band_never_touches_a_measured_verdict() {
        let tight_budget = budget(17.5);
        let measured =
            fit_from_measurement(&inputs(&tight_budget), 14 * GB, 0, Placement::Unknown);
        let refined = refine_with_band(measured.clone(), &band(None, Some(10)));
        assert_eq!(refined.verdict, measured.verdict);
        assert_eq!(refined.basis, FitBasis::Measured);
    }

    // ── A card with its own VRAM: placement decides ──────────────────────

    const MIB: u64 = 1024 * 1024;

    /// An 8 GB card (90 % usable) beside a round 32 GiB of RAM (23 usable).
    fn card_8gb() -> MemoryBudget {
        MemoryBudget::dedicated(BudgetKind::NvidiaDedicated, 8 * GB, 32 * GB, "test".into())
    }

    /// The 2080 Super laptop as `hardware::memory_budget` reports it: 8 GB
    /// card, 31.7 GiB of RAM Windows can see (22.7 usable).
    fn laptop_2080() -> MemoryBudget {
        MemoryBudget::dedicated(
            BudgetKind::NvidiaDedicated,
            8 * GB,
            (31.7 * GB as f64) as u64,
            "test".into(),
        )
    }

    /// Gemma 4 26B-A4B UD-Q4_K_M at 7 slots × 8192: its real file size, KV
    /// cost (1120 + 2100 MiB over 7 slots, f16) and tensor-table split. No
    /// draft head — the measurements it is checked against ran without one.
    fn moe_26b(budget: &MemoryBudget) -> FitInputs<'_> {
        FitInputs {
            weights_bytes: 16_947_541_728,
            kv_bytes_per_slot: Some(460 * MIB),
            moe: true,
            split: Some(WeightSplit {
                expert_bytes: 13_688 * MIB,
                host_input_bytes: 748 * MIB,
                device_input_bytes: 748 * MIB,
            }),
            block_count: Some(31),
            ..inputs(budget)
        }
    }

    /// Gemma 4 26B-A4B's Q8_0 MTP head as the 2080 loaded it: 425 MiB of
    /// layers on the card, a 272 MiB input embedding mapped in RAM.
    const MTP_HEAD: DraftFit = DraftFit {
        device_bytes: 425 * MIB,
        host_bytes: 272 * MIB,
    };

    /// Any quant of the 26B-A4B ladder, from its file size: the dynamic
    /// quants keep their non-expert tensors at Q8_0 (≈ 1 720 MiB) and the
    /// tied 748 MiB embedding, so the experts are what is left — the same
    /// rule `GgufKvGeometry::estimated_split` applies. With the MTP head,
    /// as the app launches it on CUDA.
    fn moe_26b_at(file_mib: u64, budget: &MemoryBudget) -> FitInputs<'_> {
        FitInputs {
            weights_bytes: file_mib * MIB,
            split: Some(WeightSplit {
                expert_bytes: (file_mib - 1_720 - 748) * MIB,
                host_input_bytes: 748 * MIB,
                device_input_bytes: 748 * MIB,
            }),
            draft: Some(MTP_HEAD),
            ..moe_26b(budget)
        }
    }

    /// File sizes from the published ladder (`unsloth/gemma-4-26B-A4B-it-GGUF`).
    const Q3_K_M_MIB: u64 = 12_134;
    const Q3_K_XL_MIB: u64 = 12_308;
    const Q4_K_S_MIB: u64 = 15_729;
    const Q5_K_M_MIB: u64 = 20_173;
    const Q6_K_MIB: u64 = 22_098;

    fn card(vram_gb: u64, ram_gb: u64) -> MemoryBudget {
        MemoryBudget::dedicated(
            BudgetKind::NvidiaDedicated,
            vram_gb * GB,
            ram_gb * GB,
            "test".into(),
        )
    }

    // ── Estimating a spill for a model never loaded here ─────────────────

    /// The case the whole effort is for: an 8 GB card and 32 GB of RAM, and
    /// a model that has never been loaded. The estimate has to describe the
    /// load llama.cpp actually makes at f16 — 5.8 GiB on the card, 14.2 GiB
    /// in RAM (the measured dense spill) — before 17 GB are downloaded. On
    /// 23 GiB of usable RAM that host share is a *tight* spill: it runs, and
    /// the 2080 field run says the machine is full doing it.
    #[test]
    fn a_moe_model_is_estimated_to_fit_with_its_experts_in_ram_tightly() {
        let card = card_8gb();
        let fit = assess(&moe_26b(&card), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(fit.verdict, FitVerdict::TightSpill);
        assert_eq!(fit.basis, FitBasis::Estimated);
        // The card is filled to llama.cpp's own margin, no further.
        assert_eq!(fit.device_bytes, card.usable_bytes - GB);
        // Measured host side of this load at f16: 14,2xx MiB.
        assert!(
            fit.host_bytes.abs_diff(14_540 * MIB) < 512 * MIB,
            "host {} MiB",
            fit.host_bytes / MIB
        );
        assert!((0.6..0.75).contains(&fit.spill_fraction));
        assert_eq!(fit.required_bytes, fit.device_bytes + fit.host_bytes);
        assert_eq!(fit.host_budget_bytes, card.host_usable_bytes);
    }

    /// RAM is the other half of the question. 32 GB carries the 4-bit 26B
    /// with little to spare; 24 GB (15 usable) does not, nor does 16.
    #[test]
    fn a_spill_needs_the_ram_to_hold_it() {
        let verdict = |ram_gb| {
            assess(&moe_26b(&card(8, ram_gb)), HistoryVerdict::Unknown, &NO_BAND).verdict
        };
        assert_eq!(verdict(48), FitVerdict::FitsSpill);
        assert_eq!(verdict(32), FitVerdict::TightSpill);
        assert_eq!(verdict(24), FitVerdict::WontFit);
        assert_eq!(verdict(16), FitVerdict::WontFit);
        // RAM that could not be read is not RAM that can be promised.
        assert_eq!(verdict(0), FitVerdict::WontFit);
    }

    /// A refusal for RAM still carries the split, so the browser can say by
    /// how much — unless the model might yet squeeze onto the card whole,
    /// in which case that (tight) verdict is the honest one.
    #[test]
    fn a_ram_refusal_keeps_the_split_unless_the_card_might_hold_it() {
        let short = assess(&moe_26b(&card(8, 16)), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(short.verdict, FitVerdict::WontFit);
        assert!(short.host_bytes > 10 * GB);
        assert_eq!(short.host_budget_bytes, 7 * GB);

        // A 24 GB card almost holds the whole thing: Tight on the card, and
        // the RAM rule (16 GB) must not turn that into "won't fit".
        let nearly = assess(&moe_26b(&card(24, 16)), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(nearly.verdict, FitVerdict::Tight);
    }

    // ── Calibration: the 2080 laptop's recorded loads ────────────────────

    /// The two loads the app recorded in the field (2026-11-17, 7 × 8192,
    /// MTP head paired, f16 KV): Q3_K_M at 6.80 GiB on the card / 10.39 GiB
    /// in RAM, Q4_K_S at 6.62 / 14.16. The estimate must land within 10 %
    /// of the host figures, and know that the fitter left layers on the CPU.
    #[test]
    fn calibration_reproduces_the_2080_recorded_host_figures() {
        let laptop = laptop_2080();
        let q3 = assess(&moe_26b_at(Q3_K_M_MIB, &laptop), HistoryVerdict::Unknown, &NO_BAND);
        let q4 = assess(&moe_26b_at(Q4_K_S_MIB, &laptop), HistoryVerdict::Unknown, &NO_BAND);
        let within_ten_percent = |estimate: u64, recorded: u64| {
            estimate.abs_diff(recorded) * 10 < recorded
        };
        assert!(
            within_ten_percent(q3.host_bytes, 10_639 * MIB),
            "Q3_K_M host {} MiB vs 10 639 recorded",
            q3.host_bytes / MIB
        );
        assert!(
            within_ten_percent(q4.host_bytes, 14_500 * MIB),
            "Q4_K_S host {} MiB vs 14 500 recorded",
            q4.host_bytes / MIB
        );
        assert!(q3.cpu_layers >= 1, "the f16 KV cache pushes a layer off the card");
        assert_eq!(q3.kv_bytes, 7 * 460 * MIB, "KV is counted at f16");
        // The card is filled to the fitter's margin on both.
        assert_eq!(q3.device_bytes, laptop.usable_bytes - GB);
        assert_eq!(q4.device_bytes, q3.device_bytes);
    }

    /// The gradient the min-spec machine gets, which the share constants
    /// are chosen to produce: three bits comfortable, four tight, five and
    /// six out. The field run found Q3 the better experience and Q4_K_S
    /// filling the machine.
    #[test]
    fn calibration_min_spec_gradient() {
        let laptop = laptop_2080();
        let verdict = |file_mib| {
            assess(&moe_26b_at(file_mib, &laptop), HistoryVerdict::Unknown, &NO_BAND).verdict
        };
        assert_eq!(verdict(Q3_K_M_MIB), FitVerdict::FitsSpill);
        assert_eq!(verdict(Q3_K_XL_MIB), FitVerdict::FitsSpill);
        assert_eq!(verdict(Q4_K_S_MIB), FitVerdict::TightSpill);
        assert!(
            !matches!(verdict(Q5_K_M_MIB), FitVerdict::Fits | FitVerdict::FitsSpill),
            "Q5_K_M is never comfortable on 32 GB"
        );
        assert_eq!(verdict(Q6_K_MIB), FitVerdict::WontFit);
    }

    /// The same ladder with twice the RAM: everything up to Q6 spills
    /// comfortably — the 64 GB recommended spec.
    #[test]
    fn with_64_gb_of_ram_every_quant_spills_comfortably() {
        let roomy = card(8, 64);
        for file_mib in [Q3_K_M_MIB, Q4_K_S_MIB, Q5_K_M_MIB, Q6_K_MIB] {
            assert_eq!(
                assess(&moe_26b_at(file_mib, &roomy), HistoryVerdict::Unknown, &NO_BAND).verdict,
                FitVerdict::FitsSpill,
                "{file_mib} MiB"
            );
        }
    }

    /// A 16 GB card beside 64 GB of RAM (the RTX 5080 laptop, 2026-12-29):
    /// RAM refuses nothing, so every size reads `FitsSpill` and the spill
    /// share is what tells them apart. Four bits keeps most of the load on
    /// the card — the size that played at 45–75 tokens per second there —
    /// while five and six leave about half of it in RAM. The browser's pick
    /// rule draws its light-spill line (0.40) between them.
    #[test]
    fn calibration_16_gb_card_spill_shares() {
        const Q4_K_XL_MIB: u64 = 16_210;
        const Q5_K_XL_MIB: u64 = 20_275;
        const Q6_K_XL_MIB: u64 = 22_221;
        let laptop = card(16, 64);
        let fit = |file_mib| assess(&moe_26b_at(file_mib, &laptop), HistoryVerdict::Unknown, &NO_BAND);
        for file_mib in [Q3_K_XL_MIB, Q4_K_XL_MIB, Q5_K_XL_MIB, Q6_K_XL_MIB] {
            assert_eq!(fit(file_mib).verdict, FitVerdict::FitsSpill, "{file_mib} MiB");
        }
        let share = |file_mib| fit(file_mib).spill_fraction;
        assert!((0.15..0.30).contains(&share(Q3_K_XL_MIB)), "{}", share(Q3_K_XL_MIB));
        assert!((0.30..0.40).contains(&share(Q4_K_XL_MIB)), "{}", share(Q4_K_XL_MIB));
        assert!((0.42..0.50).contains(&share(Q5_K_XL_MIB)), "{}", share(Q5_K_XL_MIB));
        assert!(share(Q6_K_XL_MIB) > share(Q5_K_XL_MIB));
        // Three and four bits are shown as fitting; five and six as slower.
        assert!(fit(Q3_K_XL_MIB).light_spill && fit(Q4_K_XL_MIB).light_spill);
        assert!(!fit(Q5_K_XL_MIB).light_spill && !fit(Q6_K_XL_MIB).light_spill);
        // The min-spec card is nowhere near light: its three-bit pick comes
        // from the comfortable-spill rule, as before.
        let min_spec = assess(&moe_26b_at(Q3_K_XL_MIB, &laptop_2080()), HistoryVerdict::Unknown, &NO_BAND);
        assert!(min_spec.spill_fraction > 0.55, "{}", min_spec.spill_fraction);
        assert!(!min_spec.light_spill);
    }

    /// Only a spill can be light: a full fit, a tight spill and a spill
    /// whose split is unknown are not, whatever their share reads. A
    /// measured spill is, on the share the load itself recorded.
    #[test]
    fn light_spill_is_a_known_small_share_of_a_comfortable_spill() {
        let big = card(32, 64);
        let full = assess(&moe_26b(&big), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(full.verdict, FitVerdict::Fits);
        assert!(!full.light_spill);

        // The RTX 5080 laptop's own four-bit load: 14.5 GiB on the card,
        // 5.4 GiB in RAM.
        let laptop = card(16, 64);
        let measured = assess(
            &moe_26b_at(16_210, &laptop),
            HistoryVerdict::Proven {
                total_bytes: 20_394 * MIB,
                device_bytes: 14_854 * MIB,
                placement: Placement::ExpertSpill,
            },
            &NO_BAND,
        );
        assert_eq!(measured.verdict, FitVerdict::FitsSpill);
        assert!(measured.light_spill, "{}", measured.spill_fraction);

        // A legacy total with no split: a spill, share unknown, not light.
        let legacy = assess(&moe_26b(&card_8gb()), proven(19 * GB), &NO_BAND);
        assert_eq!(legacy.verdict, FitVerdict::FitsSpill);
        assert_eq!(legacy.spill_fraction, 0.0);
        assert!(!legacy.light_spill);

        let mut tight = measured.clone();
        tight.verdict = FitVerdict::TightSpill;
        assert!(!tight.is_light_spill());
    }

    /// With the f16 KV cache and the draft head the part that cannot move
    /// overshoots the card by a few hundred MiB; the fitter answers by
    /// moving whole layers to the CPU, and so does the estimate.
    #[test]
    fn a_dense_spill_moves_whole_layers_when_the_floor_does_not_fit() {
        let laptop = laptop_2080();
        let with_head = assess(&moe_26b_at(Q3_K_M_MIB, &laptop), HistoryVerdict::Unknown, &NO_BAND);
        let without = FitInputs {
            draft: None,
            ..moe_26b_at(Q3_K_M_MIB, &laptop)
        };
        let without = assess(&without, HistoryVerdict::Unknown, &NO_BAND);
        assert!(with_head.cpu_layers >= 1);
        assert_eq!(without.cpu_layers, 0, "without the head the floor fits");
        assert!(with_head.cpu_layers <= 31 / 4);
        // The moved layers and the head's embedding both land in RAM.
        assert!(with_head.host_bytes > without.host_bytes + MTP_HEAD.host_bytes);
    }

    /// Without a block count there is no way to size a layer, so a floor
    /// that does not fit is not estimated as a spill at all.
    #[test]
    fn a_dense_spill_needs_the_block_count() {
        let laptop = laptop_2080();
        let blind = FitInputs {
            block_count: None,
            ..moe_26b_at(Q3_K_M_MIB, &laptop)
        };
        let fit = assess(&blind, HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(fit.verdict, FitVerdict::WontFit);
        assert_eq!(fit.cpu_layers, 0);
    }

    /// A card so small that most of the model would run on the CPU is not
    /// "a spill": the whole-model verdict stands.
    #[test]
    fn too_many_cpu_layers_is_not_a_spill() {
        let fit = assess(&moe_26b_at(Q3_K_M_MIB, &card(4, 64)), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(fit.verdict, FitVerdict::WontFit);
        assert_eq!(fit.cpu_layers, 0);
        assert_eq!(fit.host_bytes, 748 * MIB + MTP_HEAD.host_bytes);
    }

    /// The draft head counts on both sides of a full load too.
    #[test]
    fn the_draft_head_is_counted_on_both_sides() {
        let big = card(32, 64);
        let bare = assess(&moe_26b(&big), HistoryVerdict::Unknown, &NO_BAND);
        let with_head = assess(
            &FitInputs {
                draft: Some(MTP_HEAD),
                ..moe_26b(&big)
            },
            HistoryVerdict::Unknown,
            &NO_BAND,
        );
        assert_eq!(bare.verdict, FitVerdict::Fits);
        assert_eq!(with_head.verdict, FitVerdict::Fits);
        assert_eq!(with_head.device_bytes - bare.device_bytes, MTP_HEAD.device_bytes);
        assert_eq!(with_head.host_bytes - bare.host_bytes, MTP_HEAD.host_bytes);
        assert_eq!(
            with_head.required_bytes - bare.required_bytes,
            MTP_HEAD.device_bytes + MTP_HEAD.host_bytes
        );
    }

    #[test]
    fn spill_verdict_bands() {
        let usable = 20 * GB;
        assert_eq!(spill_verdict(12 * GB, usable), FitVerdict::FitsSpill);
        assert_eq!(spill_verdict(12 * GB + 1, usable), FitVerdict::TightSpill);
        assert_eq!(spill_verdict(17 * GB, usable), FitVerdict::TightSpill);
        assert_eq!(spill_verdict(17 * GB + 1, usable), FitVerdict::WontFit);
        assert_eq!(spill_verdict(1, 0), FitVerdict::WontFit);
    }

    /// The calibration band is about the card; a spill verdict already
    /// comes from the RAM rule and is left alone, tight or not.
    #[test]
    fn the_band_never_touches_a_tight_spill() {
        let card = card_8gb();
        let generous = SizeBand {
            demonstrated_capacity: Some(64 * GB),
            demonstrated_ceiling: None,
            device_side: true,
        };
        let fit = assess(&moe_26b(&card), HistoryVerdict::Unknown, &generous);
        assert_eq!(fit.verdict, FitVerdict::TightSpill);
        assert_eq!(fit.basis, FitBasis::Estimated);
    }

    /// What cannot move has to fit: dense weights, the output head, the KV
    /// cache and scratch come to 4.7 GiB here, more than a 6 GB card can
    /// give once llama.cpp's margin is taken off.
    #[test]
    fn the_part_that_cannot_spill_must_fit_the_card() {
        assert_eq!(
            assess(&moe_26b(&card(6, 32)), HistoryVerdict::Unknown, &NO_BAND).verdict,
            FitVerdict::WontFit
        );
        // A 16 GB card takes most of the experts back: less in RAM, same
        // verdict.
        let on_16 = assess(&moe_26b(&card(16, 32)), HistoryVerdict::Unknown, &NO_BAND);
        let on_8 = assess(&moe_26b(&card(8, 32)), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(on_16.verdict, FitVerdict::FitsSpill);
        assert!(on_16.host_bytes < on_8.host_bytes / 2);
    }

    /// A card the whole model fits on is not a spill, whatever the label of
    /// the model.
    #[test]
    fn a_card_that_holds_everything_does_not_spill() {
        let fit = assess(&moe_26b(&card(32, 64)), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(fit.verdict, FitVerdict::Fits);
        assert_eq!(fit.spill_fraction, 0.0);
        // Its input embedding is still in RAM, as on every load.
        assert_eq!(fit.host_bytes, 748 * MIB);
    }

    /// The three things that rule a spill out, each with everything else in
    /// its favour.
    #[test]
    fn dense_models_single_pools_and_pinned_layers_never_spill() {
        let card = card_8gb();
        let whole = |inputs: &FitInputs| assess(inputs, HistoryVerdict::Unknown, &NO_BAND).verdict;

        // No experts to move.
        let dense = FitInputs {
            moe: false,
            split: Some(WeightSplit {
                expert_bytes: 0,
                host_input_bytes: 748 * MIB,
                device_input_bytes: 748 * MIB,
            }),
            ..moe_26b(&card)
        };
        assert_eq!(whole(&dense), FitVerdict::WontFit);

        // Nowhere to move them: 7.2 GiB of unified memory is all there is.
        let unified = budget(7.2);
        assert_eq!(whole(&moe_26b(&unified)), FitVerdict::WontFit);

        // The fitter that would move them is off.
        let pinned = FitInputs {
            layers_pinned: true,
            ..moe_26b(&card)
        };
        assert_eq!(whole(&pinned), FitVerdict::WontFit);

        // And without a split there is nothing to estimate one from.
        let unknown_split = FitInputs {
            split: None,
            ..moe_26b(&card)
        };
        assert_eq!(whole(&unknown_split), FitVerdict::WontFit);
    }

    /// Gemma 4 E4B UD-Q5_K_XL on an 8 GB card: 3.3 GiB of its 6.2 are input
    /// embeddings that stay in RAM on every load. Charged to the card, the
    /// model the 2080 laptop runs at 60 t/s reads "won't fit".
    #[test]
    fn a_dense_model_is_judged_on_what_reaches_the_card() {
        let card = card_8gb();
        let e4b = |split| FitInputs {
            weights_bytes: 6_656_154_752,
            kv_bytes_per_slot: Some(96 * MIB),
            split,
            ..inputs(&card)
        };
        let blind = assess(&e4b(None), HistoryVerdict::Unknown, &NO_BAND);
        assert_eq!(blind.verdict, FitVerdict::WontFit);

        let informed = assess(
            &e4b(Some(WeightSplit {
                expert_bytes: 0,
                host_input_bytes: 3_381 * MIB,
                device_input_bytes: 525 * MIB,
            })),
            HistoryVerdict::Unknown,
            &NO_BAND,
        );
        assert_eq!(informed.verdict, FitVerdict::Fits);
        assert_eq!(informed.host_bytes, 3_381 * MIB);
        assert_eq!(
            informed.device_bytes,
            informed.required_bytes - (3_381 - 525) * MIB
        );
    }

    /// The live bug, with the numbers of the real load
    /// (`tests-fixtures/llama_logs/cuda_expert_spill.log`): 5.9 GiB on the
    /// card, 12.8 GiB in RAM. Recorded as one 18.7 GiB total and judged
    /// against 7.2 GiB of VRAM, the model the machine had just run read
    /// "won't fit".
    #[test]
    fn a_measured_expert_spill_fits_with_a_spill() {
        // 48 GB of RAM: the host share is comfortably inside the budget.
        let card = card(8, 48);
        let fit = assess(
            &moe_26b(&card),
            HistoryVerdict::Proven {
                total_bytes: 19_143 * MIB,
                device_bytes: 6_015 * MIB,
                placement: Placement::ExpertSpill,
            },
            &NO_BAND,
        );
        assert_eq!(fit.verdict, FitVerdict::FitsSpill);
        assert_eq!(fit.basis, FitBasis::Measured);
        assert_eq!(fit.device_bytes, 6_015 * MIB);
        assert_eq!(fit.host_bytes, 13_128 * MIB);
        assert!((fit.spill_fraction - 0.686).abs() < 0.001);
        assert_eq!(fit.host_budget_bytes, card.host_usable_bytes);
    }

    /// The same measured load on 32 GB (23 usable): 13.1 GiB plus the
    /// server's own GiB is 61 % of the budget — tight, as the field run
    /// found. Over the line it still reads tight, never "won't fit": it
    /// loaded.
    #[test]
    fn a_measured_spill_in_the_tight_band_is_tight_spill_never_wont_fit() {
        let card = card_8gb();
        let measured = |total_mib: u64| {
            assess(
                &moe_26b(&card),
                HistoryVerdict::Proven {
                    total_bytes: total_mib * MIB,
                    device_bytes: 6_015 * MIB,
                    placement: Placement::ExpertSpill,
                },
                &NO_BAND,
            )
        };
        let tight = measured(19_143);
        assert_eq!(tight.verdict, FitVerdict::TightSpill);
        assert_eq!(tight.basis, FitBasis::Measured);
        assert!(tight.spill_fraction > 0.6);
        // 22 GiB in RAM is past the 85 % line and it still loaded.
        assert_eq!(measured(28_500).verdict, FitVerdict::TightSpill);
    }

    /// The case that makes device-only accounting dangerous by itself: a
    /// dense model with layers left on the CPU has a device share that fits
    /// the card by construction. Its placement, not its bytes, is what says
    /// it does not fit.
    #[test]
    fn a_dense_models_partial_offload_still_wont_fit() {
        let card = card_8gb();
        let fit = assess(
            &inputs(&card),
            HistoryVerdict::Proven {
                total_bytes: 14 * GB,
                device_bytes: 6 * GB,
                placement: Placement::DenseSpill,
            },
            &NO_BAND,
        );
        assert_eq!(fit.verdict, FitVerdict::WontFit);
        assert_eq!(fit.basis, FitBasis::Measured);
    }

    /// The same placement on a Mixture-of-Experts model is usable: measured
    /// at 14.5 t/s on an 8 GB laptop card
    /// (`tests-fixtures/llama_logs/cuda_dense_spill.log` is the same load on
    /// a bigger machine).
    #[test]
    fn a_moe_models_dense_spill_fits_with_a_spill() {
        let card = card(8, 48);
        let fit = assess(
            &moe_26b(&card),
            HistoryVerdict::Proven {
                total_bytes: 20_479 * MIB,
                device_bytes: 5_903 * MIB,
                placement: Placement::DenseSpill,
            },
            &NO_BAND,
        );
        assert_eq!(fit.verdict, FitVerdict::FitsSpill);
    }

    /// A full load is judged on what the card held. Gemma 4 E4B keeps its
    /// 3.3 GiB of input embeddings in RAM on every load, so its total
    /// overstates the card's share by half.
    #[test]
    fn a_full_load_is_judged_on_its_device_share() {
        let card = card_8gb();
        let full = |device: u64| {
            assess(
                &inputs(&card),
                HistoryVerdict::Proven {
                    total_bytes: 9 * GB,
                    device_bytes: device,
                    placement: Placement::Full,
                },
                &NO_BAND,
            )
        };
        // 9 GiB in total would not fit 7.2; the 5 GiB on the card does.
        assert_eq!(full(5 * GB).verdict, FitVerdict::Fits);
        assert_eq!(full(5 * GB).host_bytes, 4 * GB);
        assert_eq!(full(5 * GB).spill_fraction, 0.0);
        assert_eq!(full(7 * GB).verdict, FitVerdict::Tight);
    }

    /// Entries from before placement was recorded carry only a total. Within
    /// the card it is judged as before; beyond it the load can only have
    /// spilled — which a Mixture-of-Experts model survives and a dense one
    /// does not.
    #[test]
    fn a_legacy_total_beyond_the_card_is_a_spill() {
        let card = card_8gb();
        assert_eq!(
            assess(&moe_26b(&card), proven(19 * GB), &NO_BAND).verdict,
            FitVerdict::FitsSpill
        );
        assert_eq!(
            assess(&inputs(&card), proven(19 * GB), &NO_BAND).verdict,
            FitVerdict::WontFit
        );
        assert_eq!(
            assess(&inputs(&card), proven(5 * GB), &NO_BAND).verdict,
            FitVerdict::Fits
        );
    }

    /// One pool has nowhere to spill to: the whole load counts, whatever
    /// llama.cpp called the buffers.
    #[test]
    fn one_memory_pool_never_fits_with_a_spill() {
        let unified = budget(17.5);
        let fit = assess(
            &moe_26b(&unified),
            HistoryVerdict::Proven {
                total_bytes: 19 * GB,
                device_bytes: 6 * GB,
                placement: Placement::ExpertSpill,
            },
            &NO_BAND,
        );
        assert_eq!(fit.verdict, FitVerdict::WontFit);
        assert_eq!(fit.device_bytes, 19 * GB);
        assert_eq!(fit.host_bytes, 0);
        assert_eq!(fit.host_budget_bytes, 0);
        // Nor is a spill ever *estimated* for one pool, tight or otherwise.
        let estimated = assess(&moe_26b(&unified), HistoryVerdict::Unknown, &NO_BAND);
        assert!(
            !matches!(estimated.verdict, FitVerdict::FitsSpill | FitVerdict::TightSpill),
            "{:?}",
            estimated.verdict
        );
    }

    /// A pinned layer count turns llama.cpp's fitter off, so the spill that
    /// was measured will not happen again.
    #[test]
    fn a_pinned_layer_count_rules_out_a_spill() {
        let card = card_8gb();
        let pinned = FitInputs {
            layers_pinned: true,
            ..moe_26b(&card)
        };
        let fit = assess(
            &pinned,
            HistoryVerdict::Proven {
                total_bytes: 19 * GB,
                device_bytes: 6 * GB,
                placement: Placement::ExpertSpill,
            },
            &NO_BAND,
        );
        assert_eq!(fit.verdict, FitVerdict::WontFit);
    }

    /// On a card the band holds device bytes, so it is the estimate's device
    /// share that is compared — like with like.
    #[test]
    fn the_band_compares_device_bytes_on_a_card() {
        let card = card_8gb();
        let mut estimate = estimate_fit(6 * GB, Some(0), 8192, 7, &card);
        assert_eq!(estimate.verdict, FitVerdict::WontFit);
        // Say 2 GiB of it is known to stay in RAM.
        estimate.device_bytes = estimate.required_bytes - 2 * GB;
        estimate.host_bytes = 2 * GB;
        let device_band = SizeBand {
            demonstrated_capacity: Some(6 * GB),
            demonstrated_ceiling: None,
            device_side: true,
        };
        assert_eq!(
            refine_with_band(estimate.clone(), &device_band).verdict,
            FitVerdict::Tight
        );
        // The same figure as a whole-load capacity says nothing here.
        let whole_band = SizeBand {
            device_side: false,
            ..device_band
        };
        assert_eq!(
            refine_with_band(estimate, &whole_band).verdict,
            FitVerdict::WontFit
        );
    }
}
