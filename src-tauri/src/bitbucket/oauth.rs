//! Signing in to Bitbucket in the browser, with ForgeGIT's OAuth consumer: ForgeGIT opens
//! Bitbucket's page to grant it access, and catches the answer on this computer
//! (`http://127.0.0.1:47823/callback`, the consumer's callback URL). The code in it is
//! traded for tokens with the consumer's key and secret, built in from
//! `FORGEGIT_BITBUCKET_KEY` and `FORGEGIT_BITBUCKET_SECRET` (the Build workflow's
//! BITBUCKET_OAUTH_KEY variable and BITBUCKET_OAUTH_SECRET secret). Without them, signing in takes an API token.
//!
//! Bitbucket's access tokens last two hours, so three things are kept by git's credential
//! helper, as for a token pasted in:
//! - for its API, under the Atlassian account's email: [`BEARER`] then the access token;
//! - for git, on bitbucket.org: `x-token-auth` (the name Bitbucket takes access tokens
//!   with) and the access token;
//! - the refresh token, under [`REFRESH_HOST`], to get the next access token.
//!
//! While ForgeGIT runs, the access tokens are renewed before they expire ([`keep_fresh`]),
//! and when it starts. Which accounts signed in this way is listed (with no tokens) in
//! `bitbucket-oauth.json` in the app's data folder.

use std::collections::BTreeMap;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::account::{BitbucketAccount, Who, who};
use super::{HOST, api, client};
use crate::accounts::{LOOKUP, forget_sign_in, git, keep_sign_in};
use crate::error::{Error, Result};
use crate::git::Credential;

/// What a kept password starts with when it's a browser sign-in's access token, which the
/// API takes as a bearer token (see [`super::authorize`]).
pub(crate) const BEARER: &str = "oauth-bearer:";
/// The name git signs in to bitbucket.org with when the password is an access token.
pub(crate) const GIT_USER: &str = "x-token-auth";
/// Where the refresh tokens are kept, each under its account's email.
const REFRESH_HOST: &str = "oauth-refresh.forgegit.bitbucket.org";
/// The port the answer comes back on: the consumer's callback URL names it.
pub(crate) const PORT: u16 = 47823;
/// How long to wait for you to grant access in the browser.
const BROWSER_WAIT: Duration = Duration::from_secs(300);
/// Access tokens are renewed when they have less than this left.
const RENEW_BEFORE: u64 = 30 * 60;

const AUTHORIZE: &str = "https://bitbucket.org/site/oauth2/authorize";
const TOKEN: &str = "https://bitbucket.org/site/oauth2/access_token";

/// ForgeGIT's OAuth consumer's key and secret, if this build has them.
fn consumer() -> Option<(&'static str, &'static str)> {
    let key = option_env!("FORGEGIT_BITBUCKET_KEY").filter(|key| !key.trim().is_empty())?;
    let secret =
        option_env!("FORGEGIT_BITBUCKET_SECRET").filter(|secret| !secret.trim().is_empty())?;
    Some((key, secret))
}

/// Whether this build can sign in to Bitbucket in the browser.
pub fn available() -> bool {
    consumer().is_some()
}

#[derive(Deserialize)]
struct RawTokens {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default = "two_hours")]
    expires_in: u64,
}

fn two_hours() -> u64 {
    7200
}

/// An account signed in in the browser, as `bitbucket-oauth.json` lists it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Listed {
    username: String,
    /// When its access token expires, in seconds since 1970.
    expires: u64,
}

fn list_file() -> Option<PathBuf> {
    Some(crate::mcp::data_dir()?.join("bitbucket-oauth.json"))
}

/// The accounts signed in in the browser, by email.
fn listed() -> BTreeMap<String, Listed> {
    list_file()
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_listed(list: &BTreeMap<String, Listed>) {
    let Some(file) = list_file() else { return };
    if let Some(folder) = file.parent() {
        let _ = std::fs::create_dir_all(folder);
    }
    if let Ok(text) = serde_json::to_string_pretty(list) {
        let _ = std::fs::write(file, text);
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Counts the sign-ins started or cancelled: a wait ends when it no longer is the newest.
static ATTEMPT: AtomicU64 = AtomicU64::new(0);

/// Stop waiting for the browser, if a sign-in is.
pub fn cancel() {
    ATTEMPT.fetch_add(1, Ordering::SeqCst);
}

/// Something no one else can guess, to tell Bitbucket's answer to this sign-in apart.
fn state() -> String {
    let mut hash = Sha256::new();
    hash.update(format!(
        "{:?} {} {:p}",
        SystemTime::now(),
        std::process::id(),
        &hash
    ));
    // The standard library seeds its hash maps with randomness from the system.
    for _ in 0..4 {
        let mut seeded = std::collections::hash_map::RandomState::new().build_hasher();
        seeded.write_u64(now());
        hash.update(seeded.finish().to_le_bytes());
    }
    hash.finalize()
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// What came back to the callback address.
#[derive(Debug, PartialEq)]
enum Callback {
    Code(String),
    Denied(String),
    /// Something else asked (a browser's icon request, say): keep waiting.
    Other,
}

/// Reads the request line `GET /callback?code=…&state=… HTTP/1.1`.
fn read_callback(line: &str, expected_state: &str) -> Callback {
    let Some(target) = line.split_whitespace().nth(1) else {
        return Callback::Other;
    };
    let Some(query) = target.strip_prefix("/callback?") else {
        return Callback::Other;
    };
    let mut code = None;
    let mut state = None;
    let mut error = None;
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        let value = decode(value);
        match name {
            "code" => code = Some(value),
            "state" => state = Some(value),
            "error" => error = Some(value),
            "error_description" if error.is_some() => error = Some(value),
            _ => {}
        }
    }
    if state.as_deref() != Some(expected_state) {
        return Callback::Other;
    }
    match (code, error) {
        (Some(code), None) if !code.is_empty() => Callback::Code(code),
        (_, Some(error)) => Callback::Denied(error),
        _ => Callback::Other,
    }
}

/// `%41+b` → `A b`.
fn decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(byte) => {
                        out.push(byte);
                        i += 2;
                    }
                    Err(_) => out.push(b'%'),
                }
            }
            byte => out.push(byte),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn answer(mut stream: TcpStream, text: &str) {
    let page = format!(
        "<!doctype html><meta charset=utf-8><title>ForgeGIT</title><body style=\"font-family:system-ui;background:#161718;color:#e8e6e3;display:grid;place-items:center;height:90vh\"><p>{text}</p>"
    );
    let _ = write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
        page.len()
    );
}

/// Wait on `listener` for Bitbucket to send the browser back with a code.
fn wait_for_code(listener: &TcpListener, expected_state: &str, attempt: u64) -> Result<String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let until = Instant::now() + BROWSER_WAIT;
    loop {
        if ATTEMPT.load(Ordering::SeqCst) != attempt {
            return Err("Signing in was cancelled.".into());
        }
        if Instant::now() > until {
            return Err("Signing in didn't finish in the browser. Try again.".into());
        }
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut line = String::new();
                let _ = BufReader::new(&stream).read_line(&mut line);
                match read_callback(&line, expected_state) {
                    Callback::Code(code) => {
                        answer(
                            stream,
                            "Signed in. You can close this tab and go back to ForgeGIT.",
                        );
                        return Ok(code);
                    }
                    Callback::Denied(why) => {
                        answer(
                            stream,
                            "ForgeGIT wasn't given access. You can close this tab.",
                        );
                        return Err(
                            format!("Bitbucket didn't give ForgeGIT access ({why}).").into()
                        );
                    }
                    Callback::Other => answer(stream, ""),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return Err(format!("Couldn't hear back from the browser ({e})").into()),
        }
    }
}

/// Trade `form` (a code, or a refresh token) for tokens.
async fn tokens(form: &[(&str, &str)]) -> Result<RawTokens> {
    let (key, secret) =
        consumer().ok_or("This build of ForgeGIT can't sign in to Bitbucket in the browser.")?;
    let response = client()?
        .post(TOKEN)
        .basic_auth(key, Some(secret))
        .form(form)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Bitbucket ({e})"))?;
    let status = response.status();
    if !status.is_success() {
        let body: serde_json::Value = response.json().await.unwrap_or_default();
        let why = body
            .get("error_description")
            .or_else(|| body.get("error"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("no reason given")
            .to_owned();
        return Err(format!(
            "Bitbucket didn't give ForgeGIT a token ({}: {why}).",
            status.as_u16()
        )
        .into());
    }
    response
        .json()
        .await
        .map_err(|e| Error::Message(format!("Couldn't read Bitbucket's answer ({e})")))
}

#[derive(Deserialize)]
struct RawEmails {
    #[serde(default)]
    values: Vec<RawEmail>,
}

#[derive(Deserialize)]
struct RawEmail {
    email: String,
    #[serde(default)]
    is_primary: bool,
    #[serde(default)]
    is_confirmed: bool,
}

/// Your Atlassian account's main email, if the consumer may read it (its Email permission).
async fn primary_email(sign_in: &Credential) -> Option<String> {
    let url = format!("{}/user/emails", api().root);
    let response = super::send_request(super::request(
        &client().ok()?,
        reqwest::Method::GET,
        &url,
        Some(sign_in),
    ))
    .await
    .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let emails: RawEmails = response.json().await.ok()?;
    let pick = emails
        .values
        .iter()
        .find(|email| email.is_primary && email.is_confirmed)
        .or_else(|| emails.values.iter().find(|email| email.is_primary))
        .or_else(|| emails.values.first())?;
    Some(pick.email.clone())
}

/// Keep `tokens` as git's sign-ins for the account `email` (user name `username`) and list
/// it. The refresh token is kept when there is one (a refresh may not give a new one).
fn keep_tokens(email: &str, username: &str, tokens: &RawTokens) -> Result<()> {
    let git = git()?;
    keep_sign_in(
        &git,
        &api().host,
        &Credential {
            username: email.to_owned(),
            password: format!("{BEARER}{}", tokens.access_token),
        },
    )?;
    keep_sign_in(
        &git,
        HOST,
        &Credential {
            username: GIT_USER.to_owned(),
            password: tokens.access_token.clone(),
        },
    )?;
    if let Some(refresh) = tokens
        .refresh_token
        .as_ref()
        .filter(|token| !token.is_empty())
    {
        keep_sign_in(
            &git,
            REFRESH_HOST,
            &Credential {
                username: email.to_owned(),
                password: refresh.clone(),
            },
        )?;
    }
    let mut list = listed();
    list.insert(
        email.to_owned(),
        Listed {
            username: username.to_owned(),
            expires: now() + tokens.expires_in,
        },
    );
    save_listed(&list);
    Ok(())
}

/// Sign in to Bitbucket in the browser: open Bitbucket's page to give ForgeGIT access, wait
/// for its answer, then keep the tokens for the API and for git.
pub async fn sign_in() -> Result<BitbucketAccount> {
    if !available() {
        return Err("This build of ForgeGIT can't sign in to Bitbucket in the browser.".into());
    }
    let (key, _) = consumer().ok_or("No OAuth consumer")?;
    let attempt = ATTEMPT.fetch_add(1, Ordering::SeqCst) + 1;
    let listener = TcpListener::bind(("127.0.0.1", PORT)).map_err(|e| {
        format!(
            "Couldn't listen for Bitbucket's answer on port {PORT} ({e}). Is another sign-in open?"
        )
    })?;
    let expected = state();
    let url = format!("{AUTHORIZE}?client_id={key}&response_type=code&state={expected}");
    tauri_plugin_opener::open_url(&url, None::<&str>)
        .map_err(|e| format!("Couldn't open the browser ({e})"))?;
    let code =
        tauri::async_runtime::spawn_blocking(move || wait_for_code(&listener, &expected, attempt))
            .await
            .map_err(|e| e.to_string())??;
    let tokens = tokens(&[("grant_type", "authorization_code"), ("code", &code)]).await?;
    let bearer = Credential {
        username: String::new(),
        password: format!("{BEARER}{}", tokens.access_token),
    };
    let you = match who(&client()?, &bearer).await? {
        Who::You(you) => you,
        Who::Refused => return Err("Bitbucket didn't accept its own token. Try again.".into()),
        Who::Lacks(_) => {
            return Err("ForgeGIT's Bitbucket consumer can't read who you are: give it the Account permission.".into());
        }
    };
    let username = you.git_name().unwrap_or_default();
    // The account is known by its email, as one signed in with a token is; without the
    // consumer's Email permission, by the user name.
    let email = primary_email(&bearer)
        .await
        .unwrap_or_else(|| username.clone());
    if email.is_empty() {
        return Err("Bitbucket didn't say who you are. Try again.".into());
    }
    let mut account = you.account(&email);
    let (kept_email, kept_username) = (email.clone(), username.clone());
    tauri::async_runtime::spawn_blocking(move || keep_tokens(&kept_email, &kept_username, &tokens))
        .await
        .map_err(|e| e.to_string())??;
    if let Some(url) = you.avatar() {
        account.picture = crate::avatars::picture_at(url).await;
    }
    Ok(account)
}

/// Whether the account `email` signed in in the browser.
pub(crate) fn is_listed(email: &str) -> bool {
    listed().contains_key(email)
}

/// Renew the access token of the account `email`, which signed in in the browser.
async fn renew(email: &str) -> Result<()> {
    let lookup = email.to_owned();
    let refresh = tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, Error>(git()?.fill_credential_as(REFRESH_HOST, Some(&lookup), false, LOOKUP))
    })
    .await
    .map_err(|e| e.to_string())??
    .ok_or("ForgeGIT's sign-in to Bitbucket has no refresh token: sign in again.")?;
    let tokens = tokens(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", &refresh.password),
    ])
    .await?;
    let username = listed()
        .get(email)
        .map(|listed| listed.username.clone())
        .unwrap_or_default();
    let email = email.to_owned();
    tauri::async_runtime::spawn_blocking(move || keep_tokens(&email, &username, &tokens))
        .await
        .map_err(|e| e.to_string())?
}

/// Renew the access tokens that expire soon (all of them with `all`).
pub(crate) async fn renew_due(all: bool) {
    let due: Vec<String> = listed()
        .into_iter()
        .filter(|(_, listed)| all || listed.expires <= now() + RENEW_BEFORE)
        .map(|(email, _)| email)
        .collect();
    for email in due {
        if let Err(e) = renew(&email).await {
            crate::problems::note(&format!(
                "Couldn't renew the Bitbucket sign-in for {email}: {e}"
            ));
        }
    }
}

/// While the app runs: renew the browser sign-ins' access tokens now, then before they
/// expire, so git and the API always have one that works.
pub fn keep_fresh() {
    if !available() {
        return;
    }
    tauri::async_runtime::spawn(async {
        loop {
            renew_due(false).await;
            let _ = tauri::async_runtime::spawn_blocking(|| {
                std::thread::sleep(Duration::from_secs(10 * 60));
            })
            .await;
        }
    });
}

/// Forget what a browser sign-in kept for the account `email`, if it signed in that way:
/// git's access token and the refresh token (the API's is forgotten as for any account).
pub(crate) fn forget(email: &str) -> Result<()> {
    let mut list = listed();
    if list.remove(email).is_none() {
        return Ok(());
    }
    let git = git()?;
    forget_sign_in(&git, REFRESH_HOST, email)?;
    // git's sign-in as x-token-auth is the browser sign-ins', so it goes with the last one.
    if list.is_empty() {
        forget_sign_in(&git, HOST, GIT_USER)?;
    }
    save_listed(&list);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_bitbuckets_answer_to_the_browser() {
        let state = "4f2a9c";
        assert_eq!(
            read_callback("GET /callback?code=pQ8fX2&state=4f2a9c HTTP/1.1\r\n", state),
            Callback::Code("pQ8fX2".into())
        );
        assert_eq!(
            read_callback(
                "GET /callback?error=access_denied&error_description=The+user+denied&state=4f2a9c HTTP/1.1",
                state
            ),
            Callback::Denied("The user denied".into())
        );
        // Another sign-in's answer, or none at all, isn't this one's.
        assert_eq!(
            read_callback("GET /callback?code=pQ8fX2&state=other HTTP/1.1", state),
            Callback::Other
        );
        assert_eq!(
            read_callback("GET /favicon.ico HTTP/1.1", state),
            Callback::Other
        );
        assert_eq!(read_callback("", state), Callback::Other);
    }

    #[test]
    fn decodes_query_values() {
        assert_eq!(decode("a%2Fb+c"), "a/b c");
        assert_eq!(decode("100%"), "100%");
        assert_eq!(decode("%zz"), "%zz");
    }

    #[test]
    fn reads_bitbuckets_tokens() {
        let raw: RawTokens = serde_json::from_value(serde_json::json!({
            "access_token": "Lz0n1iW3nTq8m2", "scopes": "account repository:write pullrequest:write",
            "expires_in": 7200, "refresh_token": "qX9Lmb2fZcD", "token_type": "bearer"
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(raw.expires_in, 7200);
        assert_eq!(raw.refresh_token.as_deref(), Some("qX9Lmb2fZcD"));
    }

    #[test]
    fn state_is_new_each_time() {
        assert_ne!(state(), state());
        assert_eq!(state().len(), 32);
    }
}
