//! Updating local branches that aren't checked out from their remote branches, when they
//! only lag behind them: one from its menu ([`update_branch`]), or every one after a fetch
//! when that's switched on ([`update_others`]). Nothing is merged and no files change: the
//! branch moves forward to the remote branch's commit, as `git fetch . origin/main:main` would.

use std::collections::{HashMap, HashSet};

use super::Extra;
use super::support::{count, ref_id};
use super::validate::{commit_id, current_branch};
use crate::error::Result;
use crate::git::Git;

/// Bring `branch` up to `from` (a remote branch like "origin/main") when it only lags behind
/// it. `tip` is the commit it was on when this was asked for; a branch that moved since, has
/// commits of its own, or is checked out in any working tree is left as it is. The undo moves
/// it back, from where it went (kept as the backup).
pub(super) fn update_branch(
    repo: &gix::Repository,
    git: &Git,
    branch: String,
    from: String,
    tip: String,
    extra: &mut Extra,
) -> Result<String> {
    let full = format!("refs/heads/{branch}");
    let Some(local) = ref_id(repo, &full).filter(|_| !branch.starts_with('-')) else {
        return Err(format!("There is no branch called {branch}.").into());
    };
    let Some(remote) = ref_id(repo, &format!("refs/remotes/{from}")) else {
        return Err(format!("There is no {from}. Fetch to get it.").into());
    };
    if local != commit_id(repo, &tip)? {
        return Err(format!("{branch} has changed since, so it's left as it is.").into());
    }
    if current_branch(repo).ok().as_deref() == Some(branch.as_str()) {
        return Err(format!("{branch} is checked out: pull to update it.").into());
    }
    // In git's words, so the error offers to open that working tree.
    if let Some(path) = checked_out(git).get(&branch) {
        return Err(format!(
            "{branch} is already checked out at '{path}'. Pull there to update it."
        )
        .into());
    }
    if local == remote {
        return Ok(format!("{branch} is already up to date with {from}"));
    }
    let (local, remote) = (local.to_string(), remote.to_string());
    if !is_ancestor(git, &local, &remote) {
        return Err(format!(
            "{branch} has commits of its own. Check it out and pull to combine them with {from}'s."
        )
        .into());
    }
    let new = commits_between(git, &local, &remote);
    // Only if it's still where it was.
    git.run(&[
        "update-ref",
        "-m",
        &format!("ForgeGIT: update from {from}"),
        &full,
        &remote,
        &local,
    ])?;
    extra.backup = Some(remote);
    Ok(format!(
        "Updated {branch} with {} from {from}",
        count(new, "new commit")
    ))
}

/// Where every remote branch is: full name → commit. Taken before a fetch, to tell which
/// remote branches it moved.
pub(super) fn remote_tips(git: &Git) -> HashMap<String, String> {
    git.run(&[
        "for-each-ref",
        "--format=%(refname)%00%(objectname)",
        "refs/remotes",
    ])
    .unwrap_or_default()
    .lines()
    .filter_map(|line| line.split_once('\0'))
    .map(|(name, id)| (name.to_owned(), id.to_owned()))
    .collect()
}

/// A local branch that a fetch left behind its remote branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Updated {
    pub branch: String,
    /// How many new commits it got.
    pub commits: usize,
}

/// After a fetch: bring every local branch that isn't checked out in any working tree, and
/// only lags behind its remote branch, up to it. `before` is where the remote branches were
/// before the fetch: a branch with commits of its own is only mentioned when the fetch
/// brought new commits to its remote branch, so the same ones aren't listed every time.
/// Returns what to add to the fetch's message. Never fails the fetch.
pub(super) fn update_others(git: &Git, before: &HashMap<String, String>) -> String {
    let after = remote_tips(git);
    let taken: HashSet<String> = checked_out(git).into_keys().collect();
    let listing = git
        .run(&[
            "for-each-ref",
            "--format=%(refname:strip=2)%00%(objectname)%00%(upstream)%00%(upstream:track,nobracket)",
            "refs/heads",
        ])
        .unwrap_or_default();
    let mut updated = Vec::new();
    let mut own = Vec::new();
    for line in listing.lines() {
        let fields: Vec<&str> = line.split('\0').collect();
        let [branch, id, upstream, track] = fields[..] else {
            continue;
        };
        if taken.contains(branch) || !upstream.starts_with("refs/remotes/") {
            continue;
        }
        let Some(target) = after.get(upstream) else {
            continue;
        };
        match Track::read(track) {
            Track::Behind(_) => {
                let moved = git.run(&[
                    "update-ref",
                    "-m",
                    &format!(
                        "ForgeGIT: update from {}",
                        upstream.trim_start_matches("refs/remotes/")
                    ),
                    &format!("refs/heads/{branch}"),
                    target,
                    id,
                ]);
                if moved.is_ok() {
                    updated.push(Updated {
                        branch: branch.to_owned(),
                        commits: commits_between(git, id, target),
                    });
                }
            }
            Track::Both if before.get(upstream) != Some(target) => own.push(branch.to_owned()),
            _ => {}
        }
    }
    updated_words(&updated, &own)
}

/// What `git for-each-ref`'s `%(upstream:track,nobracket)` says about a branch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Track {
    /// The same as its remote branch, or only ahead of it.
    NothingNew,
    /// Only behind it, by so many commits.
    Behind(usize),
    /// Both ahead and behind: it has commits of its own, and so does the remote branch.
    Both,
    /// The remote branch is gone.
    Gone,
}

impl Track {
    /// "behind 3", "ahead 1, behind 2", "ahead 1", "gone", or nothing.
    fn read(text: &str) -> Track {
        let text = text.trim();
        if text == "gone" {
            return Track::Gone;
        }
        let ahead = text.contains("ahead ");
        match text
            .split(", ")
            .find_map(|part| part.strip_prefix("behind "))
            .and_then(|number| number.parse::<usize>().ok())
        {
            Some(_) if ahead => Track::Both,
            Some(behind) => Track::Behind(behind),
            None => Track::NothingNew,
        }
    }
}

/// What a fetch adds to its message: ". Updated main with 3 new commits. feature/export
/// has commits of its own, so it was left as it is". Nothing when nothing happened.
fn updated_words(updated: &[Updated], own: &[String]) -> String {
    let mut words = String::new();
    match updated {
        [] => {}
        [one] => words.push_str(&format!(
            ". Updated {} with {}",
            one.branch,
            count(one.commits, "new commit")
        )),
        few if few.len() <= 3 => {
            let names: Vec<String> = few
                .iter()
                .map(|each| format!("{} ({})", each.branch, count(each.commits, "new commit")))
                .collect();
            words.push_str(&format!(". Updated {}", in_words(&names)));
        }
        many => words.push_str(&format!(
            ". Updated {}, {} and {} other branches with their new commits",
            many[0].branch,
            many[1].branch,
            many.len() - 2
        )),
    }
    match own {
        [] => {}
        [one] => words.push_str(&format!(
            ". {one} has commits of its own, so it was left as it is"
        )),
        few if few.len() <= 3 => words.push_str(&format!(
            ". {} have commits of their own, so they were left as they are",
            in_words(few)
        )),
        many => words.push_str(&format!(
            ". {} branches have commits of their own, so they were left as they are",
            many.len()
        )),
    }
    words
}

/// Names in words: "main", "main and develop", "main, develop and release".
fn in_words(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// Every branch checked out in a working tree (this one too), and where.
fn checked_out(git: &Git) -> HashMap<String, String> {
    let listing = git
        .run(&["worktree", "list", "--porcelain"])
        .unwrap_or_default();
    let mut found = HashMap::new();
    let mut path = "";
    for line in listing.lines() {
        if let Some(rest) = line.strip_prefix("worktree ") {
            path = rest;
        } else if let Some(branch) = line.strip_prefix("branch refs/heads/") {
            found.insert(branch.to_owned(), path.to_owned());
        }
    }
    found
}

fn is_ancestor(git: &Git, ancestor: &str, of: &str) -> bool {
    git.run(&["merge-base", "--is-ancestor", ancestor, of])
        .is_ok()
}

/// How many commits `to` has that `from` hasn't.
fn commits_between(git: &Git, from: &str, to: &str) -> usize {
    git.run(&["rev-list", "--count", &format!("{from}..{to}")])
        .ok()
        .and_then(|number| number.trim().parse().ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::{Track, Updated, updated_words};

    #[test]
    fn reads_how_a_branch_stands() {
        assert_eq!(Track::read("behind 3"), Track::Behind(3));
        assert_eq!(Track::read("ahead 1, behind 2"), Track::Both);
        assert_eq!(Track::read("ahead 4"), Track::NothingNew);
        assert_eq!(Track::read(""), Track::NothingNew);
        assert_eq!(Track::read("gone"), Track::Gone);
    }

    fn updated(list: &[(&str, usize)]) -> Vec<Updated> {
        list.iter()
            .map(|(branch, commits)| Updated {
                branch: (*branch).into(),
                commits: *commits,
            })
            .collect()
    }

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|name| (*name).into()).collect()
    }

    #[test]
    fn says_which_branches_were_updated() {
        assert_eq!(updated_words(&[], &[]), "");
        assert_eq!(
            updated_words(&updated(&[("main", 3)]), &[]),
            ". Updated main with 3 new commits"
        );
        assert_eq!(
            updated_words(&updated(&[("main", 1)]), &[]),
            ". Updated main with 1 new commit"
        );
        assert_eq!(
            updated_words(&updated(&[("main", 3), ("develop", 1)]), &[]),
            ". Updated main (3 new commits) and develop (1 new commit)"
        );
        assert_eq!(
            updated_words(
                &updated(&[("main", 3), ("develop", 1), ("release", 2), ("docs", 5)]),
                &[]
            ),
            ". Updated main, develop and 2 other branches with their new commits"
        );
    }

    #[test]
    fn says_which_branches_were_left_with_commits_of_their_own() {
        assert_eq!(
            updated_words(&updated(&[("main", 3)]), &names(&["feature/export"])),
            ". Updated main with 3 new commits. feature/export has commits of its own, so it was left as it is"
        );
        assert_eq!(
            updated_words(&[], &names(&["a", "b"])),
            ". a and b have commits of their own, so they were left as they are"
        );
        assert_eq!(
            updated_words(&[], &names(&["a", "b", "c", "d"])),
            ". 4 branches have commits of their own, so they were left as they are"
        );
    }
}
