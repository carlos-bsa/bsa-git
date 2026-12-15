//! Fetching, pulling, pushing and cloning, with progress, cancelling and the activity log.

mod common;

use common::{TempRepo, failure, outcome, remote_turn, run, with_identity};
use forgegit_lib::actions::{Action, CloneOptions};
use forgegit_lib::error::ErrorKind;
use forgegit_lib::github::Forge;
use forgegit_lib::{actions, git, repo, settings_repo};

#[test]
fn pushes_fetches_and_pulls() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("remote.git");
    let mut alice = TempRepo::new("alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    let first = alice.commit("a.txt", "First");

    // The first push sets the upstream.
    assert_eq!(
        run(
            &alice,
            Action::Push {
                force: false,
                no_verify: false,
                overwrite: false,
            }
        )
        .unwrap(),
        "Pushed main to origin"
    );
    assert_eq!(remote.git(&["rev-parse", "main"]), first);
    assert_eq!(
        alice.git(&["rev-parse", "--abbrev-ref", "main@{upstream}"]),
        "origin/main"
    );
    let snapshot = repo::load(alice.path(), 100, false).unwrap();
    let upstream = snapshot.upstream.unwrap();
    assert_eq!(upstream.name, "origin/main");
    assert_eq!(upstream.commit.as_deref(), Some(first.as_str()));
    assert_eq!(snapshot.remotes, vec!["origin".to_owned()]);

    let bob = TempRepo::clone_of("bob", &remote);
    let second = alice.commit("b.txt", "Second");
    alice.commit("c.txt", "Third");
    // The push reports the files its commits changed, not ones pushed before.
    let pushed = outcome(
        &alice,
        Action::Push {
            force: false,
            no_verify: false,
            overwrite: false,
        },
    );
    assert_eq!(pushed.pushed_files, vec!["b.txt", "c.txt"]);
    alice.git(&["reset", "--quiet", "--hard", "HEAD~1"]);
    run(
        &alice,
        Action::Push {
            force: true,
            no_verify: false,
            overwrite: false,
        },
    )
    .unwrap();
    assert_eq!(remote.git(&["rev-parse", "main"]), second);

    run(
        &bob,
        Action::Fetch {
            background: false,
            update_others: false,
        },
    )
    .unwrap();
    assert_eq!(bob.git(&["rev-parse", "origin/main"]), second);
    assert_eq!(
        bob.git(&["rev-parse", "main"]),
        first,
        "fetch leaves main alone"
    );
    assert_eq!(run(&bob, Action::Pull).unwrap(), "Pulled main");
    assert_eq!(bob.git(&["rev-parse", "main"]), second);

    // Both sides commit: the branches diverge, and pulling still works.
    let mut bob = bob;
    bob.git(&["config", "user.name", "Bob"]);
    bob.git(&["config", "user.email", "bob@example.com"]);
    let from_bob = bob.commit("bob.txt", "From Bob");
    let from_alice = alice.commit("alice.txt", "From Alice");
    run(
        &alice,
        Action::Push {
            force: false,
            no_verify: false,
            overwrite: false,
        },
    )
    .unwrap();
    run(&bob, Action::Pull).unwrap();
    for id in [&from_bob, &from_alice] {
        bob.git(&["merge-base", "--is-ancestor", id, "main"]);
    }
}

#[test]
fn fetches_a_pull_requests_own_commits_from_a_fork() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("request-remote.git");
    let fork = TempRepo::bare("request-fork.git");
    let mut alice = TempRepo::new("request-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.git(&["remote", "add", "fork", fork.url()]);
    alice.commit("a.txt", "First");
    alice.git(&["push", "--quiet", "origin", "main"]);
    let bob = TempRepo::clone_of("request-bob", &remote);

    // Alice's branch is on her fork. The site keeps its commits on the remote it goes
    // to, under refs/pull/7/head on GitHub and refs/merge-requests/3/head on GitLab.
    alice.git(&["switch", "--quiet", "-c", "feature"]);
    let head = alice.commit("b.txt", "From the fork");
    alice.git(&["push", "--quiet", "fork", "feature"]);
    alice.git(&["push", "--quiet", "origin", "feature:refs/pull/7/head"]);
    alice.git(&[
        "push",
        "--quiet",
        "origin",
        "feature:refs/merge-requests/3/head",
    ]);
    // The branch it goes into has moved on since Bob last fetched.
    alice.git(&["switch", "--quiet", "main"]);
    let base = alice.commit("c.txt", "On main");
    alice.git(&["push", "--quiet", "origin", "main"]);

    let request = |number, forge, base: &str| Action::FetchRequest {
        remote: "origin".into(),
        number,
        forge,
        base: base.into(),
        branch: None,
    };
    let kept = |bob: &TempRepo| {
        bob.git(&[
            "for-each-ref",
            "--format=%(objectname)",
            "refs/forgegit/requests/",
        ])
        .lines()
        .map(str::to_owned)
        .collect::<Vec<_>>()
    };
    assert_eq!(
        run(&bob, request(7, Forge::GitHub, "main")).unwrap(),
        "Fetched #7 from origin"
    );
    bob.git(&["cat-file", "-e", &format!("{head}^{{commit}}")]);
    assert_eq!(bob.git(&["rev-parse", "origin/main"]), base);
    assert_eq!(kept(&bob), vec![head.clone()]);
    // It isn't a branch here: the fork isn't one of Bob's remotes.
    assert_eq!(bob.git(&["branch", "--all", "--list", "*feature*"]), "");

    // Fetching it again keeps only the newest.
    run(&bob, request(7, Forge::GitHub, "main")).unwrap();
    assert_eq!(kept(&bob), vec![head.clone()]);
    assert_eq!(
        run(&bob, request(3, Forge::GitLab, "main")).unwrap(),
        "Fetched !3 from origin"
    );
    assert_eq!(kept(&bob).len(), 2);

    let (message, _) = failure(
        &bob,
        Action::FetchRequest {
            remote: "upstream".into(),
            number: 7,
            forge: Forge::GitHub,
            base: "main".into(),
            branch: None,
        },
    );
    assert_eq!(message, "This repository has no remote called upstream.");
    let (message, _) = failure(&bob, request(7, Forge::GitHub, "--upload-pack=touch"));
    assert_eq!(message, "--upload-pack=touch isn't a branch's name.");
    // One the site doesn't have.
    assert!(run(&bob, request(99, Forge::GitHub, "main")).is_err());
    assert_eq!(kept(&bob).len(), 2);

    // Bitbucket keeps no ref for a pull request: its branch is fetched by name.
    let bitbucket = |branch: Option<&str>| Action::FetchRequest {
        remote: "origin".into(),
        number: 12,
        forge: Forge::Bitbucket,
        base: "main".into(),
        branch: branch.map(Into::into),
    };
    let (message, _) = failure(&bob, bitbucket(None));
    assert_eq!(
        message,
        "Which branch the pull request is from wasn't said."
    );
    let (message, _) = failure(&bob, bitbucket(Some("--upload-pack=touch")));
    assert_eq!(message, "--upload-pack=touch isn't a branch's name.");
    alice.git(&["push", "--quiet", "origin", "feature"]);
    assert_eq!(
        run(&bob, bitbucket(Some("feature"))).unwrap(),
        "Fetched #12 from origin"
    );
    assert_eq!(kept(&bob).len(), 3);
    assert!(kept(&bob).contains(&head));
}

#[test]
fn fetch_latest_only_fast_forwards() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("latest-remote.git");
    let mut alice = TempRepo::new("latest-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    let push = || Action::Push {
        force: false,
        no_verify: false,
        overwrite: false,
    };
    run(&alice, push()).unwrap();
    let mut bob = TempRepo::clone_of("latest-bob", &remote);
    bob.git(&["config", "user.name", "Bob"]);
    bob.git(&["config", "user.email", "bob@example.com"]);

    // Nothing new: fetched, and nothing moves.
    assert_eq!(
        run(
            &bob,
            Action::FetchLatest {
                update_others: false
            }
        )
        .unwrap(),
        "Fetched: main is up to date"
    );

    // Behind only: moved forward.
    let second = alice.commit("b.txt", "Second");
    run(&alice, push()).unwrap();
    assert_eq!(
        run(
            &bob,
            Action::FetchLatest {
                update_others: false
            }
        )
        .unwrap(),
        "Brought main up to date"
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), second);

    // Both sides have commits: fetched, but main is left for a pull (never a merge).
    let own = bob.commit("bob.txt", "From Bob");
    let third = alice.commit("c.txt", "Third");
    run(&alice, push()).unwrap();
    assert!(
        run(
            &bob,
            Action::FetchLatest {
                update_others: false
            }
        )
        .unwrap()
        .contains("has commits of its own")
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), own);
    assert_eq!(bob.git(&["rev-parse", "origin/main"]), third);

    // Behind, with a change of its own in the way: git refuses, and nothing changes.
    bob.git(&["reset", "--quiet", "--hard", "origin/main"]);
    alice.commit("c.txt", "Fourth");
    run(&alice, push()).unwrap();
    std::fs::write(bob.path().join("c.txt"), "Bob's unsaved work\n").unwrap();
    assert!(
        run(
            &bob,
            Action::FetchLatest {
                update_others: false
            }
        )
        .is_err()
    );
    assert_eq!(bob.git(&["rev-parse", "main"]), third);
    assert_eq!(
        std::fs::read_to_string(bob.path().join("c.txt")).unwrap(),
        "Bob's unsaved work\n"
    );
}

#[test]
fn keeps_settings_in_a_repository() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("settings-remote.git");
    let identity = [
        ("user.name", "Maya Chen"),
        ("user.email", "maya@example.com"),
        ("commit.gpgsign", "false"),
    ];
    // Nothing there yet, even in an empty repository.
    assert!(
        settings_repo::import(remote.url())
            .unwrap_err()
            .to_string()
            .contains("no ForgeGIT settings yet")
    );
    assert_eq!(
        settings_repo::export(remote.url(), "{\"zoom\": 1}", &identity).unwrap(),
        "Exported your settings to the repository"
    );
    assert_eq!(
        settings_repo::import(remote.url()).unwrap(),
        "{\"zoom\": 1}"
    );
    // The same again changes nothing; new ones are a new commit, beside what else is there.
    assert!(
        settings_repo::export(remote.url(), "{\"zoom\": 1}", &identity)
            .unwrap()
            .contains("already")
    );
    settings_repo::export(remote.url(), "{\"zoom\": 2}", &identity).unwrap();
    assert_eq!(
        settings_repo::import(remote.url()).unwrap(),
        "{\"zoom\": 2}"
    );
    assert_eq!(remote.git(&["rev-list", "--count", "HEAD"]), "2");
    // A link that isn't one.
    assert!(settings_repo::import("--upload-pack=evil").is_err());
}

#[test]
fn syncs_by_pulling_then_pushing_and_stops_for_a_rewritten_branch() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("sync-remote.git");
    let mut alice = TempRepo::new("sync-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    let push = || Action::Push {
        force: false,
        no_verify: false,
        overwrite: false,
    };
    run(&alice, push()).unwrap();
    let mut bob = TempRepo::clone_of("sync-bob", &remote);
    bob.git(&["config", "user.name", "Bob"]);
    bob.git(&["config", "user.email", "bob@example.com"]);

    assert_eq!(
        run(&bob, Action::Sync).unwrap(),
        "main was already in sync with origin/main"
    );

    // Both sides have a commit: Alice's is pulled (merged), then Bob's and the merge pushed.
    let hers = alice.commit("b.txt", "From Alice");
    run(&alice, push()).unwrap();
    let his = bob.commit("bob.txt", "From Bob");
    assert_eq!(
        run(&bob, Action::Sync).unwrap(),
        "Synced main: pulled 1 commit, then pushed 2 commits"
    );
    assert_eq!(
        remote.git(&["rev-parse", "main"]),
        bob.git(&["rev-parse", "main"])
    );
    remote.git(&["merge-base", "--is-ancestor", &hers, "main"]);
    remote.git(&["merge-base", "--is-ancestor", &his, "main"]);

    // Amended after it was pushed: the remote branch has the old version, and pulling would
    // bring it back. It stops, asking for a force push, and nothing moves.
    bob.commit("bob.txt", "Tidy");
    run(&bob, Action::Sync).unwrap();
    bob.git(&["commit", "--quiet", "--amend", "-m", "Tidy, amended"]);
    let amended = bob.git(&["rev-parse", "main"]);
    let pushed = remote.git(&["rev-parse", "main"]);
    let (error, kind) = failure(&bob, Action::Sync);
    assert_eq!(kind, Some(ErrorKind::Rewritten), "{error}");
    assert_eq!(bob.git(&["rev-parse", "main"]), amended);
    assert_eq!(remote.git(&["rev-parse", "main"]), pushed);
}

#[test]
fn syncs_by_rebasing_when_git_only_fast_forwards() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("sync-ff-remote.git");
    let mut alice = TempRepo::new("sync-ff-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    let push = || Action::Push {
        force: false,
        no_verify: false,
        overwrite: false,
    };
    run(&alice, push()).unwrap();
    let mut bob = TempRepo::clone_of("sync-ff-bob", &remote);
    bob.git(&["config", "user.name", "Bob"]);
    bob.git(&["config", "user.email", "bob@example.com"]);
    // Pulls only fast-forward here: git refuses to pull a branch with commits of its own.
    bob.git(&["config", "pull.ff", "only"]);

    let hers = alice.commit("b.txt", "From Alice");
    run(&alice, push()).unwrap();
    bob.commit("bob.txt", "From Bob");
    assert_eq!(
        run(&bob, Action::Sync).unwrap(),
        "Synced main: pulled 1 commit, then pushed 1 commit"
    );
    // Bob's commit went on top of Alice's, without a merge commit, and was pushed.
    assert_eq!(bob.git(&["rev-parse", "main~1"]), hers);
    assert_eq!(bob.git(&["log", "-1", "--format=%s"]), "From Bob");
    assert_eq!(bob.git(&["rev-list", "--merges", "--count", "main"]), "0");
    assert_eq!(
        remote.git(&["rev-parse", "main"]),
        bob.git(&["rev-parse", "main"])
    );
}

#[test]
fn a_safe_force_push_stops_for_someone_elses_commits_and_overwrite_replaces_them() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("overwrite-remote.git");
    let mut alice = TempRepo::new("overwrite-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    let push = |force, overwrite| Action::Push {
        force,
        no_verify: false,
        overwrite,
    };
    run(&alice, push(false, false)).unwrap();
    let bob = TempRepo::clone_of("overwrite-bob", &remote);
    let bobs = |message: &str| {
        bob.git(&[
            "commit",
            "--quiet",
            "--allow-empty",
            "--author=Bob <bob@example.com>",
            "-m",
            message,
        ]);
        bob.git(&["push", "--quiet", "origin", "main"]);
        bob.git(&["rev-parse", "HEAD"])
    };

    // Alice rewrites her branch, and Bob pushes to it before she fetches.
    alice.git(&["commit", "--quiet", "--amend", "-m", "First, reworded"]);
    let mine = alice.git(&["rev-parse", "HEAD"]);
    let seen = alice.git(&["rev-parse", "origin/main"]);
    let his = bobs("From Bob");

    // A safe force push stops, and fetches what he pushed, to be seen.
    let error = run(&alice, push(true, false)).unwrap_err().to_string();
    assert!(error.contains("(stale info)"), "{error}");
    assert_eq!(remote.git(&["rev-parse", "main"]), his);
    assert_eq!(alice.git(&["rev-parse", "origin/main"]), his);
    let unseen = actions::unseen_commits(alice.path(), "origin/main", Some(seen.as_str())).unwrap();
    assert_eq!(unseen.count, 1);
    assert_eq!(unseen.commits[0].id, his);
    assert_eq!(unseen.commits[0].summary, "From Bob");
    assert_eq!(unseen.commits[0].author, "Bob");
    // Without `since`, the old version of Alice's own commit is there too.
    let all = actions::unseen_commits(alice.path(), "origin/main", None).unwrap();
    assert_eq!(all.count, 2);

    // Bob pushes again; replacing everything replaces that too, keeping a backup of it.
    let again = bobs("From Bob, again");
    assert_eq!(
        run(&alice, push(true, true)).unwrap(),
        "Force pushed main to origin"
    );
    assert_eq!(remote.git(&["rev-parse", "main"]), mine);
    let backups = actions::backups(alice.path()).unwrap();
    assert!(
        backups.iter().any(|backup| backup.id == again),
        "no backup of what was replaced: {backups:?}"
    );
}

#[test]
fn a_branch_renamed_on_the_remote_goes_with_its_new_name_again() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("renamed-remote.git");
    let mut alice = TempRepo::new("renamed-alice");
    alice.git(&["branch", "--move", "main", "master"]);
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    alice.git(&["push", "--quiet", "--set-upstream", "origin", "master"]);
    remote.git(&["symbolic-ref", "HEAD", "refs/heads/master"]);

    // master is renamed to main on the remote, which makes it its main branch.
    remote.git(&["branch", "--move", "master", "main"]);
    remote.git(&["symbolic-ref", "HEAD", "refs/heads/main"]);
    alice.git(&["fetch", "--quiet", "--prune", "origin"]);
    let error = run(&alice, Action::Pull).unwrap_err().to_string();
    assert!(error.contains("no such ref was fetched"), "{error}");

    // The likely one is origin/main, as the remote says its main branch is now.
    let choices = actions::upstream_choices(alice.path(), "master").unwrap();
    assert_eq!(choices.remote, "origin");
    assert_eq!(choices.gone, "origin/master");
    assert_eq!(choices.default_branch.as_deref(), Some("origin/main"));
    assert_eq!(choices.suggested.as_deref(), Some("origin/main"));
    assert_eq!(choices.branches[0].name, "origin/main");
    assert_eq!(choices.branches[0].summary, "First");

    // Going with it, renamed to match: pulling works again.
    let set = Action::SetUpstream {
        branch: "master".into(),
        upstream: Some("origin/main".into()),
        rename_to: Some("main".into()),
    };
    assert_eq!(
        run(&alice, set).unwrap(),
        "Renamed master to main, which now goes with origin/main"
    );
    assert_eq!(alice.git(&["branch", "--show-current"]), "main");
    assert_eq!(
        alice.git(&["config", "branch.main.merge"]),
        "refs/heads/main"
    );
    remote.git(&["branch", "--quiet", "side", "main"]);
    run(&alice, Action::Pull).unwrap();

    // Going with none.
    let unset = Action::SetUpstream {
        branch: "main".into(),
        upstream: None,
        rename_to: None,
    };
    assert_eq!(
        run(&alice, unset).unwrap(),
        "main no longer goes with a remote branch"
    );
    assert_eq!(
        alice.git(&["config", "--default", "", "branch.main.merge"]),
        ""
    );
}

#[test]
fn force_push_replaces_the_remote_branch() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("force-remote.git");
    let mut alice = TempRepo::new("force-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    alice.commit("a.txt", "Second");
    run(
        &alice,
        Action::Push {
            force: false,
            no_verify: false,
            overwrite: false,
        },
    )
    .unwrap();

    // Rewrite history: replace "Second" with something else.
    alice.git(&["reset", "--quiet", "--hard", "HEAD~1"]);
    let rewritten = alice.commit("a.txt", "Second, rewritten");
    assert!(
        run(
            &alice,
            Action::Push {
                force: false,
                no_verify: false,
                overwrite: false,
            }
        )
        .is_err(),
        "a normal push is refused"
    );

    assert_eq!(
        run(
            &alice,
            Action::Push {
                force: true,
                no_verify: false,
                overwrite: false,
            }
        )
        .unwrap(),
        "Force pushed main to origin"
    );
    assert_eq!(remote.git(&["rev-parse", "main"]), rewritten);
}

#[test]
fn checks_out_remote_branches_as_tracking_branches() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("tracking-remote.git");
    let mut alice = TempRepo::new("tracking-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    alice.git(&["push", "--quiet", "origin", "main"]);
    alice.git(&["switch", "--quiet", "--create", "feature"]);
    let feature = alice.commit("b.txt", "Feature");
    alice.git(&["push", "--quiet", "origin", "feature"]);

    let bob = TempRepo::clone_of("tracking-bob", &remote);
    let message = run(
        &bob,
        Action::CheckoutRemoteBranch {
            name: "origin/feature".into(),
        },
    )
    .unwrap();
    assert_eq!(message, "Checked out feature, tracking origin/feature");
    assert_eq!(bob.git(&["branch", "--show-current"]), "feature");
    assert_eq!(bob.git(&["rev-parse", "HEAD"]), feature);
    assert_eq!(
        bob.git(&["rev-parse", "--abbrev-ref", "feature@{upstream}"]),
        "origin/feature"
    );

    // Behind: checking out origin/feature again brings feature up to date.
    let newer = alice.commit("c.txt", "More feature");
    alice.git(&["push", "--quiet", "origin", "feature"]);
    bob.git(&["fetch", "--quiet", "origin"]);
    bob.git(&["switch", "--quiet", "main"]);
    let message = run(
        &bob,
        Action::CheckoutRemoteBranch {
            name: "origin/feature".into(),
        },
    );
    assert_eq!(
        message.as_deref(),
        Ok("Checked out feature and brought it up to date with origin/feature (1 commit)")
    );
    assert_eq!(bob.git(&["branch", "--show-current"]), "feature");
    assert_eq!(bob.git(&["rev-parse", "HEAD"]), newer);

    // Already checked out and behind: a fast-forward, like pulling without fetching.
    let newest = alice.commit("d.txt", "Even more");
    alice.git(&["push", "--quiet", "origin", "feature"]);
    bob.git(&["fetch", "--quiet", "origin"]);
    assert!(
        run(
            &bob,
            Action::CheckoutRemoteBranch {
                name: "origin/feature".into()
            }
        )
        .is_ok()
    );
    assert_eq!(bob.git(&["rev-parse", "HEAD"]), newest);

    // Both changed: checked out, but left as it is.
    let mut bob = bob;
    let mine = bob.commit("bob.txt", "Bob's own");
    alice.commit("e.txt", "Alice's own");
    alice.git(&["push", "--quiet", "origin", "feature"]);
    bob.git(&["fetch", "--quiet", "origin"]);
    bob.git(&["switch", "--quiet", "main"]);
    let message = run(
        &bob,
        Action::CheckoutRemoteBranch {
            name: "origin/feature".into(),
        },
    )
    .unwrap_or_default();
    assert!(message.contains("both changed"), "{message}");
    assert_eq!(bob.git(&["rev-parse", "HEAD"]), mine);
}

#[test]
fn pull_and_push_need_a_branch() {
    let _turn = remote_turn();
    let mut repo = TempRepo::new("detached-actions");
    let id = repo.commit("a.txt", "First");
    repo.git(&["switch", "--quiet", "--detach", &id]);
    assert!(run(&repo, Action::Pull).unwrap_err().contains("detached"));
    assert!(
        run(
            &repo,
            Action::Push {
                force: false,
                no_verify: false,
                overwrite: false,
            }
        )
        .unwrap_err()
        .contains("detached")
    );
    assert!(
        run(
            &repo,
            Action::Fetch {
                background: false,
                update_others: false
            }
        )
        .unwrap_err()
        .contains("no remotes")
    );
}

#[test]
fn reports_progress_and_remembers_upstreams() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("progress-remote.git");
    let mut alice = TempRepo::new("progress-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    for i in 0..30 {
        alice.commit(&format!("file{i}.txt"), &format!("Commit {i}"));
    }
    let phases = std::cell::RefCell::new(Vec::new());
    actions::run_with_progress(
        alice.path(),
        Action::Push {
            force: false,
            no_verify: false,
            overwrite: false,
        },
        &|progress| phases.borrow_mut().push(progress.phase),
    )
    .unwrap();
    assert_eq!(
        phases.borrow().first().map(String::as_str),
        Some("Connecting")
    );

    let snapshot = repo::load(alice.path(), 100, false).unwrap();
    let main = snapshot.commits[0]
        .refs
        .iter()
        .find(|r| r.name == "main")
        .unwrap();
    assert_eq!(main.upstream.as_deref(), Some("origin/main"));
}

#[cfg(unix)]
#[test]
fn cancels_a_slow_fetch() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("slow-remote.git");
    let mut alice = TempRepo::new("slow-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "First");
    alice.git(&["push", "--quiet", "origin", "main"]);
    // Make the remote take a long time to answer.
    alice.git(&[
        "config",
        "remote.origin.uploadpack",
        "sleep 20; git-upload-pack",
    ]);

    let path = alice.path().to_owned();
    let repo = path.clone();
    let started = std::time::Instant::now();
    let fetch = std::thread::spawn(move || {
        actions::run(
            &path,
            Action::Fetch {
                background: false,
                update_others: false,
            },
        )
    });
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert!(git::cancel(Some(&repo)), "a fetch was running");
    let result = fetch.join().unwrap();
    assert!(
        matches!(result, Err(forgegit_lib::error::Error::Cancelled)),
        "{result:?}"
    );
    assert!(
        started.elapsed().as_secs() < 5,
        "cancelling doesn't wait for the remote"
    );
    assert!(!git::cancel(Some(&repo)), "nothing left to cancel");
}

#[test]
fn clones_and_creates_repositories() {
    let _turn = remote_turn();
    let mut source = TempRepo::new("clone-source");
    source.commit("a.txt", "First");
    let parent = TempRepo::empty("clone-parent");

    let cloned = actions::clone_repository(
        source.url(),
        parent.path(),
        "copy",
        &CloneOptions::default(),
        &|_| {},
    )
    .unwrap();
    assert_eq!(cloned, parent.path().join("copy"));
    let snapshot = repo::load(&cloned, 100, false).unwrap();
    assert_eq!(snapshot.commits.len(), 1);
    assert_eq!(snapshot.remotes, vec!["origin"]);

    let again = actions::clone_repository(
        source.url(),
        parent.path(),
        "copy",
        &CloneOptions::default(),
        &|_| {},
    );
    assert!(again.unwrap_err().to_string().contains("already exists"));
    let missing = actions::clone_repository(
        "/no/such/repo.git",
        parent.path(),
        "broken",
        &CloneOptions::default(),
        &|_| {},
    );
    assert!(missing.is_err());
    assert!(
        !parent.path().join("broken").exists(),
        "a failed clone leaves nothing behind"
    );
    for name in ["", "a/b", ".."] {
        assert!(
            actions::clone_repository(
                source.url(),
                parent.path(),
                name,
                &CloneOptions::default(),
                &|_| {}
            )
            .is_err()
        );
    }
    assert!(
        actions::clone_repository(
            "--upload-pack=x",
            parent.path(),
            "x",
            &CloneOptions::default(),
            &|_| {}
        )
        .is_err()
    );

    let fresh = parent.path().join("fresh");
    std::fs::create_dir(&fresh).unwrap();
    actions::init_repository(&fresh).unwrap();
    assert!(fresh.join(".git").is_dir());
    assert!(repo::load(&fresh, 100, true).unwrap().commits.is_empty());
    assert!(
        actions::init_repository(&fresh)
            .unwrap_err()
            .to_string()
            .contains("already")
    );
}

#[cfg(unix)]
#[test]
fn passes_on_the_pull_request_link_the_remote_suggests() {
    use std::os::unix::fs::PermissionsExt;
    let _turn = remote_turn();
    let remote = TempRepo::bare("pr-remote.git");
    let hook = remote.path().join("hooks/post-receive");
    std::fs::write(
        &hook,
        "#!/bin/sh\necho 'Create a pull request for feature by visiting:'\necho '     https://github.com/owner/repo/pull/new/feature'\n",
    )
    .unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut repo = TempRepo::new("pr");
    repo.git(&["remote", "add", "origin", remote.url()]);
    repo.commit("a.txt", "First");
    repo.git(&["switch", "--quiet", "--create", "feature"]);

    let outcome = actions::run_with_progress(
        repo.path(),
        Action::Push {
            force: false,
            no_verify: false,
            overwrite: false,
        },
        &|_| {},
    )
    .unwrap();
    assert_eq!(
        outcome.pull_request.as_deref(),
        Some("https://github.com/owner/repo/pull/new/feature")
    );
}

#[test]
fn logs_the_git_commands_it_runs() {
    let mut repo = TempRepo::new("activity");
    with_identity(&repo);
    repo.commit("a.txt", "First");
    std::fs::write(repo.path().join("b.txt"), "b").unwrap();
    run(&repo, Action::StageAll).unwrap();
    assert!(
        run(
            &repo,
            Action::CheckoutBranch {
                name: "nope".into()
            }
        )
        .is_err()
    );

    let folder = repo.path().display().to_string();
    let mine: Vec<_> = git::activity()
        .into_iter()
        .filter(|entry| entry.folder == folder)
        .collect();
    assert_eq!(
        mine.len(),
        1,
        "the failed checkout never reached git: {mine:?}"
    );
    assert_eq!(mine[0].args, vec!["add", "--all"]);
    assert!(mine[0].success);
    assert!(!mine[0].background);
}

#[test]
fn clones_only_recent_history_or_some_folders() {
    let _turn = remote_turn();
    let mut source = TempRepo::new("partial-source");
    std::fs::create_dir_all(source.path().join("art")).unwrap();
    std::fs::create_dir_all(source.path().join("code")).unwrap();
    source.commit("art/hero.txt", "Draw the hero");
    source.commit("code/main.txt", "Write the main loop");
    source.commit("readme.txt", "Explain it all");
    // Shallow and partial clones need a URL: a plain path makes a local copy instead.
    let url = format!("file://{}", source.url());
    let parent = TempRepo::empty("partial-parent");

    let recent = CloneOptions {
        depth: Some(1),
        ..CloneOptions::default()
    };
    let shallow =
        actions::clone_repository(&url, parent.path(), "recent", &recent, &|_| {}).unwrap();
    let snapshot = repo::load(&shallow, 100, true).unwrap();
    assert_eq!(snapshot.commits.len(), 1, "only the latest commit");
    assert!(shallow.join("art/hero.txt").exists());

    let some = CloneOptions {
        folders: vec!["code/".into(), " code ".into()],
        ..CloneOptions::default()
    };
    let sparse = actions::clone_repository(&url, parent.path(), "code", &some, &|_| {}).unwrap();
    assert!(sparse.join("code/main.txt").exists());
    assert!(
        sparse.join("readme.txt").exists(),
        "files at the top come along"
    );
    assert!(
        !sparse.join("art/hero.txt").exists(),
        "other folders stay out"
    );
    assert_eq!(repo::load(&sparse, 100, true).unwrap().commits.len(), 3);

    let outside = CloneOptions {
        folders: vec!["../elsewhere".into()],
        ..CloneOptions::default()
    };
    assert!(actions::clone_repository(&url, parent.path(), "bad", &outside, &|_| {}).is_err());
    let nothing = CloneOptions {
        depth: Some(0),
        ..CloneOptions::default()
    };
    assert!(actions::clone_repository(&url, parent.path(), "none", &nothing, &|_| {}).is_err());
    assert!(!parent.path().join("bad").exists() && !parent.path().join("none").exists());
}

#[test]
fn sums_up_who_committed_where_lately() {
    let _turn = remote_turn();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let remote = TempRepo::bare("team-remote.git");
    let alice = TempRepo::new("team-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    std::fs::write(alice.path().join("a.txt"), "a\n").unwrap();
    alice.git(&["add", "a.txt"]);
    alice.git_at(&["commit", "-qm", "Start"], now - 3600 * 5);
    alice.git(&["push", "-q", "-u", "origin", "main"]);

    let bob = TempRepo::clone_of("team-bob", &remote);
    bob.git(&["switch", "-q", "-c", "feature/export"]);
    for (index, file) in ["export.txt", "zip.txt"].iter().enumerate() {
        std::fs::write(bob.path().join(file), "x\n").unwrap();
        bob.git(&["add", file]);
        bob.git_at(&["commit", "-qm", file], now - 3600 * (3 - index as i64));
    }
    bob.git(&["push", "-q", "origin", "feature/export"]);
    // An old branch doesn't count.
    bob.git(&["switch", "-q", "-c", "old", "main"]);
    std::fs::write(bob.path().join("old.txt"), "x\n").unwrap();
    bob.git(&["add", "old.txt"]);
    bob.git_at(&["commit", "-qm", "Long ago"], now - 3600 * 24 * 90);
    bob.git(&["push", "-q", "origin", "old"]);

    alice.git(&["fetch", "-q", "origin"]);
    let team = forgegit_lib::actions::team_activity(alice.path(), 30).unwrap();
    assert_eq!(team.main, "origin/main");
    assert_eq!(team.main_commits, 1);
    let names: Vec<&str> = team.branches.iter().map(|b| b.name.as_str()).collect();
    assert_eq!(names, ["origin/feature/export"]);
    let export = &team.branches[0];
    assert_eq!((export.ahead, export.behind, export.files), (2, 0, 2));
    assert_eq!(export.people.len(), 1);
    assert_eq!(export.people[0].commits, 2);
    // Both test identities committed: the clone's commits and alice's.
    assert!(!team.people.is_empty());
    let total: usize = team.people.iter().map(|p| p.commits).sum();
    assert_eq!(total, 3);
    // Each commit's time, the newest first.
    let times: usize = team.people.iter().map(|p| p.times.len()).sum();
    assert_eq!(times, 3);
    assert!(
        team.people
            .iter()
            .all(|p| p.times.windows(2).all(|w| w[0] >= w[1]))
    );
    assert_eq!(export.times.len(), 2);
    assert_eq!(team.days, 30);
    // The old branch's commit is in the period before.
    assert!(team.previous.is_empty());

    // What changed: three .txt files, each once.
    let work = forgegit_lib::actions::team_work(alice.path(), 30).unwrap();
    assert_eq!(work.commits.len(), 3);
    assert_eq!(work.kinds.len(), 1);
    assert_eq!(work.kinds[0].files, 3);
    assert_eq!(work.kinds[0].work, 3.0);
    // Two people, three commits (the old branch's is long ago).
    let pulse = forgegit_lib::actions::team_pulse(alice.path(), 30).unwrap();
    assert_eq!((pulse.people, pulse.commits), (team.people.len(), 3));
    assert_eq!(work.hotspots.len(), 3);
    assert!(
        work.hotspots
            .iter()
            .all(|spot| spot.changes == 1 && !spot.unmergeable)
    );
}

#[test]
fn counts_ahead_and_behind_over_the_whole_history() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("track-remote.git");
    let mut alice = TempRepo::new("track-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "start");
    alice.git(&["push", "-q", "-u", "origin", "main"]);
    let mut bob = TempRepo::clone_of("track-bob", &remote);
    for n in 0..5 {
        bob.commit("b.txt", &format!("bob {n}"));
    }
    bob.git(&["push", "-q", "origin", "main"]);
    // Newer than bob's, so it's among the commits loaded.
    alice.clock = bob.clock + 100;
    alice.commit("c.txt", "alice's own");
    alice.git(&["fetch", "-q", "origin"]);

    // Only two commits loaded: git still counts all five.
    let snapshot = forgegit_lib::repo::load(alice.path(), 2, false).unwrap();
    let main = snapshot
        .commits
        .iter()
        .flat_map(|commit| &commit.refs)
        .find(|label| label.name == "main")
        .expect("main is loaded");
    assert_eq!((main.ahead, main.behind), (Some(1), Some(5)));
    assert_eq!(
        (main.ahead_commits, main.behind_commits),
        (Some(1), Some(5))
    );
}

#[test]
fn counts_a_merged_branch_once() {
    let _turn = remote_turn();
    let remote = TempRepo::bare("merged-remote.git");
    let mut alice = TempRepo::new("merged-alice");
    alice.git(&["remote", "add", "origin", remote.url()]);
    alice.commit("a.txt", "start");
    alice.git(&["push", "-q", "-u", "origin", "main"]);
    // Bob merges a pull request's branch with a merge commit: two commits on main.
    let mut bob = TempRepo::clone_of("merged-bob", &remote);
    bob.git(&["checkout", "-q", "-b", "feature"]);
    bob.commit("b.txt", "the feature");
    bob.git(&["checkout", "-q", "main"]);
    bob.git(&[
        "merge",
        "-q",
        "--no-ff",
        "feature",
        "-m",
        "Merge the feature",
    ]);
    bob.git(&["push", "-q", "origin", "main"]);
    alice.git(&["fetch", "-q", "origin"]);

    let snapshot = forgegit_lib::repo::load(alice.path(), 50, false).unwrap();
    let main = snapshot
        .commits
        .iter()
        .flat_map(|commit| &commit.refs)
        .find(|label| label.name == "main")
        .expect("main is loaded");
    // One step along main, which brings in two commits.
    assert_eq!((main.ahead, main.behind), (Some(0), Some(1)));
    assert_eq!(
        (main.ahead_commits, main.behind_commits),
        (Some(0), Some(2))
    );
    // The start screen counts the same way.
    let summary = forgegit_lib::repo::summary(alice.path());
    assert_eq!((summary.ahead, summary.behind), (0, 1));
    // Fetched just now: the workspaces' overview says when.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let fetched = summary.last_fetched.expect("it was fetched");
    assert!((now - fetched).abs() < 120, "fetched {fetched}, now {now}");
}

#[test]
fn adds_renames_repoints_and_removes_remotes() {
    let _turn = remote_turn();
    let mut repo = TempRepo::new("remotes");
    repo.commit("a.txt", "a");
    let origin = TempRepo::bare("remotes-origin");
    let added = run(
        &repo,
        Action::AddRemote {
            name: "origin".into(),
            url: origin.url().into(),
        },
    )
    .unwrap();
    assert_eq!(added, "Added the remote origin");
    assert!(
        run(
            &repo,
            Action::AddRemote {
                name: "origin".into(),
                url: "x".into()
            }
        )
        .unwrap_err()
        .contains("already")
    );
    assert!(
        run(
            &repo,
            Action::AddRemote {
                name: "bad name".into(),
                url: "x".into()
            }
        )
        .unwrap_err()
        .contains("can't be")
    );
    assert!(
        run(
            &repo,
            Action::AddRemote {
                name: "up".into(),
                url: "--upload-pack=evil".into()
            }
        )
        .unwrap_err()
        .contains("isn't")
    );

    // A token in an address stays out of the list (and the activity log).
    run(
        &repo,
        Action::AddRemote {
            name: "fork".into(),
            url: "https://maya:ghp_secret@github.com/maya/app.git".into(),
        },
    )
    .unwrap();
    let list = actions::remotes(repo.path()).unwrap();
    let fork = list.iter().find(|remote| remote.name == "fork").unwrap();
    assert_eq!(fork.url, "https://github.com/maya/app.git");
    assert!(fork.has_credentials);
    let logged: Vec<String> = git::activity()
        .into_iter()
        .flat_map(|entry| entry.args)
        .collect();
    assert!(
        !logged.iter().any(|arg| arg.contains("ghp_secret")),
        "{logged:?}"
    );

    run(
        &repo,
        Action::Push {
            force: false,
            no_verify: false,
            overwrite: false,
        },
    )
    .unwrap();
    assert!(repo.git(&["branch", "-r"]).contains("origin/main"));
    run(
        &repo,
        Action::RenameRemote {
            from: "origin".into(),
            to: "upstream".into(),
        },
    )
    .unwrap();
    assert!(repo.git(&["branch", "-r"]).contains("upstream/main"));
    assert_eq!(repo.git(&["config", "branch.main.remote"]), "upstream");

    run(
        &repo,
        Action::SetRemoteUrl {
            name: "upstream".into(),
            url: "https://example.com/push.git".into(),
            push: true,
        },
    )
    .unwrap();
    let upstream = actions::remotes(repo.path())
        .unwrap()
        .into_iter()
        .find(|r| r.name == "upstream")
        .unwrap();
    assert_eq!(
        upstream.push_url.as_deref(),
        Some("https://example.com/push.git")
    );
    run(
        &repo,
        Action::SetRemoteUrl {
            name: "upstream".into(),
            url: String::new(),
            push: true,
        },
    )
    .unwrap();
    let upstream = actions::remotes(repo.path())
        .unwrap()
        .into_iter()
        .find(|r| r.name == "upstream")
        .unwrap();
    assert_eq!(upstream.push_url, None);

    run(
        &repo,
        Action::RemoveRemote {
            name: "fork".into(),
        },
    )
    .unwrap();
    run(
        &repo,
        Action::RemoveRemote {
            name: "upstream".into(),
        },
    )
    .unwrap();
    assert!(actions::remotes(repo.path()).unwrap().is_empty());
    assert_eq!(repo.git(&["branch", "-r"]), "");
}

/// A pre-push hook's report reaches the error even when its lines look like git's counts
/// ("lint: 2 problems"), on standard output and standard error alike.
#[cfg(unix)]
#[test]
fn keeps_what_a_push_hook_reports() {
    use forgegit_lib::error::Stopped;
    use std::os::unix::fs::PermissionsExt;
    let _turn = remote_turn();
    let remote = TempRepo::bare("hooked.git");
    let mut repo = TempRepo::new("hooked");
    repo.git(&["remote", "add", "origin", remote.url()]);
    repo.commit("a.txt", "First");
    let hook = repo.path().join(".git/hooks/pre-push");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    std::fs::write(
        &hook,
        "#!/bin/sh\necho 'lint: 2 problems in a.txt'\necho 'Tests: 3 failed' >&2\nexit 1\n",
    )
    .unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();

    let (_, kind) = failure(
        &repo,
        Action::Push {
            force: false,
            no_verify: false,
            overwrite: false,
        },
    );
    let Some(ErrorKind::HookFailed {
        hook,
        stopped,
        output,
    }) = kind
    else {
        panic!("{kind:?}");
    };
    assert_eq!((hook.as_str(), stopped), ("pre-push", Stopped::Push));
    assert!(output.contains("lint: 2 problems in a.txt"), "{output}");
    assert!(output.contains("Tests: 3 failed"), "{output}");
}
