//! Application settings management
//!
//! Settings are stored in userdata/settings.json and include:
//! - Selected model path
//! - UI preferences (font size, etc.)
//! - LLM parameters (temperature, etc.)

use std::path::PathBuf;
use std::sync::RwLock;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::paths::get_paths;

#[derive(Error, Debug)]
pub enum SettingsError {
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON parse error: {0}")]
    Json(#[from] serde_json::Error),
}

/// LLM generation parameters
///
/// Container-level `serde(default)` (here and on every settings struct below):
/// any field missing from settings.json falls back to the struct's Default
/// value instead of failing the whole parse — one absent or renamed key must
/// never silently reset the user's entire configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct LlmSettings {
    /// Path to the model file (relative to models/ or absolute)
    pub model_path: Option<String>,
    /// "Always override stories with this chat model" — when set, story-requested
    /// models are ignored and this local model is loaded instead. Player
    /// preference (relocated from the removed `models.chat_llm.default_path`).
    #[serde(default)]
    pub story_override_path: Option<String>,
    /// Generation temperature (0.0-2.0, default 0.7)
    pub temperature: f32,
    /// Top-p sampling (0.0-1.0, default 0.9)
    pub top_p: f32,
    /// Maximum tokens to generate (actual response content)
    pub max_tokens: u32,
    /// Extra token budget for chain-of-thought reasoning (e.g., Gemma 4 thinking mode).
    /// Added on top of max_tokens when sending requests to llama-server.
    /// Models that don't use thinking simply stop before hitting the limit.
    #[serde(default = "default_thinking_budget")]
    pub thinking_budget: u32,
    /// Context window size (for llama-server)
    pub context_size: u32,
    /// Number of GPU layers to offload (-1 = all)
    pub gpu_layers: i32,
    /// Maximum dedicated dialogue slots for story characters (slots 3..3+N-1).
    /// Each slot reserves one full slot-context of KV cache VRAM. Stories with
    /// more characters than this share the last dialogue slot. Changes take
    /// effect the next time a story is started — the server is never
    /// relaunched mid-game.
    #[serde(default = "default_max_character_slots")]
    pub max_character_slots: u32,
    /// Predictive beat pre-generation: when the next scene is deterministic
    /// (armed timer divert, or a single choice button), its beat generates in
    /// the background while the player idles so it plays instantly on
    /// arrival. Every speculation is visible in the Transparency Pane.
    #[serde(default = "default_predictive_generation")]
    pub predictive_generation: bool,
    /// Grammar-constrained JSON: every LLM call that expects a structured
    /// reply sends its JSON schema as llama.cpp `response_format`, so the
    /// sampler can only emit the exact shape the parser expects (no code
    /// fences, no `"dialogue": [...]` arrays, no stray prose). The one kill
    /// switch for that: off ⇒ no request carries a schema and the lenient
    /// parsers alone decide, exactly as before 2026-11. Read per request, so
    /// flipping it needs no relaunch. See `llm::structured`.
    #[serde(default = "default_json_grammar")]
    pub json_grammar: bool,
    /// Speculative decoding: when a draft/MTP head matching the chosen model
    /// is present under `models/`, llama-server drafts tokens with it and
    /// verifies them against the real model — identical output, fewer full
    /// forward passes. Has no effect when no matching head is installed.
    ///
    /// Whether it is actually *faster* depends on the backend, so the default
    /// is [`SpeculativeDecoding::Auto`] rather than a flat on/off. See
    /// [`SpeculativeDecoding`] for the measurements behind that.
    #[serde(default)]
    pub speculative_decoding: SpeculativeDecoding,
    /// The player's remembered model choice per STORY — "Don't ask again for
    /// this story" (2026-09-08, reversing the brief
    /// family-scoped experiment the same day: the checkbox lives on one
    /// story's screen, so its promise is about that story). Same-lineage proven models still
    /// substitute silently WITHOUT any pref — that layer stays family-wide.
    /// The most specific layer of model resolution: it beats
    /// `story_override_path`, which in turn beats the story's own `_llm_url`.
    /// (A stale `family_model_prefs` key in settings.json is ignored on load
    /// and dropped on the next save.)
    #[serde(default)]
    pub story_model_prefs: std::collections::HashMap<String, StoryModelPref>,
}

/// One story's remembered chat-model decision.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct StoryModelPref {
    /// Model to use for this story (path relative to `models/`).
    pub model_path: String,
    /// Remembered concurrency lever: cap on dialogue character slots for
    /// this story (fed to `ensure_dialogue_slots`).
    pub max_character_slots_override: Option<u32>,
    /// Remembered concurrency lever: per-slot context override.
    pub context_size_override: Option<u32>,
    /// True when the resolver wrote this automatically after the elected
    /// model's first successful load, rather than the player ticking
    /// "Don't ask again" — so reset copy can say "remembered automatically".
    pub implicit: bool,
    /// Wall-clock seconds since the Unix epoch when the choice was made.
    pub decided_at: u64,
}

fn default_thinking_budget() -> u32 {
    1024
}

fn default_max_character_slots() -> u32 {
    4
}

fn default_predictive_generation() -> bool {
    true
}

fn default_json_grammar() -> bool {
    true
}

/// Whether to use a draft/MTP head when one is available.
///
/// Speculative decoding trades extra draft passes for fewer full ones, so it
/// only pays off when the draft is accepted often enough to cover its own
/// dispatch cost — and that balance is backend-specific, not universal.
///
/// **Measured on an M1 Ultra (64 GB), Gemma 4 12B Q8_0 + its MTP head,
/// llama.cpp b10173, the app's own 7-slot launch args:**
///
/// | Workload | Without | With | Draft acceptance |
/// |---|---|---|---|
/// | Count to 40, temp 0 | 36.1 tok/s | 69.3 tok/s | 100%, mean len 5.0 |
/// | Story dialogue, temp 0.7 | 36.6 tok/s | 30.0 tok/s | ~30%, mean len 2.1 |
///
/// Deterministic text drafts almost perfectly and nearly doubles throughput;
/// real prose drafts about two tokens at ~30% acceptance and comes out ~18%
/// *slower*, because each draft-verify step is a separate Metal dispatch
/// whose cost exceeds what the speculation saves. Upstream reports the same
/// shape across draft depths on Apple Silicon
/// (ggml-org/llama.cpp#23752: −11% to −28% on an M1 Max).
///
/// Dialogue is this app's entire workload, so `Auto` turns speculation **off
/// on macOS/Metal** and on elsewhere, where dispatch overhead is far lower
/// relative to compute. `On`/`Off` override it — worth revisiting per backend
/// as llama.cpp's Metal path improves.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeculativeDecoding {
    /// Enabled where it measures faster: currently everywhere but Metal.
    #[default]
    Auto,
    On,
    Off,
}

impl SpeculativeDecoding {
    /// Resolve to a yes/no for this build's backend.
    pub fn enabled(self) -> bool {
        match self {
            SpeculativeDecoding::On => true,
            SpeculativeDecoding::Off => false,
            // macOS builds are Apple-Silicon/Metal only (scripts/build-mac.sh
            // refuses Intel), so target_os is a sufficient backend proxy here.
            SpeculativeDecoding::Auto => !cfg!(target_os = "macos"),
        }
    }
}

impl Default for LlmSettings {
    fn default() -> Self {
        Self {
            model_path: None,
            story_override_path: None,
            temperature: 0.7,
            top_p: 0.9,
            max_tokens: 512,
            thinking_budget: 1024,
            context_size: 8192,
            gpu_layers: -1, // Let llama.cpp fit GPU layers automatically
            max_character_slots: default_max_character_slots(),
            predictive_generation: true,
            json_grammar: true,
            speculative_decoding: SpeculativeDecoding::Auto,
            story_model_prefs: std::collections::HashMap::new(),
        }
    }
}

/// UI preferences
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct UiSettings {
    /// Base font size in pixels
    pub font_size: u32,
    /// UI scale factor (1.0 = 100%)
    pub ui_scale: f32,
    /// Enable high contrast mode
    pub high_contrast: bool,
    /// Reduce motion/animations
    pub reduce_motion: bool,
    /// Preferred dialogue input surface: "text" or "wheel".
    ///
    /// NOT where voice lives — see `voice_input` below.
    pub input_method: String,
    /// Push-to-talk dictation using macOS 26's on-device speech engine.
    ///
    /// Deliberately a separate flag rather than an `input_method` value:
    /// voice is *additive* to the text box (the transcript lands there so it
    /// can be read and corrected), not an alternative to it, so it does not
    /// belong on that mutually-exclusive axis.
    ///
    /// Defaults to OFF. Turning it on is the consent moment — it is what
    /// triggers the one-time microphone permission prompt and the model asset
    /// check. The microphone is never opened except between press and release.
    pub voice_input: bool,
    /// Send a dictated line the moment the hold is released (ON by default).
    /// OFF leaves the transcript in the text box so the player can correct it
    /// and press Send themselves.
    pub voice_auto_send: bool,
    /// 0.0..=1.0 text-box background alpha. None = story/theme default.
    /// Backgrounds only — text stays fully opaque.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_box_opacity: Option<f32>,
    /// Text-box backdrop blur in px (0 = none). None = story/theme default.
    /// Independent of `text_box_opacity` — the blur fogs the media behind
    /// the box even at low alpha, so it gets its own control.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_box_blur: Option<f32>,
    /// Dialogue font override: a FONT_STACKS keyword (sans/serif/mono/
    /// display/handwriting). None = story theme font (user > theme > app
    /// default). Keywords only — no external fonts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_family_override: Option<String>,
    /// Chiseled drop shadow on dialogue/choice text so text carries its own
    /// legibility and the box opacity/blur can go lower. ON by default.
    pub text_shadow_enabled: bool,
    /// Shadow blur radius in px ("softness").
    pub text_shadow_softness: f32,
    /// Shadow offset in px ("distance").
    pub text_shadow_distance: f32,
    /// Word-wheel appearance overrides.
    #[serde(default)]
    pub wheel: WheelAppearance,
    /// Launcher story-list tab: "played" / "unplayed" / "all". Sample
    /// stories (`_`-prefixed folders) show only under "all".
    /// Unknown values fall back to "unplayed" on
    /// the frontend.
    pub launcher_filter: String,
    /// The first-launch setup screen was shown and answered (Download or
    /// Not now). It is not shown again by itself; the Model Manager reopens it.
    pub setup_seen: bool,
}

impl Default for UiSettings {
    fn default() -> Self {
        Self {
            font_size: 16,
            ui_scale: 1.0,
            high_contrast: false,
            reduce_motion: false,
            input_method: "text".to_string(),
            voice_input: false,
            voice_auto_send: true,
            text_box_opacity: None,
            text_box_blur: None,
            font_family_override: None,
            text_shadow_enabled: true,
            text_shadow_softness: 2.0,
            text_shadow_distance: 1.0,
            wheel: WheelAppearance::default(),
            launcher_filter: "unplayed".to_string(),
            setup_seen: false,
        }
    }
}

/// User-level overrides for the word wheel's size and open-state scrim.
/// The wheel already sizes itself off the viewport and
/// the active input device; these are the "my TV is further away than yours"
/// escape hatches. None = app default, so an untouched settings.json stays
/// silent and the responsive tokens win. Dial values in at /wheel-tester.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WheelAppearance {
    /// 0.5..=2.0 multiplier on the responsive wheel size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<f32>,
    /// 0.7..=1.6 multiplier on the center hub's full-text preview type.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label_scale: Option<f32>,
    /// 0.0..=0.8 dim behind an open wheel. 0 = no dimming.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scrim_alpha: Option<f32>,
}

/// LEGACY single-value preset durations (milliseconds). Superseded by
/// [`TimerRanges`] (2026-11-12) but still read and written back untouched:
/// an older build reading this file keeps its own values, and a file that
/// predates `ranges` is converted from it once (`TimerSettings::resolve_ranges`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TimerDurations {
    pub very_short: u64,
    pub short: u64,
    pub medium: u64,
    pub long: u64,
    pub very_long: u64,
    pub marathon: u64,
}

impl Default for TimerDurations {
    fn default() -> Self {
        Self {
            very_short: 5000,
            short: 15000,
            medium: 30000,
            long: 60000,
            very_long: 120000,
            marathon: 300000,
        }
    }
}

/// User-level overrides for how the timer overlay looks and where it sits.
/// Author `# timer_*` tags set the per-scene defaults; values here win
/// (user > story).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TimerAppearance {
    /// top | bottom | top_left | top_right | bottom_left | bottom_right
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<String>,
    /// 0.0..1.0 overlay opacity
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f32>,
    /// Force a strong dark scrim + outline for legibility over any image.
    #[serde(default)]
    pub high_contrast: bool,
}

/// One duration preset's range, in SECONDS (decimals allowed). A timer that
/// names the preset draws a fresh random duration in `[min, max]` each time
/// it starts; `min == max` makes it fixed.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct TimerRange {
    pub min: f64,
    pub max: f64,
}

impl TimerRange {
    const fn new(min: f64, max: f64) -> Self {
        Self { min, max }
    }

    /// Non-finite → `fallback`; negatives → 0; a reversed pair is swapped.
    fn sanitized(self, fallback: TimerRange) -> TimerRange {
        if !self.min.is_finite() || !self.max.is_finite() {
            return fallback;
        }
        let (a, b) = (self.min.max(0.0), self.max.max(0.0));
        if a <= b { TimerRange::new(a, b) } else { TimerRange::new(b, a) }
    }
}

/// The player's range for each duration preset. Settings → You → Timers
/// edits these. (There is no zero preset: a story that wants no wait has no timer.)
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct TimerRanges {
    pub very_short: TimerRange,
    pub short: TimerRange,
    pub medium: TimerRange,
    pub long: TimerRange,
    pub very_long: TimerRange,
    pub marathon: TimerRange,
}

impl Default for TimerRanges {
    fn default() -> Self {
        Self {
            very_short: TimerRange::new(1.0, 3.0),
            short: TimerRange::new(8.0, 15.0),
            medium: TimerRange::new(15.0, 30.0),
            long: TimerRange::new(30.0, 70.0),
            very_long: TimerRange::new(60.0, 120.0),
            marathon: TimerRange::new(150.0, 400.0),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TimerSettings {
    /// Legacy single values — kept for older builds and the one-time
    /// conversion; the app reads `ranges`.
    pub durations: TimerDurations,
    /// Absent in a file written before ranges existed (field-level default
    /// → None); `resolve_ranges` fills it on load and before every save.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ranges: Option<TimerRanges>,
    pub pause_on_blur: bool,
    pub appearance: TimerAppearance,
}

impl Default for TimerSettings {
    fn default() -> Self {
        Self {
            durations: TimerDurations::default(),
            ranges: Some(TimerRanges::default()),
            pause_on_blur: false,
            appearance: TimerAppearance::default(),
        }
    }
}

impl TimerSettings {
    /// Make `ranges` present and sane.
    ///
    /// Conversion: a file with no
    /// `ranges` takes the new default ranges — except where the player had
    /// changed a legacy single value away from its old default; that value is
    /// kept as a fixed range (`min == max`), so no customization is lost.
    pub fn resolve_ranges(&mut self) {
        let defaults = TimerRanges::default();
        let mut ranges = match self.ranges.take() {
            Some(r) => r,
            None => {
                let old = TimerDurations::default();
                let d = &self.durations;
                let keep = |cur: u64, old_default: u64, new_default: TimerRange| {
                    if cur == old_default {
                        new_default
                    } else {
                        let s = cur as f64 / 1000.0;
                        TimerRange::new(s, s)
                    }
                };
                TimerRanges {
                    very_short: keep(d.very_short, old.very_short, defaults.very_short),
                    short: keep(d.short, old.short, defaults.short),
                    medium: keep(d.medium, old.medium, defaults.medium),
                    long: keep(d.long, old.long, defaults.long),
                    very_long: keep(d.very_long, old.very_long, defaults.very_long),
                    marathon: keep(d.marathon, old.marathon, defaults.marathon),
                }
            }
        };
        ranges.very_short = ranges.very_short.sanitized(defaults.very_short);
        ranges.short = ranges.short.sanitized(defaults.short);
        ranges.medium = ranges.medium.sanitized(defaults.medium);
        ranges.long = ranges.long.sanitized(defaults.long);
        ranges.very_long = ranges.very_long.sanitized(defaults.very_long);
        ranges.marathon = ranges.marathon.sanitized(defaults.marathon);
        self.ranges = Some(ranges);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MetronomeSettings {
    pub visual_feedback: String,
    pub haptic_feedback: bool,
}

impl Default for MetronomeSettings {
    fn default() -> Self {
        Self {
            visual_feedback: "none".to_string(),
            haptic_feedback: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct QteSettings {
    pub enabled: bool,
    pub timing_multiplier: f32,
    pub visual_cues: bool,
    pub audio_cues: bool,
    pub haptic_feedback: bool,
}

impl Default for QteSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            timing_multiplier: 1.0,
            visual_cues: true,
            audio_cues: true,
            haptic_feedback: true,
        }
    }
}

/// The player's permanent character sheet — who the PLAYER is, across every
/// story. Injected into dialogue prompts by any story that doesn't override
/// identity via the reserved `_player_*` Ink VARs (resolution: story VARs >
/// sheet > anonymous).
///
/// All optional: an empty sheet = the anonymous default ("you don't know
/// their name unless they tell you"). The name is NEVER written into `.mv2`
/// frames or compacted statements — memory keys the player as "the player"
/// (canonical token), so editing this sheet never corrupts or migrates
/// stored memories.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PlayerSettings {
    /// Display name characters may call the player (e.g. "James").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Pronouns (e.g. "he/him", "she/her", "they/them"). Always injected
    /// when set, even while the name is unknown — a name can be a secret,
    /// pronouns are not (this is what stops gendered-monologue drift).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pronouns: Option<String>,
    /// One-line persona ("Superman", "a retired detective with bad knees").
    /// Kept short by the settings UI — it rides every generation.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub persona: Option<String>,
}

// NOTE: Model download URLs/paths and the `custom_models` registry used to live
// here (`ModelSettings`). They moved to the code-default registry + optional
// `userdata/models.yml` override — see `fs::model_registry`. Persisting defaults
// into settings.json caused stale model URLs to survive app upgrades.

/// Media analysis settings (CLIP + VLM pipeline).
///
/// Which VLM/CLIP model to run is resolved from the model registry
/// (`fs::model_registry`: code defaults <- `models.yml`), not stored here — that
/// keeps the downloaded file and the loaded file in lockstep and lets default
/// updates reach upgraders. Only true player/hardware preferences live here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MediaAnalysisSettings {
    /// Auto-analyze without prompting ("don't ask me again")
    pub auto_analyze: bool,
    /// Legacy user-added custom model entries. Custom models now live in
    /// `models.yml`; any entries still here are merged in at read time so old
    /// settings.json files don't lose them.
    #[serde(default)]
    pub custom_models: Vec<crate::analysis::models::CustomModel>,
    // No `hybrid_retrieval` key: description-weighted image search is always
    // on (2026-11-15). A settings.json that still carries the key loads
    // normally — the value is ignored and dropped on the next save.
}

impl Default for MediaAnalysisSettings {
    fn default() -> Self {
        Self {
            auto_analyze: false,
            custom_models: Vec::new(),
        }
    }
}

/// Main application settings
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Settings {
    /// LLM configuration
    pub llm: LlmSettings,
    /// UI preferences
    pub ui: UiSettings,
    /// Timer system configuration
    pub timer: TimerSettings,
    /// Metronome configuration
    pub metronome: MetronomeSettings,
    /// QTE (Quick Time Event) configuration
    pub qte: QteSettings,
    /// Media analysis configuration (CLIP + VLM)
    pub media_analysis: MediaAnalysisSettings,
    /// The player's permanent character sheet (name/pronouns/persona)
    pub player: PlayerSettings,
    /// Last opened story (for "Continue" feature)
    pub last_story: Option<String>,
    /// Last used character
    pub last_character: Option<String>,
}

/// Copy an unparseable settings.json to settings.json.bak so a later save
/// (which would overwrite the file with defaults) can't destroy the user's
/// values. Write-once: an existing .bak from the same failure loop is kept.
fn backup_corrupt_settings(path: &std::path::Path) -> Option<PathBuf> {
    let bak = path.with_extension("json.bak");
    if bak.exists() {
        return Some(bak);
    }
    std::fs::copy(path, &bak).ok().map(|_| bak)
}

impl Settings {
    /// Load settings from disk, or create default if not found.
    ///
    /// A parse failure backs the file up to settings.json.bak, records the
    /// error for the frontend (`take_settings_load_error`), and returns Err —
    /// callers fall back to defaults, but the user's file survives and the UI
    /// can say so.
    pub fn load() -> Result<Self, SettingsError> {
        let path = get_paths().settings_file();

        if path.exists() {
            let content = std::fs::read_to_string(&path)?;
            match serde_json::from_str::<Settings>(&content) {
                Ok(mut settings) => {
                    settings.normalize_paths(&get_paths().models);
                    settings.timer.resolve_ranges();
                    Ok(settings)
                }
                Err(e) => {
                    let bak = backup_corrupt_settings(&path);
                    let bak_note = bak
                        .as_ref()
                        .map(|b| format!(" Your file was backed up to {}.", b.display()))
                        .unwrap_or_default();
                    let message = format!(
                        "settings.json could not be read ({e}); using defaults.{bak_note}"
                    );
                    log::error!("{message}");
                    *SETTINGS_LOAD_ERROR.write().unwrap() = Some(message);
                    Err(e.into())
                }
            }
        } else {
            // Create default settings
            let settings = Settings::default();
            settings.save()?;
            Ok(settings)
        }
    }

    /// Save settings to disk
    pub fn save(&self) -> Result<(), SettingsError> {
        let path = get_paths().settings_file();

        // Ensure parent directory exists
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let content = serde_json::to_string_pretty(self)?;
        std::fs::write(&path, content)?;
        Ok(())
    }

    /// Get the full path to the configured model
    pub fn model_full_path(&self) -> Option<PathBuf> {
        self.llm
            .model_path
            .as_ref()
            .map(|p| get_paths().resolve_model_path(p))
    }

    /// Store every model path relative to `models/` (`stored_path.rs`),
    /// re-pointing absolute paths left from an earlier folder location at the
    /// same file here. Runs on load and before every save, so whatever a
    /// caller hands in, settings.json never pins a model to one location.
    pub fn normalize_paths(&mut self, models: &std::path::Path) {
        use super::stored_path::rebase;
        let llm = &mut self.llm;
        for path in [&mut llm.model_path, &mut llm.story_override_path].into_iter().flatten() {
            *path = rebase(path, models);
        }
        for pref in llm.story_model_prefs.values_mut() {
            pref.model_path = rebase(&pref.model_path, models);
        }
    }
}

/// Global settings instance with thread-safe access
static SETTINGS: RwLock<Option<Settings>> = RwLock::new(None);

/// Why the last settings load fell back to defaults, if it did. The frontend
/// queries this once at startup (get_settings_load_error command) and shows a
/// toast; the backup path is included in the message.
static SETTINGS_LOAD_ERROR: RwLock<Option<String>> = RwLock::new(None);

/// The settings-load failure message, if the last load fell back to defaults.
pub fn get_settings_load_error() -> Option<String> {
    SETTINGS_LOAD_ERROR.read().unwrap().clone()
}

/// Get the current settings, loading from disk if necessary
pub fn get_settings() -> Settings {
    {
        let guard = SETTINGS.read().unwrap();
        if let Some(ref settings) = *guard {
            return settings.clone();
        }
    }

    // Load settings
    let settings = Settings::load().unwrap_or_default();

    {
        let mut guard = SETTINGS.write().unwrap();
        *guard = Some(settings.clone());
    }

    settings
}

/// Update settings and save to disk
pub fn update_settings<F>(f: F) -> Result<(), SettingsError>
where
    F: FnOnce(&mut Settings),
{
    let mut guard = SETTINGS.write().unwrap();

    let settings = guard.get_or_insert_with(|| Settings::load().unwrap_or_default());
    f(settings);
    settings.normalize_paths(&get_paths().models);
    settings.timer.resolve_ranges();
    settings.save()?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_settings() {
        let settings = Settings::default();
        assert_eq!(settings.llm.temperature, 0.7);
        assert_eq!(settings.ui.font_size, 16);
    }

    #[test]
    fn test_settings_serialization() {
        let settings = Settings::default();
        let json = serde_json::to_string(&settings).expect("Should serialize");
        let parsed: Settings = serde_json::from_str(&json).expect("Should deserialize");
        assert_eq!(parsed.llm.temperature, settings.llm.temperature);
    }

    #[test]
    fn a_retired_hybrid_retrieval_key_loads_and_is_not_saved_back() {
        // The key was a setting until 2026-11-15; a file that saved `false`
        // while that was the default must still load, and the key must not
        // survive a save (nothing reads it any more).
        let old: Settings = serde_json::from_str(
            r#"{ "media_analysis": { "auto_analyze": true, "hybrid_retrieval": false } }"#,
        )
        .unwrap();
        assert!(old.media_analysis.auto_analyze);
        let saved = serde_json::to_string(&old).unwrap();
        assert!(!saved.contains("hybrid_retrieval"));
    }

    #[test]
    fn partial_settings_fill_missing_fields_with_defaults() {
        // Only a couple of fields present — everything else must come from
        // Default, not fail the parse (container-level serde(default)).
        let partial = r#"{
            "llm": { "temperature": 1.3 },
            "ui": { "font_size": 22 },
            "timer": { "durations": { "short": 9000 } }
        }"#;
        let parsed: Settings = serde_json::from_str(partial).expect("partial settings must parse");
        assert_eq!(parsed.llm.temperature, 1.3);
        assert_eq!(parsed.llm.top_p, 0.9); // default
        assert_eq!(parsed.ui.font_size, 22);
        assert_eq!(parsed.ui.input_method, "text"); // default
        assert_eq!(parsed.timer.durations.short, 9000);
        assert_eq!(parsed.timer.durations.medium, 30000); // default
        // A pre-ranges file parses with no ranges; resolve_ranges converts it.
        assert!(parsed.timer.ranges.is_none());
        assert!(parsed.qte.enabled); // whole missing section → defaults
        // A settings.json written before ui.wheel existed must still load, with
        // every wheel override unset so the responsive CSS tokens win.
        assert!(parsed.ui.wheel.scale.is_none());
        assert!(parsed.ui.wheel.label_scale.is_none());
        assert!(parsed.ui.wheel.scrim_alpha.is_none());
    }

    #[test]
    fn wheel_appearance_round_trips_and_omits_unset_fields() {
        let mut settings = Settings::default();
        settings.ui.wheel.scale = Some(1.4);
        let json = serde_json::to_string(&settings).unwrap();
        // Unset overrides stay out of the file entirely (skip_serializing_if),
        // so "never touched" and "explicitly default" don't get conflated.
        assert!(json.contains("\"scale\":1.4"));
        assert!(!json.contains("label_scale"));

        let parsed: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.ui.wheel.scale, Some(1.4));
        assert!(parsed.ui.wheel.label_scale.is_none());
    }

    #[test]
    fn empty_object_parses_to_full_defaults() {
        let parsed: Settings = serde_json::from_str("{}").expect("empty settings must parse");
        assert_eq!(parsed.llm.temperature, Settings::default().llm.temperature);
        assert_eq!(parsed.timer.durations.marathon, 300000);
        // A pre-sheet settings.json loads with an empty (anonymous) sheet.
        assert!(parsed.player.name.is_none());
    }

    #[test]
    fn timer_ranges_convert_from_legacy_durations_keeping_custom_values() {
        // short was customized (9 s); medium was left at the old default.
        let mut parsed: Settings = serde_json::from_str(
            r#"{ "timer": { "durations": { "short": 9000, "medium": 30000 } } }"#,
        )
        .unwrap();
        parsed.timer.resolve_ranges();
        let r = parsed.timer.ranges.clone().unwrap();
        assert_eq!(r.short, TimerRange::new(9.0, 9.0)); // custom → fixed range
        assert_eq!(r.medium, TimerRanges::default().medium); // old default → new range
        assert_eq!(r.marathon, TimerRange::new(150.0, 400.0));
        // The legacy key is written back untouched for older builds.
        let json = serde_json::to_string(&parsed).unwrap();
        assert!(json.contains("\"durations\""));
        assert!(json.contains("\"short\":9000"));
        assert!(json.contains("\"ranges\""));
    }

    #[test]
    fn timer_ranges_round_trip_and_sanitize() {
        let mut parsed: Settings = serde_json::from_str(
            r#"{ "timer": { "ranges": { "short": { "min": 2.3, "max": 2.5 }, "long": { "min": 90, "max": 40 }, "medium": { "min": -5, "max": 10 } } } }"#,
        )
        .unwrap();
        parsed.timer.resolve_ranges();
        let r = parsed.timer.ranges.clone().unwrap();
        assert_eq!(r.short, TimerRange::new(2.3, 2.5)); // fractions kept
        assert_eq!(r.long, TimerRange::new(40.0, 90.0)); // reversed → swapped
        assert_eq!(r.medium, TimerRange::new(0.0, 10.0)); // negative → 0
        assert_eq!(r.very_short, TimerRange::new(1.0, 3.0)); // missing preset → default
        // Present ranges win over legacy values (no conversion).
        assert_eq!(Settings::default().timer.ranges, Some(TimerRanges::default()));
    }

    #[test]
    fn player_sheet_round_trips_and_omits_unset_fields() {
        let mut settings = Settings::default();
        settings.player.name = Some("James".to_string());
        settings.player.pronouns = Some("he/him".to_string());
        let json = serde_json::to_string(&settings).unwrap();
        // Unset fields stay out of the file (skip_serializing_if): "never
        // filled in" and "explicitly empty" don't get conflated.
        assert!(json.contains("\"name\":\"James\""));
        assert!(json.contains("\"pronouns\":\"he/him\""));
        assert!(!json.contains("persona"));

        let parsed: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.player.name.as_deref(), Some("James"));
        assert_eq!(parsed.player.pronouns.as_deref(), Some("he/him"));
        assert!(parsed.player.persona.is_none());
    }

    #[test]
    fn corrupt_settings_backup_is_write_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, "{ this is not json").unwrap();

        let bak = backup_corrupt_settings(&path).expect("backup should be created");
        assert!(bak.exists());
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), "{ this is not json");

        // A second failure loop must not overwrite the original backup.
        std::fs::write(&path, "different corruption").unwrap();
        let bak2 = backup_corrupt_settings(&path).expect("existing backup returned");
        assert_eq!(bak, bak2);
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), "{ this is not json");
    }

    // ── Legacy-config compatibility ─────────────────────────────────────
    // Model URLs/paths moved out of settings.json to fs::model_registry; those
    // tests now live there. These guard that OLD settings.json files (which
    // still carry the removed `models` block and the dropped media_analysis
    // model-path fields) still deserialize cleanly — serde ignores unknown keys.

    #[test]
    fn old_settings_with_models_block_still_deserializes() {
        // A settings.json written by an older build, with the now-removed
        // `models` registry block and the dropped media_analysis path fields.
        let old_json = r#"{
            "llm": {
                "model_path": null,
                "temperature": 0.7,
                "top_p": 0.9,
                "max_tokens": 512,
                "thinking_budget": 1024,
                "context_size": 8192,
                "gpu_layers": -1
            },
            "ui": {
                "font_size": 16,
                "ui_scale": 1.0,
                "high_contrast": false,
                "reduce_motion": false,
                "input_method": "text"
            },
            "timer": {
                "durations": {"very_short":5000,"short":15000,"medium":30000,"long":60000,"very_long":120000,"marathon":300000},
                "pause_on_blur": false,
                "appearance": {"high_contrast": false}
            },
            "metronome": {"visual_feedback":"none","haptic_feedback":false},
            "qte": {"enabled":true,"timing_multiplier":1.0,"visual_cues":true,"audio_cues":true,"haptic_feedback":true},
            "media_analysis": {
                "auto_analyze": true,
                "vlm_model": "analysis/old-stale.gguf",
                "vlm_mmproj": "analysis/old-mmproj.gguf",
                "clip_model": null,
                "clip_use_gpu": true,
                "custom_models": []
            },
            "models": {
                "vlm": {
                    "model_url": "https://huggingface.co/bartowski/gemma-3-4b-it-GGUF/resolve/main/old.gguf",
                    "mmproj_url": "https://example.com/old-mmproj.gguf",
                    "model_path": "analysis/old.gguf",
                    "mmproj_path": "analysis/old-mmproj.gguf"
                }
            },
            "last_story": null,
            "last_character": null
        }"#;

        let parsed: Settings =
            serde_json::from_str(old_json).expect("old settings.json must still load");
        // The removed `models` block and stale vlm_model are simply ignored;
        // real player prefs survive.
        assert!(parsed.media_analysis.auto_analyze);
        // `clip_use_gpu` was removed 2026-10-03 (CLIP is CPU-only on every
        // OS); an old settings.json still carrying it loads unchanged.
        assert!(parsed.llm.story_override_path.is_none());
    }

    #[test]
    fn story_override_path_round_trips() {
        let mut settings = Settings::default();
        settings.llm.story_override_path = Some("analysis/my-chat.gguf".to_string());
        let json = serde_json::to_string(&settings).unwrap();
        let parsed: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(
            parsed.llm.story_override_path.as_deref(),
            Some("analysis/my-chat.gguf")
        );
    }

    #[test]
    fn speculative_decoding_defaults_to_auto() {
        assert_eq!(
            LlmSettings::default().speculative_decoding,
            SpeculativeDecoding::Auto
        );
    }

    #[test]
    fn explicit_speculative_decoding_settings_win_over_the_backend() {
        assert!(SpeculativeDecoding::On.enabled());
        assert!(!SpeculativeDecoding::Off.enabled());
    }

    /// Metal measures slower on real dialogue (see `SpeculativeDecoding`), so
    /// `Auto` must not silently enable it there.
    #[test]
    fn auto_follows_the_backend() {
        assert_eq!(
            SpeculativeDecoding::Auto.enabled(),
            !cfg!(target_os = "macos")
        );
    }

    #[test]
    fn speculative_decoding_round_trips_as_snake_case() {
        let json = r#"{"llm":{"speculative_decoding":"on"}}"#;
        let parsed: Settings = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.llm.speculative_decoding, SpeculativeDecoding::On);

        // Absent in an older settings.json ⇒ Auto, not a hard on/off.
        let parsed: Settings = serde_json::from_str(r#"{"llm":{}}"#).unwrap();
        assert_eq!(parsed.llm.speculative_decoding, SpeculativeDecoding::Auto);
    }

    /// The grammar switch defaults ON and an older settings.json without the
    /// key gets that default — the kill switch is only ever an explicit opt-out.
    #[test]
    fn json_grammar_defaults_on_and_round_trips() {
        let parsed: Settings = serde_json::from_str(r#"{"llm":{}}"#).unwrap();
        assert!(parsed.llm.json_grammar);
        assert!(LlmSettings::default().json_grammar);

        let parsed: Settings = serde_json::from_str(r#"{"llm":{"json_grammar":false}}"#).unwrap();
        assert!(!parsed.llm.json_grammar);
        let json = serde_json::to_string(&parsed).unwrap();
        assert!(json.contains(r#""json_grammar":false"#));
    }
}
