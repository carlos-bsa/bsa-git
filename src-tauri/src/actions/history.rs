//! Merging, rebasing, cherry-picking and reverting, including interactive rebases.

use super::backups::back_up_rewrite;
use super::stacks::{and_moved, branch_tips, moved_along, updates_refs};
use super::stash::stash_top;
use super::support::{count, is_merge, ref_id, short};
use super::validate::{commit_id, commit_ids, current_branch, revision_name};
use super::{Extra, MergeMode, RebaseStep, StepAction};
use crate::error::{Error, Result};
use crate::git::Git;
use crate::repo::EDITING_MARKER;
use gix::bstr::ByteSlice;

/// Merge a branch, tag or commit into the checked-out branch.
pub(super) fn merge(
    repo: &gix::Repository,
    git: &Git,
    target: String,
    mode: MergeMode,
) -> Result<String> {
    let branch = current_branch(repo)?;
    let target = revision_name(repo, &target)?;
    match mode {
        MergeMode::Default => {
            git.run(&["merge", "--no-edit", &target])?;
            Ok(format!("Merged {} into {branch}", short(&target)))
        }
        MergeMode::NoFastForward => {
            git.run(&["merge", "--no-edit", "--no-ff", &target])?;
            Ok(format!(
                "Merged {} into {branch} with a merge commit",
                short(&target)
            ))
        }
        MergeMode::Squash => {
            // The summaries of the commits being squashed, for the message.
            let range = format!("HEAD..{target}");
            let summaries = git
                .run(&["log", "--format=%s", "--reverse", &range])
                .unwrap_or_default();
            git.run(&["merge", "--squash", "--quiet", &target])?;
            let mut message = format!("Squash merge {}\n\n", short(&target));
            for summary in summaries.lines().filter(|line| !line.trim().is_empty()) {
                message.push_str(&format!("- {summary}\n"));
            }
            // git commit offers this message (git status and the commit box show it).
            let _ = std::fs::write(repo.git_dir().join("SQUASH_MSG"), message);
            Ok(format!(
                "Squashed {} into {branch}'s staged changes: review them and commit",
                short(&target)
            ))
        }
    }
}

/// Rebase the checked-out branch onto a branch, tag or commit.
pub(super) fn rebase(repo: &gix::Repository, git: &Git, onto: String) -> Result<String> {
    let branch = current_branch(repo)?;
    let onto = revision_name(repo, &onto)?;
    let before = ref_id(repo, &format!("refs/heads/{branch}"));
    // Branches built on its commits (stacked on it) move along.
    let tips = branch_tips(git);
    let mut args = vec!["rebase"];
    if updates_refs(git) {
        args.push("--update-refs");
    }
    args.push(&onto);
    let result = git.run(&args);
    back_up_rewrite(repo, git, &branch, before);
    let moved = moved_along(repo, git, &branch, &tips);
    result?;
    Ok(format!(
        "Rebased {branch} onto {}{}",
        short(&onto),
        and_moved(&moved)
    ))
}

/// Apply the changes of a commit on top of the checked-out branch.
pub(super) fn cherry_pick(repo: &gix::Repository, git: &Git, id: String) -> Result<String> {
    let id = commit_id(repo, &id)?;
    let branch = current_branch(repo).unwrap_or_else(|_| "HEAD".into());
    let mut args = vec!["cherry-pick".to_owned()];
    // A merge commit needs to know which parent its changes are relative to.
    if is_merge(repo, id) {
        args.extend(["-m".into(), "1".into()]);
    }
    args.push(id.to_string());
    git.run(&args.iter().map(String::as_str).collect::<Vec<_>>())?;
    Ok(format!(
        "Cherry-picked {} onto {branch}",
        id.to_hex_with_len(7)
    ))
}

/// Cherry-pick commit `id` onto `branch`, dropped on its label. The checked-out branch gets
/// the usual cherry-pick. Another is left where it is, files and all: the new commit is made
/// without touching them (`git merge-tree --write-tree --merge-base`, git 2.40 and later),
/// with the picked commit's author, date and message, and `branch` moves onto it. When that
/// would conflict it stops, changing nothing, for `branch` to be checked out and the
/// conflicts resolved there. The new commit's id goes in `extra.backup`, to undo it with
/// [`super::Action::DropTip`].
pub(super) fn cherry_pick_onto(
    repo: &gix::Repository,
    git: &Git,
    id: String,
    branch: String,
    extra: &mut Extra,
) -> Result<String> {
    if current_branch(repo).ok().as_deref() == Some(branch.as_str()) {
        return cherry_pick(repo, git, id);
    }
    let id = commit_id(repo, &id)?;
    let short_id = id.to_hex_with_len(7).to_string();
    let full = format!("refs/heads/{branch}");
    let tip = ref_id(repo, &full).ok_or_else(|| format!("There's no branch called {branch}."))?;
    let (id_hex, tip_hex) = (id.to_string(), tip.to_string());
    if git
        .run(&["merge-base", "--is-ancestor", &id_hex, &tip_hex])
        .is_ok()
    {
        return Err(format!("{branch} already has {short_id}.").into());
    }
    let new = match pick_onto(git, &tip_hex, &id_hex)? {
        Picked::New(new) => new,
        Picked::Conflicts => {
            return Err(format!(
                "{short_id} conflicts with {branch}: check out {branch} to cherry-pick it there, \
                 and resolve the conflicts."
            )
            .into());
        }
        Picked::Nothing => {
            return Err(format!("{branch} already has {short_id}'s changes.").into());
        }
        Picked::OldGit => {
            return Err(format!(
                "This needs git 2.40 or later: check out {branch} to cherry-pick {short_id} there."
            )
            .into());
        }
    };
    // Only if it's still where it was.
    let reason = format!("cherry-pick {short_id} onto {branch}");
    git.run(&["update-ref", "-m", &reason, &full, &new, &tip_hex])?;
    extra.backup = Some(new);
    Ok(format!("Cherry-picked {short_id} onto {branch}"))
}

/// What [`pick_onto`] made.
pub(super) enum Picked {
    /// The new commit's id.
    New(String),
    /// Its changes clash with what's there.
    Conflicts,
    /// What's there has its changes already.
    Nothing,
    /// git is older than 2.40, which `merge-tree --write-tree --merge-base` needs.
    OldGit,
}

/// Cherry-pick commit `id` onto commit `tip` without a working tree: the new commit, with
/// `id`'s author, message and changes, whose parent is `tip`. No branch moves.
pub(super) fn pick_onto(git: &Git, tip: &str, id: &str) -> Result<Picked> {
    let parent = git
        .run(&["rev-parse", "--verify", "--quiet", &format!("{id}^1")])
        .map_err(|_| "A repository's first commit can't be cherry-picked onto a branch.")?
        .trim()
        .to_owned();
    let base = format!("--merge-base={parent}");
    let (code, output) = git.run_status(&[
        "merge-tree",
        "--write-tree",
        "--no-messages",
        &base,
        tip,
        id,
    ])?;
    match code {
        Some(0) => {}
        Some(1) => return Ok(Picked::Conflicts),
        _ => return Ok(Picked::OldGit),
    }
    let tree = output.lines().next().unwrap_or_default().trim().to_owned();
    // Nothing to add: the branch has these changes already (picked before, say).
    if git.run(&["rev-parse", &format!("{tip}^{{tree}}")])?.trim() == tree {
        return Ok(Picked::Nothing);
    }
    let who = git.run(&["log", "-1", "--format=%an%x00%ae%x00%ad", "--date=raw", id])?;
    let mut who = who.trim_end_matches('\n').split('\0');
    let (name, email, date) = (
        who.next().unwrap_or_default(),
        who.next().unwrap_or_default(),
        who.next().unwrap_or_default(),
    );
    let message = git.run(&["log", "-1", "--format=%B", id])?;
    let new = git
        .run_with_env(
            &["commit-tree", &tree, "-p", tip, "-m", message.trim_end()],
            &[
                ("GIT_AUTHOR_NAME", name),
                ("GIT_AUTHOR_EMAIL", email),
                ("GIT_AUTHOR_DATE", date),
            ],
        )?
        .trim()
        .to_owned();
    Ok(Picked::New(new))
}

/// Undo [`cherry_pick_onto`] onto a branch that isn't checked out: move `branch` back off its
/// tip `id`, onto `id`'s parent, when it's still there and still not checked out.
pub(super) fn drop_tip(
    repo: &gix::Repository,
    git: &Git,
    branch: String,
    id: String,
) -> Result<String> {
    if current_branch(repo).ok().as_deref() == Some(branch.as_str()) {
        return Err(format!("{branch} is checked out now, so it's left as it is.").into());
    }
    let id = commit_id(repo, &id)?;
    let full = format!("refs/heads/{branch}");
    if ref_id(repo, &full) != Some(id) {
        return Err(format!("{branch} has moved on since, so it's left as it is.").into());
    }
    let id_hex = id.to_string();
    let parent = git
        .run(&["rev-parse", "--verify", "--quiet", &format!("{id_hex}^1")])?
        .trim()
        .to_owned();
    git.run(&[
        "update-ref",
        "-m",
        "undo a cherry-pick",
        &full,
        &parent,
        &id_hex,
    ])?;
    Ok(format!("Took {} back off {branch}", id.to_hex_with_len(7)))
}

/// Make a new commit that undoes a commit.
pub(super) fn revert(repo: &gix::Repository, git: &Git, id: String) -> Result<String> {
    let id = commit_id(repo, &id)?;
    let mut args = vec!["revert".to_owned(), "--no-edit".to_owned()];
    if is_merge(repo, id) {
        args.extend(["-m".into(), "1".into()]);
    }
    args.push(id.to_string());
    git.run(&args.iter().map(String::as_str).collect::<Vec<_>>())?;
    Ok(format!("Reverted {}", id.to_hex_with_len(7)))
}

/// Cherry-pick several commits, in the order given (oldest first).
pub(super) fn cherry_pick_many(
    repo: &gix::Repository,
    git: &Git,
    ids: Vec<String>,
) -> Result<String> {
    let ids = commit_ids(repo, &ids)?;
    if ids.iter().any(|&id| is_merge(repo, id)) {
        return Err("Merge commits can only be cherry-picked one at a time.".into());
    }
    let branch = current_branch(repo).unwrap_or_else(|_| "HEAD".into());
    let mut args = vec!["cherry-pick".to_owned()];
    args.extend(ids.iter().map(ToString::to_string));
    git.run(&args.iter().map(String::as_str).collect::<Vec<_>>())?;
    Ok(format!(
        "Cherry-picked {} onto {branch}",
        count(ids.len(), "commit")
    ))
}

/// Revert several commits, in the order given (newest first).
pub(super) fn revert_many(repo: &gix::Repository, git: &Git, ids: Vec<String>) -> Result<String> {
    let ids = commit_ids(repo, &ids)?;
    if ids.iter().any(|&id| is_merge(repo, id)) {
        return Err("Merge commits can only be reverted one at a time.".into());
    }
    let mut args = vec!["revert".to_owned(), "--no-edit".to_owned()];
    args.extend(ids.iter().map(ToString::to_string));
    git.run(&args.iter().map(String::as_str).collect::<Vec<_>>())?;
    Ok(format!("Reverted {}", count(ids.len(), "commit")))
}

/// Rewrite the commits after `onto` on the checked-out branch: reorder, reword,
/// squash, fix up or drop them. `steps` lists every one of those commits, oldest first.
pub(super) fn interactive_rebase(
    repo: &gix::Repository,
    git: &Git,
    onto: String,
    steps: Vec<RebaseStep>,
) -> Result<String> {
    let branch = current_branch(repo).ok();
    let before = branch
        .as_ref()
        .and_then(|branch| ref_id(repo, &format!("refs/heads/{branch}")));
    let tips = branch_tips(git);
    let result = rewrite(repo, git, Some(&onto), &steps, false, None);
    let Some(branch) = branch else {
        return result;
    };
    back_up_rewrite(repo, git, &branch, before);
    let moved = moved_along(repo, git, &branch, &tips);
    result.map(|message| format!("{message}{}", and_moved(&moved)))
}

/// Fold the staged changes into commit `id` of the checked-out branch. Unstaged changes
/// are put aside while the commits after it are rewritten, and put back after.
pub(super) fn fixup_into(repo: &gix::Repository, git: &Git, id: String) -> Result<String> {
    let branch = current_branch(repo)?;
    let id = commit_id(repo, &id)?;
    let target = id.to_string();
    let short_id = id.to_hex_with_len(7).to_string();
    if git
        .run(&["merge-base", "--is-ancestor", &target, "HEAD"])
        .is_err()
    {
        return Err(format!("{short_id} isn't part of {branch}'s history.").into());
    }
    if is_merge(repo, id) {
        return Err("A merge commit can't be fixed up.".into());
    }
    let range = format!("{target}..HEAD");
    if !git
        .run(&["rev-list", "--merges", &range])?
        .trim()
        .is_empty()
    {
        return Err(format!(
            "The commits after {short_id} include merges, which can't be rewritten this way."
        )
        .into());
    }
    if git.run(&["diff", "--cached", "--quiet"]).is_ok() {
        return Err("Stage the changes to fix it up with first.".into());
    }
    let parent = repo
        .find_commit(id)
        .map_err(|e| format!("Could not read {short_id}: {e}"))?
        .parent_ids()
        .next()
        .map(|parent| parent.detach().to_string());

    let before = ref_id(repo, &format!("refs/heads/{branch}"));
    let tips = branch_tips(git);
    git.run(&["commit", "--quiet", "--fixup", &target])?;
    // The rebase's to-do list already has the fixup in place (--autosquash), and the
    // branches built on these commits move along (--update-refs): nothing to edit.
    let mut args = vec!["rebase", "--interactive", "--autosquash", "--autostash"];
    if updates_refs(git) {
        args.push("--update-refs");
    }
    args.push(parent.as_deref().unwrap_or("--root"));
    let result = git.run_with_env(&args, &[("GIT_SEQUENCE_EDITOR", ":")]);
    back_up_rewrite(repo, git, &branch, before);
    let moved = moved_along(repo, git, &branch, &tips);
    result?;
    Ok(format!(
        "Fixed up {short_id} with your staged changes{}",
        and_moved(&moved)
    ))
}

/// Give commit `id` of the checked-out branch a new message. The newest one is amended,
/// leaving what's staged out of it; an older one is reworded by an interactive rebase that
/// makes the commits after it again on top of it (and moves the branches built on them
/// along). Its files don't change, so uncommitted changes are put aside meanwhile.
pub(super) fn edit_message(
    repo: &gix::Repository,
    git: &Git,
    id: String,
    message: String,
    extra: &mut Extra,
) -> Result<String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write the new message first.".into());
    }
    let summary = message.lines().next().unwrap_or_default();
    let branch = current_branch(repo)?;
    let id = commit_id(repo, &id)?;
    let target = id.to_string();
    let short_id = id.to_hex_with_len(7).to_string();
    let before = ref_id(repo, &format!("refs/heads/{branch}"));
    if before == Some(id) {
        git.run(&[
            "commit",
            "--amend",
            "--only",
            "--allow-empty",
            "--quiet",
            "--cleanup=strip",
            "--message",
            message,
        ])
        .map_err(|error| super::hooks::explain(git, error, false))?;
        back_up_rewrite(repo, git, &branch, before);
        extra.commit = git
            .run(&["rev-parse", "HEAD"])
            .ok()
            .map(|id| id.trim().to_owned());
        return Ok(format!("Edited the message: {summary}"));
    }
    if git
        .run(&["merge-base", "--is-ancestor", &target, "HEAD"])
        .is_err()
    {
        return Err(format!("{short_id} isn't part of {branch}'s history.").into());
    }
    if is_merge(repo, id) {
        return Err(
            "A merge commit's message can only be edited while it's the newest commit.".into(),
        );
    }
    let later: Vec<String> = git
        .run(&["rev-list", "--reverse", &format!("{target}..HEAD")])?
        .lines()
        .map(str::to_owned)
        .collect();
    let parent = repo
        .find_commit(id)
        .map_err(|e| format!("Could not read {short_id}: {e}"))?
        .parent_ids()
        .next()
        .map(|parent| parent.detach().to_string());
    let steps: Vec<RebaseStep> = std::iter::once(RebaseStep {
        id: target,
        action: StepAction::Reword,
        message: Some(message.to_owned()),
    })
    .chain(later.iter().map(|id| RebaseStep {
        id: id.clone(),
        action: StepAction::Pick,
        message: None,
    }))
    .collect();
    let tips = branch_tips(git);
    let result = rewrite(repo, git, parent.as_deref(), &steps, true, None);
    back_up_rewrite(repo, git, &branch, before);
    let moved = moved_along(repo, git, &branch, &tips);
    result?;
    // The commits after it are made again on top of it, as many as before.
    extra.commit = git
        .run(&["rev-parse", &format!("HEAD~{}", later.len())])
        .ok()
        .map(|id| id.trim().to_owned());
    Ok(format!(
        "Edited the message: {summary}{}",
        and_moved(&moved)
    ))
}

/// Make one commit of commits that follow one another on the checked-out branch (`ids`,
/// oldest first), with `message`: the oldest one, given the new message, with the others
/// folded into it (fixups), so it keeps its author and date. The commits after them are
/// made again on top of it, and the branches built on them move along. The files end up as
/// they were, so uncommitted changes are put aside meanwhile and nothing can conflict.
pub(super) fn squash_commits(
    repo: &gix::Repository,
    git: &Git,
    ids: Vec<String>,
    message: String,
    extra: &mut Extra,
) -> Result<String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write the squashed commit's message first.".into());
    }
    if ids.len() < 2 {
        return Err("Choose two or more commits to squash.".into());
    }
    let branch = current_branch(repo)?;
    let ids = commit_ids(repo, &ids)?;
    if let Some(merge) = ids.iter().find(|id| is_merge(repo, **id)) {
        return Err(format!(
            "{} is a merge commit, and merge commits can't be squashed.",
            merge.to_hex_with_len(7)
        )
        .into());
    }
    let ids: Vec<String> = ids.iter().map(ToString::to_string).collect();
    let (oldest, newest) = (&ids[0], &ids[ids.len() - 1]);
    if git
        .run(&["merge-base", "--is-ancestor", newest, "HEAD"])
        .is_err()
    {
        return Err(format!("{} isn't part of {branch}'s history.", &newest[..7]).into());
    }
    let parent = commit_id(repo, oldest)
        .ok()
        .and_then(|id| repo.find_commit(id).ok())
        .and_then(|commit| commit.parent_ids().next().map(|p| p.detach().to_string()));
    // Exactly these, one after another: nothing else between the oldest and the newest.
    let range = parent
        .as_ref()
        .map_or_else(|| newest.clone(), |parent| format!("{parent}..{newest}"));
    let between: Vec<String> = git
        .run(&["rev-list", "--reverse", &range])?
        .lines()
        .map(str::to_owned)
        .collect();
    if between != ids {
        return Err(
            "The commits to squash have to follow one another, with no other commits between them."
                .into(),
        );
    }
    let later: Vec<String> = git
        .run(&["rev-list", "--reverse", &format!("{newest}..HEAD")])?
        .lines()
        .map(str::to_owned)
        .collect();
    let steps: Vec<RebaseStep> = std::iter::once(RebaseStep {
        id: oldest.clone(),
        action: StepAction::Reword,
        message: Some(message.to_owned()),
    })
    .chain(ids[1..].iter().map(|id| RebaseStep {
        id: id.clone(),
        action: StepAction::Fixup,
        message: None,
    }))
    .chain(later.iter().map(|id| RebaseStep {
        id: id.clone(),
        action: StepAction::Pick,
        message: None,
    }))
    .collect();
    let before = ref_id(repo, &format!("refs/heads/{branch}"));
    let tips = branch_tips(git);
    let result = rewrite(repo, git, parent.as_deref(), &steps, true, None);
    back_up_rewrite(repo, git, &branch, before);
    let moved = moved_along(repo, git, &branch, &tips);
    result?;
    // The commits after them are made again on top of it, as many as before.
    extra.commit = git
        .run(&["rev-parse", &format!("HEAD~{}", later.len())])
        .ok()
        .map(|id| id.trim().to_owned());
    Ok(format!(
        "Squashed {} into one{}",
        count(ids.len(), "commit"),
        and_moved(&moved)
    ))
}

/// Stop on commit `id` of the checked-out branch with its changes staged, to change what it
/// holds: an interactive rebase picks it and stops, and a soft reset takes it off again.
/// Uncommitted changes are put aside until it's saved or given up (see [`PUT_ASIDE`]).
pub(super) fn edit_contents(repo: &gix::Repository, git: &Git, id: String) -> Result<String> {
    let branch = current_branch(repo)?;
    let id = commit_id(repo, &id)?;
    let target = id.to_string();
    let short_id = id.to_hex_with_len(7).to_string();
    if git
        .run(&["merge-base", "--is-ancestor", &target, "HEAD"])
        .is_err()
    {
        return Err(format!("{short_id} isn't part of {branch}'s history.").into());
    }
    if is_merge(repo, id) {
        return Err("A merge commit's contents can't be edited this way.".into());
    }
    let commit = repo
        .find_commit(id)
        .map_err(|e| format!("Could not read {short_id}: {e}"))?;
    let summary = commit
        .message()
        .map(|m| m.summary().to_str_lossy().into_owned())
        .unwrap_or_default();
    let Some(parent) = commit
        .parent_ids()
        .next()
        .map(|parent| parent.detach().to_string())
    else {
        return Err("The first commit's contents can't be edited this way.".into());
    };
    let later: Vec<String> = git
        .run(&["rev-list", "--reverse", &format!("{target}..HEAD")])?
        .lines()
        .map(str::to_owned)
        .collect();
    let steps: Vec<RebaseStep> = std::iter::once(&target)
        .chain(&later)
        .map(|id| RebaseStep {
            id: id.clone(),
            action: StepAction::Pick,
            message: None,
        })
        .collect();
    let before = ref_id(repo, &format!("refs/heads/{branch}"));
    // Uncommitted changes, new files too, are put aside while it's edited, so that its own
    // changes are the only ones there (git's autostash would leave new files among them).
    let put = put_aside(
        git,
        &format!("ForgeGIT: your changes from before editing {short_id}"),
    )?;
    let result = rewrite(repo, git, Some(&parent), &steps, false, Some(&target));
    back_up_rewrite(repo, git, &branch, before);
    if let Some(id) = &put {
        if rebasing(repo) {
            note_put_aside(repo, id)?;
        } else if pop_by_id(git, id).is_err() {
            let error = result
                .err()
                .map_or_else(String::new, |e| format!("{e}\n\n"));
            return Err(format!("{error}Your uncommitted changes are in the stash list.").into());
        }
    }
    result?;
    // Stopped right after picking it: take it off again, keeping its changes staged.
    git.run(&["reset", "--soft", "HEAD~1"])?;
    std::fs::write(repo.git_dir().join(EDITING_MARKER), format!("{target}\n"))
        .map_err(|e| format!("Could not start editing it: {e}"))?;
    Ok(format!("Editing {short_id} {summary}"))
}

/// Commit the staged changes as the commit being edited, with `message` and its author and
/// date, then make the commits after it again on top. Changes that aren't staged stay
/// uncommitted. `branch` and `tip` are where the edit started from, to check it still is.
pub(super) fn save_edited_commit(
    repo: &gix::Repository,
    git: &Git,
    message: String,
    no_verify: bool,
    branch: String,
    tip: String,
    extra: &mut Extra,
) -> Result<String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write a commit message first.".into());
    }
    let summary = message.lines().next().unwrap_or_default();
    let editing = crate::repo::editing(repo)
        .filter(|editing| editing.tip == tip)
        .ok_or("No commit is being edited any more. Refresh and try again.")?;
    let head_name =
        std::fs::read_to_string(repo.git_dir().join("rebase-merge/head-name")).unwrap_or_default();
    if head_name.trim() != format!("refs/heads/{branch}") {
        return Err("No commit is being edited any more. Refresh and try again.".into());
    }
    if git.run(&["diff", "--cached", "--quiet"]).is_ok() {
        return Err("Nothing is staged: stage what the commit should hold.".into());
    }
    let short_id = &editing.id[..7];
    // Its author and when it was written stay as they were.
    let date = git.run(&["log", "-1", "--format=%ad", "--date=raw", &editing.id])?;
    let date = format!("@{}", date.trim());
    let mut args = vec!["commit", "--quiet", "--cleanup=strip", "--message", message];
    if no_verify {
        args.push("--no-verify");
    }
    git.run_with_env(
        &args,
        &[
            ("GIT_AUTHOR_NAME", &editing.author_name),
            ("GIT_AUTHOR_EMAIL", &editing.author_email),
            ("GIT_AUTHOR_DATE", &date),
        ],
    )
    .map_err(|error| super::hooks::explain(git, error, false))?;
    let edited = git.run(&["rev-parse", "HEAD"])?.trim().to_owned();
    let _ = std::fs::remove_file(repo.git_dir().join(EDITING_MARKER));
    // What's left out of it is put aside too while the commits after it are made again
    // (git won't carry on with changes that aren't staged).
    if let Some(id) = put_aside(
        git,
        &format!("ForgeGIT: left out of {short_id} while editing it"),
    )? {
        note_put_aside(repo, &id)?;
    }
    let put = put_aside_ids(repo);
    let tips = branch_tips(git);
    let result = git.run(&["rebase", "--continue"]);
    let moved = moved_along(repo, git, &branch, &tips);
    let put_back = put_back_when_done(repo, git, &put);
    if let Err(error) = result {
        return Err(match put_back {
            None if !put.is_empty() => format!(
                "{error}\n\nYour other uncommitted changes are put aside in the stash list until it's done."
            )
            .into(),
            Some(false) => format!("{error}\n\n{CLASHED}.").into(),
            _ => error,
        });
    }
    extra.commit = Some(edited);
    extra.backup = ref_id(repo, &format!("refs/heads/{branch}")).map(|id| id.to_string());
    Ok(format!(
        "Saved the edited commit: {summary}{}{}",
        and_moved(&moved),
        clashed(put_back)
    ))
}

/// While a commit is being edited: the stashes holding the uncommitted changes put aside for
/// it (from before it was edited, then any left out of it when it's saved), one id a line,
/// put back when the rebase is over, done or given up. It lives in the rebase's own folder,
/// so it goes with it.
const PUT_ASIDE: &str = "rebase-merge/forgegit-put-aside";

/// What's said when changes put aside can't all be put back.
const CLASHED: &str =
    "Some of your uncommitted changes clash with how things are now, so they're in the stash list";

/// [`CLASHED`] after a message, when changes put aside couldn't all be put back.
pub(super) fn clashed(put_back: Option<bool>) -> String {
    if put_back == Some(false) {
        format!(". {CLASHED}")
    } else {
        String::new()
    }
}

/// A rebase is in progress (or stopped).
fn rebasing(repo: &gix::Repository) -> bool {
    repo.git_dir().join("rebase-merge").exists()
}

/// Put every uncommitted change aside, new files too, in a stash called `message`: its id,
/// or nothing when there was nothing to put aside.
fn put_aside(git: &Git, message: &str) -> Result<Option<String>> {
    // A submodule checked out elsewhere stays as it is: stashing doesn't move it.
    if git
        .run(&["status", "--porcelain", "--ignore-submodules=all"])?
        .trim()
        .is_empty()
    {
        return Ok(None);
    }
    let before = stash_top(git).map(|top| top.trim().to_owned());
    git.run(&[
        "stash",
        "push",
        "--quiet",
        "--include-untracked",
        "--message",
        message,
    ])?;
    Ok(stash_top(git)
        .map(|top| top.trim().to_owned())
        .filter(|top| Some(top) != before.as_ref()))
}

/// Remember a stash put aside while editing a commit (see [`PUT_ASIDE`]).
fn note_put_aside(repo: &gix::Repository, id: &str) -> Result<()> {
    use std::io::Write as _;
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(repo.git_dir().join(PUT_ASIDE))
        .and_then(|mut file| writeln!(file, "{id}"))
        .map_err(|e| format!("Could not put your changes aside: {e}").into())
}

/// The stashes put aside while editing a commit, oldest first (see [`PUT_ASIDE`]). Read
/// before a rebase command, as it goes with the rebase when it's over.
pub(super) fn put_aside_ids(repo: &gix::Repository) -> Vec<String> {
    std::fs::read_to_string(repo.git_dir().join(PUT_ASIDE))
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect()
}

/// After a rebase command: once the rebase is over, put back the stashes `ids` put aside
/// while editing a commit, oldest first. Whether they all went back (those that clash stay
/// in the stash list), or nothing while it's still going or there's nothing to put back.
pub(super) fn put_back_when_done(
    repo: &gix::Repository,
    git: &Git,
    ids: &[String],
) -> Option<bool> {
    if ids.is_empty() || rebasing(repo) {
        return None;
    }
    let mut all = true;
    for id in ids {
        all &= pop_by_id(git, id).is_ok();
    }
    Some(all)
}

/// Put back the stash with this id (wherever it is in the list), staged changes staged again
/// when possible, and remove it.
fn pop_by_id(git: &Git, id: &str) -> Result<()> {
    let list = git.run(&["stash", "list", "--format=%H"])?;
    let index = list
        .lines()
        .position(|line| line.trim() == id)
        .ok_or("The changes put aside aren't in the stash list.")?;
    let stash = format!("stash@{{{index}}}");
    match git.run(&["stash", "pop", "--quiet", "--index", &stash]) {
        Err(error) if error.to_string().contains("--index") => {
            git.run(&["stash", "pop", "--quiet", &stash]).map(drop)
        }
        result => result.map(drop),
    }
}

/// Rewrite the commits after `onto` (every commit, from the first, without it): git's own
/// interactive rebase, with the to-do list written for it instead of edited by hand. With
/// `autostash`, uncommitted changes are put aside while it runs, and put back after. With
/// `stop_after`, it stops right after that commit, before the branches on it move along.
fn rewrite(
    repo: &gix::Repository,
    git: &Git,
    onto: Option<&str>,
    steps: &[RebaseStep],
    autostash: bool,
    stop_after: Option<&str>,
) -> Result<String, Error> {
    let branch = current_branch(repo)?;
    let onto = onto
        .map(|onto| commit_id(repo, onto).map(|id| id.to_string()))
        .transpose()?;
    if let Some(onto) = &onto
        && git
            .run(&["merge-base", "--is-ancestor", onto, "HEAD"])
            .is_err()
    {
        return Err(format!("{} isn't part of {branch}'s history.", &onto[..7]).into());
    }
    let range = onto
        .as_ref()
        .map_or_else(|| "HEAD".to_owned(), |onto| format!("{onto}..HEAD"));
    if !git
        .run(&["rev-list", "--merges", &range])?
        .trim()
        .is_empty()
    {
        return Err(
            "Those commits include merges, which can't be rewritten this way. Use git in a terminal for this one."
                .into(),
        );
    }
    let mut expected: Vec<String> = git
        .run(&["rev-list", &range])?
        .lines()
        .map(str::to_owned)
        .collect();
    if expected.is_empty() {
        return Err("There are no commits after that one to rewrite.".into());
    }
    let mut given: Vec<String> = steps.iter().map(|step| step.id.clone()).collect();
    expected.sort();
    given.sort();
    if given != expected {
        return Err("The branch changed. Refresh and try again.".into());
    }
    match steps.iter().find(|step| step.action != StepAction::Drop) {
        None => {
            return Err(
                "Every commit would be dropped. To do that, hard reset to the commit instead."
                    .into(),
            );
        }
        Some(first) if matches!(first.action, StepAction::Squash | StepAction::Fixup) => {
            return Err(
                "The oldest commit kept can't be squashed or fixed up: there's no commit before it to combine with."
                    .into(),
            );
        }
        _ => {}
    }

    // The to-do list and new messages live in the git folder until the rebase is done
    // (it may stop for conflicts and be continued later).
    let folder = repo.git_dir().join("forgegit-rebase");
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).map_err(|e| format!("Could not prepare the rebase: {e}"))?;
    let executable = sh_quote(&git.script_program());
    // Other branches pointing at these commits (stacked on them): moved along with them,
    // as git's own --update-refs does, by an update-ref line after each one's commit.
    let update_refs = updates_refs(git);
    let mut stacked: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    if update_refs {
        for (name, id) in branch_tips(git) {
            if name != branch {
                stacked.entry(id).or_default().push(name);
            }
        }
    }
    let mut todo = String::new();
    for (index, step) in steps.iter().enumerate() {
        let id = &step.id;
        match step.action {
            StepAction::Pick => todo.push_str(&format!("pick {id}\n")),
            StepAction::Squash => todo.push_str(&format!("squash {id}\n")),
            StepAction::Fixup => todo.push_str(&format!("fixup {id}\n")),
            StepAction::Drop => todo.push_str(&format!("drop {id}\n")),
            StepAction::Reword => {
                let message = step
                    .message
                    .as_deref()
                    .map(str::trim)
                    .filter(|m| !m.is_empty())
                    .ok_or("Write the new message for each commit you reword.")?;
                let file = folder.join(format!("message-{index}.txt"));
                std::fs::write(&file, message)
                    .map_err(|e| format!("Could not prepare the rebase: {e}"))?;
                let file = sh_quote(&git.path_arg(&file)?);
                todo.push_str(&format!(
                    "pick {id}\nexec {executable} commit --amend --quiet --allow-empty --cleanup=strip --file {file}\n"
                ));
            }
        }
        if stop_after == Some(id.as_str()) {
            todo.push_str("break\n");
        }
        for name in stacked.get(id).into_iter().flatten() {
            todo.push_str(&format!("update-ref refs/heads/{name}\n"));
        }
    }
    let todo_file = folder.join("todo");
    std::fs::write(&todo_file, todo).map_err(|e| format!("Could not prepare the rebase: {e}"))?;
    // git hands its to-do file to this "editor", which replaces it with ours.
    let editor = format!("cp {}", sh_quote(&git.path_arg(&todo_file)?));
    let mut args = vec!["rebase", "--interactive", "--no-autosquash"];
    if update_refs {
        args.push("--update-refs");
    }
    if autostash {
        args.push("--autostash");
    }
    args.push(onto.as_deref().unwrap_or("--root"));
    git.run_with_env(&args, &[("GIT_SEQUENCE_EDITOR", &editor)])?;
    let _ = std::fs::remove_dir_all(&folder);
    Ok(format!("Rewrote {}'s history", branch))
}

/// A string in single quotes for git's shell, with forward slashes (git's shell on
/// Windows reads `C:/…` paths too).
pub(super) fn sh_quote(text: &str) -> String {
    format!("'{}'", text.replace('\\', "/").replace('\'', "'\\''"))
}
