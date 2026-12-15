//! Codeberg and other Forgejo servers (Gitea's too: Forgejo shares its API). Here: which
//! repository on which server is behind the repository's remotes, asking the server's API,
//! and its open pull requests for the branch labels, with how their checks went. A server
//! is asked with the sign-in git keeps for it, when it has one; public repositories work
//! without.

use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

use crate::error::{Error, Result};
use crate::git::Credential;
use crate::github::{CheckState, Forge, PullRequest};
use crate::links::Host;
use crate::requests::error_message;

pub mod account;
pub(crate) mod ci;
pub(crate) mod forks;
pub(crate) mod issues;
pub(crate) mod pulls;
pub(crate) mod servers;

/// Codeberg's server: the best-known Forgejo one.
pub(crate) const CODEBERG: &str = "codeberg.org";

/// At most this many pull requests get their checks looked up, signed in or not.
const MAX_CHECKED: usize = 25;
const MAX_CHECKED_WITHOUT_SIGN_IN: usize = 8;
/// Pull requests are listed this many at a time (most servers give no more).
pub(crate) const PAGE: usize = 50;

/// A repository on a Forgejo server, behind one of the repository's remotes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Repo {
    pub(crate) remote: String,
    /// The server, like "codeberg.org" (with its port, if it has one): what git's
    /// credential helper keeps its sign-in by.
    pub(crate) host: String,
    /// The server's address, like `https://codeberg.org`.
    pub(crate) base: String,
    /// "owner/name".
    pub(crate) full_name: String,
}

impl Repo {
    /// The API's root, like `https://codeberg.org/api/v1`.
    pub(crate) fn root(&self) -> String {
        format!("{}/api/v1", self.base)
    }

    /// The repository in the API, like `https://codeberg.org/api/v1/repos/owner/name`.
    pub(crate) fn api(&self) -> String {
        format!("{}/repos/{}", self.root(), self.full_name)
    }

    /// A page on the server, from an address as the server gives it: whole, or from its
    /// root (like `/owner/name/actions/runs/7`).
    pub(crate) fn page(&self, address: &str) -> String {
        if address.starts_with('/') {
            format!("{}{address}", self.base)
        } else {
            address.to_owned()
        }
    }

    /// What to call the server: Codeberg, or its name.
    pub(crate) fn site(&self) -> String {
        site_name(&self.host)
    }
}

/// What to call a Forgejo server in what ForgeGIT says: Codeberg, or its name.
pub(crate) fn site_name(host: &str) -> String {
    if host == CODEBERG {
        "Codeberg".to_owned()
    } else {
        host.to_owned()
    }
}

/// `https://codeberg.org/owner/name` → (`https://codeberg.org`, "codeberg.org", "owner/name").
/// Forgejo has no groups within groups: a repository is always an owner and a name.
fn split_repo_url(url: &str) -> Option<(&str, &str, &str)> {
    let (scheme, rest) = url.split_once("://")?;
    let (authority, path) = rest.split_once('/')?;
    let path = path.trim_matches('/');
    let mut parts = path.split('/');
    let (owner, name) = (parts.next()?, parts.next()?);
    if authority.is_empty() || owner.is_empty() || name.is_empty() || parts.next().is_some() {
        return None;
    }
    Some((&url[..scheme.len() + 3 + authority.len()], authority, path))
}

/// The Forgejo repository behind the repository's remotes (origin's, if it's on one).
pub(crate) fn forgejo_repo(path: &Path) -> Result<Option<Repo>> {
    let repo = crate::repo::open(path)?;
    let remotes = crate::repo::web_remotes(&repo);
    let forgejo: Vec<_> = remotes
        .into_iter()
        .filter(|remote| remote.host == Host::Gitea)
        .collect();
    let chosen = forgejo
        .iter()
        .find(|remote| remote.name == "origin")
        .or_else(|| forgejo.first());
    Ok(chosen.and_then(|remote| {
        let (base, host, full_name) = split_repo_url(&remote.url)?;
        Some(Repo {
            remote: remote.name.clone(),
            host: host.to_ascii_lowercase(),
            base: base.to_owned(),
            full_name: full_name.to_owned(),
        })
    }))
}

/// A request to a Forgejo server's API, with the sign-in when there is one. A token is
/// sent as the password, as git sends it; the server takes a password there too.
pub(crate) fn request(
    client: &reqwest::Client,
    method: reqwest::Method,
    url: &str,
    sign_in: Option<&Credential>,
) -> reqwest::RequestBuilder {
    let request = client
        .request(method, url)
        .header("Accept", "application/json");
    match sign_in {
        Some(sign_in) => request.basic_auth(&sign_in.username, Some(&sign_in.password)),
        None => request,
    }
}

/// Couldn't reach the server at all.
pub(crate) fn unreachable(repo: &Repo, error: &reqwest::Error) -> Error {
    format!("Couldn't reach {} ({error})", repo.site()).into()
}

/// A GET from the API: signed in, then without the sign-in when the server turns it down
/// (an old token, say), as a public repository still answers.
pub(crate) async fn get(
    client: &reqwest::Client,
    repo: &Repo,
    url: &str,
    sign_in: Option<&Credential>,
) -> Result<reqwest::Response> {
    let answer = request(client, reqwest::Method::GET, url, sign_in)
        .send()
        .await
        .map_err(|e| unreachable(repo, &e))?;
    if answer.status() == reqwest::StatusCode::UNAUTHORIZED && sign_in.is_some() {
        return request(client, reqwest::Method::GET, url, None)
            .send()
            .await
            .map_err(|e| unreachable(repo, &e));
    }
    Ok(answer)
}

/// A GET from the API read as JSON, or None when the server doesn't give it.
pub(crate) async fn get_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    repo: &Repo,
    url: &str,
    sign_in: Option<&Credential>,
) -> Option<T> {
    let answer = get(client, repo, url, sign_in).await.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    answer.json().await.ok()
}

/// Send `body` to the API with `method`, signed in, and read the answer, or say what went
/// wrong while trying `doing` (like "merge it").
pub(crate) async fn send(
    repo: &Repo,
    sign_in: &Credential,
    method: reqwest::Method,
    url: &str,
    body: Value,
    doing: &str,
) -> Result<Value> {
    let client = crate::github::client()?;
    let request = request(&client, method, url, Some(sign_in));
    let request = if body.is_null() {
        request
    } else {
        request.json(&body)
    };
    let response = request.send().await.map_err(|e| unreachable(repo, &e))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    let answer: Value = serde_json::from_str(&text).unwrap_or_default();
    if status.is_success() {
        return Ok(answer);
    }
    let site = repo.site();
    let message = error_message(&answer)
        .filter(|message| !message.trim().is_empty())
        .unwrap_or_else(|| status.to_string());
    Err(match status.as_u16() {
        401 => format!(
            "{site} didn't accept the sign-in git keeps for it: sign in again (Settings, Accounts)."
        )
        .into(),
        403 | 404 => format!(
            "{site} didn't let you {doing} ({message}). The token may not be allowed to write here."
        )
        .into(),
        _ => format!("{site} couldn't {doing}: {message}").into(),
    })
}

/// The sign-in, or what to do without one: writing anything needs it.
pub(crate) fn needs_sign_in(repo: &Repo, sign_in: Option<Credential>) -> Result<Credential> {
    sign_in.ok_or_else(|| {
        let site = repo.site();
        format!("Sign in to {site} first (Settings, Accounts), or open it on {site}.").into()
    })
}

/// The sign-in git uses for the server in the repository at `path`, if any (see
/// [`crate::accounts::repo_sign_in`]).
pub(crate) fn stored_sign_in(path: &Path, repo: &Repo) -> Option<Credential> {
    crate::accounts::repo_sign_in(path, &repo.remote, &repo.host)
}

#[derive(Deserialize)]
pub(crate) struct RawUser {
    pub(crate) login: String,
}

#[derive(Deserialize)]
pub(crate) struct RawBranch {
    #[serde(rename = "ref")]
    pub(crate) branch: String,
    #[serde(default)]
    pub(crate) sha: Option<String>,
    /// None when the repository it's in was deleted.
    #[serde(default)]
    pub(crate) repo: Option<RawRepoName>,
}

#[derive(Deserialize)]
pub(crate) struct RawRepoName {
    pub(crate) full_name: String,
}

#[derive(Deserialize)]
pub(crate) struct RawPull {
    pub(crate) number: u64,
    pub(crate) title: String,
    pub(crate) html_url: String,
    /// Forgejo marks drafts by their title (`WIP:`), and says so here.
    #[serde(default)]
    pub(crate) draft: bool,
    pub(crate) user: Option<RawUser>,
    pub(crate) head: RawBranch,
}

/// The pull requests whose branches are in the repository itself (not in forks), each with
/// its branch's last commit.
pub(crate) fn from_repo(raw: Vec<RawPull>, repo: &Repo) -> Vec<(PullRequest, Option<String>)> {
    raw.into_iter()
        .filter(|pull| {
            pull.head
                .repo
                .as_ref()
                .is_some_and(|head| head.full_name.eq_ignore_ascii_case(&repo.full_name))
        })
        .map(|pull| {
            let sha = pull.head.sha.clone();
            let request = PullRequest {
                number: pull.number,
                title: pull.title,
                url: pull.html_url,
                remote: repo.remote.clone(),
                branch: pull.head.branch,
                draft: pull.draft,
                author: pull.user.map(|user| user.login).unwrap_or_default(),
                checks: None,
                forge: Forge::Forgejo,
            };
            (request, sha)
        })
        .collect()
}

/// The open pull requests of the repository's Forgejo remote, with how their checks went.
/// Empty for other remotes.
pub async fn pull_requests(path: &Path) -> Result<Vec<PullRequest>> {
    servers::recognize(path).await;
    let path = path.to_owned();
    let (repo, sign_in) = tauri::async_runtime::spawn_blocking(move || {
        let repo = forgejo_repo(&path)?;
        let sign_in = repo.as_ref().and_then(|repo| stored_sign_in(&path, repo));
        Ok::<_, Error>((repo, sign_in))
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(repo) = repo else {
        return Ok(Vec::new());
    };
    let client = crate::github::client()?;
    // Asked for again with each answer's ETag: one that hasn't changed costs nothing.
    let who = sign_in
        .as_ref()
        .map(|sign_in| format!("{}:{}", sign_in.username, sign_in.password));
    let url = format!("{}/pulls?state=open&limit={PAGE}", repo.api());
    let mut answer = crate::conditional::send(
        &crate::conditional::key(&url, who.as_deref()),
        request(&client, reqwest::Method::GET, &url, sign_in.as_ref()),
    )
    .await
    .map_err(|e| unreachable(&repo, &e))?;
    let mut signed_in = sign_in.is_some();
    if answer.status == reqwest::StatusCode::UNAUTHORIZED && signed_in {
        // The server turned the sign-in down: a public repository still answers without.
        signed_in = false;
        answer = crate::conditional::send(
            &crate::conditional::key(&url, None),
            request(&client, reqwest::Method::GET, &url, None),
        )
        .await
        .map_err(|e| unreachable(&repo, &e))?;
    }
    if !answer.status.is_success() {
        // No access (a private repository without a sign-in): no badges.
        return Ok(Vec::new());
    }
    let raw: Vec<RawPull> = serde_json::from_str(&answer.body)
        .map_err(|e| format!("Couldn't read the pull requests ({e})"))?;
    let sign_in = sign_in.filter(|_| signed_in);
    let most = if signed_in {
        MAX_CHECKED
    } else {
        MAX_CHECKED_WITHOUT_SIGN_IN
    };
    let mut result = Vec::new();
    for (index, (mut pull, sha)) in from_repo(raw, &repo).into_iter().enumerate() {
        if let Some(sha) = sha.filter(|_| index < most) {
            pull.checks = ci::state(&client, &repo, sign_in.as_ref(), &sha).await;
        }
        result.push(pull);
    }
    Ok(result)
}

/// How one of a commit's statuses went: Forgejo's Actions say "Has been cancelled" of a
/// job that was, and "Has been skipped" of one that didn't run.
pub(crate) fn status_state(status: &str, description: &str) -> Option<CheckState> {
    match status {
        "success" => Some(CheckState::Success),
        "pending" => Some(CheckState::Pending),
        _ if description.starts_with("Has been cancelled") => Some(CheckState::Cancelled),
        "failure" | "error" => Some(CheckState::Failure),
        // Skipped, or a warning that holds nothing up.
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn codeberg(full_name: &str) -> Repo {
        Repo {
            remote: "origin".into(),
            host: CODEBERG.into(),
            base: "https://codeberg.org".into(),
            full_name: full_name.into(),
        }
    }

    #[test]
    fn finds_a_repository_on_a_server() {
        assert_eq!(
            split_repo_url("https://codeberg.org/maya/notebook"),
            Some(("https://codeberg.org", "codeberg.org", "maya/notebook"))
        );
        assert_eq!(
            split_repo_url("http://git.studio.example:3000/team/app/"),
            Some((
                "http://git.studio.example:3000",
                "git.studio.example:3000",
                "team/app"
            ))
        );
        // Not a repository: a user's page, or deeper than one.
        assert_eq!(split_repo_url("https://codeberg.org/maya"), None);
        assert_eq!(
            split_repo_url("https://codeberg.org/maya/notebook/wiki"),
            None
        );
        let repo = codeberg("maya/notebook");
        assert_eq!(
            repo.api(),
            "https://codeberg.org/api/v1/repos/maya/notebook"
        );
        assert_eq!(
            repo.page("/maya/notebook/actions/runs/7/jobs/0"),
            "https://codeberg.org/maya/notebook/actions/runs/7/jobs/0"
        );
        assert_eq!(repo.page("https://ci.example/7"), "https://ci.example/7");
        assert_eq!(repo.site(), "Codeberg");
        assert_eq!(site_name("git.studio.example"), "git.studio.example");
    }

    #[test]
    fn reads_pull_requests_and_leaves_out_forks() {
        let raw: Vec<RawPull> = serde_json::from_str(
            r#"[
              {"number": 12, "title": "Add tags", "html_url": "https://codeberg.org/maya/notebook/pulls/12",
               "draft": false, "user": {"login": "theo"},
               "head": {"ref": "feature/tags", "sha": "aaa", "repo": {"full_name": "Maya/Notebook"}}},
              {"number": 13, "title": "WIP: Export", "html_url": "https://codeberg.org/maya/notebook/pulls/13",
               "draft": true, "user": null,
               "head": {"ref": "export", "sha": "bbb", "repo": {"full_name": "maya/notebook"}}},
              {"number": 14, "title": "From a fork", "html_url": "https://codeberg.org/maya/notebook/pulls/14",
               "user": {"login": "rosa"},
               "head": {"ref": "main", "sha": "ccc", "repo": {"full_name": "rosa/notebook"}}},
              {"number": 15, "title": "Its fork was deleted", "html_url": "https://codeberg.org/maya/notebook/pulls/15",
               "user": {"login": "rosa"}, "head": {"ref": "old", "sha": "ddd", "repo": null}}
            ]"#,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        let found = from_repo(raw, &codeberg("maya/notebook"));
        assert_eq!(found.len(), 2);
        let (tags, sha) = &found[0];
        assert_eq!(
            (tags.number, tags.branch.as_str(), sha.as_deref()),
            (12, "feature/tags", Some("aaa"))
        );
        assert_eq!((tags.author.as_str(), tags.forge), ("theo", Forge::Forgejo));
        assert!(found[1].0.draft);
    }

    #[test]
    fn reads_how_a_status_went() {
        assert_eq!(
            status_state("success", "Successful in 18s"),
            Some(CheckState::Success)
        );
        assert_eq!(
            status_state("failure", "Failing after 3m2s"),
            Some(CheckState::Failure)
        );
        assert_eq!(
            status_state("failure", "Has been cancelled"),
            Some(CheckState::Cancelled)
        );
        assert_eq!(
            status_state("pending", "Waiting to run"),
            Some(CheckState::Pending)
        );
        assert_eq!(status_state("skipped", "Has been skipped"), None);
        assert_eq!(status_state("warning", ""), None);
        assert_eq!(status_state("error", ""), Some(CheckState::Failure));
    }
}
