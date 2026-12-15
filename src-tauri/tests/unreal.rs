//! Unreal: actors saved in their own files, as a commit's files list them, and their names,
//! read from a commit, and from the commit before it when a commit deleted them.

// Test helpers may panic: a failed setup fails the test.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{TempRepo, files};
use forgegit_lib::repo::{self, FileStatus};
use forgegit_lib::unreal::actor_names;

/// An actor's file in a level saved one actor per file (World Partition), named after the
/// actor's id.
const FILE: &str = "Content/__ExternalActors__/Maps/Tavern/3/K2/0Q1UKG5YNDRBWFN1VO0RYP.uasset";
/// Another actor's file in the same level.
const OTHER: &str = "Content/__ExternalActors__/Maps/Tavern/6/D1/4S8WGO0CKWKS4C40G0O8OO.uasset";
/// The first actor's file, in another level.
const MOVED: &str = "Content/__ExternalActors__/Maps/Cellar/3/K2/0Q1UKG5YNDRBWFN1VO0RYP.uasset";

/// An Unreal string, as a package stores it.
fn string(text: &str) -> Vec<u8> {
    let mut out = ((text.len() + 1) as i32).to_le_bytes().to_vec();
    out.extend(text.as_bytes());
    out.push(0);
    out
}

/// As much of an actor's package as its name is read from: the name table, then the object,
/// its class and its label.
fn actor(label: &str) -> Vec<u8> {
    let mut out = vec![0xC1, 0x83, 0x2A, 0x9E];
    out.extend(string("ActorLabel"));
    out.extend([0x9f, 0x8b, 0xf8, 0x12]);
    out.extend(string("ArrayProperty"));
    out.extend([1, 2, 3, 4, 0, 0, 0, 0, 1, 0, 0, 0]);
    out.extend(string("StaticMeshActor_UAID_0123456789"));
    out.extend(string("/Script/Engine.StaticMeshActor"));
    out.extend(1i32.to_le_bytes());
    out.extend(string("ActorLabel"));
    out.extend(string(label));
    out.extend([0; 16]);
    out
}

fn save(repo: &TempRepo, label: &str) {
    save_at(repo, FILE, label);
}

fn save_at(repo: &TempRepo, file: &str, label: &str) {
    let path = repo.path().join(file);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, actor(label)).unwrap();
}

fn label_at(repo: &TempRepo, commit: &str) -> Option<String> {
    let names = actor_names(repo.path(), Some(commit), None, &[FILE.to_owned()]).unwrap();
    names[FILE].label.clone()
}

#[test]
fn names_an_actor_a_commit_changed() {
    let repo = TempRepo::new("unreal-changed");
    save(&repo, "SM_Bench_Old");
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "Furnish the tavern"]);
    save(&repo, "SM_Bench_Long");
    repo.git(&["commit", "--quiet", "-am", "Swap the bench"]);
    let swapped = repo.git(&["rev-parse", "HEAD"]);
    assert_eq!(label_at(&repo, &swapped).as_deref(), Some("SM_Bench_Long"));
}

#[test]
fn names_a_deleted_actor_from_the_commit_before() {
    let repo = TempRepo::new("unreal-deleted");
    save(&repo, "SM_Bench_Old");
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "Furnish the tavern"]);
    repo.git(&["rm", "--quiet", FILE]);
    repo.git(&["commit", "--quiet", "-m", "Take the old bench out"]);
    let removed = repo.git(&["rev-parse", "HEAD"]);
    assert_eq!(label_at(&repo, &removed).as_deref(), Some("SM_Bench_Old"));
}

#[test]
fn lists_one_actor_swapped_for_another_as_two() {
    // Two actors' files are as alike as git's rename detection needs; they're still two actors.
    let repo = TempRepo::new("unreal-swapped");
    save(&repo, "SM_Bench_Old");
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "Furnish the tavern"]);
    repo.git(&["rm", "--quiet", FILE]);
    save_at(&repo, OTHER, "SM_Bench_Long");
    repo.git(&["add", "."]);
    repo.git(&[
        "commit",
        "--quiet",
        "-m",
        "Swap the old bench for a long one",
    ]);
    let swapped = repo.git(&["rev-parse", "HEAD"]);
    let git_says = repo.git(&["diff-tree", "-r", "-M", "--name-status", "HEAD^", "HEAD"]);
    assert!(
        git_says.starts_with('R'),
        "git doesn't take them for a rename: {git_says}"
    );

    let details = repo::details(repo.path(), &swapped).unwrap();
    assert_eq!(
        files(&details.files),
        vec![(FILE, FileStatus::Deleted), (OTHER, FileStatus::Added)]
    );
    let names = actor_names(
        repo.path(),
        Some(&swapped),
        None,
        &[FILE.to_owned(), OTHER.to_owned()],
    )
    .unwrap();
    assert_eq!(names[FILE].label.as_deref(), Some("SM_Bench_Old"));
    assert_eq!(names[OTHER].label.as_deref(), Some("SM_Bench_Long"));
}

#[test]
fn keeps_an_actor_moved_to_another_level_as_a_rename() {
    let repo = TempRepo::new("unreal-moved");
    save(&repo, "SM_Bench_Old");
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "Furnish the tavern"]);
    std::fs::create_dir_all(repo.path().join(MOVED).parent().unwrap()).unwrap();
    repo.git(&["mv", FILE, MOVED]);
    repo.git(&[
        "commit",
        "--quiet",
        "-m",
        "Carry the bench down to the cellar",
    ]);
    let moved = repo.git(&["rev-parse", "HEAD"]);
    let details = repo::details(repo.path(), &moved).unwrap();
    assert_eq!(files(&details.files), vec![(MOVED, FileStatus::Renamed)]);
    assert_eq!(details.files[0].old_path.as_deref(), Some(FILE));
}
