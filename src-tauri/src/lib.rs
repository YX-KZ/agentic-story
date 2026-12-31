//! Agentic Story - Local-first interactive storytelling with AI
//!
//! This is the main library for the Tauri backend.

pub mod analysis;
mod app_log;
mod commands;
pub mod fs;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod gamepad;
#[cfg(all(target_os = "linux", target_env = "gnu"))]
mod glibc_compat;
mod llm;
pub mod media;
pub mod memory;
pub mod modules;
mod prompts;
mod proc;
pub mod story_stats;
pub mod transparency;

use commands::{
    analysis_commands, breadcrumb_commands, character_library_commands, fs_commands,
    llm_commands, media_commands, memory_commands, module_commands, prompt_commands,
    save_commands, speech_commands, story_stats_commands,
};
use memory::text_embed;
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{Emitter, Manager}; // for try_state()

/// Test command to verify Tauri invoke works
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

/// Menu id of Help → Check for a New Version….
const CHECK_NEW_VERSION: &str = "check_new_version";

/// The releases page of the repository this build came from. GitHub sets
/// `GITHUB_REPOSITORY` ("owner/name") when the release workflow compiles the
/// app; a build made anywhere else has no address, and no menu item.
fn releases_page_url(repository: Option<&str>) -> Option<String> {
    let repository = repository?.trim();
    let (owner, name) = repository.split_once('/')?;
    if owner.is_empty() || name.is_empty() || name.contains('/') {
        return None;
    }
    Some(format!("https://github.com/{owner}/{name}/releases"))
}

/// Open the releases page in the player's browser. The app itself makes no
/// request; the pane records that the player was sent there.
fn open_releases_page(app_handle: &tauri::AppHandle, url: &str) {
    use tauri_plugin_opener::OpenerExt;
    use transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};

    let (severity, message) = match app_handle.opener().open_url(url, None::<&str>) {
        Ok(()) => (
            Severity::Info,
            "Opened the releases page in your browser to check for a new version".to_string(),
        ),
        Err(e) => (
            Severity::Warning,
            format!("Could not open the releases page: {e}"),
        ),
    };
    let _ = app_handle.emit_transparency_log(
        TransparencyLogEntry::new(Category::System, severity, "check_new_version", message)
            .with_details(serde_json::json!({ "url": url })),
    );
}

/// End llama-server on app exit, without waiting for it.
///
/// Closing the app must not wait on the engine: a graceful stop can take
/// seconds mid-generation, and nothing after exit needs the process to have
/// shut down cleanly. It is killed outright and the app leaves. Never
/// blocks: a server whose state is in use right now, or one a load in
/// flight still owns, is killed through the PID file instead.
fn cleanup_llm_server(app_handle: &tauri::AppHandle) {
    if let Some(state) = app_handle.try_state::<llm_commands::LlmState>() {
        if let Ok(mut server) = state.server.try_lock() {
            if let Some(s) = server.take() {
                log::info!("App exiting: killing llama-server");
                s.kill_now();
            }
        }
    }
    llm::kill_server_at_exit();
}

/// Startup could not resolve a data folder at all: say so natively and quit.
/// Runs before the Tauri Builder, so the dialog plugin isn't available — rfd
/// talks to the OS directly.
fn exit_cannot_start(reason: &str) -> ! {
    let message = format!(
        "Agentic Story could not find a place to store its data.\n\n\
         {reason}\n\n\
         Make sure your system has a Documents folder, or run in \
         portable mode by creating a \"userdata\" folder next to the \
         app executable."
    );
    eprintln!("{message}");
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("Agentic Story cannot start")
        .set_description(&message)
        .show();
    std::process::exit(1);
}

/// The user folder named by `user_folder.toml` is missing (or the pointer is
/// unreadable). Offer the two ways forward: quit (reconnect the drive or
/// share, start again) or carry on with a new user folder in the default
/// location. True means "make the new folder".
fn ask_make_new_user_folder(
    default_root: &std::path::Path,
    target: Option<&std::path::Path>,
    problem: &str,
) -> bool {
    const MAKE_NEW: &str = "Make New Folder";
    let what = match target {
        Some(target) => format!(
            "Can't find {}.\n\n\
             If it is on an external drive or a network share, quit, \
             reconnect it, and start Agentic Story again.",
            target.display()
        ),
        None => format!(
            "Can't read the user folder setting in {}:\n{problem}\n\n\
             Quit and fix that file, or start over.",
            default_root.join(fs::user_folder::POINTER_FILE).display()
        ),
    };
    let mut message = format!(
        "{what}\n\nOr make a new user folder in {} and continue there. \
         The missing folder is not changed.",
        default_root.display()
    );
    // Without common-controls v6, rfd falls back to plain OK/Cancel on Windows.
    if cfg!(windows) {
        message.push_str("\n\nOK: make the new folder. Cancel: quit.");
    }
    eprintln!("{message}");
    let answer = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Warning)
        .set_title("Can't find your user folder")
        .set_description(&message)
        .set_buttons(rfd::MessageButtons::OkCancelCustom(
            MAKE_NEW.to_string(),
            "Quit".to_string(),
        ))
        .show();
    match answer {
        rfd::MessageDialogResult::Ok => true,
        rfd::MessageDialogResult::Custom(label) => label == MAKE_NEW,
        _ => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Resolve app paths first — settings, content, and state all hang off
    // them. An unresolvable data dir (e.g. no ~/Documents) used to panic with
    // no UI at the get_paths() below; show a native dialog and exit cleanly
    // instead. This runs before the Tauri Builder, so the dialog plugin isn't
    // available — rfd talks to the OS directly.
    let paths = match fs::init_paths() {
        Ok(paths) => paths,
        // The user folder lives on another drive or share (user_folder.toml)
        // and isn't there. Ask; never quietly start an empty library.
        Err(fs::PathError::UserFolderUnavailable { default_root, target, problem }) => {
            if !ask_make_new_user_folder(&default_root, target.as_deref(), &problem) {
                std::process::exit(0);
            }
            if let Err(e) = fs::user_folder::set_aside_pointer(&default_root) {
                exit_cannot_start(&format!(
                    "Could not set aside {}: {e}",
                    default_root.join(fs::user_folder::POINTER_FILE).display()
                ));
            }
            fs::init_paths().unwrap_or_else(|e| exit_cannot_start(&e.to_string()))
        }
        Err(e) => exit_cannot_start(&e.to_string()),
    };

    // Install the file logger as soon as paths exist. Everything before this
    // point can only report via eprintln/dialog anyway.
    app_log::init(&paths.logs_dir());

    // Crash breadcrumbs: learn what the previous run was reading when it
    // died, before this run starts reading anything (fs/breadcrumb.rs).
    let last_stop = fs::breadcrumb::init(&paths.logs_dir(), &paths.userdata);
    if !last_stop.is_empty() {
        log::warn!(
            "Previous run stopped mid-operation: {:?} (unreadable breadcrumb: {})",
            last_stop.crumbs, last_stop.unreadable
        );
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(llm_commands::LlmState::default())
        .manage(memory_commands::MemoryState::default())
        .manage(analysis_commands::AnalysisState::default())
        .manage(speech_commands::SpeechState::default())
        .manage(memory_commands::TextEmbedState::new(
            text_embed::TextEmbedder::from_registry(&paths.models),
        ))
        .setup(|app| {
            // Kill any llama-server left over from a previous crash or dev-mode recompile
            llm::kill_stale_server();

            // Copy bundled default content (showcase story, Aria Vale character) to the
            // production data dir on first launch. No-op in dev and portable modes.
            fs::seed_default_content(app);

            // Write the commented blank models.yml override template if it's
            // missing (or refresh it while still untouched). Model URLs/paths come
            // from the code-default registry unless this file overrides them; the
            // Model Manager writes the player's choices into it.
            fs::write_models_template_if_missing();

            // Which memory model is in use, and anything wrong with the way
            // models.yml describes one (the default is used instead).
            {
                use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};
                let embed_state = app.state::<memory_commands::TextEmbedState>();
                let embedder = embed_state.embedder.blocking_lock();
                for problem in embedder.description_problems() {
                    log::warn!("models.yml: {problem}. Using the default memory model");
                    let _ = app.handle().emit_transparency_log(TransparencyLogEntry::new(
                        Category::System,
                        Severity::Warning,
                        "memory_model",
                        format!("models.yml: {problem}. Using the default memory model instead"),
                    ));
                }
                if embedder.spec() != &text_embed::EmbedModelSpec::bge_small() {
                    let spec = embedder.spec();
                    let _ = app.handle().emit_transparency_log(TransparencyLogEntry::new(
                        Category::System,
                        Severity::Info,
                        "memory_model",
                        format!(
                            "Memory model from models.yml: {} ({} values per memory). Search indexes made by another model are rebuilt on first use",
                            spec.id, spec.dimension
                        ),
                    ));
                }
            }

            // ── Build native menu bar ──────────────────────────────────
            // On macOS the first submenu becomes the app-name menu.
            // Additional submenus appear as separate top-level menus.

            // App menu: the app-name menu on macOS, a conventional "File"
            // menu (with "Exit") on Windows/Linux.
            #[cfg(target_os = "macos")]
            let (app_menu_title, quit_label) = ("Agentic Story", "Quit Agentic Story");
            #[cfg(not(target_os = "macos"))]
            let (app_menu_title, quit_label) = ("File", "Exit");
            // About sits where each system puts it: first in the app-name menu
            // on macOS, last in Help on Windows/Linux.
            let about_item = MenuItemBuilder::with_id("about", "About Agentic Story").build(app)?;
            let app_menu = SubmenuBuilder::new(app, app_menu_title);
            #[cfg(target_os = "macos")]
            let app_menu = app_menu.item(&about_item).separator();
            let app_menu = app_menu
                .item(
                    &MenuItemBuilder::with_id("model_manager", "Model Manager")
                        .accelerator("CmdOrCtrl+Shift+M")
                        .build(app)?,
                )
                .separator()
                .item(
                    &MenuItemBuilder::with_id("download_all", "Download All Models")
                        .accelerator("CmdOrCtrl+Shift+D")
                        .build(app)?,
                )
                .separator()
                .item(
                    &MenuItemBuilder::with_id("transparency_pane", "Transparency Pane")
                        .accelerator("CmdOrCtrl+D")
                        .build(app)?,
                )
                .separator()
                .item(
                    &MenuItemBuilder::with_id("settings", "Settings...")
                        .accelerator("CmdOrCtrl+,")
                        .build(app)?,
                )
                .separator()
                .item(&PredefinedMenuItem::quit(app, Some(quit_label))?)
                .build()?;

            let edit_menu = SubmenuBuilder::new(app, "Edit")
                .item(&PredefinedMenuItem::undo(app, None)?)
                .item(&PredefinedMenuItem::redo(app, None)?)
                .separator()
                .item(&PredefinedMenuItem::cut(app, None)?)
                .item(&PredefinedMenuItem::copy(app, None)?)
                .item(&PredefinedMenuItem::paste(app, None)?)
                .item(&PredefinedMenuItem::select_all(app, None)?)
                .build()?;

            // Tools for story and character authors; they ship.
            let authoring_menu = SubmenuBuilder::new(app, "Authoring Tools")
                .item(
                    &MenuItemBuilder::with_id("media_search_tester", "Media Search Tester")
                        .accelerator("CmdOrCtrl+Shift+T")
                        .build(app)?,
                )
                .item(
                    &MenuItemBuilder::with_id("vlm_comparison", "VLM Comparison Tool")
                        .accelerator("CmdOrCtrl+Shift+V")
                        .build(app)?,
                )
                .build()?;

            let releases_url = releases_page_url(option_env!("GITHUB_REPOSITORY"));
            let mut help_menu = SubmenuBuilder::new(app, "Help");
            if releases_url.is_some() {
                help_menu = help_menu.item(
                    &MenuItemBuilder::with_id(CHECK_NEW_VERSION, "Check for a New Version…")
                        .build(app)?,
                );
            }
            #[cfg(not(target_os = "macos"))]
            {
                help_menu = help_menu.item(&about_item);
            }

            let mut menu = MenuBuilder::new(app)
                .item(&app_menu)
                .item(&edit_menu)
                .item(&authoring_menu);
            // On macOS, Help holds only the version check, so it can be empty.
            if cfg!(not(target_os = "macos")) || releases_url.is_some() {
                menu = menu.item(&help_menu.build()?);
            }

            app.set_menu(menu.build()?)?;

            // Handle menu events
            app.on_menu_event(move |app_handle, event| {
                let id = event.id().0.as_str();
                if id == CHECK_NEW_VERSION {
                    if let Some(url) = &releases_url {
                        open_releases_page(app_handle, url);
                    }
                    return;
                }
                let _ = app_handle.emit("menu_action", id);
            });

            // ── Native gamepad bridge (macOS/Linux) ────────────────────
            // WKWebView/WebKitGTK don't expose the standard Gamepad API; a
            // gilrs pump thread emits pad state as Tauri events and
            // src/lib/gamepadBridge.ts polyfills navigator.getGamepads()
            // from them. Windows WebView2 has the native API — nothing
            // compiled there.
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            gamepad::start(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let app = window.app_handle().clone();
                let state = app.state::<memory_commands::MemoryState>();
                // Block until all memory sessions are flushed and closed
                tauri::async_runtime::block_on(async {
                    let mut sessions = state.sessions.lock().await;
                    for (id, mut mgr) in sessions.drain() {
                        // App-quit fallback: a still-open session means the
                        // frontend never finalized — record "left partway"
                        // so returning characters can tease the walkout.
                        // (Participants are unknown here → story store only.)
                        if !mgr.outcome_written() {
                            if let Err(e) =
                                mgr.write_session_outcome(false, None, &[], true, true)
                            {
                                eprintln!(
                                    "[Memory] Failed to write quit outcome for {id}: {e}"
                                );
                            }
                        }
                        if let Err(e) = mgr.end_session() {
                            eprintln!("[Memory] Failed to close session {id} on quit: {e}");
                        }
                    }
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            // Test command
            greet,
            // File system commands
            fs_commands::get_app_paths,
            fs_commands::get_current_settings,
            fs_commands::get_settings_load_error,
            fs_commands::save_settings,
            fs_commands::set_story_model_pref,
            fs_commands::clear_story_model_pref,
            fs_commands::get_models_config,
            fs_commands::list_directories,
            fs_commands::list_files,
            fs_commands::read_text_file,
            fs_commands::write_text_file,
            fs_commands::path_exists,
            breadcrumb_commands::get_last_stop,
            breadcrumb_commands::list_skipped_files,
            breadcrumb_commands::skip_files,
            breadcrumb_commands::unskip_file,
            breadcrumb_commands::crash_breadcrumb_begin,
            breadcrumb_commands::crash_breadcrumb_end,
            fs_commands::open_content_folder,
            fs_commands::pick_user_folder,
            fs_commands::set_user_folder,
            fs_commands::restart_app,
            fs_commands::open_documentation_folder,
            fs_commands::open_authoring_guide,
            fs_commands::open_stories_folder,
            fs_commands::open_logs_folder,
            fs_commands::list_models,
            fs_commands::list_characters,
            fs_commands::list_stories,
            // LLM commands
            llm_commands::get_llm_status,
            llm_commands::load_model,
            llm_commands::get_model_load_status,
            llm_commands::cancel_model_load,
            llm_commands::unload_model,
            llm_commands::chat_completion,
            llm_commands::simple_completion,
            llm_commands::stream_completion,
            llm_commands::cancel_generation,
            llm_commands::check_llm_health,
            llm_commands::get_llm_slots,
            llm_commands::get_llama_build_info,
            llm_commands::check_gpu_driver,
            llm_commands::load_vlm_for_analysis,
            llm_commands::swap_to_text_llm,
            llm_commands::ensure_dialogue_slots,
            llm_commands::story_engine_preload_target,
            llm_commands::warm_dialogue_slot,
            llm_commands::estimate_character_slot_vram,
            llm_commands::get_context_pressure,
            llm_commands::get_engine_history,
            llm_commands::clear_engine_history,
            llm_commands::export_engine_history,
            llm_commands::dev_emit_engine_error,
            // Save slots
            save_commands::save_snapshot,
            save_commands::list_saves,
            save_commands::get_story_progress,
            save_commands::load_snapshot,
            save_commands::delete_save,
            // Engine recovery (mid-story model scale-down)
            llm_commands::recover_engine_with_model,
            llm_commands::record_story_completion,
            analysis_commands::list_local_chat_models_cmd,
            analysis_commands::browse_chat_models,
            analysis_commands::download_chat_model_selection,
            // Module commands
            module_commands::get_characters,
            module_commands::get_story_characters,
            module_commands::get_character,
            character_library_commands::promote_story_character,
            character_library_commands::reset_character_data,
            character_library_commands::delete_library_character,
            character_library_commands::ensure_story_cast,
            module_commands::get_stories,
            module_commands::get_story,
            module_commands::validate_character,
            module_commands::validate_story,
            module_commands::check_compatibility,
            module_commands::refresh_modules,
            // Character state commands
            module_commands::get_character_state,
            module_commands::save_character_state,
            module_commands::update_character_relationship,
            module_commands::add_character_memory,
            module_commands::set_character_fact,
            module_commands::record_character_interaction,
            module_commands::get_character_state_context,
            module_commands::update_character_stat,
            // Story stats commands (Phase A)
            story_stats_commands::story_stat_load_all,
            story_stats_commands::story_stat_set,
            story_stats_commands::story_stat_set_text,
            story_stats_commands::story_stat_increment,
            story_stats_commands::story_stat_unlock,
            story_stats_commands::story_stat_has,
            story_stats_commands::story_stat_session_start,
            story_stats_commands::story_stat_record_death,
            story_stats_commands::story_stat_record_completion,
            story_stats_commands::story_stat_reset,
            // Prompt commands
            prompt_commands::build_character_prompt,
            // Memory commands
            memory_commands::open_memory_session,
            memory_commands::close_memory_session,
            memory_commands::flush_memory_session,
            memory_commands::finalize_memory_session,
            memory_commands::store_memory_event,
            memory_commands::get_salient_frames,
            memory_commands::expand_salient_moments,
            memory_commands::set_memory_horizon,
            memory_commands::list_story_memories,
            memory_commands::clear_story_memory,
            memory_commands::store_dialogue,
            memory_commands::set_memory_fact,
            memory_commands::get_memory_fact,
            memory_commands::get_memory_facts_for_entity,
            memory_commands::get_memory_relationship,
            memory_commands::get_memory_timeline,
            memory_commands::get_character_recall,
            memory_commands::recall_moments,
            memory_commands::index_memory_backlog,
            memory_commands::generate_search_terms,
            memory_commands::compact_memories,
            memory_commands::warm_compaction_slot,
            memory_commands::embed_rank,
            // Analysis commands (CLIP + VLM media pipeline)
            analysis_commands::load_clip_model,
            analysis_commands::get_clip_status,
            analysis_commands::build_media_index,
            analysis_commands::search_media,
            analysis_commands::index_single_folder,
            analysis_commands::cancel_media_index,
            // Debug builds only (refuses in release): Media Search Tester hybrid A/B.
            analysis_commands::debug_prepare_hybrid_index,
            analysis_commands::debug_label_pool,
            analysis_commands::debug_read_search_labels,
            analysis_commands::debug_write_search_labels,
            analysis_commands::scan_missing_sidecars,
            analysis_commands::read_media_descriptions,
            analysis_commands::start_analysis,
            analysis_commands::get_analysis_progress,
            analysis_commands::cancel_analysis,
            analysis_commands::list_analysis_models,
            // VLM comparison tool
            analysis_commands::list_vlm_model_pairs,
            analysis_commands::run_vlm_comparison_batch,
            // Model download commands
            analysis_commands::download_model,
            analysis_commands::get_interrupted_download,
            analysis_commands::resume_interrupted_download,
            analysis_commands::preflight_story_model,
            analysis_commands::story_model_request,
            analysis_commands::download_story_llm_model,
            analysis_commands::download_all_required,
            analysis_commands::cancel_download,
            analysis_commands::list_model_status,
            analysis_commands::delete_model_file,
            // Model choice, written to models.yml
            analysis_commands::set_vlm_model,
            analysis_commands::set_chat_model_repo,
            analysis_commands::browse_vlm_models,
            analysis_commands::browse_vlm_tiers,
            analysis_commands::list_vlm_chat_candidates,
            analysis_commands::get_model_upgrade_status,
            analysis_commands::keep_current_vlm_model,
            analysis_commands::remove_retired_models,
            // Media commands (FFmpeg frame extraction + probe)
            media_commands::probe_media,
            media_commands::extract_video_frame,
            media_commands::extract_video_frames,
            // On-device dictation (macOS 26+; reports unavailable elsewhere)
            speech_commands::speech_probe,
            speech_commands::speech_prepare,
            speech_commands::speech_start,
            speech_commands::speech_stop,
            speech_commands::speech_shutdown,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                cleanup_llm_server(app_handle);
                tokio::task::block_in_place(|| {
                    tauri::async_runtime::block_on(async {
                        // Kill the dictation sidecar too — it owns the
                        // microphone, so it must never outlive the app.
                        speech_commands::cleanup_speech(app_handle).await;
                    })
                });
            }
        });
}

#[cfg(test)]
mod tests {
    use super::releases_page_url;

    #[test]
    fn releases_page_comes_from_the_build_repository() {
        assert_eq!(
            releases_page_url(Some("someone/some-app")).as_deref(),
            Some("https://github.com/someone/some-app/releases")
        );
    }

    #[test]
    fn a_build_without_a_repository_has_no_releases_page() {
        for repository in [None, Some(""), Some("name-only"), Some("/x"), Some("x/"), Some("a/b/c")] {
            assert_eq!(releases_page_url(repository), None, "{repository:?}");
        }
    }
}
