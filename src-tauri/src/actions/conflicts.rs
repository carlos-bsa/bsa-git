//! Merges, rebases, cherry-picks and reverts that stopped: resolving conflicts, then
//! continuing, skipping or aborting.

use std::path::Path;

use serde::Serialize;
use ts_rs::TS;

use super::Side;
use super::history::{clashed, put_aside_ids, put_back_when_done};
use super::support::{LITERAL, describe_files, file_name, in_batches};
use super::validate::{check_file_paths, in_progress};
use crate::error::{Error, Result};
use crate::git::Git;
use crate::repo::EDITING_MARKER;

/// Conflicted files bigger than this are left to a merge tool.
const MAX_CONFLICT_BYTES: u64 = 5 * 1024 * 1024;

/// A conflicted file as it is now, with git's conflict markers, to resolve in the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ConflictText {
    /// None when it can't be resolved here, and why.
    pub text: Option<String>,
    pub reason: Option<String>,
}

/// The conflicted `file` in the repository at `path`, as text.
pub fn conflict_text(path: &Path, file: &str) -> Result<ConflictText> {
    let repo = gix::discover(path).map_err(|e| Error::not_a_repository(path, e))?;
    let workdir = repo
        .workdir()
        .ok_or("This repository has no working tree.")?
        .to_owned();
    let checked = check_file_paths(std::slice::from_ref(&file.to_owned()))?.join("");
    let full = workdir.join(&checked);
    let unreadable = |reason: &str| ConflictText {
        text: None,
        reason: Some(reason.to_owned()),
    };
    let Ok(metadata) = std::fs::metadata(&full) else {
        return Ok(unreadable(
            "One side deleted this file: keep mine or take theirs instead.",
        ));
    };
    if metadata.len() > MAX_CONFLICT_BYTES {
        return Ok(unreadable("This file is too big to resolve here."));
    }
    let bytes = std::fs::read(&full).map_err(|e| format!("Couldn't read {file}: {e}"))?;
    if bytes.contains(&0) {
        return Ok(unreadable(
            "This file isn't text: keep mine or take theirs instead.",
        ));
    }
    match String::from_utf8(bytes) {
        Ok(text) => Ok(ConflictText {
            text: Some(text),
            reason: None,
        }),
        Err(_) => Ok(unreadable(
            "This file isn't UTF-8 text: resolve it in a merge tool.",
        )),
    }
}

/// Resolve conflicted `file` with `text` (worked out in the app): write it and stage it.
pub(super) fn resolve_with_text(git: &Git, file: String, text: String) -> Result<String> {
    let checked = check_file_paths(std::slice::from_ref(&file))?;
    let file = checked[0];
    let unmerged = git.run_with_env(&["ls-files", "--unmerged", "--", file], &LITERAL)?;
    if unmerged.trim().is_empty() {
        return Err(format!("{file} isn't conflicted any more.").into());
    }
    let marker = |line: &str, sign: &str| {
        line.strip_prefix(sign)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with([' ', '\r']))
    };
    if text
        .lines()
        .any(|line| marker(line, "<<<<<<<") || marker(line, ">>>>>>>"))
    {
        return Err("There are still conflicts in it: choose a side for each one first.".into());
    }
    std::fs::write(git.workdir().join(file), text)
        .map_err(|e| format!("Couldn't save {file}: {e}"))?;
    git.run_with_env(&["add", "--", file], &LITERAL)?;
    Ok(format!("Resolved the conflicts in {}", file_name(file)))
}

/// Resolve conflicted files by taking one side's version of each whole file: yours
/// (the checked-out branch, or the branch being rebased) or theirs. A side that
/// deleted the file deletes it. For files that can't be merged, like game assets.
pub(super) fn resolve_conflicts(
    repo: &gix::Repository,
    git: &Git,
    paths: Vec<String>,
    keep: Side,
) -> Result<String> {
    take_side(repo, git, &paths, keep)
}

/// Put the conflicts back into files resolved with [`Action::ResolveConflicts`] (undo).
pub(super) fn recreate_conflicts(
    repo: &gix::Repository,
    git: &Git,
    paths: Vec<String>,
) -> Result<String> {
    let paths = check_file_paths(&paths)?;
    in_progress(repo)?;
    // git remembers how resolved files conflicted: bring that back into the index,
    // then put the conflicted files back as the merge left them.
    for batch in in_batches(&paths) {
        let mut args = vec!["update-index", "--unresolve", "--"];
        args.extend(batch);
        git.run_with_env(&args, &LITERAL)?;
    }
    let stages = conflict_stages(git, &paths)?;
    let (mut both, mut ours, mut theirs) = (Vec::new(), Vec::new(), Vec::new());
    for &path in &paths {
        match stages.get(path) {
            Some(found) if found.contains(&'2') && found.contains(&'3') => both.push(path),
            Some(found) if found.contains(&'2') => ours.push(path),
            Some(found) if found.contains(&'3') => theirs.push(path),
            _ => {}
        }
    }
    for (flag, list) in [("--merge", &both), ("--ours", &ours), ("--theirs", &theirs)] {
        for batch in in_batches(list) {
            let mut args = vec!["checkout", flag, "--"];
            args.extend(batch);
            // Binary files can't get conflict markers; git leaves your version.
            let _ = git.run_with_env(&args, &LITERAL);
        }
    }
    Ok(format!(
        "Put the conflicts back in {}",
        describe_files(&paths)
    ))
}

/// Carry on with a merge, rebase, cherry-pick or revert after resolving conflicts.
/// Changes put aside while a commit was edited go back once the rebase is over.
pub(super) fn continue_operation(repo: &gix::Repository, git: &Git) -> Result<String> {
    let operation = in_progress(repo)?;
    let put = put_aside_ids(repo);
    if operation == "merge" {
        git.run(&["commit", "--no-edit", "--quiet"])?;
    } else {
        let result = git.run(&[operation, "--continue"]);
        let put_back = put_back_when_done(repo, git, &put);
        result?;
        return Ok(format!("Finished the {operation}{}", clashed(put_back)));
    }
    Ok(if operation == "am" {
        "Carried on applying the patches".to_owned()
    } else {
        format!("Finished the {operation}")
    })
}

/// Leave out the commit a rebase, cherry-pick or revert stopped at.
pub(super) fn skip_commit(repo: &gix::Repository, git: &Git) -> Result<String> {
    let operation = in_progress(repo)?;
    if operation == "merge" {
        return Err("A merge can't skip commits. Abort it instead.".into());
    }
    let put = put_aside_ids(repo);
    let result = git.run(&[operation, "--skip"]);
    let put_back = put_back_when_done(repo, git, &put);
    result?;
    Ok(if operation == "am" {
        "Skipped the patch and carried on with the next".to_owned()
    } else {
        format!(
            "Skipped the commit and carried on with the {operation}{}",
            clashed(put_back)
        )
    })
}

/// Give up on a merge, rebase, cherry-pick or revert, going back to how things were. Giving
/// up editing a commit puts it back as it was, with the changes put aside for it.
pub(super) fn abort_operation(repo: &gix::Repository, git: &Git) -> Result<String> {
    let operation = in_progress(repo)?;
    let editing = repo.git_dir().join(EDITING_MARKER).exists();
    let put = put_aside_ids(repo);
    let result = git.run(&[operation, "--abort"]);
    let put_back = put_back_when_done(repo, git, &put);
    result?;
    Ok(if operation == "am" {
        "Stopped applying the patches, and went back to before".to_owned()
    } else if editing {
        format!(
            "Stopped editing: the commit is as it was{}",
            clashed(put_back)
        )
    } else {
        format!("Aborted the {operation}{}", clashed(put_back))
    })
}

/// Which versions each conflicted file among `paths` has in the index: '1' (the common
/// ancestor), '2' (ours) and '3' (theirs).
pub(super) fn conflict_stages(
    git: &Git,
    paths: &[&str],
) -> Result<std::collections::HashMap<String, Vec<char>>, Error> {
    let mut stages: std::collections::HashMap<String, Vec<char>> = Default::default();
    for batch in in_batches(paths) {
        let mut args = vec!["ls-files", "--unmerged", "-z", "--"];
        args.extend(batch);
        // "<mode> <id> <stage>\t<path>" records.
        for record in git.run_with_env(&args, &LITERAL)?.split('\0') {
            let Some((info, path)) = record.split_once('\t') else {
                continue;
            };
            if let Some(number) = info.split(' ').nth(2).and_then(|s| s.chars().next()) {
                stages.entry(path.to_owned()).or_default().push(number);
            }
        }
    }
    Ok(stages)
}

fn take_side(
    repo: &gix::Repository,
    git: &Git,
    paths: &[String],
    keep: Side,
) -> Result<String, Error> {
    use gix::state::InProgress;
    let paths = check_file_paths(paths)?;
    let rebasing = matches!(
        repo.state(),
        Some(InProgress::Rebase | InProgress::RebaseInteractive | InProgress::ApplyMailboxRebase)
    );
    // While rebasing, git's "ours" is the branch being rebased onto, and "theirs" is your
    // own commit being replayed on top of it.
    let ours = (keep == Side::Mine) != rebasing;
    let (flag, stage) = if ours {
        ("--ours", '2')
    } else {
        ("--theirs", '3')
    };

    let stages = conflict_stages(git, &paths)?;
    let mut take = Vec::new();
    let mut delete = Vec::new();
    for &path in &paths {
        match stages.get(path) {
            None => {}
            Some(found) if found.contains(&stage) => take.push(path),
            // That side deleted the file.
            Some(_) => delete.push(path),
        }
    }
    if take.is_empty() && delete.is_empty() {
        return Err(if paths.len() == 1 {
            format!("{} has no conflicts left.", file_name(paths[0])).into()
        } else {
            "These files have no conflicts left.".into()
        });
    }
    for batch in in_batches(&take) {
        let mut args = vec!["checkout", flag, "--"];
        args.extend(batch);
        git.run_with_env(&args, &LITERAL)?;
        let mut args = vec!["add", "--"];
        args.extend(batch);
        git.run_with_env(&args, &LITERAL)?;
    }
    for batch in in_batches(&delete) {
        let mut args = vec!["rm", "--quiet", "--"];
        args.extend(batch);
        git.run_with_env(&args, &LITERAL)?;
    }
    let mut resolved = take;
    resolved.extend(delete);
    Ok(match keep {
        Side::Mine => format!("Kept your version of {}", describe_files(&resolved)),
        Side::Theirs => format!("Took their version of {}", describe_files(&resolved)),
    })
}
