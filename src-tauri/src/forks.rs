//! Your forks on GitHub, GitLab servers, Forgejo servers like Codeberg, and Bitbucket: how
//! far each is behind the repository it was forked from, and syncing one with it. Each server
//! lists its own forks (see `github::forks`, `gitlab::forks`, `forgejo::forks` and
//! `bitbucket::forks`), and compares them, but Bitbucket, whose are compared with git (see
//! [`status_with_git`]). GitHub syncs a fork on its side, and so does Forgejo when the fork's
//! branch has the same name as its original's; otherwise ForgeGIT syncs it with git (see
//! [`sync_with_git`]): it fetches the original's branch and pushes it to the fork's, which
//! only works when the fork has no commits of its own.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::git::Git;
use crate::{bitbucket, forgejo, github, gitlab};

/// At most this many of the original's new commits are listed for a fork: the newest.
pub(crate) const MOST_COMMITS: usize = 20;

/// Which kind of server a fork is on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ForkForge {
    GitHub,
    GitLab,
    /// Codeberg, or another Forgejo (or Gitea) server.
    Forgejo,
    /// Bitbucket Cloud.
    Bitbucket,
}

/// How a fork is synced.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SyncBy {
    /// The server syncs it on its side, as its own Sync fork button does.
    Server,
    /// ForgeGIT fetches the original's branch and pushes it to the fork's, with git.
    Git,
}

/// One of your forks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Fork {
    pub forge: ForkForge,
    /// The server it's on, like "github.com" or "codeberg.org".
    pub server: String,
    /// What to call the server: "GitHub", "GitLab", "Codeberg", or its name.
    pub site: String,
    /// Its number on the server.
    pub id: u64,
    /// The user or organization (on GitLab, a group with its subgroups) it belongs to.
    pub owner: String,
    pub name: String,
    /// The branch that's synced: the fork's default branch.
    pub branch: String,
    pub private: bool,
    /// Its page on the server.
    pub url: String,
    /// The address git fetches it from and pushes to (HTTPS).
    pub git_url: String,
    /// When it last changed, a sync included (ISO 8601).
    pub pushed: Option<String>,
    /// A page on the server comparing its branch with the original's.
    pub compare_url: String,
    pub sync_by: SyncBy,
    /// The repository it's a fork of, on the same server.
    pub parent: ForkParent,
}

/// The repository a fork was forked from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ForkParent {
    pub id: u64,
    pub owner: String,
    pub name: String,
    /// Its default branch, which the fork's branch is compared with.
    pub branch: String,
    pub url: String,
    pub git_url: String,
}

/// Your forks on one server, or why they couldn't be listed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ServerForks {
    pub forge: ForkForge,
    pub server: String,
    pub site: String,
    /// Whether git keeps a sign-in for the server: without one, there's nobody to list forks of.
    pub signed_in: bool,
    /// By name.
    pub forks: Vec<Fork>,
    /// Why they couldn't be listed.
    pub error: Option<String>,
}

/// Your forks on each server: GitHub first, then your GitLab server, your Forgejo ones, and
/// Bitbucket.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Forks {
    pub servers: Vec<ServerForks>,
}

/// How a fork's branch compares with its original's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ForkStatus {
    /// The original's commits that the fork doesn't have yet.
    pub new: u32,
    /// The fork's own commits, which the original doesn't have.
    pub own: u32,
    /// The newest of the new commits, the newest first (at most 20).
    pub commits: Vec<ForkCommit>,
}

/// One of the original's commits that a fork doesn't have.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ForkCommit {
    pub id: String,
    /// Its message's first line.
    pub summary: String,
    pub author: String,
    pub email: String,
    /// When it was written (ISO 8601).
    pub date: String,
}

/// What syncing a fork did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SyncOutcome {
    /// Its branch moved on to the original's: it had nothing of its own.
    FastForward,
    /// The original's commits were merged into it with a merge commit: it had its own.
    Merged,
    /// It already had all of the original's commits.
    UpToDate,
    /// Its own changes clash with the original's, so the server can't sync it by itself.
    Conflict,
    /// It wasn't synced for another reason, which the message says.
    Refused,
}

/// What syncing a fork did, and the server's (or git's) own words about it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ForkSync {
    pub outcome: SyncOutcome,
    pub message: String,
}

/// A commit's message's first line.
pub(crate) fn summary(message: &str) -> String {
    message.lines().next().unwrap_or_default().to_owned()
}

/// Your forks on GitHub, on the GitLab server `gitlab`, on the Forgejo servers `forgejo` and
/// on Bitbucket, asked together. A server that can't be asked says why, beside the others'
/// forks.
pub async fn forks(gitlab: &str, forgejo: &[String]) -> Result<Forks> {
    let github = tauri::async_runtime::spawn(github::forks::forks());
    let gitlab_host = gitlab.to_owned();
    let gitlab =
        tauri::async_runtime::spawn(async move { gitlab::forks::forks(&gitlab_host).await });
    let forgejo: Vec<_> = forgejo
        .iter()
        .map(|host| {
            let host = host.clone();
            tauri::async_runtime::spawn(async move { forgejo::forks::forks(&host).await })
        })
        .collect();
    let bitbucket = tauri::async_runtime::spawn(bitbucket::forks::forks());
    let mut servers = vec![
        github.await.map_err(|e| e.to_string())?,
        gitlab.await.map_err(|e| e.to_string())?,
    ];
    for server in forgejo {
        servers.push(server.await.map_err(|e| e.to_string())?);
    }
    servers.push(bitbucket.await.map_err(|e| e.to_string())?);
    Ok(Forks { servers })
}

/// A server's forks, from listing them: what went wrong is said beside the others' forks.
pub(crate) fn listed(
    forge: ForkForge,
    server: &str,
    site: &str,
    result: Result<Option<Vec<Fork>>>,
) -> ServerForks {
    let (signed_in, mut forks, error) = match result {
        Ok(Some(forks)) => (true, forks, None),
        Ok(None) => (false, Vec::new(), None),
        Err(error) => (true, Vec::new(), Some(error.to_string())),
    };
    forks.sort_by_key(|fork| (fork.name.to_lowercase(), fork.owner.to_lowercase()));
    ServerForks {
        forge,
        server: server.to_owned(),
        site: site.to_owned(),
        signed_in,
        forks,
        error,
    }
}

/// How `fork`'s branch compares with its original's default branch.
pub async fn status(fork: &Fork) -> Result<ForkStatus> {
    match fork.forge {
        ForkForge::GitHub => github::forks::status(fork).await,
        ForkForge::GitLab => gitlab::forks::status(fork).await,
        ForkForge::Forgejo => forgejo::forks::status(fork).await,
        ForkForge::Bitbucket => status_with_git(fork).await,
    }
}

/// Sync `fork`'s branch with its original: on the server when it can, else with git.
pub async fn sync(fork: &Fork) -> Result<ForkSync> {
    match (fork.forge, fork.sync_by) {
        (ForkForge::GitHub, _) => github::forks::sync(fork).await,
        (ForkForge::Forgejo, SyncBy::Server) => match forgejo::forks::sync(fork).await? {
            Some(sync) => Ok(sync),
            // An older server, without Sync fork: git does it.
            None => sync_with_git(fork).await,
        },
        _ => sync_with_git(fork).await,
    }
}

/// Sync `fork` with git, in a folder of its own that's deleted after: fetch the fork's
/// branch (without its files' contents, which pushing doesn't need), then the original's,
/// and push the original's to the fork's when the fork has nothing of its own. Git signs in
/// to the server as it does for any fetch and push, with what its credential helper keeps.
pub async fn sync_with_git(fork: &Fork) -> Result<ForkSync> {
    let fork = fork.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder = scratch_folder();
        std::fs::create_dir_all(&folder)
            .map_err(|e| format!("Couldn't make a folder to sync it in ({e})"))?;
        let result = sync_in(&folder, &fork);
        let _ = std::fs::remove_dir_all(&folder);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How `fork`'s branch compares with its original's, from git, for a server that can't compare
/// two repositories (Bitbucket): both branches are fetched into a folder of their own that's
/// deleted after, with their commits only (no folders or files), and counted there. Git signs
/// in to the server with what its credential helper keeps, as for any fetch.
pub async fn status_with_git(fork: &Fork) -> Result<ForkStatus> {
    let fork = fork.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folder = scratch_folder();
        std::fs::create_dir_all(&folder)
            .map_err(|e| format!("Couldn't make a folder to compare it in ({e})"))?;
        let result = status_in(&folder, &fork);
        let _ = std::fs::remove_dir_all(&folder);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

fn status_in(folder: &std::path::Path, fork: &Fork) -> Result<ForkStatus> {
    let git = Git::find(folder.to_path_buf())?.in_background();
    git.run(&["init", "--bare", "--quiet"])?;
    // The fork's first: fetching the original's after only brings what the fork lacks.
    for (url, branch, to, what) in [
        (
            &fork.git_url,
            &fork.branch,
            FORK_REF,
            format!("{}/{}", fork.owner, fork.name),
        ),
        (
            &fork.parent.git_url,
            &fork.parent.branch,
            ORIGINAL_REF,
            format!("{}/{}", fork.parent.owner, fork.parent.name),
        ),
    ] {
        git.run(&[
            "fetch",
            "--quiet",
            "--no-tags",
            "--filter=tree:0",
            url,
            &format!("+refs/heads/{branch}:{to}"),
        ])
        .map_err(|e| fetch_failed(&what, e))?;
    }
    let count = |range: &str| -> Result<u32> {
        let counted = git.run(&["rev-list", "--count", range])?;
        counted
            .trim()
            .parse()
            .map_err(|_| format!("Git didn't count the commits ({counted})").into())
    };
    let new = count(&format!("{FORK_REF}..{ORIGINAL_REF}"))?;
    let own = count(&format!("{ORIGINAL_REF}..{FORK_REF}"))?;
    let listed = git.run(&[
        "log",
        "--no-show-signature",
        &format!("--max-count={MOST_COMMITS}"),
        "--format=%H%x00%s%x00%an%x00%ae%x00%aI",
        &format!("{FORK_REF}..{ORIGINAL_REF}"),
    ])?;
    let commits = listed
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\0');
            Some(ForkCommit {
                id: parts.next()?.to_owned(),
                summary: parts.next()?.to_owned(),
                author: parts.next()?.to_owned(),
                email: parts.next()?.to_owned(),
                date: parts.next()?.to_owned(),
            })
        })
        .collect();
    Ok(ForkStatus { new, own, commits })
}

fn scratch_folder() -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!(
        "forgegit-fork-sync-{}-{nanos}",
        std::process::id()
    ))
}

/// The refs the two branches are fetched to.
const FORK_REF: &str = "refs/fork";
const ORIGINAL_REF: &str = "refs/original";

fn sync_in(folder: &std::path::Path, fork: &Fork) -> Result<ForkSync> {
    let git = Git::find(folder.to_path_buf())?.in_background();
    git.run(&["init", "--bare", "--quiet"])?;
    let fork_branch = format!("+refs/heads/{}:{FORK_REF}", fork.branch);
    let original_branch = format!("+refs/heads/{}:{ORIGINAL_REF}", fork.parent.branch);
    git.run(&[
        "fetch",
        "--quiet",
        "--no-tags",
        "--filter=blob:none",
        &fork.git_url,
        &fork_branch,
    ])
    .map_err(|e| fetch_failed(&format!("{}/{}", fork.owner, fork.name), e))?;
    git.run(&[
        "fetch",
        "--quiet",
        "--no-tags",
        &fork.parent.git_url,
        &original_branch,
    ])
    .map_err(|e| fetch_failed(&format!("{}/{}", fork.parent.owner, fork.parent.name), e))?;
    let rev =
        |name: &str| -> Result<String> { Ok(git.run(&["rev-parse", name])?.trim().to_owned()) };
    let (mine, theirs) = (rev(FORK_REF)?, rev(ORIGINAL_REF)?);
    let contains = |ancestor: &str, of: &str| -> Result<bool> {
        Ok(git
            .run_status(&["merge-base", "--is-ancestor", ancestor, of])?
            .0
            == Some(0))
    };
    if contains(&theirs, &mine)? {
        return Ok(ForkSync {
            outcome: SyncOutcome::UpToDate,
            message: String::new(),
        });
    }
    if !contains(&mine, &theirs)? {
        return Ok(ForkSync {
            outcome: SyncOutcome::Refused,
            message: format!(
                "It has commits of its own, so it can't move straight on to the original's, and {} can't merge them by itself. Merge {}/{} into it in a clone.",
                fork.site, fork.parent.owner, fork.parent.name
            ),
        });
    }
    // Not forced: if the fork's branch moved meanwhile, the push is refused.
    let target = format!("{theirs}:refs/heads/{}", fork.branch);
    git.run(&["push", "--quiet", "--no-verify", &fork.git_url, &target])
        .map_err(|e| {
            Error::Message(format!(
                "Git couldn't push to {}/{} on {}: {}",
                fork.owner,
                fork.name,
                fork.site,
                e.to_string().trim_end_matches('.')
            ))
        })?;
    Ok(ForkSync {
        outcome: SyncOutcome::FastForward,
        message: format!(
            "Pushed {}/{}'s {} to {}.",
            fork.parent.owner, fork.parent.name, fork.parent.branch, fork.branch
        ),
    })
}

fn fetch_failed(what: &str, error: Error) -> Error {
    Error::Message(format!(
        "Git couldn't fetch {what}: {}",
        error.to_string().trim_end_matches('.')
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn fork_at(url: &str) -> Fork {
        Fork {
            forge: ForkForge::GitLab,
            server: "gitlab.com".into(),
            site: "GitLab".into(),
            id: 2,
            owner: "rosa-bell".into(),
            name: "notebook-sync".into(),
            branch: "main".into(),
            private: false,
            url: String::new(),
            git_url: url.into(),
            pushed: None,
            compare_url: String::new(),
            sync_by: SyncBy::Git,
            parent: ForkParent {
                id: 1,
                owner: "mayachen".into(),
                name: "notebook-sync".into(),
                branch: "main".into(),
                url: String::new(),
                git_url: String::new(),
            },
        }
    }

    /// Run git in `at`, as Maya, returning what it printed.
    fn git(at: &std::path::Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(at)
            .env("GIT_AUTHOR_NAME", "Maya Chen")
            .env("GIT_AUTHOR_EMAIL", "maya@example.com")
            .env("GIT_COMMITTER_NAME", "Maya Chen")
            .env("GIT_COMMITTER_EMAIL", "maya@example.com")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_owned()
    }

    /// A commit on top of `parent` (or a first one), in the work repository at `work`.
    fn commit(work: &std::path::Path, parent: Option<&str>, message: &str) -> String {
        let tree = git(work, &["write-tree"]);
        let mut args = vec!["commit-tree", tree.as_str(), "-m", message];
        if let Some(parent) = parent {
            args.extend(["-p", parent]);
        }
        git(work, &args)
    }

    #[test]
    fn syncs_a_fork_with_git_only_when_it_has_nothing_of_its_own() {
        let dir = scratch_folder();
        let (work, original, copy) = (
            dir.join("work"),
            dir.join("original.git"),
            dir.join("fork.git"),
        );
        for repo in [&original, &copy] {
            std::fs::create_dir_all(repo).unwrap();
            git(repo, &["init", "--bare", "--quiet"]);
        }
        std::fs::create_dir_all(&work).unwrap();
        git(&work, &["init", "--quiet"]);
        let push = |repo: &std::path::Path, commit: &str| {
            git(
                &work,
                &[
                    "push",
                    "--quiet",
                    "--force",
                    &repo.to_string_lossy(),
                    &format!("{commit}:refs/heads/main"),
                ],
            );
        };
        let first = commit(&work, None, "First");
        push(&original, &first);
        push(&copy, &first);
        let second = commit(&work, Some(&first), "Second");
        push(&original, &second);

        let mut fork = fork_at(&copy.to_string_lossy());
        fork.parent.git_url = original.to_string_lossy().into_owned();
        let sync = |name: &str| {
            let folder = dir.join(name);
            std::fs::create_dir_all(&folder).unwrap();
            sync_in(&folder, &fork).unwrap()
        };
        // Behind, with nothing of its own: it moves on to the original's commit.
        assert_eq!(sync("a").outcome, SyncOutcome::FastForward);
        assert_eq!(git(&copy, &["rev-parse", "main"]), second);
        assert_eq!(sync("b").outcome, SyncOutcome::UpToDate);
        // With a commit of its own, it's left as it is.
        let own = commit(&work, Some(&second), "Its own");
        push(&copy, &own);
        push(&original, &commit(&work, Some(&second), "Third"));
        let refused = sync("c");
        assert_eq!(refused.outcome, SyncOutcome::Refused);
        assert!(
            refused.message.contains("commits of its own"),
            "{}",
            refused.message
        );
        assert_eq!(git(&copy, &["rev-parse", "main"]), own);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn compares_a_fork_with_its_original_with_git() {
        let dir = scratch_folder();
        let (work, original, copy) = (
            dir.join("work"),
            dir.join("original.git"),
            dir.join("fork.git"),
        );
        for repo in [&original, &copy] {
            std::fs::create_dir_all(repo).unwrap();
            git(repo, &["init", "--bare", "--quiet"]);
        }
        std::fs::create_dir_all(&work).unwrap();
        git(&work, &["init", "--quiet"]);
        let push = |repo: &std::path::Path, commit: &str| {
            git(
                &work,
                &[
                    "push",
                    "--quiet",
                    "--force",
                    &repo.to_string_lossy(),
                    &format!("{commit}:refs/heads/main"),
                ],
            );
        };
        let first = commit(&work, None, "First");
        push(&original, &first);
        push(&copy, &first);

        let mut fork = fork_at(&copy.to_string_lossy());
        fork.forge = ForkForge::Bitbucket;
        fork.parent.git_url = original.to_string_lossy().into_owned();
        let status = |name: &str| {
            let folder = dir.join(name);
            std::fs::create_dir_all(&folder).unwrap();
            status_in(&folder, &fork).unwrap()
        };
        let same = status("a");
        assert_eq!((same.new, same.own, same.commits.len()), (0, 0, 0));

        // Two new commits on the original, and one of the fork's own.
        let second = commit(&work, Some(&first), "Second\n\nWhy it changed.");
        let third = commit(&work, Some(&second), "Third");
        push(&original, &third);
        push(&copy, &commit(&work, Some(&first), "Its own"));
        let behind = status("b");
        assert_eq!((behind.new, behind.own), (2, 1));
        let summaries: Vec<_> = behind.commits.iter().map(|c| c.summary.as_str()).collect();
        assert_eq!(summaries, ["Third", "Second"]);
        assert_eq!(behind.commits[0].id, third);
        assert_eq!(
            (
                behind.commits[0].author.as_str(),
                behind.commits[0].email.as_str()
            ),
            ("Maya Chen", "maya@example.com")
        );
        assert!(
            behind.commits[0].date.starts_with("20"),
            "{}",
            behind.commits[0].date
        );

        // A branch that isn't there says which repository it couldn't fetch.
        fork.branch = "gone".into();
        let folder = dir.join("c");
        std::fs::create_dir_all(&folder).unwrap();
        let error = status_in(&folder, &fork).unwrap_err().to_string();
        assert!(
            error.contains("Git couldn't fetch rosa-bell/notebook-sync"),
            "{error}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn says_what_a_servers_listing_came_to() {
        let signed_out = listed(ForkForge::GitLab, "gitlab.com", "GitLab", Ok(None));
        assert!(!signed_out.signed_in && signed_out.forks.is_empty() && signed_out.error.is_none());
        let failed = listed(
            ForkForge::GitLab,
            "gitlab.com",
            "GitLab",
            Err("GitLab said no.".into()),
        );
        assert_eq!(failed.error.as_deref(), Some("GitLab said no."));
        let mut b = fork_at("b");
        b.name = "Beta".into();
        let mut a = fork_at("a");
        a.name = "alpha".into();
        let sorted = listed(
            ForkForge::GitLab,
            "gitlab.com",
            "GitLab",
            Ok(Some(vec![b, a])),
        );
        assert_eq!(sorted.forks[0].name, "alpha");
    }
}
