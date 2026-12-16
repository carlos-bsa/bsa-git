//! Bitbucket Cloud (bitbucket.org). Here: which repository is behind the repository's
//! remotes, asking Bitbucket's API, and its open pull requests for the branch labels, with
//! how their builds went. The API is asked with the sign-in git keeps for it, when there is
//! one (an Atlassian account's email and an API token); public repositories work without.
//!
//! Bitbucket allows 1,000 requests an hour to someone signed in, and 60 an hour to a
//! computer that isn't, so it's asked for less than GitHub is: answers are kept and asked
//! for again with their ETag, builds are asked about only for the newest commits, and when
//! Bitbucket says there were too many requests, it isn't asked again for a while.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;

use crate::error::{Error, Result};
use crate::git::{Credential, Git};
use crate::github::{CheckState, Forge, PullRequest};
use crate::links::Host;

pub mod account;
pub(crate) mod ci;
pub mod forks;
pub mod oauth;
pub(crate) mod pipelines;
pub(crate) mod pulls;

/// Answers kept a while: each with when it was asked.
pub(crate) type Kept<K, V> = LazyLock<Mutex<HashMap<K, (Instant, V)>>>;

/// Bitbucket's own name for git's credential helper: what git signs in to.
pub(crate) const HOST: &str = "bitbucket.org";
/// Bitbucket's web pages.
pub(crate) const WEB: &str = "https://bitbucket.org";
/// Bitbucket's API, and the name its sign-in is kept under (an email and a token, which
/// the API wants, where git wants a user name and the token).
const API: &str = "https://api.bitbucket.org/2.0";
const API_HOST: &str = "api.bitbucket.org";
/// What to call it.
pub(crate) const SITE: &str = "Bitbucket";

/// Pull requests are listed this many at a time (Bitbucket gives at most 50).
pub(crate) const PAGE: usize = 50;
/// At most this many pull requests get their builds looked up, signed in or not.
const MAX_CHECKED: usize = 15;
const MAX_CHECKED_WITHOUT_SIGN_IN: usize = 4;
/// Without a sign-in, the open pull requests are asked for at most this often: Bitbucket
/// allows a computer 60 requests an hour.
const LIST_WITHOUT_SIGN_IN: Duration = Duration::from_secs(5 * 60);
/// How long to leave Bitbucket alone after it says there were too many requests, when it
/// doesn't say.
const SLOW_DOWN: Duration = Duration::from_secs(5 * 60);

/// Where Bitbucket's API is, and the name its sign-in is kept under. The tests point it at
/// a stand-in server on this computer with `FORGEGIT_BITBUCKET_API` (only in a debug
/// build: the app itself always asks bitbucket.org).
pub(crate) struct Api {
    /// Like `https://api.bitbucket.org/2.0`.
    pub(crate) root: String,
    /// Like `api.bitbucket.org`.
    pub(crate) host: String,
    /// The API is on this computer, not reached through a proxy.
    local: bool,
}

pub(crate) fn api() -> Api {
    if cfg!(debug_assertions)
        && let Ok(address) = std::env::var("FORGEGIT_BITBUCKET_API")
        && let Some(host) = address
            .strip_prefix("http://")
            .or_else(|| address.strip_prefix("https://"))
    {
        let host = host.trim_end_matches('/').to_owned();
        return Api {
            root: format!("{}/2.0", address.trim_end_matches('/')),
            host,
            local: true,
        };
    }
    Api {
        root: API.to_owned(),
        host: API_HOST.to_owned(),
        local: false,
    }
}

/// An HTTP client for Bitbucket's API.
pub(crate) fn client() -> Result<reqwest::Client> {
    crate::github::client_waiting(Duration::from_secs(20), !api().local)
}

/// A repository on Bitbucket, behind one of the repository's remotes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Repo {
    pub(crate) remote: String,
    /// Its workspace, like "northwind".
    pub(crate) workspace: String,
    /// Its name in addresses, like "atlas-ui".
    pub(crate) slug: String,
}

impl Repo {
    /// "workspace/slug".
    pub(crate) fn full_name(&self) -> String {
        format!("{}/{}", self.workspace, self.slug)
    }

    /// The repository in the API, like `https://api.bitbucket.org/2.0/repositories/ws/repo`.
    pub(crate) fn api(&self) -> String {
        format!("{}/repositories/{}", api().root, self.full_name())
    }

    /// Its page on Bitbucket, like `https://bitbucket.org/ws/repo`.
    pub(crate) fn page(&self) -> String {
        format!("{WEB}/{}", self.full_name())
    }
}

/// `https://bitbucket.org/ws/repo` → ("ws", "repo").
fn split_repo_url(url: &str) -> Option<(String, String)> {
    let path = url.strip_prefix(WEB)?.strip_prefix('/')?;
    let mut parts = path.trim_matches('/').split('/');
    let (workspace, slug) = (parts.next()?, parts.next()?);
    if workspace.is_empty() || slug.is_empty() || parts.next().is_some() {
        return None;
    }
    Some((workspace.to_owned(), slug.to_owned()))
}

/// The Bitbucket repository behind the repository's remotes (origin's, if it's on one).
pub(crate) fn bitbucket_repo(path: &Path) -> Result<Option<Repo>> {
    let repo = crate::repo::open(path)?;
    let remotes = crate::repo::web_remotes(&repo);
    let on_bitbucket: Vec<_> = remotes
        .into_iter()
        .filter(|remote| remote.host == Host::Bitbucket)
        .collect();
    let chosen = on_bitbucket
        .iter()
        .find(|remote| remote.name == "origin")
        .or_else(|| on_bitbucket.first());
    Ok(chosen.and_then(|remote| {
        let (workspace, slug) = split_repo_url(&remote.url)?;
        Some(Repo {
            remote: remote.name.clone(),
            workspace,
            slug,
        })
    }))
}

/// Text in an address, like a branch's name or a query: its slashes stay, the rest is
/// escaped.
pub(crate) fn encode(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// The sign-in git uses for Bitbucket's API (an email and an API token) in the repository
/// at `path`, if any: the account its settings choose, or the one git uses when nothing else
/// says.
pub(crate) fn stored_sign_in(path: &Path) -> Option<Credential> {
    Git::find(path.to_owned())
        .ok()?
        .repo_credential(&api().host, None)
}

/// A request to the API, with the sign-in when there is one.
pub(crate) fn request(
    client: &reqwest::Client,
    method: reqwest::Method,
    url: &str,
    sign_in: Option<&Credential>,
) -> reqwest::RequestBuilder {
    let request = client
        .request(method, url)
        .header("Accept", "application/json");
    authorize(request, sign_in)
}

/// `request` signed in as `sign_in`: an email and API token as a user name and password,
/// or a browser sign-in's access token (kept as [`oauth::BEARER`] then the token) as a
/// bearer token.
pub(crate) fn authorize(
    request: reqwest::RequestBuilder,
    sign_in: Option<&Credential>,
) -> reqwest::RequestBuilder {
    match sign_in {
        Some(sign_in) => match sign_in.password.strip_prefix(oauth::BEARER) {
            Some(token) => request.bearer_auth(token),
            None => request.basic_auth(&sign_in.username, Some(&sign_in.password)),
        },
        None => request,
    }
}

/// When Bitbucket may be asked again, after it said there were too many requests.
static QUIET_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

/// What to say while Bitbucket is left alone, or None when it can be asked.
fn waiting() -> Option<Error> {
    let until = (*QUIET_UNTIL.lock().unwrap_or_else(|e| e.into_inner()))?;
    let left = until.checked_duration_since(Instant::now())?;
    let minutes = left.as_secs().div_ceil(60).max(1);
    Some(
        format!(
            "Bitbucket asked ForgeGIT to slow down (it allows 1,000 requests an hour): it asks again in {minutes} minute{}.",
            if minutes == 1 { "" } else { "s" }
        )
        .into(),
    )
}

/// Bitbucket said there were too many requests: leave it alone for as long as it says, or
/// a few minutes.
fn slow_down(response: &reqwest::Response) -> Error {
    let wait = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(SLOW_DOWN)
        .clamp(Duration::from_secs(30), Duration::from_secs(3600));
    *QUIET_UNTIL.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + wait);
    waiting().unwrap_or_else(|| "Bitbucket asked ForgeGIT to slow down.".into())
}

/// Couldn't reach Bitbucket at all.
pub(crate) fn unreachable(error: &reqwest::Error) -> Error {
    format!("Couldn't reach Bitbucket ({error})").into()
}

/// Send `request`, unless Bitbucket is being left alone; a 429 starts that.
pub(crate) async fn send_request(request: reqwest::RequestBuilder) -> Result<reqwest::Response> {
    if let Some(error) = waiting() {
        return Err(error);
    }
    let response = request.send().await.map_err(|e| unreachable(&e))?;
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(slow_down(&response));
    }
    Ok(response)
}

/// A GET from the API: signed in, then without the sign-in when Bitbucket turns it down (an
/// expired token, say), as a public repository still answers.
pub(crate) async fn get(
    client: &reqwest::Client,
    url: &str,
    sign_in: Option<&Credential>,
) -> Result<reqwest::Response> {
    let answer = send_request(request(client, reqwest::Method::GET, url, sign_in)).await?;
    if answer.status() == reqwest::StatusCode::UNAUTHORIZED && sign_in.is_some() {
        return send_request(request(client, reqwest::Method::GET, url, None)).await;
    }
    Ok(answer)
}

/// A GET of something the API gives as it is rather than as JSON, like a step's log, which
/// Bitbucket sends as `application/octet-stream`: signed in, then without the sign-in when
/// Bitbucket turns it down, as `get` does.
pub(crate) async fn get_file(
    client: &reqwest::Client,
    url: &str,
    sign_in: Option<&Credential>,
) -> Result<reqwest::Response> {
    let ask = |sign_in: Option<&Credential>| {
        let request = client
            .get(url)
            .header("Accept", "application/octet-stream, text/plain, */*");
        authorize(request, sign_in)
    };
    let answer = send_request(ask(sign_in)).await?;
    if answer.status() == reqwest::StatusCode::UNAUTHORIZED && sign_in.is_some() {
        return send_request(ask(None)).await;
    }
    Ok(answer)
}

/// A GET from the API read as JSON, or None when Bitbucket doesn't give it.
pub(crate) async fn get_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    sign_in: Option<&Credential>,
) -> Option<T> {
    let answer = get(client, url, sign_in).await.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    answer.json().await.ok()
}

/// A page of a list, as Bitbucket gives it.
#[derive(Deserialize)]
pub(crate) struct Page<T> {
    #[serde(default = "Vec::new")]
    pub(crate) values: Vec<T>,
    /// The next page's address, when there's more.
    #[serde(default)]
    pub(crate) next: Option<String>,
    /// How many there are in all, when Bitbucket says.
    #[serde(default)]
    pub(crate) size: Option<u64>,
}

/// Up to `most` pages of a list, from `url` on, following each page's `next`; or what went
/// wrong while trying `doing` (like "list the comments").
pub(crate) async fn all_pages<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    sign_in: Option<&Credential>,
    most: usize,
    doing: &str,
) -> Result<Vec<T>> {
    let mut found = Vec::new();
    let mut next = Some(url.to_owned());
    for _ in 0..most {
        let Some(url) = next.take() else {
            break;
        };
        let response = get(client, &url, sign_in).await?;
        let status = response.status();
        if !status.is_success() {
            let body: Value = response.json().await.unwrap_or_default();
            return Err(explain(status, &body, doing, sign_in.is_some()));
        }
        let page: Page<T> = response
            .json()
            .await
            .map_err(|e| format!("Couldn't read Bitbucket's answer ({e})"))?;
        found.extend(page.values);
        next = page.next.filter(|next| next.starts_with(&api().root));
    }
    Ok(found)
}

/// The scope an old-style scope name in an error stands for, as an API token's are named:
/// "pullrequest:write" → "write:pullrequest:bitbucket".
pub(crate) fn token_scope(scope: &str) -> String {
    if scope.ends_with(":bitbucket") {
        return scope.to_owned();
    }
    match scope.split_once(':') {
        Some((what, level)) => format!("{level}:{what}:bitbucket"),
        None => match scope {
            "account" => "read:user:bitbucket".to_owned(),
            "team" => "read:workspace:bitbucket".to_owned(),
            "pipeline" | "pullrequest" | "repository" | "issue" | "project" | "webhook"
            | "snippet" | "runner" => format!("read:{scope}:bitbucket"),
            other => other.to_owned(),
        },
    }
}

/// The message of an error answer: `{"type": "error", "error": {"message": …, "detail": …}}`.
pub(crate) fn error_message(body: &Value) -> Option<String> {
    let error = body.get("error")?;
    let message = error.get("message").and_then(Value::as_str)?.trim();
    let detail = error
        .get("detail")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|detail| !detail.is_empty() && !message.contains(detail));
    // A field's own complaint, like {"fields": {"reviewers": ["…"]}}.
    let fields: Vec<String> = error
        .get("fields")
        .and_then(Value::as_object)
        .map(|fields| {
            fields
                .values()
                .flat_map(|value| match value {
                    Value::Array(items) => items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect(),
                    Value::String(text) => vec![text.clone()],
                    _ => Vec::new(),
                })
                .collect()
        })
        .unwrap_or_default();
    let mut parts: Vec<String> = vec![message.trim_end_matches('.').to_owned()];
    parts.extend(detail.map(|detail| detail.trim_end_matches('.').to_owned()));
    parts.extend(
        fields
            .iter()
            .map(|field| field.trim_end_matches('.').to_owned()),
    );
    let parts: Vec<String> = parts.into_iter().filter(|part| !part.is_empty()).collect();
    (!parts.is_empty()).then(|| format!("{}.", parts.join(": ")))
}

/// The scopes an error says the token lacks (`error.detail.required`), as API tokens name them.
pub(crate) fn missing_scopes(body: &Value) -> Vec<String> {
    body.pointer("/error/detail/required")
        .and_then(Value::as_array)
        .map(|scopes| {
            scopes
                .iter()
                .filter_map(Value::as_str)
                .map(token_scope)
                .collect()
        })
        .unwrap_or_default()
}

/// "read:user:bitbucket", "a and b", "a, b and c".
pub(crate) fn listed(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// What went wrong, in words, from Bitbucket's answer to trying `doing` (like "merge it").
pub(crate) fn explain(
    status: reqwest::StatusCode,
    body: &Value,
    doing: &str,
    signed_in: bool,
) -> Error {
    let message = error_message(body);
    match status.as_u16() {
        401 if signed_in => "Bitbucket didn't accept the sign-in git keeps for it: sign in again (Settings, Accounts).".into(),
        401 => format!("Sign in to Bitbucket (Settings, Accounts) to {doing}.").into(),
        403 => {
            let scopes = missing_scopes(body);
            if scopes.is_empty() {
                match message {
                    Some(message) => format!("Bitbucket didn't let you {doing}: {message}").into(),
                    None => format!("Bitbucket didn't let you {doing}.").into(),
                }
            } else {
                format!(
                    "The API token you signed in with can't {doing}: it needs the {} scope{}. Make a token with {}, and sign in with it (Settings, Accounts).",
                    listed(&scopes),
                    if scopes.len() == 1 { "" } else { "s" },
                    if scopes.len() == 1 { "it" } else { "them" },
                )
                .into()
            }
        }
        404 => match message {
            Some(message) => format!("Bitbucket couldn't {doing}: {message}").into(),
            None => format!("Bitbucket couldn't {doing}: it isn't there, or you can't see it.").into(),
        },
        _ => {
            let message = message.unwrap_or_else(|| format!("{status}."));
            format!("Bitbucket couldn't {doing}: {message}").into()
        }
    }
}

/// An answer to something sent: its status, its `Location` (where to follow a merge that
/// takes a while) and its body.
pub(crate) struct Sent {
    pub(crate) status: reqwest::StatusCode,
    pub(crate) location: Option<String>,
    pub(crate) body: Value,
}

/// Send `body` to the API with `method`, signed in, and read the answer, or say what went
/// wrong while trying `doing` (like "merge it").
pub(crate) async fn send(
    sign_in: &Credential,
    method: reqwest::Method,
    url: &str,
    body: Value,
    doing: &str,
) -> Result<Sent> {
    let client = client()?;
    let request = request(&client, method, url, Some(sign_in));
    let request = if body.is_null() {
        request
    } else {
        request.json(&body)
    };
    let response = send_request(request).await?;
    let status = response.status();
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let text = response.text().await.unwrap_or_default();
    let answer: Value = serde_json::from_str(&text).unwrap_or_default();
    if status.is_success() {
        return Ok(Sent {
            status,
            location,
            body: answer,
        });
    }
    Err(explain(status, &answer, doing, true))
}

/// The sign-in, or what to do without one: writing anything needs it.
pub(crate) fn needs_sign_in(sign_in: Option<Credential>) -> Result<Credential> {
    sign_in.ok_or_else(|| {
        "Sign in to Bitbucket first (Settings, Accounts), or open it on Bitbucket.".into()
    })
}

#[derive(Deserialize)]
pub(crate) struct RawUser {
    #[serde(default)]
    pub(crate) display_name: Option<String>,
    #[serde(default)]
    pub(crate) nickname: Option<String>,
    #[serde(default)]
    pub(crate) uuid: Option<String>,
    #[serde(default)]
    pub(crate) account_id: Option<String>,
}

impl RawUser {
    /// What to call them: their name as Bitbucket shows it.
    pub(crate) fn name(&self) -> String {
        self.display_name
            .clone()
            .or_else(|| self.nickname.clone())
            .unwrap_or_default()
    }
}

/// Someone's name, or "" when they're gone.
pub(crate) fn name_of(user: Option<&RawUser>) -> String {
    user.map(RawUser::name).unwrap_or_default()
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct RawName {
    pub(crate) name: String,
}

#[derive(Deserialize)]
pub(crate) struct RawCommit {
    pub(crate) hash: String,
}

#[derive(Deserialize)]
pub(crate) struct RawRepoName {
    pub(crate) full_name: String,
}

#[derive(Deserialize)]
pub(crate) struct RawEnd {
    pub(crate) branch: RawName,
    /// None when its commit is gone.
    #[serde(default)]
    pub(crate) commit: Option<RawCommit>,
    /// None when the repository it's in (a fork) was deleted.
    #[serde(default)]
    pub(crate) repository: Option<RawRepoName>,
}

#[derive(Deserialize)]
pub(crate) struct RawHref {
    pub(crate) href: String,
}

#[derive(Deserialize)]
pub(crate) struct RawPullLinks {
    pub(crate) html: RawHref,
}

#[derive(Deserialize)]
pub(crate) struct RawPull {
    pub(crate) id: u64,
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) draft: bool,
    #[serde(default)]
    pub(crate) author: Option<RawUser>,
    pub(crate) source: RawEnd,
    pub(crate) links: RawPullLinks,
}

/// The fields the branch labels need, so each answer is small.
const LIST_FIELDS: &str = "next,values.id,values.title,values.draft,values.author.display_name,values.author.nickname,values.source.branch.name,values.source.commit.hash,values.source.repository.full_name,values.links.html.href";

/// The pull requests whose branches are in the repository itself (not in forks), each with
/// its branch's last commit (Bitbucket gives its first 12 characters).
pub(crate) fn from_repo(raw: Vec<RawPull>, repo: &Repo) -> Vec<(PullRequest, Option<String>)> {
    let full_name = repo.full_name();
    raw.into_iter()
        .filter(|pull| {
            pull.source
                .repository
                .as_ref()
                .is_some_and(|source| source.full_name.eq_ignore_ascii_case(&full_name))
        })
        .map(|pull| {
            let sha = pull.source.commit.map(|commit| commit.hash);
            let request = PullRequest {
                number: pull.id,
                title: pull.title,
                url: pull.links.html.href,
                remote: repo.remote.clone(),
                branch: pull.source.branch.name,
                draft: pull.draft,
                author: name_of(pull.author.as_ref()),
                checks: None,
                forge: Forge::Bitbucket,
            };
            (request, sha)
        })
        .collect()
}

/// Lists of open pull requests asked for without a sign-in, by address, and when: asked
/// for again only after [`LIST_WITHOUT_SIGN_IN`].
static LISTED: Kept<String, Vec<RawPullKept>> = LazyLock::new(Default::default);

/// What's kept of a pull request in [`LISTED`]: its answer, as JSON.
type RawPullKept = Value;

/// The open pull requests of the repository's Bitbucket remote, with how their builds
/// went. Empty for other remotes.
pub async fn pull_requests(path: &Path) -> Result<Vec<PullRequest>> {
    let path = path.to_owned();
    let (repo, sign_in) = tauri::async_runtime::spawn_blocking(move || {
        let repo = bitbucket_repo(&path)?;
        let sign_in = repo.as_ref().and_then(|_| stored_sign_in(&path));
        Ok::<_, Error>((repo, sign_in))
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(repo) = repo else {
        return Ok(Vec::new());
    };
    let client = client()?;
    let url = format!(
        "{}/pullrequests?state=OPEN&pagelen={PAGE}&fields={LIST_FIELDS}",
        repo.api()
    );
    let (raw, signed_in) = open_pulls(&client, &url, sign_in.as_ref()).await?;
    let sign_in = sign_in.filter(|_| signed_in);
    let most = if signed_in {
        MAX_CHECKED
    } else {
        MAX_CHECKED_WITHOUT_SIGN_IN
    };
    let raw: Vec<RawPull> = raw
        .into_iter()
        .filter_map(|value| serde_json::from_value(value).ok())
        .collect();
    let mut result = Vec::new();
    for (index, (mut pull, sha)) in from_repo(raw, &repo).into_iter().enumerate() {
        if let Some(sha) = sha.filter(|_| index < most) {
            pull.checks = ci::state(&client, &repo, sign_in.as_ref(), &sha).await;
        }
        result.push(pull);
    }
    Ok(result)
}

/// The first page of open pull requests at `url`, as JSON, and whether it was read signed
/// in. Asked again with the last answer's ETag; without a sign-in, at most every few
/// minutes. None of it when the repository can't be read (a private one, not signed in).
async fn open_pulls(
    client: &reqwest::Client,
    url: &str,
    sign_in: Option<&Credential>,
) -> Result<(Vec<Value>, bool)> {
    if sign_in.is_none()
        && let Some((at, kept)) = LISTED.lock().unwrap_or_else(|e| e.into_inner()).get(url)
        && at.elapsed() < LIST_WITHOUT_SIGN_IN
    {
        return Ok((kept.clone(), false));
    }
    if let Some(error) = waiting() {
        return Err(error);
    }
    let who = sign_in.map(|sign_in| format!("{}:{}", sign_in.username, sign_in.password));
    let mut answer = crate::conditional::send(
        &crate::conditional::key(url, who.as_deref()),
        request(client, reqwest::Method::GET, url, sign_in),
    )
    .await
    .map_err(|e| unreachable(&e))?;
    let mut signed_in = sign_in.is_some();
    if answer.status == reqwest::StatusCode::UNAUTHORIZED && signed_in {
        // Bitbucket turned the sign-in down: a public repository still answers without.
        signed_in = false;
        answer = crate::conditional::send(
            &crate::conditional::key(url, None),
            request(client, reqwest::Method::GET, url, None),
        )
        .await
        .map_err(|e| unreachable(&e))?;
    }
    if answer.status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        *QUIET_UNTIL.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + SLOW_DOWN);
        return Err(waiting().unwrap_or_else(|| "Bitbucket asked ForgeGIT to slow down.".into()));
    }
    if !answer.status.is_success() {
        // No access (a private repository without a sign-in): no badges.
        return Ok((Vec::new(), signed_in));
    }
    let page: Page<Value> = serde_json::from_str(&answer.body)
        .map_err(|e| format!("Couldn't read the pull requests ({e})"))?;
    if !signed_in {
        LISTED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(url.to_owned(), (Instant::now(), page.values.clone()));
    }
    Ok((page.values, signed_in))
}

/// How a build went, by its state: "SUCCESSFUL", "FAILED", "INPROGRESS" or "STOPPED".
pub(crate) fn status_state(state: &str) -> Option<CheckState> {
    match state {
        "SUCCESSFUL" => Some(CheckState::Success),
        "FAILED" => Some(CheckState::Failure),
        "INPROGRESS" => Some(CheckState::Pending),
        "STOPPED" => Some(CheckState::Cancelled),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn atlas_ui() -> Repo {
        Repo {
            remote: "origin".into(),
            workspace: "northwind".into(),
            slug: "atlas-ui".into(),
        }
    }

    #[test]
    fn finds_a_repository_on_bitbucket() {
        assert_eq!(
            split_repo_url("https://bitbucket.org/northwind/atlas-ui"),
            Some(("northwind".into(), "atlas-ui".into()))
        );
        // A workspace's page, or deeper than a repository.
        assert_eq!(split_repo_url("https://bitbucket.org/northwind"), None);
        assert_eq!(
            split_repo_url("https://bitbucket.org/northwind/atlas-ui/src"),
            None
        );
        assert_eq!(
            split_repo_url("https://github.com/northwind/atlas-ui"),
            None
        );
        let repo = atlas_ui();
        assert_eq!(repo.full_name(), "northwind/atlas-ui");
        assert_eq!(repo.page(), "https://bitbucket.org/northwind/atlas-ui");
        assert!(repo.api().ends_with("/2.0/repositories/northwind/atlas-ui"));
    }

    #[test]
    fn names_scopes_as_api_tokens_do() {
        assert_eq!(
            token_scope("pullrequest:write"),
            "write:pullrequest:bitbucket"
        );
        assert_eq!(token_scope("repository"), "read:repository:bitbucket");
        assert_eq!(token_scope("account"), "read:user:bitbucket");
        assert_eq!(
            token_scope("read:pipeline:bitbucket"),
            "read:pipeline:bitbucket"
        );
        assert_eq!(listed(&[]), "");
        assert_eq!(listed(&["a".into()]), "a");
        assert_eq!(listed(&["a".into(), "b".into(), "c".into()]), "a, b and c");
    }

    #[test]
    fn reads_error_answers() {
        let missing: Value = serde_json::json!({
            "type": "error",
            "error": {
                "message": "Your credentials lack one or more required privilege scopes.",
                "detail": {"granted": ["read:pullrequest:bitbucket"], "required": ["pullrequest:write"]}
            }
        });
        assert_eq!(missing_scopes(&missing), ["write:pullrequest:bitbucket"]);
        let said = explain(reqwest::StatusCode::FORBIDDEN, &missing, "merge it", true).to_string();
        assert!(said.contains("can't merge it"), "{said}");
        assert!(
            said.contains("write:pullrequest:bitbucket scope."),
            "{said}"
        );

        // Recorded from Bitbucket: a repository that isn't there.
        let gone: Value =
            serde_json::from_str(include_str!("../../tests/bitbucket/error-404.json"))
                .unwrap_or_else(|e| panic!("{e}"));
        let said = explain(reqwest::StatusCode::NOT_FOUND, &gone, "show it", false).to_string();
        assert!(
            said.starts_with("Bitbucket couldn't show it: You may not have access"),
            "{said}"
        );

        let fields = serde_json::json!({
            "type": "error",
            "error": {"message": "Bad request", "fields": {"reviewers": ["The author cannot be a reviewer."]}}
        });
        assert_eq!(
            error_message(&fields).as_deref(),
            Some("Bad request: The author cannot be a reviewer.")
        );
        let detail = serde_json::json!({
            "type": "error",
            "error": {"message": "You can't merge this pull request.", "detail": "It has unresolved tasks."}
        });
        assert_eq!(
            error_message(&detail).as_deref(),
            Some("You can't merge this pull request: It has unresolved tasks.")
        );
        let said = explain(
            reqwest::StatusCode::UNAUTHORIZED,
            &Value::Null,
            "merge it",
            true,
        )
        .to_string();
        assert!(said.contains("sign in again"), "{said}");
        assert_eq!(error_message(&Value::Null), None);
    }

    #[test]
    fn reads_open_pull_requests_and_leaves_out_forks() {
        // Recorded from Bitbucket: northwind/atlas-ui's open pull requests, with the fields the
        // branch labels ask for, and one from a fork added.
        let page: Page<RawPull> =
            serde_json::from_str(include_str!("../../tests/bitbucket/pullrequests-open.json"))
                .unwrap_or_else(|e| panic!("{e}"));
        assert!(page.next.is_some());
        let found = from_repo(page.values, &atlas_ui());
        assert_eq!(found.len(), 4);
        let (renovate, sha) = &found[0];
        assert_eq!(renovate.number, 5624);
        assert_eq!(
            renovate.branch,
            "issue/renovate-release/10.2.x-jquery.version-maven"
        );
        assert_eq!(renovate.author, "studio-renovate-bot");
        assert_eq!(
            renovate.url,
            "https://bitbucket.org/northwind/atlas-ui/pull-requests/5624"
        );
        assert_eq!(sha.as_deref(), Some("290b2591dec9"));
        assert_eq!(renovate.forge, Forge::Bitbucket);
        let draft = found.iter().find(|(pull, _)| pull.number == 5648);
        assert!(draft.is_some_and(|(pull, _)| pull.draft && pull.author == "Maya Chen"));
        assert!(
            !found.iter().any(|(pull, _)| pull.number == 5999),
            "the fork's"
        );
    }

    #[test]
    fn reads_how_a_build_went() {
        assert_eq!(status_state("SUCCESSFUL"), Some(CheckState::Success));
        assert_eq!(status_state("FAILED"), Some(CheckState::Failure));
        assert_eq!(status_state("INPROGRESS"), Some(CheckState::Pending));
        assert_eq!(status_state("STOPPED"), Some(CheckState::Cancelled));
        assert_eq!(status_state("SOMETHING_NEW"), None);
    }
}
