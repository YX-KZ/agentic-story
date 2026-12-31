//! What a model load actually cost, read from llama.cpp's own allocation
//! report.
//!
//! Estimating memory from GGUF metadata gets the KV cache right — that part is
//! arithmetic — but everything else is a guess, and the guess is pinned to one
//! llama.cpp build on one backend. Both move. This module reads the numbers
//! the engine prints while loading, so the fit estimate is corrected by what
//! happened on *this* machine rather than by a constant someone chose once.
//!
//! Two things make that necessary rather than merely nice:
//!
//! * **Formats drift.** The log lines proving speculative decoding engaged
//!   already changed between the pinned b10173 and a later build, and matching
//!   only the newer wording reported a working setup as unknown.
//! * **The estimate has been wrong before.** Ignoring sliding-window layers
//!   overstated Gemma 4 12B's KV by 10×; ignoring `shared_kv_layers`
//!   overstated E4B by another 1.75×. Both were caught only by comparing
//!   against a real load.
//!
//! Lines are matched on their invariant middle (`model buffer size =`) rather
//! than the `__func__` prefix, which llama.cpp renames freely.

use serde::{Deserialize, Serialize};

/// Where a load's weights ended up, as llama.cpp itself reported it.
///
/// Read from the engine's own placement lines, never inferred from how many
/// bytes sit on the host: a fully offloaded Gemma 4 E4B already keeps about
/// half its weights in system RAM (its per-layer input embeddings never go to
/// the GPU), so a byte ratio would call a perfectly normal load a spill.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
    /// Every layer is on the GPU and nothing overflowed.
    Full,
    /// Every layer is on the GPU, but llama.cpp's fitter moved Mixture-of-
    /// Experts expert tensors to system RAM to make the rest fit. Attention
    /// stays on the GPU, so replies are slower but not CPU-slow.
    ExpertSpill,
    /// Whole layers — attention included — run on the CPU.
    DenseSpill,
    /// The log carried no placement line, or the entry predates this field.
    /// `other` so a value written by a newer build reads as unknown instead
    /// of failing the record.
    #[default]
    #[serde(other)]
    Unknown,
}

/// Memory llama-server reported allocating for one load, in bytes.
///
/// `serde(default)` on the whole struct: this is stored in the engine history
/// file, and a field missing from an older entry must read as zero rather
/// than make the entry unparsable.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct MeasuredFootprint {
    /// Model weights across every backend buffer.
    pub weights_bytes: u64,
    /// Per-sequence state across every slot: KV cache (window and
    /// full-attention alike) plus the recurrent/SSM state buffers hybrid
    /// models allocate instead of a KV cache on their non-attention layers.
    pub kv_bytes: u64,
    /// Graph scratch reserved by the scheduler.
    pub compute_bytes: u64,
    /// Logit/output buffers.
    pub output_bytes: u64,
    /// Whether every category was seen. A partial report is kept for
    /// diagnostics but never used to calibrate.
    pub complete: bool,
    /// The share of the total that went to a GPU backend. On a card with its
    /// own VRAM this — not the total — is what has to fit the card.
    pub device_bytes: u64,
    /// The share of the total in system RAM (`CPU*` and `*_Host` buffers).
    /// Zero in entries written before the split was recorded.
    pub host_bytes: u64,
    pub placement: Placement,
}

impl MeasuredFootprint {
    pub fn total_bytes(&self) -> u64 {
        self.weights_bytes + self.kv_bytes + self.compute_bytes + self.output_bytes
    }

    /// Everything that is not weights or KV — the part the estimator has to
    /// approximate with a constant.
    pub fn overhead_bytes(&self) -> u64 {
        self.compute_bytes + self.output_bytes
    }
}

/// Accumulates allocation lines as they stream past the log pump.
///
/// Streaming rather than scanning afterwards: at the verbosity these lines
/// need, llama.cpp prints hundreds of per-layer lines that would push the
/// allocation report out of the bounded output tail long before anyone read it.
#[derive(Debug, Default)]
pub struct FootprintCollector {
    weights_bytes: u64,
    kv_bytes: u64,
    compute_bytes: u64,
    output_bytes: u64,
    host_bytes: u64,
    saw_weights: bool,
    saw_kv: bool,
    saw_compute: bool,
    /// `offloaded N/M layers to GPU` for the main model (the first such line;
    /// a draft head loaded afterwards prints its own).
    offloaded: Option<(u32, u32)>,
    /// Largest `(M overflowing)` count on any device in the fitter's result.
    overflowing_layers: u32,
    /// The fitter said dense weights alone do not fit the device.
    dense_deficit: bool,
}

/// Whether a buffer line's backend label names system RAM.
///
/// The label is the word before the buffer kind: `CPU`, `CPU_Mapped`,
/// `CPU_REPACK` and `CUDA_Host` (pinned RAM) are host memory. **Everything
/// else is a device** — `MTL0`, `MTL0_Mapped` (Metal's "Mapped" buffers are
/// GPU memory), `CUDA0`, `Vulkan0`, `ROCm0` — so a backend this code has never
/// seen still lands in exactly one of the two totals.
fn is_host_buffer(line: &str, label: &str) -> bool {
    line.split_once(label)
        .and_then(|(before, _)| before.split_whitespace().last())
        .is_some_and(|backend| backend.starts_with("CPU") || backend.ends_with("_Host"))
}

/// Parse `... offloaded 27/31 layers to GPU`.
fn offloaded_layers(line: &str) -> Option<(u32, u32)> {
    let rest = line.split_once("offloaded ")?.1;
    let (fraction, tail) = rest.split_once(' ')?;
    if !tail.starts_with("layers to GPU") {
        return None;
    }
    let (on_gpu, total) = fraction.split_once('/')?;
    Some((on_gpu.parse().ok()?, total.parse().ok()?))
}

/// Parse the `28` out of the fitter's `31 layers (28 overflowing),` result.
fn overflowing_layers(line: &str) -> Option<u32> {
    let before = line.split_once(" overflowing)")?.0;
    before.rsplit_once('(')?.1.trim().parse().ok()
}

/// Parse `... <label> = 1234.56 MiB` into bytes.
///
/// Sizes are reported in MiB with two decimals; `3185.48 MiB` must not be
/// truncated to 3185.
fn size_after(line: &str, label: &str) -> Option<u64> {
    let rest = line.split_once(label)?.1;
    let rest = rest.trim_start().trim_start_matches('=').trim_start();
    let (number, unit) = rest.split_once(char::is_whitespace)?;
    let value: f64 = number.trim().parse().ok()?;
    let multiplier = match unit.trim_start().split_whitespace().next()? {
        "MiB" => 1024.0 * 1024.0,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        "KiB" => 1024.0,
        "B" => 1.0,
        _ => return None,
    };
    Some((value * multiplier) as u64)
}

impl FootprintCollector {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed one line of llama-server output. Cheap enough for every line.
    ///
    /// Buffer lines are per backend (`CPU_Mapped`, `MTL0_Mapped`, `MTL0`, …)
    /// and are summed: a partially-offloaded model reports weights twice, and
    /// counting one would understate it. Each is also sorted into device or
    /// host memory by that backend label (see [`is_host_buffer`]).
    pub fn observe(&mut self, line: &str) {
        if !line.contains("size =") {
            self.observe_placement(line);
            return;
        }

        if let Some(bytes) = size_after(line, "model buffer size") {
            self.weights_bytes += bytes;
            self.saw_weights = true;
            self.count_host(line, "model buffer size", bytes);
            return;
        }
        if let Some(bytes) = size_after(line, "compute buffer size") {
            self.compute_bytes += bytes;
            self.saw_compute = true;
            self.count_host(line, "compute buffer size", bytes);
            return;
        }
        if let Some(bytes) = size_after(line, "output buffer size") {
            self.output_bytes += bytes;
            self.count_host(line, "output buffer size", bytes);
            return;
        }
        // `llama_kv_cache: MTL0 KV buffer size = N MiB` is the per-backend
        // allocation. The companion `llama_kv_cache: size = N MiB (cells,
        // layers, seqs)` line restates the same memory, so only one may be
        // counted or the total doubles.
        if let Some(bytes) = size_after(line, "KV buffer size") {
            self.kv_bytes += bytes;
            self.saw_kv = true;
            self.count_host(line, "KV buffer size", bytes);
            return;
        }
        // Hybrid models (Qwen3.5/3.8, Jamba, Granite-H …) keep a KV cache only
        // on their attention layers and allocate a recurrent state buffer for
        // the SSM layers instead:
        //
        //   llama_memory_recurrent: MTL0 RS buffer size = 2992.50 MiB
        //
        // That is real, per-sequence, context-scaling memory and it dwarfs the
        // KV cache on these models — 2.9 GiB against 0.5 GiB for Qwen3.8-27B at
        // 8K/4 slots. Leaving it out silently understated every hybrid model's
        // footprint, so a fit verdict built from it was too optimistic by
        // gigabytes. It counts toward the same bucket as KV: both are
        // per-sequence state that grows with slots and context, as opposed to
        // weights or graph scratch.
        //
        // Same double-count hazard as KV — the companion
        // `llama_memory_recurrent: size = N MiB (cells, layers, seqs)` line
        // restates it and must not also be summed.
        if let Some(bytes) = size_after(line, "RS buffer size") {
            self.kv_bytes += bytes;
            self.saw_kv = true;
            self.count_host(line, "RS buffer size", bytes);
        }
    }

    fn count_host(&mut self, line: &str, label: &str, bytes: u64) {
        if is_host_buffer(line, label) {
            self.host_bytes += bytes;
        }
    }

    /// The three lines llama.cpp prints about where the model went.
    fn observe_placement(&mut self, line: &str) {
        if let Some(layers) = offloaded_layers(line) {
            self.offloaded.get_or_insert(layers);
        } else if let Some(count) = overflowing_layers(line) {
            self.overflowing_layers = self.overflowing_layers.max(count);
        } else if line.contains("with only dense weights in device memory there is still a total deficit") {
            self.dense_deficit = true;
        }
    }

    /// `offloaded N/M` is the authority: it is printed by the load itself,
    /// after the fitter has finished. The fitter's own lines only decide
    /// between a full load and an expert spill, or stand in when the load
    /// line is missing.
    fn placement(&self) -> Placement {
        match self.offloaded {
            Some((on_gpu, total)) if on_gpu < total => Placement::DenseSpill,
            Some(_) if self.overflowing_layers > 0 => Placement::ExpertSpill,
            Some(_) => Placement::Full,
            None if self.dense_deficit => Placement::DenseSpill,
            None if self.overflowing_layers > 0 => Placement::ExpertSpill,
            None => Placement::Unknown,
        }
    }

    /// Read the totals so far without consuming the collector — the server
    /// keeps observing for the process's lifetime.
    pub fn snapshot(&self) -> MeasuredFootprint {
        let total = self.weights_bytes + self.kv_bytes + self.compute_bytes + self.output_bytes;
        MeasuredFootprint {
            weights_bytes: self.weights_bytes,
            kv_bytes: self.kv_bytes,
            compute_bytes: self.compute_bytes,
            output_bytes: self.output_bytes,
            complete: self.saw_weights && self.saw_kv && self.saw_compute,
            device_bytes: total - self.host_bytes,
            host_bytes: self.host_bytes,
            placement: self.placement(),
        }
    }
}

/// Largest prompt each slot has actually had to process.
///
/// Context size is configured once, but what it has to hold is decided by the
/// content: a character's persona, its boundaries and voice examples, the
/// scene direction, and a growing transcript. Set it too low and a story dies
/// mid-scene with a context-exceeded error; set it too high and the KV cache
/// — which scales linearly with context across *every* slot — pushes the load
/// into an OOM. Neither failure is discoverable in advance from the settings
/// screen, so this records what the prompts really cost.
///
/// Read from llama-server's own per-request timing lines rather than the HTTP
/// responses, because those lines are already streaming past the log observer
/// and cover every request the app makes, helpers included.
#[derive(Debug, Clone, Default)]
pub struct PromptSizeObserver {
    /// slot id → largest prompt seen, in tokens.
    peaks: std::collections::HashMap<u32, u32>,
}

/// The peak prompt seen on one slot.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SlotPromptPeak {
    pub slot: u32,
    pub prompt_tokens: u32,
}

impl PromptSizeObserver {
    pub fn new() -> Self {
        Self::default()
    }

    /// Parse `slot print_timing: id N | task M | prompt eval time = X ms / T tokens (...)`.
    pub fn observe(&mut self, line: &str) {
        if !line.contains("prompt eval time") {
            return;
        }
        let Some(slot) = field_after(line, "id ") else {
            return;
        };
        // The token count sits between the `/` after the duration and the
        // word `tokens`.
        let Some(rest) = line.split_once("prompt eval time").map(|(_, r)| r) else {
            return;
        };
        let Some((_, after_slash)) = rest.split_once('/') else {
            return;
        };
        let Some(tokens) = after_slash
            .split_whitespace()
            .next()
            .and_then(|t| t.parse::<u32>().ok())
        else {
            return;
        };

        let peak = self.peaks.entry(slot).or_insert(0);
        *peak = (*peak).max(tokens);
    }

    /// Peaks per slot, highest first.
    pub fn peaks(&self) -> Vec<SlotPromptPeak> {
        let mut out: Vec<SlotPromptPeak> = self
            .peaks
            .iter()
            .map(|(slot, prompt_tokens)| SlotPromptPeak {
                slot: *slot,
                prompt_tokens: *prompt_tokens,
            })
            .collect();
        out.sort_by(|a, b| {
            b.prompt_tokens
                .cmp(&a.prompt_tokens)
                .then(a.slot.cmp(&b.slot))
        });
        out
    }

    /// Largest prompt seen on any slot.
    #[cfg(test)]
    pub fn peak_tokens(&self) -> u32 {
        self.peaks.values().copied().max().unwrap_or(0)
    }
}

/// Read the integer immediately following `label` in a `|`-delimited log line.
fn field_after(line: &str, label: &str) -> Option<u32> {
    line.split_once(label)?
        .1
        .split_whitespace()
        .next()?
        .trim_end_matches('|')
        .parse()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    /// Verbatim from a real b10173 launch on Metal: Gemma 4 E2B at 4 slots ×
    /// 2048 context, partially offloaded so the weights land in two buffers.
    const E2B_REPORT: &str = "\
0.01.194.902 I load_tensors:   CPU_Mapped model buffer size =  1804.00 MiB
0.01.194.902 I load_tensors:  MTL0_Mapped model buffer size =  3185.48 MiB
0.01.199.160 I llama_context: n_ctx         = 8192
0.01.199.557 I llama_context:        CPU  output buffer size =     4.00 MiB
0.01.201.193 I llama_kv_cache:       MTL0 KV buffer size =    48.00 MiB
0.01.203.457 I llama_kv_cache: size =   48.00 MiB (  2048 cells,   3 layers,  4/4 seqs), K (f16):   24.00 MiB, V (f16):   24.00 MiB
0.01.205.043 I llama_kv_cache:       MTL0 KV buffer size =    48.00 MiB
0.01.208.221 I llama_kv_cache: size =   48.00 MiB (  1024 cells,  12 layers,  4/4 seqs), K (f16):   24.00 MiB, V (f16):   24.00 MiB
0.01.225.271 I sched_reserve:       MTL0 compute buffer size =   117.33 MiB
0.01.225.275 I sched_reserve:        CPU compute buffer size =    26.52 MiB";

    /// Verbatim from a real b10948 launch on Metal: Qwen3.8-27B (hybrid
    /// SSM/attention) at 4 slots × 2048 context with `--spec-type draft-mtp`.
    ///
    /// Two things this covers that `E2B_REPORT` cannot. A hybrid model keeps a
    /// KV cache on only its 16 attention layers and a *recurrent state* buffer
    /// for the other 64, and that RS buffer is the larger of the two by 6×. And
    /// MTP stands up a second context whose output/KV buffers are separate
    /// allocations that must be summed with the first.
    const QWEN38_MTP_REPORT: &str = "\
0.03.443.387 I load_tensors:   CPU_Mapped model buffer size =   994.63 MiB
0.03.443.388 I load_tensors:  MTL0_Mapped model buffer size = 24116.58 MiB
0.03.448.438 I llama_context:        CPU  output buffer size =     3.79 MiB
0.03.470.374 I llama_kv_cache:       MTL0 KV buffer size =   512.00 MiB
0.03.497.560 I llama_kv_cache: size =  512.00 MiB (  2048 cells,  16 layers,  4/4 seqs), K (f16):  256.00 MiB, V (f16):  256.00 MiB
0.03.785.661 I llama_memory_recurrent:       MTL0 RS buffer size =  2992.50 MiB
0.03.785.670 I llama_memory_recurrent: size = 2992.50 MiB (     4 cells,  64 layers,  4 seqs  4 rs_seq), R (f32):  112.50 MiB, S (f32): 2880.00 MiB, P (f32):    0.00 MiB
0.03.816.459 I sched_reserve:       MTL0 compute buffer size =   206.83 MiB
0.03.816.463 I sched_reserve:        CPU compute buffer size =    22.02 MiB
0.04.110.681 I llama_context:        CPU  output buffer size =     3.79 MiB
0.04.119.710 I llama_kv_cache:       MTL0 KV buffer size =    32.00 MiB
0.04.121.418 I llama_kv_cache: size =   32.00 MiB (  2048 cells,   1 layers,  4/4 seqs), K (f16):   16.00 MiB, V (f16):   16.00 MiB";

    /// Verbatim from a real b11721 launch on Metal (the 2026-10-18 bump):
    /// the same Qwen3.8-27B shape at 4 slots × 2048 context with
    /// `--spec-type draft-mtp`. Every line the collector depends on survived
    /// the bump unchanged; the weights now arrive as three `model buffer size`
    /// lines instead of two, which the summing already covers.
    const QWEN38_MTP_REPORT_B11721: &str = "\
0.02.849.738 I load_tensors:   CPU_Mapped model buffer size =   994.63 MiB
0.02.849.742 I load_tensors:  MTL0_Mapped model buffer size =  1288.30 MiB
0.02.849.742 I load_tensors:  MTL0_Mapped model buffer size = 17422.48 MiB
0.02.855.451 I llama_context:        CPU  output buffer size =     3.79 MiB
0.02.876.144 I llama_kv_cache:       MTL0 KV buffer size =   512.00 MiB
0.02.903.762 I llama_kv_cache: size =  512.00 MiB (  2048 cells,  16 layers,  4/4 seqs), K (f16):  256.00 MiB, V (f16):  256.00 MiB
0.03.192.971 I llama_memory_recurrent:       MTL0 RS buffer size =  2992.50 MiB
0.03.192.981 I llama_memory_recurrent: size = 2992.50 MiB (     4 cells,  64 layers,  4 seqs  4 rs_seq), R (f32):  112.50 MiB, S (f32): 2880.00 MiB, P (f32):    0.00 MiB
0.03.229.315 I sched_reserve:       MTL0 compute buffer size =   222.83 MiB
0.03.229.320 I sched_reserve:        CPU compute buffer size =    42.02 MiB
0.05.062.434 I llama_context:        CPU  output buffer size =     3.79 MiB
0.05.063.642 I llama_kv_cache:       MTL0 KV buffer size =    32.00 MiB
0.05.065.277 I llama_kv_cache: size =   32.00 MiB (  2048 cells,   1 layers,  4/4 seqs), K (f16):   16.00 MiB, V (f16):   16.00 MiB";

    fn collect(report: &str) -> MeasuredFootprint {
        let mut collector = FootprintCollector::new();
        for line in report.lines() {
            collector.observe(line);
        }
        collector.snapshot()
    }

    #[test]
    fn reads_a_real_metal_allocation_report() {
        let measured = collect(E2B_REPORT);

        // Weights are split across two backends and must be summed.
        assert_eq!(measured.weights_bytes, (1804.00 * MIB as f64) as u64 + (3185.48 * MIB as f64) as u64);
        // Two KV caches (window + full attention), 48 MiB each.
        assert_eq!(measured.kv_bytes, 96 * MIB);
        assert_eq!(measured.compute_bytes, (117.33 * MIB as f64) as u64 + (26.52 * MIB as f64) as u64);
        assert_eq!(measured.output_bytes, 4 * MIB);
        assert!(measured.complete);
    }

    /// The `llama_kv_cache: size = …` summary restates the same bytes as the
    /// `KV buffer size` line above it; counting both would double the KV term.
    #[test]
    fn kv_is_not_double_counted() {
        assert_eq!(collect(E2B_REPORT).kv_bytes, 96 * MIB);
    }

    /// A hybrid model's recurrent state is real memory and the dominant term:
    /// 2992.50 MiB of SSM state against 544 MiB of KV. Ignoring it — which the
    /// collector did until b10948 — understated Qwen3.8-27B by 2.9 GiB and made
    /// every fit verdict built from it too optimistic.
    #[test]
    fn recurrent_state_counts_toward_the_kv_bucket() {
        let measured = collect(QWEN38_MTP_REPORT);

        let kv = (512.0 * MIB as f64) as u64 + (32.0 * MIB as f64) as u64;
        let rs = (2992.50 * MIB as f64) as u64;
        assert_eq!(measured.kv_bytes, kv + rs);
        assert!(measured.complete);
    }

    /// Verbatim from a real b12242 launch on Metal (the 2026-11-10 bump):
    /// Qwen3.8-27B at 4 slots × 8192 with `--spec-type draft-mtp
    /// --spec-draft-model <the same file>` — the app's exact flag set. Every
    /// line kind the collector reads is unchanged. The capture keeps the
    /// draft load's own `model buffer size` lines: pointing the draft flag at
    /// the target file loads it a second time (b11721 did the same), so the
    /// summed weights come out doubled. The app never does that — a real
    /// draft head is a separate small file whose weights *are* extra memory,
    /// which is what the summing is for.
    const QWEN38_MTP_REPORT_B12242: &str = "\
0.01.746.214 I load_tensors: offloaded 66/66 layers to GPU
0.01.746.216 I load_tensors:   CPU_Mapped model buffer size =   994.63 MiB
0.01.746.217 I load_tensors:  MTL0_Mapped model buffer size =  1288.30 MiB
0.01.746.218 I load_tensors:  MTL0_Mapped model buffer size = 17422.48 MiB
0.01.750.022 I llama_context:        CPU  output buffer size =     3.79 MiB
0.01.923.129 I llama_kv_cache:       MTL0 KV buffer size =  2048.00 MiB
0.02.173.559 I llama_memory_recurrent:       MTL0 RS buffer size =  2992.50 MiB
0.02.225.561 I sched_reserve:       MTL0 compute buffer size =   324.84 MiB
0.02.225.567 I sched_reserve:        CPU compute buffer size =    48.02 MiB
0.02.604.722 I common_speculative_init_result: loading draft model 'models/Qwen3.8-27B-UD-Q5_K_XL.gguf'
0.03.680.733 I load_tensors: offloaded 66/66 layers to GPU
0.03.680.735 I load_tensors:   CPU_Mapped model buffer size =   994.63 MiB
0.03.680.741 I load_tensors:  MTL0_Mapped model buffer size =  1288.30 MiB
0.03.680.744 I load_tensors:  MTL0_Mapped model buffer size = 17422.48 MiB
0.03.683.670 I llama_context:        CPU  output buffer size =     3.79 MiB
0.03.704.396 I llama_kv_cache:       MTL0 KV buffer size =   128.00 MiB
0.03.778.741 I sched_reserve:       MTL0 compute buffer size =   314.84 MiB
0.03.778.749 I sched_reserve:        CPU compute buffer size =    28.02 MiB
0.03.779.662 I h_nextn_dev_alloc:       MTL0 h_nextn buffer size =    10.08 MiB
0.03.882.395 I srv    load_model: speculative decoding context initialized";

    /// The b12242 report parses complete, with the draft context's KV and
    /// compute buffers folded into the same buckets as at b11721. The new
    /// `h_nextn buffer size` line (the MTP head's hidden-state rows) is not
    /// a kind the collector counts and must not disturb the totals.
    #[test]
    fn b12242_report_parses_complete() {
        let measured = collect(QWEN38_MTP_REPORT_B12242);

        let one_model = (994.63 * MIB as f64) as u64
            + (1288.30 * MIB as f64) as u64
            + (17422.48 * MIB as f64) as u64;
        assert_eq!(measured.weights_bytes, 2 * one_model);
        let kv = (2048.0 * MIB as f64) as u64 + (128.0 * MIB as f64) as u64;
        let rs = (2992.50 * MIB as f64) as u64;
        assert_eq!(measured.kv_bytes, kv + rs);
        let compute = (324.84 * MIB as f64) as u64
            + (48.02 * MIB as f64) as u64
            + (314.84 * MIB as f64) as u64
            + (28.02 * MIB as f64) as u64;
        assert_eq!(measured.compute_bytes, compute);
        assert_eq!(measured.output_bytes, 2 * (3.79 * MIB as f64) as u64);
        assert!(measured.complete);
    }

    /// The b11721 report parses to the same complete footprint — the bump
    /// renamed nothing the collector reads.
    #[test]
    fn b11721_report_parses_complete() {
        let measured = collect(QWEN38_MTP_REPORT_B11721);

        let weights = (994.63 * MIB as f64) as u64
            + (1288.30 * MIB as f64) as u64
            + (17422.48 * MIB as f64) as u64;
        assert_eq!(measured.weights_bytes, weights);
        let kv = (512.0 * MIB as f64) as u64 + (32.0 * MIB as f64) as u64;
        let rs = (2992.50 * MIB as f64) as u64;
        assert_eq!(measured.kv_bytes, kv + rs);
        assert_eq!(measured.compute_bytes, (222.83 * MIB as f64) as u64 + (42.02 * MIB as f64) as u64);
        assert!(measured.complete);
    }

    /// `llama_memory_recurrent: size = …` restates the `RS buffer size` line
    /// above it, exactly like the KV pair.
    #[test]
    fn recurrent_state_is_not_double_counted() {
        let doubled = (2.0 * 2992.50 * MIB as f64) as u64;
        assert!(collect(QWEN38_MTP_REPORT).kv_bytes < doubled);
    }

    /// Speculative decoding stands up a second context. Its output and KV
    /// buffers are separate allocations, so both loads must be summed.
    #[test]
    fn the_mtp_draft_context_is_summed_with_the_target() {
        let measured = collect(QWEN38_MTP_REPORT);

        // Two `output buffer size` lines, one per context.
        assert_eq!(measured.output_bytes, 2 * (3.79 * MIB as f64) as u64);
        // The draft context's own 32 MiB KV cache is included.
        assert!(measured.kv_bytes > (2992.50 * MIB as f64) as u64 + (512.0 * MIB as f64) as u64);
    }

    /// Decimals matter: 3185.48 MiB truncated to 3185 loses 500 KB, and the
    /// error compounds across buffers.
    #[test]
    fn fractional_sizes_survive() {
        let measured = collect("load_tensors: MTL0_Mapped model buffer size =  3185.48 MiB");
        assert_eq!(measured.weights_bytes, (3185.48 * MIB as f64) as u64);
        assert_ne!(measured.weights_bytes, 3185 * MIB);
    }

    #[test]
    fn other_units_are_understood() {
        let measured = collect(
            "load_tensors: CPU model buffer size = 2.00 GiB\n\
             sched_reserve: CPU compute buffer size = 512.00 KiB",
        );
        assert_eq!(measured.weights_bytes, 2 * 1024 * MIB);
        assert_eq!(measured.compute_bytes, 512 * 1024);
    }

    /// A truncated or format-changed report must be recognisable as unusable
    /// rather than quietly calibrating against a fraction of the real cost.
    #[test]
    fn a_partial_report_is_marked_incomplete() {
        let measured = collect("load_tensors: CPU model buffer size = 100.00 MiB");
        assert!(!measured.complete);
        assert_eq!(measured.weights_bytes, 100 * MIB);
        assert_eq!(measured.kv_bytes, 0);
    }

    #[test]
    fn unrelated_output_is_ignored() {
        let measured = collect(
            "srv  llama_server: listening on http://127.0.0.1:8080\n\
             print_info: n_ctx_train = 262144\n\
             slot launch_slot_: id 0 | task 0 | processing task",
        );
        assert_eq!(measured, MeasuredFootprint::default());
        assert!(!measured.complete);
    }

    // ── Device / host split and placement ────────────────────────────────
    //
    // Whole llama-server logs from the 2026-11-10 measurement runs (Gemma 4
    // 26B-A4B UD-Q4_K_M at the app's topology, 7 slots × 8192, on a card
    // with ~7.2 GiB free). Verbatim apart from two placeholders: `<REPO>`
    // for the checkout path and, in the two RTX Spark logs, `<GPU>` for the
    // device name. Kept as files because one spilled load prints a `model
    // buffer size` line per layer.

    const METAL_EXPERT_SPILL: &str =
        include_str!("../../tests-fixtures/llama_logs/metal_expert_spill.log");
    const CUDA_DENSE_SPILL: &str =
        include_str!("../../tests-fixtures/llama_logs/cuda_dense_spill.log");
    const CUDA_EXPERT_SPILL: &str =
        include_str!("../../tests-fixtures/llama_logs/cuda_expert_spill.log");
    const N1X_FULL: &str = include_str!("../../tests-fixtures/llama_logs/n1x_full.log");
    const N1X_CPU_MOE_PINNED: &str =
        include_str!("../../tests-fixtures/llama_logs/n1x_cpu_moe_pinned.log");

    fn mib(value: f64) -> u64 {
        (value * MIB as f64) as u64
    }

    /// Per-buffer truncation to whole bytes makes a sum of ~100 lines differ
    /// from the rounded figure by a few hundred bytes at most.
    fn assert_close(actual: u64, expected_mib: f64) {
        let expected = mib(expected_mib);
        assert!(
            actual.abs_diff(expected) < MIB,
            "{actual} bytes is not ~{expected_mib} MiB"
        );
    }

    /// The 5090 holding a simulated 8 GB card, with a q8_0 KV cache: every
    /// layer on the GPU, 28 of 31 layers' experts in `CPU_Mapped` RAM.
    #[test]
    fn a_cuda_expert_spill_splits_into_device_and_host() {
        let measured = collect(CUDA_EXPERT_SPILL);
        assert!(measured.complete);
        assert_eq!(measured.placement, Placement::ExpertSpill);
        // CUDA0: 3807.09 weights + 595.00 + 1115.62 KV + 497.03 compute.
        assert_close(measured.device_bytes, 6014.74);
        // The rest — experts, the input embedding, pinned scratch — is RAM.
        assert_eq!(measured.host_bytes, measured.total_bytes() - measured.device_bytes);
        assert_close(measured.host_bytes, 13128.50);
        // 18.7 GiB: what the old accounting recorded as one figure and judged
        // against 8 GB of VRAM.
        assert_close(measured.total_bytes(), 19143.24);
    }

    /// Same card, default f16 KV cache: dense weights alone no longer fit, so
    /// llama.cpp leaves 4 whole layers on the CPU — and their KV cache with
    /// them, which is why the split is read per buffer and not per category.
    #[test]
    fn a_cuda_dense_spill_is_read_from_the_offloaded_line() {
        let measured = collect(CUDA_DENSE_SPILL);
        assert!(measured.complete);
        assert_eq!(measured.placement, Placement::DenseSpill);
        // CUDA0: 2694.60 weights + 1120.00 + 1764.00 KV + 324.87 compute.
        assert_close(measured.device_bytes, 5903.47);
        // `CPU KV buffer size = 336.00 MiB` counts as KV and as host memory.
        assert_eq!(measured.kv_bytes, mib(1120.0) + mib(336.0) + mib(1764.0));
        assert_close(measured.host_bytes, 14575.68);
    }

    /// Metal reports the same spill through different buffers: the experts
    /// arrive as `CPU_Mapped` plus a `CPU_REPACK` copy, and the GPU's share as
    /// `MTL0_Mapped`, which is device memory despite the name.
    #[test]
    fn a_metal_expert_spill_counts_mapped_metal_buffers_as_device() {
        let measured = collect(METAL_EXPERT_SPILL);
        assert!(measured.complete);
        assert_eq!(measured.placement, Placement::ExpertSpill);
        // MTL0: 595.00 + 1115.62 KV + 515.22 compute, plus 3807.14 of
        // MTL0_Mapped weights — the fitter's own "6032 MiB used".
        assert_close(measured.device_bytes, 6032.98);
        // CPU_Mapped + the 7619.93 MiB CPU_REPACK buffer + CPU scratch.
        assert_close(measured.host_bytes, 13139.63);
        assert_eq!(measured.device_bytes + measured.host_bytes, measured.total_bytes());
    }

    /// RTX Spark with a 12 GB carve-out: the whole model is GPU-addressable.
    /// The 748 MiB in `CUDA_Host` is the input embedding, which llama.cpp
    /// keeps in RAM on every load — host bytes without any spill, the reason
    /// placement is never derived from a byte ratio.
    #[test]
    fn a_full_load_still_has_host_bytes() {
        let measured = collect(N1X_FULL);
        assert!(measured.complete);
        assert_eq!(measured.placement, Placement::Full);
        assert_eq!(
            measured.device_bytes,
            mib(16147.43) + mib(1120.0) + mib(2100.0) + mib(154.31)
        );
        assert_eq!(measured.host_bytes, mib(748.0) + mib(7.0) + mib(31.90));
    }

    /// `--cpu-moe` on the N1X: 14.4 GiB of experts in pinned `CUDA_Host`
    /// memory. The load died right after (see `engine_error`), so the report
    /// is incomplete — but the split is already right. The fitter prints "no
    /// changes needed" under that flag, so this log carries no spill line; the
    /// app never passes the flag.
    #[test]
    fn pinned_host_buffers_are_host_memory() {
        let measured = collect(N1X_CPU_MOE_PINNED);
        assert!(!measured.complete);
        assert_eq!(measured.device_bytes, mib(2459.27));
        assert_eq!(measured.host_bytes, mib(14436.14));
        assert_eq!(measured.placement, Placement::Full);
    }

    /// An ordinary Mac load: nothing spilled, and the split still adds up.
    #[test]
    fn a_plain_metal_load_is_full() {
        let measured = collect(QWEN38_MTP_REPORT_B12242);
        // The draft head prints its own `offloaded` line; the first one, the
        // main model's, is the one that counts.
        assert_eq!(measured.placement, Placement::Full);
        assert_eq!(measured.device_bytes + measured.host_bytes, measured.total_bytes());
        assert!(measured.host_bytes >= 2 * mib(994.63));
    }

    /// Older captures have no placement lines at all.
    #[test]
    fn a_log_without_placement_lines_reads_as_unknown() {
        assert_eq!(collect(E2B_REPORT).placement, Placement::Unknown);
        assert_eq!(collect(E2B_REPORT).host_bytes, mib(1804.0) + mib(4.0) + mib(26.52));
    }

    /// A backend this code has never heard of must not fall out of both
    /// totals.
    #[test]
    fn an_unknown_backend_counts_as_device() {
        let measured = collect(
            "load_tensors:     Vulkan0 model buffer size =  100.00 MiB\n\
             load_tensors:    NewGPU7 model buffer size =   50.00 MiB\n\
             load_tensors: model buffer size = 25.00 MiB\n\
             load_tensors:  ROCm_Host model buffer size =   10.00 MiB",
        );
        assert_eq!(measured.device_bytes, 175 * MIB);
        assert_eq!(measured.host_bytes, 10 * MIB);
    }

    /// The history file is read back by builds that add fields and written by
    /// builds that did not have them. Neither direction may fail a record.
    #[test]
    fn footprints_from_before_the_split_still_parse() {
        let legacy = r#"{"weights_bytes":10,"kv_bytes":2,"compute_bytes":1,"output_bytes":0,"complete":true}"#;
        let parsed: MeasuredFootprint = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.total_bytes(), 13);
        assert_eq!(parsed.device_bytes, 0);
        assert_eq!(parsed.placement, Placement::Unknown);

        let newer = r#"{"weights_bytes":10,"complete":true,"placement":"cache_spill","later_field":7}"#;
        let parsed: MeasuredFootprint = serde_json::from_str(newer).unwrap();
        assert_eq!(parsed.placement, Placement::Unknown);

        let text = serde_json::to_string(&collect(CUDA_EXPERT_SPILL)).unwrap();
        assert!(text.contains(r#""placement":"expert_spill""#));
    }

    // ── Prompt sizing ────────────────────────────────────────────────────

    fn observe_prompts(lines: &[&str]) -> PromptSizeObserver {
        let mut observer = PromptSizeObserver::new();
        for line in lines {
            observer.observe(line);
        }
        observer
    }

    /// Verbatim shape from a real run. Each dialogue slot belongs to one
    /// character, so a per-slot peak is a per-character prompt cost.
    #[test]
    fn per_slot_prompt_peaks_come_from_the_timing_lines() {
        let observer = observe_prompts(&[
            "slot print_timing: id  3 | task 0 | prompt eval time =     490.00 ms /    30 tokens (   16.33 ms per token,    61.22 tokens per second)",
            "slot print_timing: id  3 | task 4 | prompt eval time =    2100.00 ms /  4100 tokens (    0.51 ms per token,  1952.38 tokens per second)",
            "slot print_timing: id  4 | task 7 | prompt eval time =     600.00 ms /   900 tokens (    0.67 ms per token,  1500.00 tokens per second)",
        ]);

        let peaks = observer.peaks();
        assert_eq!(peaks.len(), 2);
        // Highest first, and each slot keeps its own maximum rather than its
        // most recent value.
        assert_eq!(peaks[0].slot, 3);
        assert_eq!(peaks[0].prompt_tokens, 4100);
        assert_eq!(peaks[1].slot, 4);
        assert_eq!(peaks[1].prompt_tokens, 900);
        assert_eq!(observer.peak_tokens(), 4100);
    }

    #[test]
    fn generation_timings_are_not_mistaken_for_prompts() {
        let observer = observe_prompts(&[
            "slot print_timing: id  3 | task 0 |        eval time =    2163.11 ms /   150 tokens (   14.42 ms per token,    69.34 tokens per second)",
            "slot print_timing: id  3 | task 0 |       total time =    2653.11 ms /   180 tokens",
            "slot print_timing: id  6 | task 0 | draft acceptance = 1.00000 (  120 accepted /   120 generated), mean len =  5.00",
        ]);
        assert_eq!(observer.peak_tokens(), 0);
        assert!(observer.peaks().is_empty());
    }

    #[test]
    fn an_observer_that_has_seen_nothing_reports_nothing() {
        assert_eq!(PromptSizeObserver::new().peak_tokens(), 0);
    }

    #[test]
    fn totals_split_into_weights_kv_and_overhead() {
        let measured = collect(E2B_REPORT);
        assert_eq!(
            measured.total_bytes(),
            measured.weights_bytes + measured.kv_bytes + measured.overhead_bytes()
        );
        // Overhead is what the estimator has to approximate: here ~148 MiB.
        assert!((140 * MIB..160 * MIB).contains(&measured.overhead_bytes()));
    }
}
