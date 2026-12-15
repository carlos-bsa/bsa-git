//! Merging, rebasing, cherry-picking and reverting, and resolving their conflicts.

mod common;

use common::{TempRepo, files, head, outcome, parents, read, run, stash_count, with_identity};
use forgegit_lib::actions::{Action, MergeMode, Side};
use forgegit_lib::repo::{FileStatus, OperationKind};
use forgegit_lib::{actions, repo};

#[test]
fn merges_branches() {
    let mut repo = TempRepo::new("merge-action");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    repo.commit("b.txt", "feature work");
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit("c.txt", "main work");

    let message = run(
        &repo,
        Action::Merge {
            target: "feature".into(),
            mode: MergeMode::Default,
        },
    )
    .unwrap();
    assert_eq!(message, "Merged feature into main");
    assert_eq!(parents(&repo, "HEAD"), 2);
    assert!(repo.path().join("b.txt").exists());
    assert!(
        run(
            &repo,
            Action::Merge {
                target: "--abort".into(),
                mode: MergeMode::Default
            }
        )
        .is_err()
    );
    assert!(
        run(
            &repo,
            Action::Merge {
                target: "missing".into(),
                mode: MergeMode::Default
            }
        )
        .is_err()
    );
}

#[test]
fn stops_a_merge_on_conflicts_then_continues_or_aborts() {
    let mut repo = TempRepo::new("merge-conflict");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    repo.commit("a.txt", "feature");
    repo.git(&["switch", "--quiet", "main"]);
    let before = repo.commit("a.txt", "main");

    let error = run(
        &repo,
        Action::Merge {
            target: "feature".into(),
            mode: MergeMode::Default,
        },
    )
    .unwrap_err();
    assert!(error.contains("CONFLICT"), "{error}");
    let snapshot = repo::load(repo.path(), 100, true).unwrap();
    let operation = snapshot.operation.unwrap();
    assert_eq!(operation.kind, OperationKind::Merge);
    assert!(
        operation
            .message
            .unwrap()
            .starts_with("Merge branch 'feature'")
    );
    let unstaged = snapshot.worktree.unwrap().unstaged;
    assert_eq!(files(&unstaged), vec![("a.txt", FileStatus::Conflicted)]);

    // Resolve, stage, and finish the merge.
    std::fs::write(repo.path().join("a.txt"), "resolved").unwrap();
    run(
        &repo,
        Action::Stage {
            paths: vec!["a.txt".into()],
        },
    )
    .unwrap();
    assert_eq!(
        run(&repo, Action::ContinueOperation).unwrap(),
        "Finished the merge"
    );
    assert_eq!(parents(&repo, "HEAD"), 2);
    assert!(
        repo::load(repo.path(), 100, false)
            .unwrap()
            .operation
            .is_none()
    );

    // The same conflict again, but abort this time.
    repo.git(&["reset", "--quiet", "--hard", &before]);
    run(
        &repo,
        Action::Merge {
            target: "feature".into(),
            mode: MergeMode::Default,
        },
    )
    .unwrap_err();
    assert_eq!(
        run(&repo, Action::AbortOperation).unwrap(),
        "Aborted the merge"
    );
    assert_eq!(head(&repo), before);
    assert!(
        repo::load(repo.path(), 100, false)
            .unwrap()
            .operation
            .is_none()
    );
    assert!(
        run(&repo, Action::AbortOperation).is_err(),
        "nothing left to abort"
    );
}

#[test]
fn rebases_and_handles_conflicts() {
    let mut repo = TempRepo::new("rebase");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    repo.commit("b.txt", "feature work");
    repo.git(&["switch", "--quiet", "main"]);
    let main = repo.commit("c.txt", "main work");
    repo.git(&["switch", "--quiet", "feature"]);

    assert_eq!(
        run(
            &repo,
            Action::Rebase {
                onto: "main".into()
            }
        )
        .unwrap(),
        "Rebased feature onto main"
    );
    assert_eq!(repo.git(&["rev-parse", "HEAD~1"]), main);

    // A conflicting commit: abort puts everything back, skip leaves the commit out.
    repo.commit("c.txt", "feature changes c too");
    repo.git(&["switch", "--quiet", "main"]);
    let main = repo.commit("c.txt", "main changes c");
    repo.git(&["switch", "--quiet", "feature"]);
    let before = head(&repo);
    run(
        &repo,
        Action::Rebase {
            onto: "main".into(),
        },
    )
    .unwrap_err();
    let snapshot = repo::load(repo.path(), 100, false).unwrap();
    let operation = snapshot.operation.unwrap();
    assert_eq!(operation.kind, OperationKind::Rebase);
    assert_eq!(operation.branch.as_deref(), Some("feature"));
    run(&repo, Action::AbortOperation).unwrap();
    assert_eq!(head(&repo), before);

    run(
        &repo,
        Action::Rebase {
            onto: "main".into(),
        },
    )
    .unwrap_err();
    run(&repo, Action::SkipCommit).unwrap();
    assert!(
        repo::load(repo.path(), 100, false)
            .unwrap()
            .operation
            .is_none()
    );
    assert_eq!(
        repo.git(&["rev-parse", "HEAD~1"]),
        main,
        "the other commit was kept"
    );
}

#[test]
fn cherry_picks_and_reverts() {
    let mut repo = TempRepo::new("pick-revert");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    let picked = repo.commit("b.txt", "Add b");
    repo.git(&["switch", "--quiet", "main"]);

    let message = run(&repo, Action::CherryPick { id: picked.clone() }).unwrap();
    assert_eq!(message, format!("Cherry-picked {} onto main", &picked[..7]));
    assert_eq!(repo.git(&["log", "-1", "--format=%s"]), "Add b");
    assert!(repo.path().join("b.txt").exists());

    let added = head(&repo);
    run(&repo, Action::Revert { id: added }).unwrap();
    assert!(
        repo.git(&["log", "-1", "--format=%s"])
            .starts_with("Revert \"Add b\"")
    );
    assert!(!repo.path().join("b.txt").exists());

    // Reverting a merge commit works too (against its first parent).
    repo.git(&["merge", "--quiet", "--no-ff", "--no-edit", "feature"]);
    let merge = head(&repo);
    run(&repo, Action::Revert { id: merge }).unwrap();
    assert!(!repo.path().join("b.txt").exists());
}

#[test]
fn cherry_picks_onto_a_branch_that_isnt_checked_out() {
    let mut repo = TempRepo::new("pick-onto");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "release"]);
    repo.commit("a.txt", "Release a");
    repo.git(&["switch", "--quiet", "--create", "feature", "main"]);
    let picked = repo.commit("b.txt", "Add b");
    let conflicting = repo.commit("a.txt", "Feature a");
    repo.git(&["switch", "--quiet", "main"]);
    let before = repo.git(&["rev-parse", "release"]);
    let main_before = head(&repo);
    std::fs::write(repo.path().join("notes.txt"), "work in progress\n").unwrap();
    let onto = |id: &str, branch: &str| Action::CherryPickOnto {
        id: id.to_owned(),
        branch: branch.to_owned(),
    };

    // A new commit on release, with the picked one's message and author; main, its files
    // and the work in progress are as they were.
    let done = outcome(&repo, onto(&picked, "release"));
    assert_eq!(
        done.message,
        format!("Cherry-picked {} onto release", &picked[..7])
    );
    let new = repo.git(&["rev-parse", "release"]);
    assert_eq!(done.backup.as_deref(), Some(new.as_str()));
    assert_eq!(repo.git(&["rev-parse", "release^"]), before);
    assert_eq!(
        repo.git(&["log", "-1", "--format=%s|%an", "release"]),
        "Add b|Test Author"
    );
    assert_eq!(repo.git(&["show", "release:b.txt"]), "Add b");
    assert_eq!(repo.git(&["show", "release:a.txt"]), "Release a");
    assert_eq!(head(&repo), main_before);
    assert!(!repo.path().join("b.txt").exists());
    assert_eq!(read(&repo, "notes.txt"), "work in progress\n");

    // Again: release has it already. One that conflicts there: nothing changes.
    let again = run(&repo, onto(&picked, "release")).unwrap_err();
    assert!(again.contains("already has"), "{again}");
    let conflict = run(&repo, onto(&conflicting, "release")).unwrap_err();
    assert!(conflict.contains("conflicts with release"), "{conflict}");
    assert_eq!(repo.git(&["rev-parse", "release"]), new);

    // Undo: back where it was. Not twice: it has moved on since.
    let drop = || Action::DropTip {
        branch: "release".into(),
        id: new.clone(),
    };
    run(&repo, drop()).unwrap();
    assert_eq!(repo.git(&["rev-parse", "release"]), before);
    let twice = run(&repo, drop()).unwrap_err();
    assert!(twice.contains("moved on"), "{twice}");

    // Onto the checked-out branch: the usual cherry-pick.
    run(&repo, onto(&picked, "main")).unwrap();
    assert_eq!(read(&repo, "b.txt"), "Add b");
}

#[test]
fn cherry_picks_and_reverts_several_commits() {
    let mut repo = TempRepo::new("multi-pick");
    with_identity(&repo);
    repo.commit("base.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    let one = repo.commit("notes.txt", "one");
    let two = repo.commit("notes.txt", "one\ntwo");
    repo.git(&["switch", "--quiet", "main"]);

    let message = run(
        &repo,
        Action::CherryPickMany {
            ids: vec![one.clone(), two.clone()],
        },
    )
    .unwrap();
    assert_eq!(message, "Cherry-picked 2 commits onto main");
    assert_eq!(read(&repo, "notes.txt"), "one\ntwo");
    // In order: the second one builds on the first. (git joins a two-line subject.)
    assert_eq!(repo.git(&["log", "-2", "--format=%s"]), "one two\none");

    let picked_two = head(&repo);
    let picked_one = repo.git(&["rev-parse", "HEAD~1"]);
    run(
        &repo,
        Action::RevertMany {
            ids: vec![picked_two, picked_one],
        },
    )
    .unwrap();
    assert!(!repo.path().join("notes.txt").exists());

    let twice = run(
        &repo,
        Action::CherryPickMany {
            ids: vec![one.clone(), one],
        },
    );
    assert!(twice.unwrap_err().contains("twice"));
}

#[test]
fn rewrites_history_interactively() {
    use actions::{RebaseStep, StepAction};
    let mut repo = TempRepo::new("interactive");
    with_identity(&repo);
    let base = repo.commit("base.txt", "base");
    let a = repo.commit("a.txt", "Add a");
    let b = repo.commit("b.txt", "Add b");
    let c = repo.commit("c.txt", "Add c");
    let d = repo.commit("d.txt", "Add d");
    let e = repo.commit("e.txt", "Add e");
    let f = repo.commit("f.txt", "Add f");
    let step = |id: &str, action: StepAction| RebaseStep {
        id: id.to_owned(),
        action,
        message: None,
    };

    let missing = run(
        &repo,
        Action::InteractiveRebase {
            onto: base.clone(),
            steps: vec![step(&a, StepAction::Pick)],
        },
    );
    assert!(missing.unwrap_err().contains("changed"));
    let squash_first = run(
        &repo,
        Action::InteractiveRebase {
            onto: d.clone(),
            steps: vec![step(&e, StepAction::Squash), step(&f, StepAction::Pick)],
        },
    );
    assert!(squash_first.unwrap_err().contains("oldest"));

    let steps = vec![
        step(&b, StepAction::Pick),
        step(&a, StepAction::Pick),
        RebaseStep {
            id: c.clone(),
            action: StepAction::Reword,
            message: Some("Add c, reworded\n\nWith a body.".into()),
        },
        step(&d, StepAction::Fixup),
        step(&e, StepAction::Squash),
        step(&f, StepAction::Drop),
    ];
    let message = run(
        &repo,
        Action::InteractiveRebase {
            onto: base.clone(),
            steps,
        },
    )
    .unwrap();
    assert_eq!(message, "Rewrote main's history");
    assert_eq!(
        repo.git(&["log", "--format=%s", &format!("{base}..HEAD")]),
        "Add c, reworded\nAdd a\nAdd b"
    );
    let combined = repo.git(&["log", "-1", "--format=%B"]);
    assert!(combined.contains("With a body."), "{combined}");
    assert!(
        combined.contains("Add e"),
        "squash keeps both messages: {combined}"
    );
    assert!(
        !combined.contains("Add d"),
        "fixup drops its message: {combined}"
    );
    assert!(!combined.contains('#'), "no comment lines: {combined}");
    for file in ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"] {
        assert!(repo.path().join(file).exists(), "{file}");
    }
    assert!(!repo.path().join("f.txt").exists(), "dropped");
    assert_eq!(repo.git(&["status", "--porcelain"]), "");
    assert!(
        !repo.path().join(".git/forgegit-rebase").exists(),
        "cleaned up"
    );

    // History with merges is left alone.
    repo.git(&["switch", "--quiet", "--create", "side"]);
    let side = repo.commit("side.txt", "side");
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit("main.txt", "main");
    repo.git(&["merge", "--quiet", "--no-edit", "side"]);
    let ids = repo.git(&["rev-list", &format!("{base}..HEAD")]);
    let steps = ids
        .lines()
        .rev()
        .map(|id| step(id, StepAction::Pick))
        .collect();
    let merges = run(&repo, Action::InteractiveRebase { onto: base, steps });
    assert!(merges.unwrap_err().contains("merges"), "{side}");
}

#[test]
fn resolves_conflicts_by_keeping_one_side() {
    let mut repo = TempRepo::new("resolve");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    // An asset both sides changed, and a file main deleted while the feature changed it.
    std::fs::write(repo.path().join("hero.uasset"), [0u8, 1, 2, 3]).unwrap();
    std::fs::write(repo.path().join("gone.txt"), "base").unwrap();
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "Assets"]);
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    std::fs::write(repo.path().join("a.txt"), "feature").unwrap();
    std::fs::write(repo.path().join("hero.uasset"), [0u8, 9, 9, 9]).unwrap();
    std::fs::write(repo.path().join("gone.txt"), "feature edit").unwrap();
    repo.git(&["commit", "--quiet", "-am", "Feature edits"]);
    repo.git(&["switch", "--quiet", "main"]);
    std::fs::write(repo.path().join("a.txt"), "main").unwrap();
    std::fs::write(repo.path().join("hero.uasset"), [0u8, 5, 5, 5]).unwrap();
    repo.git(&["rm", "--quiet", "gone.txt"]);
    repo.git(&["commit", "--quiet", "-am", "Main edits"]);

    run(
        &repo,
        Action::Merge {
            target: "feature".into(),
            mode: MergeMode::Default,
        },
    )
    .unwrap_err();
    let operation = repo::load(repo.path(), 100, false)
        .unwrap()
        .operation
        .unwrap();
    assert_eq!(operation.mine.as_deref(), Some("main"));
    assert_eq!(operation.theirs.as_deref(), Some("feature"));
    // Including the file main deleted, which git leaves in the working tree.
    let status = repo::load(repo.path(), 100, true)
        .unwrap()
        .worktree
        .unwrap();
    assert_eq!(
        files(&status.unstaged),
        vec![
            ("a.txt", FileStatus::Conflicted),
            ("gone.txt", FileStatus::Conflicted),
            ("hero.uasset", FileStatus::Conflicted)
        ]
    );

    let resolve = |paths: &[&str], keep| {
        run(
            &repo,
            Action::ResolveConflicts {
                paths: paths.iter().map(|path| (*path).to_owned()).collect(),
                keep,
            },
        )
    };
    assert_eq!(
        resolve(&["hero.uasset"], Side::Mine).unwrap(),
        "Kept your version of hero.uasset"
    );
    assert_eq!(
        std::fs::read(repo.path().join("hero.uasset")).unwrap(),
        [0u8, 5, 5, 5]
    );
    assert_eq!(
        resolve(&["a.txt"], Side::Theirs).unwrap(),
        "Took their version of a.txt"
    );
    assert_eq!(read(&repo, "a.txt"), "feature");
    // Main deleted gone.txt, so keeping main's version deletes it.
    resolve(&["gone.txt"], Side::Mine).unwrap();
    assert!(!repo.path().join("gone.txt").exists());

    let status = repo::load(repo.path(), 100, true)
        .unwrap()
        .worktree
        .unwrap();
    assert!(
        status
            .unstaged
            .iter()
            .all(|file| file.status != FileStatus::Conflicted),
        "{status:?}"
    );
    assert_eq!(
        resolve(&["a.txt"], Side::Mine).unwrap_err(),
        "a.txt has no conflicts left."
    );

    // Undo puts the conflicts back, deleted file included.
    run(
        &repo,
        Action::RecreateConflicts {
            paths: vec!["a.txt".into(), "hero.uasset".into(), "gone.txt".into()],
        },
    )
    .unwrap();
    let status = repo::load(repo.path(), 100, true)
        .unwrap()
        .worktree
        .unwrap();
    let conflicted: Vec<_> = status
        .unstaged
        .iter()
        .filter(|file| file.status == FileStatus::Conflicted)
        .map(|file| file.path.as_str())
        .collect();
    assert_eq!(conflicted, vec!["a.txt", "gone.txt", "hero.uasset"]);
    assert!(read(&repo, "a.txt").contains("<<<<<<<"));
    resolve(&["a.txt", "hero.uasset", "gone.txt"], Side::Theirs).unwrap();
    assert_eq!(read(&repo, "gone.txt"), "feature edit");
    run(&repo, Action::ContinueOperation).unwrap();
    assert_eq!(parents(&repo, "HEAD"), 2);
}

#[test]
fn keeping_your_version_during_a_rebase_keeps_the_rebased_branch() {
    let mut repo = TempRepo::new("resolve-rebase");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    repo.commit("a.txt", "feature");
    repo.git(&["switch", "--quiet", "main"]);
    let main = repo.commit("a.txt", "main");
    repo.git(&["switch", "--quiet", "feature"]);

    run(
        &repo,
        Action::Rebase {
            onto: "main".into(),
        },
    )
    .unwrap_err();
    let operation = repo::load(repo.path(), 100, false)
        .unwrap()
        .operation
        .unwrap();
    assert_eq!(operation.mine.as_deref(), Some("feature"));
    assert_eq!(operation.theirs.as_deref(), Some("main"));

    // git calls the feature's side "theirs" while rebasing; "yours" is still the feature.
    run(
        &repo,
        Action::ResolveConflicts {
            paths: vec!["a.txt".into()],
            keep: Side::Mine,
        },
    )
    .unwrap();
    assert_eq!(read(&repo, "a.txt"), "feature");
    run(&repo, Action::ContinueOperation).unwrap();
    assert_eq!(repo.git(&["rev-parse", "HEAD^"]), main);
    assert_eq!(repo.git(&["show", "HEAD:a.txt"]), "feature");
}

#[test]
fn merges_with_a_merge_commit_or_squashed() {
    let mut repo = TempRepo::new("merge-modes");
    with_identity(&repo);
    let base = repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    repo.commit("b.txt", "Add the menu");
    repo.commit("c.txt", "Add prices");
    repo.git(&["switch", "--quiet", "main"]);

    // main could fast-forward, but gets a merge commit.
    run(
        &repo,
        Action::Merge {
            target: "feature".into(),
            mode: MergeMode::NoFastForward,
        },
    )
    .unwrap();
    assert_eq!(parents(&repo, "HEAD"), 2);

    repo.git(&["reset", "--quiet", "--hard", &base]);
    let message = run(
        &repo,
        Action::Merge {
            target: "feature".into(),
            mode: MergeMode::Squash,
        },
    )
    .unwrap();
    assert!(
        message.starts_with("Squashed feature into main"),
        "{message}"
    );
    assert_eq!(head(&repo), base, "nothing is committed yet");
    let status = repo::load(repo.path(), 100, true)
        .unwrap()
        .worktree
        .unwrap();
    assert_eq!(
        files(&status.staged),
        vec![("b.txt", FileStatus::Added), ("c.txt", FileStatus::Added)]
    );
    let prepared = std::fs::read_to_string(repo.path().join(".git/SQUASH_MSG")).unwrap();
    assert_eq!(
        prepared,
        "Squash merge feature\n\n- Add the menu\n- Add prices\n"
    );
    let snapshot = repo::load(repo.path(), 100, false).unwrap();
    assert_eq!(
        snapshot.squash_message.as_deref(),
        Some("Squash merge feature\n\n- Add the menu\n- Add prices")
    );
}

#[test]
fn resolves_a_conflict_with_text_worked_out_in_the_app() {
    let mut repo = TempRepo::new("merge-text");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    repo.commit("a.txt", "feature");
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit("a.txt", "main");
    assert!(
        run(
            &repo,
            Action::Merge {
                target: "feature".into(),
                mode: MergeMode::Default,
            },
        )
        .is_err()
    );

    let conflict = actions::conflict_text(repo.path(), "a.txt").unwrap();
    let text = conflict.text.expect("a text file");
    assert!(
        text.contains("<<<<<<< HEAD") && text.contains(">>>>>>> feature"),
        "{text}"
    );

    // Still with markers: refused.
    assert!(
        run(
            &repo,
            Action::ResolveWithText {
                file: "a.txt".into(),
                text: text.clone(),
            },
        )
        .is_err()
    );
    let message = run(
        &repo,
        Action::ResolveWithText {
            file: "a.txt".into(),
            text: "main and feature, together\n".into(),
        },
    )
    .unwrap();
    assert_eq!(message, "Resolved the conflicts in a.txt");
    assert_eq!(read(&repo, "a.txt"), "main and feature, together\n");
    assert!(repo.git(&["ls-files", "--unmerged"]).is_empty());
    // Not conflicted any more: nothing to resolve.
    assert!(
        run(
            &repo,
            Action::ResolveWithText {
                file: "a.txt".into(),
                text: "again\n".into(),
            },
        )
        .is_err()
    );

    // Undo: the conflict comes back.
    run(
        &repo,
        Action::RecreateConflicts {
            paths: vec!["a.txt".into()],
        },
    )
    .unwrap();
    assert!(read(&repo, "a.txt").contains("<<<<<<<"));
}

#[test]
fn fixes_up_an_earlier_commit_with_the_staged_changes() {
    let mut repo = TempRepo::new("fixup");
    with_identity(&repo);
    let root = repo.commit("base.txt", "base");
    let a = repo.commit("a.txt", "Add a");
    repo.commit("b.txt", "Add b");

    let nothing = run(&repo, Action::FixupInto { id: a.clone() });
    assert!(nothing.unwrap_err().contains("Stage"));

    // The fix for a, staged; an unrelated edit to b, not staged.
    std::fs::write(repo.path().join("a.txt"), "a, fixed\n").unwrap();
    std::fs::write(repo.path().join("b.txt"), "b, still working on it\n").unwrap();
    repo.git(&["add", "a.txt"]);
    let message = run(&repo, Action::FixupInto { id: a.clone() }).unwrap();
    assert_eq!(
        message,
        format!("Fixed up {} with your staged changes", &a[..7])
    );
    assert_eq!(
        repo.git(&["log", "--format=%s", &format!("{root}..HEAD")]),
        "Add b\nAdd a",
        "no fixup commit left"
    );
    assert_eq!(repo.git(&["show", "HEAD~1:a.txt"]), "a, fixed");
    assert_eq!(read(&repo, "b.txt"), "b, still working on it\n");
    assert_eq!(repo.git(&["status", "--porcelain"]), "M b.txt");

    // The very first commit can be fixed up too.
    std::fs::write(repo.path().join("base.txt"), "base, fixed\n").unwrap();
    repo.git(&["add", "base.txt"]);
    run(&repo, Action::FixupInto { id: root }).unwrap();
    assert_eq!(repo.git(&["show", "HEAD~2:base.txt"]), "base, fixed");
    assert_eq!(repo.git(&["rev-list", "--count", "HEAD"]), "3");

    // Not on the checked-out branch: refused.
    repo.git(&["switch", "--quiet", "--create", "side"]);
    let side = repo.commit("side.txt", "side");
    repo.git(&["switch", "--quiet", "main"]);
    repo.git(&["add", "b.txt"]);
    let elsewhere = run(&repo, Action::FixupInto { id: side });
    assert!(elsewhere.unwrap_err().contains("isn't part of"));
}

#[test]
fn edits_a_commit_message_keeping_the_changes_where_they_are() {
    let mut repo = TempRepo::new("edit-message");
    with_identity(&repo);
    let first = repo.commit("a.txt", "First");
    let second = repo.commit("b.txt", "Second");
    let third = repo.commit("c.txt", "Third");
    // A branch built on main's last commit, moved along when it's made again.
    repo.git(&["branch", "stacked"]);

    let empty = run(
        &repo,
        Action::EditMessage {
            id: third.clone(),
            message: " \n".into(),
        },
    );
    assert!(empty.unwrap_err().contains("Write the new message"));

    // The newest commit: amended, with what's staged left out of it.
    std::fs::write(repo.path().join("c.txt"), "staged, not part of it").unwrap();
    repo.git(&["add", "c.txt"]);
    let done = outcome(
        &repo,
        Action::EditMessage {
            id: third.clone(),
            message: "Third, reworded\n\nWith a description.".into(),
        },
    );
    assert_eq!(done.message, "Edited the message: Third, reworded");
    assert_eq!(done.commit, Some(head(&repo)));
    assert_eq!(
        repo.git(&["log", "-1", "--format=%B"]),
        "Third, reworded\n\nWith a description."
    );
    assert_eq!(repo.git(&["rev-parse", "HEAD~1"]), second);
    assert_eq!(
        repo.git(&["rev-parse", "HEAD^{tree}"]),
        repo.git(&["rev-parse", &format!("{third}^{{tree}}")])
    );
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "c.txt");

    // Undone, it's back on the commit it was, with what's staged still staged.
    let undo = run(&repo, done.undo.expect("a new message can be undone")).unwrap();
    assert_eq!(
        undo,
        format!("Moved main back to {}; the changes are staged", &third[..7])
    );
    assert_eq!(head(&repo), third);
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "c.txt");
    repo.git(&["reset", "--quiet"]);
    repo.git(&["checkout", "--quiet", "--", "c.txt"]);

    // An older one: the commits after it are made again on top of it, with what isn't
    // committed put aside meanwhile.
    std::fs::write(repo.path().join("a.txt"), "still working on it").unwrap();
    let done = outcome(
        &repo,
        Action::EditMessage {
            id: second.clone(),
            message: "Second, reworded".into(),
        },
    );
    assert_eq!(
        done.message,
        "Edited the message: Second, reworded, and moved stacked along"
    );
    assert_eq!(
        repo.git(&["log", "--format=%s"]),
        "Third\nSecond, reworded\nFirst"
    );
    assert_eq!(done.commit, Some(repo.git(&["rev-parse", "HEAD~1"])));
    assert_eq!(repo.git(&["rev-parse", "stacked"]), head(&repo));
    assert_eq!(read(&repo, "a.txt"), "still working on it");
    assert_eq!(repo.git(&["status", "--porcelain"]), "M a.txt");
    // Undone, the branch is back where it was, the changes still not committed.
    let undo = run(&repo, done.undo.expect("a new message can be undone")).unwrap();
    assert_eq!(undo, format!("Moved main back to {}", &third[..7]));
    assert_eq!(head(&repo), third);
    assert_eq!(repo.git(&["status", "--porcelain"]), "M a.txt");

    // The very first commit, too.
    let done = outcome(
        &repo,
        Action::EditMessage {
            id: first,
            message: "First, reworded".into(),
        },
    );
    assert_eq!(
        repo.git(&["log", "--format=%s"]),
        "Third\nSecond\nFirst, reworded"
    );
    assert_eq!(done.commit, Some(repo.git(&["rev-parse", "HEAD~2"])));

    // A merge, before the newest commit: refused.
    repo.git(&["switch", "--quiet", "--create", "side", "HEAD~1"]);
    repo.commit("side.txt", "Side");
    repo.git(&["switch", "--quiet", "main"]);
    repo.git(&["merge", "--quiet", "--no-edit", "--no-ff", "side"]);
    let merge = head(&repo);
    repo.commit("d.txt", "Fourth");
    let refused = run(
        &repo,
        Action::EditMessage {
            id: merge,
            message: "Merged".into(),
        },
    );
    assert!(refused.unwrap_err().contains("merge commit"));
}

#[test]
fn squashes_commits_that_follow_one_another_into_one() {
    let mut repo = TempRepo::new("squash");
    with_identity(&repo);
    let first = repo.commit("a.txt", "First");
    let second = repo.commit("b.txt", "Second");
    let third = repo.commit("c.txt", "Third");
    // Someone else's commit: the squashed one is still the oldest one's.
    repo.git(&[
        "commit",
        "--quiet",
        "--amend",
        "--no-edit",
        "--author",
        "Lena Fischer <lena@example.com>",
    ]);
    let third = {
        let _ = third;
        head(&repo)
    };
    let fourth = repo.commit("d.txt", "Fourth");
    // A branch built on main's last commit, moved along when it's made again.
    repo.git(&["branch", "stacked"]);
    let squash = |ids: &[&String], message: &str| Action::SquashCommits {
        ids: ids.iter().map(|id| (*id).clone()).collect(),
        message: message.into(),
    };

    let empty = run(&repo, squash(&[&second, &third], " \n"));
    assert!(
        empty
            .unwrap_err()
            .contains("Write the squashed commit's message")
    );
    let one = run(&repo, squash(&[&second], "Just one"));
    assert!(one.unwrap_err().contains("two or more"));
    let apart = run(&repo, squash(&[&second, &fourth], "With a gap"));
    assert!(apart.unwrap_err().contains("follow one another"));
    let backwards = run(&repo, squash(&[&third, &second], "Newest first"));
    assert!(backwards.unwrap_err().contains("follow one another"));
    assert_eq!(head(&repo), fourth);

    // Two in the middle: the commits after them are made again on top, with what isn't
    // committed put aside meanwhile.
    std::fs::write(repo.path().join("a.txt"), "still working on it").unwrap();
    let done = outcome(
        &repo,
        squash(&[&second, &third], "Second and third\n\n- Third"),
    );
    assert_eq!(
        done.message,
        "Squashed 2 commits into one, and moved stacked along"
    );
    assert_eq!(
        repo.git(&["log", "--format=%s"]),
        "Fourth\nSecond and third\nFirst"
    );
    assert_eq!(done.commit, Some(repo.git(&["rev-parse", "HEAD~1"])));
    assert_eq!(
        repo.git(&["log", "-1", "--format=%B", "HEAD~1"]),
        "Second and third\n\n- Third"
    );
    // The oldest one's author and date.
    assert_eq!(
        repo.git(&["log", "-1", "--format=%an %ad", "--date=raw", "HEAD~1"]),
        repo.git(&["log", "-1", "--format=%an %ad", "--date=raw", &second])
    );
    // The same files in the end.
    assert_eq!(
        repo.git(&["rev-parse", "HEAD^{tree}"]),
        repo.git(&["rev-parse", &format!("{fourth}^{{tree}}")])
    );
    assert_eq!(repo.git(&["rev-parse", "stacked"]), head(&repo));
    assert_eq!(read(&repo, "a.txt"), "still working on it");
    assert_eq!(repo.git(&["status", "--porcelain"]), "M a.txt");

    // Undone, the branch is back where it was, the changes still not committed.
    let undo = run(&repo, done.undo.expect("a squash can be undone")).unwrap();
    assert_eq!(undo, format!("Moved main back to {}", &fourth[..7]));
    assert_eq!(head(&repo), fourth);
    assert_eq!(repo.git(&["status", "--porcelain"]), "M a.txt");
    repo.git(&["checkout", "--quiet", "--", "a.txt"]);

    // The newest ones, from the very first commit: everything as one (stacked stayed on
    // the first squash, which undoing it didn't move back).
    let done = outcome(
        &repo,
        squash(&[&first, &second, &third, &fourth], "Everything"),
    );
    assert_eq!(done.message, "Squashed 4 commits into one");
    assert_eq!(repo.git(&["log", "--format=%s"]), "Everything");
    assert_eq!(done.commit, Some(head(&repo)));
    assert_eq!(
        repo.git(&["rev-parse", "HEAD^{tree}"]),
        repo.git(&["rev-parse", &format!("{fourth}^{{tree}}")])
    );
    run(&repo, done.undo.expect("a squash can be undone")).unwrap();
    assert_eq!(head(&repo), fourth);

    // A merge among them: refused.
    repo.git(&["switch", "--quiet", "--create", "side", "HEAD~1"]);
    repo.commit("side.txt", "Side");
    repo.git(&["switch", "--quiet", "main"]);
    repo.git(&["merge", "--quiet", "--no-edit", "--no-ff", "side"]);
    let merge = head(&repo);
    let refused = run(&repo, squash(&[&fourth, &merge], "With a merge"));
    assert!(refused.unwrap_err().contains("merge commit"));

    // Not on the checked-out branch: refused.
    repo.git(&["switch", "--quiet", "--create", "elsewhere", &first]);
    let one = repo.commit("e.txt", "Elsewhere one");
    let two = repo.commit("f.txt", "Elsewhere two");
    repo.git(&["switch", "--quiet", "main"]);
    let elsewhere = run(&repo, squash(&[&one, &two], "Elsewhere"));
    assert!(elsewhere.unwrap_err().contains("isn't part of"));
}

#[test]
fn edits_a_commits_contents_then_makes_the_later_ones_again() {
    let mut repo = TempRepo::new("edit-contents");
    with_identity(&repo);
    let first = repo.commit("a.txt", "First");
    let second = repo.commit("b.txt", "Second");
    let third = repo.commit("c.txt", "Third");
    // A branch built on main's last commit, moved along when it's made again.
    repo.git(&["branch", "stacked"]);
    // Not committed, staged or new: put aside while editing, and put back after.
    std::fs::write(repo.path().join("a.txt"), "still working on it").unwrap();
    repo.git(&["add", "a.txt"]);
    std::fs::write(repo.path().join("draft.txt"), "a new file").unwrap();
    let save = |message: &str| Action::SaveEditedCommit {
        message: message.into(),
        no_verify: false,
        branch: "main".into(),
        tip: third.clone(),
    };

    let refused = run(&repo, Action::EditContents { id: first.clone() });
    assert!(refused.unwrap_err().contains("first commit"));

    // Stopped on its parent, with its changes staged.
    let message = run(&repo, Action::EditContents { id: second.clone() }).unwrap();
    assert_eq!(message, format!("Editing {} Second", &second[..7]));
    assert_eq!(head(&repo), first);
    // Only its own changes are there.
    assert_eq!(repo.git(&["status", "--porcelain"]), "A  b.txt");
    assert_eq!(stash_count(&repo), 1);
    let operation = repo::load(repo.path(), 100, false)
        .unwrap()
        .operation
        .unwrap();
    assert_eq!(operation.kind, OperationKind::Rebase);
    assert_eq!(operation.branch.as_deref(), Some("main"));
    let editing = operation.editing.expect("a commit being edited");
    assert_eq!(editing.id, second);
    assert_eq!(editing.message, "Second");
    assert_eq!(editing.author_name, "Test Author");
    assert_eq!(editing.tip, third);
    assert_eq!(editing.later, vec![third.clone()]);

    repo.git(&["reset", "--quiet"]);
    let nothing = run(&repo, save("Second"));
    assert!(nothing.unwrap_err().contains("Nothing is staged"));

    // Changed and added to, with a file left out of it.
    std::fs::write(repo.path().join("b.txt"), "b, changed").unwrap();
    std::fs::write(repo.path().join("new.txt"), "new").unwrap();
    std::fs::write(repo.path().join("notes.txt"), "left out").unwrap();
    repo.git(&["add", "b.txt", "new.txt"]);
    let done = outcome(&repo, save("Second, with more\n\nAnd a description."));
    assert_eq!(
        done.message,
        "Saved the edited commit: Second, with more, and moved stacked along"
    );
    assert_eq!(
        repo.git(&["log", "--format=%s", "main"]),
        "Third\nSecond, with more\nFirst"
    );
    assert_eq!(done.commit, Some(repo.git(&["rev-parse", "HEAD~1"])));
    assert_eq!(repo.git(&["show", "HEAD~1:b.txt"]), "b, changed");
    assert_eq!(repo.git(&["show", "HEAD~1:new.txt"]), "new");
    assert_eq!(
        repo.git(&["log", "-1", "--format=%B", "HEAD~1"]),
        "Second, with more\n\nAnd a description."
    );
    // Its author and date are as they were.
    let author = |id: &str| repo.git(&["log", "-1", "--format=%an %ae %ad", "--date=raw", id]);
    assert_eq!(author("HEAD~1"), author(&second));
    assert_eq!(repo.git(&["rev-parse", "stacked"]), head(&repo));
    // What wasn't committed is back, and what was left out of it stays uncommitted.
    assert_eq!(read(&repo, "a.txt"), "still working on it");
    let as_before = "M  a.txt\n?? draft.txt\n?? notes.txt";
    assert_eq!(repo.git(&["status", "--porcelain"]), as_before);
    assert_eq!(stash_count(&repo), 0);
    assert!(
        repo::load(repo.path(), 100, false)
            .unwrap()
            .operation
            .is_none()
    );

    // Undone, the branch is back where it was, the changes still not committed.
    let undo = run(&repo, done.undo.expect("saving can be undone")).unwrap();
    assert_eq!(undo, format!("Moved main back to {}", &third[..7]));
    assert_eq!(head(&repo), third);
    assert_eq!(repo.git(&["status", "--porcelain"]), as_before);

    // The newest commit, given up: back as it was, with what was put aside, and what
    // changed while editing is gone.
    run(&repo, Action::EditContents { id: third.clone() }).unwrap();
    assert_eq!(head(&repo), second);
    assert_eq!(repo.git(&["status", "--porcelain"]), "A  c.txt");
    std::fs::write(repo.path().join("c.txt"), "changed while editing").unwrap();
    let stopped = run(&repo, Action::AbortOperation).unwrap();
    assert_eq!(stopped, "Stopped editing: the commit is as it was");
    assert_eq!(head(&repo), third);
    assert_eq!(read(&repo, "c.txt"), "Third");
    assert_eq!(repo.git(&["status", "--porcelain"]), as_before);
    assert_eq!(stash_count(&repo), 0);
}

#[test]
fn puts_changes_back_after_an_edited_commits_conflicts() {
    let mut repo = TempRepo::new("edit-contents-conflict");
    with_identity(&repo);
    repo.commit("a.txt", "First");
    let second = repo.commit("b.txt", "Second");
    // Changes the line the edit changes too.
    std::fs::write(repo.path().join("b.txt"), "b, as the third has it").unwrap();
    repo.git(&["add", "b.txt"]);
    repo.git(&["commit", "--quiet", "-m", "Third"]);
    let third = head(&repo);
    std::fs::write(repo.path().join("draft.txt"), "not committed").unwrap();

    run(&repo, Action::EditContents { id: second.clone() }).unwrap();
    std::fs::write(repo.path().join("b.txt"), "b, as edited").unwrap();
    std::fs::write(repo.path().join("left-out.txt"), "left out").unwrap();
    repo.git(&["add", "b.txt"]);
    let stopped = run(
        &repo,
        Action::SaveEditedCommit {
            message: "Second".into(),
            no_verify: false,
            branch: "main".into(),
            tip: third.clone(),
        },
    )
    .unwrap_err();
    assert!(
        stopped.contains("put aside in the stash list until it's done"),
        "{stopped}"
    );
    // Put aside while the conflict is resolved, and back once it's finished.
    assert_eq!(stash_count(&repo), 2);
    std::fs::write(repo.path().join("b.txt"), "b, both").unwrap();
    repo.git(&["add", "b.txt"]);
    let done = run(&repo, Action::ContinueOperation).unwrap();
    assert_eq!(done, "Finished the rebase");
    assert_eq!(
        repo.git(&["log", "--format=%s", "main"]),
        "Third\nSecond\nFirst"
    );
    assert_eq!(repo.git(&["show", "HEAD~1:b.txt"]), "b, as edited");
    assert_eq!(read(&repo, "b.txt"), "b, both");
    assert_eq!(
        repo.git(&["status", "--porcelain"]),
        "?? draft.txt\n?? left-out.txt"
    );
    assert_eq!(stash_count(&repo), 0);
}

#[test]
fn bisects_to_the_first_bad_commit() {
    use actions::Verdict;
    let mut repo = TempRepo::new("bisect");
    with_identity(&repo);
    let mut ids = Vec::new();
    for n in 0..9 {
        let state = if n >= 5 { "broken" } else { "ok" };
        std::fs::write(repo.path().join("state.txt"), state).unwrap();
        repo.git(&["add", "state.txt"]);
        ids.push(repo.commit(&format!("file{n}.txt"), &format!("Step {n}")));
    }
    let first_bad = ids[5].clone();

    let backwards = run(
        &repo,
        Action::BisectStart {
            bad: ids[0].clone(),
            good: ids[8].clone(),
        },
    );
    assert!(backwards.unwrap_err().contains("before the bad one"));

    let started = run(
        &repo,
        Action::BisectStart {
            bad: ids[8].clone(),
            good: ids[0].clone(),
        },
    )
    .unwrap();
    assert!(started.starts_with("Bisecting"), "{started}");
    let mut steps = 0;
    let found = loop {
        let snapshot = repo::load(repo.path(), 100, false).unwrap();
        let bisect = snapshot.bisect.expect("bisecting");
        assert_eq!(bisect.start.as_deref(), Some("main"));
        assert!(
            snapshot.operation.is_none(),
            "a bisect isn't an operation to continue or abort"
        );
        if let Some(found) = bisect.found {
            break found;
        }
        let verdict = if read(&repo, "state.txt") == "broken" {
            Verdict::Bad
        } else {
            Verdict::Good
        };
        run(&repo, Action::BisectMark { verdict, id: None }).unwrap();
        steps += 1;
        assert!(steps < 6, "too many steps");
    };
    assert_eq!(found, first_bad);
    assert!(steps <= 4, "{steps} steps for 8 commits");

    let stopped = run(&repo, Action::BisectReset).unwrap();
    assert_eq!(stopped, "Stopped bisecting, back on main");
    let snapshot = repo::load(repo.path(), 100, false).unwrap();
    assert!(snapshot.bisect.is_none());
    assert_eq!(snapshot.head_branch.as_deref(), Some("main"));
}

#[test]
fn checks_a_merge_without_merging() {
    use forgegit_lib::actions::MergeOutcome;
    let mut repo = TempRepo::new("merge-check");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    repo.commit("a.txt", "feature");
    repo.commit("b.txt", "more feature");
    repo.git(&["switch", "--quiet", "main"]);

    // main hasn't moved: feature is ahead of it.
    let check = actions::merge_check(repo.path(), "feature", None).unwrap();
    assert_eq!(check.outcome, MergeOutcome::FastForward);
    assert_eq!((check.incoming, check.outgoing), (2, 0));

    repo.commit("c.txt", "main work");
    let check = actions::merge_check(repo.path(), "feature", None).unwrap();
    assert_eq!(check.outcome, MergeOutcome::Clean);
    assert_eq!((check.incoming, check.outgoing), (2, 1));

    repo.commit("a.txt", "main's own a");
    let before = head(&repo);
    let check = actions::merge_check(repo.path(), "feature", None).unwrap();
    assert_eq!(check.outcome, MergeOutcome::Conflicts);
    assert_eq!(check.conflicts, vec!["a.txt".to_owned()]);
    // Nothing changed: no merge started, the branch and the files are as they were.
    assert_eq!(head(&repo), before);
    assert!(!repo.path().join(".git/MERGE_HEAD").exists());
    assert_eq!(read(&repo, "a.txt"), "main's own a");

    // Between two branches, neither checked out; and the other way round.
    let check = actions::merge_check(repo.path(), "main", Some("feature")).unwrap();
    assert_eq!(check.outcome, MergeOutcome::Conflicts);
    let older = repo.git(&["rev-parse", "main~2"]);
    let check = actions::merge_check(repo.path(), &older, Some("main")).unwrap();
    assert_eq!(check.outcome, MergeOutcome::UpToDate);
    assert!(actions::merge_check(repo.path(), "--output=x", None).is_err());
}

#[test]
fn shows_what_a_rebase_changed() {
    use forgegit_lib::actions::PairStatus;
    let mut repo = TempRepo::new("range-diff");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feature"]);
    repo.commit("door.txt", "creak");
    std::fs::write(
        repo.path().join("hinge.txt"),
        "top hinge\nmiddle hinge\nbottom hinge\noil\n",
    )
    .unwrap();
    repo.git(&["add", "hinge.txt"]);
    repo.git(&["commit", "--quiet", "-m", "oil"]);
    let old = head(&repo);
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit("b.txt", "main moves on");
    repo.git(&["switch", "--quiet", "feature"]);
    repo.git(&["rebase", "--quiet", "main"]);
    // Reword nothing, but change the last commit's content.
    std::fs::write(
        repo.path().join("hinge.txt"),
        "top hinge\nmiddle hinge\nbottom hinge\nmore oil\n",
    )
    .unwrap();
    repo.git(&["commit", "--quiet", "--all", "--amend", "--no-edit"]);

    let versions = actions::branch_versions(repo.path(), "feature").unwrap();
    assert!(versions[0].rewritten, "{versions:?}");
    assert!(versions.iter().any(|version| version.id == old));

    let diff = actions::range_diff(repo.path(), &old, "feature", Some("main"), None).unwrap();
    let statuses: Vec<PairStatus> = diff.pairs.iter().map(|pair| pair.status).collect();
    assert_eq!(
        statuses,
        vec![PairStatus::Same, PairStatus::Changed],
        "{diff:?}"
    );
    assert_eq!(diff.pairs[1].summary, "oil");
    assert!(
        diff.pairs[1]
            .changes
            .iter()
            .any(|line| line.contains("more oil"))
    );
    // main's own new commit isn't part of it; without a base, main is found by itself.
    let found = actions::range_diff(repo.path(), &old, "feature", None, Some("feature")).unwrap();
    assert_eq!(found.base.as_deref(), Some("main"));
    assert_eq!(found.pairs.len(), 2);
}

#[test]
fn splits_a_commit_in_two() {
    let mut repo = TempRepo::new("split");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    std::fs::write(repo.path().join("code.cpp"), "code").unwrap();
    std::fs::write(repo.path().join("art.png"), "art").unwrap();
    std::fs::write(repo.path().join("a.txt"), "changed").unwrap();
    repo.git(&["add", "-A"]);
    repo.git(&["commit", "--quiet", "-m", "Code and art"]);
    let target = head(&repo);
    repo.commit("later.txt", "later work");
    // Uncommitted work stays as it is.
    std::fs::write(repo.path().join("later.txt"), "not committed").unwrap();
    let tree_before = repo.git(&["rev-parse", "HEAD^{tree}"]);

    let message = run(
        &repo,
        Action::SplitCommit {
            id: target.clone(),
            paths: vec!["art.png".into()],
            first: "Code".into(),
            second: "Art".into(),
        },
    )
    .unwrap();
    assert!(message.starts_with("Split"), "{message}");
    let log = repo.git(&["log", "--format=%s", "-4"]);
    assert_eq!(log, "later work\nArt\nCode\nbase");
    assert_eq!(repo.git(&["rev-parse", "HEAD^{tree}"]), tree_before);
    assert_eq!(
        repo.git(&["show", "--format=", "--name-only", "HEAD~1"]),
        "art.png"
    );
    let first = repo.git(&["show", "--format=", "--name-only", "HEAD~2"]);
    assert_eq!(first, "a.txt\ncode.cpp");
    assert_eq!(
        repo.git(&["log", "-1", "--format=%an", "HEAD~1"]),
        repo.git(&["log", "-1", "--format=%an", &target])
    );
    assert_eq!(read(&repo, "later.txt"), "not committed");

    // Not every file, nor a file it doesn't change.
    let again = head(&repo);
    let all = Action::SplitCommit {
        id: again.clone(),
        paths: vec!["later.txt".into()],
        first: "x".into(),
        second: "y".into(),
    };
    assert!(run(&repo, all).is_err());
    let stranger = Action::SplitCommit {
        id: again,
        paths: vec!["nope.txt".into()],
        first: "x".into(),
        second: "y".into(),
    };
    assert!(run(&repo, stranger).is_err());
}

#[test]
fn moves_stacked_branches_along_and_restacks() {
    use forgegit_lib::actions::{RebaseStep, StepAction};
    let mut repo = TempRepo::new("stacks");
    with_identity(&repo);
    repo.commit("a.txt", "base");
    repo.git(&["switch", "--quiet", "--create", "feat/api"]);
    repo.commit("api.txt", "api one");
    repo.commit("api2.txt", "api two");
    repo.git(&["switch", "--quiet", "--create", "feat/menu"]);
    repo.commit("menu.txt", "menu");
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit("main.txt", "main moves on");

    let stacks = actions::branch_stacks(repo.path()).unwrap();
    assert_eq!(stacks.len(), 1, "{stacks:?}");
    assert_eq!(
        (
            stacks[0].branch.as_str(),
            stacks[0].on.as_str(),
            stacks[0].moved
        ),
        ("feat/menu", "feat/api", false)
    );

    // Rebasing the top of the stack onto main moves feat/api along.
    repo.git(&["switch", "--quiet", "feat/menu"]);
    let message = run(
        &repo,
        Action::Rebase {
            onto: "main".into(),
        },
    )
    .unwrap();
    assert!(message.contains("moved feat/api along"), "{message}");
    assert_eq!(
        repo.git(&["rev-parse", "feat/api"]),
        repo.git(&["rev-parse", "feat/menu~1"])
    );
    assert!(
        repo.git(&["merge-base", "--is-ancestor", "main", "feat/api"])
            .is_empty()
    );

    // Rewording a commit below feat/api, from the top, moves it too.
    let first = repo.git(&["rev-parse", "feat/api~1"]);
    let second = repo.git(&["rev-parse", "feat/api"]);
    let menu = repo.git(&["rev-parse", "feat/menu"]);
    let steps = vec![
        RebaseStep {
            id: first,
            action: StepAction::Reword,
            message: Some("API, the first part".into()),
        },
        RebaseStep {
            id: second,
            action: StepAction::Pick,
            message: None,
        },
        RebaseStep {
            id: menu,
            action: StepAction::Pick,
            message: None,
        },
    ];
    let onto = repo.git(&["rev-parse", "main"]);
    run(&repo, Action::InteractiveRebase { onto, steps }).unwrap();
    assert_eq!(
        repo.git(&["log", "-1", "--format=%s", "feat/api~1"]),
        "API, the first part"
    );
    assert_eq!(
        repo.git(&["rev-parse", "feat/api"]),
        repo.git(&["rev-parse", "feat/menu~1"])
    );

    // feat/api amended on its own: feat/menu is built on its old version, and moves onto the new.
    repo.git(&["switch", "--quiet", "feat/api"]);
    std::fs::write(repo.path().join("api2.txt"), "api two, better").unwrap();
    repo.git(&["commit", "--quiet", "--all", "--amend", "--no-edit"]);
    let stacks = actions::branch_stacks(repo.path()).unwrap();
    let menu = stacks
        .iter()
        .find(|s| s.branch == "feat/menu")
        .expect("feat/menu is stacked");
    assert!(menu.moved, "{stacks:?}");
    let old = menu.old.clone().unwrap();
    repo.git(&["switch", "--quiet", "feat/menu"]);
    let message = run(
        &repo,
        Action::Restack {
            onto: "feat/api".into(),
            old,
        },
    )
    .unwrap();
    assert!(
        message.starts_with("Moved feat/menu onto the new feat/api"),
        "{message}"
    );
    assert_eq!(
        repo.git(&["rev-parse", "feat/api"]),
        repo.git(&["rev-parse", "feat/menu~1"])
    );
    assert_eq!(read(&repo, "api2.txt"), "api two, better");
}

#[test]
fn writes_release_notes_between_tags() {
    let mut repo = TempRepo::new("release-notes");
    with_identity(&repo);
    repo.commit("a.txt", "First version");
    repo.git(&["tag", "v0.1.0"]);
    repo.git(&["switch", "--quiet", "--create", "feature/sync"]);
    repo.commit("sync.txt", "Sync notes");
    repo.commit("sync2.txt", "Sync faster");
    repo.git(&["switch", "--quiet", "main"]);
    repo.git(&[
        "merge",
        "--quiet",
        "--no-ff",
        "-m",
        "Merge pull request #18 from studio/feature/sync\n\nSync notes between devices",
        "feature/sync",
    ]);
    repo.commit("b.txt", "Pad the stool's seat (#21)");
    repo.commit("c.txt", "Fix the counter");
    repo.git(&["tag", "v0.2.0"]);

    let notes = actions::release_notes(repo.path(), "v0.2.0", None).unwrap();
    assert_eq!(notes.from.as_deref(), Some("v0.1.0"));
    assert_eq!(notes.earlier, vec!["v0.1.0".to_owned()]);
    let titles: Vec<(&str, Option<&str>)> = notes
        .items
        .iter()
        .map(|i| (i.title.as_str(), i.number.as_deref()))
        .collect();
    assert_eq!(
        titles,
        vec![
            ("Fix the counter", None),
            ("Pad the stool's seat", Some("#21")),
            ("Sync notes between devices", Some("#18"))
        ]
    );
    assert_eq!(notes.commits, 5);
    assert_eq!(notes.contributors.len(), 1);
    // From the very start, without an earlier tag.
    let all = actions::release_notes(repo.path(), "v0.1.0", None).unwrap();
    assert_eq!((all.from, all.items.len()), (None, 1));
}
