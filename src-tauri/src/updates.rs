//! New versions of ForgeGIT, from the project's GitHub releases.
//!
//! The release workflow attaches a `latest.json` to each release, listing the signed
//! installers. It's read from the latest release's public download address (the updater's
//! endpoints in tauri.conf.json: the releases-only repository `forge-git-releases` first,
//! then this one). A build with an update token (see `UPDATE_TOKEN`) reads the releases
//! repository through GitHub's API instead, so it can stay private, as ForgeSites does. Updates are
//! verified against the public key in tauri.conf.json.
//!
//! An update is downloaded as soon as it's found, and installed only when the person
//! restarts ForgeGIT for it (once no git command is running, so none is cut off), or
//! else when they quit.
//!
//! People who get beta versions read the beta channel's `latest.json` instead: a file on the
//! repository's `updates` branch, which the build of each merge into develop points at its
//! new beta, and the release of a new version points at that version, so it always offers the
//! newest of either (`.github/scripts/beta-channel.sh`). It's a file on a branch because it
//! changes, which a published release's files can't once releases are immutable; what it
//! offers is checked against the same key. Before there's a beta channel, the stable one is
//! read instead. Turning betas off never goes back: an update is only ever newer than the
//! version running.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};
use ts_rs::TS;

use crate::error::{Error, Result};

/// The beta channel's list of the newest version, beta or not. (Until 0.17.0, it was the
/// release tagged `beta`'s.)
const BETA: &str =
    "https://github.com/carlos-bsa/forge-git-releases/releases/latest/download/latest.json";
/// This repository's own newest release, read when the releases-only repository's (BETA,
/// and first in tauri.conf.json) doesn't answer.
const STABLE: &str = "https://github.com/carlos-bsa/forge-git/releases/latest/download/latest.json";

/// Updates come from the releases of a releases-only repository, as ForgeSites' do (the code's
/// repository is private). Built with a token (`FORGEGIT_UPDATE_TOKEN`, from the Build
/// workflow's UPDATE_TOKEN secret), read-only and limited to that repository, ForgeGIT reads
/// it through GitHub's API, so it can stay private; without one, it must be public.
const UPDATE_TOKEN: Option<&str> = option_env!("FORGEGIT_UPDATE_TOKEN");
const UPDATE_REPO: &str = match option_env!("FORGEGIT_UPDATE_REPO") {
    Some(repo) => repo,
    None => "carlos-bsa/forge-git-releases",
};

/// With the token: the releases repository's latest.json (a file the Build workflow keeps on
/// its default branch), read raw through GitHub's API.
fn private_endpoint() -> Option<(tauri::Url, &'static str)> {
    let token = UPDATE_TOKEN.filter(|token| !token.trim().is_empty())?;
    let url = format!("https://api.github.com/repos/{UPDATE_REPO}/contents/latest.json");
    Some((tauri::Url::parse(&url).ok()?, token))
}

/// Where to look for a newer version: for betas, the beta channel, then the stable one if
/// there's no beta channel (the updater reads the first that answers). None: the stable one
/// in tauri.conf.json.
fn endpoints(beta: bool) -> Option<Vec<tauri::Url>> {
    beta.then(|| {
        [BETA, STABLE]
            .iter()
            .filter_map(|url| tauri::Url::parse(url).ok())
            .collect()
    })
}

/// Whether this copy can install an update: on Linux, only an AppImage (which sets `APPIMAGE`
/// to its own path) can.
fn can_update() -> bool {
    !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some()
}

/// A newer version that can be installed.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    /// The version running now.
    pub current: String,
    /// The release notes.
    pub notes: Option<String>,
    /// When it was released, like "2026-11-07T12:00:00Z".
    pub date: Option<String>,
    /// Downloaded (and its signature checked), ready to install.
    pub ready: bool,
}

/// How far the download has got, sent as `update-progress` events.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
}

/// The update found by the last check, and its installer once downloaded.
#[derive(Default)]
pub struct Pending(Mutex<Found>);

#[derive(Default)]
pub struct Found {
    update: Option<Update>,
    installer: Option<Vec<u8>>,
    /// Being installed (a restart, or quitting): not to be installed twice.
    installing: bool,
}

/// Set to stop waiting to restart.
static STOP_WAITING: AtomicBool = AtomicBool::new(false);

fn found<R: Runtime>(app: &AppHandle<R>) -> std::sync::MutexGuard<'_, Found> {
    app.state::<Pending>()
        .inner()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// Look for a newer version (a beta too, if `beta`). Remembers it for [`download`]; one
/// already downloaded stays ready if it's still the newest.
pub async fn check<R: Runtime>(
    app: &AppHandle<R>,
    beta: bool,
) -> Result<Option<UpdateInfo>, Error> {
    // On Linux an update replaces the AppImage it runs from: a copy built from source, or
    // installed some other way, isn't offered one it couldn't install.
    if !can_update() {
        return Ok(None);
    }
    let mut builder = app.updater_builder().timeout(Duration::from_secs(30));
    let private = private_endpoint();
    if let Some((url, token)) = &private {
        builder = builder
            .endpoints(vec![url.clone()])
            .and_then(|b| b.header("Authorization", format!("Bearer {token}")))
            .and_then(|b| b.header("Accept", "application/vnd.github.raw+json"))
            .and_then(|b| b.header("X-GitHub-Api-Version", "2022-11-28"))
            .map_err(|e| e.to_string())?;
    } else if let Some(urls) = endpoints(beta) {
        builder = builder.endpoints(urls).map_err(|e| e.to_string())?;
    }
    // On Windows the update is ForgeGIT's setup, which updates the copy in this folder
    // (just for you, or for everyone on the PC).
    if cfg!(windows)
        && let Some(folder) = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|folder| folder.display().to_string()))
    {
        builder = builder.installer_arg(format!("\"/INSTALLED={folder}\""));
    }
    let updater = builder.build().map_err(|e| e.to_string())?;
    let update = match updater.check().await {
        // The setup's address is its asset in GitHub's API, which sends the file itself when
        // asked for application/octet-stream (the updater's default): the token stays, the
        // raw-JSON Accept goes. (GitHub redirects to a signed address; the token isn't sent
        // there.)
        Ok(Some(mut update)) if private.is_some() => {
            update.headers.remove("accept");
            Some(update)
        }
        Ok(update) => update,
        // No release with a latest.json yet (one built without the signing key has none).
        Err(tauri_plugin_updater::Error::ReleaseNotFound) => None,
        Err(e) if private.is_some() && e.to_string().contains("401") => {
            return Err("Couldn't check for updates: this build's update token was refused (it may have expired). Install the newest ForgeGIT by hand once.".to_owned().into());
        }
        Err(e) => return Err(format!("Couldn't check for updates ({e})").into()),
    };
    let mut found = found(app);
    let same = matches!((&found.update, &update), (Some(before), Some(now)) if before.version == now.version);
    if !same {
        found.installer = None;
    }
    let info = update.as_ref().map(|update| UpdateInfo {
        version: update.version.clone(),
        current: update.current_version.clone(),
        notes: update.body.clone().filter(|notes| !notes.trim().is_empty()),
        date: update.date.map(|date| date.to_string()),
        ready: same && found.installer.is_some(),
    });
    found.update = update;
    Ok(info)
}

/// Download the update found by [`check`] and check its signature, without installing it.
pub async fn download<R: Runtime>(app: &AppHandle<R>) -> Result<(), Error> {
    let update = {
        let found = found(app);
        if found.installer.is_some() {
            return Ok(());
        }
        found
            .update
            .clone()
            .ok_or("There's no update to download. Check for updates first.")?
    };
    let mut downloaded = 0u64;
    let progress = app.clone();
    let installer = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                let _ = progress.emit("update-progress", DownloadProgress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("Couldn't download the update ({e})"))?;
    let mut found = found(app);
    // Still the update that was asked for (a newer check may have replaced it).
    if found.update.as_ref().map(|now| &now.version) == Some(&update.version) {
        found.installer = Some(installer);
    }
    Ok(())
}

/// Install the downloaded update and restart into it, once no git command is running (so
/// none is cut off). Returns false if [`stop_waiting`] was called first.
pub async fn restart<R: Runtime>(app: &AppHandle<R>) -> Result<bool, Error> {
    STOP_WAITING.store(false, Ordering::SeqCst);
    let idle = tauri::async_runtime::spawn_blocking(|| {
        loop {
            if STOP_WAITING.load(Ordering::SeqCst) {
                return false;
            }
            if !crate::git::working() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    if !idle {
        return Ok(false);
    }
    let (update, installer) = {
        let mut found = found(app);
        let (Some(update), Some(installer)) = (found.update.clone(), found.installer.clone())
        else {
            return Err("The update isn't downloaded yet.".into());
        };
        found.installing = true;
        (update, installer)
    };
    // On Windows the installer takes over from here (it closes ForgeGIT and opens the new
    // version); elsewhere the app is replaced in place, then started again. Either way the
    // new version opens where the window is now.
    crate::window_place::save(app);
    if let Err(e) = update.install(installer) {
        found(app).installing = false;
        return Err(format!("Couldn't install the update ({e})").into());
    }
    app.restart();
}

/// Stop waiting to restart for an update (it stays ready).
pub fn stop_waiting() {
    STOP_WAITING.store(true, Ordering::SeqCst);
}

/// As ForgeGIT quits: install an update that's downloaded, so the next start is the new
/// version. On Windows the installer opens (without starting ForgeGIT again).
pub fn install_on_quit<R: Runtime>(app: &AppHandle<R>) {
    let (update, installer) = {
        let mut found = found(app);
        if found.installing {
            return;
        }
        let (Some(update), Some(installer)) = (found.update.take(), found.installer.take()) else {
            return;
        };
        found.installing = true;
        (update, installer)
    };
    crate::window_place::save(app);
    let _ = update.restart_after_install(false).install(installer);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn betas_read_the_beta_channel_then_the_stable_one() {
        assert!(endpoints(false).is_none());
        let urls: Vec<String> = endpoints(true)
            .unwrap()
            .iter()
            .map(|url| url.to_string())
            .collect();
        assert_eq!(urls, [BETA, STABLE]);
    }

    #[test]
    fn the_stable_list_is_the_one_in_the_config() {
        let config = include_str!("../tauri.conf.json");
        assert!(config.contains(STABLE));
    }
}
