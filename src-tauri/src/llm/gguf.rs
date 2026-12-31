//! Minimal GGUF header reader: KV-cache VRAM estimation and file-role
//! classification.
//!
//! Reads just the metadata key/value section of a GGUF file (never tensor
//! data). Two consumers:
//!
//! 1. **Geometry** — [`read_kv_geometry`] extracts attention geometry to
//!    estimate per-slot KV cache cost:
//!
//!    ```text
//!    kv_bytes_per_token = 2 (K+V) × block_count × head_count_kv × head_dim × 2 (f16)
//!    ```
//!
//!    Used by the settings UI to show "each character slot ≈ N MB" next to
//!    the Max Character Slots option. Estimation only — llama-server may
//!    quantize the KV cache or pad context, so treat results as ballpark.
//!
//! 2. **Role** — [`read_model_identity`] + [`classify`] answer "what *is*
//!    this file": a chat model, a vision projector (mmproj), or a draft/MTP
//!    head. This is the single source of truth for which GGUFs may be
//!    offered as chat models, replacing filename-prefix guessing. Filenames
//!    are unreliable: an unsloth repo ships its projector as bare
//!    `mmproj-F16.gguf` (no model name at all) and its MTP head both as
//!    `MTP/mtp-<model>-Q8_0.gguf` and as a byte-identical top-level
//!    `mtp-<model>.gguf`.
//!
//! Both walk the same parser. The walk stops early (see `MAX_SCAN_BYTES`)
//! because every key either reader needs appears in the first ~2 KB, long
//! before the multi-megabyte `tokenizer.ggml.tokens` array — which is what
//! makes classifying a *remote* file over a 2 KB HTTP range request work
//! with the identical code path ([`read_identity_from_header`]).
//!
//! Download installation separately uses [`validate_download`] to walk the
//! complete metadata/tensor table and check every tensor's on-disk bounds.
//! It does not load weights or change the fast identity/geometry scan limit.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read, Seek};
use std::path::Path;

const GGUF_MAGIC: u32 = 0x4655_4747; // "GGUF" little-endian

// GGUF metadata value types (spec: ggml/docs/gguf.md)
const T_UINT8: u32 = 0;
const T_INT8: u32 = 1;
const T_UINT16: u32 = 2;
const T_INT16: u32 = 3;
const T_UINT32: u32 = 4;
const T_INT32: u32 = 5;
const T_FLOAT32: u32 = 6;
const T_BOOL: u32 = 7;
const T_STRING: u32 = 8;
const T_ARRAY: u32 = 9;
const T_UINT64: u32 = 10;
const T_INT64: u32 = 11;
const T_FLOAT64: u32 = 12;

/// Full on-disk structure check for installation. Unlike the identity reader,
/// truncation is an error and every tensor must fit in the file. No weights
/// are loaded into RAM. A publisher checksum is still required for content
/// integrity; this verifies the container, not engine/model compatibility.
pub fn validate_download(path: &Path) -> Result<(), String> {
    let table = read_tensor_table(path)?;
    let mut ranges: Vec<(u64, u64)> = table
        .tensors
        .iter()
        .map(|tensor| (tensor.offset, tensor.bytes))
        .collect();
    ranges.sort_unstable();
    let mut previous_end = 0;
    for (offset, len) in ranges {
        let end = offset
            .checked_add(len)
            .ok_or("GGUF tensor range overflow")?;
        if offset < previous_end || end > table.file_size - table.data_start {
            return Err("GGUF tensors overlap or extend past the end of the file".into());
        }
        previous_end = end;
    }
    Ok(())
}

/// One entry of a GGUF tensor table.
struct TensorInfo {
    name: String,
    /// Offset into the tensor-data section.
    offset: u64,
    /// On-disk size, from the dimensions and the type's block layout.
    bytes: u64,
}

struct TensorTable {
    tensors: Vec<TensorInfo>,
    /// Where the tensor-data section starts in the file.
    data_start: u64,
    file_size: u64,
}

/// Walk a complete GGUF file's metadata and tensor table. No weights are
/// read. Every structural fault — truncation included — is an error.
fn read_tensor_table(path: &Path) -> Result<TensorTable, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let file_size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut r = Reader::new(BufReader::new(file));
    if r.u32()? != GGUF_MAGIC {
        return Err("Not a GGUF file (bad magic)".into());
    }
    if !(2..=3).contains(&r.u32()?) {
        return Err("Unsupported GGUF version".into());
    }
    let tensors = r.u64()?;
    let keys = r.u64()?;
    if tensors == 0 || tensors > 1_000_000 || keys > 10_000_000 {
        return Err("Invalid GGUF tensor/metadata count".into());
    }
    let mut alignment = 32u64;
    for _ in 0..keys {
        let key = r.string()?;
        let ty = r.u32()?;
        if key == "general.alignment" {
            if ty != T_UINT32 {
                return Err("Invalid GGUF alignment type".into());
            }
            alignment = r.u32()? as u64;
            if !alignment.is_power_of_two() || alignment > 1024 * 1024 {
                return Err("Invalid GGUF alignment".into());
            }
        } else {
            r.skip_verified_value(ty, file_size, 0)?;
        }
    }
    let mut table = Vec::with_capacity(tensors as usize);
    for _ in 0..tensors {
        let name = r.string()?;
        let dims = r.u32()?;
        if !(1..=4).contains(&dims) {
            return Err("Invalid GGUF tensor dimensions".into());
        }
        let mut elements = 1u64;
        let mut width = 0;
        for d in 0..dims {
            let size = r.u64()?;
            if size == 0 {
                return Err("Empty GGUF tensor dimension".into());
            }
            if d == 0 {
                width = size;
            }
            elements = elements
                .checked_mul(size)
                .ok_or("GGUF tensor size overflow")?;
        }
        let ty = r.u32()?;
        let offset = r.u64()?;
        if offset % alignment != 0 {
            return Err("Unaligned GGUF tensor offset".into());
        }
        let (block, bytes) =
            gguf_type_size(ty).ok_or_else(|| format!("Unsupported GGUF tensor type {ty}"))?;
        if width % block != 0 {
            return Err("Invalid GGUF quantized row width".into());
        }
        let len = (elements / block)
            .checked_mul(bytes)
            .ok_or("GGUF tensor byte size overflow")?;
        table.push(TensorInfo {
            name,
            offset,
            bytes: len,
        });
    }
    let start = r
        .pos
        .checked_add(alignment - 1)
        .ok_or("GGUF data offset overflow")?
        / alignment
        * alignment;
    if start > file_size {
        return Err("Truncated GGUF tensor table".into());
    }
    Ok(TensorTable {
        tensors: table,
        data_start: start,
        file_size,
    })
}

/// Where a model's weight bytes go when llama.cpp loads it onto a graphics
/// card with its own VRAM.
///
/// Three groups matter, and the rest ("dense": attention, norms, a dense
/// feed-forward) always wants the card:
///
/// * **Experts** — a Mixture-of-Experts model's `ffn_*_exps` tensors, most of
///   its file. These are what the fitter moves to system RAM when the card is
///   too small.
/// * **Input embeddings** — `token_embd` and Gemma's `per_layer_token_embd`.
///   llama.cpp keeps the input layer in RAM on *every* load, which is why a
///   fully offloaded Gemma 4 E4B still has half its weights on the host.
/// * **The tied output head** — when a model has no `output.weight` of its
///   own, `token_embd` is loaded a second time, on the card, as the output
///   projection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct WeightSplit {
    pub expert_bytes: u64,
    /// Always in system RAM.
    pub host_input_bytes: u64,
    /// The part of the input embeddings that is *also* on the card.
    pub device_input_bytes: u64,
}

/// `blk.N.ffn_gate_up_exps.weight` and its siblings — the tensors
/// llama.cpp's own MoE handling matches (`ffn_(up|down|gate|gate_up)_(ch|)exps`).
/// A shared expert (`_shexp`) is dense: it runs for every token.
fn is_expert_tensor(name: &str) -> bool {
    let mut parts = name.split('.');
    if parts.next() != Some("blk") {
        return false;
    }
    let _layer = parts.next();
    let Some(stem) = parts.next().and_then(|part| part.strip_prefix("ffn_")) else {
        return false;
    };
    let Some(role) = stem
        .strip_suffix("_chexps")
        .or_else(|| stem.strip_suffix("_exps"))
    else {
        return false;
    };
    matches!(role, "gate_up" | "gate" | "up" | "down")
}

/// [`read_weight_split`], remembered for the life of the process.
///
/// The model pickers ask about every installed file each time they open, and
/// a file's tensor table does not change under the same name and size.
pub fn weight_split_cached(path: &Path, file_bytes: u64) -> Option<WeightSplit> {
    static SPLITS: std::sync::Mutex<Option<HashMap<(std::path::PathBuf, u64), Option<WeightSplit>>>> =
        std::sync::Mutex::new(None);
    let key = (path.to_path_buf(), file_bytes);
    if let Ok(mut splits) = SPLITS.lock() {
        if let Some(known) = splits.get_or_insert_with(HashMap::new).get(&key) {
            return *known;
        }
    }
    let split = read_weight_split(path).ok();
    if let Ok(mut splits) = SPLITS.lock() {
        splits.get_or_insert_with(HashMap::new).insert(key, split);
    }
    split
}

/// The exact split for a file on disk, from its tensor table.
///
/// Walks the whole metadata section (the vocabulary included) but no tensor
/// data — about 50 ms for a 20 GB model, measured.
pub fn read_weight_split(path: &Path) -> Result<WeightSplit, String> {
    let table = read_tensor_table(path)?;
    let mut split = WeightSplit {
        expert_bytes: 0,
        host_input_bytes: 0,
        device_input_bytes: 0,
    };
    let mut token_embd_bytes = 0;
    let mut has_own_output_head = false;
    for tensor in &table.tensors {
        match tensor.name.as_str() {
            "token_embd.weight" => {
                token_embd_bytes = tensor.bytes;
                split.host_input_bytes += tensor.bytes;
            }
            "per_layer_token_embd.weight" => split.host_input_bytes += tensor.bytes,
            "output.weight" => has_own_output_head = true,
            name if is_expert_tensor(name) => split.expert_bytes += tensor.bytes,
            _ => {}
        }
    }
    if !has_own_output_head {
        split.device_input_bytes = token_embd_bytes;
    }
    Ok(split)
}

// ggml/include/ggml.h enum + ggml-common.h block layouts in upstream llama.cpp
// at the tag pinned in src-tauri/LLAMA_VERSION. Keep this table paired with
// engine type additions.
fn gguf_type_size(ty: u32) -> Option<(u64, u64)> {
    Some(match ty {
        0 | 26 => (1, 4),
        1 | 25 | 30 => (1, 2),
        24 => (1, 1),
        27 | 28 => (1, 8),
        2 | 20 => (32, 18),
        3 => (32, 20),
        6 => (32, 22),
        7 => (32, 24),
        8 => (32, 34),
        9 => (32, 36),
        10 => (256, 84),
        11 => (256, 110),
        12 => (256, 144),
        13 => (256, 176),
        14 => (256, 210),
        15 => (256, 292),
        16 => (256, 66),
        17 => (256, 74),
        18 => (256, 98),
        19 => (256, 50),
        21 => (256, 110),
        22 => (256, 82),
        23 => (256, 136),
        29 => (256, 56),
        34 => (256, 54),
        35 => (256, 66),
        39 => (32, 17),
        40 => (64, 36),
        41 => (128, 18),
        _ => return None,
    })
}

impl<R: Read + Seek> Reader<R> {
    fn skip_bounded(&mut self, n: u64, file_size: u64) -> Result<(), String> {
        let end = self
            .pos
            .checked_add(n)
            .filter(|end| *end <= file_size)
            .ok_or("Truncated GGUF metadata")?;
        // Relative, so a buffered reader keeps its buffer: the vocabulary is
        // a quarter of a million short strings, and an absolute seek per
        // string would discard and refill the buffer each time.
        let step = i64::try_from(n).map_err(|_| "GGUF metadata value too large")?;
        self.inner.seek_relative(step).map_err(|e| e.to_string())?;
        self.pos = end;
        Ok(())
    }
    fn skip_verified_value(&mut self, ty: u32, file_size: u64, depth: u8) -> Result<(), String> {
        if let Some(size) = Self::scalar_size(ty) {
            return self.skip_bounded(size, file_size);
        }
        match ty {
            T_STRING => {
                let len = self.u64()?;
                self.skip_bounded(len, file_size)
            }
            T_ARRAY if depth < 4 => {
                let elem = self.u32()?;
                let count = self.u64()?;
                if let Some(size) = Self::scalar_size(elem) {
                    self.skip_bounded(
                        size.checked_mul(count).ok_or("GGUF array size overflow")?,
                        file_size,
                    )
                } else {
                    if count > file_size.saturating_sub(self.pos) / 8 {
                        return Err("Truncated GGUF array".into());
                    }
                    for _ in 0..count {
                        self.skip_verified_value(elem, file_size, depth + 1)?;
                    }
                    Ok(())
                }
            }
            _ => Err("Invalid GGUF metadata value type or array nesting".into()),
        }
    }
}

/// Attention geometry extracted from a GGUF header.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct GgufKvGeometry {
    pub architecture: String,
    pub block_count: u64,
    pub head_count: u64,
    /// KV heads on the first layer. Representative only — see
    /// [`Self::kv_cache_bytes`] for why a single number cannot describe an
    /// interleaved-attention model.
    pub head_count_kv: u64,
    /// Per-head key/value dimension (key_length if present, else
    /// embedding_length / head_count).
    pub head_dim: u64,
    /// KV bytes per token summed over full-attention layers only. Scales with
    /// the whole context.
    pub full_bytes_per_token: u64,
    /// KV bytes per token summed over sliding-window layers. Scales with the
    /// window, not the context.
    pub swa_bytes_per_token: u64,
    /// Sliding-window span, when the architecture interleaves SWA layers.
    pub sliding_window: Option<u64>,
    pub full_layers: u64,
    pub swa_layers: u64,
    /// Hybrid models (Qwen3.5/3.8 `qwen35`, …): layers that keep a fixed-size
    /// recurrent state per sequence instead of a KV cache.
    #[serde(default)]
    pub recurrent_layers: u64,
    /// That recurrent state, summed over those layers, for one sequence.
    /// Constant in context length, but allocated per slot.
    #[serde(default)]
    pub recurrent_bytes_per_seq: u64,
    /// Experts per Mixture-of-Experts block (`{arch}.expert_count`); zero for
    /// a dense model. A MoE model's expert tensors are what llama.cpp's
    /// fitter can move to system RAM when the graphics card is too small.
    #[serde(default)]
    pub expert_count: u64,
    // The rest are parameter-count inputs for [`Self::estimated_split`]. All
    // zero when absent — from a header that lacks the key, or an entry
    // cached before the field existed.
    /// `{arch}.embedding_length`.
    #[serde(default)]
    pub embedding_length: u64,
    /// `{arch}.embedding_length_out` — a draft head's output width, which
    /// must equal its base model's `embedding_length` ([`draft_pairs_with`]).
    /// Zero on anything else.
    #[serde(default)]
    pub embedding_length_out: u64,
    /// `{arch}.feed_forward_length` — the dense feed-forward width.
    #[serde(default)]
    pub feed_forward_length: u64,
    /// `{arch}.expert_feed_forward_length` — one expert's width.
    #[serde(default)]
    pub expert_feed_forward_length: u64,
    /// `{arch}.leading_dense_block_count` — blocks before the first MoE one.
    #[serde(default)]
    pub leading_dense_block_count: u64,
    /// `{arch}.embedding_length_per_layer_input` (Gemma 4 E-series): width of
    /// the per-layer input embedding, one slice per block.
    #[serde(default)]
    pub per_layer_input_length: u64,
    /// Length of `tokenizer.ggml.tokens`; zero when the header slice stopped
    /// short of it.
    #[serde(default)]
    pub vocab_size: u64,
    /// Summed over the attention layers: the combined output width of the
    /// four projections, `(head_count + kv_heads) × (key + value length)`.
    /// Times `embedding_length` it is the attention parameter count. Per
    /// layer because both the KV head count and the head width vary down an
    /// interleaved-attention stack (Gemma 4 26B: 8 heads × 256 on window
    /// layers, 2 × 512 on full ones).
    #[serde(default)]
    pub attention_width: u64,
}

impl GgufKvGeometry {
    /// Whether this is a Mixture-of-Experts model.
    pub fn is_moe(&self) -> bool {
        self.expert_count > 0
    }

    /// Estimate a file's [`WeightSplit`] from its header alone.
    ///
    /// For a model that is not on disk the tensor table is out of reach — it
    /// sits megabytes in, behind the vocabulary — but the header says how
    /// many parameters each group has, and the file's size is known.
    ///
    /// A group's bytes are its **share of the parameters times the file
    /// size** (never `parameters × the label's bits`: K-quants keep
    /// `ffn_down_exps` a step above the label), with one correction. Dynamic
    /// quants store everything that is *not* an expert at 8 bits — on Gemma 4
    /// 26B-A4B UD-Q4_K_M the dense tensors and the token embedding are all
    /// `Q8_0` while the experts average about 5 — so a plain share puts the
    /// card's part a gigabyte too low. Each group therefore takes whichever
    /// of the two readings is the cautious one:
    ///
    /// * dense weights and the token embedding (both end up on the card): the
    ///   **larger** of share and 8-bit;
    /// * the per-layer input embedding (never on the card, so it is
    ///   subtracted from the card's load): the **smaller**;
    /// * experts: what is left of the file.
    ///
    /// A tied output head is assumed, which also errs toward the card.
    /// Against the tensor tables of the two 26B-A4B files on hand the expert
    /// figure is within 1 %; the real-file test allows 10.
    ///
    /// `None` when the header did not carry the widths (nothing to scale).
    pub fn estimated_split(&self, file_bytes: u64) -> Option<WeightSplit> {
        let embd = self.embedding_length;
        if embd == 0 || self.block_count == 0 {
            return None;
        }
        let blocks = self.block_count as f64;
        let embd = embd as f64;
        let attention = embd * self.attention_width as f64;
        // gate, up, down.
        let dense_ffn = 3.0 * self.feed_forward_length as f64 * embd;
        let moe_blocks = self
            .block_count
            .saturating_sub(self.leading_dense_block_count) as f64;
        let experts = if self.expert_count > 0 {
            moe_blocks
                * 3.0
                * self.expert_feed_forward_length as f64
                * embd
                * self.expert_count as f64
        } else {
            0.0
        };
        let router = moe_blocks * embd * self.expert_count as f64;
        let token_embd = self.vocab_size as f64 * embd;
        let per_layer_embd =
            self.vocab_size as f64 * self.per_layer_input_length as f64 * blocks;

        let dense = attention + blocks * dense_ffn + router;
        let total = dense + experts + token_embd + per_layer_embd;
        if total <= 0.0 {
            return None;
        }
        let share = |parameters: f64| parameters / total * file_bytes as f64;
        // Q8_0 packs 32 weights into 34 bytes.
        let at_8_bit = |parameters: f64| parameters * 34.0 / 32.0;

        let file = file_bytes as f64;
        let token_bytes = share(token_embd).max(at_8_bit(token_embd)).min(file);
        let per_layer_bytes = share(per_layer_embd).min(at_8_bit(per_layer_embd));
        let dense_bytes = share(dense).max(at_8_bit(dense));
        let expert_bytes = if experts > 0.0 {
            (file - dense_bytes - token_bytes - per_layer_bytes).max(0.0)
        } else {
            0.0
        };
        Some(WeightSplit {
            expert_bytes: expert_bytes as u64,
            host_input_bytes: (token_bytes + per_layer_bytes).min(file) as u64,
            device_input_bytes: token_bytes as u64,
        })
    }

    /// KV cache bytes for **one** slot at the given context length.
    ///
    /// Not `bytes_per_token × ctx`, because on an interleaved-attention model
    /// most layers never grow past their window. Gemma 4 12B is the worked
    /// example: of 48 layers, 40 are sliding-window (8 KV heads, 256-wide) and
    /// capped at `window + batch` cells, while the 8 full-attention layers
    /// carry just **one** KV head at 512 wide and scale with the full context.
    /// Treating every layer as full-attention with the first layer's head
    /// count overstates that model by more than 10×, which is the difference
    /// between "recommended" and "won't fit" for a 24 GB machine.
    ///
    /// Verified against llama-server's own report at 7 slots × 8192 ctx:
    /// 896 MiB non-SWA + 3360 MiB SWA, i.e. 608 MiB per slot.
    ///
    /// On a hybrid model this also includes the slot's recurrent state: like
    /// the KV cache it is per-sequence memory, and on Qwen3.8 it outweighs it.
    pub fn kv_cache_bytes(&self, per_slot_ctx: u32, n_batch: u32) -> u64 {
        let full = self
            .full_bytes_per_token
            .saturating_mul(per_slot_ctx as u64);
        // llama.cpp sizes the window cache at `n_swa + n_batch` cells.
        let swa_cells = match self.sliding_window {
            Some(window) => window
                .saturating_add(n_batch as u64)
                .min(per_slot_ctx as u64),
            None => per_slot_ctx as u64,
        };
        full + self.swa_bytes_per_token.saturating_mul(swa_cells) + self.recurrent_bytes_per_seq
    }
}

struct Reader<R: Read> {
    inner: R,
    /// Bytes consumed so far. Drives the `MAX_SCAN_BYTES` early exit — the
    /// stream is a generic `Read`, so there is no `stream_position()`.
    pos: u64,
}

impl<R: Read> Reader<R> {
    fn new(inner: R) -> Self {
        Self { inner, pos: 0 }
    }

    fn u32(&mut self) -> Result<u32, String> {
        let mut buf = [0u8; 4];
        self.inner
            .read_exact(&mut buf)
            .map_err(|e| format!("GGUF read error: {e}"))?;
        self.pos += 4;
        Ok(u32::from_le_bytes(buf))
    }

    fn u64(&mut self) -> Result<u64, String> {
        let mut buf = [0u8; 8];
        self.inner
            .read_exact(&mut buf)
            .map_err(|e| format!("GGUF read error: {e}"))?;
        self.pos += 8;
        Ok(u64::from_le_bytes(buf))
    }

    fn skip(&mut self, n: u64) -> Result<(), String> {
        // BufReader has no cheap seek over a generic Read; consume in chunks.
        let mut remaining = n;
        let mut buf = [0u8; 4096];
        while remaining > 0 {
            let take = remaining.min(buf.len() as u64) as usize;
            self.inner
                .read_exact(&mut buf[..take])
                .map_err(|e| format!("GGUF skip error: {e}"))?;
            remaining -= take as u64;
            self.pos += take as u64;
        }
        Ok(())
    }

    fn string(&mut self) -> Result<String, String> {
        let len = self.u64()?;
        if len > 64 * 1024 {
            return Err(format!("GGUF string too long: {len}"));
        }
        let mut buf = vec![0u8; len as usize];
        self.inner
            .read_exact(&mut buf)
            .map_err(|e| format!("GGUF read error: {e}"))?;
        self.pos += len;
        Ok(String::from_utf8_lossy(&buf).into_owned())
    }

    /// Size in bytes of a scalar value of the given type, if fixed-size.
    fn scalar_size(ty: u32) -> Option<u64> {
        match ty {
            T_UINT8 | T_INT8 | T_BOOL => Some(1),
            T_UINT16 | T_INT16 => Some(2),
            T_UINT32 | T_INT32 | T_FLOAT32 => Some(4),
            T_UINT64 | T_INT64 | T_FLOAT64 => Some(8),
            _ => None,
        }
    }

    /// Read a scalar numeric value as u64 (best effort; floats truncate).
    fn scalar_as_u64(&mut self, ty: u32) -> Result<u64, String> {
        let mut buf = [0u8; 8];
        let size = Self::scalar_size(ty).ok_or("not a scalar type")? as usize;
        self.inner
            .read_exact(&mut buf[..size])
            .map_err(|e| format!("GGUF read error: {e}"))?;
        self.pos += size as u64;
        let v = match ty {
            T_UINT8 | T_BOOL => buf[0] as u64,
            T_INT8 => buf[0] as i8 as i64 as u64,
            T_UINT16 => u16::from_le_bytes([buf[0], buf[1]]) as u64,
            T_INT16 => i16::from_le_bytes([buf[0], buf[1]]) as i64 as u64,
            T_UINT32 => u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as u64,
            T_INT32 => i32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as i64 as u64,
            T_FLOAT32 => f32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as u64,
            T_UINT64 | T_INT64 => u64::from_le_bytes(buf),
            T_FLOAT64 => f64::from_le_bytes(buf) as u64,
            _ => return Err("not a scalar type".to_string()),
        };
        Ok(v)
    }

    /// Skip a value of the given type without retaining it.
    fn skip_value(&mut self, ty: u32) -> Result<(), String> {
        if let Some(size) = Self::scalar_size(ty) {
            return self.skip(size);
        }
        match ty {
            T_STRING => {
                let len = self.u64()?;
                self.skip(len)
            }
            T_ARRAY => {
                let elem_ty = self.u32()?;
                let count = self.u64()?;
                if let Some(size) = Self::scalar_size(elem_ty) {
                    self.skip(size.saturating_mul(count))
                } else {
                    // Array of strings (or nested arrays — not produced in practice)
                    for _ in 0..count {
                        self.skip_value(elem_ty)?;
                    }
                    Ok(())
                }
            }
            other => Err(format!("Unknown GGUF value type: {other}")),
        }
    }
}

impl<R: Read> Reader<R> {
    /// Read an array value whole, keeping numeric elements up to
    /// `MAX_ARRAY_VALUES`.
    ///
    /// `head_count_kv` and `sliding_window_pattern` are per-layer arrays whose
    /// *individual* entries matter — an interleaved-attention model varies
    /// both down the stack — so a summary of the first element is not enough.
    /// The cap keeps a pathological array from being materialized; layer
    /// counts are in the hundreds at most.
    fn array_summary(&mut self) -> Result<KvValue, String> {
        let elem_ty = self.u32()?;
        let count = self.u64()?;
        if count == 0 {
            return Ok(KvValue::Arr {
                values: Vec::new(),
                count: 0,
            });
        }
        match Self::scalar_size(elem_ty) {
            Some(size) => {
                let keep = count.min(MAX_ARRAY_VALUES);
                let mut values = Vec::with_capacity(keep as usize);
                for _ in 0..keep {
                    values.push(self.scalar_as_u64(elem_ty)?);
                }
                self.skip(size.saturating_mul(count - keep))?;
                Ok(KvValue::Arr { values, count })
            }
            None => {
                for _ in 0..count {
                    self.skip_value(elem_ty)?;
                }
                Ok(KvValue::Arr {
                    values: Vec::new(),
                    count,
                })
            }
        }
    }

    /// Read only an array's element type and length, leaving its elements
    /// unread. The caller must stop parsing afterwards — the stream is now
    /// positioned mid-value.
    fn array_header(&mut self) -> Result<(u32, u64), String> {
        let elem_ty = self.u32()?;
        let count = self.u64()?;
        Ok((elem_ty, count))
    }
}

/// Stop walking the KV section after this many bytes.
///
/// Every key either reader needs lands in the first ~2 KB of every GGUF
/// measured (907–1876 B across chat models, projectors and MTP heads). The
/// budget bounds the cost of scanning a whole `models/` directory and lets
/// the same parser classify a small HTTP range read of a remote file.
const MAX_SCAN_BYTES: u64 = 512 * 1024;

/// Vocabulary lives here, and it is the last thing we read — see `collect_kvs`.
const TOKENS_KEY: &str = "tokenizer.ggml.tokens";

/// Where `collect_kvs` files the header's tensor count. The space keeps it
/// from ever colliding with a real key or matching a `.suffix` lookup.
const TENSOR_COUNT_KEY: &str = "header tensor_count";

/// Upper bound on numeric array elements retained per key. Comfortably above
/// any real layer count, far below the token vocabulary.
const MAX_ARRAY_VALUES: u64 = 4096;

/// A materialized GGUF metadata value — only the shapes these readers use.
#[derive(Debug, Clone)]
enum KvValue {
    Str(String),
    Num(u64),
    Arr { values: Vec<u64>, count: u64 },
}

type KvMap = HashMap<String, KvValue>;

/// Walk the KV section, materializing keys the predicate accepts and skipping
/// the rest.
///
/// Truncation is deliberately not an error: a short read — a 2 KB remote
/// header slice, say — returns everything collected so far. Only a bad
/// magic/version, meaning this is not a GGUF file at all, fails.
fn collect_kvs<R: Read>(inner: R, want: &dyn Fn(&str) -> bool) -> Result<KvMap, String> {
    let mut r = Reader::new(inner);

    if r.u32()? != GGUF_MAGIC {
        return Err("Not a GGUF file (bad magic)".to_string());
    }
    let version = r.u32()?;
    if !(2..=3).contains(&version) {
        return Err(format!("Unsupported GGUF version: {version}"));
    }
    let tensor_count = r.u64()?;
    let kv_count = r.u64()?;

    let mut out: KvMap = HashMap::new();
    // Not a metadata key: the tensor count from the fixed header, filed under
    // a name no GGUF key can have so the identity reader can see it.
    out.insert(TENSOR_COUNT_KEY.to_string(), KvValue::Num(tensor_count));

    for _ in 0..kv_count {
        if r.pos >= MAX_SCAN_BYTES {
            break;
        }
        // From here a short read means a truncated header rather than a
        // malformed file: keep whatever was collected.
        let (Ok(key), Ok(ty)) = (r.string(), r.u32()) else {
            break;
        };

        // The token array is megabytes long and every other key we need
        // precedes it, so read just its length (= vocabulary size) and stop.
        if key == TOKENS_KEY && ty == T_ARRAY {
            if let Ok((_, count)) = r.array_header() {
                out.insert(
                    key,
                    KvValue::Arr {
                        values: Vec::new(),
                        count,
                    },
                );
            }
            break;
        }

        if !want(&key) {
            if r.skip_value(ty).is_err() {
                break;
            }
            continue;
        }

        let value = match ty {
            T_STRING => r.string().map(KvValue::Str),
            T_ARRAY => r.array_summary(),
            _ => r.scalar_as_u64(ty).map(KvValue::Num),
        };
        match value {
            Ok(v) => {
                out.insert(key, v);
            }
            Err(_) => break,
        }
    }

    Ok(out)
}

fn as_num(value: &KvValue) -> Option<u64> {
    match value {
        KvValue::Num(n) => Some(*n),
        KvValue::Arr { values, .. } => values.first().copied(),
        KvValue::Str(_) => None,
    }
}

/// Per-layer values for a key that may be either a scalar (same for every
/// layer) or an array (one entry per layer).
fn per_layer(value: Option<&KvValue>, layers: u64) -> Vec<u64> {
    match value {
        Some(KvValue::Arr { values, .. }) if !values.is_empty() => {
            let mut out = values.clone();
            out.resize(layers as usize, *values.last().unwrap_or(&0));
            out
        }
        Some(KvValue::Num(n)) => vec![*n; layers as usize],
        _ => Vec::new(),
    }
}

fn as_str(value: &KvValue) -> Option<&str> {
    match value {
        KvValue::Str(s) => Some(s.as_str()),
        _ => None,
    }
}

/// Look up an architecture-prefixed key (`gemma4.block_count`), falling back
/// to any key with the same suffix for models whose metadata prefix differs
/// from `general.architecture`.
fn lookup<'a>(kv: &'a KvMap, arch: Option<&str>, suffix: &str) -> Option<&'a KvValue> {
    if let Some(arch) = arch {
        if let Some(value) = kv.get(&format!("{arch}{suffix}")) {
            return Some(value);
        }
    }
    kv.iter()
        .find(|(key, _)| key.ends_with(suffix))
        .map(|(_, value)| value)
}

fn architecture_of(kv: &KvMap) -> Option<&str> {
    kv.get("general.architecture").and_then(as_str)
}

fn geometry_wants(key: &str) -> bool {
    key == "general.architecture"
        || key.ends_with(".block_count")
        || key.ends_with(".attention.head_count")
        || key.ends_with(".attention.head_count_kv")
        || key.ends_with(".embedding_length")
        || key.ends_with(".embedding_length_out")
        || key.ends_with(".attention.key_length")
        || key.ends_with(".attention.value_length")
        || key.ends_with(".attention.key_length_swa")
        || key.ends_with(".attention.value_length_swa")
        || key.ends_with(".attention.sliding_window")
        || key.ends_with(".attention.sliding_window_pattern")
        || key.ends_with(".attention.shared_kv_layers")
        || key.ends_with(".nextn_predict_layers")
        || key.ends_with(".full_attention_interval")
        || key.ends_with(".ssm.conv_kernel")
        || key.ends_with(".ssm.inner_size")
        || key.ends_with(".ssm.state_size")
        || key.ends_with(".ssm.group_count")
        || key.ends_with(".expert_count")
        || key.ends_with(".feed_forward_length")
        || key.ends_with(".expert_feed_forward_length")
        || key.ends_with(".leading_dense_block_count")
        || key.ends_with(".embedding_length_per_layer_input")
}

/// Read attention geometry from a GGUF file header.
pub fn read_kv_geometry(path: &Path) -> Result<GgufKvGeometry, String> {
    let file = File::open(path).map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    let kv = collect_kvs(BufReader::new(file), &geometry_wants)?;
    geometry_from_kvs(&kv)
}

/// Read attention geometry from the leading bytes of a GGUF file.
///
/// Lets a model's KV cost be worked out before downloading it, from an HTTP
/// range request. Errors if the slice stopped short of the keys required.
pub fn read_kv_geometry_from_header(bytes: &[u8]) -> Result<GgufKvGeometry, String> {
    let kv = collect_kvs(bytes, &geometry_wants)?;
    geometry_from_kvs(&kv)
}

fn geometry_from_kvs(kv: &KvMap) -> Result<GgufKvGeometry, String> {
    let arch = architecture_of(kv);

    let block_count = lookup(kv, arch, ".block_count")
        .and_then(as_num)
        .ok_or("GGUF missing block_count")?;
    let head_count = lookup(kv, arch, ".attention.head_count")
        .and_then(as_num)
        .ok_or("GGUF missing attention.head_count")?;
    let head_count_kv = lookup(kv, arch, ".attention.head_count_kv")
        .and_then(as_num)
        .unwrap_or(head_count);
    let head_dim = match lookup(kv, arch, ".attention.key_length").and_then(as_num) {
        Some(k) if k > 0 => k,
        _ => {
            let emb = lookup(kv, arch, ".embedding_length")
                .and_then(as_num)
                .ok_or("GGUF missing embedding_length")?;
            if head_count == 0 {
                return Err("GGUF head_count is zero".to_string());
            }
            emb / head_count
        }
    };
    let value_dim = lookup(kv, arch, ".attention.value_length")
        .and_then(as_num)
        .filter(|v| *v > 0)
        .unwrap_or(head_dim);

    // Sliding-window layers use their own, usually narrower, head dimensions.
    let sliding_window = lookup(kv, arch, ".attention.sliding_window")
        .and_then(as_num)
        .filter(|w| *w > 0);
    let key_dim_swa = lookup(kv, arch, ".attention.key_length_swa")
        .and_then(as_num)
        .filter(|v| *v > 0)
        .unwrap_or(head_dim);
    let value_dim_swa = lookup(kv, arch, ".attention.value_length_swa")
        .and_then(as_num)
        .filter(|v| *v > 0)
        .unwrap_or(value_dim);

    // Both of these are per-layer arrays on interleaved-attention models and
    // plain scalars elsewhere.
    let heads_per_layer = per_layer(lookup(kv, arch, ".attention.head_count_kv"), block_count);
    // `true` marks a sliding-window layer; absent ⇒ every layer is full.
    let swa_pattern = per_layer(
        lookup(kv, arch, ".attention.sliding_window_pattern"),
        block_count,
    );

    const BYTES_PER_ELEMENT: u64 = 2; // f16 K and V

    // Layers at the top of the stack that reuse an earlier layer's cache
    // instead of allocating their own. Gemma 4's E-series leans on this
    // heavily — E2B declares 35 blocks but shares 20, so only 15 caches are
    // ever allocated, and counting all 35 overstates it by more than double.
    // Verified against llama-server: E2B reports exactly 3 full + 12 window
    // caches, i.e. `block_count - shared_kv_layers`.
    let shared_kv_layers = lookup(kv, arch, ".attention.shared_kv_layers")
        .and_then(as_num)
        .unwrap_or(0);
    // Embedded multi-token-prediction (MTP) heads are counted in block_count
    // but get no cache: Qwen3.8-27B declares 65 blocks with
    // `nextn_predict_layers = 1`, and llama-server reports `n_layer = 64`.
    let nextn_layers = lookup(kv, arch, ".nextn_predict_layers")
        .and_then(as_num)
        .unwrap_or(0);
    let owning_layers = block_count
        .saturating_sub(shared_kv_layers)
        .saturating_sub(nextn_layers)
        .max(1);

    // Hybrid attention/linear-attention models (Qwen3.5/3.8 `qwen35`): only
    // every Nth layer is attention and keeps a KV cache; llama.cpp marks layer
    // i recurrent when `(i + 1) % full_attention_interval != 0`. The others
    // hold an f32 recurrent state per sequence — a short-convolution window
    // `(conv_kernel - 1) × (inner + 2·groups·state)` plus the delta-rule state
    // `state × inner` — that does not grow with context. Counting every layer
    // as attention overstated Qwen3.8-27B's KV ~4× and marked a 14 GB model
    // "too large" on a 32 GB GPU.
    let full_attention_interval = lookup(kv, arch, ".full_attention_interval")
        .and_then(as_num)
        .filter(|n| *n > 0);
    let ssm = |suffix: &str| lookup(kv, arch, suffix).and_then(as_num).unwrap_or(0);
    let recurrent_bytes_per_layer = {
        let (conv, inner, state, groups) = (
            ssm(".ssm.conv_kernel"),
            ssm(".ssm.inner_size"),
            ssm(".ssm.state_size"),
            ssm(".ssm.group_count"),
        );
        let conv_state = conv.saturating_sub(1) * (inner + 2 * groups * state);
        (conv_state + state * inner) * 4 // f32
    };

    let (mut full_bytes_per_token, mut swa_bytes_per_token) = (0u64, 0u64);
    let (mut full_layers, mut swa_layers) = (0u64, 0u64);
    let (mut recurrent_layers, mut recurrent_bytes_per_seq) = (0u64, 0u64);
    for layer in 0..owning_layers as usize {
        if let Some(interval) = full_attention_interval {
            if (layer as u64 + 1) % interval != 0 {
                recurrent_layers += 1;
                recurrent_bytes_per_seq += recurrent_bytes_per_layer;
                continue;
            }
        }
        let heads = heads_per_layer.get(layer).copied().unwrap_or(head_count_kv);
        let is_swa = sliding_window.is_some() && swa_pattern.get(layer).copied().unwrap_or(0) != 0;
        if is_swa {
            swa_layers += 1;
            swa_bytes_per_token += heads * (key_dim_swa + value_dim_swa) * BYTES_PER_ELEMENT;
        } else {
            full_layers += 1;
            full_bytes_per_token += heads * (head_dim + value_dim) * BYTES_PER_ELEMENT;
        }
    }

    // Attention projection widths, over every block that has attention —
    // including the ones that share another layer's KV cache, which still
    // carry their own weights.
    let mut attention_width = 0u64;
    for layer in 0..block_count as usize {
        if let Some(interval) = full_attention_interval {
            if (layer as u64 + 1) % interval != 0 {
                continue;
            }
        }
        let kv_heads = heads_per_layer.get(layer).copied().unwrap_or(head_count_kv);
        let is_swa = sliding_window.is_some() && swa_pattern.get(layer).copied().unwrap_or(0) != 0;
        let (key, value) = if is_swa {
            (key_dim_swa, value_dim_swa)
        } else {
            (head_dim, value_dim)
        };
        attention_width += (head_count + kv_heads) * (key + value);
    }

    let number = |suffix: &str| lookup(kv, arch, suffix).and_then(as_num).unwrap_or(0);
    Ok(GgufKvGeometry {
        architecture: arch.unwrap_or("unknown").to_string(),
        block_count,
        head_count,
        head_count_kv,
        head_dim,
        full_bytes_per_token,
        swa_bytes_per_token,
        sliding_window,
        full_layers,
        swa_layers,
        recurrent_layers,
        recurrent_bytes_per_seq,
        expert_count: number(".expert_count"),
        embedding_length: number(".embedding_length"),
        embedding_length_out: number(".embedding_length_out"),
        feed_forward_length: number(".feed_forward_length"),
        expert_feed_forward_length: number(".expert_feed_forward_length"),
        leading_dense_block_count: number(".leading_dense_block_count"),
        per_layer_input_length: number(".embedding_length_per_layer_input"),
        vocab_size: match kv.get(TOKENS_KEY) {
            Some(KvValue::Arr { count, .. }) => *count,
            _ => 0,
        },
        attention_width,
    })
}

// ─── File role: what this GGUF actually is ───────────────────────────────────

/// Metadata identifying what a GGUF file is, independent of its filename.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct GgufIdentity {
    pub architecture: Option<String>,
    pub general_type: Option<String>,
    pub block_count: Option<u64>,
    pub embedding_length: Option<u64>,
    /// Output projection width of a draft/MTP head. Equals the *base* model's
    /// `embedding_length`, which is what makes pairing exact rather than a
    /// name-matching guess.
    pub embedding_length_out: Option<u64>,
    pub nextn_predict_layers: Option<u64>,
    /// Length of `tokenizer.ggml.tokens`. `None` when the header was
    /// truncated before reaching it (a short remote range read).
    pub vocab_size: Option<u64>,
    pub has_clip_encoder: bool,
    /// Width a projector projects *into* — equals the paired model's
    /// `embedding_length`. The projector's counterpart to
    /// `embedding_length_out`.
    pub projection_dim: Option<u64>,
    /// Projector flavour, e.g. `gemma4v`, `qwen3vl_merger`. Carries the model
    /// family, which `general.architecture` (always `clip`) does not.
    pub projector_type: Option<String>,
    /// How many tensors the file holds, from the fixed header — the first 24
    /// bytes, so even the shortest range read has it. `None` for zero, which
    /// no real file has.
    pub tensor_count: Option<u64>,
}

/// What a GGUF file can be used for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GgufRole {
    /// A conversational model — the only role a user may select for dialogue.
    Chat,
    /// A vision/audio projector (mmproj), loaded via `--mmproj` alongside a VLM.
    Projector,
    /// A speculative-decoding head (MTP/EAGLE), loaded via `--spec-draft-model`.
    Draft,
    /// A GGUF that is not a model at all — an importance matrix, for example.
    /// Publishers ship these next to the real files; unsloth's Qwen3.8 repo
    /// carries a 10 MB `imatrix_unsloth.gguf` that would otherwise list as
    /// the smallest, most eagerly-recommended "chat model" in the repo.
    Other,
}

fn identity_wants(key: &str) -> bool {
    key == "general.architecture"
        || key == "general.type"
        || key == "clip.has_vision_encoder"
        || key == "clip.has_audio_encoder"
        || key == "clip.vision.projection_dim"
        || key == "clip.audio.projection_dim"
        || key == "clip.vision.projector_type"
        || key == "clip.projector_type"
        || key.ends_with(".block_count")
        || key.ends_with(".embedding_length")
        || key.ends_with(".embedding_length_out")
        || key.ends_with(".nextn_predict_layers")
}

fn identity_from_kvs(kv: &KvMap) -> GgufIdentity {
    let arch = architecture_of(kv);
    let truthy = |key: &str| {
        kv.get(key)
            .and_then(as_num)
            .map(|n| n != 0)
            .unwrap_or(false)
    };

    GgufIdentity {
        architecture: arch.map(str::to_string),
        general_type: kv.get("general.type").and_then(as_str).map(str::to_string),
        block_count: lookup(kv, arch, ".block_count").and_then(as_num),
        embedding_length: lookup(kv, arch, ".embedding_length").and_then(as_num),
        embedding_length_out: lookup(kv, arch, ".embedding_length_out").and_then(as_num),
        nextn_predict_layers: lookup(kv, arch, ".nextn_predict_layers").and_then(as_num),
        vocab_size: kv.get(TOKENS_KEY).and_then(|v| match v {
            KvValue::Arr { count, .. } => Some(*count),
            _ => None,
        }),
        has_clip_encoder: truthy("clip.has_vision_encoder") || truthy("clip.has_audio_encoder"),
        // Vision before audio: a projector carrying both projects them to the
        // same width, and vision is the one we actually use.
        projection_dim: kv
            .get("clip.vision.projection_dim")
            .or_else(|| kv.get("clip.audio.projection_dim"))
            .and_then(as_num),
        projector_type: kv
            .get("clip.vision.projector_type")
            .or_else(|| kv.get("clip.projector_type"))
            .and_then(as_str)
            .map(str::to_string),
        tensor_count: kv
            .get(TENSOR_COUNT_KEY)
            .and_then(as_num)
            .filter(|count| *count > 0),
    }
}

/// Read a local GGUF file's identity.
///
/// Lenient by design: unlike [`read_kv_geometry`], missing keys are `None`
/// rather than an error, because a projector legitimately has no attention
/// geometry and classification must still succeed.
pub fn read_model_identity(path: &Path) -> Result<GgufIdentity, String> {
    let file = File::open(path).map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    let kv = collect_kvs(BufReader::new(file), &identity_wants)?;
    Ok(identity_from_kvs(&kv))
}

/// Read an identity from the leading bytes of a GGUF file.
///
/// Lets a remote file be classified from a small HTTP range request using the
/// exact same rules as a local one. A slice too short to reach a given key
/// simply leaves it `None`.
pub fn read_identity_from_header(bytes: &[u8]) -> Result<GgufIdentity, String> {
    let kv = collect_kvs(bytes, &identity_wants)?;
    Ok(identity_from_kvs(&kv))
}

/// Decide what a GGUF file is from its metadata.
pub fn classify(id: &GgufIdentity) -> GgufRole {
    // Projector. llama.cpp writes `general.type = "mmproj"` *and*
    // `general.architecture = "clip"` (observed on both the Gemma and the
    // Qwen3-VL projectors); any one of these is conclusive.
    if id.general_type.as_deref() == Some("mmproj")
        || id.architecture.as_deref() == Some("clip")
        || id.has_clip_encoder
    {
        return GgufRole::Projector;
    }

    // Standalone speculative-decoding head. `nextn_predict_layers` alone is
    // NOT sufficient: architectures that embed MTP layers inside the full
    // model (DeepSeek-V3 sets it to 1 on a 61-layer model) carry the same
    // key, and hiding those from the chat picker would be a real regression.
    // A standalone head is *only* those layers, and projects back out to the
    // base model's hidden width.
    //
    // Not every head says so. Qwen3.8-27B's (`MTP/mtp-Qwen3.8-27B-Q4_0.gguf`)
    // carries a verbatim copy of the full model's metadata — `qwen35`,
    // `general.type = model`, 65 blocks, no output width — and differs from
    // it in one thing only: it holds 18 tensors where the model holds over
    // 850. A file with fewer than two tensors per block it declares cannot
    // be that model, whatever its metadata says.
    if let Some(nextn) = id.nextn_predict_layers.filter(|n| *n > 0) {
        let only_the_head = id.block_count.map(|b| b <= nextn).unwrap_or(false);
        let too_few_tensors_for_its_blocks = match (id.tensor_count, id.block_count) {
            (Some(tensors), Some(blocks)) => tensors < blocks.saturating_mul(2),
            _ => false,
        };
        if id.embedding_length_out.is_some() || only_the_head || too_few_tensors_for_its_blocks {
            return GgufRole::Draft;
        }
    }

    // `general.type` is authoritative when present: every chat model observed
    // declares `model`, so anything else naming itself is telling us it is
    // something we have no use for. Files with no declared type at all fall
    // through to Chat, which is the historical behaviour.
    match id.general_type.as_deref() {
        Some(declared) if declared != "model" => GgufRole::Other,
        _ => GgufRole::Chat,
    }
}

/// Suffixes publishers append to the base architecture for a speculative
/// head — e.g. Gemma 4's MTP head reports `gemma4-assistant` against a
/// `gemma4` base.
const DRAFT_ARCH_SUFFIXES: &[&str] = &["-assistant", "-mtp", "-eagle3", "-eagle", "-draft"];

pub(crate) fn base_architecture(arch: &str) -> &str {
    for suffix in DRAFT_ARCH_SUFFIXES {
        if let Some(stripped) = arch.strip_suffix(suffix) {
            return stripped;
        }
    }
    arch
}

pub fn has_gguf_extension(path: &Path) -> bool {
    path.extension()
        .map(|ext| ext.to_string_lossy().eq_ignore_ascii_case("gguf"))
        .unwrap_or(false)
}

/// The pre-metadata filename convention, kept only as a fallback for files we
/// could not parse.
fn filename_suggests_companion(path: &Path) -> bool {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    name.starts_with("mmproj-") || name.starts_with("mtp-")
}

/// May this file be offered to the user as a chat model?
///
/// The single predicate behind every model picker. Companion GGUFs cannot
/// hold a conversation, so listing them only produces garbage output.
///
/// An unreadable or unparseable file falls back to the filename convention
/// rather than being hidden: a companion appearing in the picker is the
/// long-standing behaviour, whereas a real chat model vanishing because of a
/// transient read error would be a new bug.
pub fn is_chat_selectable(path: &Path) -> bool {
    if !has_gguf_extension(path) {
        return false;
    }
    match read_model_identity(path) {
        Ok(id) => classify(&id) == GgufRole::Chat,
        Err(_) => !filename_suggests_companion(path),
    }
}

/// Does this draft head belong to this base model?
///
/// Structural, not name-based. The decisive check is that the head's output
/// projection equals the base model's hidden width, which is what separates a
/// 12B head (3840) from a 31B model of the same family (5376) — two files
/// whose names are otherwise near-identical.
pub fn draft_pairs_with(draft: &GgufIdentity, base: &GgufIdentity) -> bool {
    let (Some(draft_arch), Some(base_arch)) =
        (draft.architecture.as_deref(), base.architecture.as_deref())
    else {
        return false;
    };
    if base_architecture(draft_arch) != base_arch {
        return false;
    }

    let (Some(out), Some(emb)) = (draft.embedding_length_out, base.embedding_length) else {
        return false;
    };
    if out != emb {
        return false;
    }

    // Vocabularies must match when both headers reached the token array; a
    // truncated remote header simply skips this check.
    match (draft.vocab_size, base.vocab_size) {
        (Some(a), Some(b)) => a == b,
        _ => true,
    }
}

/// Does this vision projector belong to this model?
///
/// Structural, like [`draft_pairs_with`]: the projector projects image tokens
/// into the model's hidden state, so `projection_dim` must equal the model's
/// `embedding_length`. Width alone is ambiguous across families (Gemma 4 E4B
/// and Qwen3-VL-4B are both 2560), so `projector_type` — which carries the
/// family that `general.architecture` cannot, being always `clip` — has to
/// agree as well.
///
/// This replaces matching filenames with a hand-maintained quant-suffix list,
/// which could not work at all for a repo that ships its projector as a bare
/// `mmproj-F16.gguf` with no model name in it.
pub fn projector_pairs_with(projector: &GgufIdentity, model: &GgufIdentity) -> bool {
    if classify(projector) != GgufRole::Projector || classify(model) != GgufRole::Chat {
        return false;
    }

    let (Some(dim), Some(emb)) = (projector.projection_dim, model.embedding_length) else {
        return false;
    };
    if dim != emb {
        return false;
    }

    // `gemma4v`/`gemma4a` against `gemma4`, `qwen3vl_merger` against `qwen3vl`.
    // An unlabelled projector falls back to the width match alone.
    match (
        projector.projector_type.as_deref(),
        model.architecture.as_deref(),
    ) {
        (Some(projector_type), Some(arch)) => projector_type
            .to_ascii_lowercase()
            .starts_with(&arch.to_ascii_lowercase()),
        _ => true,
    }
}

/// Find a speculative-decoding head under `models_dir` that pairs with
/// `base_model`, preferring the smallest match.
///
/// Returns `None` when nothing pairs — the caller then launches without
/// speculation, which is always valid.
pub fn find_draft_for(base_model: &Path, models_dir: &Path) -> Option<std::path::PathBuf> {
    let base = read_model_identity(base_model).ok()?;
    if classify(&base) != GgufRole::Chat {
        return None;
    }

    let mut best: Option<(u64, std::path::PathBuf)> = None;
    for file in crate::fs::walk_files(models_dir) {
        if file.path == base_model || !has_gguf_extension(&file.path) {
            continue;
        }
        let Ok(id) = read_model_identity(&file.path) else {
            continue;
        };
        if classify(&id) != GgufRole::Draft || !draft_pairs_with(&id, &base) {
            continue;
        }
        let size = std::fs::metadata(&file.path)
            .map(|m| m.len())
            .unwrap_or(u64::MAX);
        if best.as_ref().map(|(best, _)| size < *best).unwrap_or(true) {
            best = Some((size, file.path.clone()));
        }
    }
    best.map(|(_, path)| path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn download_fixture(ty: u32, width: u64, bytes: usize) -> Vec<u8> {
        let mut data = Vec::new();
        data.extend_from_slice(&GGUF_MAGIC.to_le_bytes());
        data.extend_from_slice(&3u32.to_le_bytes());
        data.extend_from_slice(&1u64.to_le_bytes()); // tensor count
        data.extend_from_slice(&0u64.to_le_bytes()); // metadata count
        data.extend_from_slice(&6u64.to_le_bytes());
        data.extend_from_slice(b"weight");
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&width.to_le_bytes());
        data.extend_from_slice(&ty.to_le_bytes());
        data.extend_from_slice(&0u64.to_le_bytes());
        data.resize(64 + bytes, 0);
        data
    }

    #[test]
    fn downloaded_gguf_requires_a_complete_tensor_table_and_tensor_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.gguf.part");
        let valid = download_fixture(13, 256, 176); // Q5_K
        std::fs::write(&path, &valid).unwrap();
        assert!(validate_download(&path).is_ok());
        std::fs::write(&path, &valid[..valid.len() - 1]).unwrap();
        assert!(validate_download(&path)
            .unwrap_err()
            .contains("past the end"));
        std::fs::write(&path, &valid[..40]).unwrap();
        assert!(validate_download(&path).is_err());
        std::fs::write(&path, b"<html>download error</html>").unwrap();
        assert!(validate_download(&path).unwrap_err().contains("bad magic"));
    }

    #[test]
    fn downloaded_gguf_rejects_overflow_unaligned_offsets_and_bad_quantized_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.gguf.part");
        for data in [
            download_fixture(0, u64::MAX, 16),
            download_fixture(13, 255, 176),
        ] {
            std::fs::write(&path, data).unwrap();
            assert!(validate_download(&path).is_err());
        }
        let mut unaligned = download_fixture(0, 4, 48);
        unaligned[54..62].copy_from_slice(&1u64.to_le_bytes());
        std::fs::write(&path, unaligned).unwrap();
        assert!(validate_download(&path).unwrap_err().contains("Unaligned"));
    }
    // ── Where the weights go ─────────────────────────────────────────────

    /// A complete file of F32 tensors, each `elements` long, with no
    /// metadata. Offsets are 32-aligned, as the format requires.
    fn tensor_fixture(tensors: &[(&str, u64)]) -> Vec<u8> {
        let mut data = Vec::new();
        data.extend_from_slice(&GGUF_MAGIC.to_le_bytes());
        data.extend_from_slice(&3u32.to_le_bytes());
        data.extend_from_slice(&(tensors.len() as u64).to_le_bytes());
        data.extend_from_slice(&0u64.to_le_bytes()); // metadata count
        let mut offset = 0u64;
        for (name, elements) in tensors {
            data.extend_from_slice(&(name.len() as u64).to_le_bytes());
            data.extend_from_slice(name.as_bytes());
            data.extend_from_slice(&1u32.to_le_bytes()); // one dimension
            data.extend_from_slice(&elements.to_le_bytes());
            data.extend_from_slice(&0u32.to_le_bytes()); // F32
            data.extend_from_slice(&offset.to_le_bytes());
            offset += (elements * 4).div_ceil(32) * 32;
        }
        let start = data.len().div_ceil(32) * 32;
        data.resize(start + offset as usize, 0);
        data
    }

    fn split_of(tensors: &[(&str, u64)]) -> WeightSplit {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.gguf");
        std::fs::write(&path, tensor_fixture(tensors)).unwrap();
        // The same walk that vets a download reads the split.
        validate_download(&path).unwrap();
        read_weight_split(&path).unwrap()
    }

    /// The tensor names llama.cpp itself treats as experts
    /// (`ffn_(up|down|gate|gate_up)_(ch|)exps`), and their near misses.
    #[test]
    fn expert_tensors_are_recognised_by_name() {
        for name in [
            "blk.0.ffn_gate_up_exps.weight",
            "blk.29.ffn_down_exps.weight",
            "blk.3.ffn_gate_exps.weight",
            "blk.3.ffn_up_exps.weight",
            "blk.7.ffn_down_chexps.weight",
            "blk.0.ffn_down_exps.scale",
        ] {
            assert!(is_expert_tensor(name), "{name}");
        }
        for name in [
            // The dense feed-forward that sits beside the experts in Gemma 4.
            "blk.0.ffn_down.weight",
            // The router, and a shared expert: both run for every token.
            "blk.0.ffn_gate_inp.weight",
            "blk.0.ffn_down_shexp.weight",
            "blk.0.attn_q.weight",
            "token_embd.weight",
            "ffn_down_exps.weight",
        ] {
            assert!(!is_expert_tensor(name), "{name}");
        }
    }

    /// Gemma 4 26B-A4B in miniature: experts, a dense path, and an embedding
    /// that doubles as the output head because the file has no `output.weight`.
    #[test]
    fn a_moe_file_splits_into_experts_inputs_and_dense() {
        let split = split_of(&[
            ("token_embd.weight", 64),
            ("blk.0.attn_q.weight", 32),
            ("blk.0.ffn_down.weight", 32),
            ("blk.0.ffn_gate_up_exps.weight", 800),
            ("blk.0.ffn_down_exps.weight", 400),
            ("blk.0.ffn_gate_inp.weight", 8),
        ]);
        assert_eq!(split.expert_bytes, 1200 * 4);
        assert_eq!(split.host_input_bytes, 64 * 4);
        // Tied output: the embedding is on the card as well.
        assert_eq!(split.device_input_bytes, 64 * 4);
    }

    /// Gemma 4 E4B in miniature: no experts, but a per-layer input embedding
    /// that never leaves system RAM — the reason a fully offloaded E4B still
    /// has half its weights on the host. A model with its own output head
    /// keeps nothing of the embedding on the card.
    #[test]
    fn a_dense_file_still_has_host_side_inputs() {
        let e4b = split_of(&[
            ("token_embd.weight", 64),
            ("per_layer_token_embd.weight", 320),
            ("blk.0.ffn_down.weight", 96),
        ]);
        assert_eq!(e4b.expert_bytes, 0);
        assert_eq!(e4b.host_input_bytes, 384 * 4);
        assert_eq!(e4b.device_input_bytes, 64 * 4);

        let untied = split_of(&[
            ("token_embd.weight", 64),
            ("output.weight", 64),
            ("blk.0.ffn_down.weight", 96),
        ]);
        assert_eq!(untied.host_input_bytes, 64 * 4);
        assert_eq!(untied.device_input_bytes, 0);
    }

    /// Gemma 4 26B-A4B's header values, as dumped from the real file: five
    /// window layers (8 KV heads, 256 wide) then one full-attention layer
    /// (2 KV heads, 512 wide), six times over.
    fn gemma_26b_a4b_header() -> Vec<u8> {
        let kv_heads: Vec<u32> = (0..30).map(|l| if l % 6 == 5 { 2 } else { 8 }).collect();
        let window: Vec<u32> = (0..30).map(|l| u32::from(l % 6 != 5)).collect();
        write_gguf(&[
            ("general.architecture", GgufValue::Str("gemma4")),
            ("gemma4.block_count", GgufValue::U32(30)),
            ("gemma4.embedding_length", GgufValue::U32(2816)),
            ("gemma4.feed_forward_length", GgufValue::U32(2112)),
            ("gemma4.attention.head_count", GgufValue::U32(16)),
            ("gemma4.attention.head_count_kv", GgufValue::ArrU32(kv_heads)),
            ("gemma4.attention.key_length", GgufValue::U32(512)),
            ("gemma4.attention.value_length", GgufValue::U32(512)),
            ("gemma4.attention.sliding_window", GgufValue::U32(1024)),
            ("gemma4.attention.sliding_window_pattern", GgufValue::ArrU32(window)),
            ("gemma4.attention.key_length_swa", GgufValue::U32(256)),
            ("gemma4.attention.value_length_swa", GgufValue::U32(256)),
            ("gemma4.expert_count", GgufValue::U32(128)),
            ("gemma4.expert_used_count", GgufValue::U32(8)),
            ("gemma4.expert_feed_forward_length", GgufValue::U32(704)),
            ("tokenizer.ggml.tokens", GgufValue::ArrStr(262_144)),
        ])
    }

    const MIB: u64 = 1024 * 1024;

    /// The header-only estimate against what the tensor tables of the two
    /// real files hold (read with `read_weight_split`; the ignored test below
    /// re-derives them from the files themselves).
    #[test]
    fn a_remote_moe_models_split_is_estimated_from_its_header() {
        let geometry = read_kv_geometry_from_header(&gemma_26b_a4b_header()).unwrap();
        assert!(geometry.is_moe());
        assert_eq!(geometry.expert_feed_forward_length, 704);
        assert_eq!(geometry.feed_forward_length, 2112);
        assert_eq!(geometry.vocab_size, 262_144);
        // 25 window layers at (16 + 8) × 512, 5 full ones at (16 + 2) × 1024.
        assert_eq!(geometry.attention_width, 25 * 12_288 + 5 * 18_432);

        // (file bytes, exact expert MiB) for UD-Q4_K_M and UD-Q5_K_M.
        for (file_bytes, exact_expert_mib) in
            [(16_947_541_728u64, 13_688.14), (21_150_365_408u64, 17_696.26)]
        {
            let split = geometry.estimated_split(file_bytes).unwrap();
            let estimated_mib = split.expert_bytes as f64 / MIB as f64;
            assert!(
                (estimated_mib / exact_expert_mib - 1.0).abs() < 0.10,
                "{estimated_mib:.0} MiB estimated vs {exact_expert_mib} exact"
            );
            // The token embedding is Q8_0 in both files: 748.00 MiB exactly.
            assert_eq!(split.device_input_bytes / MIB, 748);
            assert_eq!(split.host_input_bytes, split.device_input_bytes);
            // What is left for the card is not understated: the real dense
            // weights are 1,711 MiB.
            let dense = file_bytes - split.expert_bytes - split.host_input_bytes;
            assert!(dense >= 1_600 * MIB, "dense {} MiB", dense / MIB);
        }
    }

    /// A dense model has no experts to estimate, and a header without the
    /// widths (an entry cached before they were read) estimates nothing.
    #[test]
    fn a_dense_or_unknown_header_estimates_no_experts() {
        let dense = read_kv_geometry_from_header(&write_gguf(&[
            ("general.architecture", GgufValue::Str("gemma4")),
            ("gemma4.block_count", GgufValue::U32(42)),
            ("gemma4.embedding_length", GgufValue::U32(2560)),
            ("gemma4.feed_forward_length", GgufValue::U32(10240)),
            ("gemma4.attention.head_count", GgufValue::U32(8)),
            ("gemma4.attention.head_count_kv", GgufValue::U32(2)),
            ("gemma4.attention.key_length", GgufValue::U32(256)),
            ("gemma4.embedding_length_per_layer_input", GgufValue::U32(256)),
            ("tokenizer.ggml.tokens", GgufValue::ArrStr(262_144)),
        ]))
        .unwrap();
        assert!(!dense.is_moe());
        // Gemma 4 E4B UD-Q5_K_XL: 6,656,154,752 bytes on disk.
        let split = dense.estimated_split(6_656_154_752).unwrap();
        assert_eq!(split.expert_bytes, 0);
        // The per-layer embedding is really 2,856 MiB; the estimate may fall
        // short of that (less taken off the card's load) but never exceed it.
        let per_layer = (split.host_input_bytes - split.device_input_bytes) / MIB;
        assert!((2_000..=2_857).contains(&per_layer), "{per_layer} MiB");

        let mut legacy = dense.clone();
        legacy.embedding_length = 0;
        assert_eq!(legacy.estimated_split(6_656_154_752), None);
    }

    /// Entries cached before these fields existed must still deserialize —
    /// the cache version makes them re-probe, but only after they parse.
    #[test]
    fn geometry_cached_before_the_expert_fields_still_parses() {
        let legacy = r#"{"architecture":"gemma4","block_count":30,"head_count":16,
            "head_count_kv":8,"head_dim":256,"full_bytes_per_token":1,
            "swa_bytes_per_token":1,"sliding_window":1024,"full_layers":5,"swa_layers":25}"#;
        let geometry: GgufKvGeometry = serde_json::from_str(legacy).unwrap();
        assert!(!geometry.is_moe());
        assert_eq!(geometry.estimated_split(1 << 30), None);
    }

    /// The estimate against the real files, from the same 16 KB a range
    /// request fetches. Not part of the gate: it needs the models on disk.
    #[test]
    #[ignore = "requires gemma-4-26B-A4B UD-Q4_K_M / UD-Q5_K_M under models/"]
    fn real_moe_files_estimate_within_ten_percent() {
        let models = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("models");
        let mut checked = 0;
        for name in [
            "gemma-4-26B-A4B-it-UD-Q4_K_M.gguf",
            "gemma-4-26B-A4B-it-UD-Q5_K_M.gguf",
        ] {
            let path = models.join(name);
            if !path.exists() {
                continue;
            }
            let started = std::time::Instant::now();
            let exact = read_weight_split(&path).unwrap();
            let elapsed = started.elapsed();

            let mut header = vec![0u8; 16 * 1024];
            File::open(&path).unwrap().read_exact(&mut header).unwrap();
            let geometry = read_kv_geometry_from_header(&header).unwrap();
            let file_bytes = path.metadata().unwrap().len();
            let estimated = geometry.estimated_split(file_bytes).unwrap();

            println!(
                "{name}: experts {} MiB exact / {} estimated; host inputs {} / {}; \
                 on-card copy {} / {}; table read in {elapsed:?}",
                exact.expert_bytes / MIB,
                estimated.expert_bytes / MIB,
                exact.host_input_bytes / MIB,
                estimated.host_input_bytes / MIB,
                exact.device_input_bytes / MIB,
                estimated.device_input_bytes / MIB,
            );
            let ratio = estimated.expert_bytes as f64 / exact.expert_bytes as f64;
            assert!((ratio - 1.0).abs() < 0.10, "{name}: ratio {ratio:.3}");
            assert!(exact.expert_bytes > 13_000 * MIB);
            checked += 1;
        }
        assert!(checked > 0, "no 26B-A4B file found under models/");
    }

    use std::io::Write;

    /// Build a tiny synthetic GGUF header with the given KV pairs.
    fn write_gguf(kvs: &[(&str, GgufValue)]) -> Vec<u8> {
        write_gguf_with_tensors(0, kvs)
    }

    /// As [`write_gguf`], declaring `tensors` in the fixed header (no tensor
    /// table follows — the readers under test never reach it).
    fn write_gguf_with_tensors(tensors: u64, kvs: &[(&str, GgufValue)]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&GGUF_MAGIC.to_le_bytes());
        out.extend_from_slice(&3u32.to_le_bytes()); // version
        out.extend_from_slice(&tensors.to_le_bytes()); // tensor count
        out.extend_from_slice(&(kvs.len() as u64).to_le_bytes());
        for (key, value) in kvs {
            out.extend_from_slice(&(key.len() as u64).to_le_bytes());
            out.extend_from_slice(key.as_bytes());
            value.write(&mut out);
        }
        out
    }

    enum GgufValue {
        U32(u32),
        Bool(bool),
        Str(&'static str),
        ArrU32(Vec<u32>),
        /// A string array of `n` single-character entries — stands in for
        /// `tokenizer.ggml.tokens` without writing a real vocabulary.
        ArrStr(usize),
    }

    impl GgufValue {
        fn write(&self, out: &mut Vec<u8>) {
            match self {
                GgufValue::U32(v) => {
                    out.extend_from_slice(&T_UINT32.to_le_bytes());
                    out.extend_from_slice(&v.to_le_bytes());
                }
                GgufValue::Bool(v) => {
                    out.extend_from_slice(&T_BOOL.to_le_bytes());
                    out.push(u8::from(*v));
                }
                GgufValue::Str(s) => {
                    out.extend_from_slice(&T_STRING.to_le_bytes());
                    out.extend_from_slice(&(s.len() as u64).to_le_bytes());
                    out.extend_from_slice(s.as_bytes());
                }
                GgufValue::ArrU32(items) => {
                    out.extend_from_slice(&T_ARRAY.to_le_bytes());
                    out.extend_from_slice(&T_UINT32.to_le_bytes());
                    out.extend_from_slice(&(items.len() as u64).to_le_bytes());
                    for v in items {
                        out.extend_from_slice(&v.to_le_bytes());
                    }
                }
                GgufValue::ArrStr(n) => {
                    out.extend_from_slice(&T_ARRAY.to_le_bytes());
                    out.extend_from_slice(&T_STRING.to_le_bytes());
                    out.extend_from_slice(&(*n as u64).to_le_bytes());
                    for _ in 0..*n {
                        out.extend_from_slice(&1u64.to_le_bytes());
                        out.push(b'a');
                    }
                }
            }
        }
    }

    // ── Role classification ──────────────────────────────────────────────
    //
    // Fixtures mirror the real headers dumped from models/: a Gemma 4 chat
    // model, its MTP head, and the Gemma/Qwen3-VL projectors.

    fn identity_of(kvs: &[(&str, GgufValue)]) -> GgufIdentity {
        read_identity_from_header(&write_gguf(kvs)).unwrap()
    }

    /// `general.type = mmproj` + `architecture = clip`, as llama.cpp writes it.
    fn projector() -> GgufIdentity {
        identity_of(&[
            ("general.architecture", GgufValue::Str("clip")),
            ("general.type", GgufValue::Str("mmproj")),
            ("general.name", GgufValue::Str("Gemma-4-E4B-It")),
            ("clip.has_vision_encoder", GgufValue::Bool(true)),
            ("clip.vision.block_count", GgufValue::U32(16)),
        ])
    }

    /// The real `mtp-gemma-4-12b-it.gguf` shape: 4 layers, 4 predict layers,
    /// projecting out to the 12B's 3840-wide hidden state.
    fn mtp_head_12b() -> GgufIdentity {
        identity_of(&[
            ("general.architecture", GgufValue::Str("gemma4-assistant")),
            ("general.type", GgufValue::Str("model")),
            ("gemma4-assistant.block_count", GgufValue::U32(4)),
            ("gemma4-assistant.embedding_length", GgufValue::U32(1024)),
            (
                "gemma4-assistant.embedding_length_out",
                GgufValue::U32(3840),
            ),
            ("gemma4-assistant.nextn_predict_layers", GgufValue::U32(4)),
            ("tokenizer.ggml.tokens", GgufValue::ArrStr(8)),
        ])
    }

    fn chat_model(arch: &'static str, embedding: u32, blocks: u32) -> GgufIdentity {
        identity_of(&[
            ("general.architecture", GgufValue::Str(arch)),
            ("general.type", GgufValue::Str("model")),
            ("gemma4.block_count", GgufValue::U32(blocks)),
            ("gemma4.embedding_length", GgufValue::U32(embedding)),
            ("tokenizer.ggml.tokens", GgufValue::ArrStr(8)),
        ])
    }

    #[test]
    fn classifies_projector_from_metadata() {
        assert_eq!(classify(&projector()), GgufRole::Projector);
    }

    #[test]
    fn classifies_standalone_mtp_head_as_draft() {
        let head = mtp_head_12b();
        assert_eq!(head.embedding_length_out, Some(3840));
        assert_eq!(classify(&head), GgufRole::Draft);
    }

    #[test]
    fn classifies_plain_chat_model_as_chat() {
        assert_eq!(classify(&chat_model("gemma4", 3840, 48)), GgufRole::Chat);
    }

    /// A model that embeds its MTP layers (DeepSeek-V3 style) carries
    /// `nextn_predict_layers` too, but is a full chat model. Hiding it from
    /// the picker would be a regression, so the key alone must not classify.
    #[test]
    fn embedded_mtp_layers_do_not_make_a_full_model_a_draft() {
        let id = identity_of(&[
            ("general.architecture", GgufValue::Str("deepseek2")),
            ("general.type", GgufValue::Str("model")),
            ("deepseek2.block_count", GgufValue::U32(61)),
            ("deepseek2.embedding_length", GgufValue::U32(7168)),
            ("deepseek2.nextn_predict_layers", GgufValue::U32(1)),
        ]);
        assert_eq!(id.nextn_predict_layers, Some(1));
        assert_eq!(classify(&id), GgufRole::Chat);
    }

    /// Qwen3.8-27B's header keys, as both the full model and its separate
    /// MTP head publish them — the head's metadata is a verbatim copy.
    fn qwen38_header(tensors: u64) -> GgufIdentity {
        read_identity_from_header(&write_gguf_with_tensors(
            tensors,
            &[
                ("general.architecture", GgufValue::Str("qwen35")),
                ("general.type", GgufValue::Str("model")),
                ("general.name", GgufValue::Str("Qwen3.8-27B")),
                ("qwen35.block_count", GgufValue::U32(65)),
                ("qwen35.embedding_length", GgufValue::U32(5120)),
                ("qwen35.nextn_predict_layers", GgufValue::U32(1)),
                ("tokenizer.ggml.tokens", GgufValue::ArrStr(8)),
            ],
        ))
        .unwrap()
    }

    /// The head that was listed as a chat model. Its header (read from the
    /// published `MTP/mtp-Qwen3.8-27B-Q4_0.gguf`) says `qwen35`, `model`, 65
    /// blocks, one predict layer and no output width — indistinguishable from
    /// a 27B that embeds its predict layer, except that it holds 18 tensors
    /// and such a model 866 (the published model without the layer: 851).
    #[test]
    fn a_head_with_the_models_own_metadata_is_told_apart_by_its_tensor_count() {
        let head = qwen38_header(18);
        assert_eq!(head.embedding_length_out, None);
        assert_eq!(head.tensor_count, Some(18));
        assert_eq!(classify(&head), GgufRole::Draft);

        // The full model, same keys: 866 tensors, thirteen a block.
        assert_eq!(classify(&qwen38_header(866)), GgufRole::Chat);
        // A header whose tensor count was not read decides nothing.
        let unknown = GgufIdentity {
            tensor_count: None,
            ..qwen38_header(18)
        };
        assert_eq!(classify(&unknown), GgufRole::Chat);
        // And the count alone never makes a head: without predict layers a
        // tiny file is just a tiny model.
        let tiny = identity_of(&[
            ("general.architecture", GgufValue::Str("llama")),
            ("llama.block_count", GgufValue::U32(12)),
        ]);
        assert_eq!(classify(&tiny), GgufRole::Chat);
    }

    // ── Draft ↔ base pairing ─────────────────────────────────────────────

    #[test]
    fn mtp_head_pairs_with_its_own_base_model() {
        assert!(draft_pairs_with(
            &mtp_head_12b(),
            &chat_model("gemma4", 3840, 48)
        ));
    }

    /// The case that makes pairing structural rather than name-based: the
    /// 12B head and the 31B model are the same family and their filenames
    /// differ only by a size token, but the hidden widths do not match.
    #[test]
    fn mtp_head_does_not_pair_with_a_different_size_in_the_same_family() {
        assert!(!draft_pairs_with(
            &mtp_head_12b(),
            &chat_model("gemma4", 5376, 60)
        ));
    }

    #[test]
    fn mtp_head_does_not_pair_across_architectures() {
        assert!(!draft_pairs_with(
            &mtp_head_12b(),
            &chat_model("qwen3vl", 3840, 36)
        ));
    }

    #[test]
    fn mismatched_vocabularies_do_not_pair() {
        let base = identity_of(&[
            ("general.architecture", GgufValue::Str("gemma4")),
            ("gemma4.embedding_length", GgufValue::U32(3840)),
            ("tokenizer.ggml.tokens", GgufValue::ArrStr(9)),
        ]);
        assert!(!draft_pairs_with(&mtp_head_12b(), &base));
    }

    /// A truncated remote header has no vocabulary; pairing must still work
    /// off architecture + hidden width rather than refusing outright.
    #[test]
    fn absent_vocabulary_does_not_block_pairing() {
        let base = identity_of(&[
            ("general.architecture", GgufValue::Str("gemma4")),
            ("gemma4.embedding_length", GgufValue::U32(3840)),
        ]);
        assert_eq!(base.vocab_size, None);
        assert!(draft_pairs_with(&mtp_head_12b(), &base));
    }

    // ── Truncated headers (the remote range-read path) ───────────────────

    #[test]
    fn truncated_header_classifies_from_what_it_reached() {
        let full = write_gguf(&[
            ("general.architecture", GgufValue::Str("clip")),
            ("general.type", GgufValue::Str("mmproj")),
            ("clip.has_vision_encoder", GgufValue::Bool(true)),
            ("general.name", GgufValue::Str("cut off after here")),
            ("clip.vision.block_count", GgufValue::U32(16)),
        ]);
        // Slice mid-file: the keys needed to classify already went past.
        let cut = full.len() - 20;
        let id = read_identity_from_header(&full[..cut]).unwrap();
        assert_eq!(classify(&id), GgufRole::Projector);
    }

    #[test]
    fn non_gguf_bytes_still_error() {
        assert!(read_identity_from_header(b"not a gguf").is_err());
    }

    // ── Selectability ────────────────────────────────────────────────────

    #[test]
    fn unparseable_file_falls_back_to_the_filename_convention() {
        let dir = std::env::temp_dir().join(format!("gguf_role_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        // Not valid GGUF, so classification cannot run.
        let plain = dir.join("some-model-Q4_K_M.gguf");
        let companion = dir.join("mmproj-some-model-F16.gguf");
        std::fs::write(&plain, b"garbage").unwrap();
        std::fs::write(&companion, b"garbage").unwrap();

        assert!(
            is_chat_selectable(&plain),
            "an unreadable file must not vanish from the picker"
        );
        assert!(!is_chat_selectable(&companion));
        assert!(!is_chat_selectable(&dir.join("notes.txt")));

        std::fs::remove_dir_all(&dir).ok();
    }

    /// Classify whatever real GGUFs this machine happens to have. Opt-in
    /// (`cargo test -- --ignored real_models`) because it depends on local
    /// downloads; the synthetic fixtures above are the CI contract. Worth
    /// keeping: it is the only check that runs against bytes we did not
    /// write ourselves.
    #[test]
    #[ignore = "requires real GGUF files under models/"]
    fn real_models_classify() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("models");
        let mut counts = (0, 0, 0, 0);
        for file in crate::fs::walk_files(&dir) {
            if !has_gguf_extension(&file.path) {
                continue;
            }
            let id = read_model_identity(&file.path).expect("real GGUF should parse");
            let role = classify(&id);
            match role {
                GgufRole::Chat => counts.0 += 1,
                GgufRole::Projector => counts.1 += 1,
                GgufRole::Draft => counts.2 += 1,
                GgufRole::Other => counts.3 += 1,
            }
            println!(
                "{:>9?}  {:<44} arch={:?} emb={:?} out={:?} nextn={:?} vocab={:?}",
                role,
                file.relative,
                id.architecture.as_deref().unwrap_or("-"),
                id.embedding_length,
                id.embedding_length_out,
                id.nextn_predict_layers,
                id.vocab_size,
            );

            // The filename convention and the metadata must agree on every
            // file that follows it — a disagreement means one of them is wrong.
            if filename_suggests_companion(&file.path) {
                assert_ne!(role, GgufRole::Chat, "{} is a companion", file.relative);
            }

            if role == GgufRole::Chat {
                if let Ok(geo) = read_kv_geometry(&file.path) {
                    const MIB: u64 = 1024 * 1024;
                    println!(
                        "           layers={} (full {} / swa {}) window={:?}  KV/slot@8192 = {} MiB  x7 = {} MiB",
                        geo.block_count,
                        geo.full_layers,
                        geo.swa_layers,
                        geo.sliding_window,
                        geo.kv_cache_bytes(8192, 512) / MIB,
                        geo.kv_cache_bytes(8192, 512) * 7 / MIB,
                    );
                }
            }
        }
        println!(
            "chat={} projector={} draft={} other={}",
            counts.0, counts.1, counts.2, counts.3
        );
        assert!(counts.0 > 0, "expected at least one chat model");

        // And the pairings themselves, over the same real bytes.
        let all: Vec<_> = crate::fs::walk_files(&dir)
            .into_iter()
            .filter(|f| has_gguf_extension(&f.path))
            .filter_map(|f| read_model_identity(&f.path).ok().map(|id| (f, id)))
            .collect();

        for (file, id) in &all {
            if classify(id) != GgufRole::Chat {
                continue;
            }
            let draft = find_draft_for(&file.path, &dir);
            let projectors: Vec<&str> = all
                .iter()
                .filter(|(_, p)| projector_pairs_with(p, id))
                .map(|(f, _)| f.relative.as_str())
                .collect();
            println!(
                "  {:<44} draft={} projectors={:?}",
                file.relative,
                draft
                    .as_ref()
                    .and_then(|p| p.file_name())
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "-".into()),
                projectors,
            );
        }
    }

    /// `general.type` is the publisher telling us what the file is. An
    /// importance matrix declares `imatrix`; nothing about its name would
    /// give it away on a machine where it had been downloaded.
    #[test]
    fn a_declared_non_model_type_is_never_chat_selectable() {
        let id = identity_of(&[
            ("general.architecture", GgufValue::Str("qwen3")),
            ("general.type", GgufValue::Str("imatrix")),
        ]);
        assert_eq!(classify(&id), GgufRole::Other);

        // …while a file that declares nothing still falls through to Chat,
        // which is how older GGUFs have always been treated.
        let untyped = identity_of(&[
            ("general.architecture", GgufValue::Str("qwen3")),
            ("qwen3.block_count", GgufValue::U32(36)),
        ]);
        assert_eq!(classify(&untyped), GgufRole::Chat);
    }

    /// Metadata wins over the filename: a draft head named like an ordinary
    /// model is still excluded. The prefix check alone could not do this.
    #[test]
    fn draft_head_is_excluded_regardless_of_filename() {
        let bytes = write_gguf(&[
            ("general.architecture", GgufValue::Str("gemma4-assistant")),
            ("general.type", GgufValue::Str("model")),
            ("gemma4-assistant.block_count", GgufValue::U32(4)),
            (
                "gemma4-assistant.embedding_length_out",
                GgufValue::U32(3840),
            ),
            ("gemma4-assistant.nextn_predict_layers", GgufValue::U32(4)),
        ]);
        let dir = std::env::temp_dir().join(format!("gguf_named_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("gemma-4-12b-speedy-Q8_0.gguf");
        std::fs::write(&path, &bytes).unwrap();

        assert!(!is_chat_selectable(&path));

        std::fs::remove_dir_all(&dir).ok();
    }

    fn write_temp(bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "gguf_test_{}_{}.gguf",
            std::process::id(),
            bytes.len()
        ));
        let mut f = File::create(&path).unwrap();
        f.write_all(bytes).unwrap();
        path
    }

    #[test]
    fn reads_standard_geometry() {
        // 8B-class GQA: 32 layers, 32 heads, 8 kv heads, 4096 embedding
        let bytes = write_gguf(&[
            ("general.architecture", GgufValue::Str("llama")),
            ("general.name", GgufValue::Str("test model")),
            ("llama.block_count", GgufValue::U32(32)),
            ("llama.attention.head_count", GgufValue::U32(32)),
            ("llama.attention.head_count_kv", GgufValue::U32(8)),
            ("llama.embedding_length", GgufValue::U32(4096)),
            ("llama.rope.freq_base", GgufValue::U32(10000)), // skipped key
        ]);
        let path = write_temp(&bytes);
        let geo = read_kv_geometry(&path).unwrap();
        std::fs::remove_file(&path).ok();

        assert_eq!(geo.architecture, "llama");
        assert_eq!(geo.block_count, 32);
        assert_eq!(geo.head_count_kv, 8);
        assert_eq!(geo.head_dim, 128); // 4096 / 32
                                       // No sliding window: every layer is full-attention.
        assert_eq!(geo.full_layers, 32);
        assert_eq!(geo.swa_layers, 0);
        // 32 × 8 × (128 + 128) × 2 = 131072 bytes/token
        assert_eq!(geo.full_bytes_per_token, 131_072);
        assert_eq!(geo.kv_cache_bytes(4096, 512), 131_072 * 4096);
    }

    /// Qwen3.8-27B (`qwen35`) header values, checked against llama-server
    /// b11721 at 7 slots × 8192 on CUDA: `KV buffer size = 3584.00 MiB (8192
    /// cells, 16 layers, 7/7 seqs)` and `RS buffer size = 1047.38 MiB (64
    /// layers, 7 seqs), R 39.38 MiB, S 1008.00 MiB` — 512 + 149.625 MiB a slot.
    /// Counting every block as attention had charged 2 GiB a slot and marked
    /// the 14 GB file "Too Large to Fit" on a 32 GB GPU.
    #[test]
    fn hybrid_model_charges_attention_kv_and_recurrent_state() {
        const MIB: u64 = 1024 * 1024;
        let bytes = write_gguf(&[
            ("general.architecture", GgufValue::Str("qwen35")),
            ("qwen35.block_count", GgufValue::U32(65)),
            ("qwen35.nextn_predict_layers", GgufValue::U32(1)),
            ("qwen35.embedding_length", GgufValue::U32(5120)),
            ("qwen35.attention.head_count", GgufValue::U32(24)),
            ("qwen35.attention.head_count_kv", GgufValue::U32(4)),
            ("qwen35.attention.key_length", GgufValue::U32(256)),
            ("qwen35.attention.value_length", GgufValue::U32(256)),
            ("qwen35.ssm.conv_kernel", GgufValue::U32(4)),
            ("qwen35.ssm.state_size", GgufValue::U32(128)),
            ("qwen35.ssm.group_count", GgufValue::U32(16)),
            ("qwen35.ssm.time_step_rank", GgufValue::U32(48)),
            ("qwen35.ssm.inner_size", GgufValue::U32(6144)),
            ("qwen35.full_attention_interval", GgufValue::U32(4)),
        ]);
        let geo = read_kv_geometry_from_header(&bytes).unwrap();

        assert_eq!(geo.full_layers, 16);
        assert_eq!(geo.recurrent_layers, 48);
        assert_eq!(geo.full_bytes_per_token, 16 * 4 * (256 + 256) * 2);
        assert_eq!(geo.full_bytes_per_token * 8192, 512 * MIB);
        // R: 48 × 3 × (6144 + 2·16·128) f32 = 39.375 MiB / 7 slots;
        // S: 48 × 128 × 6144 f32 = 1008 MiB / 7 slots.
        assert_eq!(geo.recurrent_bytes_per_seq, 5 * MIB + 5 * MIB / 8 + 144 * MIB);
        assert_eq!(geo.kv_cache_bytes(8192, 512) * 7, 3584 * MIB + 1047 * MIB + 3 * MIB / 8);
    }

    #[test]
    fn key_length_overrides_embedding_division() {
        let bytes = write_gguf(&[
            ("general.architecture", GgufValue::Str("gemma")),
            ("gemma.block_count", GgufValue::U32(28)),
            ("gemma.attention.head_count", GgufValue::U32(16)),
            ("gemma.attention.head_count_kv", GgufValue::U32(4)),
            ("gemma.embedding_length", GgufValue::U32(3072)),
            ("gemma.attention.key_length", GgufValue::U32(256)),
        ]);
        let path = write_temp(&bytes);
        let geo = read_kv_geometry(&path).unwrap();
        std::fs::remove_file(&path).ok();

        assert_eq!(geo.head_dim, 256);
        assert_eq!(geo.full_bytes_per_token, 28 * 4 * (256 + 256) * 2);
    }

    /// The real Gemma 4 12B layout, pinned against llama-server's own
    /// allocation report at 7 slots × 8192 context:
    ///
    /// ```text
    /// llama_kv_cache: size =  896.00 MiB ( 8192 cells,  8 layers, 7/7 seqs)
    /// llama_kv_cache: size = 3360.00 MiB ( 1536 cells, 40 layers, 7/7 seqs)
    /// ```
    ///
    /// 40 of 48 layers are sliding-window with 8 KV heads at 256 wide; the 8
    /// full-attention layers carry a single 512-wide KV head. Reading the
    /// first layer's head count and applying it to all 48 as full-attention —
    /// what this reader used to do — overstates one slot as 6.4 GB instead of
    /// 608 MiB.
    #[test]
    fn interleaved_attention_matches_llama_cpps_own_allocation() {
        let swa_pattern: Vec<u32> = (0..48).map(|i| u32::from(i % 6 != 5)).collect();
        let heads_kv: Vec<u32> = (0..48).map(|i| if i % 6 == 5 { 1 } else { 8 }).collect();

        let bytes = write_gguf(&[
            ("general.architecture", GgufValue::Str("gemma4")),
            ("gemma4.block_count", GgufValue::U32(48)),
            ("gemma4.attention.head_count", GgufValue::U32(16)),
            (
                "gemma4.attention.head_count_kv",
                GgufValue::ArrU32(heads_kv),
            ),
            ("gemma4.attention.key_length", GgufValue::U32(512)),
            ("gemma4.attention.value_length", GgufValue::U32(512)),
            ("gemma4.attention.key_length_swa", GgufValue::U32(256)),
            ("gemma4.attention.value_length_swa", GgufValue::U32(256)),
            ("gemma4.attention.sliding_window", GgufValue::U32(1024)),
            (
                "gemma4.attention.sliding_window_pattern",
                GgufValue::ArrU32(swa_pattern),
            ),
        ]);
        let path = write_temp(&bytes);
        let geo = read_kv_geometry(&path).unwrap();
        std::fs::remove_file(&path).ok();

        assert_eq!(geo.full_layers, 8);
        assert_eq!(geo.swa_layers, 40);
        assert_eq!(geo.sliding_window, Some(1024));

        const MIB: u64 = 1024 * 1024;
        // Per slot, against llama.cpp's totals divided by 7 sequences.
        let per_slot = geo.kv_cache_bytes(8192, 512);
        assert_eq!(geo.full_bytes_per_token * 8192, 128 * MIB);
        assert_eq!(geo.swa_bytes_per_token * (1024 + 512), 480 * MIB);
        assert_eq!(per_slot, 608 * MIB);
        assert_eq!(per_slot * 7, (896 + 3360) * MIB);
    }

    /// Gemma 4 E2B shares the top 20 of its 35 layers, so only 15 caches are
    /// allocated. Pinned against llama-server at 4 slots × 2048 context:
    ///
    /// ```text
    /// llama_kv_cache: size = 48.00 MiB ( 2048 cells,  3 layers, 4/4 seqs)
    /// llama_kv_cache: size = 48.00 MiB ( 1024 cells, 12 layers, 4/4 seqs)
    /// ```
    ///
    /// Counting all 35 layers — as this reader did before `shared_kv_layers`
    /// was honoured — overstates it by more than 2×, and the E-series is the
    /// family the default download repo points at.
    #[test]
    fn shared_layers_do_not_allocate_their_own_cache() {
        let swa_pattern: Vec<u32> = (0..35).map(|i| u32::from(i % 5 != 4)).collect();

        let bytes = write_gguf(&[
            ("general.architecture", GgufValue::Str("gemma4")),
            ("gemma4.block_count", GgufValue::U32(35)),
            ("gemma4.attention.head_count", GgufValue::U32(8)),
            ("gemma4.attention.head_count_kv", GgufValue::U32(1)),
            ("gemma4.attention.shared_kv_layers", GgufValue::U32(20)),
            ("gemma4.attention.key_length", GgufValue::U32(512)),
            ("gemma4.attention.value_length", GgufValue::U32(512)),
            ("gemma4.attention.key_length_swa", GgufValue::U32(256)),
            ("gemma4.attention.value_length_swa", GgufValue::U32(256)),
            ("gemma4.attention.sliding_window", GgufValue::U32(512)),
            (
                "gemma4.attention.sliding_window_pattern",
                GgufValue::ArrU32(swa_pattern),
            ),
        ]);
        let path = write_temp(&bytes);
        let geo = read_kv_geometry(&path).unwrap();
        std::fs::remove_file(&path).ok();

        // 35 blocks, 20 shared ⇒ 15 own a cache: 3 full + 12 window.
        assert_eq!(geo.full_layers, 3);
        assert_eq!(geo.swa_layers, 12);

        const MIB: u64 = 1024 * 1024;
        let per_slot = geo.kv_cache_bytes(2048, 512);
        assert_eq!(geo.full_bytes_per_token * 2048, 12 * MIB);
        assert_eq!(geo.swa_bytes_per_token * (512 + 512), 12 * MIB);
        assert_eq!(per_slot, 24 * MIB);
        assert_eq!(per_slot * 4, (48 + 48) * MIB);
    }

    /// A window wider than the context cannot cost more than the context.
    #[test]
    fn window_cache_never_exceeds_the_context() {
        let bytes = write_gguf(&[
            ("general.architecture", GgufValue::Str("gemma4")),
            ("gemma4.block_count", GgufValue::U32(2)),
            ("gemma4.attention.head_count", GgufValue::U32(8)),
            ("gemma4.attention.head_count_kv", GgufValue::U32(8)),
            ("gemma4.attention.key_length", GgufValue::U32(128)),
            ("gemma4.attention.sliding_window", GgufValue::U32(4096)),
            (
                "gemma4.attention.sliding_window_pattern",
                GgufValue::ArrU32(vec![1, 1]),
            ),
        ]);
        let path = write_temp(&bytes);
        let geo = read_kv_geometry(&path).unwrap();
        std::fs::remove_file(&path).ok();

        assert_eq!(geo.swa_layers, 2);
        assert_eq!(
            geo.kv_cache_bytes(1024, 512),
            geo.swa_bytes_per_token * 1024
        );
    }

    #[test]
    fn per_layer_head_count_array_takes_first() {
        let bytes = write_gguf(&[
            ("general.architecture", GgufValue::Str("x")),
            ("x.block_count", GgufValue::U32(4)),
            ("x.attention.head_count", GgufValue::U32(8)),
            (
                "x.attention.head_count_kv",
                GgufValue::ArrU32(vec![2, 2, 4, 4]),
            ),
            ("x.embedding_length", GgufValue::U32(512)),
        ]);
        let path = write_temp(&bytes);
        let geo = read_kv_geometry(&path).unwrap();
        std::fs::remove_file(&path).ok();

        assert_eq!(geo.head_count_kv, 2);
        assert_eq!(geo.head_dim, 64);
    }

    #[test]
    fn rejects_non_gguf() {
        let path = write_temp(b"not a gguf file at all");
        let err = read_kv_geometry(&path).unwrap_err();
        std::fs::remove_file(&path).ok();
        assert!(err.contains("bad magic"));
    }
}
