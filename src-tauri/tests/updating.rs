//! Updating local branches that aren't checked out from their remote branches: one from its
//! menu, or every one after a fetch when that's switched on.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{TempRepo, failure, outcome, remote_turn, run};
use forgegit_lib::actions::Action;
use forgegit_lib::error::ErrorKind;

fn push() -> Action {
    Action::Push {
        force: false,
        no_verify: false,
        overwrite: false,
    }
}

fn fetch(update_others: bool) -> Action {
    Action::Fetch {
        background: false,
        update_others,
    }
}

fn update(repo: &TempRepo, branch: &str) -> Action {
    Action::UpdateBranch {
        branch: branch.into(),
        from: format!("origin/{branch}"),
        tip: repo.git(&["rev-parse", branch]),
    }
}

/// Alice pushes main and develop; Bob has both, and works on a branch of his own.
fn team(name: &str) -> (TempRepo, TempRepo, TempRepo) {
    let remote = TempRepo::bare(&format!("{name}-remote.git"));
    let mut alice = TempRepo::new(&format!("{name}-alice"));
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    run(&alice, push()).unwrap();
    alice.git(&["switch", "--quiet", "-c", "develop"]);
    alice.commit("d.txt", "Start develop");
    run(&alice, push()).unwrap();
    alice.git(&["switch", "--quiet", "main"]);
    let bob = TempRepo::clone_of(&format!("{name}-bob"), &remote);
    bob.git(&["config", "user.name", "Bob"]);
    bob.git(&["config", "user.email", "bob@example.com"]);
    bob.git(&["branch", "--quiet", "--track", "develop", "origin/develop"]);
    bob.git(&["switch", "--quiet", "-c", "feature"]);
    (remote, alice, bob)
}

#[test]
fn updates_a_branch_that_isnt_checked_out_and_undoes_it() {
    let _turn = remote_turn();
    let (_remote, mut alice, mut bob) = team("update-one");
    let was = bob.git(&["rev-parse", "main"]);
    alice.commit("b.txt", "Second");
    let third = alice.commit("c.txt", "Third");
    run(&alice, push()).unwrap();
    run(&bob, fetch(false)).unwrap();
    assert_eq!(
        bob.git(&["rev-parse", "main"]),
        was,
        "a fetch leaves main alone"
    );
    let mine = bob.commit("mine.txt", "Bob's own work");

    let updated = outcome(&bob, update(&bob, "main"));
    assert_eq!(
        updated.message,
        "Updated main with 2 new commits from origin/main"
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), third);
    // Bob stays where he was, with his work.
    assert_eq!(bob.git(&["branch", "--show-current"]), "feature");
    assert_eq!(bob.git(&["rev-parse", "HEAD"]), mine);
    assert_eq!(bob.git(&["status", "--porcelain"]), "");
    // The reflog says what moved it.
    assert!(
        bob.git(&["reflog", "-1", "main"])
            .contains("ForgeGIT: update from origin/main")
    );

    // Undone, main is back where it was; and again, it's up to date.
    let undo = updated.undo.expect("updating can be undone");
    assert_eq!(
        undo,
        Action::MoveBranch {
            branch: "main".into(),
            from: third.clone(),
            to: was.clone(),
        }
    );
    run(&bob, undo).unwrap();
    assert_eq!(bob.git(&["rev-parse", "main"]), was);
    run(&bob, update(&bob, "main")).unwrap();
    assert_eq!(
        run(&bob, update(&bob, "main")).unwrap(),
        "main is already up to date with origin/main"
    );
    assert_eq!(outcome(&bob, update(&bob, "main")).undo, None);
}

#[test]
fn leaves_a_branch_with_commits_of_its_own_or_that_moved_since() {
    let _turn = remote_turn();
    let (_remote, mut alice, mut bob) = team("update-refused");
    alice.commit("b.txt", "Second");
    run(&alice, push()).unwrap();
    run(&bob, fetch(false)).unwrap();

    // Asked for when main was at another commit: it moved since.
    let first = bob.git(&["rev-parse", "main"]);
    let stale = Action::UpdateBranch {
        branch: "main".into(),
        from: "origin/main".into(),
        tip: bob.git(&["rev-parse", "origin/main"]),
    };
    assert_eq!(
        run(&bob, stale).unwrap_err(),
        "main has changed since, so it's left as it is."
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), first);

    // A commit of its own: it'd need a merge, so it's left for a pull.
    bob.git(&["switch", "--quiet", "main"]);
    let own = bob.commit("own.txt", "Bob's commit on main");
    bob.git(&["switch", "--quiet", "feature"]);
    assert_eq!(
        run(&bob, update(&bob, "main")).unwrap_err(),
        "main has commits of its own. Check it out and pull to combine them with origin/main's."
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), own);

    // Names that aren't branches here.
    assert_eq!(
        run(
            &bob,
            Action::UpdateBranch {
                branch: "nope".into(),
                from: "origin/main".into(),
                tip: own.clone(),
            }
        )
        .unwrap_err(),
        "There is no branch called nope."
    );
    assert_eq!(
        run(
            &bob,
            Action::UpdateBranch {
                branch: "main".into(),
                from: "origin/nope".into(),
                tip: own.clone(),
            }
        )
        .unwrap_err(),
        "There is no origin/nope. Fetch to get it."
    );
}

#[test]
fn leaves_a_checked_out_branch_to_a_pull_here_or_in_its_worktree() {
    let _turn = remote_turn();
    let (_remote, mut alice, bob) = team("update-checked-out");
    alice.commit("b.txt", "Second");
    run(&alice, push()).unwrap();
    alice.git(&["switch", "--quiet", "develop"]);
    alice.commit("e.txt", "More on develop");
    run(&alice, push()).unwrap();
    run(&bob, fetch(false)).unwrap();

    // Checked out here.
    bob.git(&["switch", "--quiet", "main"]);
    let main = bob.git(&["rev-parse", "main"]);
    assert_eq!(
        run(&bob, update(&bob, "main")).unwrap_err(),
        "main is checked out: pull to update it."
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), main);

    // Checked out in another working tree: the error offers to open it.
    let place = TempRepo::empty("update-checked-out-tree");
    let tree = place.path().join("develop");
    bob.git(&[
        "worktree",
        "add",
        "--quiet",
        tree.to_str().unwrap(),
        "develop",
    ]);
    let develop = bob.git(&["rev-parse", "develop"]);
    let (message, kind) = failure(&bob, update(&bob, "develop"));
    assert!(message.ends_with("Pull there to update it."), "{message}");
    assert!(
        matches!(kind, Some(ErrorKind::CheckedOutElsewhere { .. })),
        "{kind:?}"
    );
    assert_eq!(bob.git(&["rev-parse", "develop"]), develop);

    // A fetch that updates other branches leaves both alone too.
    let message = run(&bob, fetch(true)).unwrap();
    assert_eq!(message, "Fetched from origin");
    assert_eq!(bob.git(&["rev-parse", "main"]), main);
    assert_eq!(bob.git(&["rev-parse", "develop"]), develop);
}

#[test]
fn a_fetch_updates_the_other_branches_that_only_lag_behind_when_asked() {
    let _turn = remote_turn();
    let (_remote, mut alice, mut bob) = team("update-after-fetch");
    // Bob's own branch on origin, which he has a commit on that isn't pushed.
    bob.commit("f.txt", "Feature");
    run(&bob, push()).unwrap();
    bob.git(&[
        "switch",
        "--quiet",
        "--no-track",
        "-c",
        "mine",
        "origin/main",
    ]);
    bob.commit("m.txt", "Mine");
    run(&bob, push()).unwrap();
    let mine = bob.commit("m2.txt", "Mine, not pushed");
    bob.git(&["switch", "--quiet", "feature"]);
    // A branch that tracks nothing, and one whose remote branch is gone.
    bob.git(&["branch", "--quiet", "loose", "main"]);
    let loose = bob.git(&["rev-parse", "loose"]);

    alice.commit("b.txt", "Second");
    let main = alice.commit("c.txt", "Third");
    run(&alice, push()).unwrap();
    alice.git(&["switch", "--quiet", "develop"]);
    let develop = alice.commit("e.txt", "More on develop");
    run(&alice, push()).unwrap();
    alice.git(&["fetch", "--quiet", "origin"]);
    alice.git(&["switch", "--quiet", "-c", "mine", "origin/mine"]);
    alice.commit("n.txt", "Alice on mine");
    run(&alice, push()).unwrap();

    // Off (as it is unless switched on): a fetch moves nothing.
    let main_was = bob.git(&["rev-parse", "main"]);
    assert_eq!(run(&bob, fetch(false)).unwrap(), "Fetched from origin");
    assert_eq!(bob.git(&["rev-parse", "main"]), main_was);

    // On: main and develop only lag behind, so they're updated. mine has a commit of its
    // own; its remote branch got a new one, in the fetch before this one, so it isn't
    // mentioned. The checked-out branch and loose are left alone.
    let feature = bob.git(&["rev-parse", "feature"]);
    assert_eq!(
        run(&bob, fetch(true)).unwrap(),
        "Fetched from origin. Updated develop (1 new commit) and main (2 new commits)"
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), main);
    assert_eq!(bob.git(&["rev-parse", "develop"]), develop);
    assert_eq!(bob.git(&["rev-parse", "mine"]), mine);
    assert_eq!(bob.git(&["rev-parse", "feature"]), feature);
    assert_eq!(bob.git(&["rev-parse", "loose"]), loose);
    assert_eq!(bob.git(&["status", "--porcelain"]), "");

    // Nothing new: nothing to say.
    assert_eq!(run(&bob, fetch(true)).unwrap(), "Fetched from origin");

    // A fetch that brings mine's remote branch something new says it was left.
    alice.commit("o.txt", "Alice on mine again");
    run(&alice, push()).unwrap();
    assert_eq!(
        run(&bob, fetch(true)).unwrap(),
        "Fetched from origin. mine has commits of its own, so it was left as it is"
    );
    assert_eq!(bob.git(&["rev-parse", "mine"]), mine);

    // Fetch latest does it too, besides bringing the checked-out branch up to date.
    alice.git(&["switch", "--quiet", "main"]);
    let fourth = alice.commit("d.txt", "Fourth");
    run(&alice, push()).unwrap();
    assert_eq!(
        run(
            &bob,
            Action::FetchLatest {
                update_others: true
            }
        )
        .unwrap(),
        "Fetched: feature is up to date. Updated main with 1 new commit"
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), fourth);
}

#[test]
fn a_background_fetch_updates_them_too() {
    let _turn = remote_turn();
    let (_remote, mut alice, bob) = team("update-background");
    let second = alice.commit("b.txt", "Second");
    run(&alice, push()).unwrap();
    run(
        &bob,
        Action::Fetch {
            background: true,
            update_others: true,
        },
    )
    .unwrap();
    assert_eq!(bob.git(&["rev-parse", "main"]), second);
}
