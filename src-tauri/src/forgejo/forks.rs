//! Your forks on Codeberg and other Forgejo servers, how far each is behind the repository
//! it was forked from, and syncing one with it. Forgejo syncs a fork's branch on its side
//! (its Sync fork) when the branch has the same name as the original's and nothing of its
//! own; otherwise, and on servers too old to have it, it's synced with git (see
//! `crate::forks::sync_with_git`).

use reqwest::Method;
use serde::Deserialize;

use super::{request, site_name};
use crate::accounts::{LOOKUP, MOST_PAGES, git};
use crate::error::{Error, Result};
use crate::forks::{
    Fork, ForkCommit, ForkForge, ForkParent, ForkStatus, ForkSync, MOST_COMMITS, ServerForks,
    SyncBy, SyncOutcome, listed, summary,
};
use crate::git::Credential;
use crate::github::client;
use crate::requests::error_message;

/// Repositories are listed this many at a time (most servers give no more).
const PAGE: usize = super::PAGE;

#[derive(Deserialize)]
struct RawRepo {
    id: u64,
    name: String,
    owner: RawOwner,
    #[serde(default)]
    default_branch: String,
    #[serde(default)]
    private: bool,
    html_url: String,
    clone_url: String,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    fork: bool,
    #[serde(default)]
    parent: Option<Box<RawRepo>>,
}

#[derive(Deserialize)]
struct RawOwner {
    login: String,
}

#[derive(Deserialize)]
struct RawComparison {
    #[serde(default)]
    total_commits: u32,
    #[serde(default)]
    commits: Vec<RawCommit>,
}

#[derive(Deserialize)]
struct RawCommit {
    sha: String,
    commit: RawCommitInfo,
}

#[derive(Deserialize)]
struct RawCommitInfo {
    #[serde(default)]
    message: String,
    author: Option<RawSignature>,
}

#[derive(Deserialize)]
struct RawSignature {
    #[serde(default)]
    name: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    date: String,
}

/// Everything but letters, digits, `-._~` and `/` written as %XX, for a branch in a path.
fn path_branch(branch: &str) -> String {
    let mut out = String::new();
    for byte in branch.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// One of your repositories, as a fork: None when it isn't one.
fn fork_from(raw: RawRepo, host: &str) -> Option<Fork> {
    if !raw.fork {
        return None;
    }
    let parent = *raw.parent?;
    if raw.default_branch.is_empty() || parent.default_branch.is_empty() {
        return None;
    }
    let compare_url = format!(
        "{}/compare/{}...{}:{}",
        raw.html_url,
        path_branch(&raw.default_branch),
        parent.owner.login,
        path_branch(&parent.default_branch)
    );
    // Forgejo's Sync fork syncs a branch with the original's of the same name.
    let sync_by = if raw.default_branch == parent.default_branch {
        SyncBy::Server
    } else {
        SyncBy::Git
    };
    Some(Fork {
        forge: ForkForge::Forgejo,
        server: host.to_owned(),
        site: site_name(host),
        id: raw.id,
        owner: raw.owner.login,
        name: raw.name,
        branch: raw.default_branch,
        private: raw.private,
        url: raw.html_url,
        git_url: raw.clone_url,
        pushed: raw.updated_at,
        compare_url,
        sync_by,
        parent: ForkParent {
            id: parent.id,
            owner: parent.owner.login,
            name: parent.name,
            branch: parent.default_branch,
            url: parent.html_url,
            git_url: parent.clone_url,
        },
    })
}

/// A comparison's commits, as a fork's new ones: Forgejo lists them newest first.
fn status_from(new: RawComparison, own: &RawComparison) -> ForkStatus {
    let commits = new
        .commits
        .into_iter()
        .take(MOST_COMMITS)
        .map(|commit| {
            let author = commit.commit.author;
            ForkCommit {
                id: commit.sha,
                summary: summary(&commit.commit.message),
                author: author.as_ref().map(|a| a.name.clone()).unwrap_or_default(),
                email: author.as_ref().map(|a| a.email.clone()).unwrap_or_default(),
                date: author.map(|a| a.date).unwrap_or_default(),
            }
        })
        .collect();
    ForkStatus {
        new: new.total_commits,
        own: own.total_commits,
        commits,
    }
}

/// What the server's answer to syncing a fork means: None when it has no Sync fork (an
/// older server), so git should do it.
fn sync_from(status: u16, body: &serde_json::Value, site: &str) -> Option<ForkSync> {
    let said = error_message(body).or_else(|| body["message"].as_str().map(str::to_owned));
    match status {
        200..=299 => Some(ForkSync {
            outcome: SyncOutcome::FastForward,
            message: String::new(),
        }),
        404 | 405 => None,
        // It has commits of its own, or is archived.
        400 => Some(ForkSync {
            outcome: SyncOutcome::Refused,
            message: format!(
                "{site} can't sync it by itself: it has commits of its own. Merge the original into it in a clone."
            ),
        }),
        401 | 403 => Some(ForkSync {
            outcome: SyncOutcome::Refused,
            message: format!(
                "{site} didn't let you sync it ({}). The sign-in git keeps may not be allowed to write to it.",
                said.unwrap_or_else(|| status.to_string())
            ),
        }),
        _ => Some(ForkSync {
            outcome: SyncOutcome::Refused,
            message: said.unwrap_or_else(|| format!("{site} said {status}.")),
        }),
    }
}

/// The sign-in git keeps for `host`, if it keeps one.
async fn kept(host: &str) -> Result<Option<Credential>> {
    let host = host.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, Error>(git()?.fill_credential(&host, false, LOOKUP))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A GET from the server's API, read as `T`; `what` says what was asked, for the error.
async fn get<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    sign_in: &Credential,
    site: &str,
    what: &str,
) -> Result<T> {
    let response = request(client, Method::GET, url, Some(sign_in))
        .send()
        .await
        .map_err(|e| format!("Couldn't reach {site} ({e})"))?;
    let status = response.status();
    if status.as_u16() == 401 {
        return Err(format!(
            "{site} didn't accept the sign-in git keeps: sign in again in Settings."
        )
        .into());
    }
    if !status.is_success() {
        let body: serde_json::Value = response.json().await.unwrap_or_default();
        let said = error_message(&body).unwrap_or_else(|| status.as_u16().to_string());
        return Err(format!("{site} didn't {what} ({said}).").into());
    }
    response
        .json()
        .await
        .map_err(|e| format!("Couldn't read {site}'s answer ({e})").into())
}

/// Your forks on the Forgejo server `host`.
pub async fn forks(host: &str) -> ServerForks {
    let site = site_name(host);
    listed(ForkForge::Forgejo, host, &site, listing(host, &site).await)
}

async fn listing(host: &str, site: &str) -> Result<Option<Vec<Fork>>> {
    let Some(sign_in) = kept(host).await? else {
        return Ok(None);
    };
    let client = client()?;
    let mut forks = Vec::new();
    // As many as GitHub's and GitLab's lists, at the server's page size.
    let pages = MOST_PAGES as usize * 100 / PAGE;
    for page in 1..=pages {
        let url = format!("https://{host}/api/v1/user/repos?limit={PAGE}&page={page}");
        let raw: Vec<RawRepo> =
            get(&client, &url, &sign_in, site, "list your repositories").await?;
        let full = raw.len() == PAGE;
        forks.extend(raw.into_iter().filter_map(|repo| fork_from(repo, host)));
        if !full {
            break;
        }
    }
    Ok(Some(forks))
}

/// How `fork`'s branch compares with its original's: the original's commits it doesn't
/// have (asked of the fork), and its own (asked of the original).
pub async fn status(fork: &Fork) -> Result<ForkStatus> {
    let sign_in = kept(&fork.server)
        .await?
        .ok_or_else(|| format!("Sign in to {} in Settings to see your forks.", fork.site))?;
    let client = client()?;
    let compare = |owner: &str, name: &str, base: &str, head_owner: &str, head: &str| {
        format!(
            "https://{}/api/v1/repos/{owner}/{name}/compare/{}...{head_owner}:{}?verification=false&files=false",
            fork.server,
            path_branch(base),
            path_branch(head)
        )
    };
    let what = format!("compare it with {}/{}", fork.parent.owner, fork.parent.name);
    let new: RawComparison = get(
        &client,
        &compare(
            &fork.owner,
            &fork.name,
            &fork.branch,
            &fork.parent.owner,
            &fork.parent.branch,
        ),
        &sign_in,
        &fork.site,
        &what,
    )
    .await?;
    let own: RawComparison = get(
        &client,
        &compare(
            &fork.parent.owner,
            &fork.parent.name,
            &fork.parent.branch,
            &fork.owner,
            &fork.branch,
        ),
        &sign_in,
        &fork.site,
        &what,
    )
    .await?;
    Ok(status_from(new, &own))
}

/// Sync `fork`'s branch with its original's on the server, as its Sync fork button does;
/// None when the server has no Sync fork.
pub async fn sync(fork: &Fork) -> Result<Option<ForkSync>> {
    let sign_in = kept(&fork.server)
        .await?
        .ok_or_else(|| format!("Sign in to {} in Settings to sync your forks.", fork.site))?;
    let url = format!(
        "https://{}/api/v1/repos/{}/{}/sync_fork/{}",
        fork.server,
        fork.owner,
        fork.name,
        path_branch(&fork.branch)
    );
    let response = request(&client()?, Method::POST, &url, Some(&sign_in))
        .send()
        .await
        .map_err(|e| format!("Couldn't reach {} ({e})", fork.site))?;
    let status = response.status().as_u16();
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    Ok(sync_from(status, &body, &fork.site))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn repo(name: &str, owner: &str, branch: &str) -> serde_json::Value {
        json!({
            "id": 5,
            "name": name,
            "owner": { "login": owner },
            "default_branch": branch,
            "private": false,
            "html_url": format!("https://codeberg.org/{owner}/{name}"),
            "clone_url": format!("https://codeberg.org/{owner}/{name}.git"),
            "updated_at": "2026-11-20T08:00:00Z",
            "fork": false,
        })
    }

    #[test]
    fn reads_a_fork_and_how_it_syncs() {
        let mut raw = repo("glyphs", "rosa-bell", "main");
        raw["fork"] = json!(true);
        raw["parent"] = repo("glyphs", "ferns", "main");
        let fork = fork_from(serde_json::from_value(raw.clone()).unwrap(), "codeberg.org").unwrap();
        assert_eq!(
            (fork.forge, fork.site.as_str()),
            (ForkForge::Forgejo, "Codeberg")
        );
        assert_eq!(fork.sync_by, SyncBy::Server);
        assert_eq!(fork.parent.owner, "ferns");
        assert_eq!(
            fork.compare_url,
            "https://codeberg.org/rosa-bell/glyphs/compare/main...ferns:main"
        );
        // Branches with different names: Forgejo can't sync it, git does.
        raw["parent"]["default_branch"] = json!("trunk");
        let fork = fork_from(serde_json::from_value(raw).unwrap(), "git.example.org").unwrap();
        assert_eq!(
            (fork.sync_by, fork.site.as_str()),
            (SyncBy::Git, "git.example.org")
        );
        // A repository that isn't a fork.
        assert!(
            fork_from(
                serde_json::from_value(repo("notes", "rosa-bell", "main")).unwrap(),
                "codeberg.org"
            )
            .is_none()
        );
    }

    #[test]
    fn counts_new_and_own_commits() {
        let new: RawComparison = serde_json::from_value(json!({
            "total_commits": 30,
            "commits": (1..=30).rev().map(|n| json!({
                "sha": format!("{n:040}"),
                "commit": { "message": format!("Change {n}\n\nWhy."), "author": { "name": "Fern", "email": "fern@example.com", "date": "2026-11-01T00:00:00Z" } },
            })).collect::<Vec<_>>(),
        }))
        .unwrap();
        let own: RawComparison =
            serde_json::from_value(json!({ "total_commits": 2, "commits": [] })).unwrap();
        let status = status_from(new, &own);
        assert_eq!(
            (status.new, status.own, status.commits.len()),
            (30, 2, MOST_COMMITS)
        );
        assert_eq!(status.commits[0].summary, "Change 30");
    }

    #[test]
    fn says_what_syncing_did() {
        let said = |status: u16| sync_from(status, &json!({ "message": "NotAllowed" }), "Codeberg");
        assert_eq!(said(204).unwrap().outcome, SyncOutcome::FastForward);
        assert_eq!(said(400).unwrap().outcome, SyncOutcome::Refused);
        assert!(said(403).unwrap().message.contains("may not be allowed"));
        // An older server, without Sync fork: git syncs it.
        assert!(said(404).is_none());
    }
}
