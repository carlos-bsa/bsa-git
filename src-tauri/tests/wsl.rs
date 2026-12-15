//! Repositories inside WSL: git runs in their distribution, with its own config, hooks and
//! paths, whatever ForgeGIT asks of it and wherever it hands git a file.
//!
//! Only on Windows, and only with `FORGEGIT_WSL_DISTRO` naming a distribution that has git
//! (and Git LFS), with user.name and user.email set in its git config; CI sets one up.
//! `FORGEGIT_WSL_BARE_DISTRO` can name another one without git. Without them, nothing runs.
//! The repositories are made in a folder of the distribution's home, forgegit-tests.
#![cfg(windows)]
// Test helpers may panic: a failed setup fails the test.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::PathBuf;
use std::process::Command;

use forgegit_lib::actions::{self, Action, CloneOptions, LineMode};
use forgegit_lib::repo;

/// The distribution named by `variable`, when there is one.
fn named(variable: &str) -> Option<String> {
    let name = std::env::var(variable)
        .ok()
        .filter(|name| !name.trim().is_empty());
    if name.is_none() {
        eprintln!("{variable} isn't set: nothing to test");
    }
    name
}

/// `script`, run by sh in `distro`: what it printed, trimmed. Fails the test if it fails.
fn sh(distro: &str, script: &str) -> String {
    let output = Command::new("wsl.exe")
        .args(["--distribution", distro, "--exec", "sh", "-c", script])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{script}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

/// A folder inside a distribution, as it sees it and as Windows does.
struct Inside {
    distro: String,
    /// Like /root/forgegit-tests/1234-commits.
    linux: String,
    /// Like \\wsl.localhost\Debian\root\forgegit-tests\1234-commits.
    path: PathBuf,
}

impl Inside {
    /// An empty folder.
    fn folder(distro: &str, name: &str) -> Self {
        let home = sh(distro, "printf %s \"$HOME\"");
        let linux = format!("{home}/forgegit-tests/{}-{name}", std::process::id());
        sh(distro, &format!("rm -rf '{linux}' && mkdir -p '{linux}'"));
        let path = PathBuf::from(format!(
            r"\\wsl.localhost\{distro}{}",
            linux.replace('/', r"\")
        ));
        Inside {
            distro: distro.to_owned(),
            linux,
            path,
        }
    }

    /// A repository with one commit on main, made with the distribution's git.
    fn repo(distro: &str, name: &str) -> Self {
        let inside = Self::folder(distro, name);
        inside.sh(
            "git init --quiet --initial-branch=main && printf 'one\\n' > a.txt \
             && git add a.txt && git commit --quiet -m First",
        );
        inside
    }

    /// `script`, run by sh in the folder.
    fn sh(&self, script: &str) -> String {
        sh(&self.distro, &format!("cd '{}' && {script}", self.linux))
    }

    /// ForgeGIT's `action` here, which should work: what it said.
    fn run(&self, action: Action) -> String {
        actions::run(&self.path, action).unwrap_or_else(|error| panic!("{error}"))
    }

    /// A file in the folder (like ".git/hook-ran"), as Windows sees it.
    fn file(&self, file: &str) -> PathBuf {
        file.split('/')
            .fold(self.path.clone(), |path, part| path.join(part))
    }

    fn read(&self, file: &str) -> String {
        std::fs::read_to_string(self.file(file)).unwrap()
    }

    fn write(&self, file: &str, text: &str) {
        std::fs::write(self.file(file), text).unwrap();
    }
}

/// A commit with `message`, staged and made by ForgeGIT.
fn commit(repo: &Inside, file: &str, text: &str, message: &str) -> String {
    repo.write(file, text);
    repo.run(Action::Stage {
        paths: vec![file.to_owned()],
    });
    repo.run(Action::Commit {
        message: message.to_owned(),
        amend: false,
        no_verify: false,
    })
}

#[test]
fn commits_as_the_distribution_knows_you_running_its_hooks() {
    let Some(distro) = named("FORGEGIT_WSL_DISTRO") else {
        return;
    };
    let repo = Inside::repo(&distro, "commits");
    // A hook that says where it ran.
    repo.sh(
        "printf '#!/bin/sh\\nuname -s > .git/hook-ran\\n' > .git/hooks/pre-commit \
         && chmod +x .git/hooks/pre-commit",
    );

    // Words a shell or Windows' command line would take apart, kept whole.
    let message = "Say \"hi\" to $HOME's `friends`\n\nWith a \\ and 'quotes', 100% sure.";
    commit(&repo, "b.txt", "two\n", message);
    assert_eq!(repo.sh("git log -1 --format=%B").trim_end(), message);
    assert_eq!(repo.read(".git/hook-ran").trim(), "Linux");

    let name = repo.sh("git config user.name");
    let email = repo.sh("git config user.email");
    assert!(
        !name.is_empty(),
        "the distribution's git doesn't know who you are"
    );
    assert_eq!(
        repo.sh("git log -1 --format='%an <%ae>'"),
        format!("{name} <{email}>")
    );

    // As the app shows it: where it is in the distribution, which git, and who you are.
    let snapshot = repo::load(&repo.path, 100, false).unwrap();
    let wsl = snapshot.wsl.expect("not seen as inside WSL");
    assert_eq!(wsl.distro, distro);
    assert_eq!(wsl.path, repo.linux);
    let version = repo.sh("git --version");
    assert!(
        version.ends_with(wsl.git.as_deref().expect("no git found in it")),
        "{version}"
    );
    let user = snapshot.user.expect("no identity");
    assert_eq!(user.name.as_deref(), Some(name.as_str()));
    assert_eq!(user.email.as_deref(), Some(email.as_str()));
}

#[test]
fn branches_stashes_and_lines() {
    let Some(distro) = named("FORGEGIT_WSL_DISTRO") else {
        return;
    };
    let repo = Inside::repo(&distro, "branches");
    let head = repo.sh("git rev-parse HEAD");
    repo.run(Action::CreateBranch {
        name: "feature/wsl".into(),
        id: head,
        checkout: true,
    });
    assert_eq!(repo.sh("git branch --show-current"), "feature/wsl");

    repo.write("a.txt", "one, changed\n");
    repo.run(Action::StashPush {
        message: Some("Half done".into()),
        include_untracked: false,
        paths: vec![],
    });
    assert!(repo.sh("git stash list").contains("Half done"));
    assert_eq!(repo.read("a.txt"), "one\n");

    // One line of two staged: the patch is written on Windows' side and read by git in the
    // distribution.
    repo.write("list.txt", "a\nb\nc\nd\ne\nf\ng\nh\n");
    repo.sh("git add list.txt && git commit --quiet -m List");
    repo.write("list.txt", "A\nb\nc\nd\ne\nf\ng\nH\n");
    repo.run(Action::ApplyLines {
        file: "list.txt".into(),
        mode: LineMode::Stage,
        added: vec![1],
        removed: vec![1],
    });
    assert_eq!(repo.sh("git show :list.txt"), "A\nb\nc\nd\ne\nf\ng\nh");
}

#[test]
fn rewrites_commits() {
    let Some(distro) = named("FORGEGIT_WSL_DISTRO") else {
        return;
    };
    let repo = Inside::repo(&distro, "rewrites");
    commit(&repo, "b.txt", "two\n", "Second");
    commit(&repo, "c.txt", "three\n", "Third");
    // An older commit's message: a rebase, its todo list and commands written for git there.
    let second = repo.sh("git rev-parse HEAD~1");
    repo.run(Action::EditMessage {
        id: second,
        message: "Second, reworded".into(),
    });
    assert_eq!(
        repo.sh("git log --format=%s"),
        "Third\nSecond, reworded\nFirst"
    );

    // Split, with an index file of its own.
    repo.write("d.txt", "four\n");
    repo.write("e.txt", "five\n");
    repo.sh("git add d.txt e.txt && git commit --quiet -m Both");
    let both = repo.sh("git rev-parse HEAD");
    let message = repo.run(Action::SplitCommit {
        id: both,
        paths: vec!["e.txt".into()],
        first: "D".into(),
        second: "E".into(),
    });
    assert!(message.starts_with("Split"), "{message}");
    assert_eq!(repo.sh("git log --format=%s -2"), "E\nD");
    assert_eq!(repo.sh("git show --name-only --format= HEAD"), "e.txt");

    // A commit template, saved in the repository and named in its config as git there sees it.
    repo.run(Action::SetCommitTemplate {
        text: "Why:\n".into(),
    });
    let file = repo.sh("git config --local commit.template");
    assert!(file.starts_with(&repo.linux), "{file}");
    let template = actions::commit_template(&repo.path).unwrap();
    assert_eq!(template.text.as_deref(), Some("Why:\n"));
    assert!(template.ours);
}

#[test]
fn saves_and_applies_patches_on_windows() {
    let Some(distro) = named("FORGEGIT_WSL_DISTRO") else {
        return;
    };
    let repo = Inside::repo(&distro, "patches");
    commit(&repo, "b.txt", "two\n", "Second");
    let second = repo.sh("git rev-parse HEAD");
    let file = std::env::temp_dir().join(format!("forgegit-wsl-{}.patch", std::process::id()));
    let file_name = file.display().to_string();
    repo.run(Action::SavePatch {
        ids: vec![second],
        file: file_name.clone(),
    });
    assert!(
        std::fs::read_to_string(&file)
            .unwrap()
            .contains("Subject: [PATCH] Second")
    );

    repo.sh("git reset --quiet --keep HEAD~1");
    repo.run(Action::ApplyPatch {
        file: file_name,
        as_commits: true,
    });
    assert_eq!(repo.sh("git log --format=%s"), "Second\nFirst");
    let _ = std::fs::remove_file(&file);
}

#[test]
fn syncs_clones_and_adds_worktrees() {
    let Some(distro) = named("FORGEGIT_WSL_DISTRO") else {
        return;
    };
    let remote = Inside::folder(&distro, "remote.git");
    remote.sh("git init --quiet --bare --initial-branch=main");
    let theirs = Inside::folder(&distro, "theirs");
    theirs.sh(&format!(
        "git clone --quiet '{}' . && printf 'one\\n' > a.txt && git add a.txt \
         && git commit --quiet -m First && git push --quiet origin main",
        remote.linux
    ));

    // Cloned by ForgeGIT into the distribution, from a remote there.
    let parent = Inside::folder(&distro, "clones");
    let ours = actions::clone_repository(
        &remote.linux,
        &parent.path,
        "ours",
        &CloneOptions::default(),
        &|_| {},
    )
    .unwrap();
    let ours = Inside {
        distro: distro.clone(),
        linux: format!("{}/ours", parent.linux),
        path: ours,
    };
    assert_eq!(ours.sh("git log --format=%s"), "First");

    // Their next commit, fetched and pulled.
    theirs.sh(
        "printf 'two\\n' > b.txt && git add b.txt && git commit --quiet -m Theirs \
         && git push --quiet",
    );
    ours.run(Action::Fetch {
        background: false,
        update_others: false,
    });
    ours.run(Action::Pull);
    assert_eq!(ours.sh("git log --format=%s -1"), "Theirs");

    // Ours, with a file in Git LFS, pushed with its progress written on Windows' side.
    ours.sh("git lfs track '*.bin' > /dev/null");
    ours.write("art.bin", "not really a picture\n");
    ours.run(Action::Stage {
        paths: vec![".gitattributes".into(), "art.bin".into()],
    });
    ours.run(Action::Commit {
        message: "Ours".into(),
        amend: false,
        no_verify: false,
    });
    ours.run(Action::Push {
        force: false,
        no_verify: false,
        overwrite: false,
    });
    assert_eq!(remote.sh("git log --format=%s -1 main"), "Ours");
    assert!(ours.sh("git lfs ls-files").contains("art.bin"));

    // A worktree beside it, made where ForgeGIT was asked.
    let worktree = parent.path.join("ours-feature");
    ours.run(Action::AddWorktree {
        path: worktree.display().to_string(),
        branch: "feature".into(),
        create: true,
        start: Some(ours.sh("git rev-parse HEAD")),
    });
    assert_eq!(
        std::fs::read_to_string(worktree.join("art.bin")).unwrap(),
        "not really a picture\n"
    );
    assert!(
        ours.sh("git worktree list")
            .contains(&format!("{}/ours-feature", parent.linux))
    );
}

#[test]
fn falls_back_to_windows_git_where_the_distribution_has_none() {
    let Some(distro) = named("FORGEGIT_WSL_BARE_DISTRO") else {
        return;
    };
    let folder = Inside::folder(&distro, "no-git");
    // Made with Windows' git, as there's none inside.
    let made = Command::new("git")
        .args([
            "-c",
            "safe.directory=*",
            "init",
            "--quiet",
            "--initial-branch=main",
        ])
        .arg(&folder.path)
        .status()
        .unwrap();
    assert!(made.success());
    let snapshot = repo::load(&folder.path, 100, false).unwrap();
    let wsl = snapshot.wsl.expect("not seen as inside WSL");
    assert_eq!(wsl.distro, distro);
    assert_eq!(wsl.path, folder.linux);
    assert_eq!(wsl.git, None, "found git where there's none");
}
