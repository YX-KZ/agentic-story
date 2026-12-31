//! How much memory a model may actually use on this machine.
//!
//! Answers one question — "what is the ceiling?" — so the model browser can
//! rank downloads by whether they will run, instead of showing a 35 GB quant
//! to someone with 16 GB.
//!
//! **Usable, not free.** The budget is the *ceiling the GPU may allocate*, not
//! how much memory happens to be unclaimed right now. Instantaneous free
//! memory is far too volatile to reject a download on: a 64 GB Mac routinely
//! reports ~25 GB free while sitting idle, because the OS keeps evicted file
//! cache in the "inactive" pool and hands it back on demand. Gating on that
//! number would hide models that run perfectly well.

use std::process::Command;

/// Where the ceiling comes from, which decides how it is computed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BudgetKind {
    /// Apple Silicon: CPU and GPU share one pool, capped by the GPU wired limit.
    AppleUnified,
    /// Discrete NVIDIA card: VRAM is its own pool.
    NvidiaDedicated,
    /// Discrete AMD card under ROCm/HIP.
    AmdDedicated,
    /// An NVIDIA GPU that shares the system's memory (RTX Spark N1X,
    /// recognised by PCI device ID): one pool, of which the GPU is given a
    /// fixed carve-out. Budgeted on the carve-out — CUDA reports the
    /// carve-out *plus* Windows' shared segment as free (18.7 GB on a 32 GB
    /// machine with an 8 GB carve-out), and a load sized to that figure ran
    /// out of memory allocating its KV cache.
    NvidiaUnified,
    /// Could not probe. Verdicts degrade to `Unknown` rather than guessing.
    Unknown,
}

/// Which compute backend llama.cpp will use.
///
/// Separate from [`BudgetKind`] because it answers a different question. The
/// budget decides *how much* fits; the accelerator decides *which kind of
/// quantization runs well* — and those diverge. Notably, i-quants (`IQ*`)
/// decode through a lookup table, which Metal handles poorly: measured on an
/// M2 Max, `IQ2_XS` reaches 50 tok/s against an RTX 4080's 175, while `Q4_0`
/// on the same pair is 63 against 128. The Mac is ~2× slower on a K-quant and
/// ~3.5× slower on an i-quant, so the format costs Apple hardware roughly
/// twice again what it costs NVIDIA
/// (ggml-org/llama.cpp discussion #5617).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Accelerator {
    Metal,
    Cuda,
    Rocm,
    /// No GPU found — llama.cpp will run on the CPU.
    Cpu,
}

impl BudgetKind {
    const ALL: [BudgetKind; 5] = [
        BudgetKind::AppleUnified,
        BudgetKind::NvidiaDedicated,
        BudgetKind::AmdDedicated,
        BudgetKind::NvidiaUnified,
        BudgetKind::Unknown,
    ];

    /// The kind's wire name — the same string serde writes (a test holds the
    /// two together). Also the run-history `backend` key.
    pub fn name(self) -> &'static str {
        match self {
            BudgetKind::AppleUnified => "apple_unified",
            BudgetKind::NvidiaDedicated => "nvidia_dedicated",
            BudgetKind::AmdDedicated => "amd_dedicated",
            BudgetKind::NvidiaUnified => "nvidia_unified",
            BudgetKind::Unknown => "unknown",
        }
    }

    fn from_name(name: &str) -> Option<BudgetKind> {
        Self::ALL.into_iter().find(|kind| kind.name() == name)
    }

    /// Whether the GPU has memory of its own, separate from system RAM.
    ///
    /// Decides what a load is measured against. On a card, only the bytes on
    /// the card have to fit the budget, and what does not fit can overflow
    /// into RAM; with one shared pool there is nowhere to overflow to, so the
    /// whole load counts.
    pub fn is_dedicated(self) -> bool {
        matches!(self, BudgetKind::NvidiaDedicated | BudgetKind::AmdDedicated)
    }

    /// The backend implied by how the memory was found.
    pub fn accelerator(self) -> Accelerator {
        match self {
            BudgetKind::AppleUnified => Accelerator::Metal,
            BudgetKind::NvidiaDedicated | BudgetKind::NvidiaUnified => Accelerator::Cuda,
            BudgetKind::AmdDedicated => Accelerator::Rocm,
            BudgetKind::Unknown => {
                if cfg!(target_os = "macos") {
                    Accelerator::Metal
                } else {
                    Accelerator::Cpu
                }
            }
        }
    }
}

/// The memory ceiling a model load has to fit inside.
#[derive(Debug, Clone, serde::Serialize)]
pub struct MemoryBudget {
    pub kind: BudgetKind,
    /// Physical memory installed (unified RAM, or card VRAM).
    pub total_bytes: u64,
    /// What a model may actually claim. Zero when unknown.
    pub usable_bytes: u64,
    /// System RAM installed beside a card with its own VRAM. Zero for every
    /// other kind: with one pool, `total_bytes` already *is* the system's
    /// memory, and a host allowance on top would count it twice.
    pub host_total_bytes: u64,
    /// How much of that RAM a model's spilled tensors may occupy
    /// ([`host_usable_bytes`]). Zero when there is no separate host pool or
    /// it could not be read — in which case nothing is estimated to spill.
    pub host_usable_bytes: u64,
    /// Human-readable provenance, shown in the Transparency Pane.
    pub source: String,
    /// Set by the `AGENTIC_SIMULATE_*` knobs. Never serialized: it only
    /// decides which run-history key this budget reads and writes.
    #[serde(skip)]
    pub simulated: bool,
}

impl MemoryBudget {
    /// The `backend` key run-history entries are written and looked up
    /// under. One function, so a write and its later lookups cannot drift.
    ///
    /// A simulated budget gets its own key (`simulated_nvidia_dedicated`):
    /// what a pretend 8 GB card did says nothing about the real machine, and
    /// must neither prove nor refute anything in its history.
    pub fn history_backend(&self) -> String {
        if self.simulated {
            format!("simulated_{}", self.kind.name())
        } else {
            self.kind.name().to_string()
        }
    }

    pub(crate) fn unknown() -> Self {
        Self {
            kind: BudgetKind::Unknown,
            total_bytes: 0,
            usable_bytes: 0,
            host_total_bytes: 0,
            host_usable_bytes: 0,
            source: "could not detect available memory".to_string(),
            simulated: false,
        }
    }

    /// A budget with no separate host pool.
    pub(crate) fn single_pool(
        kind: BudgetKind,
        total_bytes: u64,
        usable_bytes: u64,
        source: String,
    ) -> Self {
        Self {
            kind,
            total_bytes,
            usable_bytes,
            host_total_bytes: 0,
            host_usable_bytes: 0,
            source,
            simulated: false,
        }
    }

    /// A card with its own VRAM, beside `ram_bytes` of system RAM.
    pub(crate) fn dedicated(
        kind: BudgetKind,
        vram_bytes: u64,
        ram_bytes: u64,
        source: String,
    ) -> Self {
        Self {
            kind,
            total_bytes: vram_bytes,
            // Leave headroom for the display and driver allocations.
            usable_bytes: (vram_bytes as f64 * 0.90) as u64,
            host_total_bytes: ram_bytes,
            host_usable_bytes: host_usable_bytes(ram_bytes),
            source,
            simulated: false,
        }
    }
}

/// What a Windows session holds before this app starts: the OS, its
/// services, the antivirus, the vendor agents. Measured 2026-11-17 on the
/// 8 GB + 32 GB laptop at about 8 GiB with nothing of the player's open.
/// A fixed figure on purpose: a
/// free-memory probe on a well-used machine reads "full" all the time
/// (standby cache), and a reserve that moves with it would make verdicts
/// change from launch to launch.
pub const HOST_OS_RESERVE_BYTES: u64 = 7 * BYTES_PER_GB;

/// This app's own resident footprint beside the engine: the process (CLIP
/// index, text embedder, Ink runtime) measured at 1.41 GiB private plus its
/// share of the webview, same session as above.
pub const HOST_APP_RESERVE_BYTES: u64 = 2 * BYTES_PER_GB;

/// How much system RAM a model's spilled tensors may occupy: everything but
/// the OS and app reserves.
///
/// What is left has to hold the engine's host side — the expert tensors
/// (`CPU_Mapped`, and pinned by CUDA, so not reclaimable), any layers the
/// fitter leaves on the CPU, the draft head's input embedding — plus about
/// a GiB for llama-server itself (`fit::SPILL_SERVER_OVERHEAD_BYTES`). On
/// 32 GB that is 23 GiB: Gemma 4 26B-A4B at 3 bits sits comfortably, 4 bits
/// is tight, 5 and 6 do not fit. 24 GB (15 usable) carries no 26B quant;
/// 16 GB (7 usable) is E4B territory.
pub fn host_usable_bytes(ram_bytes: u64) -> u64 {
    ram_bytes.saturating_sub(HOST_OS_RESERVE_BYTES + HOST_APP_RESERVE_BYTES)
}

const BYTES_PER_MB: u64 = 1024 * 1024;
const BYTES_PER_GB: u64 = 1024 * BYTES_PER_MB;

/// Read a numeric `sysctl` value.
#[cfg(target_os = "macos")]
fn sysctl_u64(key: &str) -> Option<u64> {
    let output = Command::new("sysctl").args(["-n", key]).output().ok()?;
    String::from_utf8(output.stdout)
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()
}

/// Physical RAM in bytes. Shared with the dictation capability probe, which
/// reports it in MB.
pub fn total_memory_bytes() -> u64 {
    #[cfg(target_os = "macos")]
    {
        sysctl_u64("hw.memsize").unwrap_or(0)
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_to_string("/proc/meminfo")
            .ok()
            .and_then(|text| {
                text.lines()
                    .find(|line| line.starts_with("MemTotal:"))
                    .and_then(|line| line.split_whitespace().nth(1))
                    .and_then(|kb| kb.parse::<u64>().ok())
            })
            .map(|kb| kb * 1024)
            .unwrap_or(0)
    }
    #[cfg(windows)]
    {
        windows_total_memory_bytes()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        0
    }
}

/// `MEMORYSTATUSEX` from `sysinfoapi.h`, field for field.
///
/// Declared by hand rather than through a bindings crate: it is one struct
/// and one function in `kernel32`, which every Windows process already links.
#[repr(C)]
#[cfg_attr(not(windows), allow(dead_code))]
struct MemoryStatusEx {
    length: u32,
    memory_load: u32,
    total_phys: u64,
    avail_phys: u64,
    total_page_file: u64,
    avail_page_file: u64,
    total_virtual: u64,
    avail_virtual: u64,
    avail_extended_virtual: u64,
}

/// Physical RAM on Windows, via `GlobalMemoryStatusEx`. Zero if the call
/// fails, which reads as "unknown" everywhere it is used.
#[cfg(windows)]
fn windows_total_memory_bytes() -> u64 {
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }

    let mut status = MemoryStatusEx {
        // The API refuses a struct whose first field is not its own size.
        length: std::mem::size_of::<MemoryStatusEx>() as u32,
        memory_load: 0,
        total_phys: 0,
        avail_phys: 0,
        total_page_file: 0,
        avail_page_file: 0,
        total_virtual: 0,
        avail_virtual: 0,
        avail_extended_virtual: 0,
    };
    // SAFETY: `status` is a live, correctly sized MEMORYSTATUSEX with
    // `length` set, which is all the call requires; it writes only into it.
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    if ok != 0 {
        status.total_phys
    } else {
        0
    }
}

/// Share of unified memory macOS lets the GPU wire down when the limit is not
/// set explicitly.
///
/// Apple raises the cap on larger machines: roughly 75% at 36 GB and above,
/// about 67% below that. Approximate by design — `iogpu.wired_limit_mb` is the
/// authoritative answer whenever it is set, and a real load's own allocation
/// report will beat both once calibration lands.
#[cfg(any(target_os = "macos", test))]
fn default_wired_fraction(total_bytes: u64) -> f64 {
    if total_bytes >= 36 * BYTES_PER_GB {
        0.75
    } else {
        0.67
    }
}

/// What `nvidia-smi` reports for the first GPU.
struct NvidiaSmi {
    name: String,
    total_vram_bytes: u64,
    /// As printed, e.g. `621.14`.
    driver_version: String,
    /// PCI identity, when `nvidia-smi` printed one. The only field here that
    /// identifies the hardware: names and driver versions change with driver
    /// updates.
    pci: Option<PciId>,
}

/// A PCI vendor / device pair.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PciId {
    vendor: u16,
    device: u16,
}

impl PciId {
    /// Parse `nvidia-smi`'s `pci.device_id` field, which packs both halves
    /// into one hex word, device first: `0x2E0310DE`.
    fn parse(field: &str) -> Option<PciId> {
        let hex = field.trim().strip_prefix("0x").or_else(|| field.trim().strip_prefix("0X"))?;
        let packed = u32::from_str_radix(hex, 16).ok()?;
        Some(PciId {
            vendor: (packed & 0xFFFF) as u16,
            device: (packed >> 16) as u16,
        })
    }
}

const PCI_VENDOR_NVIDIA: u16 = 0x10DE;

/// PCI device IDs of the RTX Spark N1X GPUs, from NVIDIA's RTX Spark porting
/// guide ("RTX Spark GPU Identification"): the 6144-core GPU in laptops
/// (`0x2E03`) and desktops (`0x2E13`), and the 5120-core GPU in laptops
/// (`0x2E06`).
///
/// This table — not the GPU's name, not the CPU architecture, not the
/// operating system — is how an N1X is recognised, per that guide. A new
/// variant needs a new entry here; until it has one it is budgeted as an
/// ordinary card.
const RTX_SPARK_N1X_DEVICE_IDS: [u16; 3] = [0x2E03, 0x2E13, 0x2E06];

/// One `nvidia-smi` call for everything the app wants to know about the
/// card. `None` when the tool is missing or fails — on Windows that means no
/// working NVIDIA driver, since `nvidia-smi` ships inside the driver.
fn nvidia_smi() -> Option<NvidiaSmi> {
    let output = crate::proc::hide_window(Command::new("nvidia-smi").args([
        "--query-gpu=name,memory.total,driver_version,pci.device_id",
        "--format=csv,noheader,nounits",
        "--id=0",
    ]))
    .output()
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    parse_nvidia_smi_line(text.lines().next()?)
}

/// `name, memory.total, driver_version, pci.device_id` — split from the
/// right, so a GPU name containing a comma cannot shift the other fields.
/// An unreadable PCI id (`[N/A]`) is not a reason to lose the rest.
fn parse_nvidia_smi_line(line: &str) -> Option<NvidiaSmi> {
    let (rest, pci) = line.rsplit_once(',')?;
    let (rest, driver) = rest.rsplit_once(',')?;
    let (name, mib) = rest.rsplit_once(',')?;
    let mib: u64 = mib.trim().parse().ok()?;
    Some(NvidiaSmi {
        name: name.trim().to_string(),
        total_vram_bytes: mib * BYTES_PER_MB,
        driver_version: driver.trim().to_string(),
        pci: PciId::parse(pci),
    })
}

/// Whether this is an RTX Spark N1X GPU — an NVIDIA GPU that shares the
/// system's memory instead of owning VRAM.
///
/// Decided by PCI vendor and device ID alone ([`RTX_SPARK_N1X_DEVICE_IDS`]).
/// Nothing is inferred from the GPU's name, the driver version, or the
/// machine being Arm: all three change, or are shared with other hardware.
fn is_rtx_spark_n1x(pci: Option<PciId>) -> bool {
    pci.is_some_and(|id| {
        id.vendor == PCI_VENDOR_NVIDIA && RTX_SPARK_N1X_DEVICE_IDS.contains(&id.device)
    })
}

/// The budget for an NVIDIA GPU, given the system RAM beside it.
fn nvidia_budget(smi: &NvidiaSmi, ram_bytes: u64) -> MemoryBudget {
    if is_rtx_spark_n1x(smi.pci) {
        // `nvidia-smi` (NVML) reports only the dedicated carve-out here, and
        // the carve-out is the budget. CUDA's own free-memory figure adds
        // Windows' shared segment, which NVIDIA's guide says not to allocate
        // in full — and measured on a 32 GB machine, a load sized to it ran
        // out of memory at an 8 GB carve-out, while a 12 GB carve-out holds
        // the whole 26B model. No 90 % cut (the display lives in the shared
        // segment, not in the carve-out) and no host allowance, since this
        // *is* the system's memory.
        return MemoryBudget::single_pool(
            BudgetKind::NvidiaUnified,
            smi.total_vram_bytes,
            smi.total_vram_bytes,
            "nvidia-smi memory.total (the GPU's carve-out of shared system memory)".to_string(),
        );
    }
    // A discrete card owns its own VRAM.
    MemoryBudget::dedicated(
        BudgetKind::NvidiaDedicated,
        smi.total_vram_bytes,
        ram_bytes,
        "nvidia-smi memory.total (90% usable)".to_string(),
    )
}

/// Oldest NVIDIA driver branch the bundled llama.cpp runs on.
///
/// Set by the CUDA toolkit llama.cpp's Windows release is built against, not
/// by anything in this app: the pinned build ships as `win-cuda-13.5-*`, and
/// NVIDIA's CUDA 13.5 release notes pair that toolkit with driver branch
/// R620. Learned the hard way on an RTX 2080 Super laptop (2026-11-10): on a
/// 610-series driver CUDA failed to initialise and llama.cpp fell back to the
/// CPU with no error anywhere a player would see it; the 620 series fixed it.
///
/// **Update this together with `LLAMA_VERSION`** whenever the CUDA version in
/// the Windows asset name changes (`scripts/build-windows.ps1`).
pub const MIN_NVIDIA_DRIVER_MAJOR: u32 = 620;

/// Whether this PC's NVIDIA driver can run the bundled engine.
///
/// Only Windows is judged: that is the platform whose llama.cpp build carries
/// CUDA. Elsewhere an NVIDIA card reads as [`NvidiaDriverStatus::Ok`] whatever
/// its driver, because the Vulkan build we ship there has no such floor.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum NvidiaDriverStatus {
    /// No NVIDIA driver answered and no NVIDIA adapter is listed.
    NotNvidia,
    Ok {
        gpu: String,
        driver: String,
    },
    /// The driver answered but is older than the bundled CUDA needs.
    TooOld {
        gpu: String,
        driver: String,
        required: u32,
    },
    /// Windows lists an NVIDIA display adapter, but `nvidia-smi` is missing or
    /// failing — the NVIDIA driver is absent or broken (a fresh install on the
    /// generic Microsoft display driver looks exactly like this).
    DriverMissing {
        gpu: String,
    },
}

/// The leading number of a driver version string: `621.14` → 621.
fn driver_major(version: &str) -> Option<u32> {
    version.trim().split('.').next()?.parse().ok()
}

/// Name of an NVIDIA display adapter Windows knows about, driver or no driver.
#[cfg(windows)]
fn windows_nvidia_adapter() -> Option<String> {
    let output = crate::proc::hide_window(Command::new("powershell").args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -match 'NVIDIA' } | Select-Object -First 1).Name",
    ]))
    .output()
    .ok()?;
    let name = String::from_utf8(output.stdout).ok()?.trim().to_string();
    (!name.is_empty()).then_some(name)
}

#[cfg(not(windows))]
fn windows_nvidia_adapter() -> Option<String> {
    None
}

/// Probe the NVIDIA driver against [`MIN_NVIDIA_DRIVER_MAJOR`].
pub fn nvidia_driver_status() -> NvidiaDriverStatus {
    match nvidia_smi() {
        Some(smi) => {
            let too_old = cfg!(windows)
                && driver_major(&smi.driver_version)
                    .map(|major| major < MIN_NVIDIA_DRIVER_MAJOR)
                    .unwrap_or(false);
            if too_old {
                NvidiaDriverStatus::TooOld {
                    gpu: smi.name,
                    driver: smi.driver_version,
                    required: MIN_NVIDIA_DRIVER_MAJOR,
                }
            } else {
                NvidiaDriverStatus::Ok {
                    gpu: smi.name,
                    driver: smi.driver_version,
                }
            }
        }
        None => match windows_nvidia_adapter() {
            Some(gpu) => NvidiaDriverStatus::DriverMissing { gpu },
            None => NvidiaDriverStatus::NotNvidia,
        },
    }
}

/// Total VRAM on the first AMD GPU, in bytes.
///
/// `rocm-smi --showmeminfo vram --csv` prints a total in bytes per device.
/// Parsed loosely: the tool's column layout has changed across ROCm releases,
/// so the largest plausible number on a device row is taken rather than a
/// fixed column index.
fn amd_total_vram_bytes() -> Option<u64> {
    let output = crate::proc::hide_window(
        Command::new("rocm-smi").args(["--showmeminfo", "vram", "--csv"]),
    )
    .output()
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    text.lines()
        .filter(|line| line.starts_with("card"))
        .flat_map(|line| line.split(','))
        .filter_map(|field| field.trim().parse::<u64>().ok())
        // Anything under 256 MB is a counter, not a VRAM total.
        .filter(|bytes| *bytes > 256 * BYTES_PER_MB)
        .max()
}

/// Parse a positive number out of an environment value; junk, zero and
/// negatives are `None`, so a bad knob falls through to the real probe.
fn positive_number(value: Option<String>) -> Option<f64> {
    value
        .and_then(|value| value.trim().parse::<f64>().ok())
        .filter(|number| number.is_finite() && *number > 0.0)
}

/// The budget described by the `AGENTIC_SIMULATE_*` developer knobs, if set.
///
/// * `AGENTIC_SIMULATE_BUDGET_GB` — the usable ceiling, in GiB. Turns
///   simulation on; the other two only refine it.
/// * `AGENTIC_SIMULATE_BUDGET_KIND` — a [`BudgetKind`] name
///   (`nvidia_dedicated`, `apple_unified`, …). Default `unknown`.
/// * `AGENTIC_SIMULATE_HOST_GB` — system RAM beside a dedicated card, GiB.
///   Ignored for single-pool kinds, which have no separate host pool.
///
/// `var` is the environment lookup, passed in so the rules are testable
/// without mutating the process environment.
fn simulated_budget_from(var: &dyn Fn(&str) -> Option<String>) -> Option<MemoryBudget> {
    let gb = positive_number(var("AGENTIC_SIMULATE_BUDGET_GB"))?;
    let bytes = (gb * BYTES_PER_GB as f64) as u64;
    let kind = var("AGENTIC_SIMULATE_BUDGET_KIND")
        .and_then(|name| BudgetKind::from_name(name.trim()))
        .unwrap_or(BudgetKind::Unknown);
    let host_gb = positive_number(var("AGENTIC_SIMULATE_HOST_GB")).filter(|_| kind.is_dedicated());
    let host_bytes = host_gb
        .map(|gb| (gb * BYTES_PER_GB as f64) as u64)
        .unwrap_or(0);

    let mut source = format!("AGENTIC_SIMULATE_BUDGET_GB={gb}");
    if kind != BudgetKind::Unknown {
        source.push_str(&format!(" AGENTIC_SIMULATE_BUDGET_KIND={}", kind.name()));
    }
    if let Some(host_gb) = host_gb {
        source.push_str(&format!(" AGENTIC_SIMULATE_HOST_GB={host_gb}"));
    }
    Some(MemoryBudget {
        kind,
        total_bytes: bytes,
        usable_bytes: bytes,
        host_total_bytes: host_bytes,
        host_usable_bytes: host_usable_bytes(host_bytes),
        source,
        simulated: true,
    })
}

/// `AGENTIC_FIT_TARGET_MIB`: how much device memory llama.cpp's fitter must
/// leave free (`--fit-target`), instead of its default 1024 MiB.
///
/// The other half of simulating a small card on a big machine: the budget
/// knobs change what the app *predicts*, this changes what llama.cpp *does*.
/// Set it to the device's free memory minus the pretend card's fitting room
/// (`free − 6200` for an 8 GB card) and the fitter spills exactly as it would
/// there.
pub fn simulated_fit_target_mib() -> Option<u32> {
    positive_number(std::env::var("AGENTIC_FIT_TARGET_MIB").ok()).map(|mib| mib as u32)
}

/// Apple Silicon's budget, from the three places it can come from.
///
/// A non-zero `iogpu.wired_limit_mb` is an explicit instruction and is
/// respected verbatim (0 means "unset", not "no memory"). Otherwise Metal's
/// own `recommendedMaxWorkingSetSize`, once a launch has reported it — that
/// is the figure llama.cpp actually fits against. Failing both, a fraction
/// of installed memory.
#[cfg(any(target_os = "macos", test))]
fn apple_budget(total: u64, wired_limit_mb: Option<u64>, working_set: Option<u64>) -> MemoryBudget {
    if let Some(limit_mb) = wired_limit_mb.filter(|mb| *mb > 0) {
        return MemoryBudget::single_pool(
            BudgetKind::AppleUnified,
            total,
            limit_mb * BYTES_PER_MB,
            format!("iogpu.wired_limit_mb={limit_mb}"),
        );
    }
    if let Some(bytes) = working_set.filter(|bytes| *bytes > 0 && *bytes <= total) {
        return MemoryBudget::single_pool(
            BudgetKind::AppleUnified,
            total,
            bytes,
            "Metal recommendedMaxWorkingSetSize, as llama.cpp reported it".to_string(),
        );
    }
    let fraction = default_wired_fraction(total);
    MemoryBudget::single_pool(
        BudgetKind::AppleUnified,
        total,
        (total as f64 * fraction) as u64,
        format!(
            "hw.memsize, {}% default GPU wired limit",
            (fraction * 100.0).round() as u32
        ),
    )
}

/// Probe this machine's memory ceiling.
///
/// The `AGENTIC_SIMULATE_*` knobs override everything, so the fit ladder can
/// be exercised on hardware that would otherwise fit every model.
pub fn memory_budget() -> MemoryBudget {
    if let Some(simulated) = simulated_budget_from(&|name| std::env::var(name).ok()) {
        return simulated;
    }

    // An NVIDIA GPU wins over host RAM wherever one is present.
    if let Some(smi) = nvidia_smi() {
        return nvidia_budget(&smi, total_memory_bytes());
    }

    // AMD is checked after NVIDIA and before host RAM, on the same reasoning:
    // a discrete card owns its own pool.
    if let Some(vram) = amd_total_vram_bytes() {
        return MemoryBudget::dedicated(
            BudgetKind::AmdDedicated,
            vram,
            total_memory_bytes(),
            "rocm-smi vram total (90% usable)".to_string(),
        );
    }

    #[cfg(target_os = "macos")]
    {
        let total = total_memory_bytes();
        if total == 0 {
            return MemoryBudget::unknown();
        }
        return apple_budget(
            total,
            sysctl_u64("iogpu.wired_limit_mb"),
            working_set::cached(total),
        );
    }

    // Windows without an NVIDIA or AMD card: an integrated GPU on Vulkan, or
    // none. System RAM is readable here, but a "fits" computed from it would
    // promise GPU speed from a GPU that shares that RAM and is far slower
    // than the budget kinds this estimator was measured on. Stay unknown.
    #[cfg(windows)]
    {
        return MemoryBudget::unknown();
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let total = total_memory_bytes();
        if total == 0 {
            return MemoryBudget::unknown();
        }
        // No GPU detected: llama.cpp will run on CPU out of host RAM.
        MemoryBudget::single_pool(
            BudgetKind::Unknown,
            total,
            (total as f64 * 0.70) as u64,
            "system RAM, no GPU detected (70% usable)".to_string(),
        )
    }
}

/// Metal's own allocation ceiling, remembered between launches.
///
/// llama.cpp prints `recommendedMaxWorkingSetSize` every time it initialises
/// Metal, and that — not a fraction of installed memory — is what its fitter
/// works against: 55.7 GB on a 64 GB M1 Ultra, where the 75 % rule says
/// 51.5 GB. It is only known after a first launch, so it is kept in
/// `userdata/cache/hardware.json` (a derived cache: rewritten whenever the
/// engine reports a different value, ignored when the machine's memory size
/// no longer matches the one it was recorded on).
pub mod working_set {
    use std::sync::RwLock;

    #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
    #[serde(default)]
    struct Cached {
        recommended_max_working_set_bytes: u64,
        /// Installed memory of the machine the value was read on. The user
        /// folder can move between machines; the value must not follow it.
        total_memory_bytes: u64,
    }

    /// `None` until first asked; then whatever the file held (possibly empty).
    static STATE: RwLock<Option<Cached>> = RwLock::new(None);

    /// Parse `ggml_metal_device_init: recommendedMaxWorkingSetSize  = 55662.79 MB`.
    /// The figure is decimal megabytes (llama.cpp divides by 1e6).
    pub fn parse(line: &str) -> Option<u64> {
        let rest = line.split_once("recommendedMaxWorkingSetSize")?.1;
        let rest = rest.trim_start().strip_prefix('=')?.trim_start();
        let (number, unit) = rest.split_once(char::is_whitespace)?;
        if unit.trim() != "MB" {
            return None;
        }
        let megabytes: f64 = number.parse().ok()?;
        (megabytes > 0.0).then(|| (megabytes * 1e6) as u64)
    }

    fn path() -> std::path::PathBuf {
        crate::fs::get_paths()
            .userdata
            .join("cache")
            .join("hardware.json")
    }

    /// Tests never touch the real user folder: they see only what a test put
    /// in memory.
    fn load_from_disk() -> Cached {
        if cfg!(test) {
            return Cached::default();
        }
        std::fs::read_to_string(path())
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    fn current() -> Cached {
        if let Some(cached) = STATE.read().ok().and_then(|state| *state) {
            return cached;
        }
        let loaded = load_from_disk();
        if let Ok(mut state) = STATE.write() {
            state.get_or_insert(loaded);
        }
        loaded
    }

    /// The remembered ceiling for a machine with `total_memory_bytes` of
    /// memory, if one was recorded on it.
    #[cfg(any(target_os = "macos", test))]
    pub fn cached(total_memory_bytes: u64) -> Option<u64> {
        let cached = current();
        (cached.total_memory_bytes == total_memory_bytes
            && cached.recommended_max_working_set_bytes > 0)
            .then_some(cached.recommended_max_working_set_bytes)
    }

    /// Feed one line of llama-server output; remembers the ceiling if the
    /// line carries it and it changed.
    pub fn observe(line: &str) {
        if !line.contains("recommendedMaxWorkingSetSize") {
            return;
        }
        let Some(bytes) = parse(line) else {
            return;
        };
        remember(bytes, super::total_memory_bytes());
    }

    pub(super) fn remember(bytes: u64, total_memory_bytes: u64) {
        let fresh = Cached {
            recommended_max_working_set_bytes: bytes,
            total_memory_bytes,
        };
        if current() == fresh {
            return;
        }
        if let Ok(mut state) = STATE.write() {
            *state = Some(fresh);
        }
        if cfg!(test) {
            return;
        }
        let path = path();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(text) = serde_json::to_string_pretty(&fresh) {
            // Temp + rename, like the run history beside it.
            let temp = path.with_extension("json.tmp");
            if std::fs::write(&temp, text).is_ok() {
                let _ = std::fs::rename(&temp, &path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The environment is process-wide and tests run in parallel, so anything
    /// touching `AGENTIC_SIMULATE_BUDGET_GB` has to take this first.
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Lines in the shape `nvidia-smi` prints for the app's query. Names,
    /// sizes and driver versions are those of machines that have run the
    /// engine; the PCI words are written out by hand in the documented
    /// `0x<device><vendor>` form, not captured.
    #[test]
    fn nvidia_smi_line_splits_from_the_right() {
        let smi = parse_nvidia_smi_line(
            "NVIDIA GeForce RTX 2080 Super with Max-Q Design, 8192, 621.14, 0x1ED310DE",
        )
        .unwrap();
        assert_eq!(smi.name, "NVIDIA GeForce RTX 2080 Super with Max-Q Design");
        assert_eq!(smi.total_vram_bytes, 8192 * BYTES_PER_MB);
        assert_eq!(smi.driver_version, "621.14");
        assert_eq!(
            smi.pci,
            Some(PciId {
                vendor: 0x10DE,
                device: 0x1ED3
            })
        );

        // A name with a comma in it cannot shift the fields after it.
        let odd = parse_nvidia_smi_line("NVIDIA Card, Special Edition, 12224, 616.55, 0x2E0310DE")
            .unwrap();
        assert_eq!(odd.name, "NVIDIA Card, Special Edition");
        assert_eq!(odd.total_vram_bytes, 12224 * BYTES_PER_MB);

        // A PCI id the tool could not read costs only the PCI id.
        let no_pci = parse_nvidia_smi_line("NVIDIA GeForce RTX 5090, 32607, 616.92, [N/A]").unwrap();
        assert_eq!(no_pci.pci, None);
        assert_eq!(no_pci.driver_version, "616.92");

        assert!(parse_nvidia_smi_line("").is_none());
        assert!(parse_nvidia_smi_line("NVIDIA GeForce RTX 5090, [N/A], 616.92, 0x2B8510DE").is_none());
    }

    /// The 2080 laptop's 610-series driver is the case this exists for: below
    /// the CUDA 13.5 floor. The 620 series that fixed it, and every verified
    /// machine's 616+, read as fine on Windows; the floor is Windows-only.
    #[test]
    fn driver_floor_is_the_cuda_toolkits_not_ours() {
        assert_eq!(driver_major("621.14"), Some(621));
        assert_eq!(driver_major("610.57"), Some(610));
        assert_eq!(driver_major("garbage"), None);
        assert!(driver_major("610.57").unwrap() < MIN_NVIDIA_DRIVER_MAJOR);
        assert!(driver_major("620.00").unwrap() >= MIN_NVIDIA_DRIVER_MAJOR);
        // Documented floor for the pinned Windows CUDA build (13.5 → R620).
        assert_eq!(MIN_NVIDIA_DRIVER_MAJOR, 620);
    }

    #[test]
    fn simulated_budget_overrides_the_probe() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::set_var("AGENTIC_SIMULATE_BUDGET_GB", "8");
        let budget = memory_budget();
        assert_eq!(budget.usable_bytes, 8 * BYTES_PER_GB);
        assert!(budget.source.contains("AGENTIC_SIMULATE_BUDGET_GB"));

        // Junk and non-positive values fall through to the real probe rather
        // than pinning the budget to zero and hiding every model.
        for bogus in ["", "abc", "0", "-4"] {
            std::env::set_var("AGENTIC_SIMULATE_BUDGET_GB", bogus);
            assert!(
                !memory_budget().source.contains("AGENTIC_SIMULATE"),
                "{bogus:?} should not be accepted as a budget"
            );
        }
        std::env::remove_var("AGENTIC_SIMULATE_BUDGET_GB");
    }

    // ── Simulation knobs ─────────────────────────────────────────────────

    fn knobs(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |name| {
            pairs
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.to_string())
        }
    }

    /// The pre-flight for an 8 GB card with 32 GB of RAM, as the plan's field
    /// test runs it.
    #[test]
    fn the_knobs_describe_a_card_and_the_ram_beside_it() {
        let budget = simulated_budget_from(&knobs(&[
            ("AGENTIC_SIMULATE_BUDGET_KIND", "nvidia_dedicated"),
            ("AGENTIC_SIMULATE_BUDGET_GB", "7.2"),
            ("AGENTIC_SIMULATE_HOST_GB", "32"),
        ]))
        .unwrap();
        assert_eq!(budget.kind, BudgetKind::NvidiaDedicated);
        assert_eq!(budget.usable_bytes, (7.2 * BYTES_PER_GB as f64) as u64);
        assert_eq!(budget.host_total_bytes, 32 * BYTES_PER_GB);
        // 32 GiB less the OS (7) and app (2) reserves.
        assert_eq!(budget.host_usable_bytes, 23 * BYTES_PER_GB);
        assert!(budget.simulated);
        // Real history stays clean: a pretend card has its own key.
        assert_eq!(budget.history_backend(), "simulated_nvidia_dedicated");
        assert!(budget.source.contains("AGENTIC_SIMULATE_BUDGET_KIND=nvidia_dedicated"));
    }

    /// The budget size is what turns simulation on; the other two knobs
    /// alone do nothing, and a single pool has no separate host RAM to set.
    #[test]
    fn the_refining_knobs_do_nothing_alone() {
        assert!(simulated_budget_from(&knobs(&[
            ("AGENTIC_SIMULATE_BUDGET_KIND", "nvidia_dedicated"),
            ("AGENTIC_SIMULATE_HOST_GB", "32"),
        ]))
        .is_none());

        let unified = simulated_budget_from(&knobs(&[
            ("AGENTIC_SIMULATE_BUDGET_KIND", "apple_unified"),
            ("AGENTIC_SIMULATE_BUDGET_GB", "16"),
            ("AGENTIC_SIMULATE_HOST_GB", "32"),
        ]))
        .unwrap();
        assert_eq!(unified.host_total_bytes, 0);
        assert_eq!(unified.host_usable_bytes, 0);

        // An unknown kind name is not a reason to refuse the simulation.
        let plain = simulated_budget_from(&knobs(&[
            ("AGENTIC_SIMULATE_BUDGET_KIND", "quantum"),
            ("AGENTIC_SIMULATE_BUDGET_GB", "8"),
        ]))
        .unwrap();
        assert_eq!(plain.kind, BudgetKind::Unknown);
        assert_eq!(plain.history_backend(), "simulated_unknown");
    }

    /// `name()` is the history key and the knob vocabulary; serde writes the
    /// same strings to the frontend. They must not drift apart.
    #[test]
    fn kind_names_match_what_serde_writes() {
        for kind in BudgetKind::ALL {
            assert_eq!(
                serde_json::to_value(kind).unwrap().as_str(),
                Some(kind.name()),
                "{kind:?}"
            );
            assert_eq!(BudgetKind::from_name(kind.name()), Some(kind));
        }
    }

    // ── Cards, and the RAM beside them ───────────────────────────────────

    fn smi(name: &str, mib: u64, pci_device: u16) -> NvidiaSmi {
        NvidiaSmi {
            name: name.to_string(),
            total_vram_bytes: mib * BYTES_PER_MB,
            driver_version: "621.14".to_string(),
            pci: Some(PciId {
                vendor: PCI_VENDOR_NVIDIA,
                device: pci_device,
            }),
        }
    }

    /// The 2080 laptop: 8 GB of VRAM, 32 GB of RAM.
    #[test]
    fn a_discrete_card_gets_a_host_allowance() {
        let budget = nvidia_budget(
            &smi("NVIDIA GeForce RTX 2080 Super with Max-Q Design", 8192, 0x1ED3),
            32 * BYTES_PER_GB,
        );
        assert_eq!(budget.kind, BudgetKind::NvidiaDedicated);
        assert_eq!(budget.usable_bytes, (8192.0 * 0.9 * BYTES_PER_MB as f64) as u64);
        assert_eq!(budget.host_total_bytes, 32 * BYTES_PER_GB);
        assert_eq!(budget.host_usable_bytes, 23 * BYTES_PER_GB);
        assert_eq!(budget.history_backend(), "nvidia_dedicated");
        assert!(budget.kind.is_dedicated());
    }

    /// RTX Spark at a 12 GB carve-out (12224 MiB is what `nvidia-smi`
    /// reported there): one pool, budgeted on the carve-out, with no second
    /// helping of the same RAM.
    #[test]
    fn rtx_spark_is_one_pool_budgeted_on_its_carve_out() {
        let budget = nvidia_budget(&smi("any name at all", 12224, 0x2E03), 32 * BYTES_PER_GB);
        assert_eq!(budget.kind, BudgetKind::NvidiaUnified);
        assert_eq!(budget.usable_bytes, 12224 * BYTES_PER_MB);
        assert_eq!(budget.host_total_bytes, 0);
        assert_eq!(budget.host_usable_bytes, 0);
        assert!(!budget.kind.is_dedicated());
        assert_eq!(budget.kind.accelerator(), Accelerator::Cuda);
        // Its history starts fresh under its own key, by design.
        assert_eq!(budget.history_backend(), "nvidia_unified");

    }

    /// NVIDIA's porting guide identifies an N1X by PCI vendor and device ID,
    /// and by nothing else: names and driver versions change with driver
    /// updates, and neither an Arm CPU nor an unlisted ID implies one.
    #[test]
    fn an_n1x_is_recognised_by_pci_id_alone() {
        let id = |vendor, device| Some(PciId { vendor, device });
        // The three documented variants, parsed from nvidia-smi's packed form.
        for packed in ["0x2E0310DE", "0x2E1310DE", "0x2E0610DE"] {
            assert!(is_rtx_spark_n1x(PciId::parse(packed)), "{packed}");
        }
        // An ordinary card, whatever it is called.
        let named_like_one = smi("NVIDIA RTX Spark N1X", 8192, 0x1ED3);
        assert_eq!(
            nvidia_budget(&named_like_one, 32 * BYTES_PER_GB).kind,
            BudgetKind::NvidiaDedicated
        );
        // The same device number under another vendor is not one.
        assert!(!is_rtx_spark_n1x(id(0x1002, 0x2E03)));
        // Nor is a GPU whose PCI id could not be read.
        assert!(!is_rtx_spark_n1x(None));
        assert_eq!(PciId::parse("[N/A]"), None);
        assert_eq!(PciId::parse("2E0310DE"), None);
    }

    /// The RAM floor, as measured: the spilled 26B needs 21–23 GB resident.
    #[test]
    fn host_allowance_keeps_room_for_the_rest_of_the_machine() {
        // A flat 9 GiB (OS 7 + app 2) whatever the machine's size.
        assert_eq!(host_usable_bytes(32 * BYTES_PER_GB), 23 * BYTES_PER_GB);
        assert_eq!(host_usable_bytes(24 * BYTES_PER_GB), 15 * BYTES_PER_GB);
        assert_eq!(host_usable_bytes(16 * BYTES_PER_GB), 7 * BYTES_PER_GB);
        assert_eq!(host_usable_bytes(8 * BYTES_PER_GB), 0);
        assert_eq!(host_usable_bytes(4 * BYTES_PER_GB), 0);
        assert_eq!(host_usable_bytes(0), 0);
    }

    /// `GlobalMemoryStatusEx` rejects a struct of the wrong size, and this
    /// one is declared by hand: 2 × u32 + 7 × u64.
    #[test]
    fn memory_status_struct_matches_the_windows_layout() {
        assert_eq!(std::mem::size_of::<MemoryStatusEx>(), 64);
    }

    // ── Apple Silicon ────────────────────────────────────────────────────

    /// Verbatim from an M1 Ultra launch (`tests-fixtures/llama_logs/
    /// metal_expert_spill.log`). Decimal megabytes.
    #[test]
    fn metals_working_set_line_parses() {
        let line = "0.00.071.114 I ggml_metal_device_init: recommendedMaxWorkingSetSize  = 55662.79 MB";
        assert_eq!(working_set::parse(line), Some(55_662_790_000));
        assert_eq!(working_set::parse("recommendedMaxWorkingSetSize = lots"), None);
        assert_eq!(working_set::parse("llama_context: n_ctx = 8192"), None);
    }

    #[test]
    fn apple_budget_prefers_explicit_then_measured_then_guessed() {
        let total = 64 * BYTES_PER_GB;
        let measured = Some(55_662_790_000);

        // An explicit wired limit is an instruction.
        let explicit = apple_budget(total, Some(40_000), measured);
        assert_eq!(explicit.usable_bytes, 40_000 * BYTES_PER_MB);

        // Otherwise what Metal itself reported — more than the 75 % guess.
        let reported = apple_budget(total, Some(0), measured);
        assert_eq!(reported.usable_bytes, 55_662_790_000);
        assert!(reported.source.contains("recommendedMaxWorkingSetSize"));
        let guessed = apple_budget(total, None, None);
        assert_eq!(guessed.usable_bytes, total / 4 * 3);
        assert!(reported.usable_bytes > guessed.usable_bytes);

        // A value larger than the machine came from somewhere else.
        assert_eq!(
            apple_budget(16 * BYTES_PER_GB, None, measured).usable_bytes,
            apple_budget(16 * BYTES_PER_GB, None, None).usable_bytes
        );
        assert_eq!(reported.host_usable_bytes, 0);
    }

    /// The cache is tied to the machine it was read on: the user folder can
    /// move to another computer, and the value must not follow it.
    #[test]
    fn the_remembered_working_set_belongs_to_one_machine() {
        // A memory size no real machine has, so the process-wide value this
        // sets cannot leak into the real-probe test.
        let odd_machine = 77 * BYTES_PER_GB;
        working_set::remember(60_000_000_000, odd_machine);
        assert_eq!(working_set::cached(odd_machine), Some(60_000_000_000));
        assert_eq!(working_set::cached(32 * BYTES_PER_GB), None);
    }

    #[test]
    fn wired_fraction_steps_up_on_larger_machines() {
        assert_eq!(default_wired_fraction(16 * BYTES_PER_GB), 0.67);
        assert_eq!(default_wired_fraction(32 * BYTES_PER_GB), 0.67);
        assert_eq!(default_wired_fraction(36 * BYTES_PER_GB), 0.75);
        assert_eq!(default_wired_fraction(64 * BYTES_PER_GB), 0.75);
    }

    #[test]
    fn real_probe_reports_a_usable_ceiling_below_total() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::remove_var("AGENTIC_SIMULATE_BUDGET_GB");
        assert!(total_memory_bytes() > 0, "expected a real RAM reading");
        let budget = memory_budget();
        // Windows with no NVIDIA or AMD card (a hosted CI runner, a PC with
        // integrated graphics) is "unknown" on purpose: see `memory_budget`.
        // Everywhere else the probe must produce a number.
        if cfg!(windows) && budget.kind == BudgetKind::Unknown {
            assert_eq!((budget.total_bytes, budget.usable_bytes), (0, 0));
            assert!(!budget.source.is_empty());
            return;
        }
        assert!(budget.total_bytes > 0, "expected a real memory reading");
        assert!(budget.usable_bytes > 0);
        assert!(
            budget.usable_bytes <= budget.total_bytes,
            "usable ({}) must not exceed total ({})",
            budget.usable_bytes,
            budget.total_bytes
        );
        assert!(!budget.source.is_empty());
    }
}
