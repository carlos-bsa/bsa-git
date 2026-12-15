//! Loading a repository: its history laid out as a graph, its refs, and (optionally) its
//! uncommitted changes, as one snapshot for the frontend.

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::path::Path;

use gix::ObjectId;
use gix::bstr::ByteSlice;
use gix::revision::walk::Sorting;
use gix::traverse::commit::simple::CommitTimeOrder;
use serde::Serialize;
use ts_rs::TS;

use super::open;
use super::operation::{Operation, operation};
use super::refs::{
    HiddenRef, RefKind, RefLabel, Upstream, collect_refs, gone_branches, last_fetched, upstream,
    web_remotes,
};
use super::status::{WorktreeStatus, worktree_status};
use crate::error::{Error, Result};
use crate::graph;
use crate::graph::{GraphRow, Node};
use crate::links::WebRemote;

mod paths;

/// Upper bound for a single load, to keep the UI responsive on huge repositories.
pub const MAX_LIMIT: usize = 200_000;

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RepoSnapshot {
    /// The repository's working directory (or git directory for bare repositories).
    pub path: String,
    pub name: String,
    /// `true` for a repository without a working tree.
    pub bare: bool,
    /// The checked out branch, or `None` when HEAD is detached or unborn.
    pub head_branch: Option<String>,
    /// The remote branch the checked-out branch pulls from, if it has one.
    pub upstream: Option<Upstream>,
    /// Names of the configured remotes, like `origin`.
    pub remotes: Vec<String>,
    /// A merge, rebase, cherry-pick or revert that stopped, usually because of conflicts.
    pub operation: Option<Operation>,
    /// A bisect under way.
    pub bisect: Option<super::Bisect>,
    /// Only the checked-out branch's own history (first parents) was loaded.
    pub first_parent: bool,
    pub head_commit: Option<String>,
    /// Commits, plus a row for uncommitted changes and one for each stash.
    pub commits: Vec<CommitRow>,
    /// Uncommitted changes, or `None` when the working tree is clean (or there is none).
    pub worktree: Option<WorktreeStatus>,
    /// The number of graph columns needed to draw every row.
    pub lane_count: u16,
    /// `true` when there are more commits than were loaded.
    pub truncated: bool,
    /// Branches, remote branches and tags left out of the graph because they're hidden
    /// (or not soloed), so they can still be listed and shown again.
    pub hidden_refs: Vec<HiddenRef>,
    /// Remotes whose repository has a web page.
    pub web_remotes: Vec<WebRemote>,
    /// The name and email address commits are made with here (`user.name`, `user.email`).
    pub user: Option<Identity>,
    /// When the repository was last fetched from (seconds since the Unix epoch).
    pub last_fetched: Option<i64>,
    /// Local branches whose remote branch was deleted (typically merged pull requests),
    /// apart from the checked-out branch and long-lived ones like main.
    pub gone_branches: Vec<String>,
    /// After a squash merge: the message prepared for committing it.
    pub squash_message: Option<String>,
    /// For a repository inside WSL (on Windows): where it is there, and its git.
    pub wsl: Option<WslRepository>,
    /// Only the commits that changed these paths were loaded (a file's history on its own).
    pub paths: Vec<String>,
    /// With `paths`: the commits that branches, tags and stashes point to that aren't
    /// rows, so they can still be listed. They're not drawn.
    pub unlisted: Vec<CommitRow>,
}

/// A repository inside WSL, the Windows Subsystem for Linux, whose git is the one installed
/// in its distribution.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WslRepository {
    /// The distribution it's in, like "Debian".
    pub distro: String,
    /// Its folder there, like "/home/sam/notebook".
    pub path: String,
    /// The version of git installed in the distribution. None when it has none, and
    /// Windows' own git runs instead, if there is one.
    pub git: Option<String>,
}

/// The name and email address commits are made with (`user.name`, `user.email`).
#[derive(Clone, Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CommitRow {
    /// The commit id, or [`WORKTREE_ID`] for the uncommitted changes row.
    pub id: String,
    pub kind: RowKind,
    pub summary: String,
    pub author_name: String,
    pub author_email: String,
    /// Author time, in seconds since the Unix epoch.
    pub time: i64,
    /// Commit time, in seconds since the Unix epoch.
    pub commit_time: i64,
    pub parents: Vec<String>,
    pub refs: Vec<RefLabel>,
    pub graph: GraphRow,
}

/// The id of the row that stands for uncommitted changes.
pub const WORKTREE_ID: &str = "worktree";

/// What a row in the graph stands for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum RowKind {
    Commit,
    /// A stash entry, drawn on top of the commit it was made from.
    Stash,
    /// Uncommitted changes in the working tree, drawn on top of `HEAD`.
    Worktree,
}

/// What to load.
#[derive(Debug, Clone, Default)]
pub struct LoadOptions {
    /// At most this many commits.
    pub limit: usize,
    /// Read uncommitted changes. That can take a while in large working trees, so the
    /// app first loads without them.
    pub include_status: bool,
    /// Only the checked-out branch's own history: HEAD and its first parents.
    pub first_parent: bool,
    /// Full names of branches, remote branches and tags to leave out, like `refs/heads/old`.
    pub hidden: Vec<String>,
    /// When not empty, only these refs (and the checked-out branch) are shown.
    pub solo: Vec<String>,
    /// When not empty, only the commits that changed these paths (relative to the
    /// working tree), drawn with git's simplified history.
    pub paths: Vec<String>,
}

/// Load up to `limit` of the most recent commits reachable from any branch, tag or HEAD,
/// plus stashes, and optionally uncommitted changes.
pub fn load(path: &Path, limit: usize, include_status: bool) -> Result<RepoSnapshot, Error> {
    load_with(
        path,
        LoadOptions {
            limit,
            include_status,
            ..LoadOptions::default()
        },
    )
}

pub fn load_with(path: &Path, options: LoadOptions) -> Result<RepoSnapshot, Error> {
    let LoadOptions {
        limit,
        include_status,
        first_parent,
        hidden,
        solo,
        paths,
    } = options;
    let repo = open(path)?;
    let limit = limit.clamp(1, MAX_LIMIT);

    let location = repo.workdir().unwrap_or_else(|| repo.git_dir());
    let name = location
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| location.display().to_string());

    let head_branch = repo.head_name().ok().flatten().and_then(|name| {
        name.as_bstr()
            .to_str()
            .ok()?
            .strip_prefix("refs/heads/")
            .map(str::to_owned)
    });
    let head_commit = repo.head_id().ok().map(|id| id.detach());

    let mut refs = collect_refs(&repo, head_branch.as_deref());
    // How far each branch is from its upstream, over the whole history (not just the
    // commits loaded).
    let counts = super::refs::upstream_counts(location);
    for label in refs.values_mut().flatten() {
        if label.kind == RefKind::Branch
            && let Some(distance) = counts.get(&label.name)
        {
            label.ahead = Some(distance.ahead);
            label.behind = Some(distance.behind);
            label.ahead_commits = Some(distance.ahead_commits);
            label.behind_commits = Some(distance.behind_commits);
            label.rebased = distance.rebased;
        }
    }
    if let (None, Some(id)) = (&head_branch, head_commit) {
        refs.entry(id).or_default().push(RefLabel {
            name: "HEAD".into(),
            kind: RefKind::Head,
            current: true,
            upstream: None,
            target: None,
            ahead: None,
            behind: None,
            ahead_commits: None,
            behind_commits: None,
            rebased: None,
        });
    }

    // Hidden (or not soloed) refs aren't labelled, and their history is only loaded if
    // something shown leads to it. The checked-out branch is always shown.
    let mut hidden_refs = Vec::new();
    if !hidden.is_empty() || !solo.is_empty() {
        for (id, labels) in refs.iter_mut() {
            labels.retain(|label| {
                let Some(full_name) = label.full_name() else {
                    return true;
                };
                let shown = label.current
                    || if solo.is_empty() {
                        !hidden.contains(&full_name)
                    } else {
                        solo.contains(&full_name)
                    };
                if !shown {
                    hidden_refs.push(HiddenRef {
                        name: label.name.clone(),
                        kind: label.kind,
                        commit: id.to_string(),
                        upstream: label.upstream.clone(),
                    });
                }
                shown
            });
        }
        refs.retain(|_, labels| !labels.is_empty());
        hidden_refs.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.name.cmp(&b.name)));
    }
    for labels in refs.values_mut() {
        labels.sort_by(|a, b| {
            b.current
                .cmp(&a.current)
                .then(a.kind.cmp(&b.kind))
                .then_with(|| a.name.cmp(&b.name))
        });
    }

    let mut tips: Vec<ObjectId> = if first_parent {
        Vec::new()
    } else {
        refs.keys().copied().collect()
    };
    tips.extend(head_commit);
    tips.sort();
    tips.dedup();

    let mut walked = Vec::new();
    let mut truncated = false;
    // With paths: the parents each row is drawn with, from git's simplified history.
    let mut drawn: HashMap<ObjectId, Vec<ObjectId>> = HashMap::new();
    if !paths.is_empty() {
        let history = paths::path_history(&repo, location, &tips, &paths, first_parent, limit)?;
        walked = history.walked;
        drawn = history.drawn;
        truncated = history.truncated;
    } else if !tips.is_empty() {
        let mut platform = repo
            .rev_walk(tips)
            .sorting(Sorting::ByCommitTime(CommitTimeOrder::NewestFirst));
        if first_parent {
            platform = platform.first_parent_only();
        }
        let walk = platform
            .all()
            .map_err(|e| format!("Could not read history: {e}"))?;
        for info in walk {
            if walked.len() == limit {
                truncated = true;
                break;
            }
            let info = info.map_err(|e| format!("Could not read history: {e}"))?;
            let commit = info
                .object()
                .map_err(|e| format!("Could not read commit {}: {e}", info.id))?;
            let summary = commit
                .message()
                .map(|m| m.summary().to_str_lossy().into_owned())
                .unwrap_or_default();
            let (author_name, author_email, time) = match commit.author() {
                Ok(author) => (
                    author.name.to_str_lossy().trim().to_owned(),
                    author.email.to_str_lossy().trim().to_owned(),
                    author.seconds(),
                ),
                Err(_) => (String::new(), String::new(), 0),
            };
            walked.push(Walked {
                id: info.id,
                kind: RowKind::Commit,
                // From the commit itself: a first-parent walk only reports first parents.
                parents: commit.parent_ids().map(|id| id.detach()).collect(),
                commit_time: info.commit_time.unwrap_or(time),
                summary,
                author_name,
                author_email,
                time,
            });
        }
    }

    // Stashes and uncommitted changes are drawn as extra rows on top of the commit
    // they belong to, as long as that commit is loaded. A file's history on its own has
    // no stash rows: they're listed (as unlisted) instead.
    let loaded: HashSet<ObjectId> = walked.iter().map(|c| c.id).collect();
    let mut unlisted_stashes = Vec::new();
    for (index, stash) in stashes(&repo).into_iter().filter(|_| !first_parent) {
        let row = paths.is_empty();
        if !row || loaded.contains(&stash.parents[0]) {
            refs.entry(stash.id).or_default().push(RefLabel {
                name: format!("stash@{{{index}}}"),
                kind: RefKind::Stash,
                current: false,
                upstream: None,
                target: None,
                ahead: None,
                behind: None,
                ahead_commits: None,
                behind_commits: None,
                rebased: None,
            });
            if row {
                walked.push(stash);
            } else {
                unlisted_stashes.push(stash);
            }
        }
    }
    let worktree = if include_status {
        // Inside WSL, the distribution's git says (see `worktree_status_in_wsl`).
        super::status::worktree_status_in_wsl(location).unwrap_or_else(|| worktree_status(&repo))
    } else {
        None
    };
    // A file's history on its own has the row only when the file has uncommitted
    // changes, joined to the newest commit that changed it.
    let worktree_row = worktree.as_ref().is_some_and(|status| {
        paths.is_empty()
            || status
                .staged
                .iter()
                .chain(&status.unstaged)
                .any(|change| paths::touches(change, &paths))
    });
    if worktree_row && !paths.is_empty() {
        let null = ObjectId::null(repo.object_hash());
        let newest = head_commit
            .and_then(|head| paths::newest_change(location, head, &paths, first_parent))
            .filter(|id| loaded.contains(id));
        drawn.insert(null, newest.into_iter().collect());
    }
    if worktree_row {
        walked.push(Walked {
            id: ObjectId::null(repo.object_hash()),
            kind: RowKind::Worktree,
            parents: head_commit.into_iter().collect(),
            // Newer than everything else, so it ends up in the first row.
            commit_time: i64::MAX,
            summary: String::new(),
            author_name: String::new(),
            author_email: String::new(),
            time: now(),
        });
    }

    let walked = topo_sort(walked);
    let nodes: Vec<Node<ObjectId>> = walked
        .iter()
        .map(|c| Node {
            id: c.id,
            parents: if let Some(drawn) = drawn.get(&c.id) {
                drawn.clone()
            } else if first_parent {
                // In the first-parent view, merged branches aren't loaded: draw a straight line.
                c.parents.iter().take(1).copied().collect()
            } else {
                c.parents.clone()
            },
            dashed: c.kind != RowKind::Commit,
        })
        .collect();
    let layout = graph::layout(&nodes);

    let commits = walked
        .into_iter()
        .zip(layout.rows)
        .map(|(c, graph)| {
            let labels = refs.remove(&c.id).unwrap_or_default();
            c.into_row(labels, graph)
        })
        .collect();
    // A file's history on its own: what the other branches, tags and stashes point to.
    let mut unlisted = Vec::new();
    if !paths.is_empty() {
        for (id, labels) in refs.drain() {
            let walked = match unlisted_stashes.iter().position(|stash| stash.id == id) {
                Some(index) => unlisted_stashes.swap_remove(index),
                None => match repo.find_commit(id) {
                    Ok(commit) => Walked::read(id, &commit, RowKind::Commit),
                    Err(_) => continue,
                },
            };
            let nowhere = GraphRow {
                column: 0,
                lines: Vec::new(),
            };
            unlisted.push(walked.into_row(labels, nowhere));
        }
        unlisted.sort_by_key(|row: &CommitRow| std::cmp::Reverse(row.commit_time));
    }

    let operation = operation(&repo);
    let bisect = super::bisect::bisect(&repo, location);
    let config = repo.config_snapshot();
    let identity = Identity {
        name: config
            .string("user.name")
            .map(|v| v.to_str_lossy().into_owned()),
        email: config
            .string("user.email")
            .map(|v| v.to_str_lossy().into_owned()),
    };
    let user = (identity.name.is_some() || identity.email.is_some()).then_some(identity);
    let wsl = crate::git::wsl::describe(location).map(|(at, git)| WslRepository {
        distro: at.distro,
        path: at.path,
        git,
    });
    // Inside WSL, git there has its own settings, not Windows'.
    let user = match &wsl {
        Some(WslRepository { git: Some(_), .. }) => identity_in_wsl(location),
        _ => user,
    };
    let gone = gone_branches(&repo, head_branch.as_deref());
    // After `git merge --squash`, the changes wait to be committed with this message.
    let squash_message = std::fs::read_to_string(repo.git_dir().join("SQUASH_MSG"))
        .ok()
        .map(|text| {
            text.lines()
                .filter(|line| !line.starts_with('#'))
                .collect::<Vec<_>>()
                .join("\n")
                .trim()
                .to_owned()
        })
        .filter(|message| !message.is_empty());
    Ok(RepoSnapshot {
        path: location.display().to_string(),
        name,
        bare: repo.workdir().is_none(),
        upstream: head_branch
            .as_deref()
            .and_then(|branch| upstream(&repo, branch)),
        operation,
        bisect,
        first_parent,
        remotes: repo
            .remote_names()
            .iter()
            .map(|name| name.to_str_lossy().into_owned())
            .collect(),
        head_branch,
        head_commit: head_commit.map(|id| id.to_string()),
        commits,
        worktree,
        lane_count: layout.width,
        truncated,
        hidden_refs,
        web_remotes: web_remotes(&repo),
        user,
        last_fetched: last_fetched(&repo),
        gone_branches: gone,
        squash_message,
        wsl,
        paths,
        unlisted,
    })
}

pub(super) struct Walked {
    id: ObjectId,
    kind: RowKind,
    parents: Vec<ObjectId>,
    commit_time: i64,
    summary: String,
    author_name: String,
    author_email: String,
    time: i64,
}

impl Walked {
    /// A commit's row, read from the commit.
    fn read(id: ObjectId, commit: &gix::Commit<'_>, kind: RowKind) -> Walked {
        let summary = commit
            .message()
            .map(|m| m.summary().to_str_lossy().into_owned())
            .unwrap_or_default();
        let (author_name, author_email, time) = match commit.author() {
            Ok(author) => (
                author.name.to_str_lossy().trim().to_owned(),
                author.email.to_str_lossy().trim().to_owned(),
                author.seconds(),
            ),
            Err(_) => (String::new(), String::new(), 0),
        };
        Walked {
            id,
            kind,
            parents: commit.parent_ids().map(|id| id.detach()).collect(),
            commit_time: commit.time().map(|t| t.seconds).unwrap_or(time),
            summary,
            author_name,
            author_email,
            time,
        }
    }

    fn into_row(self, refs: Vec<RefLabel>, graph: GraphRow) -> CommitRow {
        CommitRow {
            id: match self.kind {
                RowKind::Worktree => WORKTREE_ID.to_owned(),
                _ => self.id.to_string(),
            },
            kind: self.kind,
            refs,
            parents: self.parents.iter().map(ToString::to_string).collect(),
            summary: self.summary,
            author_name: self.author_name,
            author_email: self.author_email,
            time: self.time,
            commit_time: if self.kind == RowKind::Worktree {
                self.time
            } else {
                self.commit_time
            },
            graph,
        }
    }
}

/// The stash entries with their number, newest (`stash@{0}`) first. Each one only
/// keeps its first parent, the commit it was made from; the extra commits git uses
/// to store the index and untracked files are left out of the graph.
pub(crate) fn stashes(repo: &gix::Repository) -> Vec<(usize, Walked)> {
    let Ok(reference) = repo.find_reference("refs/stash") else {
        return Vec::new();
    };
    let mut log = reference.log_iter();
    let Ok(Some(lines)) = log.all() else {
        return Vec::new();
    };
    let ids: Vec<ObjectId> = lines.flatten().map(|line| line.new_oid()).collect();

    ids.into_iter()
        .rev()
        .enumerate()
        .filter_map(|(index, id)| {
            let commit = repo.find_commit(id).ok()?;
            let base = commit.parent_ids().next()?.detach();
            let author = commit.author().ok()?;
            let summary = commit
                .message()
                .map(|m| m.summary().to_str_lossy().into_owned())
                .unwrap_or_default();
            Some((
                index,
                Walked {
                    id,
                    kind: RowKind::Stash,
                    parents: vec![base],
                    commit_time: commit
                        .time()
                        .map(|t| t.seconds)
                        .unwrap_or_else(|_| author.seconds()),
                    summary,
                    author_name: author.name.to_str_lossy().trim().to_owned(),
                    author_email: author.email.to_str_lossy().trim().to_owned(),
                    time: author.seconds(),
                },
            ))
        })
        .collect()
}

/// Order commits so that every commit comes before its parents, preferring newer
/// commits first (like `git log --date-order`). The walk is already in commit-time
/// order; this only fixes up history with skewed clocks.
pub(super) fn topo_sort(commits: Vec<Walked>) -> Vec<Walked> {
    let index: HashMap<ObjectId, usize> =
        commits.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let mut children = vec![0usize; commits.len()];
    for commit in &commits {
        for parent in &commit.parents {
            if let Some(&p) = index.get(parent) {
                children[p] += 1;
            }
        }
    }

    #[derive(PartialEq, Eq)]
    struct Ready {
        time: i64,
        position: usize,
    }
    impl Ord for Ready {
        fn cmp(&self, other: &Self) -> Ordering {
            // Newest first; ties keep the walk's order.
            self.time
                .cmp(&other.time)
                .then_with(|| other.position.cmp(&self.position))
        }
    }
    impl PartialOrd for Ready {
        fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
            Some(self.cmp(other))
        }
    }

    let mut ready: BinaryHeap<Ready> = commits
        .iter()
        .enumerate()
        .filter(|(i, _)| children[*i] == 0)
        .map(|(position, c)| Ready {
            time: c.commit_time,
            position,
        })
        .collect();

    let mut order = Vec::with_capacity(commits.len());
    while let Some(Ready { position, .. }) = ready.pop() {
        order.push(position);
        for parent in &commits[position].parents {
            if let Some(&p) = index.get(parent) {
                children[p] -= 1;
                if children[p] == 0 {
                    ready.push(Ready {
                        time: commits[p].commit_time,
                        position: p,
                    });
                }
            }
        }
    }

    let mut slots: Vec<Option<Walked>> = commits.into_iter().map(Some).collect();
    order.into_iter().filter_map(|i| slots[i].take()).collect()
}

pub(crate) fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Who commits in the repository at `location`, inside WSL, as the git there has it. Asked
/// at most once a minute, as each load would otherwise start WSL's git.
fn identity_in_wsl(location: &Path) -> Option<Identity> {
    use std::sync::{LazyLock, Mutex};
    use std::time::{Duration, Instant};
    type Known = HashMap<std::path::PathBuf, (Instant, Option<Identity>)>;
    static KNOWN: LazyLock<Mutex<Known>> = LazyLock::new(Default::default);
    if let Some((asked, identity)) = KNOWN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(location)
        && asked.elapsed() < Duration::from_secs(60)
    {
        return identity.clone();
    }
    let git = crate::git::Git::find(location.to_owned())
        .ok()?
        .in_background();
    let listing = git
        .run(&["config", "--get-regexp", r"^user\.(name|email)$"])
        .unwrap_or_default();
    let value = |key: &str| {
        listing
            .lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix(' '))
            .map(|value| value.trim().to_owned())
    };
    let identity = Identity {
        name: value("user.name"),
        email: value("user.email"),
    };
    let identity = (identity.name.is_some() || identity.email.is_some()).then_some(identity);
    KNOWN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(location.to_owned(), (Instant::now(), identity.clone()));
    identity
}
