//! Signing in to GitHub in the browser, with GitHub's device flow: ForgeGIT asks GitHub for a
//! short code, opens github.com/login/device, and waits while you approve it there. The
//! token GitHub then gives is kept by git's credential helper like a pasted one, so pushes
//! and the API both use it.
//!
//! It needs ForgeGIT's OAuth app's client ID (public: the device flow takes no secret),
//! built in from `FORGEGIT_GITHUB_CLIENT_ID` (the Build workflow's variable of the
//! same name). Without one, signing in takes a token, as before.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::account::{Account, finish_sign_in};
use super::client;
use crate::error::{Error, Result};

/// ForgeGIT's GitHub OAuth app, if this build has one.
pub(crate) fn client_id() -> Option<&'static str> {
    option_env!("FORGEGIT_GITHUB_CLIENT_ID").filter(|id| !id.trim().is_empty())
}

/// What the token may do: read and push private repositories (`repo`), change their
/// workflows, which pushing a commit that touches `.github/workflows` needs, and see your
/// organizations.
const SCOPES: &str = "repo workflow read:org";

/// A sign-in waiting for you to approve it on GitHub.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSignIn {
    /// What to type on GitHub's page ("WDJB-MJHT").
    pub user_code: String,
    /// GitHub's page to type it on.
    pub verification_uri: String,
    /// What ForgeGIT asks GitHub with while it waits (not shown).
    pub device_code: String,
    /// How often GitHub may be asked, in seconds.
    pub interval: u64,
    /// How long the code lasts, in seconds.
    pub expires_in: u64,
}

#[derive(Deserialize)]
struct RawDeviceCode {
    device_code: String,
    user_code: String,
    verification_uri: String,
    #[serde(default = "five")]
    interval: u64,
    #[serde(default = "fifteen_minutes")]
    expires_in: u64,
}

fn five() -> u64 {
    5
}

fn fifteen_minutes() -> u64 {
    900
}

#[derive(Deserialize)]
struct RawToken {
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    interval: Option<u64>,
}

/// Counts the sign-ins started or cancelled: a wait ends when it no longer is the newest.
static ATTEMPT: AtomicU64 = AtomicU64::new(0);

/// Ask GitHub for a code to approve the sign-in with.
pub async fn start() -> Result<DeviceSignIn> {
    let id = client_id().ok_or("This build of ForgeGIT can't sign in to GitHub in the browser.")?;
    ATTEMPT.fetch_add(1, Ordering::SeqCst);
    let response = client()?
        .post("https://github.com/login/device/code")
        .header("Accept", "application/json")
        .form(&[("client_id", id), ("scope", SCOPES)])
        .send()
        .await
        .map_err(|e| format!("Couldn't reach GitHub ({e})"))?;
    if !response.status().is_success() {
        return Err(format!(
            "GitHub didn't start the sign-in ({}). Check that ForgeGIT's OAuth app has the device flow turned on.",
            response.status().as_u16()
        )
        .into());
    }
    let raw: RawDeviceCode = response
        .json()
        .await
        .map_err(|e| Error::Message(format!("Couldn't read GitHub's answer ({e})")))?;
    Ok(DeviceSignIn {
        user_code: raw.user_code,
        verification_uri: raw.verification_uri,
        device_code: raw.device_code,
        interval: raw.interval.max(1),
        expires_in: raw.expires_in,
    })
}

/// What GitHub's answer while waiting means.
#[derive(Debug, PartialEq)]
enum Poll {
    Token(String),
    /// Not approved yet: ask again after this many seconds.
    Wait(u64),
    Failed(String),
}

fn read_poll(raw: RawToken, interval: u64) -> Poll {
    if let Some(token) = raw.access_token.filter(|token| !token.is_empty()) {
        return Poll::Token(token);
    }
    match raw.error.as_deref() {
        Some("authorization_pending") => Poll::Wait(interval),
        // Asked too often: GitHub says how long to wait now (5 seconds more).
        Some("slow_down") => Poll::Wait(raw.interval.unwrap_or(interval + 5)),
        Some("expired_token") => {
            Poll::Failed("The code expired before it was approved. Sign in again.".into())
        }
        Some("access_denied") => Poll::Failed("The sign-in was cancelled on GitHub.".into()),
        Some(other) => Poll::Failed(format!("GitHub didn't finish the sign-in ({other}).")),
        None => Poll::Failed("GitHub didn't finish the sign-in.".into()),
    }
}

/// Wait while you approve `sign_in` on GitHub, then keep the token as git's sign-in,
/// beside your other accounts.
pub async fn finish(sign_in: DeviceSignIn) -> Result<Account> {
    let id = client_id().ok_or("This build of ForgeGIT can't sign in to GitHub in the browser.")?;
    let attempt = ATTEMPT.load(Ordering::SeqCst);
    let client = client()?;
    let until = Instant::now() + Duration::from_secs(sign_in.expires_in);
    let mut interval = sign_in.interval;
    loop {
        // Waits in short steps, so a cancelled sign-in stops soon.
        let next = Instant::now() + Duration::from_secs(interval);
        while Instant::now() < next {
            tokio_sleep(Duration::from_millis(250)).await;
            if ATTEMPT.load(Ordering::SeqCst) != attempt {
                return Err(Error::Message("Signing in was cancelled.".into()));
            }
        }
        if Instant::now() > until {
            return Err("The code expired before it was approved. Sign in again.".into());
        }
        let response = client
            .post("https://github.com/login/oauth/access_token")
            .header("Accept", "application/json")
            .form(&[
                ("client_id", id),
                ("device_code", sign_in.device_code.as_str()),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ])
            .send()
            .await
            .map_err(|e| format!("Couldn't reach GitHub ({e})"))?;
        let raw: RawToken = response
            .json()
            .await
            .map_err(|e| Error::Message(format!("Couldn't read GitHub's answer ({e})")))?;
        match read_poll(raw, interval) {
            Poll::Token(token) => return finish_sign_in(token).await,
            Poll::Wait(seconds) => interval = seconds.max(1),
            Poll::Failed(message) => return Err(Error::Message(message)),
        }
    }
}

/// Stop waiting for the sign-in that's waiting, if one is.
pub fn cancel() {
    ATTEMPT.fetch_add(1, Ordering::SeqCst);
}

async fn tokio_sleep(duration: Duration) {
    // The runtime Tauri runs commands on is tokio's.
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(duration)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(json: serde_json::Value) -> RawToken {
        serde_json::from_value(json).unwrap_or_else(|e| panic!("{e}"))
    }

    #[test]
    fn reads_what_github_says_while_waiting() {
        // GitHub's answers, as its device flow documentation gives them.
        assert_eq!(
            read_poll(
                raw(
                    serde_json::json!({"access_token": "gho_16C7e42F292c6912E7710c838347Ae178B4a", "token_type": "bearer", "scope": "repo,workflow"})
                ),
                5
            ),
            Poll::Token("gho_16C7e42F292c6912E7710c838347Ae178B4a".into())
        );
        assert_eq!(
            read_poll(
                raw(serde_json::json!({"error": "authorization_pending"})),
                5
            ),
            Poll::Wait(5)
        );
        assert_eq!(
            read_poll(
                raw(serde_json::json!({"error": "slow_down", "interval": 10})),
                5
            ),
            Poll::Wait(10)
        );
        assert_eq!(
            read_poll(raw(serde_json::json!({"error": "slow_down"})), 5),
            Poll::Wait(10)
        );
        assert!(matches!(
            read_poll(raw(serde_json::json!({"error": "access_denied"})), 5),
            Poll::Failed(_)
        ));
        assert!(matches!(
            read_poll(raw(serde_json::json!({"error": "expired_token"})), 5),
            Poll::Failed(_)
        ));
    }

    #[test]
    fn reads_the_code_to_approve() {
        let raw: RawDeviceCode = serde_json::from_value(serde_json::json!({
            "device_code": "3584d83530557fdd1f46af8289938c8ef79f9dc5",
            "user_code": "WDJB-MJHT",
            "verification_uri": "https://github.com/login/device",
            "expires_in": 900,
            "interval": 5
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(raw.user_code, "WDJB-MJHT");
        assert_eq!(raw.interval, 5);
    }
}
