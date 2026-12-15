//! Your forks on a GitLab server, and how far each is behind the project it was forked from.
//! GitLab's API can't sync a fork (its Update fork button is only on its pages), so they're
//! synced with git (see `crate::forks::sync_with_git`).

use serde::Deserialize;

use super::encode_path;
use crate::accounts::{MOST_PAGES, gitlab_get, gitlab_host, gitlab_user, stored_token};
use crate::error::Result;
use crate::forks::{
    Fork, ForkCommit, ForkForge, ForkParent, ForkStatus, MOST_COMMITS, ServerForks, SyncBy, listed,
    summary,
};
use crate::github::client;

#[derive(Deserialize)]
struct RawProject {
    id: u64,
    path: String,
    namespace: RawNamespace,
    #[serde(default)]
    default_branch: Option<String>,
    #[serde(default)]
    visibility: Option<String>,
    web_url: String,
    http_url_to_repo: String,
    #[serde(default)]
    last_activity_at: Option<String>,
    #[serde(default)]
    forked_from_project: Option<RawParent>,
}

#[derive(Deserialize)]
struct RawNamespace {
    full_path: String,
}

#[derive(Deserialize)]
struct RawParent {
    id: u64,
    path: String,
    namespace: RawNamespace,
    #[serde(default)]
    default_branch: Option<String>,
    web_url: String,
    http_url_to_repo: String,
}

#[derive(Deserialize)]
struct RawComparison {
    #[serde(default)]
    commits: Vec<RawCommit>,
}

#[derive(Deserialize)]
struct RawCommit {
    id: String,
    #[serde(default)]
    message: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    author_name: String,
    #[serde(default)]
    author_email: String,
    #[serde(default)]
    authored_date: String,
}

/// One of your projects, as a fork: None when it isn't one (or either is empty).
fn fork_from(raw: RawProject, host: &str) -> Option<Fork> {
    let parent = raw.forked_from_project?;
    let branch = raw.default_branch?;
    let parent_branch = parent.default_branch?;
    // On the original's page: what it has that the fork's branch doesn't.
    let compare_url = format!(
        "{}/-/compare/{}...{}?from_project_id={}",
        parent.web_url,
        encode_path(&branch),
        encode_path(&parent_branch),
        raw.id
    );
    Some(Fork {
        forge: ForkForge::GitLab,
        server: host.to_owned(),
        site: "GitLab".to_owned(),
        id: raw.id,
        owner: raw.namespace.full_path,
        name: raw.path,
        branch,
        private: raw.visibility.as_deref() != Some("public"),
        url: raw.web_url,
        git_url: raw.http_url_to_repo,
        pushed: raw.last_activity_at,
        compare_url,
        sync_by: SyncBy::Git,
        parent: ForkParent {
            id: parent.id,
            owner: parent.namespace.full_path,
            name: parent.path,
            branch: parent_branch,
            url: parent.web_url,
            git_url: parent.http_url_to_repo,
        },
    })
}

/// The commits in a comparison, as a fork's new ones: GitLab lists them oldest first, so the
/// newest are at the end.
fn commits_from(raw: RawComparison) -> (u32, Vec<ForkCommit>) {
    let count = raw.commits.len() as u32;
    let commits = raw
        .commits
        .into_iter()
        .rev()
        .take(MOST_COMMITS)
        .map(|commit| ForkCommit {
            summary: if commit.title.is_empty() {
                summary(&commit.message)
            } else {
                commit.title
            },
            id: commit.id,
            author: commit.author_name,
            email: commit.author_email,
            date: commit.authored_date,
        })
        .collect();
    (count, commits)
}

/// The token git keeps for `host`, and whether GitLab takes it as a bearer token; None when
/// git keeps none.
async fn sign_in(client: &reqwest::Client, host: &str) -> Result<Option<(String, bool)>> {
    let Some(token) = stored_token(host, None).await? else {
        return Ok(None);
    };
    let (_, bearer) = gitlab_user(client, host, &token)
        .await?
        .ok_or("GitLab didn't accept the token git keeps: sign in again in Settings.")?;
    Ok(Some((token, bearer)))
}

/// A GET from GitLab's API, read as `T`; `what` says what was asked, for the error.
async fn get<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    (token, bearer): (&str, bool),
    what: &str,
) -> Result<T> {
    let response = gitlab_get(client, url, token, bearer).await?;
    let status = response.status();
    if !status.is_success() {
        let body: serde_json::Value = response.json().await.unwrap_or_default();
        let said =
            crate::requests::error_message(&body).unwrap_or_else(|| status.as_u16().to_string());
        return Err(format!("GitLab didn't {what} ({said}).").into());
    }
    response
        .json()
        .await
        .map_err(|e| format!("Couldn't read GitLab's answer ({e})").into())
}

/// Your forks on the GitLab server `host`: the projects you own that are forks.
pub async fn forks(host: &str) -> ServerForks {
    let host = gitlab_host(host).unwrap_or_else(|_| host.to_owned());
    listed(ForkForge::GitLab, &host, "GitLab", listing(&host).await)
}

async fn listing(host: &str) -> Result<Option<Vec<Fork>>> {
    let client = client()?;
    let Some((token, bearer)) = sign_in(&client, host).await? else {
        return Ok(None);
    };
    let mut forks = Vec::new();
    for page in 1..=MOST_PAGES {
        let url = format!(
            "https://{host}/api/v4/projects?owned=true&archived=false&per_page=100&page={page}"
        );
        let raw: Vec<RawProject> =
            get(&client, &url, (&token, bearer), "list your projects").await?;
        let full = raw.len() == 100;
        forks.extend(
            raw.into_iter()
                .filter_map(|project| fork_from(project, host)),
        );
        if !full {
            break;
        }
    }
    Ok(Some(forks))
}

/// How `fork`'s branch compares with its original's: the original's commits it doesn't
/// have (asked of the original), and its own (asked of the fork).
pub async fn status(fork: &Fork) -> Result<ForkStatus> {
    let client = client()?;
    let (token, bearer) = sign_in(&client, &fork.server)
        .await?
        .ok_or("Sign in to GitLab in Settings to see your forks.")?;
    let compare = |project: u64, from: &str, to: &str, from_project: u64| {
        format!(
            "https://{}/api/v4/projects/{project}/repository/compare?from={}&to={}&from_project_id={from_project}&straight=false",
            fork.server,
            encode_path(from),
            encode_path(to)
        )
    };
    let what = format!("compare it with {}/{}", fork.parent.owner, fork.parent.name);
    let new: RawComparison = get(
        &client,
        &compare(fork.parent.id, &fork.branch, &fork.parent.branch, fork.id),
        (&token, bearer),
        &what,
    )
    .await?;
    let own: RawComparison = get(
        &client,
        &compare(fork.id, &fork.parent.branch, &fork.branch, fork.parent.id),
        (&token, bearer),
        &what,
    )
    .await?;
    let (new, commits) = commits_from(new);
    Ok(ForkStatus {
        new,
        own: own.commits.len() as u32,
        commits,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn project(parent: Option<serde_json::Value>) -> RawProject {
        let mut page = json!({
            "id": 41,
            "path": "tidewater",
            "namespace": { "full_path": "rosa-bell" },
            "default_branch": "develop",
            "visibility": "private",
            "web_url": "https://gitlab.com/rosa-bell/tidewater",
            "http_url_to_repo": "https://gitlab.com/rosa-bell/tidewater.git",
            "last_activity_at": "2026-11-02T10:00:00Z",
        });
        if let Some(parent) = parent {
            page["forked_from_project"] = parent;
        }
        serde_json::from_value(page).unwrap()
    }

    #[test]
    fn reads_a_fork_and_the_project_it_was_forked_from() {
        let parent = json!({
            "id": 12,
            "path": "tidewater",
            "namespace": { "full_path": "kai-okafor/tools" },
            "default_branch": "main",
            "web_url": "https://gitlab.com/kai-okafor/tools/tidewater",
            "http_url_to_repo": "https://gitlab.com/kai-okafor/tools/tidewater.git",
        });
        let fork = fork_from(project(Some(parent)), "gitlab.com").unwrap();
        assert_eq!((fork.forge, fork.sync_by), (ForkForge::GitLab, SyncBy::Git));
        assert_eq!(
            (
                fork.owner.as_str(),
                fork.name.as_str(),
                fork.branch.as_str(),
                fork.private
            ),
            ("rosa-bell", "tidewater", "develop", true)
        );
        assert_eq!(
            (
                fork.parent.owner.as_str(),
                fork.parent.branch.as_str(),
                fork.parent.id
            ),
            ("kai-okafor/tools", "main", 12)
        );
        assert_eq!(fork.git_url, "https://gitlab.com/rosa-bell/tidewater.git");
        assert_eq!(
            fork.compare_url,
            "https://gitlab.com/kai-okafor/tools/tidewater/-/compare/develop...main?from_project_id=41"
        );
        // A project that isn't a fork has nothing it was forked from.
        assert!(fork_from(project(None), "gitlab.com").is_none());
    }

    #[test]
    fn lists_the_newest_new_commits_first() {
        let raw: RawComparison = serde_json::from_value(json!({
            "commits": (1..=25).map(|n| json!({
                "id": format!("{n:040}"),
                "title": format!("Change {n}"),
                "message": format!("Change {n}\n\nWhy."),
                "author_name": "Kai Okafor",
                "author_email": "kai@example.com",
                "authored_date": format!("2026-11-{n:02}T10:00:00Z"),
            })).collect::<Vec<_>>(),
        }))
        .unwrap();
        let (count, commits) = commits_from(raw);
        assert_eq!(count, 25);
        assert_eq!(commits.len(), MOST_COMMITS);
        assert_eq!(commits[0].summary, "Change 25");
        assert_eq!(commits[0].author, "Kai Okafor");
    }
}
