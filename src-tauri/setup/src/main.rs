//! ForgeGIT's setup for Windows: a small window in the app's own style, around the NSIS
//! installers Tauri builds for the app. It shows the terms, then installs ForgeGIT just for
//! you (no administrator needed) or, from Custom install, for everyone on the PC (Windows asks
//! for an administrator), in the folder chosen. The installers run silently (`/S`), so what
//! they do stays theirs: the uninstall entry, the folder remembered. They're run with `/NS`,
//! as the desktop shortcut is the setup's to offer; the Start menu shortcut, which `/NS`
//! skips, is made by ForgeGIT's addition to them (`windows/hooks.nsh`).
//!
//! It's also what the automatic updates download and run (Tauri's updater starts it with
//! `/UPDATE`). It updates the ForgeGIT that started it, showing its own window when ForgeGIT
//! is restarted for the update, and nothing when the update is installed as ForgeGIT quits.
//!
//! Started with `/S`, it installs without a window (`/ALLUSERS` for everyone, from an
//! administrator's prompt), for IT departments' tools. Without WebView2 (which only very old
//! Windows 10 lacks), it runs the installer with its own pages.
//!
//! The same program, built without the installers, is ForgeGIT's uninstall window: it's
//! installed beside the app as `forgegit-uninstall.exe`, and the uninstall entry points to
//! it (see `windows/hooks.nsh`). It runs the installer's own `uninstall.exe` silently, and
//! can remove your settings too.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod record;

use serde::Serialize;
use tauri::{
    AppHandle, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

/// The window's size, in logical pixels.
const SIZE: (f64, f64) = (720.0, 480.0);

/// ForgeGIT's identifier: its settings and the window's data are in folders by this name.
const APP_ID: &str = "com.blacksmithagency.forgegit";

/// The version being installed (the release build sets it).
const VERSION: &str = match option_env!("FORGEGIT_VERSION") {
    Some(version) => version,
    None => "dev",
};

/// Tauri's installer for the app, installing just for you (see build.rs).
#[cfg(has_installer)]
const JUST_ME: &[u8] = include_bytes!(env!("FORGEGIT_INSTALLER"));
#[cfg(not(has_installer))]
const JUST_ME: &[u8] = &[];

/// The same, installing for everyone on the PC.
#[cfg(has_installer_all)]
const EVERYONE: &[u8] = include_bytes!(env!("FORGEGIT_INSTALLER_ALL"));
#[cfg(not(has_installer_all))]
const EVERYONE: &[u8] = &[];

/// How the setup was started: its command line, sorted out.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Launch {
    /// The updater started it (`/UPDATE`).
    update: bool,
    /// ForgeGIT opens again afterwards (`/R`: the person restarted for the update).
    restart: bool,
    /// No window (`/S`).
    silent: bool,
    /// For everyone on the PC (`/ALLUSERS`).
    everyone: bool,
    /// The folder of the ForgeGIT being updated (`/INSTALLED=…`, which ForgeGIT adds).
    installed: Option<String>,
    /// What goes on to the installer as it came: `/UPDATE`, `/R`, `/ARGS …`, `/NS`, `/D=…`.
    pass_on: Vec<String>,
    /// The uninstall window, for the ForgeGIT in this folder (`/UNINSTALL=…`).
    uninstall: Option<String>,
}

fn parse(args: impl IntoIterator<Item = String>) -> Launch {
    let mut launch = Launch::default();
    for arg in args {
        let upper = arg.to_ascii_uppercase();
        match upper.as_str() {
            // Passive or silent, the installer runs silently: the setup shows its own window.
            "/P" => continue,
            "/S" => {
                launch.silent = true;
                continue;
            }
            "/ALLUSERS" => {
                launch.everyone = true;
                continue;
            }
            "/UPDATE" => launch.update = true,
            "/R" => launch.restart = true,
            _ => {}
        }
        if upper.starts_with("/INSTALLED=") {
            launch.installed = Some(arg["/INSTALLED=".len()..].trim_matches('"').to_string());
            continue;
        }
        if upper.starts_with("/UNINSTALL=") {
            launch.uninstall = Some(arg["/UNINSTALL=".len()..].trim_matches('"').to_string());
            continue;
        }
        launch.pass_on.push(arg);
    }
    launch
}

/// The installer's arguments: silently, then what came for it, with `/D=` last (NSIS reads
/// it only there).
fn installer_args(pass_on: &[String]) -> Vec<String> {
    let (folder, others): (Vec<&String>, Vec<&String>) = pass_on
        .iter()
        .partition(|arg| arg.to_ascii_uppercase().starts_with("/D="));
    std::iter::once("/S".to_string())
        .chain(others.into_iter().cloned())
        .chain(folder.into_iter().last().cloned())
        .collect()
}

/// The installer's arguments for an update: what came for it, and the folder of the ForgeGIT
/// being updated, unless a folder came. Without one, the installer would look for its folder
/// under the publisher's name in the registry (`Software\<publisher>\ForgeGIT`), which isn't
/// there when the publisher's name changes (it was `github` until 0.19), and install into the
/// default folder instead of where ForgeGIT is.
fn update_args(pass_on: &[String], installed: Option<&Installed>) -> Vec<String> {
    let mut args = pass_on.to_vec();
    if let Some(install) = installed
        && !args
            .iter()
            .any(|arg| arg.to_ascii_uppercase().starts_with("/D="))
    {
        args.push(format!("/D={}", install.folder));
    }
    installer_args(&args)
}

/// A ForgeGIT that's installed, and for whom.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Installed {
    folder: String,
    version: Option<String>,
    everyone: bool,
}

/// Same folder, written either way.
fn same_folder(a: &str, b: &str) -> bool {
    let clean = |path: &str| path.trim().trim_end_matches(['\\', '/']).to_lowercase();
    clean(a) == clean(b)
}

/// Which installed ForgeGIT an update is for: the one in the folder ForgeGIT gave, or the
/// one installed just for you, or the one for everyone.
fn target(installs: &[Installed], folder: Option<&str>) -> Option<Installed> {
    folder
        .and_then(|folder| {
            installs
                .iter()
                .find(|install| same_folder(&install.folder, folder))
        })
        .or_else(|| installs.first())
        .cloned()
}

/// What the window starts from.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    version: &'static str,
    /// Where it installs just for you, and for everyone, unless another folder is chosen.
    just_me_folder: String,
    everyone_folder: String,
    /// The setup can install for everyone too.
    can_install_for_everyone: bool,
    /// ForgeGIT is installed already: it's updated where it is.
    installed: Option<Installed>,
    /// Started by the updater, with a window (ForgeGIT is restarted for the update).
    update: bool,
    /// The uninstall window.
    uninstall: bool,
    /// How big the installer is, to pace the progress bar.
    size: usize,
}

/// Whether ForgeGIT can be installed in a folder.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FolderCheck {
    ok: bool,
    /// "admin" when only an administrator can write there, or what else is wrong.
    problem: Option<String>,
}

#[tauri::command]
fn info(launch: State<Launch>) -> Info {
    let installs = platform::installs();
    let installed = if launch.update {
        target(&installs, launch.installed.as_deref())
    } else if let Some(folder) = &launch.uninstall {
        target(&installs, Some(folder))
    } else {
        installs.first().cloned()
    };
    Info {
        version: VERSION,
        just_me_folder: platform::default_folder(false),
        everyone_folder: platform::default_folder(true),
        can_install_for_everyone: !EVERYONE.is_empty(),
        size: if installed.as_ref().is_some_and(|i| i.everyone) {
            EVERYONE.len()
        } else {
            JUST_ME.len()
        },
        installed,
        update: launch.update,
        uninstall: launch.uninstall.is_some(),
    }
}

/// ForgeGIT can go in `folder`: for everyone, the folder is on a drive that's there (an
/// administrator writes it); just for you, the nearest folder of it that exists takes a new
/// file. Nothing is left behind (no folder is made just to check).
#[tauri::command]
fn check_folder(folder: String, everyone: bool) -> FolderCheck {
    let mut existing = std::path::PathBuf::from(&folder);
    while !existing.is_dir() {
        if !existing.pop() {
            return FolderCheck {
                ok: false,
                problem: Some("That folder isn't on a drive this PC can reach.".into()),
            };
        }
    }
    if everyone {
        return FolderCheck {
            ok: true,
            problem: None,
        };
    }
    let probe = existing.join(format!(".forgegit-setup-{}", std::process::id()));
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            FolderCheck {
                ok: true,
                problem: None,
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => FolderCheck {
            ok: false,
            problem: Some("admin".into()),
        },
        Err(e) => FolderCheck {
            ok: false,
            problem: Some(format!("ForgeGIT can't be installed there ({e}).")),
        },
    }
}

/// Windows' folder picker. A folder that isn't called ForgeGIT gets one inside it, as
/// installers do, so ForgeGIT's files don't mix with others.
#[tauri::command]
async fn choose_folder(app: AppHandle, current: String) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let start = std::path::PathBuf::from(&current);
    let start = start.parent().unwrap_or(&start).to_path_buf();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose where to install ForgeGIT")
            .set_directory(start)
            .blocking_pick_folder()
    })
    .await
    .ok()??;
    let folder = picked.into_path().ok()?;
    let named = folder
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("ForgeGIT"));
    Some(
        if named {
            folder
        } else {
            folder.join("ForgeGIT")
        }
        .display()
        .to_string(),
    )
}

/// ForgeGIT is open (installing would have to close it).
#[tauri::command]
fn running() -> bool {
    platform::running()
}

/// Install into `folder`, just for you or for everyone.
#[tauri::command]
async fn install(folder: String, everyone: bool) -> Result<(), String> {
    if (if everyone { EVERYONE } else { JUST_ME }).is_empty() {
        return Err("This setup was built without ForgeGIT inside it.".into());
    }
    let args = installer_args(&["/NS".to_string(), format!("/D={folder}")]);
    tauri::async_runtime::spawn_blocking(move || platform::run_installer(everyone, &args, true))
        .await
        .map_err(|e| e.to_string())?
}

/// Started by the updater: update the ForgeGIT it's for, and close (the installer opens
/// ForgeGIT again).
#[tauri::command]
async fn update(app: AppHandle, launch: State<'_, Launch>) -> Result<(), String> {
    let launch = launch.inner().clone();
    let start = std::time::Instant::now();
    // Where the window is as the update starts (its page has loaded by now), and whether
    // it can be seen.
    match app.get_webview_window("setup") {
        Some(window) => record::note(&format!(
            "updating, the window at {}, {}, {}",
            window
                .outer_position()
                .map_or("an unknown place".into(), |place| format!(
                    "({}, {})",
                    place.x, place.y
                )),
            if window.is_visible().unwrap_or(false) {
                "shown"
            } else {
                "hidden"
            },
            if window.is_focused().unwrap_or(false) {
                "in front"
            } else {
                "not in front"
            },
        )),
        None => record::note("updating, without its window"),
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let install = target(&platform::installs(), launch.installed.as_deref());
        let everyone = install.as_ref().is_some_and(|install| install.everyone);
        platform::run_installer(
            everyone,
            &update_args(&launch.pass_on, install.as_ref()),
            true,
        )
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|result| result);
    match &result {
        Ok(()) => record::note(&format!("updated in {:.1}s", start.elapsed().as_secs_f64())),
        Err(error) => record::note(&format!(
            "couldn't update after {:.1}s: {error}",
            start.elapsed().as_secs_f64()
        )),
    }
    result?;
    app.exit(0);
    Ok(())
}

/// Uninstall the ForgeGIT this window is for, and its settings too with `remove_settings`.
#[tauri::command]
async fn uninstall(launch: State<'_, Launch>, remove_settings: bool) -> Result<(), String> {
    let folder = launch
        .uninstall
        .clone()
        .ok_or("This isn't the uninstall window.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let installed = target(&platform::installs(), Some(&folder));
        let everyone = installed.as_ref().is_some_and(|install| install.everyone);
        platform::uninstall(&folder, everyone)?;
        if remove_settings {
            platform::remove_settings();
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Start ForgeGIT from `folder`, adding a desktop shortcut first if asked.
#[tauri::command]
fn open(folder: String, shortcut: bool) -> Result<(), String> {
    if shortcut {
        // A shortcut that couldn't be made isn't worth stopping for.
        let _ = platform::desktop_shortcut(&folder);
    }
    platform::open(&folder)
}

/// Add a desktop shortcut without opening ForgeGIT (closing the window instead).
#[tauri::command]
fn add_shortcut(folder: String) -> Result<(), String> {
    platform::desktop_shortcut(&folder)
}

/// Install or update without a window; the installer's exit code.
fn without_window(launch: &Launch) -> i32 {
    let install = if launch.update {
        target(&platform::installs(), launch.installed.as_deref())
    } else {
        None
    };
    let everyone = if launch.update {
        let everyone = install.as_ref().is_some_and(|install| install.everyone);
        // An update installed as ForgeGIT quits doesn't ask for an administrator: it waits
        // for Restart to update instead.
        if everyone && !launch.restart {
            return 0;
        }
        everyone
    } else {
        launch.everyone
    };
    // Updates for everyone ask for an administrator; IT tools (`/S /ALLUSERS`) run as one.
    let elevate = launch.update && everyone;
    let args = if launch.update {
        update_args(&launch.pass_on, install.as_ref())
    } else {
        installer_args(&launch.pass_on)
    };
    match platform::run_installer(everyone, &args, elevate) {
        Ok(()) => {
            record::note("installed, without a window");
            0
        }
        Err(error) => {
            record::note(&format!("couldn't install, without a window: {error}"));
            eprintln!("{error}");
            1
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if platform::is_uninstaller() {
        let from_temporary_copy = args
            .iter()
            .any(|arg| arg.to_ascii_uppercase().starts_with("/UNINSTALL="));
        if !from_temporary_copy {
            // Started with the uninstaller's own flags (Tauri's installer does, before
            // reinstalling): hand over to it, without a window.
            if !args.is_empty() {
                std::process::exit(platform::run_uninstaller_as_asked(&args));
            }
            // Started from ForgeGIT's folder: run from a copy elsewhere, so the folder
            // (this program with it) can go.
            platform::run_from_temporary_copy();
            return;
        }
    }
    let started = args.join(" ");
    let launch = parse(args);
    let uninstalling = launch.uninstall.is_some();
    let windowless = launch.silent || (launch.update && !launch.restart);
    record::note(&format!(
        "started ({}{}) with: {started}",
        if launch.update {
            "update"
        } else if uninstalling {
            "uninstall"
        } else {
            "install"
        },
        if windowless { ", without a window" } else { "" },
    ));
    if windowless || !platform::can_show_window() {
        if windowless || launch.update {
            std::process::exit(without_window(&launch));
        }
        platform::run_installer_with_its_pages();
        return;
    }
    let built = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(launch)
        .invoke_handler(tauri::generate_handler![
            info,
            check_folder,
            choose_folder,
            running,
            install,
            update,
            uninstall,
            open,
            add_shortcut
        ])
        .setup(|app| {
            let launch = app.state::<Launch>();
            let title = if launch.uninstall.is_some() {
                "Uninstall ForgeGIT"
            } else if launch.update {
                "Updating ForgeGIT"
            } else {
                "Install ForgeGIT"
            };
            let window =
                WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into()))
                    .title(title)
                    .inner_size(SIZE.0, SIZE.1)
                    .resizable(false)
                    .maximizable(false)
                    .decorations(false)
                    .shadow(true)
                    .center()
                    .theme(Some(tauri::Theme::Dark))
                    .background_color(tauri::window::Color(22, 23, 24, 255))
                    // The window's browser data goes to a temporary folder, not next to the app's.
                    .data_directory(std::env::temp_dir().join("forgegit-setup"))
                    // Shown once it's in place, so it isn't seen moving.
                    .visible(false)
                    // An update's window is only there for the few seconds the update takes,
                    // and it starts as ForgeGIT closes, when Windows may leave a program
                    // started in the background behind the window in front: it stays on top.
                    .always_on_top(launch.update)
                    .build()?;
            // An update opens on the display ForgeGIT's window was on, not the main one.
            if launch.update {
                match app_window_middle(app.handle()) {
                    Some(point) => match center_on_display(&window, point) {
                        Ok(Some(place)) => record::note(&format!("ForgeGIT was at {point:?}: the window goes to {place:?}")),
                        Ok(None) => record::note(&format!("ForgeGIT was at {point:?}, on no display there is now: the window stays in the middle of the main one")),
                        Err(error) => record::note(&format!("couldn't place the window: {error}")),
                    },
                    None => record::note("where ForgeGIT was isn't saved: the window stays in the middle of the main one"),
                }
            }
            window.show()?;
            if launch.update {
                let _ = window.set_focus();
            }
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(error) = built {
        record::note(&format!("couldn't start: {error}"));
        eprintln!("ForgeGIT's setup couldn't start: {error}");
    }
    // The uninstall window ran from a temporary copy of itself: it goes too.
    if uninstalling {
        platform::delete_self_later();
    }
}

/// The middle of ForgeGIT's window, in physical pixels, from where it saves its place
/// (tauri-plugin-window-state, in its settings folder). ForgeGIT saves it just before an
/// update installs.
fn app_window_middle(app: &AppHandle) -> Option<(i32, i32)> {
    let file = app
        .path()
        .config_dir()
        .ok()?
        .join(APP_ID)
        .join(".window-state.json");
    let saved: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
    let main = saved.get("main")?;
    let number = |key: &str| main.get(key).and_then(serde_json::Value::as_i64);
    let x = number("x")? + number("width")? / 2;
    let y = number("y")? + number("height")? / 2;
    Some((i32::try_from(x).ok()?, i32::try_from(y).ok()?))
}

/// Put the window in the middle of the display ForgeGIT's window was on: where it went, or
/// None when no display has that point now.
fn center_on_display(
    window: &WebviewWindow,
    point: (i32, i32),
) -> tauri::Result<Option<(i32, i32)>> {
    let displays: Vec<Display> = window
        .available_monitors()?
        .iter()
        .map(|display| Display {
            x: display.position().x,
            y: display.position().y,
            width: display.size().width,
            height: display.size().height,
            scale: display.scale_factor(),
        })
        .collect();
    let place = middle_of_display(&displays, point);
    if let Some((x, y)) = place {
        window.set_position(PhysicalPosition::new(x, y))?;
    }
    Ok(place)
}

/// A display: its place and size in physical pixels, and its scale.
#[derive(Debug, Clone, Copy)]
struct Display {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
}

/// Where the window goes to be in the middle of the display that has `point` on it, or
/// None when no display has it (the one it was on isn't connected now). The window's size
/// there is its size in logical pixels (`SIZE`) at that display's scale, which it takes on
/// as it moves there; a hidden window's own measurements aren't reliable everywhere.
fn middle_of_display(displays: &[Display], (x, y): (i32, i32)) -> Option<(i32, i32)> {
    let display = displays.iter().find(|display| {
        i64::from(x) >= i64::from(display.x)
            && i64::from(y) >= i64::from(display.y)
            && i64::from(x) < i64::from(display.x) + i64::from(display.width)
            && i64::from(y) < i64::from(display.y) + i64::from(display.height)
    })?;
    let middle = |start: i32, space: u32, length: f64| {
        start
            + ((f64::from(space) - length * display.scale) / 2.0)
                .max(0.0)
                .round() as i32
    };
    Some((
        middle(display.x, display.width, SIZE.0),
        middle(display.y, display.height, SIZE.1),
    ))
}

#[cfg(windows)]
mod platform {
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use super::{EVERYONE, Installed, JUST_ME, VERSION};

    /// Don't flash a console window.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    /// ForgeGIT keeps running after the setup closes.
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    /// Where the installers record the installed app (their `UNINSTKEY`), in the current
    /// user's registry or the PC's.
    const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\ForgeGIT";
    /// What the elevated installer's exit code is when the person said no to Windows.
    const CANCELLED: i32 = 1223;

    pub fn can_show_window() -> bool {
        tauri::webview_version().is_ok()
    }

    pub fn default_folder(everyone: bool) -> String {
        let base = if everyone {
            std::env::var_os("ProgramW6432").or_else(|| std::env::var_os("ProgramFiles"))
        } else {
            std::env::var_os("LOCALAPPDATA")
        };
        base.map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("ForgeGIT")
            .display()
            .to_string()
    }

    /// ForgeGIT as installed just for you, then for everyone.
    pub fn installs() -> Vec<Installed> {
        [
            (windows_registry::CURRENT_USER, false),
            (windows_registry::LOCAL_MACHINE, true),
        ]
        .into_iter()
        .filter_map(|(root, everyone)| {
            let key = root.open(UNINSTALL_KEY).ok()?;
            let folder = key.get_string("InstallLocation").ok()?;
            let folder = folder.trim().trim_matches('"').to_string();
            (!folder.is_empty()).then(|| Installed {
                folder,
                version: key.get_string("DisplayVersion").ok(),
                everyone,
            })
        })
        .collect()
    }

    pub fn running() -> bool {
        Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq forgegit.exe", "/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .is_ok_and(|output| {
                String::from_utf8_lossy(&output.stdout)
                    .to_ascii_lowercase()
                    .contains("\"forgegit.exe\"")
            })
    }

    /// The installer, written where it can run from.
    fn installer_file(everyone: bool) -> Result<PathBuf, String> {
        let (bytes, kind) = if everyone {
            (EVERYONE, "everyone")
        } else {
            (JUST_ME, "user")
        };
        if bytes.is_empty() {
            return Err("This setup was built without ForgeGIT inside it.".into());
        }
        let path = std::env::temp_dir().join(format!("ForgeGIT-{VERSION}-{kind}-installer.exe"));
        std::fs::write(&path, bytes)
            .map_err(|e| format!("Couldn't unpack the installer ({e})."))?;
        Ok(path)
    }

    /// Run an installer with `args` and wait for it. For everyone, with `elevate`, Windows
    /// asks for an administrator first.
    pub fn run_installer(everyone: bool, args: &[String], elevate: bool) -> Result<(), String> {
        let installer = installer_file(everyone)?;
        let code = if everyone && elevate {
            elevated(&installer, args)
        } else {
            let mut command = Command::new(&installer);
            for arg in args {
                // NSIS reads `/D=` without quotes, even with spaces.
                if arg.to_ascii_uppercase().starts_with("/D=") {
                    command.raw_arg(arg);
                } else {
                    command.arg(arg);
                }
            }
            command
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("Couldn't start the installer ({e})."))
                .map(|status| status.code().unwrap_or(-1))
        };
        let _ = std::fs::remove_file(&installer);
        match code? {
            0 => Ok(()),
            CANCELLED => Err(
                "Windows didn't get an administrator's permission, so nothing was changed.".into(),
            ),
            1 => Err("The installer stopped before finishing. Is ForgeGIT still open?".into()),
            code => Err(format!(
                "The installer stopped with an error (code {code})."
            )),
        }
    }

    /// The installer started through Windows' "Run as administrator" (PowerShell's
    /// Start-Process -Verb RunAs), which shows the permission prompt; its exit code.
    fn elevated(installer: &Path, args: &[String]) -> Result<i32, String> {
        let quote = |text: &str| format!("'{}'", text.replace('\'', "''"));
        let list = args
            .iter()
            .map(|arg| quote(arg))
            .collect::<Vec<_>>()
            .join(",");
        let script = format!(
            "try {{ $p = Start-Process -FilePath {} -ArgumentList {} -Verb RunAs -PassThru -ErrorAction Stop; $p.WaitForExit(); exit $p.ExitCode }} catch {{ exit {} }}",
            quote(&installer.display().to_string()),
            list,
            CANCELLED
        );
        Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &script,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("Couldn't ask Windows for an administrator ({e})."))
            .map(|status| status.code().unwrap_or(-1))
    }

    fn app(folder: &str) -> PathBuf {
        Path::new(folder).join("forgegit.exe")
    }

    pub fn open(folder: &str) -> Result<(), String> {
        Command::new(app(folder))
            .current_dir(folder)
            .creation_flags(DETACHED_PROCESS)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Couldn't open ForgeGIT ({e})."))
    }

    /// A shortcut on the desktop, made by Windows' own shell object (through PowerShell),
    /// on whichever folder the desktop really is (OneDrive moves it, for example).
    pub fn desktop_shortcut(folder: &str) -> Result<(), String> {
        let quote = |text: &str| format!("'{}'", text.replace('\'', "''"));
        let target = app(folder).display().to_string();
        let script = format!(
            "$desktop = [Environment]::GetFolderPath('Desktop'); \
             $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop 'ForgeGIT.lnk')); \
             $link.TargetPath = {}; $link.WorkingDirectory = {}; $link.Save()",
            quote(&target),
            quote(folder)
        );
        let status = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &script,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("Couldn't add the shortcut ({e})."))?;
        if status.success() {
            Ok(())
        } else {
            Err("Couldn't add the shortcut.".into())
        }
    }

    pub fn run_installer_with_its_pages() {
        if let Ok(installer) = installer_file(false) {
            let _ = Command::new(installer).spawn();
        }
    }

    /// This is the uninstall window: installed beside ForgeGIT as `forgegit-uninstall.exe`.
    pub fn is_uninstaller() -> bool {
        std::env::current_exe()
            .ok()
            .and_then(|exe| {
                exe.file_name()
                    .map(|name| name.to_string_lossy().to_ascii_lowercase())
            })
            .is_some_and(|name| name.contains("uninstall"))
    }

    /// Run the uninstall window from a copy in the temporary folder, for ForgeGIT's folder.
    pub fn run_from_temporary_copy() {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let Some(folder) = exe.parent().map(|folder| folder.display().to_string()) else {
            return;
        };
        let copy =
            std::env::temp_dir().join(format!("forgegit-uninstall-{}.exe", std::process::id()));
        if std::fs::copy(&exe, &copy).is_ok() {
            let _ = Command::new(&copy)
                .arg(format!("/UNINSTALL={folder}"))
                .spawn();
        }
    }

    /// Started with the uninstaller's flags: run `uninstall.exe` beside this program with
    /// them, and wait; its exit code.
    pub fn run_uninstaller_as_asked(args: &[String]) -> i32 {
        let Some(uninstaller) = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|folder| folder.join("uninstall.exe")))
        else {
            return 2;
        };
        let mut command = Command::new(uninstaller);
        for arg in args {
            // NSIS reads `_?=` without quotes, even with spaces.
            if arg.starts_with("_?=") {
                command.raw_arg(arg);
            } else {
                command.arg(arg);
            }
        }
        command
            .status()
            .ok()
            .and_then(|status| status.code())
            .unwrap_or(2)
    }

    /// Run ForgeGIT's uninstaller silently (through Windows' administrator prompt, for an
    /// install for everyone), and wait until it's done: it carries on from a copy of itself,
    /// so its uninstall entry going is the sign.
    pub fn uninstall(folder: &str, everyone: bool) -> Result<(), String> {
        let uninstaller = Path::new(folder).join("uninstall.exe");
        if !uninstaller.is_file() {
            return Err("ForgeGIT's uninstaller isn't in its folder any more.".into());
        }
        let code = if everyone {
            elevated(&uninstaller, &["/S".to_string()])?
        } else {
            Command::new(&uninstaller)
                .arg("/S")
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("Couldn't start the uninstaller ({e})."))?
                .code()
                .unwrap_or(-1)
        };
        match code {
            0 => {}
            CANCELLED => {
                return Err(
                    "Windows didn't get an administrator's permission, so nothing was changed."
                        .into(),
                );
            }
            code => {
                return Err(format!(
                    "The uninstaller stopped with an error (code {code})."
                ));
            }
        }
        let gone = || {
            !installs()
                .iter()
                .any(|install| super::same_folder(&install.folder, folder))
        };
        for _ in 0..600 {
            if gone() {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        Err("The uninstaller hasn't finished. Is ForgeGIT still open?".into())
    }

    /// Your settings and the window's data (as the uninstaller's own "Delete the application
    /// data" does), for the person running this.
    pub fn remove_settings() {
        for variable in ["APPDATA", "LOCALAPPDATA"] {
            if let Some(base) = std::env::var_os(variable) {
                let _ = std::fs::remove_dir_all(PathBuf::from(base).join(super::APP_ID));
            }
        }
    }

    /// Delete this program (a temporary copy) once it has closed.
    pub fn delete_self_later() {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        if !exe.starts_with(std::env::temp_dir()) {
            return;
        }
        let _ = Command::new("cmd")
            .args([
                "/C",
                "ping",
                "-n",
                "3",
                "127.0.0.1",
                ">NUL",
                "&",
                "del",
                "/F",
                "/Q",
            ])
            .arg(&exe)
            .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
            .spawn();
    }
}

/// Elsewhere there's nothing to install: enough to work on the window.
#[cfg(not(windows))]
mod platform {
    use super::Installed;

    const ONLY_WINDOWS: &str = "ForgeGIT's setup only installs on Windows.";

    pub fn can_show_window() -> bool {
        true
    }

    pub fn default_folder(everyone: bool) -> String {
        std::env::temp_dir()
            .join(if everyone { "everyone" } else { "you" })
            .join("ForgeGIT")
            .display()
            .to_string()
    }

    pub fn installs() -> Vec<Installed> {
        Vec::new()
    }

    pub fn running() -> bool {
        false
    }

    pub fn run_installer(_everyone: bool, _args: &[String], _elevate: bool) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }

    pub fn open(_folder: &str) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }

    pub fn desktop_shortcut(_folder: &str) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }

    pub fn run_installer_with_its_pages() {}

    pub fn is_uninstaller() -> bool {
        false
    }

    pub fn run_from_temporary_copy() {}

    pub fn run_uninstaller_as_asked(_args: &[String]) -> i32 {
        2
    }

    pub fn uninstall(_folder: &str, _everyone: bool) -> Result<(), String> {
        Err(ONLY_WINDOWS.into())
    }

    pub fn remove_settings() {}

    pub fn delete_self_later() {}
}

#[cfg(test)]
mod tests {
    use super::{
        Display, Installed, Launch, installer_args, middle_of_display, parse, target, update_args,
    };

    fn args(line: &str) -> Vec<String> {
        line.split(' ').map(String::from).collect()
    }

    #[test]
    fn reads_what_the_updater_starts_it_with() {
        // Tauri's updater: passive, update, restart, the app's own arguments, then ours.
        let launch = parse(args("/P /UPDATE /R /ARGS /INSTALLED=C:\\Apps\\ForgeGit"));
        assert!(launch.update && launch.restart && !launch.silent && !launch.everyone);
        assert_eq!(launch.installed.as_deref(), Some("C:\\Apps\\ForgeGit"));
        assert_eq!(launch.pass_on, args("/UPDATE /R /ARGS"));
        assert_eq!(installer_args(&launch.pass_on), args("/S /UPDATE /R /ARGS"));
    }

    #[test]
    fn updates_forgegit_in_its_own_folder() {
        let install = Installed {
            folder: "D:\\My Tools\\ForgeGIT".into(),
            version: None,
            everyone: false,
        };
        let launch = parse(args("/P /UPDATE /R /INSTALLED=D:\\My"));
        // The folder it's in goes to the installer, last, whatever the registry says.
        assert_eq!(
            update_args(&launch.pass_on, Some(&install)),
            ["/S", "/UPDATE", "/R", "/D=D:\\My Tools\\ForgeGIT"].map(String::from)
        );
        // A folder that came for it wins, and with nothing installed, nothing's added.
        assert_eq!(
            update_args(&args("/UPDATE /D=E:\\ForgeGit"), Some(&install)),
            args("/S /UPDATE /D=E:\\ForgeGit")
        );
        assert_eq!(update_args(&args("/UPDATE"), None), args("/S /UPDATE"));
    }

    #[test]
    fn reads_an_update_at_quitting() {
        let launch = parse(args("/P /UPDATE"));
        assert!(launch.update && !launch.restart);
        assert_eq!(installer_args(&launch.pass_on), args("/S /UPDATE"));
    }

    #[test]
    fn reads_a_silent_install_for_everyone() {
        let launch = parse(args("/S /D=D:\\Tools\\ForgeGit /ALLUSERS /NS"));
        assert!(launch.silent && launch.everyone && !launch.update);
        // The folder goes last, as NSIS wants it.
        assert_eq!(
            installer_args(&launch.pass_on),
            args("/S /NS /D=D:\\Tools\\ForgeGit")
        );
    }

    #[test]
    fn reads_the_uninstall_window_s_folder() {
        let launch = parse(["/UNINSTALL=C:\\Users\\maya\\AppData\\Local\\ForgeGIT".to_owned()]);
        assert_eq!(
            launch.uninstall.as_deref(),
            Some("C:\\Users\\maya\\AppData\\Local\\ForgeGIT")
        );
        assert!(launch.pass_on.is_empty() && !launch.update && !launch.silent);
    }

    #[test]
    fn updates_the_forgegit_that_asked() {
        let installs = [
            Installed {
                folder: "C:\\Users\\maya\\AppData\\Local\\ForgeGIT".into(),
                version: None,
                everyone: false,
            },
            Installed {
                folder: "C:\\Program Files\\ForgeGIT".into(),
                version: None,
                everyone: true,
            },
        ];
        let everyone = |folder: Option<&str>| {
            target(&installs, folder).is_some_and(|install| install.everyone)
        };
        assert!(everyone(Some("c:\\program files\\forgegit\\")));
        assert!(!everyone(Some(
            "C:\\Users\\maya\\AppData\\Local\\ForgeGIT"
        )));
        // Unknown, or not said (an older ForgeGIT): the one just for you first.
        assert!(!everyone(Some("D:\\Elsewhere")));
        assert!(!everyone(None));
        assert!(target(&installs[1..], None).is_some_and(|install| install.everyone));
        assert_eq!(Launch::default().installed, None);
    }

    #[test]
    fn an_update_opens_on_the_display_forgegit_was_on() {
        let display = |x, y, width, height, scale| Display {
            x,
            y,
            width,
            height,
            scale,
        };
        // The main display, a second one to its right, and a third to the left of the main
        // one (negative places), at 150%.
        let displays = [
            display(0, 0, 1920, 1080, 1.0),
            display(1920, 0, 2560, 1440, 1.0),
            display(-2880, 0, 2880, 1620, 1.5),
        ];
        // Window size 720×480: in the middle of each display.
        assert_eq!(
            middle_of_display(&displays, (2500, 700)),
            Some((1920 + 920, 480))
        );
        assert_eq!(middle_of_display(&displays, (100, 100)), Some((600, 300)));
        // At 150% it's 1080×720.
        assert_eq!(
            middle_of_display(&displays, (-100, 50)),
            Some((-2880 + 900, 450))
        );
        // On a display that isn't connected now: left where the system puts it.
        assert_eq!(middle_of_display(&displays, (9000, 100)), None);
        assert_eq!(middle_of_display(&[], (100, 100)), None);
        // A display smaller than the window: from its corner.
        assert_eq!(
            middle_of_display(&[display(0, 0, 640, 400, 1.0)], (10, 10)),
            Some((0, 0))
        );
    }
}
