/**
 * Bridge to Tauri backend
 *
 * Provides typed wrappers around Tauri invoke() calls.
 * All backend communication goes through these functions.
 */

import {
  invoke as tauriInvoke,
  type InvokeArgs,
  type InvokeOptions,
} from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { beginInFlight, trackInFlight } from "$lib/inFlight";

/** Every backend call registers in the in-flight registry while pending, so
 *  a stall report can name a command that never answered. */
function invoke<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  // Promise.resolve: test mocks may hand back a plain value.
  return trackInFlight("invoke", cmd, Promise.resolve(tauriInvoke<T>(cmd, args, options)));
}

/**
 * True when running inside the Tauri shell. False in a plain browser —
 * i.e. `pnpm exec vite dev --host` opened from a phone/desktop browser to
 * test frontend-only pieces (e.g. /gesture-tester). In that mode any
 * invoke()/listen() throws (`window.__TAURI_INTERNALS__` is undefined), so
 * always-mounted components must gate their Tauri wiring on this.
 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// Types matching Rust structs

export interface AppPathsInfo {
  content_root: string;
  characters: string;
  stories: string;
  models: string;
  userdata: string;
  logs: string;
  is_dev: boolean;
  is_portable: boolean;
  /** Where the user folder is when nothing moves it; holds user_folder.toml. */
  default_root: string;
  /** The user folder came from user_folder.toml (another drive or a share). */
  is_redirected: boolean;
}

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

export interface LlmSettings {
  model_path: string | null;
  /** "Always override stories with this chat model" — player preference. */
  story_override_path: string | null;
  temperature: number;
  top_p: number;
  max_tokens: number;
  context_size: number;
  gpu_layers: number;
  /** Max dedicated dialogue slots for story characters (slots 3..3+N-1).
   *  Takes effect the next time a story is started. */
  max_character_slots: number;
  /** Predictive beat pre-generation (deterministic destinations only).
   *  Default true; every speculation is visible in the Transparency Pane. */
  predictive_generation: boolean;
  /** Grammar-constrained JSON on every structured LLM call (llama.cpp
   *  `response_format`). Default true. The kill switch: off ⇒ no request
   *  carries a schema and the lenient parsers alone decide. Gated in Rust per
   *  request; the frontend always offers its schema and never reads this. */
  json_grammar: boolean;
  /** Use a draft/MTP head when one matching the chosen model is installed.
   *  "auto" enables it only where it measures faster — off on macOS/Metal,
   *  where real dialogue drafts too unpredictably to beat the dispatch cost.
   *  No effect when no matching head is present. */
  speculative_decoding: SpeculativeDecoding;
  /** The player's remembered model choice per STORY ("Don't ask again for
   *  this story"). Outranks story_override_path. Write via
   *  setStoryModelPref(). */
  story_model_prefs: Record<string, StoryModelPref>;
}

/** Speculative-decoding preference. See `LlmSettings.speculative_decoding`. */
export type SpeculativeDecoding = 'auto' | 'on' | 'off';

/** One story's remembered chat-model decision. */
export interface StoryModelPref {
  model_path: string;
  max_character_slots_override: number | null;
  context_size_override: number | null;
  /** Recorded automatically after a first proven run rather than by the
   *  player ticking "Don't ask again" — reset copy should say so. */
  implicit: boolean;
  decided_at: number;
}

export interface UiSettings {
  font_size: number;
  ui_scale: number;
  high_contrast: boolean;
  reduce_motion: boolean;
  input_method: string;
  /** Push-to-talk dictation via macOS 26's on-device speech engine.
   * Deliberately NOT an `input_method` value:
   *  voice is additive to the text box — you need the box to see and correct
   *  the transcript — so it doesn't belong on that mutually-exclusive axis.
   *  Default off; enabling is the consent moment for the mic permission. */
  voice_input?: boolean;
  /** Send a dictated line on release (default true). False leaves it in the
   *  box to correct and send by hand. */
  voice_auto_send?: boolean;
  /** 0..1 text-box background alpha; unset = story/theme default.
   *  Backgrounds only — text stays fully opaque (user > story). */
  text_box_opacity?: number | null;
  /** Text-box backdrop blur in px (0 = none); unset = story/theme default.
   *  Independent of opacity — blur fogs the media even at low alpha. */
  text_box_blur?: number | null;
  /** Dialogue font override: a FONT_STACKS keyword (sans/serif/mono/display/
   *  handwriting); unset = story theme font (user > theme > app default). */
  font_family_override?: string | null;
  /** Chiseled drop shadow on dialogue/choice text (default true) so text
   *  stays legible when box opacity/blur are lowered. */
  text_shadow_enabled?: boolean;
  /** Shadow blur radius in px ("softness", default 2). */
  text_shadow_softness?: number;
  /** Shadow offset in px ("distance", default 1). */
  text_shadow_distance?: number;
  /** Word-wheel size/scrim overrides; unset = responsive app default. */
  wheel?: WheelAppearance;
  /** Launcher story-list tab: "played" / "unplayed" / "all" (default
   *  "unplayed"; the launcher opens on "all" when the saved tab is empty).
   *  `_` sample stories show only under "all". */
  launcher_filter?: string;
  /** The first-launch setup screen was answered (Download or Not now). */
  setup_seen?: boolean;
}

/** User overrides for the word wheel. The wheel already
 *  sizes itself off the viewport and the active input device; these are the
 *  "my TV is further away than yours" escape hatches. Dial values in at
 *  /wheel-tester, then set them here. */
export interface WheelAppearance {
  /** 0.5..2 multiplier on the responsive wheel size. */
  scale?: number | null;
  /** 0.7..1.6 multiplier on the center hub's full-text preview type. */
  label_scale?: number | null;
  /** 0..0.8 dim behind an open wheel. 0 = no dimming. */
  scrim_alpha?: number | null;
}

export interface TimerDurations {
  very_short: number;
  short: number;
  medium: number;
  long: number;
  very_long: number;
  marathon: number;
}

/** User-level overrides for how the timer overlay looks and sits on screen.
 *  Author tags set the per-scene defaults; a value set here wins (user > story). */
export interface TimerAppearance {
  position?: string;       // top | bottom | top_left | top_right | bottom_left | bottom_right
  opacity?: number;        // 0..1 overlay opacity
  high_contrast?: boolean; // force a strong dark scrim + outline for legibility
}

/** One duration preset's range in SECONDS (decimals allowed). A timer that
 *  names the preset draws a fresh random duration in [min, max] each start. */
export interface TimerRange {
  min: number;
  max: number;
}

/** The player's range per duration preset. */
export interface TimerRanges {
  very_short: TimerRange;
  short: TimerRange;
  medium: TimerRange;
  long: TimerRange;
  very_long: TimerRange;
  marathon: TimerRange;
}

export interface TimerSettings {
  /** The player's preset ranges. Always present in settings from the backend
   *  (Rust `resolve_ranges` fills a pre-ranges file); absent → defaults. */
  ranges?: TimerRanges;
  /** LEGACY single values in ms — kept on disk for older builds and the
   *  one-time conversion; the app reads `ranges`. */
  durations?: TimerDurations;
  pause_on_blur: boolean;
  appearance?: TimerAppearance;
}

export interface MetronomeSettings {
  visual_feedback: string;
  haptic_feedback: boolean;
}

export interface QteSettings {
  enabled: boolean;
  timing_multiplier: number;
  visual_cues: boolean;
  audio_cues: boolean;
  haptic_feedback: boolean;
}

export interface MediaAnalysisSettings {
  auto_analyze: boolean;
  /** Legacy user-added custom models; the registry (models.yml) is the new home. */
  custom_models: unknown[];
}

/**
 * Read-only view of the resolved model registry (code defaults <- models.yml).
 * Model URLs/paths are no longer stored in settings.json — to override any
 * value the user edits `userdata/models.yml`. See {@link getModelsConfig}.
 */
export interface ResolvedTextEmbedding {
  model_url: string;
  model_path: string;
  tokenizer_url: string;
  tokenizer_path: string;
  /** `models.yml` names both files itself (required for any model but the default). */
  own_files?: boolean;
  /** The model's description from `models.yml`; all unset = the default model. */
  model?: string | null;
  dimension?: number | null;
  pooling?: string | null;
  max_tokens?: number | null;
  query_prefix?: string | null;
  document_prefix?: string | null;
  pad_token?: string | null;
  pad_id?: number | null;
}

export interface ResolvedVlm {
  /** `vlm.repo` from models.yml — a model family the size recommendation
   *  comes from; null = the built-in tiers. */
  repo: string | null;
  model_url: string;
  model_path: string;
  mmproj_url: string;
  mmproj_path: string;
  /** `vlm.prompt` override from models.yml; null = built-in prompt. */
  prompt: string | null;
}

export interface ResolvedClip {
  visual_url: string;
  textual_url: string;
  tokenizer_url: string;
  path: string;
}

export interface ResolvedChatLlm {
  /** Hugging Face repo (`org/repo`) the chat model browser lists. */
  repo: string;
  default_url: string | null;
  default_path: string | null;
}

export interface ModelsConfigView {
  text_embedding: ResolvedTextEmbedding;
  vlm: ResolvedVlm;
  clip: ResolvedClip;
  chat_llm: ResolvedChatLlm;
  /** Whether an HF token is configured in models.yml (the token itself is never sent). */
  hf_token_set: boolean;
  /** The player chose a VLM in models.yml; otherwise it follows app updates. */
  vlm_overridden: boolean;
  /** The player chose a chat model family in models.yml. */
  chat_repo_overridden: boolean;
  default_vlm_model_path: string;
  default_chat_repo: string;
  /** Absolute path of models.yml. */
  file_path: string;
  /** YAML error that made the app ignore models.yml, if any. */
  file_error: string | null;
}

/** A newer default image-analysis model is available (see get_model_upgrade_status). */
export interface VlmUpgradeOffer {
  installed_label: string;
  retired_model_path: string;
  retired_mmproj_path: string;
}

/** A former default model file that nothing uses any more. */
export interface RetiredFile {
  path: string;
  size_bytes: number;
}

export interface VlmUpgradeStatus {
  offer: VlmUpgradeOffer | null;
  cleanup: RetiredFile[];
}

/**
 * The player's permanent character sheet — who the PLAYER is, across every
 * story. Injected into dialogue prompts unless the story overrides identity
 * via the reserved `_player_*` Ink VARs. All optional; empty = anonymous.
 * Never written into `.mv2` memory (memory keys the player as "the player"),
 * so editing the sheet never migrates or corrupts stores.
 */
export interface PlayerSettings {
  name?: string | null;
  pronouns?: string | null;
  persona?: string | null;
}

export interface Settings {
  llm: LlmSettings;
  ui: UiSettings;
  timer: TimerSettings;
  metronome: MetronomeSettings;
  qte: QteSettings;
  media_analysis: MediaAnalysisSettings;
  player: PlayerSettings;
  last_story: string | null;
  last_character: string | null;
}

// LLM Types

export interface ServerStatus {
  running: boolean;
  port: number | null;
  model_path: string | null;
  model_name: string | null;
  ready: boolean;
}

export interface LoadModelRequest {
  model_path: string;
  binary_path?: string;
  n_gpu_layers?: number;
  ctx_size?: number;
  /** Total slots to launch with (3 infrastructure + one per story
   *  character). Omitted = the minimum, 4. A story launch passes its own
   *  count so the engine starts once, not twice. */
  n_parallel?: number;
  /** Where the load is shown and what it yields to. Omitted = "dialog", the
   *  blocking loading dialog. "quiet": the player's load, reported by
   *  another screen (the story loading screen). "background": started by
   *  the app ahead of Play; yields to any load the player asks for. */
  presentation?: "dialog" | "quiet" | "background";
}

export interface LoadModelResponse {
  success: boolean;
  port: number | null;
  model_name: string | null;
  error: string | null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatCompletionChoice {
  index: number;
  message: ChatMessage;
  finish_reason: string | null;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage?: Usage;
}

// Module Types

export interface CharacterImage {
  filename: string;
  path: string;
  /**
   * Sidecar path when one exists. The text is not loaded with the character —
   * `readMediaDescriptions` / `readDescriptionMap` fetch it for the few
   * candidates a search considers (lazy descriptions, 2026-10-03).
   */
  description_path: string | null;
}

export interface ConversationPatterns {
  information_gathering: string[];
  failure_handling: string[];
}

export interface CharacterBoundaries {
  will_do: string[];
  wont_do: string[];
}

/**
 * One STATE of a series outfit, declared as `[outfit.<name>.<N>]` in the
 * character TOML. `state` is the 1-based number and must match the media
 * folder `<base>/<state>` (validated contiguous at character load).
 * `label` is authoring/diagnostic metadata only.
 */
export interface SeriesState {
  state: number;
  label?: string;
  prompt: string;
  beat_hint?: string;    // overrides the outfit-level default while active
  folder?: string;       // overrides <base>/<state>
}

/**
 * A TRANSITION between adjacent states — the "becoming" imagery/direction a
 * `# outfit_transition` knot plays. `transition: N` means INTO state N;
 * images live in `<base>/t<N>`. Never consumes a state number.
 */
export interface SeriesTransition {
  transition: number;
  label?: string;
  /** Dialogue direction WHILE the transition plays (overrides the destination
   *  state's beat_hint). Ignored when the transition is skipped. */
  beat_hint?: string;
  /** Media-selection hints and future image-generation inputs. */
  prompts?: string[];
  folder?: string;       // overrides <base>/t<transition>
}

/** Narrow with `"state" in entry` / `"transition" in entry`. */
export type SeriesEntry = SeriesState | SeriesTransition;

/**
 * One outfit declaration (`[outfit.<id>]` in the character TOML; the table
 * name is the id). Plain outfit: no `series`. Series outfit: an interleaved
 * list of numbered states and optional transitions, assembled by the loader
 * from the numbered sub-tables. One outfit, one series — no cross-outfit
 * progressions.
 */
export interface OutfitItem {
  id: string;
  /** Short human-facing identity safe to speak ("Charcoal suit",
   *  "Suppressing fire", "Walkout planks"). Falls back to a humanized id. */
  label?: string;
  prompt: string;
  tags?: string[];
  folder?: string;       // defaults to id
  beat_hint?: string;    // outfit-level default
  fits?: string;         // routing hint for # outfit_request: / # decide (what kind of request maps here)
  series?: SeriesEntry[];
}

/** The character's `[outfit]` table. `items` keeps declaration order
 *  (items[0] is the fallback when `default` is unset). */
export interface OutfitConfig {
  default?: string;      // outfit id used at story start
  items?: OutfitItem[];
}

/**
 * One band of a relationship-stat ladder (`[standing]`/`[willing]`/`[familiar]`
 * in the TOML). `from` is the value the band starts at; its `text` applies from
 * there up to just below the next band's `from`. Sorted ascending by the loader;
 * the lowest band starts at the axis floor so every value maps.
 */
export interface StatBand {
  from: number;
  text: string;
}

export interface CharacterDefinition {
  name: string;
  tags: string[];
  model: string | null;
  temperature: number | null;
  personality: string;
  pronouns?: string;  // e.g., "she/her", "he/him", "they/them" (pronounForms.ts grammar)
  /** `{slot.first_name}` in story text; absent → the display name. */
  first_name?: string | null;
  /** `{slot.last_name}` in story text; absent → the display name. */
  last_name?: string | null;
  memory?: number;    // 0-10 memory rating (default 7)
  voice_examples: Record<string, string>;
  action_style: string;
  patterns: ConversationPatterns;
  boundaries: CharacterBoundaries;
  outfit?: OutfitConfig;
  /** Topics this character interjects on as a bystander (scene tag
   *  # interjection_topics_<slot>: overrides). */
  interjection_topics?: string[];
  /** FEEL ladder: `standing` (-100..100) → stage direction, auto-injected. */
  standing?: StatBand[];
  /** DO ladder: `willing` (-100..100) → stage direction. */
  willing?: StatBand[];
  /** Optional KNOW ladder keyed on the meeting count (0..∞). */
  familiar?: StatBand[];
}

export interface Character {
  id: string;
  path: string;
  /** Path to the TOML definition file. */
  definition_path: string;
  definition: CharacterDefinition;
  images: CharacterImage[];
  /** Non-fatal load problems (unknown fields etc.) — the character works,
   *  but the UI should surface these. */
  warnings?: string[];
}

export interface CharacterIndexEntry {
  id: string;
  name: string;
  path: string;
  tags: string[];
  image_count: number;
  /** Absolute path of the reserved thumbnail.<ext> at the character root,
   *  when authored (render via convertFileSrc). Picker/launcher art only. */
  thumbnail?: string;
  /** Load-failure message; present only on broken entries (rendered as a
   *  disabled "broken" card, never selectable). */
  error?: string;
  /** Non-fatal load warnings — card stays enabled but shows a badge. */
  warnings?: string[];
  /** Outfit/ladder summary matched against a slot's `requires:` (launcher
   *  picker sorting). Always sent by the backend; optional for fixtures. */
  capabilities?: CharacterCapabilities;
  /** Where this copy came from (`memories/origin.yml`), present when it was
   *  added from a story's own cast. The launcher shows "From <story>". */
  origin?: CharacterOrigin;
}

/** Mirrors Rust `CharacterOrigin` (modules/character_files.rs). */
export interface CharacterOrigin {
  /** "promoted" — added from a story's own cast ("Add to My Characters"). */
  kind: string;
  /** Story folder it came from. */
  story: string;
  /** That story's title at the time, when it had one. */
  story_title?: string;
  /** The cast member's folder name in that story. */
  from: string;
  /** RFC 3339 time of the promotion. */
  at: string;
}

/** Mirrors Rust `CharacterCapabilities` (modules/character.rs). */
export interface CharacterCapabilities {
  outfit_count: number;
  has_default_outfit: boolean;
  /** Longest outfit progression (series state count; 1 = plain; 0 = none). */
  max_stages: number;
  transitions_declared: boolean;
  /** Some declared transition has images in its t<N>/ folder. */
  transitions_with_images: boolean;
  /** "standing" / "willing" / "familiar" ladders the TOML declares. */
  ladders: string[];
}

export interface StoryMedia {
  filename: string;
  path: string;
  /** Sidecar path when one exists; its text is read lazily (see CharacterImage). */
  description_path: string | null;
  media_type: "Image" | "Audio" | "Video";
}

export interface StoryMetadata {
  title: string | null;
  description: string | null;
  author: string | null;
  version: string | null;
  agentic_ink_schema: string | null;
  schema_compatibility: ScriptSchemaCompatibility;
  tags: string[];
  estimated_minutes: number | null;
  compatible_characters: string[];
  content_warnings: string[];
  direction: string | null;
  game_engine: string | null;
  llm_url: string | null;
  llm_sha256: string | null;
  /** `VAR _secret_cast = true` — whole cast behind the launcher spoiler gate. */
  secret_cast?: boolean;
  /** `VAR _memory_scope` (the runtime reads it from the engine). */
  memory_scope?: string | null;
  /** `VAR _memory_outcome` (the runtime reads it from the engine). */
  memory_outcome?: string | null;
}

export type ScriptSchemaStatus =
  | "supported"
  | "assumed_supported"
  | "too_old"
  | "future"
  | "invalid";

export interface ScriptSchemaCompatibility {
  status: ScriptSchemaStatus;
  requested: string | null;
  effective: string | null;
  minimum_supported: string;
  maximum_supported: string;
  message: string;
  detail: string | null;
}

export interface Story {
  id: string;
  path: string;
  ink_path: string;
  /** The story's MAIN file. The files it INCLUDEs are in `includes`. */
  ink_content: string;
  /** The files the main file INCLUDEs, resolved, checked and read by Rust
   *  (`agentic_checker::include`). Empty for a single-file story. Pass them
   *  to `InkEngine.loadFromSource` together with `include_problems`. */
  includes?: import("./inkInclude").StoryIncludeFile[];
  /** INCLUDE lines Rust refused (with a code, never the file's content),
   *  plus the warning for an `.ink` file no INCLUDE names. */
  include_problems?: import("./inkInclude").StoryIncludeProblem[];
  /** `"blake3:<hex>"` of the story source as read from disk (CRLF→LF, BOM
   *  stripped — `story_content_hash` in modules/story.rs), covering every
   *  included file. Recorded in saves (`versions.story_hash`) to recognize
   *  "story changed since this save". */
  content_hash: string;
  metadata: StoryMetadata;
  media: StoryMedia[];
}

export interface StoryIndexEntry {
  id: string;
  title: string;
  description: string | null;
  path: string;
  agentic_ink_schema: string | null;
  schema_compatibility: ScriptSchemaCompatibility;
  tags: string[];
  compatible_characters: string[];
  estimated_minutes: number | null;
  content_warnings: string[];
  /** `VAR _secret_cast = true` — whole cast behind the launcher spoiler gate. */
  secret_cast?: boolean;
  media_count: number;
  /** Absolute path of the reserved thumbnail.<ext> at the story ROOT (not
   *  media/), when authored (render via convertFileSrc). Card art only. */
  thumbnail?: string;
  /** Load-failure message; present only on broken entries (rendered as a
   *  disabled "broken" card, never startable). */
  error?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface CompatibilityResult {
  compatible: boolean;
  reason: string | null;
}

export interface ModuleStats {
  character_count: number;
  story_count: number;
}

// File System Commands

/**
 * Get application paths (characters, stories, models, userdata)
 */
export async function getAppPaths(): Promise<AppPathsInfo> {
  return invoke<AppPathsInfo>("get_app_paths");
}

/**
 * Open the user's content folder (parent of characters/ and stories/) in the
 * OS file explorer (Finder / Explorer / default file manager).
 */
export async function openContentFolder(): Promise<void> {
  return invoke("open_content_folder");
}

/**
 * Native folder picker for Change User Folder. Resolves to
 * the chosen folder, or null if cancelled. Changes nothing by itself.
 */
export async function pickUserFolder(): Promise<string | null> {
  return invoke<string | null>("pick_user_folder");
}

/**
 * Keep the user folder (characters/, stories/, models/, userdata/) at `path`
 * — another drive or a network share — by writing user_folder.toml in the
 * default folder. `null` goes back to the default. Nothing is copied. Takes
 * effect after `restartApp()`. Resolves to the folder that will be used.
 */
export async function setUserFolder(path: string | null): Promise<string> {
  return invoke<string>("set_user_folder", { path });
}

/** Restart the app (stops llama-server and the dictation sidecar first). */
export async function restartApp(): Promise<void> {
  return invoke("restart_app");
}

/** Open the stories folder in the OS file explorer, creating it if missing. */
export async function openStoriesFolder(): Promise<void> {
  return invoke("open_stories_folder");
}

/**
 * Open the logs folder (app.log, llama-server.log) in the OS file explorer.
 * These are the files to attach to a bug report.
 */
export async function openLogsFolder(): Promise<void> {
  return invoke("open_logs_folder");
}

/**
 * Open the authoring-kit documentation folder (raw Markdown docs, the
 * pre-built offline site, and the story-checker shims) in the OS file
 * explorer — the folder a user points their local coding assistant at.
 */
export async function openDocumentationFolder(): Promise<void> {
  return invoke("open_documentation_folder");
}

/**
 * Open the authoring guide (the offline docs site in the user folder) in the
 * browser.
 */
export async function openAuthoringGuide(): Promise<void> {
  return invoke("open_authoring_guide");
}

/**
 * Get current application settings
 */
export async function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_current_settings");
}

/**
 * Save application settings
 */
export async function saveSettings(settings: Settings): Promise<void> {
  return invoke("save_settings", { settings });
}

/**
 * Why the last settings load fell back to defaults (settings.json parse
 * failure), or null after a clean load. The launcher surfaces this once at
 * startup — the corrupt file is backed up to settings.json.bak by the backend.
 */
export async function getSettingsLoadError(): Promise<string | null> {
  return invoke<string | null>("get_settings_load_error");
}

/**
 * Get the resolved model registry (code defaults <- userdata/models.yml).
 * `reload` re-reads models.yml first, picking up hand edits without a restart.
 * Model choices are written with setVlmModel / setChatModelRepo, never into
 * settings.json.
 */
export async function getModelsConfig(options?: { reload?: boolean }): Promise<ModelsConfigView> {
  return invoke<ModelsConfigView>("get_models_config", { reload: options?.reload ?? false });
}

/**
 * Use this image-analysis model + vision projector (paths relative to
 * models/), or pass null for automatic: the best installed pair. Saved in
 * models.yml. With `preferAutomatic`, a pair the automatic choice lands on
 * anyway is not pinned.
 */
export async function setVlmModel(
  pair: { modelPath: string; mmprojPath: string } | null,
  options?: { preferAutomatic?: boolean }
): Promise<void> {
  return invoke<void>("set_vlm_model", {
    modelPath: pair?.modelPath ?? null,
    mmprojPath: pair?.mmprojPath ?? null,
    preferAutomatic: options?.preferAutomatic ?? false,
  });
}

/** An installed chat model that could describe images once its image reader is downloaded. */
export interface VlmChatCandidate {
  name: string;
  /** Relative to models/. */
  model_path: string;
  fit: FitEstimate;
  projector: CompanionOption;
}

/** Installed chat models that only lack their image reader (mmproj). Network-bound (cached repo listings). */
export async function listVlmChatCandidates(): Promise<VlmChatCandidate[]> {
  return invoke<VlmChatCandidate[]>("list_vlm_chat_candidates");
}

/** Set the chat model family (`org/repo` or a huggingface.co link), or null for the app default. Saved in models.yml. */
export async function setChatModelRepo(repo: string | null): Promise<void> {
  return invoke<void>("set_chat_model_repo", { repo });
}

/** List a repo's image-analysis models sized for the analysis server (defaults to the current VLM's repo). */
export async function browseVlmModels(repo?: string): Promise<ChatModelBrowse> {
  return invoke<ChatModelBrowse>("browse_vlm_models", { repo: repo ?? null });
}

/** One image-analysis size tier, browsed for this machine (`browse_vlm_tiers`). */
export interface VlmTierBrowse {
  id: string;
  label: string;
  blurb: string;
  /** The repo's quants with fit verdicts; null when the listing failed. */
  browse: ChatModelBrowse | null;
  error: string | null;
  /** Repo-relative path of the quant the fit estimator recommends here. */
  recommended_path: string | null;
  /** That quant and the projector are both on disk. */
  installed: boolean;
  /** Image analysis is configured to a model from this repo. */
  configured: boolean;
  /** The tier to pre-select: the player's own chat model when it can do the
   *  job, else the largest whose recommended quant fits, minus the dense 31B
   *  on RTX Spark (fits, but too slow in shared memory). */
  recommended_tier: boolean;
  /** `recommended_path` is a chat model already on disk: at most its image
   *  reader is left to download. */
  uses_chat_model: boolean;
}

/**
 * The image-analysis tiers (Low / Medium), each with the quant the fit
 * estimator recommends on this machine, whether it is installed, and which
 * tier to pre-select. Network-bound (cached repo listings).
 */
export async function browseVlmTiers(): Promise<VlmTierBrowse[]> {
  return invoke<VlmTierBrowse[]>("browse_vlm_tiers");
}

/** Whether a newer default model is on offer, and which old default files can go. */
export async function getModelUpgradeStatus(): Promise<VlmUpgradeStatus> {
  return invoke<VlmUpgradeStatus>("get_model_upgrade_status");
}

/** Decline the newer default: pin the older one already installed in models.yml. */
export async function keepCurrentVlmModel(): Promise<void> {
  return invoke<void>("keep_current_vlm_model");
}

/** Delete old default model files nothing uses. Resolves to the bytes freed. */
export async function removeRetiredModels(): Promise<number> {
  return invoke<number>("remove_retired_models");
}

/** Fires after the Model Manager changes models.yml or removes old models. */
export async function onModelsUpdated(callback: () => void): Promise<UnlistenFn> {
  return listen("models://updated", () => callback());
}

/**
 * List directories in a path
 */
export async function listDirectories(path: string): Promise<DirEntry[]> {
  return invoke<DirEntry[]>("list_directories", { path });
}

/**
 * List files in a path, optionally filtered by extension
 */
export async function listFiles(
  path: string,
  extension?: string
): Promise<DirEntry[]> {
  return invoke<DirEntry[]>("list_files", { path, extension });
}

/**
 * Read a text file
 */
export async function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

/**
 * Write a text file
 */
export async function writeTextFile(
  path: string,
  content: string
): Promise<void> {
  return invoke("write_text_file", { path, content });
}

/**
 * Check if a path exists
 */
export async function pathExists(path: string): Promise<boolean> {
  return invoke<boolean>("path_exists", { path });
}

/**
 * List available LLM models (.gguf files)
 */
export async function listModels(): Promise<DirEntry[]> {
  return invoke<DirEntry[]>("list_models");
}

/**
 * List available character modules
 */
export async function listCharacters(): Promise<DirEntry[]> {
  return invoke<DirEntry[]>("list_characters");
}

/**
 * List available story modules
 */
export async function listStories(): Promise<DirEntry[]> {
  return invoke<DirEntry[]>("list_stories");
}

// Legacy test command
export async function greet(name: string): Promise<string> {
  return invoke<string>("greet", { name });
}

// LLM Commands

/**
 * Get current LLM server status
 */
export async function getLlmStatus(): Promise<ServerStatus> {
  return invoke<ServerStatus>("get_llm_status");
}

/**
 * Load a model and start the llama-server
 */
export async function loadModel(
  request: LoadModelRequest
): Promise<LoadModelResponse> {
  return invoke<LoadModelResponse>("load_model", { request });
}

/**
 * Unload the current model and stop the server
 */
export async function unloadModel(): Promise<void> {
  return invoke("unload_model");
}

export const MODEL_LOAD_CANCELLED = 'model-load-cancelled';
export function isModelLoadCancelled(error: unknown): boolean {
  return String(error).includes(MODEL_LOAD_CANCELLED);
}

export interface ModelLoadProgress {
  loadId: string;
  modelName: string;
  phase: 'starting' | 'loading' | 'verifying' | 'finished' | 'cancelled';
  /** App-initiated load (launch-time image indexing) — reported by the
   *  indexing bar, not the blocking loading dialog. */
  background: boolean;
  /** The player's own load, already reported by another screen (the story
   *  loading screen's Engine line) — the blocking dialog stays closed. */
  quiet: boolean;
}

export function onModelLoadProgress(callback: (progress: ModelLoadProgress) => void): Promise<UnlistenFn> {
  return listen<ModelLoadProgress>('model-load-progress', (event) => callback(event.payload));
}

export function getModelLoadStatus(): Promise<ModelLoadProgress | null> {
  return invoke('get_model_load_status');
}

export function cancelModelLoad(loadId: string): Promise<boolean> {
  return invoke('cancel_model_load', { loadId });
}

/**
 * Send a chat completion request
 */
export async function chatCompletion(
  messages: ChatMessage[],
  temperature?: number,
  maxTokens?: number
): Promise<ChatCompletionResponse> {
  return invoke<ChatCompletionResponse>("chat_completion", {
    messages,
    temperature,
    maxTokens,
  });
}

/**
 * Simple completion helper - send a prompt and get a response
 */
export async function simpleCompletion(
  prompt: string,
  systemPrompt?: string,
  temperature?: number,
  maxTokens?: number,
  options?: {
    idSlot?: number;
    cachePrompt?: boolean;
    responseFormat?: unknown;
    /** With an id, the call is abortable via cancelGeneration(id) and
     *  rejects with GENERATION_CANCELLED — see $lib/cancellableLane. */
    requestId?: string;
  }
): Promise<string> {
  return invoke<string>("simple_completion", {
    prompt,
    systemPrompt,
    temperature,
    maxTokens,
    idSlot: options?.idSlot,
    cachePrompt: options?.cachePrompt,
    responseFormat: options?.responseFormat,
    requestId: options?.requestId,
  });
}

/**
 * Rank texts by semantic similarity to a query with the local ONNX text
 * embedder (BGE-small, server-side session cache for repeated texts). Returns
 * one cosine score per text, in input order. Throws when the embedding model
 * is unavailable — callers degrade to an LLM ranker (`# shot:` does).
 */
export async function embedRank(query: string, texts: string[]): Promise<number[]> {
  return invoke<number[]>("embed_rank", { query, texts });
}

/**
 * Warm up the compaction slot (Slot 2) KV cache with the rubric for the given
 * memory stat. Call during story load so the first compaction call doesn't pay
 * the full prefill cost.
 */
export async function warmCompactionSlot(memoryStat: number): Promise<void> {
  try {
    await invoke("warm_compaction_slot", { memoryStat });
  } catch {
    // Non-critical — warm-up failure shouldn't block story playback
  }
}

// Per-character dialogue slots

/** The dialogue slot plan for a story session (see ensure_dialogue_slots). */
export interface SlotPlan {
  dialogue_slot_base: number;
  dialogue_slot_count: number;
  n_parallel: number;
  relaunched: boolean;
  max_character_slots: number;
}

/**
 * Size the dialogue slot pool for a story so each character gets a dedicated
 * llama-server slot (3, 4, 5, ...). Call ONCE from the story-load path —
 * NEVER mid-game (may relaunch llama-server, a full model reload).
 */
export async function ensureDialogueSlots(numCharacters: number): Promise<SlotPlan> {
  return await invoke<SlotPlan>("ensure_dialogue_slots", { numCharacters });
}

/** A model the launcher may start loading before Play is pressed. */
export interface EnginePreloadTarget {
  model_path: string;
  n_parallel: number;
}

/**
 * Which model, if any, to start loading when the player opens a story.
 * Non-null only when Play would load it without asking AND it has already
 * worked on this machine: the story has a remembered model choice, the file
 * exists, and run history has a successful load at this slot count. Also
 * null when a load is in flight, image analysis holds the engine, or the
 * running engine already serves this story.
 */
export async function storyEnginePreloadTarget(
  storyId: string,
  numCharacters: number
): Promise<EnginePreloadTarget | null> {
  return await invoke<EnginePreloadTarget | null>("story_engine_preload_target", {
    storyId,
    numCharacters,
  });
}

/**
 * Prefill a dialogue slot's KV cache with a character's system prompt so the
 * first real generation skips the system-prompt prefill. Fire in parallel at
 * story load; failures are non-critical.
 */
export async function warmDialogueSlot(idSlot: number, systemPrompt: string): Promise<void> {
  try {
    await invoke("warm_dialogue_slot", { idSlot, systemPrompt });
  } catch {
    // Non-critical — warm-up failure shouldn't block story playback
  }
}

/** Ballpark VRAM cost of one dialogue slot (settings UI). */
export interface CharacterSlotVramEstimate {
  per_slot_ctx: number;
  kv_bytes_per_token: number | null;
  bytes_per_slot: number | null;
  architecture: string | null;
  source: "gguf" | "unavailable";
}

export async function estimateCharacterSlotVram(): Promise<CharacterSlotVramEstimate> {
  return await invoke<CharacterSlotVramEstimate>("estimate_character_slot_vram");
}

// Engine errors (classified llama-server failures — OOM, compute, crash)

export type EngineErrorKind =
  | "out_of_memory"
  | "compute_error"
  | "context_exceeded"
  | "crashed"
  | "gpu_driver"
  | "other";

export type EngineErrorContext = "load" | "warmup" | "dialogue" | "helper";

export type EngineSuggestedAction =
  | "pick_smaller_model"
  | "increase_context"
  | "retry"
  | "report"
  | "update_driver";

/**
 * Payload of the `engine-error` event (Rust: EngineErrorReport + requestId).
 * `userMessage`/`technicalSummary` are short and popup-safe — the raw engine
 * log tail never travels on this event (Transparency Pane details + the
 * engine log file carry it).
 */
export interface EngineErrorPayload {
  kind: EngineErrorKind;
  userMessage: string;
  technicalSummary: string;
  modelName: string | null;
  context: EngineErrorContext;
  suggestedAction: EngineSuggestedAction;
  requestId: string | null;
}

/** Subscribe to classified engine errors (drives the global error dialog). */
export async function onEngineError(
  callback: (payload: EngineErrorPayload) => void
): Promise<UnlistenFn> {
  return await listen<EngineErrorPayload>("engine-error", (event) => {
    callback(event.payload);
  });
}

/** Dev builds only: fabricate an engine-error event to exercise the dialog. */
export async function devEmitEngineError(kind: EngineErrorKind): Promise<void> {
  return await invoke("dev_emit_engine_error", { kind });
}

/**
 * Can the bundled engine use this PC's NVIDIA GPU? (Rust: `NvidiaDriverStatus`.)
 * `too_old` / `driver_missing` also raise the engine-error dialog (`gpu_driver`)
 * from the backend; the frontend only has to ask once at startup.
 */
export type NvidiaDriverStatus =
  | { kind: "not_nvidia" }
  | { kind: "ok"; gpu: string; driver: string }
  | { kind: "too_old"; gpu: string; driver: string; required: number }
  | { kind: "driver_missing"; gpu: string };

export async function checkGpuDriver(): Promise<NvidiaDriverStatus> {
  return await invoke<NvidiaDriverStatus>("check_gpu_driver");
}

/**
 * List locally downloaded chat GGUFs (no hashing) — the engine-recovery
 * picker and model selectors read this. Pass `includeVerdicts` to get each
 * model's run-history verdict, fit estimate at story topology, and family
 * label — what a picker needs to badge "Proven on this machine".
 */
export async function listLocalChatModels(
  includeVerdicts = false
): Promise<LocalLlmModel[]> {
  return await invoke<LocalLlmModel[]>("list_local_chat_models_cmd", {
    includeVerdicts,
  });
}

/**
 * Relaunch the text engine with a different (smaller) model after a
 * classified engine failure. Slot topology is preserved exactly (same
 * n_parallel / per-slot ctx) — the sanctioned mid-story relaunch carve-out.
 * The caller resumes the story from its autosave afterwards.
 */
export async function recoverEngineWithModel(
  modelPath: string
): Promise<LoadModelResponse> {
  return await invoke<LoadModelResponse>("recover_engine_with_model", { modelPath });
}

// Save slots (userdata/saves/{story}/)
//
// A save belongs to the STORY. Characters keep their own continuity in .mv2
// memory; the cast that was in play rides INSIDE the snapshot, so a save is
// one run of one story ("…with these characters"), not one per character.

/** Slot listing row (metadata without the snapshot payload). */
export interface SaveSlotMeta {
  slot: string;
  /** The cast recorded in the snapshot — for labeling the row. Loading
   *  re-binds these characters regardless of the launcher's selection. */
  character_ids: string[];
  created_at: string;
  playtime_seconds: number;
  current_knot: string | null;
  model_name: string | null;
  size_bytes: number;
  /** The `# checkpoint:` label — present only on `checkpoint_*` slots. */
  checkpoint_label: string | null;
  /** The story's content hash when the save was made (`versions.story_hash`);
   *  null for saves written before save provenance (2026-10-11). Optional so
   *  hand-built rows in tests/mocks stay valid. */
  story_hash?: string | null;
}

/**
 * Write a snapshot into a slot (atomic temp+rename). `snapshotJson` is a
 * serialized `SaveSnapshot` (src/lib/save/saveTypes.ts); the backend
 * validates the slot name + save_version and emits `save://written`.
 */
export async function saveSnapshot(
  storyId: string,
  slot: string,
  snapshotJson: string
): Promise<SaveSlotMeta> {
  return await invoke<SaveSlotMeta>("save_snapshot", { storyId, slot, snapshotJson });
}

/** List a story's saves, newest first. */
export async function listSaves(storyId: string): Promise<SaveSlotMeta[]> {
  return await invoke<SaveSlotMeta[]>("list_saves", { storyId });
}

/** One story's launcher progress row: stats.yaml counters + the resumable
 *  autosave's meta (null when no run is in progress — the autosave is
 *  deleted at a clean END). */
export interface StoryProgressEntry {
  story_id: string;
  times_played: number;
  times_completed: number;
  last_played: string | null;
  autosave: SaveSlotMeta | null;
  /** Save files of ANY kind (autosave, manual, checkpoints) — drives the
   *  detail screen's Continue button even after the autosave is gone. */
  save_count: number;
}

/** Cross-story progress in one call — powers the launcher's tri-state
 *  badges (never played / in the middle / completed) and the Continue card
 *  (newest autosave across stories). */
export async function getStoryProgress(): Promise<StoryProgressEntry[]> {
  return await invoke<StoryProgressEntry[]>("get_story_progress");
}

/** Read a slot's full snapshot JSON (version-checked by the backend). */
export async function loadSnapshot(storyId: string, slot: string): Promise<string> {
  return await invoke<string>("load_snapshot", { storyId, slot });
}

export async function deleteSave(storyId: string, slot: string): Promise<void> {
  return await invoke("delete_save", { storyId, slot });
}

/** Fires after every successful save write (autosave included). */
export async function onSaveWritten(
  callback: (payload: { storyId: string; slot: string }) => void
): Promise<UnlistenFn> {
  return await listen<{ storyId: string; slot: string }>("save://written", (event) =>
    callback(event.payload)
  );
}

// Streaming Types

export interface StreamTokenPayload {
  requestId: string;
  token: string;
  tokenIndex: number;
}

export interface StreamDonePayload {
  requestId: string;
  /** True when the generation was cancelled mid-stream (fullText is partial;
   *  timing/kvCache fields may be absent). */
  cancelled?: boolean;
  fullText: string;
  tokenCount: number;
  /** Number of chain-of-thought reasoning tokens (e.g., Gemma 4 thinking mode) */
  reasoningTokenCount?: number;
  /** Full reasoning/thinking text (not shown to user, logged in transparency) */
  reasoningText?: string;
  idSlot?: number;
  cachePrompt?: boolean;
  slotsBefore?: unknown;
  slotsAfter?: unknown;
  durationMs: number;
  /** Absent on cancelled streams. */
  timeToFirstTokenMs?: number;
  kvCache?: {
    promptTokensTotal: number;
    promptTokensCached: number;
    promptTokensEvaluated: number;
    cacheHitRate: number;
  };
}

export interface StreamErrorPayload {
  requestId: string;
  error: string;
}

/** Heartbeat from a phase that produces no content tokens (prompt prefill,
 *  or reasoning on a thinking model). Emitted at most every ~400ms. */
export interface StreamProgressPayload {
  requestId: string;
  phase: "prefill" | "reasoning";
  promptTokensTotal: number;
  promptTokensProcessed: number;
  promptTokensCached: number;
  reasoningTokenCount: number;
  elapsedMs: number;
}

/** A slow generation is still a live generation. This is a status update, not
 *  an error — the stream keeps running and still resolves through onDone. */
export interface StreamSlowNotice {
  /** ms since the stream was opened */
  elapsedMs: number;
  phase: "prefill" | "reasoning" | "generating" | "unknown";
  /** One-line status for the thinking row / text box. */
  message: string;
  /** True once the engine has sent nothing at all for STREAM_STALL_MS —
   *  the run is treated as wedged and onError fires after this notice. */
  stalled: boolean;
  progress: StreamProgressPayload | null;
}

export interface StreamHandle {
  requestId: string;
  onToken: (cb: (token: string) => void) => void;
  onDone: (cb: (result: StreamDonePayload) => void) => void;
  onError: (cb: (error: string) => void) => void;
  /** Slow-but-alive status, repeated while the wait continues. Optional —
   *  callers that don't register it just wait silently. */
  onSlow: (cb: (notice: StreamSlowNotice) => void) => void;
  /** Abort the in-flight generation on the backend (llama-server stops
   *  decoding). Fire-and-forget; the terminal `llm-stream-done` event arrives
   *  with `cancelled: true` and resolves any awaiting onDone callback. */
  cancel: () => void;
}

/**
 * Streaming completion - tokens arrive via events for real-time display.
 * Sets up listeners BEFORE invoking the command to avoid missing early tokens.
 */
export async function streamCompletion(
  prompt: string,
  systemPrompt?: string,
  temperature?: number,
  maxTokens?: number,
  options?: {
    idSlot?: number;
    cachePrompt?: boolean;
    /** llama.cpp `response_format` (`{type:"json_schema", json_schema:{…}}`,
     *  builders in $lib/llmSchemas). Offered, not forced: the Rust gate
     *  (`llm::structured`) drops it when `settings.llm.json_grammar` is off.
     *  The grammar masks each sampled token, so streaming is unaffected. */
    responseFormat?: unknown;
    /** Speculative pre-generation (nobody is waiting on it): registered as
     *  `llm_speculation`, so it never counts as the reply the player waits for. */
    speculative?: boolean;
  },
): Promise<StreamHandle> {
  const requestId = crypto.randomUUID();
  const unlisteners: UnlistenFn[] = [];

  let tokenCallback: ((token: string) => void) | null = null;
  let doneCallback: ((result: StreamDonePayload) => void) | null = null;
  let errorCallback: ((error: string) => void) | null = null;
  let slowCallback: ((notice: StreamSlowNotice) => void) | null = null;

  // Buffer tokens that arrive before onToken callback is registered
  const tokenBuffer: string[] = [];
  let isDone = false;
  let doneResult: StreamDonePayload | null = null;
  let errorResult: string | null = null;

  // A slow generation is NOT a failed one. A cold 3.5k-token prefill on a 24B
  // model runs ~25s before the first token, and the wait grows with prompt
  // size and with helper calls queued ahead of it. So: past SLOW_NOTICE_MS the
  // caller gets a repeating status notice (never an error), and only a stream
  // that has sent nothing whatsoever — no token, no prefill/reasoning
  // heartbeat — for STREAM_STALL_MS is declared dead.
  const SLOW_NOTICE_MS = 30_000;
  const SLOW_REPEAT_MS = 10_000;
  const STREAM_STALL_MS = 180_000;
  const WATCHDOG_TICK_MS = 1_000;

  const openedAt = Date.now();
  let lastSignalAt = openedAt;
  let lastNoticeAt = 0;
  let lastProgress: StreamProgressPayload | null = null;
  let sawToken = false;
  let watchdog: ReturnType<typeof setInterval> | null = null;

  function noticeMessage(elapsedMs: number, stalled: boolean): string {
    const secs = Math.round(elapsedMs / 1000);
    if (stalled) {
      const quiet = Math.round((Date.now() - lastSignalAt) / 1000);
      return `The engine has sent nothing for ${quiet}s — checking whether it is still alive.`;
    }
    if (sawToken) {
      return `Still generating — ${secs}s so far.`;
    }
    if (lastProgress?.phase === "prefill" && lastProgress.promptTokensTotal > 0) {
      const pct = Math.floor(
        (lastProgress.promptTokensProcessed / lastProgress.promptTokensTotal) * 100,
      );
      return (
        `Still reading the prompt — ${lastProgress.promptTokensProcessed.toLocaleString()}` +
        ` of ${lastProgress.promptTokensTotal.toLocaleString()} tokens (${pct}%), ${secs}s so far.`
      );
    }
    if (lastProgress?.phase === "reasoning") {
      return `Still thinking — ${lastProgress.reasoningTokenCount} reasoning tokens, ${secs}s so far.`;
    }
    return `Taking longer than ${secs}s — no word from the engine yet.`;
  }

  function tick() {
    if (isDone || errorResult !== null) return;
    const now = Date.now();
    const elapsedMs = now - openedAt;
    const quietMs = now - lastSignalAt;
    const stalled = quietMs >= STREAM_STALL_MS;

    if (!stalled && elapsedMs < SLOW_NOTICE_MS) return;
    if (!stalled && now - lastNoticeAt < SLOW_REPEAT_MS) return;

    lastNoticeAt = now;
    slowCallback?.({
      elapsedMs,
      phase: sawToken ? "generating" : (lastProgress?.phase ?? "unknown"),
      message: noticeMessage(elapsedMs, stalled),
      stalled,
      progress: lastProgress,
    });

    if (stalled) {
      void finishAsStalled(quietMs);
    }
  }

  // Only reached when the engine has been silent long enough to be considered
  // dead. Ask llama-server whether it is still alive so the error names which
  // failure this is, then fail the stream.
  let stallHandled = false;
  async function finishAsStalled(quietMs: number) {
    if (stallHandled) return;
    stallHandled = true;
    let health: string;
    try {
      const HEALTH_PROBE_MS = 3_000;
      const ok = await Promise.race([
        checkLlmHealth(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("probe timed out")), HEALTH_PROBE_MS),
        ),
      ]);
      health = ok
        ? "llama-server is up but produced no output"
        : "llama-server reports unhealthy";
    } catch {
      health = "llama-server is not answering health checks";
    }
    if (isDone || errorResult !== null) return;
    const errMsg =
      `Stream stalled — no output for ${Math.round(quietMs / 1000)}s (${health})`;
    errorResult = errMsg;
    errorCallback?.(errMsg);
    cleanup();
  }

  // Registered just before the invoke, open until done / error / stall /
  // cancel: while it exists the reply stream is live, which is what the
  // player's stall watchdog means by "the LLM is working".
  let endInFlight: () => void = () => {};

  function cleanup() {
    endInFlight();
    if (watchdog) { clearInterval(watchdog); watchdog = null; }
    for (const unlisten of unlisteners) {
      unlisten();
    }
    unlisteners.length = 0;
  }

  watchdog = setInterval(tick, WATCHDOG_TICK_MS);

  // Set up listeners BEFORE invoking the command
  const tokenUnlisten = await listen<StreamTokenPayload>("llm-stream-token", (event) => {
    if (event.payload.requestId !== requestId) return;
    lastSignalAt = Date.now();
    sawToken = true;
    if (tokenCallback) {
      tokenCallback(event.payload.token);
    } else {
      tokenBuffer.push(event.payload.token);
    }
  });
  unlisteners.push(tokenUnlisten);

  // Prefill / reasoning heartbeat — proof of life during the phases that
  // produce no tokens. Feeds the status text and holds off the stall check.
  const progressUnlisten = await listen<StreamProgressPayload>("llm-stream-progress", (event) => {
    if (event.payload.requestId !== requestId) return;
    lastSignalAt = Date.now();
    lastProgress = event.payload;
  });
  unlisteners.push(progressUnlisten);

  const doneUnlisten = await listen<StreamDonePayload>("llm-stream-done", (event) => {
    if (event.payload.requestId !== requestId) return;
    isDone = true;
    doneResult = event.payload;
    if (doneCallback) {
      doneCallback(event.payload);
    }
    cleanup();
  });
  unlisteners.push(doneUnlisten);

  const errorUnlisten = await listen<StreamErrorPayload>("llm-stream-error", (event) => {
    if (event.payload.requestId !== requestId) return;
    errorResult = event.payload.error;
    if (errorCallback) {
      errorCallback(event.payload.error);
    }
    cleanup();
  });
  unlisteners.push(errorUnlisten);

  const slotLabel = options?.idSlot !== undefined ? ` (slot ${options.idSlot})` : "";
  endInFlight = options?.speculative
    ? beginInFlight("llm_speculation", `speculative stream${slotLabel}`)
    : beginInFlight("llm_stream", `reply stream${slotLabel}`);

  // Fire-and-forget the invoke — events carry the data
  invoke("stream_completion", {
    prompt,
    systemPrompt,
    temperature,
    maxTokens,
    requestId,
    idSlot: options?.idSlot,
    cachePrompt: options?.cachePrompt,
    responseFormat: options?.responseFormat,
  }).catch((err) => {
    // If invoke itself fails (e.g., no model loaded), treat as stream error
    const errMsg = typeof err === "string" ? err : String(err);
    errorResult = errMsg;
    if (errorCallback) {
      errorCallback(errMsg);
    }
    cleanup();
  });

  return {
    requestId,

    onToken(cb: (token: string) => void) {
      tokenCallback = cb;
      // Flush any buffered tokens
      for (const token of tokenBuffer) {
        cb(token);
      }
      tokenBuffer.length = 0;
    },

    onDone(cb: (result: StreamDonePayload) => void) {
      doneCallback = cb;
      // If already done, fire immediately
      if (isDone && doneResult) {
        cb(doneResult);
      }
    },

    onError(cb: (error: string) => void) {
      errorCallback = cb;
      // If already errored, fire immediately
      if (errorResult !== null) {
        cb(errorResult);
      }
    },

    onSlow(cb: (notice: StreamSlowNotice) => void) {
      slowCallback = cb;
    },

    cancel() {
      if (isDone || errorResult !== null) return;
      // Backend signals the in-flight stream; its llm-stream-done
      // { cancelled: true } resolves awaiting callers and runs cleanup().
      invoke("cancel_generation", { requestId }).catch(() => {
        // Fire-and-forget: a miss (already completed) is a normal outcome.
      });
      // Belt-and-braces: if the done event never arrives (e.g. cancel raced
      // the backend's registry cleanup after listeners were torn down),
      // synthesize a cancelled done so no caller hangs on await.
      const CANCEL_FALLBACK_MS = 3_000;
      setTimeout(() => {
        if (isDone || errorResult !== null) return;
        isDone = true;
        doneResult = {
          requestId,
          cancelled: true,
          fullText: "",
          tokenCount: 0,
          durationMs: 0,
        };
        if (doneCallback) {
          doneCallback(doneResult);
        }
        cleanup();
      }, CANCEL_FALLBACK_MS);
    },
  };
}

/**
 * Check if the LLM server is healthy and ready
 */
export async function checkLlmHealth(): Promise<boolean> {
  return invoke<boolean>("check_llm_health");
}

export interface LlamaBuildInfo {
  /** Build reported by the resolved binary's `--version`, normalised to the same
   *  `bN` shape as `pinned` (e.g. "b10948"). Null if unavailable. */
  running: string | null;
  /** Build the app was bundled against, e.g. "b10948". */
  pinned: string;
  /** What `speculative_decoding: "auto"` resolves to on this backend. */
  speculation_auto_enabled: boolean;
}

/**
 * Report the llama.cpp build for the About popup. `running` reflects a
 * user-supplied `models/llama-server` self-upgrade; `pinned` is the bundled build.
 */
export async function getLlamaBuildInfo(): Promise<LlamaBuildInfo> {
  return invoke<LlamaBuildInfo>("get_llama_build_info");
}

// Module Commands

/**
 * Get list of all available characters (the player's library roster)
 */
export async function getCharacters(): Promise<CharacterIndexEntry[]> {
  return invoke<CharacterIndexEntry[]>("get_characters");
}

/**
 * Get the story-owned characters bundled inside one story
 * (stories/{storyId}/characters/). Empty list when the story has none.
 */
export async function getStoryCharacters(storyId: string): Promise<CharacterIndexEntry[]> {
  return invoke<CharacterIndexEntry[]>("get_story_characters", { storyId });
}

/**
 * Load a specific character by ID.
 * `storyId` widens resolution to that story's own characters/ folder;
 * the player's library copy always wins.
 */
export async function getCharacter(id: string, storyId?: string): Promise<Character> {
  return invoke<Character>("get_character", { id, storyId: storyId ?? null });
}

/** Result of a promotion attempt. `conflict` = the id already exists in the
 *  library (nothing written) — offer a rename (re-invoke with `newId`) or,
 *  behind a typed confirmation, a replace (re-invoke with `replace`). */
export interface PromoteResult {
  status: "ok" | "conflict";
  promoted_id: string;
  existing_path?: string;
  files_copied: number;
  /** Where the previous library copy was moved (`characters/.replaced/…`)
   *  when `replace` was used. Never deleted by the app. */
  replaced_backup?: string;
}

/** Copy a story-owned character into the player's library ("Add to My
 *  Characters"). Never overwrites unless `replace` is set, and then the
 *  existing folder is moved aside to `characters/.replaced/` first. */
export async function promoteStoryCharacter(
  storyId: string,
  characterId: string,
  newId?: string,
  replace = false
): Promise<PromoteResult> {
  return invoke<PromoteResult>("promote_story_character", {
    storyId,
    characterId,
    newId: newId ?? null,
    replace,
  });
}

/** One CHARACTERS-block slot that has no `default:` and declares its own
 *  personality/description — the app renders it into a story-owned folder.
 *  Built by `slotsToMaterialize` (storyPlayerHelpers.ts). */
export interface InlineSlotInput {
  slot: string;
  /** The block's `name:` key (display name); the slot id when absent. */
  displayName?: string;
  description?: string;
  personality?: string;
  tags?: string[];
  temperature?: number;
  pronouns?: string;
  firstName?: string;
  lastName?: string;
}

export interface MaterializeReport {
  slot: string;
  outcome: "created" | "regenerated" | "untouched_authored" | "untouched_up_to_date";
  /** The TOML the outcome refers to. */
  path: string;
}

/** Make a story's CHARACTERS-block cast real on disk: each inline slot gets
 *  `stories/{story}/characters/{slot}/{slot}.toml`, generated from the block
 *  (regenerated when the block changes; a writer-authored TOML is never
 *  touched). Idempotent; only actual writes reach the Transparency Pane. */
export async function ensureStoryCast(
  storyId: string,
  slots: InlineSlotInput[]
): Promise<MaterializeReport[]> {
  if (slots.length === 0) return [];
  return invoke<MaterializeReport[]>("ensure_story_cast", { storyId, slots });
}

/** Delete a character's Memories & Experiences (the exact copy addressed:
 *  storyId names a story-owned copy, omitted = the library copy). The Soul
 *  (TOML + media) is untouched. Returns files removed. */
export async function resetCharacterData(
  characterId: string,
  options: { storyId?: string; resetMemories: boolean; resetStats: boolean }
): Promise<number> {
  return invoke<number>("reset_character_data", {
    characterId,
    storyId: options.storyId ?? null,
    resetMemories: options.resetMemories,
    resetStats: options.resetStats,
  });
}

/** Permanently delete a LIBRARY character — Soul, media, and Memories &
 *  Experiences together. The caller gates this behind typed confirmation. */
export async function deleteLibraryCharacter(characterId: string): Promise<void> {
  return invoke<void>("delete_library_character", { characterId });
}

/**
 * Get list of all available stories
 */
export async function getStories(): Promise<StoryIndexEntry[]> {
  return invoke<StoryIndexEntry[]>("get_stories");
}

/**
 * Load a specific story by ID
 */
export async function getStory(id: string): Promise<Story> {
  return invoke<Story>("get_story", { id });
}

/**
 * Validate a character definition
 */
export async function validateCharacter(
  id: string,
  storyId?: string
): Promise<ValidationResult> {
  return invoke<ValidationResult>("validate_character", { id, storyId: storyId ?? null });
}

/**
 * Validate a story definition
 */
export async function validateStory(id: string): Promise<ValidationResult> {
  return invoke<ValidationResult>("validate_story", { id });
}

/**
 * Check if a character and story are compatible
 */
export async function checkCompatibility(
  characterId: string,
  storyId: string
): Promise<CompatibilityResult> {
  return invoke<CompatibilityResult>("check_compatibility", {
    characterId,
    storyId,
  });
}

/**
 * Refresh module indexes (re-scan directories)
 */
export async function refreshModules(): Promise<ModuleStats> {
  return invoke<ModuleStats>("refresh_modules");
}

// Prompt Commands

/**
 * Build a character's system prompt (warmed into its dialogue slot at story load).
 * `restrictStoryId` limits the injected key memories to one story — pass it
 * when the recall scope mode is strict (`story`/`story_open`).
 * `resolveStoryId` is unrelated: it widens character-folder resolution to
 * that story's own characters/ cast (the library copy still wins).
 */
export async function buildCharacterPrompt(
  characterId: string,
  restrictStoryId?: string,
  resolveStoryId?: string
): Promise<string> {
  return invoke<string>("build_character_prompt", {
    characterId,
    restrictStoryId,
    resolveStoryId: resolveStoryId ?? null,
  });
}

// Character State Types

export interface Relationship {
  standing: number; // -100 to 100 — how they FEEL about the player
  willing: number; // -100 to 100 — how much they'll DO for the player
}

export interface Memory {
  description: string;
  valence: number; // -1.0 to 1.0
  importance: number; // 0.0 to 1.0
  timestamp: string; // ISO 8601 datetime
  session_id: string | null;
  story_id: string | null; // story the memory was formed in (stamped at write)
}

export interface TraitModification {
  trait_name: string;
  modifier: number; // -1.0 to 1.0
  reason: string;
  timestamp: string; // ISO 8601 datetime
}

export interface CharacterState {
  character_id: string;
  relationship: Relationship;
  memories: Memory[];
  trait_modifiers: Record<string, TraitModification>;
  facts: Record<string, string>;
  interaction_count: number;
  last_interaction: string | null; // ISO 8601 datetime
  version: number;
}

// Character State Commands

/**
 * Get the persistent state for a character
 * Returns default state if no state file exists
 */
export async function getCharacterState(
  characterId: string,
  storyId?: string
): Promise<CharacterState> {
  return invoke<CharacterState>("get_character_state", {
    characterId,
    storyId: storyId ?? null,
  });
}

/**
 * Save character state to sidecar file
 */
export async function saveCharacterState(
  characterId: string,
  state: CharacterState,
  storyId?: string
): Promise<void> {
  return invoke("save_character_state", { characterId, state, storyId: storyId ?? null });
}

/**
 * Update character relationship values (deltas applied to current values)
 */
export async function updateCharacterRelationship(
  characterId: string,
  standingDelta?: number,
  willingDelta?: number,
  storyId?: string
): Promise<CharacterState> {
  return invoke<CharacterState>("update_character_relationship", {
    characterId,
    standingDelta: standingDelta ?? 0,
    willingDelta: willingDelta ?? 0,
    storyId: storyId ?? null,
  });
}

/**
 * Add a memory to a character's state, stamped with the story it was formed in.
 */
export async function addCharacterMemory(
  characterId: string,
  description: string,
  valence: number,
  importance: number,
  storyId?: string
): Promise<CharacterState> {
  return invoke<CharacterState>("add_character_memory", {
    characterId,
    description,
    valence,
    importance,
    storyId: storyId ?? null,
  });
}

/**
 * Set a custom fact on a character's state
 */
export async function setCharacterFact(
  characterId: string,
  key: string,
  value: string,
  storyId?: string
): Promise<CharacterState> {
  return invoke<CharacterState>("set_character_fact", {
    characterId,
    key,
    value,
    storyId: storyId ?? null,
  });
}

/**
 * Record that an interaction occurred with a character
 */
export async function recordCharacterInteraction(
  characterId: string,
  storyId?: string
): Promise<CharacterState> {
  return invoke<CharacterState>("record_character_interaction", {
    characterId,
    storyId: storyId ?? null,
  });
}

/**
 * Get a summary of character state for LLM context
 */
export async function getCharacterStateContext(
  characterId: string,
  storyId?: string
): Promise<string> {
  return invoke<string>("get_character_state_context", {
    characterId,
    storyId: storyId ?? null,
  });
}

// Character Stat Update (new unified system)

export interface StatChangeResult {
  character_id: string;
  stat_name: string;
  old_value: number;
  new_value: number;
  is_absolute: boolean;
}

/**
 * Update a character stat (standing, willing, or custom)
 * This is the unified stat update that goes through the bridge for observability.
 * All stat changes should use this function to ensure transparency logging.
 */
export async function updateCharacterStat(
  characterId: string,
  statName: string,
  delta: number,
  isAbsolute: boolean = false,
  storyId?: string
): Promise<StatChangeResult> {
  return invoke<StatChangeResult>("update_character_stat", {
    characterId,
    statName,
    delta,
    isAbsolute,
    storyId: storyId ?? null,
  });
}

// --- Story Stats (Phase A) ---
// Story-scoped persistent state stored at stories/{id}/memories/stats.yaml.

export interface CharacterRunStats {
  times_played: number;
  times_died: number;
  times_completed: number;
}

export interface StoryStats {
  times_played: number;
  times_died: number;
  times_completed: number;
  first_played: string | null;
  last_played: string | null;
  // The map/set fields carry #[serde(skip_serializing_if = "…is_empty")] in
  // Rust, so they are OMITTED from the IPC payload when empty — optional here.
  counters?: Record<string, number>;
  // String-valued STORY_STATs (Agentic Ink 1.4).
  texts?: Record<string, string>;
  achievements?: string[];
  character_runs?: Record<string, CharacterRunStats>;
}

export async function storyStatLoadAll(storyId: string): Promise<StoryStats> {
  return invoke<StoryStats>("story_stat_load_all", { storyId });
}

export async function storyStatSet(
  storyId: string,
  name: string,
  value: number
): Promise<number> {
  return invoke<number>("story_stat_set", { storyId, name, value });
}

// Set a string-valued STORY_STAT (Agentic Ink 1.4). The backend trims and
// caps the value; the returned string is what was actually stored — write it
// back to the mirror VAR so the session sees the canonical value.
export async function storyStatSetText(
  storyId: string,
  name: string,
  value: string
): Promise<string> {
  return invoke<string>("story_stat_set_text", { storyId, name, value });
}

export async function storyStatIncrement(
  storyId: string,
  name: string,
  by: number
): Promise<number> {
  return invoke<number>("story_stat_increment", { storyId, name, by });
}

// Returns true if the achievement was newly unlocked, false if it was already present.
export async function storyStatUnlock(
  storyId: string,
  achievement: string
): Promise<boolean> {
  return invoke<boolean>("story_stat_unlock", { storyId, achievement });
}

export async function storyStatHas(
  storyId: string,
  achievement: string
): Promise<boolean> {
  return invoke<boolean>("story_stat_has", { storyId, achievement });
}

export async function storyStatSessionStart(
  storyId: string,
  characterId: string | null
): Promise<void> {
  return invoke<void>("story_stat_session_start", { storyId, characterId });
}

/** Record a `# death:` — atomically bumps the story-wide `times_died` and the
 *  bound character's run counter. Returns the new story-wide total (for
 *  mirroring `_story_stat_times_died` into the Ink VAR). */
export async function storyStatRecordDeath(
  storyId: string,
  characterId: string | null
): Promise<number> {
  return invoke<number>("story_stat_record_death", { storyId, characterId });
}

/** Record a clean completion (END reached, no latched death) — atomically
 *  bumps the story-wide `times_completed` and the bound character's run
 *  counter. App-driven at the END settle; authors read `times_completed`,
 *  never increment it. Returns the new story-wide total. */
export async function storyStatRecordCompletion(
  storyId: string,
  characterId: string | null
): Promise<number> {
  return invoke<number>("story_stat_record_completion", { storyId, characterId });
}

// Deletes stats.yaml for a story. No Ink author surface in Phase A by design —
// intended for a future "Reset progress" UI action.
export async function storyStatReset(storyId: string): Promise<void> {
  return invoke<void>("story_stat_reset", { storyId });
}

// --- Memory System ---

export interface DialogueInput {
  type: "Exact" | "Generated" | "PlayerInput";
  speaker?: string;
  text?: string;
  beat?: string;
  internal?: string;
  expression?: string;
  contextHash?: number;
  inputMode?: string;
  /** Display name of who this line was directed at ("player" or a character). */
  addressee?: string;
}

export interface RelationshipInfo {
  trust: number;
  respect: number;
  affection: number;
  fear: number;
}

export interface TimelineInfo {
  frame_id: number;
  timestamp: number;
  kind: string | null;
  search_text: string | null;
  /** Who spoke this frame; null for player input and narration. A character
   *  store holds other characters' lines (witness scoping), so a renderer
   *  without this cannot tell "you said it" from "you heard it". */
  speaker: string | null;
  /** The frame's `agentic:story_id` stamp — provenance for the render-time
   *  "another adventure" label on cross-story memories. null on frames
   *  written before stamping (2026-06-12). */
  story_id: string | null;
}

/**
 * Open a memory session for a story and its characters.
 * Returns a session ID used in all subsequent memory calls.
 * `storyId` is stamped as `agentic:story_id` on every frame written through
 * the session (story store and character stores alike).
 */
export async function openMemorySession(
  storyDir: string,
  storyId: string,
  characterDirs: [string, string][]
): Promise<string> {
  return invoke<string>("open_memory_session", { storyDir, storyId, characterDirs });
}

/**
 * Close a memory session (writes SessionEnd, flushes every store and
 * refreshes their `.mv2.idx` snapshots).
 */
export async function closeMemorySession(sessionId: string): Promise<void> {
  return invoke<void>("close_memory_session", { sessionId });
}

/**
 * Knot-change flush point: makes sure every line stored so far is on disk.
 * Every `storeDialogue` already fsyncs its record, so this is a no-op safety
 * net today; it never rewrites anything O(frames). Unknown or already-closed
 * session ids resolve to 0. Returns how many stores actually had to sync.
 */
export async function flushMemorySession(sessionId: string): Promise<number> {
  return invoke<number>("flush_memory_session", { sessionId });
}

/** What `indexMemoryBacklog` did. */
export interface BacklogReport {
  /** Memories that got a vector in this run. */
  indexed: number;
  /** Stores whose index was rebuilt, each with the reason. */
  rebuilt: string[];
  /** The run stopped early (session closed, or a newer run started). */
  cancelled: boolean;
}

/**
 * Index, in the background, every memory in this session's stores that has no
 * vector yet: written while the memory model was missing, or left by an index
 * made with another model. Works in small steps, so recall is served between
 * them. Rejects with `MODEL_MISSING:text_embedding:…` while the model is not
 * installed (nothing is touched then). Only the derived
 * `.mv2.embeddings.bin` files are written.
 */
export async function indexMemoryBacklog(sessionId: string): Promise<BacklogReport> {
  return invoke<BacklogReport>("index_memory_backlog", { sessionId });
}

/**
 * Finalize a memory session at story END or quit: writes the automatic
 * session outcome ("completed" vs "left partway" + last knot), generates and
 * stores the END-of-story performance summary (Slot 2, density-metered
 * length, 30s hard timeout), then ends the session.
 *
 * Runs entirely in Rust — safe to fire-and-forget from a component that is
 * about to unmount. Idempotent for unknown session ids.
 *
 * `outcomeTarget` is the story's `_memory_outcome` VAR value:
 * "both" (default) | "story_only" | "character_only" | "off" — `off`
 * suppresses the summary too.
 */
export async function finalizeMemorySession(
  sessionId: string,
  completed: boolean,
  lastKnot: string | null,
  outcomeTarget: string,
  storyTitle: string | null,
  participants: string[],
  generateSummary: boolean
): Promise<void> {
  return invoke<void>("finalize_memory_session", {
    sessionId,
    completed,
    lastKnot,
    outcomeTarget,
    storyTitle,
    participants,
    generateSummary,
  });
}

/**
 * Store an authored salient memory (`# memory_event:` tag). Dual-written
 * like dialogue: story store + each witnessing character's store, embedded
 * immediately. Returns the story-store frame id.
 */
export async function storeMemoryEvent(
  sessionId: string,
  text: string,
  witnesses: string[]
): Promise<number> {
  return invoke<number>("store_memory_event", { sessionId, text, witnesses });
}

/**
 * Fetch the most recent salient frames (memory events, session outcomes,
 * playthrough summaries) from a store by kind — non-semantic. `kinds`
 * restricts to specific salient kind strings (e.g. only outcomes+summaries
 * for `# memory_recall: outcome`); omitted means all three.
 */
export async function getSalientFrames(
  sessionId: string,
  storeTarget: string,
  limit?: number,
  kinds?: string[],
  scopeMode?: string
): Promise<TimelineInfo[]> {
  return invoke<TimelineInfo[]>("get_salient_frames", {
    sessionId,
    storeTarget,
    limit,
    kinds,
    scopeMode,
  });
}

/**
 * Write a Memory Horizon signpost (playthrough boundary) to the story store
 * and every character store in the session (`# memory_horizon: true` tag).
 * Append-only — nothing is deleted; horizon-respecting recall scope modes
 * skip same-story frames older than the latest marker. Returns the number
 * of stores marked.
 */
export async function setMemoryHorizon(sessionId: string): Promise<number> {
  return invoke<number>("set_memory_horizon", { sessionId });
}

/** A story that holds a record of the player's conversations. */
export interface StoryMemoryEntry {
  story_id: string;
  title: string;
  /** Story folder path, as `clearStoryMemory` takes it. */
  story_dir: string;
}

/** The stories that hold a record of the player's conversations, by title. */
export async function listStoryMemories(): Promise<StoryMemoryEntry[]> {
  return invoke<StoryMemoryEntry[]>("list_story_memories");
}

/**
 * Clear a story's own session log (`memories/story.mv2` in the story folder,
 * plus its index and sidecar; `storyDir` is the story folder). Character memory
 * files are never touched by this call — erasing what a character remembers
 * is the per-character `resetCharacterData`, behind a typed confirmation.
 */
export async function clearStoryMemory(storyDir: string): Promise<number> {
  return invoke<number>("clear_story_memory", { storyDir });
}

/**
 * Store a dialogue frame in the story memory store.
 */
export async function storeDialogue(
  sessionId: string,
  dialogue: DialogueInput,
  witnesses: string[]
): Promise<number> {
  return invoke<number>("store_dialogue", { sessionId, dialogue, witnesses });
}

/**
 * Set a fact in a memory store.
 * storeTarget is "story" or a character ID.
 */
export async function setMemoryFact(
  sessionId: string,
  storeTarget: string,
  entity: string,
  slot: string,
  value: string
): Promise<number> {
  return invoke<number>("set_memory_fact", {
    sessionId,
    storeTarget,
    entity,
    slot,
    value,
  });
}

/**
 * Get a fact from a memory store.
 */
export async function getMemoryFact(
  sessionId: string,
  storeTarget: string,
  entity: string,
  slot: string,
  scopeMode?: string
): Promise<string | null> {
  return invoke<string | null>("get_memory_fact", {
    sessionId,
    storeTarget,
    entity,
    slot,
    scopeMode,
  });
}

/**
 * Get all facts for an entity from a memory store.
 */
export async function getMemoryFactsForEntity(
  sessionId: string,
  storeTarget: string,
  entity: string,
  scopeMode?: string
): Promise<Record<string, string>> {
  return invoke<Record<string, string>>("get_memory_facts_for_entity", {
    sessionId,
    storeTarget,
    entity,
    scopeMode,
  });
}

/**
 * Get a relationship view from a memory store.
 */
export async function getMemoryRelationship(
  sessionId: string,
  storeTarget: string,
  from: string,
  to: string
): Promise<RelationshipInfo> {
  return invoke<RelationshipInfo>("get_memory_relationship", {
    sessionId,
    storeTarget,
    from,
    to,
  });
}

/**
 * Get a timeline of frames from a memory store.
 *
 * `spokenOnly: true` leaves out the player's button clicks (choice frames)
 * BEFORE `limit` is applied — for callers that quote the entries back as
 * speech. A store's tail is often nothing but menu labels; unfiltered, a
 * "newest 3" was three buttons.
 */
export async function getMemoryTimeline(
  sessionId: string,
  storeTarget: string,
  limit?: number,
  kindPrefix?: string,
  reverse?: boolean,
  scopeMode?: string,
  spokenOnly?: boolean
): Promise<TimelineInfo[]> {
  return invoke<TimelineInfo[]>("get_memory_timeline", {
    sessionId,
    storeTarget,
    limit,
    kindPrefix,
    reverse,
    scopeMode,
    spokenOnly,
  });
}

// ---------------------------------------------------------------------------
// Semantic Recall
// ---------------------------------------------------------------------------

export interface FormattedRecall {
  frame_id: number;
  clarity: string;
  formatted: string;
  relevance: number;
}

/**
 * Retrieve semantically relevant memories for a character.
 * Requires a loaded LLM model for embedding computation.
 */
export async function getCharacterRecall(
  sessionId: string,
  storeTarget: string,
  character: string | null,
  query: string,
  sharpness: number,
  topK?: number,
  scopeMode?: string
): Promise<FormattedRecall[]> {
  return invoke<FormattedRecall[]>("get_character_recall", {
    sessionId,
    storeTarget,
    character,
    query,
    sharpness,
    topK,
    scopeMode,
  });
}

// ---------------------------------------------------------------------------
// Moment Recall (raw conversation moments for memory-stat-driven retrieval)
// ---------------------------------------------------------------------------

export interface MomentFrame {
  /** null = player; salient frames use bracketed labels ("[Memory event]" etc.) */
  speaker: string | null;
  text: string;
  beat: string | null;
  internal?: string | null;
  expression?: string | null;
  timestamp: number;
  kind: string;  // "utterance" | "input" | "narration" | "event" | "outcome" | "summary"
  /** Who the line was directed at (display name, or "player"). null on frames
   *  written before multi-party addressing. */
  addressee?: string | null;
  /** The frame's `agentic:story_id` stamp — compared against the current
   *  story at render time to label cross-story memories "another adventure".
   *  null on pre-stamping frames (2026-06-12). */
  story_id?: string | null;
  /** How a player line (kind "input") was entered: "keyboard" | "wheel" |
   *  "voice" | "choice". null on every other kind and on synthetic moments.
   *  A "choice" is a story button the player clicked — render it as an action
   *  (`Player chose: …`), never as something they said. */
  input_mode?: string | null;
}

export interface RawMoment {
  frames: MomentFrame[];
  relevance: number;
  center_timestamp: number;
}

/**
 * Retrieve raw conversation moments via semantic search.
 * Returns verbatim dialogue windows — no clarity computation.
 * The LLM handles fuzziness via the character's memory stat.
 *
 * `anchorSalientOnly: true` restricts which frames may anchor a moment to
 * salient kinds (event/outcome/summary) — the authored `# memory_recall:`
 * channel. Surrounding dialogue still rides along via window expansion.
 *
 * `selfAnchorSpeaker` (a display name) restricts anchors to what that
 * character lived first-hand — their own lines, player input addressed to
 * them, and salient frames. For the reunion recall only: the per-exchange
 * search must be able to anchor on overheard lines.
 */
export async function recallMoments(
  sessionId: string,
  storeTarget: string,
  character: string | null,
  queries: string[],
  contextRadius?: number,
  maxMoments?: number,
  beforeTimestamp?: number,
  scopeMode?: string,
  anchorSalientOnly?: boolean,
  selfAnchorSpeaker?: string,
  /** Spontaneous-recall recency floor (unix seconds) — the memory-stat
   *  window. Cued recall (player-message-driven) omits it: a direct cue
   *  reaches the full history. */
  afterTimestamp?: number
): Promise<RawMoment[]> {
  return invoke<RawMoment[]>("recall_moments", {
    sessionId,
    storeTarget,
    character,
    queries,
    contextRadius,
    maxMoments,
    beforeTimestamp,
    scopeMode,
    anchorSalientOnly,
    selfAnchorSpeaker,
    afterTimestamp,
  });
}

/**
 * Expand already-located salient frames into full moments (the anchor plus
 * the dialogue said around it). Serves `# memory_recall: outcome` / `random`,
 * whose anchors come from getSalientFrames rather than semantic search.
 */
export async function expandSalientMoments(
  sessionId: string,
  storeTarget: string,
  character: string | null,
  frameIds: number[],
  contextRadius?: number,
  scopeMode?: string
): Promise<RawMoment[]> {
  return invoke<RawMoment[]>("expand_salient_moments", {
    sessionId,
    storeTarget,
    character,
    frameIds,
    contextRadius,
    scopeMode,
  });
}

/**
 * Generate LLM-driven search terms from a conversation exchange.
 * Uses Slot 1 to avoid evicting Slot 0's KV cache.
 * Returns an empty array on failure (caller should fall back to keyword extraction).
 */
export async function generateSearchTerms(
  characterMsg: string,
  playerMsg: string,
  beatContext: string
): Promise<string[]> {
  return invoke<string[]>("generate_search_terms", {
    characterMsg,
    playerMsg,
    beatContext,
  });
}

/**
 * Compaction output, split by whose memory each statement is.
 *
 * Character stores are witness-scoped, so a recalled window mixes the
 * character's own lines with lines they only overheard. Keeping the two apart
 * all the way into the prompt is what stops a character speaking someone
 * else's memory as their own.
 */
export interface CompactedMemories {
  /** What the character said or did, and what the player said to them. */
  said: string[];
  /** What someone ELSE said or did in the character's presence. */
  heard: string[];
  /** No channel: the model answered in the old single-list shape, or the JSON
   *  had to be salvaged. Rendered without any authorship claim. */
  unattributed: string[];
  /** The name the PLAYER's own lines gave the character ("I'm James"), or
   *  null/absent. Written back as the character's `player.known_as` belief
   *  fact — a name anyone merely used TOWARD the player is never emitted. */
  player_known_as?: string | null;
}

/**
 * Compact raw memory moments into character-voiced atomic statements via LLM,
 * split into what the character said and what they heard others say.
 * Uses Slot 2 with a cached system rubric; the memory stat picks a fidelity
 * block that rides the user message.
 * Returns empty channels on failure (graceful degradation).
 */
/** The rejection message of every cancelled non-streaming LLM call — one
 *  sentinel shared by simpleCompletion and compactMemories. Mirrors the Rust
 *  constant; check with isCancellation() in $lib/cancellableLane. */
export const GENERATION_CANCELLED = "generation-cancelled";

export async function compactMemories(
  rawMoments: RawMoment[],
  beatText: string,
  characterName: string,
  memoryStat: number,
  playerMessage: string,
  /** With an id, the call is abortable via cancelGeneration(id) and
   *  rejects with GENERATION_CANCELLED — see $lib/cancellableLane. */
  requestId?: string,
  /** The story being played NOW. Moments whose frames were stamped in a
   *  different story render with an "another adventure" label; omitting
   *  this disables the labeling (everything reads as same-story). */
  currentStoryId?: string,
  /** What the character already calls the player — normalization context
   *  ("You know the player as X — still write 'the player'"). With it the
   *  compactor stops being a name-resolver entirely. */
  playerDisplayName?: string
): Promise<CompactedMemories> {
  return invoke<CompactedMemories>("compact_memories", {
    rawMoments,
    beatText,
    characterName,
    memoryStat,
    playerMessage,
    requestId,
    currentStoryId,
    playerDisplayName,
  });
}

/** Fire-and-forget abort of a cancellable generation (streams and
 *  background compactions share one registry keyed by request id). */
export function cancelGeneration(requestId: string): void {
  invoke("cancel_generation", { requestId }).catch(() => {
    // A miss (already completed) is a normal outcome.
  });
}

// ─── Media Analysis Commands ─────────────────────────────────────────

export interface ClipStatus {
  loaded: boolean;
  model_dir: string | null;
  embedding_dim: number;
}

export interface MediaIndexStatus {
  folders_indexed: number;
  /** Rows searchable right now (loaded from disk plus whatever has landed). */
  total_images: number;
  /** Photos still to embed when the command returned. */
  new_images: number;
  /** A background build is embedding `new_images` (events: clip_index_progress / clip_index_complete). */
  build_running: boolean;
}

/** One `clip_index_progress` event: a batch of vectors landed on disk. */
export interface ClipIndexProgress {
  folder: string;
  done: number;
  total: number;
  failed: number;
  current_file: string;
}

/** The `clip_index_complete` event. */
export interface ClipIndexComplete {
  folders: number;
  indexed: number;
  failed: number;
  cancelled: boolean;
  elapsed_ms: number;
}

export interface ClipSearchResult {
  filename: string;
  path: string;
  folder: string;
  similarity: number;
  raw_similarity?: number;
  negative_similarity?: number;
  negative_penalty?: number;
  /** Set by the hybrid (image + description) search — absent only on the tester's image-only arm. */
  fused_score?: number;
  clip_rank?: number;
  text_rank?: number;
  text_similarity?: number;
  /** Hybrid with media_not: the description's highest similarity to a negative term. */
  text_negative_similarity?: number;
}

/** VLM "Describing images" progress — counts only, never a file list. */
export interface AnalysisProgress {
  current: number;
  total: number;
  current_file: string;
  completed: number;
  failed: number;
  /** The sidecar path most recently written. */
  last_written: string | null;
  last_error: string | null;
  is_running: boolean;
}

/** Payload of `analysis_complete`: the final progress plus this run's failures. */
export interface AnalysisComplete extends AnalysisProgress {
  failed_files: string[];
  cancelled: boolean;
  elapsed_ms: number;
}

/** One root folder's sidecar summary from `scan_missing_sidecars`. */
export interface SidecarScanFolder {
  path: string;
  images: number;
  missing: number;
  /** Skipped: `.vlm_failed` has used up their attempts. */
  failed_skipped: number;
}

export interface SidecarScan {
  folders: SidecarScanFolder[];
  total_images: number;
  total_missing: number;
  total_failed_skipped: number;
}

export interface AnalysisModelInfo {
  id: string;
  name: string;
  model_type: string;
  format: string;
  size_mb: number;
  installed: boolean;
  path: string | null;
  builtin: boolean;
  purpose: string;
}

/** Load the CLIP model for image/text embedding (CPU on every OS). */
export async function loadClipModel(modelDir?: string): Promise<ClipStatus> {
  return invoke<ClipStatus>("load_clip_model", { modelDir });
}

/** Get current CLIP model status. */
export async function getClipStatus(): Promise<ClipStatus> {
  return invoke<ClipStatus>("get_clip_status");
}

/**
 * Build (or resume) the CLIP indices for a story's media + character folders.
 * Returns once the rows already on disk are loaded (seconds); any photos
 * still missing a vector are embedded in the background, 16 at a time, each
 * batch written and synced before the next (`build_running` + the
 * `clip_index_progress` / `clip_index_complete` events). Search works on
 * what is indexed so far.
 */
export async function buildMediaIndex(
  storyPath: string,
  characterPaths?: string[]
): Promise<MediaIndexStatus> {
  return invoke<MediaIndexStatus>("build_media_index", {
    storyPath,
    characterPaths,
  });
}

/** Stop the background CLIP build after the batch in flight; finished batches stay and resume later. */
export async function cancelMediaIndex(): Promise<boolean> {
  return invoke<boolean>("cancel_media_index");
}

/** Result of embedding photo descriptions for hybrid search. */
export interface DescriptionIndexReport {
  /** Live (searchable) photos across the loaded indices. */
  photos: number;
  /** Of those, photos that now have a description vector. */
  with_description_vectors: number;
  embedded_now: number;
  without_description: number;
  failed: number;
}

/**
 * DEBUG BUILDS ONLY (the backend refuses in release): embed every loaded
 * photo's description now instead of waiting for the background pass, so the
 * Media Search Tester can compare hybrid against plain image search.
 */
export async function debugPrepareHybridIndex(): Promise<DescriptionIndexReport> {
  return invoke<DescriptionIndexReport>("debug_prepare_hybrid_index");
}

/** One labelled query in a Media Search Tester label set (dev tooling). */
export interface SearchLabelQuery {
  query: string;
  negative?: string;
  /** Photos marked correct (content-root-relative once saved). */
  correct: string[];
  /** Every photo the labeller was shown; outside it = unjudged. */
  pool: string[];
}

/** `userdata/search_eval/<name>.json` — never committed. */
export interface SearchLabelSet {
  version: number;
  scope: string[];
  queries: SearchLabelQuery[];
}

/**
 * DEV BUILDS ONLY — the union of the CLIP top-`pool` and the description
 * top-`pool` for `query` (each with `clip_rank` / `text_rank`), for the
 * Media Search Tester's label mode. No media_not, no fusion, no LLM.
 */
export async function debugLabelPool(
  query: string,
  folderPrefixes?: string[],
  pool?: number
): Promise<ClipSearchResult[]> {
  return invoke<ClipSearchResult[]>("debug_label_pool", { query, folderPrefixes, pool });
}

/** DEV BUILDS ONLY — a saved label set, or null when none exists yet. */
export async function debugReadSearchLabels(name: string): Promise<SearchLabelSet | null> {
  return invoke<SearchLabelSet | null>("debug_read_search_labels", { name });
}

/** DEV BUILDS ONLY — write a label set atomically; returns the file path. */
export async function debugWriteSearchLabels(name: string, set: SearchLabelSet): Promise<string> {
  return invoke<string>("debug_write_search_labels", { name, set });
}

/**
 * Search media using CLIP text-to-image similarity. `folderPrefixes`
 * (absolute folder paths — an outfit folder, a character root, the story
 * path) restrict the scored rows inside each index, so the top-k is always
 * within those folders; omitted = every indexed row.
 */
export async function searchMedia(
  query: string,
  negative?: string,
  topK?: number,
  folderPrefixes?: string[],
  /** `false` = image-only for this call (tester A/B; development builds only — release always searches hybrid). */
  hybrid?: boolean,
  /**
   * `media_not` strength overrides (image side / description side) for the
   * Media Search Tester's tuning sliders. Honoured in development builds
   * only; release builds always use the shipped strengths.
   */
  negativeWeight?: number,
  textNegativeWeight?: number,
  /** Description weight in the hybrid fusion (tester slider; dev builds only). */
  textRrfWeight?: number
): Promise<ClipSearchResult[]> {
  return invoke<ClipSearchResult[]>("search_media", {
    query,
    negative,
    topK,
    folderPrefixes,
    hybrid,
    negativeWeight,
    textNegativeWeight,
    textRrfWeight,
  });
}

/** Index a single folder. */
export async function indexSingleFolder(
  folderPath: string
): Promise<MediaIndexStatus> {
  return invoke<MediaIndexStatus>("index_single_folder", { folderPath });
}

/**
 * Scan all story + character folders for images missing .txt sidecars.
 * Counts per folder only — pass the folders with `missing > 0` to
 * `startAnalysis`, which walks them itself.
 */
export async function scanMissingSidecars(): Promise<SidecarScan> {
  return invoke<SidecarScan>("scan_missing_sidecars");
}

/** One media file's sidecar text, read on demand. */
export interface MediaDescription {
  path: string;
  /** Raw sidecar content; null when the file has no sidecar. */
  description: string | null;
}

/** Largest `read_media_descriptions` request the backend accepts. */
export const MEDIA_DESCRIPTIONS_MAX = 64;

/**
 * Read the sidecar descriptions of a few media files (lazy descriptions:
 * nothing reads every `.txt` at story/character load any more). Requests
 * larger than the backend cap are split into sequential chunks.
 */
export async function readMediaDescriptions(
  paths: string[]
): Promise<MediaDescription[]> {
  const out: MediaDescription[] = [];
  for (let i = 0; i < paths.length; i += MEDIA_DESCRIPTIONS_MAX) {
    const chunk = paths.slice(i, i + MEDIA_DESCRIPTIONS_MAX);
    out.push(...(await invoke<MediaDescription[]>("read_media_descriptions", { paths: chunk })));
  }
  return out;
}

/**
 * `readMediaDescriptions` as a path → text map; files without a sidecar are
 * absent. Never throws: a bridge failure yields an empty map (the caller
 * degrades to filename-only, as it does for uncaptioned images).
 */
export async function readDescriptionMap(paths: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (paths.length === 0) return map;
  try {
    for (const d of await readMediaDescriptions(paths)) {
      if (d.description) map.set(d.path, d.description);
    }
  } catch (err) {
    console.warn("[Media] reading sidecar descriptions failed:", err);
  }
  return map;
}

/**
 * Start VLM analysis ("Describing images") over whole folders and/or
 * explicit image files. `force` removes the targets' sidecars and
 * `.vlm_failed` entries first.
 */
export async function startAnalysis(
  target: { folders?: string[]; filePaths?: string[] },
  vlmPort: number,
  vlmPrompt?: string,
  force?: boolean,
  /**
   * DEV BUILDS ONLY — prompt experiments: describe every image of the
   * folders into `userdata/search_eval/<outputRoot>/…` instead of beside
   * the images (real sidecars untouched). Refused in release builds.
   */
  outputRoot?: string
): Promise<void> {
  return invoke<void>("start_analysis", {
    folders: target.folders,
    filePaths: target.filePaths,
    vlmPort,
    vlmPrompt,
    force,
    outputRoot,
  });
}

/** Get current VLM analysis progress. */
export async function getAnalysisProgress(): Promise<AnalysisProgress> {
  return invoke<AnalysisProgress>("get_analysis_progress");
}

/** Cancel the running VLM analysis pipeline. */
export async function cancelAnalysis(): Promise<void> {
  return invoke<void>("cancel_analysis");
}

/** List available analysis models with install status. */
export async function listAnalysisModels(): Promise<AnalysisModelInfo[]> {
  return invoke<AnalysisModelInfo[]>("list_analysis_models");
}

/** Load VLM with mmproj for media analysis (reads settings). */
export async function loadVlmForAnalysis(): Promise<LoadModelResponse> {
  return invoke<LoadModelResponse>("load_vlm_for_analysis");
}

/** Stop VLM server, load text LLM from settings. */
export async function swapToTextLlm(): Promise<LoadModelResponse> {
  return invoke<LoadModelResponse>("swap_to_text_llm");
}

// ─── VLM Comparison Tool ────────────────────────────────────────────────

export interface VlmModelPair {
  name: string;
  model_path: string;
  mmproj_path: string;
  model_size_bytes: number;
  is_configured: boolean;
  /** The pair image analysis uses right now. */
  in_use: boolean;
}

export interface VlmComparisonRequest {
  model_name: string;
  model_path: string;
  mmproj_path: string;
  image_paths: string[];
  prompt?: string;
}

export interface VlmImageResult {
  image_path: string;
  filename: string;
  raw_output: string;
  description: string;
  tags: string[];
  inference_ms: number;
  error: string | null;
}

export interface VlmComparisonResult {
  model_name: string;
  model_path: string;
  success: boolean;
  error: string | null;
  load_ms: number;
  total_inference_ms: number;
  avg_inference_ms: number;
  results: VlmImageResult[];
}

export interface VlmComparisonProgress {
  model_name: string;
  current_image: number;
  total_images: number;
  current_filename: string;
  phase: string;
}

// ─── Model Download Commands ──────────────────────────────────────────

export type DownloadState =
  | "queued"
  | "downloading"
  | "verifying"
  | "complete"
  | "failed"
  | "cancelled";

export interface DownloadProgress {
  model_id: string;
  model_name: string;
  filename: string;
  file_index: number;
  file_count: number;
  /** File progress while downloading; bytes checked during the verifying phase. */
  percent: number;
  /** Transfer bytes plus resume baseline; bytes checked when state is verifying. */
  bytes_downloaded: number;
  /** Expected final file size; 0 means unknown. May differ from transfer bytes. */
  bytes_total: number;
  /** Network model bytes/sec, excluding cache reads; 0 while unavailable. */
  speed: number;
  state: DownloadState;
  error: string | null;
}

export type ModelRole = "text_embedding" | "vlm" | "clip" | "chat_llm";

export interface ModelFileStatus {
  filename: string;
  path: string;
  exists: boolean;
  size_bytes: number;
  url: string;
  /** Download size, known for the default URLs only. A custom URL has none:
   *  the app makes no network request to find out. */
  expected_bytes?: number | null;
}

export interface ModelRoleStatus {
  role: ModelRole;
  display_name: string;
  installed: boolean;
  files: ModelFileStatus[];
}

export interface LocalLlmModel {
  name: string;
  relative_path: string;
  path: string;
  size_bytes: number;
  sha256: string | null;
  source_url: string | null;
  is_vlm: boolean;
  /** Run-history selection verdict — "proven" | "refuted" | "unsupported" |
   *  "unknown". Present only when verdicts were requested. */
  verdict?: ModelSelectionVerdict;
  /** Fit estimate at story topology; same opt-in as `verdict`. */
  fit?: FitEstimate;
  /** Family label ("Gemma 4") when the filename yields one; same opt-in. */
  family?: string | null;
  /** A story has been played to its END on this model here; same opt-in. */
  completed_story?: boolean;
}

/** What this machine's run history says about picking a model. */
export type ModelSelectionVerdict = "proven" | "refuted" | "unsupported" | "unknown";

export type StoryModelPreflightStatus =
  | "no_request"
  | "override"
  | "ready"
  | "missing_safe"
  | "unsafe"
  | "sha_mismatch"
  | "error";

export interface StoryModelPreflight {
  status: StoryModelPreflightStatus;
  story_id: string;
  requested_url: string | null;
  requested_sha256: string | null;
  inferred_filename: string | null;
  model_path: string | null;
  candidate_model: LocalLlmModel | null;
  local_models: LocalLlmModel[];
  unsafe_reason: string | null;
  message: string | null;
  /** Family the story asked for, e.g. "Gemma 4". Null when unrecognisable. */
  requested_family: string | null;
  /** Family of the model that is actually about to load. */
  resolved_family: string | null;
  /** Both families known and different — warn before playing on it. Never true
   *  when either side is unknown ("cannot compare" is not "mismatch"). */
  family_mismatch: boolean;
  /** A favorite already exists for this request's family — the player has
   *  answered and is not asked again. */
  family_warning_suppressed: boolean;
  /** Key this request files under in family_model_prefs — what "Don't ask
   *  again for {family} stories" writes and "Forget model choice" clears. */
  family_key: string | null;
  /** When the story named a repo rather than a file: that repo (`org/repo`)
   *  and the repo the size was chosen from — different when no size of the
   *  requested repo fits this machine and a smaller sibling stood in. Null
   *  for a file request, or when the repo could not be read. */
  requested_repo?: string | null;
  resolved_repo?: string | null;
}

/** What a story's `_llm_url` asks for, without preflighting — feeds the
 *  story-card context menu. Metadata parse only: no network, no scans. */
export interface StoryModelRequestInfo {
  requested_url: string | null;
  family_key: string | null;
  family_label: string | null;
  has_favorite: boolean;
  favorite_model_path: string | null;
  favorite_implicit: boolean;
}

/** Download a single model by role. */
export async function downloadModel(modelRole: ModelRole): Promise<void> {
  return invoke<void>("download_model", { modelRole });
}

/** Download all missing required models (embedding, clip, vlm). The VLM is
 *  the fit-recommended tier's quant for this machine (pinned in models.yml
 *  when it differs from the default), not the one-size default. */
export async function downloadAllRequired(): Promise<void> {
  return invoke<void>("download_all_required");
}

/** Cancel an active download. */
export async function cancelDownload(): Promise<void> {
  return invoke<void>("cancel_download");
}

/** List install status for all model roles. */
export async function listModelStatus(): Promise<ModelRoleStatus[]> {
  return invoke<ModelRoleStatus[]>("list_model_status");
}

/** Whether a model is expected to run on this machine.
 *
 *  `fits_spill`: runs with part of the model in system RAM instead of on the
 *  graphics card — a Mixture-of-Experts model whose attention fits the card
 *  while its expert tensors do not. Slower than `fits`, unless the estimate
 *  is marked `light_spill`. Only given on a graphics card with its own VRAM.
 *
 *  `tight_spill`: the same, but the spilled part needs most of the system RAM
 *  the machine can spare. It runs; little is left for anything else. Hidden
 *  like `tight`, never recommended. */
export type FitVerdict =
  | "fits"
  | "fits_spill"
  | "tight_spill"
  | "tight"
  | "wont_fit"
  | "unknown";

/** Where a load's weights ended up, as llama.cpp reported it. */
export type Placement = "full" | "expert_spill" | "dense_spill" | "unknown";

/** How much the verdict can be trusted. */
export type FitBasis = "measured" | "calibrated" | "estimated" | "unknown";

export interface FitEstimate {
  verdict: FitVerdict;
  basis: FitBasis;
  weights_bytes: number;
  /** KV cache across the WHOLE slot pool, not one slot. */
  kv_bytes: number;
  overhead_bytes: number;
  required_bytes: number;
  budget_bytes: number;
  n_parallel: number;
  per_slot_ctx: number;
  /** The part of `required_bytes` that has to fit `budget_bytes`. Equal to
   *  `required_bytes` when the split is unknown or there is one memory pool. */
  device_bytes: number;
  /** The part that sits in system RAM instead. 0 when unknown. */
  host_bytes: number;
  /** `host_bytes` as a share of the whole load, for a `fits_spill` or
   *  `tight_spill` verdict whose split is known; 0 otherwise. */
  spill_fraction: number;
  /** System RAM the spilled part may occupy on a card with its own VRAM
   *  (`MemoryBudget.host_usable_bytes`); 0 on one memory pool. What
   *  `host_bytes` is judged against. */
  host_budget_bytes: number;
  /** Whole layers the estimate expects llama.cpp to leave on the CPU (a dense
   *  spill). 0 for a full load or a pure expert spill. */
  cpu_layers: number;
  /** A `fits_spill` that keeps most of the load on the graphics card (at most
   *  two fifths of it in system RAM). It plays fast, so it is shown as
   *  fitting; see `fitBadge.ts`. Absent or false for every other verdict. */
  light_spill?: boolean;
}

/** How the memory ceiling was found. `nvidia_unified` is an NVIDIA GPU that
 *  shares the system's memory (RTX Spark): one pool, budgeted on the GPU's
 *  carve-out. */
export type BudgetKind =
  | "apple_unified"
  | "nvidia_dedicated"
  | "amd_dedicated"
  | "nvidia_unified"
  | "unknown";

export interface MemoryBudget {
  kind: BudgetKind;
  total_bytes: number;
  /** Ceiling a model may claim — not currently-free memory, which is far too
   *  volatile to reject a download on. */
  usable_bytes: number;
  /** System RAM installed beside a graphics card with its own VRAM. 0 for
   *  every other kind (one pool: `total_bytes` already is the system's
   *  memory). */
  host_total_bytes: number;
  /** How much of that RAM a model's spilled tensors may occupy. 0 when there
   *  is no separate host pool. */
  host_usable_bytes: number;
  source: string;
}

/** Why an option is not shown up front. */
export type HiddenReason =
  | "wont_load_here"
  | "far_too_large"
  | "may_not_fit"
  | "no_better_than_smaller"
  | "older_format"
  | "heavily_compressed";

/** Short, player-facing explanation for each hidden-row reason. */
export const HIDDEN_REASON_LABELS: Record<HiddenReason, string> = {
  wont_load_here: "This computer couldn't load it",
  far_too_large: "Too large for this computer",
  may_not_fit: "May not fit in memory",
  no_better_than_smaller: "No better than a smaller one",
  older_format: "Older format",
  heavily_compressed: "Heavily compressed",
};

/** One chat model offered by the browser. */
export interface ChatModelOption {
  /** Short quant label, e.g. "Q4_K_M". */
  label: string;
  /** Rough bits per weight parsed from the label — the plain-English quality
   *  axis the selector leads with ("5-Bit"). */
  bits_per_weight?: number | null;
  path: string;
  url: string;
  sha256: string | null;
  total_bytes: number;
  /** More than one when the model ships as multi-part shards. */
  file_count: number;
  fit: FitEstimate;
  installed: boolean;
  recommended: boolean;
  /** The exact file the story's author used. Never hidden. */
  authored: boolean;
  /** Null when shown by default. (`heavily_compressed` is no longer emitted
   *  here — see the flag below.) */
  hidden_reason: HiddenReason | null;
  /** Three bits per weight or fewer. A label beside the fit badge, not a
   *  reason to hide: on a minimum-spec machine the 3-bit file is the pick. */
  heavily_compressed: boolean;
}

/** An optional extra that rides along with a chat model. */
export interface CompanionOption {
  label: string;
  path: string;
  url: string;
  sha256: string | null;
  total_bytes: number;
  /** Filename under models/, disambiguated so two families' projectors
   *  (both published as `mmproj-F16.gguf`) cannot overwrite each other. */
  destination: string;
  installed: boolean;
  /** Comes down with the model by default: an MTP head on an NVIDIA GPU that
   *  the launcher will load. Always false for a projector. */
  recommended: boolean;
}

export interface ChatModelBrowse {
  repo: string;
  /** Readable form of `repo`, e.g. "Unsloth — Qwen3.8 27B". */
  display_name: string;
  budget: MemoryBudget;
  n_parallel: number;
  per_slot_ctx: number;
  /** Where the listing came from — "stale" means the network failed and an
   *  expired cache entry answered; sizes are real but may miss new quants. */
  cache_status: "network" | "hit" | "stale";
  options: ChatModelOption[];
  projector: CompanionOption | null;
  draft: CompanionOption | null;
  /** The family's smaller sibling, browsed in turn, when nothing in this repo
   *  is recommendable on this machine and the sibling has a pick (only when
   *  the browse was asked for a fallback). The selector leads with it and
   *  keeps this repo's sizes behind an expansion. Null otherwise. */
  fallback: ChatModelBrowse | null;
}

/** Largest prompt one slot has had to process. Slots 3+ are one character each. */
export interface SlotPromptPeak {
  slot: number;
  prompt_tokens: number;
}

/** How close real prompts are to the configured context window. */
export interface ContextPressure {
  per_slot_ctx: number;
  peak_prompt_tokens: number;
  slots: SlotPromptPeak[];
  /** Prompts are near enough the ceiling that a longer scene could be refused. */
  crowded: boolean;
}

/** What prompts have actually cost against the configured context size. */
export async function getContextPressure(): Promise<ContextPressure> {
  return invoke<ContextPressure>("get_context_pressure");
}

/** One recorded model load on this machine. */
export interface EngineRun {
  model: string;
  file_bytes: number;
  backend: string;
  llama_version: string;
  n_parallel: number;
  per_slot_ctx: number;
  outcome: "ok" | "out_of_memory" | "unsupported" | "failed";
  measured: {
    weights_bytes: number;
    kv_bytes: number;
    compute_bytes: number;
    output_bytes: number;
    complete: boolean;
    /** The share of the total on a GPU backend. */
    device_bytes: number;
    /** The share in system RAM. 0 in entries from before the split. */
    host_bytes: number;
    placement: Placement;
  } | null;
  budget_bytes: number;
  at: number;
  /** A story was played to its END on this model. */
  completed_story: boolean;
}

/** Local record of what models have done on this machine. Never uploaded. */
export async function getEngineHistory(): Promise<EngineRun[]> {
  return invoke<EngineRun[]>("get_engine_history");
}

/** Forget every recorded measurement; fit verdicts fall back to estimates. */
export async function clearEngineHistory(): Promise<void> {
  return invoke<void>("clear_engine_history");
}

/** Write the measurement history to a file the user chose. */
export async function exportEngineHistory(destination: string): Promise<string> {
  return invoke<string>("export_engine_history", { destination });
}

/** List a repo's chat models with a fit verdict for this machine (the
 *  registry's default repo when none is given). With `allowFallback`, a repo
 *  none of whose sizes is recommendable here comes back with the family's
 *  smaller sibling in `fallback` — what the story selector asks for. */
export async function browseChatModels(
  repo?: string,
  options: { allowFallback?: boolean } = {}
): Promise<ChatModelBrowse> {
  return invoke<ChatModelBrowse>("browse_chat_models", {
    repo: repo ?? null,
    allowFallback: options.allowFallback ?? false,
  });
}

/** Download a chosen chat model plus any ticked extras, as one queue. */
export async function downloadChatModelSelection(
  files: { url: string; destination: string }[]
): Promise<void> {
  return invoke<void>("download_chat_model_selection", { files });
}

/** Check whether a story-requested LLM is local, safe to download, or needs user action. */
export async function preflightStoryModel(storyId: string): Promise<StoryModelPreflight> {
  return invoke<StoryModelPreflight>("preflight_story_model", { storyId });
}

/** Download a story-requested chat/game LLM and return its relative model path. */
export async function downloadStoryLlmModel(
  url: string,
  sha256?: string | null,
  forceUnsafe = false
): Promise<string> {
  return invoke<string>("download_story_llm_model", { url, sha256, forceUnsafe });
}

/**
 * Remember this story's model choice ("Don't ask again for this story").
 * `implicit: true` marks a choice the resolver recorded automatically after
 * a first proven run.
 */
export async function setStoryModelPref(
  storyId: string,
  modelPath: string,
  options?: {
    maxCharacterSlots?: number;
    contextSize?: number;
    implicit?: boolean;
  }
): Promise<void> {
  return invoke<void>("set_story_model_pref", {
    storyId,
    modelPath,
    maxCharacterSlots: options?.maxCharacterSlots ?? null,
    contextSize: options?.contextSize ?? null,
    implicit: options?.implicit ?? false,
  });
}

/** Forget this story's remembered model choice — its next launch elects
 *  again. */
export async function clearStoryModelPref(storyId: string): Promise<void> {
  return invoke<void>("clear_story_model_pref", { storyId });
}

/** Credit the loaded model with a story played to its END — the strongest
 *  local endorsement, shown as "Completed a story" in the selector. */
export async function recordStoryCompletion(): Promise<void> {
  return invoke<void>("record_story_completion");
}

/** What a story's `_llm_url` asks for + any remembered favorite, cheap enough
 *  for a context-menu open (metadata parse only). */
export async function storyModelRequest(
  storyId: string
): Promise<StoryModelRequestInfo> {
  return invoke<StoryModelRequestInfo>("story_model_request", { storyId });
}

/** Delete a model file by its relative path within the models directory. */
export async function deleteModelFile(relativePath: string): Promise<void> {
  return invoke<void>("delete_model_file", { relativePath });
}

/** Saved request used to display Resume and match a fresh Download choice. */
export interface InterruptedDownload {
  id: string;
  label: string;
  filename: string | null;
  /** Original request, already included in the backend resume record/event. */
  request:
    | { kind: 'chat'; files: [string, string][] }
    | { kind: 'story'; url: string; sha256: string | null; force_unsafe: boolean }
    | { kind: 'role'; role: ModelRole }
    | { kind: 'all_required' };
}

export interface DownloadResumeState {
  active: boolean;
  download: InterruptedDownload | null;
}

export async function getInterruptedDownload(): Promise<DownloadResumeState> {
  return invoke<DownloadResumeState>('get_interrupted_download');
}

export async function resumeInterruptedDownload(id: string): Promise<void> {
  return invoke<void>('resume_interrupted_download', { id });
}

export async function onInterruptedDownloadChanged(callback: (state: DownloadResumeState) => void): Promise<UnlistenFn> {
  return listen<DownloadResumeState>('interrupted-download-changed', (event) => callback(event.payload));
}

/** Listen for model download progress events. */
export async function onDownloadProgress(
  callback: (progress: DownloadProgress) => void
): Promise<UnlistenFn> {
  return listen<DownloadProgress>("model_download_progress", (event) => {
    callback(event.payload);
  });
}

// ─── VLM Comparison Tool ────────────────────────────────────────────────

/** Scan models/ for VLM + mmproj GGUF pairs. */
export async function listVlmModelPairs(): Promise<VlmModelPair[]> {
  return invoke<VlmModelPair[]>("list_vlm_model_pairs");
}

/** Run a single model's comparison batch: load, analyze all images, stop. */
export async function runVlmComparisonBatch(
  request: VlmComparisonRequest,
): Promise<VlmComparisonResult> {
  return invoke<VlmComparisonResult>("run_vlm_comparison_batch", { request });
}

// ─── On-device dictation (macOS 26+) ────────────────────────────────────
//
// Wraps the speech-bridge sidecar (src-tauri/speech-bridge/main.swift) via
// src-tauri/src/commands/speech_commands.rs.

/** Whether local dictation is possible, and what the engine reports about it. */
export interface SpeechCapability {
  /** Render the microphone at all. False also when the model isn't local. */
  available: boolean;
  /** True only when transcription is guaranteed on-device. Drives the badge —
   *  we never show a microphone we can't promise is local. */
  onDevice: boolean;
  supported: boolean;
  installed: boolean;
  locale: string;
  /** 'unsupported' | 'supported' | 'downloading' | 'installed' | 'unavailable' */
  assetStatus: string;
  /** Human-readable why-not, shown in Settings when unavailable. */
  reason: string | null;
  totalMemoryMb: number;
}

export type SpeechState =
  | "idle"
  | "preparing"
  | "listening"
  | "finalizing";

export interface SpeechStatePayload {
  state: SpeechState;
  onDevice?: boolean;
  supported?: boolean;
  installed?: boolean;
  locale?: string;
  assetStatus?: string;
  reason?: string | null;
  /** Model asset download progress, 0..1. Only while state is 'preparing'. */
  fraction?: number;
}

/** Probe capability. Never opens the microphone — safe to call any time. */
export async function speechProbe(): Promise<SpeechCapability> {
  return invoke<SpeechCapability>("speech_probe");
}

/** Reserve the locale, install the model if needed, and warm it. */
export async function speechPrepare(locale?: string): Promise<void> {
  return invoke<void>("speech_prepare", { locale: locale ?? null });
}

/** Open the microphone and begin streaming transcription. */
export async function speechStart(): Promise<void> {
  return invoke<void>("speech_start");
}

/** Close the microphone, finalize, and emit the transcript. */
export async function speechStop(): Promise<void> {
  return invoke<void>("speech_stop");
}

/** Kill the sidecar (app exit, or voice input disabled). */
export async function speechShutdown(): Promise<void> {
  return invoke<void>("speech_shutdown");
}

export interface SpeechHandlers {
  onState?: (payload: SpeechStatePayload) => void;
  /** Live, provisional text while speaking. Fires many times per second. */
  onPartial?: (text: string) => void;
  /** The corrected transcript after release. */
  onFinal?: (text: string) => void;
  onError?: (code: string, message: string) => void;
  /** Sidecar diagnostics: audio formats, buffer counts, mic authorization. */
  onLog?: (message: string) => void;
}

/**
 * Subscribe to dictation events. Returns a single teardown for all of them.
 *
 * Register these BEFORE calling speechStart(), same rule as streamCompletion —
 * the sidecar can emit `micOpen` before an invoke() promise resolves.
 */
export async function listenSpeechEvents(
  handlers: SpeechHandlers,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};

  const unlisteners: UnlistenFn[] = [];

  unlisteners.push(
    await listen<SpeechStatePayload>("speech-state", (event) => {
      handlers.onState?.(event.payload);
    }),
  );
  unlisteners.push(
    await listen<{ text: string }>("speech-partial", (event) => {
      handlers.onPartial?.(event.payload.text);
    }),
  );
  unlisteners.push(
    await listen<{ text: string }>("speech-final", (event) => {
      handlers.onFinal?.(event.payload.text);
    }),
  );
  unlisteners.push(
    await listen<{ code: string; message: string }>("speech-error", (event) => {
      handlers.onError?.(event.payload.code, event.payload.message);
    }),
  );
  unlisteners.push(
    await listen<{ message: string }>("speech-log", (event) => {
      handlers.onLog?.(event.payload.message);
    }),
  );

  return () => {
    for (const unlisten of unlisteners) unlisten();
  };
}

// ============================================================================
// Crash breadcrumbs + skip list (src-tauri/src/fs/breadcrumb.rs)
// ============================================================================

/** One operation that was in flight when the previous run ended. */
export interface Breadcrumb {
  /** `decode` | `metadata` | `probe` | `video` | `model_load` | `story_compile` */
  kind: string;
  /** Absolute path of the file involved. */
  path: string;
  /** Unix seconds when the operation started. */
  started_at: number;
}

/** What the previous run left behind. Empty when it exited cleanly. */
export interface LastStop {
  crumbs: Breadcrumb[];
  /** The breadcrumb file existed but was torn: the app stopped mid-file, file unknown. */
  unreadable: boolean;
}

/**
 * What the previous run was doing when it stopped. The backend hands this
 * out ONCE per app run, so call it from the launcher's first mount only.
 */
export async function getLastStop(): Promise<LastStop> {
  return invoke<LastStop>("get_last_stop");
}

/** Files the user asked the app never to read again (absolute paths). */
export async function listSkippedFiles(): Promise<string[]> {
  return invoke<string[]>("list_skipped_files");
}

/** Add files to the skip list. Returns the full list. */
export async function skipFiles(paths: string[]): Promise<string[]> {
  return invoke<string[]>("skip_files", { paths });
}

/** Remove one file from the skip list. Returns the full list. */
export async function unskipFile(path: string): Promise<string[]> {
  return invoke<string[]>("unskip_file", { path });
}

/**
 * Breadcrumb for work that runs in the webview (story compilation). Returns
 * an id to pass to `crashBreadcrumbEnd`; `0` when the store is unavailable.
 */
export async function crashBreadcrumbBegin(kind: string, path: string): Promise<number> {
  return invoke<number>("crash_breadcrumb_begin", { kind, path });
}

export async function crashBreadcrumbEnd(id: number): Promise<void> {
  return invoke<void>("crash_breadcrumb_end", { id });
}
