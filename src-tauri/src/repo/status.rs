//! Uncommitted changes, like `git status`.

use std::path::Path;

use gix::bstr::ByteSlice;
use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Default, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStatus {
    /// Changes in the index, compared to `HEAD`.
    pub staged: Vec<FileChange>,
    /// Changes in the working tree, compared to the index, and untracked files.
    pub unstaged: Vec<FileChange>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// The previous path, for renames and copies.
    pub old_path: Option<String>,
    pub status: FileStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum FileStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    /// A new file git doesn't track yet.
    Untracked,
    /// A file with merge conflicts.
    Conflicted,
}

/// A new folder (one git tracks nothing in yet) with more new files than this is listed as
/// the folder alone ("Renders/"), as `git status` lists every new folder: build output that
/// should have been ignored, say, would otherwise bury the list, and take long to list. A
/// smaller one lists each file, to see, stage or discard on its own.
pub const NEW_FOLDER_FILES_LISTED: usize = 1000;

/// Staged and unstaged changes, like `git status`. `None` for a clean working
/// tree, a bare repository, or when the status can't be read.
pub(super) fn worktree_status(repo: &gix::Repository) -> Option<WorktreeStatus> {
    use gix::diff::index::ChangeRef;
    use gix::status::index_worktree::iter::Summary;

    repo.workdir()?;
    let mut iter = repo
        .status(gix::progress::Discard)
        .ok()?
        // A new folder is one entry ("Art/Sketches/"), quick to find whatever is in it; the
        // files in it are listed after, unless there are too many (`list_new_folders`).
        .untracked_files(gix::status::UntrackedFiles::Collapsed)
        // Submodules are compared below, by commit only.
        .index_worktree_submodules(None)
        .into_iter(Vec::<gix::bstr::BString>::new())
        .ok()?;

    let mut status = WorktreeStatus::default();
    // Repositories inside this one, listed whole ("vendor/tool/") as git does.
    let mut repositories = std::collections::HashSet::new();
    let lossy = |path: &gix::bstr::BStr| path.to_str_lossy().into_owned();
    for item in iter.by_ref().flatten() {
        match item {
            gix::status::Item::TreeIndex(change) => {
                let (path, old_path, file_status) = match &change {
                    ChangeRef::Addition { location, .. } => {
                        (lossy(location.as_ref()), None, FileStatus::Added)
                    }
                    ChangeRef::Deletion { location, .. } => {
                        (lossy(location.as_ref()), None, FileStatus::Deleted)
                    }
                    ChangeRef::Modification { location, .. } => {
                        (lossy(location.as_ref()), None, FileStatus::Modified)
                    }
                    ChangeRef::Rewrite {
                        source_location,
                        location,
                        copy,
                        ..
                    } => (
                        lossy(location.as_ref()),
                        Some(lossy(source_location.as_ref())),
                        if *copy {
                            FileStatus::Copied
                        } else {
                            FileStatus::Renamed
                        },
                    ),
                };
                status.staged.push(FileChange {
                    path,
                    old_path,
                    status: file_status,
                });
            }
            gix::status::Item::IndexWorktree(item) => {
                let Some(summary) = item.summary() else {
                    continue;
                };
                let file_status = match summary {
                    Summary::Added => FileStatus::Untracked,
                    Summary::Removed => FileStatus::Deleted,
                    Summary::Modified | Summary::TypeChange => FileStatus::Modified,
                    Summary::Renamed => FileStatus::Renamed,
                    Summary::Copied => FileStatus::Copied,
                    Summary::IntentToAdd => FileStatus::Added,
                    Summary::Conflict => FileStatus::Conflicted,
                };
                let mut path = lossy(item.rela_path());
                let old_path = match &item {
                    gix::status::index_worktree::Item::Rewrite { source, .. } => {
                        Some(lossy(source.rela_path()))
                    }
                    _ => None,
                };
                if let gix::status::index_worktree::Item::DirectoryContents { entry, .. } = &item {
                    // A whole new folder, or a repository inside this one.
                    if entry.disk_kind.is_some_and(|kind| kind.is_dir()) {
                        path.push('/');
                    }
                    if entry.disk_kind == Some(gix::dir::entry::Kind::Repository) {
                        repositories.insert(path.clone());
                    }
                }
                // Conflicts can be reported once per side of the merge; list each file once.
                if file_status == FileStatus::Conflicted
                    && status.unstaged.iter().any(|f| f.path == path)
                {
                    continue;
                }
                status.unstaged.push(FileChange {
                    path,
                    old_path,
                    status: file_status,
                });
            }
        }
    }

    list_new_folders(repo, &mut status.unstaged, &repositories);

    // Files that are unchanged but have new timestamps had to be read to tell.
    if iter
        .into_outcome()
        .is_some_and(|outcome| outcome.has_changes())
    {
        refresh_index(repo);
    }

    // Conflicts where one side deleted the file don't show up as conflicts above (the
    // file can even look untracked), so take every unmerged path from the index itself.
    if let Ok(index) = repo.index_or_empty() {
        for path in moved_submodules(repo, &index) {
            if !status.unstaged.iter().any(|file| file.path == path) {
                status.unstaged.push(FileChange {
                    path,
                    old_path: None,
                    status: FileStatus::Modified,
                });
            }
        }
        let mut conflicted: Vec<String> = index
            .entries()
            .iter()
            .filter(|entry| entry.stage_raw() != 0)
            .map(|entry| lossy(entry.path(&index)))
            .collect();
        conflicted.dedup();
        if !conflicted.is_empty() {
            status
                .staged
                .retain(|file| !conflicted.contains(&file.path));
            status
                .unstaged
                .retain(|file| !conflicted.contains(&file.path));
            status
                .unstaged
                .extend(conflicted.into_iter().map(|path| FileChange {
                    path,
                    old_path: None,
                    status: FileStatus::Conflicted,
                }));
        }
    }

    if status.staged.is_empty() && status.unstaged.is_empty() {
        return None;
    }
    status.staged.sort_by(|a, b| a.path.cmp(&b.path));
    status.unstaged.sort_by(|a, b| a.path.cmp(&b.path));
    Some(status)
}

/// For a repository inside WSL (opened from Windows as `\\wsl.localhost\<distro>\…`): its
/// changes as the distribution's own git sees them. Reading them through the share with
/// gitoxide is slow, and can come out wrong (it read modified files as unchanged), so the
/// git there says, through ForgeGIT's helper in the distribution when it's running (no
/// wsl.exe to start), or through wsl.exe. `None` when that fails (then gitoxide reads
/// them); `Some(None)` for no changes.
pub(super) fn worktree_status_in_wsl(workdir: &Path) -> Option<Option<WorktreeStatus>> {
    if !cfg!(windows) {
        return None;
    }
    let location = crate::git::wsl::locate(&workdir.to_string_lossy())?;
    // Like gitoxide above: new folders collapsed, submodules compared by commit only.
    let args = [
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=normal",
        "--ignore-submodules=dirty",
    ];
    let printed = match crate::wsl_agent::git(
        &location.distro,
        &location.path,
        &args,
        &[],
        None,
        std::time::Duration::from_secs(60),
    ) {
        Ok(run) if run.code == 0 => run.stdout,
        _ => {
            let git = crate::git::Git::find(workdir.to_owned())
                .ok()?
                .in_background();
            git.run(&args).ok()?.into_bytes()
        }
    };
    let status = parse_porcelain_v2(&printed);
    Some((!status.staged.is_empty() || !status.unstaged.is_empty()).then_some(status))
}

/// `git status --porcelain=v2 -z`, as staged and unstaged changes.
pub(super) fn parse_porcelain_v2(printed: &[u8]) -> WorktreeStatus {
    fn kind(code: u8) -> Option<FileStatus> {
        match code {
            b'M' | b'T' => Some(FileStatus::Modified),
            b'A' => Some(FileStatus::Added),
            b'D' => Some(FileStatus::Deleted),
            b'R' => Some(FileStatus::Renamed),
            b'C' => Some(FileStatus::Copied),
            _ => None,
        }
    }
    let mut status = WorktreeStatus::default();
    let mut records = printed.split(|byte| *byte == 0).filter(|r| !r.is_empty());
    while let Some(record) = records.next() {
        let text = record.to_str_lossy();
        let (tag, rest) = text.split_once(' ').unwrap_or((&text, ""));
        match tag {
            // 1 XY sub mH mI mW hH hI path
            // 2 XY sub mH mI mW hH hI Xscore path, then the original path
            "1" | "2" => {
                let fields = if tag == "1" { 8 } else { 9 };
                let parts: Vec<&str> = rest.splitn(fields, ' ').collect();
                let (Some(xy), Some(path)) = (parts.first(), parts.get(fields - 1)) else {
                    continue;
                };
                let old_path = if tag == "2" {
                    records.next().map(|old| old.to_str_lossy().into_owned())
                } else {
                    None
                };
                let xy = xy.as_bytes();
                if let Some(file_status) = xy.first().copied().and_then(kind) {
                    status.staged.push(FileChange {
                        path: (*path).to_owned(),
                        old_path: old_path.clone(),
                        status: file_status,
                    });
                }
                if let Some(file_status) = xy.get(1).copied().and_then(kind) {
                    status.unstaged.push(FileChange {
                        path: (*path).to_owned(),
                        old_path,
                        status: file_status,
                    });
                }
            }
            // u XY sub m1 m2 m3 mW h1 h2 h3 path
            "u" => {
                if let Some(path) = rest.splitn(10, ' ').nth(9) {
                    status.unstaged.push(FileChange {
                        path: path.to_owned(),
                        old_path: None,
                        status: FileStatus::Conflicted,
                    });
                }
            }
            "?" => status.unstaged.push(FileChange {
                path: rest.to_owned(),
                old_path: None,
                status: FileStatus::Untracked,
            }),
            _ => {}
        }
    }
    status.staged.sort_by(|a, b| a.path.cmp(&b.path));
    status.unstaged.sort_by(|a, b| a.path.cmp(&b.path));
    status
}

/// Submodules checked out at another commit than the one staged for them: a change to
/// stage (after new commits in them) or to undo by updating them (after a pull). Only
/// their commits are compared, not the files in them. Those only as they were before a
/// commit was edited aren't one ([`submodules_as_before_editing`]).
fn moved_submodules(repo: &gix::Repository, index: &gix::index::State) -> Vec<String> {
    let before_editing = editing_tip_tree(repo);
    submodule_heads(repo, index)
        .into_iter()
        .filter(|(path, head)| {
            before_editing
                .as_ref()
                .is_none_or(|tree| recorded(tree, path) != Some(*head))
        })
        .map(|(path, _)| path)
        .collect()
}

/// While a commit is being edited: the submodules checked out at the commit its branch's
/// newest commit records for them. The rebase that stopped for it doesn't move submodules,
/// so they look changed, but nothing was changed in them: they aren't listed as a change
/// to it, or staged with "Stage all".
pub fn submodules_as_before_editing(repo: &gix::Repository) -> Vec<String> {
    let (Some(tree), Ok(index)) = (editing_tip_tree(repo), repo.index_or_empty()) else {
        return Vec::new();
    };
    submodule_heads(repo, &index)
        .into_iter()
        .filter(|(path, head)| recorded(&tree, path) == Some(*head))
        .map(|(path, _)| path)
        .collect()
}

/// Each submodule checked out at another commit than the one staged for it, with that
/// commit.
fn submodule_heads(
    repo: &gix::Repository,
    index: &gix::index::State,
) -> Vec<(String, gix::ObjectId)> {
    let Some(workdir) = repo.workdir() else {
        return Vec::new();
    };
    index
        .entries()
        .iter()
        .filter(|entry| entry.stage_raw() == 0 && entry.mode == gix::index::entry::Mode::COMMIT)
        .filter_map(|entry| {
            let path = entry.path(index).to_str_lossy().into_owned();
            let folder = workdir.join(&path);
            // Not set up: nothing checked out to compare.
            if !folder.join(".git").exists() {
                return None;
            }
            let head = gix::open(&folder).ok()?.head_id().ok()?.detach();
            (head != entry.id).then_some((path, head))
        })
        .collect()
}

/// While a commit is being edited, the files of its branch's newest commit (where the
/// rebase that stopped for it started).
fn editing_tip_tree(repo: &gix::Repository) -> Option<gix::Tree<'_>> {
    if !repo.git_dir().join(super::EDITING_MARKER).exists() {
        return None;
    }
    let tip = std::fs::read_to_string(repo.git_dir().join("rebase-merge/orig-head")).ok()?;
    let tip = gix::ObjectId::from_hex(tip.trim().as_bytes()).ok()?;
    repo.find_commit(tip).ok()?.tree().ok()
}

/// The commit `tree` records for the submodule at `path`.
fn recorded(tree: &gix::Tree<'_>, path: &str) -> Option<gix::ObjectId> {
    Some(tree.lookup_entry_by_path(path).ok()??.object_id())
}

/// Each new folder in `changes` ("Art/Sketches/") replaced by the new files in it, unless it
/// has more than [`NEW_FOLDER_FILES_LISTED`]. `repositories` stay whole.
fn list_new_folders(
    repo: &gix::Repository,
    changes: &mut Vec<FileChange>,
    repositories: &std::collections::HashSet<String>,
) {
    let is_new_folder = |change: &FileChange| {
        change.status == FileStatus::Untracked
            && change.path.ends_with('/')
            && !repositories.contains(&change.path)
    };
    if !changes.iter().any(is_new_folder) {
        return;
    }
    let Ok(index) = repo.index_or_empty() else {
        return;
    };
    let mut listed = Vec::with_capacity(changes.len());
    for change in changes.drain(..) {
        match is_new_folder(&change)
            .then(|| files_in_new_folder(repo, &index, &change.path))
            .flatten()
        {
            Some(files) => listed.extend(files.into_iter().map(|path| FileChange {
                path,
                old_path: None,
                status: FileStatus::Untracked,
            })),
            None => listed.push(change),
        }
    }
    *changes = listed;
}

/// The new files in the new folder `folder` ("Art/Sketches/"), each with its path from the
/// top, and any repository in it whole ("Art/Sketches/tool/"), as git lists them. `None` if
/// there are more than [`NEW_FOLDER_FILES_LISTED`]: the walk stops there, so a huge folder
/// costs little.
fn files_in_new_folder(
    repo: &gix::Repository,
    index: &gix::index::State,
    folder: &str,
) -> Option<Vec<String>> {
    use std::ops::ControlFlow;

    #[derive(Default)]
    struct Files {
        paths: Vec<String>,
        too_many: bool,
    }
    impl gix::dir::walk::Delegate for Files {
        fn emit(
            &mut self,
            entry: gix::dir::EntryRef<'_>,
            _collapsed_directory_status: Option<gix::dir::entry::Status>,
        ) -> gix::dir::walk::Action {
            if entry.status != gix::dir::entry::Status::Untracked {
                return ControlFlow::Continue(());
            }
            let mut path = entry.rela_path.to_str_lossy().into_owned();
            if entry.disk_kind.is_some_and(|kind| kind.is_dir()) {
                path.push('/');
            }
            self.paths.push(path);
            if self.paths.len() > NEW_FOLDER_FILES_LISTED {
                self.too_many = true;
                return ControlFlow::Break(());
            }
            ControlFlow::Continue(())
        }
    }

    let options = repo
        .dirwalk_options()
        .ok()?
        .emit_untracked(gix::dir::walk::EmissionMode::Matching);
    // Literally that folder: its name may hold `*` or `[`, which a pattern would read as wildcards.
    let pattern = format!(":(literal){}", folder.trim_end_matches('/'));
    let mut files = Files::default();
    let interrupt = std::sync::atomic::AtomicBool::new(false);
    repo.dirwalk(index, [pattern.as_str()], &interrupt, options, &mut files)
        .ok()?;
    // An empty folder, or one gix couldn't read: leave it as git listed it.
    (!files.too_many && !files.paths.is_empty()).then_some(files.paths)
}

/// Files whose timestamps changed but whose content didn't (after a tool touched them, or
/// a copy) have to be read again on every status, which takes seconds for big assets.
/// `git status` stores their new timestamps in the index, like it does on the command
/// line, so that only happens once. It runs in the background, and only takes the
/// index's lock if nobody else holds it; git commands someone asks for meanwhile wait for
/// it, instead of finding the index locked.
pub(super) fn refresh_index(repo: &gix::Repository) {
    let Some(workdir) = repo.workdir().map(Path::to_owned) else {
        return;
    };
    let Some(refreshing) = crate::git::refreshing_index(&workdir) else {
        return;
    };
    std::thread::spawn(move || {
        if let Ok(git) = crate::git::Git::find(workdir).map(|git| git.in_background()) {
            let _ = git.run(&[
                "status",
                "--porcelain",
                "--untracked-files=no",
                "--ignore-submodules",
            ]);
        }
        drop(refreshing);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_porcelain_v2() {
        let printed =
            b"1 .M N... 100644 100644 100644 aaa aaa wp-content/themes/kem-flow/CHANGELOG.md\0\
1 M. N... 100644 100644 100644 aaa bbb staged.php\0\
1 MM N... 100644 100644 100644 aaa bbb both ways.css\0\
2 R. N... 100644 100644 100644 aaa aaa R100 new name.php\0old name.php\0\
u UU N... 100644 100644 100644 100644 aaa bbb ccc conflicted.php\0\
? new-file.txt\0\
? new-folder/\0";
        let status = parse_porcelain_v2(printed);
        let names = |list: &[FileChange]| {
            list.iter()
                .map(|f| (f.path.clone(), f.status))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            names(&status.staged),
            [
                ("both ways.css".to_owned(), FileStatus::Modified),
                ("new name.php".to_owned(), FileStatus::Renamed),
                ("staged.php".to_owned(), FileStatus::Modified),
            ]
        );
        assert_eq!(status.staged[1].old_path.as_deref(), Some("old name.php"));
        assert_eq!(
            names(&status.unstaged),
            [
                ("both ways.css".to_owned(), FileStatus::Modified),
                ("conflicted.php".to_owned(), FileStatus::Conflicted),
                ("new-file.txt".to_owned(), FileStatus::Untracked),
                ("new-folder/".to_owned(), FileStatus::Untracked),
                (
                    "wp-content/themes/kem-flow/CHANGELOG.md".to_owned(),
                    FileStatus::Modified
                ),
            ]
        );
        assert!(parse_porcelain_v2(b"").staged.is_empty());
    }

    #[test]
    fn matches_real_git() {
        // The parser against git's own output, for a repository with every kind of change.
        let dir = std::env::temp_dir().join(format!("forgegit-porcelain-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@t"])
                .args(args)
                .current_dir(&dir)
                .output()
                .unwrap();
            out.stdout
        };
        git(&["init", "-q"]);
        for name in ["a.txt", "b.txt", "c.txt"] {
            std::fs::write(dir.join(name), name).unwrap();
        }
        git(&["add", "."]);
        git(&["commit", "-qm", "init"]);
        std::fs::write(dir.join("a.txt"), "changed").unwrap();
        std::fs::write(dir.join("b.txt"), "staged").unwrap();
        git(&["add", "b.txt"]);
        git(&["mv", "c.txt", "d.txt"]);
        std::fs::write(dir.join("new.txt"), "new").unwrap();
        let status = parse_porcelain_v2(&git(&[
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=normal",
        ]));
        fn paths(list: &[FileChange]) -> Vec<&str> {
            list.iter().map(|f| f.path.as_str()).collect()
        }
        assert_eq!(paths(&status.staged), ["b.txt", "d.txt"]);
        assert_eq!(status.staged[1].old_path.as_deref(), Some("c.txt"));
        assert_eq!(paths(&status.unstaged), ["a.txt", "new.txt"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
