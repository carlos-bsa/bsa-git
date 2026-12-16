//! ForgeGIT: a git history graph viewer. The Rust side reads repositories with gix and
//! changes them with the user's own git; the frontend calls it through [`commands`].

// A window app has no console to print to: what it says goes in the window or the activity
// log. A print left in from debugging fails the checks (they deny clippy's warnings).
#![warn(clippy::print_stdout, clippy::print_stderr, clippy::dbg_macro)]

pub mod accounts;
pub mod actions;
pub mod ai;
mod app_icon;
pub mod apps;
pub mod avatars;
#[cfg(test)]
mod bindings;
pub mod bitbucket;
pub mod ci;
pub mod ci_log;
pub mod codeowners;
pub mod commands;
mod conditional;
pub mod diagnostics;
pub mod error;
pub mod forgejo;
pub mod forks;
pub mod git;
pub mod github;
pub mod gitlab;
pub mod graph;
pub mod host;
pub mod issues;
pub mod links;
pub mod locks;
pub mod mcp;
pub mod open_folder;
pub mod problems;
pub mod repo;
pub mod repo_account;
pub mod requests;
pub mod reviews;
pub mod settings_repo;
pub mod since;
mod spelling;
pub mod textures;
pub mod unreal;
pub mod updates;
pub mod watch;
mod window_place;
pub mod wsl_agent;

use tauri::Emitter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The PATH for git and what it runs is worked out while the window opens: on a Mac it
    // asks the login shell, which can take a moment (see `host`).
    std::thread::spawn(|| {
        let _ = host::search_path();
    });
    // A folder it was started with (Explorer's Open in ForgeGIT), for the window to open.
    open_folder::note_start();
    // One ForgeGIT at a time: started again while running (with a folder from Explorer, say),
    // the new copy hands its folders to the running one and quits. It's the first plugin, so
    // the new copy does nothing else first.
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            open_folder::another_start(app, args);
        }));
    // On macOS, WebKit's web content process can stop (out of memory, or a crash in WebKit),
    // which empties the window. Like Tauri does by default, it's loaded again, and also noted
    // in the problems log, said once it's back, and left alone if it keeps happening.
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        if problems::web_content_stopped()
            && let Err(error) = webview.reload()
        {
            problems::note(&format!("couldn't load the window again: {error}"));
        }
    });
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(window_place::plugin())
        .manage(updates::Pending::default())
        .manage(watch::Watching::default())
        .setup(|app| {
            // The window goes back where it was (its display, place and size), and shows.
            window_place::restore(app.handle());
            let handle = app.handle().clone();
            git::on_activity(move |entry| {
                let _ = handle.emit("activity", entry);
            });
            app_icon::restore(app.handle());
            // ForgeGIT's helper for repositories inside WSL ships as a resource (Windows only).
            if let Ok(agent) = tauri::Manager::path(app)
                .resolve("forgegit-agent", tauri::path::BaseDirectory::Resource)
            {
                wsl_agent::set_bundled(agent);
            }
            spelling::turn_on(app.handle());
            // Bitbucket's browser sign-ins have access tokens that last two hours.
            bitbucket::oauth::keep_fresh();
            // The version it was built as (a release's, not Cargo.toml's), for the log and
            // Diagnostics.
            diagnostics::set_app_version(app.package_info().version.to_string());
            // What goes wrong in the window is kept in a small log in the app's log folder.
            if let Ok(folder) = tauri::Manager::path(app).app_log_dir() {
                problems::keep_in(folder);
                // Crash reports from before this start (the window going blank last time).
                std::thread::spawn(problems::save_crash_reports);
            }
            // Authors' pictures are kept between sessions, to show at once.
            if let Ok(folder) = tauri::Manager::path(app).app_cache_dir() {
                avatars::keep_in(folder.join("avatars"));
            }
            Ok(())
        })
        .invoke_handler(commands::handler())
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|app, event| {
            // A downloaded update that wasn't restarted for is installed as ForgeGIT quits.
            if let tauri::RunEvent::Exit = event {
                updates::install_on_quit(app);
            }
        }),
        // Nothing to show a window with: say why on the console, as the process ends.
        #[allow(clippy::print_stderr)]
        Err(error) => eprintln!("ForgeGIT couldn't start: {error}"),
    }
}
